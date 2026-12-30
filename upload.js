// upload.js — Etapa 4: envia os PDFs (já salvos no IndexedDB) para o bucket PRIVADO `pdfs` do Supabase Storage.
// Contrato (supabase/sql/03_storage.sql + 01_schema.sql): objeto `pdfs/<user_id>/<book_id>.pdf`; o cliente só pode CRIAR e LER na
// própria pasta (sem UPDATE/DELETE => nunca sobrescrever); limite 50 MiB; MIME application/pdf; `books.file_path` é write-once e
// só aceita exatamente `<user_id>/<book_id>.pdf`. NÃO baixa PDFs (Etapa 5), NÃO envia capas, NÃO apaga nada local.
//
// Regras: (1) um envio por vez, em segundo plano; (2) file_path só é gravado DEPOIS de confirmar o objeto no Storage;
// (3) objeto já existente nunca é reenviado nem sobrescrito (HEAD antes; 409 depois); (4) só envia se o livro já está na nuvem DESTA
// conta (snapshot `remote` + dono da biblioteca = usuário atual + linha visível por RLS); (5) falha de rede/servidor não perde nada e
// é repetida depois; falha definitiva (arquivo inválido, grande demais, sem autorização) fica registrada em `upErr` até o usuário pedir.
import { NetError } from './sync.js';
import { canCloud } from './formats.js';

export const MAX_BYTES = 52428800;   // 50 MiB = file_size_limit do bucket
const UUID_LC = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;   // a policy de INSERT exige hex minúsculo
class AuthError extends Error {}
class Aborted extends Error {}
class Blocked extends Error {}
class Skip extends Error {}
class Transient extends Error {}
class Fail extends Error { constructor(code, msg) { super(msg); this.code = code; } }   // definitivo para este arquivo
const mb = (n) => (n / 1048576).toFixed(1).replace('.', ',') + ' MB';
export function jwtSub(token) {
  try { const p = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); return JSON.parse(atob(p + '='.repeat((4 - (p.length % 4)) % 4))).sub || null; } catch { return null; }
}
// Envio com progresso real (XHR). Falta de progresso por 60 s = conexão travada => erro de rede (tenta de novo depois).
export function xhrUpload(u, { method, headers, body, onProgress, signal }) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest(); let stall; const arm = () => { clearTimeout(stall); stall = setTimeout(() => { x.abort(); no(new NetError('stall')); }, 60000); };
    x.open(method, u); for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => { arm(); if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    x.onload = () => { clearTimeout(stall); ok({ status: x.status, text: x.responseText, headers: { get: (n) => x.getResponseHeader(n) } }); };
    x.onerror = () => { clearTimeout(stall); no(new NetError('network')); }; x.onabort = () => { clearTimeout(stall); no(new Aborted()); };
    if (signal) { if (signal.aborted) return no(new Aborted()); signal.addEventListener('abort', () => x.abort()); }
    arm(); x.send(body);
  });
}

export function createUploader(o) {
  const { store, getToken, getUserId } = o, url = (o.url || '').replace(/\/+$/, ''), key = o.key || '', now = o.now || (() => Date.now());
  const fetchImpl = o.fetchImpl || ((...a) => fetch(...a)), uploadImpl = o.uploadImpl || (typeof XMLHttpRequest !== 'undefined' ? xhrUpload : null);
  const live = new Map(), attempts = new Map(), subs = new Set();   // live: id -> {pct}  (estado "enviando", só em memória)
  let st = { status: 'idle', current: null, lastError: null, lastRunAt: 0, counts: { sent: 0, pending: 0, sending: 0, error: 0 }, auto: true }, running = null, again = false, ctl = null;
  const emit = (p) => { st = { ...st, ...p }; for (const f of subs) { try { f(st); } catch { /* ouvinte não pode quebrar o envio */ } } };

  async function http(method, path, { query, headers = {}, body, onProgress } = {}, retry = true) {
    const token = await getToken(); if (!token) throw new AuthError('no-session');
    const u = new URL(url + path); for (const [k, v] of Object.entries(query || {})) u.searchParams.set(k, v);
    const h = { apikey: key, Authorization: 'Bearer ' + token, ...headers }; let res;
    try {
      if (onProgress && uploadImpl) res = await uploadImpl(u.toString(), { method, headers: h, body, onProgress, signal: ctl && ctl.signal });
      else { const r = await fetchImpl(u.toString(), { method, headers: h, body, signal: ctl && ctl.signal }); res = { status: r.status, headers: r.headers, text: method === 'HEAD' ? '' : await r.text() }; if (onProgress) onProgress(1); }
    } catch (e) { if (e instanceof Aborted || (e && e.name === 'AbortError')) throw new Aborted(); throw e instanceof NetError ? e : new NetError('network'); }
    let data = null; if (res.text) { try { data = JSON.parse(res.text); } catch { /* corpo não JSON */ } }
    const out = { status: res.status, headers: res.headers, data, code: Number(data && data.statusCode) || res.status };
    if (out.status === 401 && retry && o.onUnauthorized) { await o.onUnauthorized(); return http(method, path, { query, headers, body, onProgress }, false); }
    if (out.status === 401) throw new AuthError('expired');
    return out;
  }
  const msgOf = (r) => (r.data && (r.data.message || r.data.error)) || 'HTTP ' + r.status;
  const isDup = (r) => r.code === 409 || /duplicate|already exists/i.test(String((r.data && (r.data.error || r.data.message)) || ''));
  const transient = (r) => r.code >= 500 || [408, 425, 429].includes(r.code);

  async function currentUid() {   // a conta que envia é SEMPRE a da sessão atual, e tem de ser a dona desta biblioteca local
    const token = await getToken(); if (!token) throw new AuthError('no-session');
    const sub = jwtSub(token), gu = getUserId(); if (!sub || sub !== gu) throw new AuthError('uid-mismatch');
    const own = await store.getMeta('owner'); if (!own) throw new Skip('metadados ainda não sincronizados'); if (own.userId !== sub) throw new Blocked();
    return sub;
  }
  // HEAD tem TRÊS resultados distintos. O Storage real responde 400 OU 404 para objeto inexistente (é o que a função exists() do
  // @supabase/storage-js também assume), então 400 e 404 = AUSENTE. Qualquer outra resposta NUNCA vira "não existe":
  // 5xx/408/425/429 => falha transitória (tenta depois); 403 => sem autorização para verificar (definitivo); demais códigos => erro definitivo.
  const headObject = async (path) => {
    const r = await http('HEAD', '/storage/v1/object/authenticated/pdfs/' + path);
    if (r.status === 200) { const n = r.headers && r.headers.get ? r.headers.get('content-length') : null, v = n === null || n === undefined || n === '' ? NaN : Number(n); return { state: 'exists', size: Number.isFinite(v) ? v : null }; }
    if (r.status === 404 || r.status === 400) return { state: 'missing' };
    if (transient(r)) throw new Transient('verificação do arquivo na nuvem: HTTP ' + r.status);
    if (r.status === 403) throw new Fail('head-forbidden', 'Sem autorização para verificar este arquivo na nuvem. Nada foi enviado nem gravado.');
    throw new Fail('head-' + r.status, 'Resposta inesperada (' + r.status + ') ao verificar o arquivo na nuvem. Nada foi gravado.');
  };
  const confirm = (id, path, size) => store.mutate('books', id, (b) => { b.cloudFile = { path, at: now(), size }; delete b.upErr; });

  async function uploadOne(id) {
    const rec = await store.get('books', id); if (!rec || !canCloud(rec) || rec.deletedAt || !rec.remote || rec.cloudFile || rec.upErr || rec.syncHold) throw new Skip('não elegível');
    const uid = await currentUid(), path = uid + '/' + id + '.pdf';
    if (!UUID_LC.test(id)) throw new Fail('bad-id', 'Identificador do livro inválido para o armazenamento.');
    const f = await store.get('files', id); if (!f || !f.blob) throw new Skip('o PDF não está neste aparelho');   // registro sem arquivo não é erro: envia quando ele voltar
    const blob = f.blob;
    if (!(blob.size > 0)) throw new Fail('empty', 'O arquivo está vazio.');
    if (blob.size > MAX_BYTES) throw new Fail('too-large', `O PDF tem ${mb(blob.size)} e o limite é 50 MB.`);
    if (rec.size && rec.size !== blob.size) throw new Fail('local-inconsistent', 'O tamanho do PDF salvo não confere com o registro do livro.');
    if (new TextDecoder().decode(await blob.slice(0, 5).arrayBuffer()) !== '%PDF-') throw new Fail('invalid-pdf', 'O arquivo não parece ser um PDF válido.');
    // 1) linha do livro NA CONTA ATUAL (RLS): se não existir, o livro ainda não subiu os metadados ou é de outra conta
    const g = await http('GET', '/rest/v1/books', { query: { select: 'id,file_path,sha256,size_bytes,deleted_at', id: 'eq.' + id } });
    if (transient(g)) throw new Transient(msgOf(g)); if (g.status !== 200 || !Array.isArray(g.data)) throw new Fail('lookup-' + g.code, msgOf(g));
    const row = g.data[0]; if (!row || row.deleted_at) throw new Skip('livro não está na nuvem desta conta');
    if (row.file_path) { if (row.file_path !== path) throw new Fail('path-mismatch', 'O livro já aponta para outro arquivo na nuvem.'); await confirm(id, path, blob.size); return 'adopted'; }   // outro aparelho já enviou
    if (row.sha256 && rec.sha256 && row.sha256 !== rec.sha256) throw new Fail('hash-mismatch', 'O conteúdo local não confere com o livro registrado na nuvem.');
    if (row.size_bytes != null && Number(row.size_bytes) !== blob.size) throw new Fail('size-mismatch', 'O tamanho local não confere com o registrado na nuvem.');
    // 2) o objeto já existe? (resposta perdida de uma tentativa anterior) => NÃO reenvia os bytes, só confirma no banco
    let h = await headObject(path), sent = false;
    if (h.state === 'missing') {   // só HEAD 400/404 (ausente) autoriza enviar
      if (await currentUid() !== uid) throw new AuthError('account-changed');
      const r = await http('POST', '/storage/v1/object/pdfs/' + path, { headers: { 'Content-Type': 'application/pdf', 'x-upsert': 'false', 'cache-control': 'max-age=3600' }, body: blob,
        onProgress: (p) => { live.set(id, { pct: Math.round(p * 100) }); emit({ current: { id, title: rec.title, pct: Math.round(p * 100) } }); } });
      if (r.status >= 200 && r.status < 300) sent = true;
      else if (isDup(r)) {   // "já existe": só vale se um HEAD CONFIRMAR o objeto; sem confirmação, file_path NÃO é gravado
        h = await headObject(path);
        if (h.state === 'missing') {   // HEAD 400/404 após o 409: não há confirmação => NENHUM PATCH
          if ((attempts.get(id) || 0) < 2) throw new Transient('a nuvem disse que o arquivo já existe, mas ele não foi encontrado para confirmação');
          throw new Fail('duplicate-unverified', 'A nuvem diz que o arquivo já existe, mas não foi possível confirmá-lo. Nada foi gravado no livro; tente novamente mais tarde.');
        }
      }
      else if (r.code === 413) throw new Fail('too-large', 'O servidor recusou: o arquivo passa do limite de 50 MB.');
      else if (r.code === 415) throw new Fail('invalid-mime', 'O servidor só aceita PDF (ou JPEG de capa) neste armazenamento.');
      else if (r.code === 403) throw new Fail('forbidden', 'Sem autorização para gravar este arquivo na sua pasta da nuvem.');
      else if (transient(r)) throw new Transient(msgOf(r));
      else throw new Fail('http-' + r.code, msgOf(r));
    }
    if (!sent) {   // objeto confirmado por HEAD (200): nunca sobrescreve; arquivo diferente no caminho => erro
      if (h.state !== 'exists') throw new Fail('internal', 'Estado de verificação inesperado; nada foi gravado.');
      if (h.size !== null && h.size !== blob.size) throw new Fail('remote-size-mismatch', 'Já existe na nuvem um arquivo diferente neste caminho. Nada foi sobrescrito.');
    }
    // 3) só agora grava file_path (write-once) e confirma a linha devolvida
    if (await currentUid() !== uid) throw new AuthError('account-changed');
    const p = await http('PATCH', '/rest/v1/books', { query: { id: 'eq.' + id }, headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: JSON.stringify({ file_path: path }) });
    if (transient(p)) throw new Transient(msgOf(p));
    if (p.status < 200 || p.status >= 300) throw new Fail('patch-' + p.code, msgOf(p));
    if (!Array.isArray(p.data) || !p.data[0] || p.data[0].file_path !== path) throw new Fail('not-confirmed', 'A nuvem não confirmou o caminho do arquivo.');
    await confirm(id, path, blob.size); return sent ? 'uploaded' : 'confirmed';
  }

  async function counts() {
    const books = (await store.all('books')).filter((b) => !b.deletedAt && canCloud(b)), c = { sent: 0, pending: 0, sending: 0, error: 0 };
    for (const b of books) { if (b.cloudFile) c.sent++; else if (b.upErr) c.error++; else if (live.has(b.id)) c.sending++; else if (await store.get('files', b.id)) c.pending++; }
    emit({ counts: c });
  }
  async function items() {
    const books = (await store.all('books')).filter((b) => !b.deletedAt && canCloud(b));
    const absent = new Set(); for (const b of books) if (!(await store.get('files', b.id))) absent.add(b.id);
    return books.map((b) => b.cloudFile ? { id: b.id, title: b.title, state: 'sent' } : b.upErr ? { id: b.id, title: b.title, state: 'error', code: b.upErr.code, msg: b.upErr.msg }
      : live.has(b.id) ? { id: b.id, title: b.title, state: 'sending', pct: live.get(b.id).pct }
      : { id: b.id, title: b.title, state: 'pending', note: absent.has(b.id) ? 'o PDF não está neste aparelho' : !b.remote ? 'aguardando a sincronização dos dados do livro' : b.syncHold ? 'livro só neste aparelho (duplicado ou com erro de sincronização)' : (attempts.get(b.id) ? 'nova tentativa em breve' : '') });
  }

  async function doRun() {
    ctl = new AbortController(); emit({ status: 'running', lastError: null, current: null });
    try {
      st.auto = (await store.getMeta('upload-auto')) !== false;
      const books = (await store.all('books')).filter((b) => !b.deletedAt && canCloud(b) && b.remote && !b.cloudFile && !b.upErr && !b.syncHold).sort((a, b) => (b.last || 0) - (a.last || 0) || (b.added || 0) - (a.added || 0));
      for (const b of books) {
        if (ctl.signal.aborted) throw new Aborted();
        if (!(await store.get('files', b.id))) continue;
        live.set(b.id, { pct: 0 }); emit({ current: { id: b.id, title: b.title, pct: 0 } }); await counts();
        try { await uploadOne(b.id); attempts.delete(b.id); }
        catch (e) {
          if (e instanceof Fail) { await store.mutate('books', b.id, (x) => { x.upErr = { code: e.code, msg: e.message, at: now() }; }); attempts.delete(b.id); }
          else if (e instanceof Skip) { /* tenta de novo numa próxima rodada */ }
          else if (e instanceof Transient || e instanceof NetError) { const n = (attempts.get(b.id) || 0) + 1; attempts.set(b.id, n); if (e instanceof NetError || n < 3) throw e; }
          else throw e;
        } finally { live.delete(b.id); emit({ current: null }); }
      }
      await counts(); emit({ status: 'idle', lastRunAt: now() });
    } catch (e) {
      live.clear(); emit({ current: null }); await counts().catch(() => {});
      if (e instanceof Aborted) emit({ status: 'idle', lastError: null });
      else if (e instanceof AuthError) emit({ status: 'auth', lastError: 'Sessão expirada ou conta alterada. Os envios continuam pendentes.' });
      else if (e instanceof Blocked) emit({ status: 'blocked', lastError: 'Esta biblioteca está vinculada a outra conta. Nenhum PDF foi enviado.' });
      else if (e instanceof NetError) emit({ status: 'offline', lastError: 'Sem conexão. O envio recomeça sozinho; o PDF local está intacto.' });
      else if (e instanceof Transient) emit({ status: 'error', lastError: 'O servidor não respondeu direito (' + e.message + '). Vamos tentar de novo.' });
      else { console.warn('upload', e); emit({ status: 'error', lastError: 'Falha inesperada no envio.' }); }
    } finally { ctl = null; }
  }
  function run() {
    if (running) { again = true; return running; }
    running = doRun().finally(() => { running = null; if (again) { again = false; setTimeout(run, 0); } });
    return running;
  }
  return {
    run, items, counts, getState: () => st, subscribe: (f) => { subs.add(f); f(st); return () => subs.delete(f); },
    abort: () => { if (ctl) ctl.abort(); },
    retry: async (id) => { for (const b of await store.all('books')) if (b.upErr && (!id || b.id === id)) await store.mutate('books', b.id, (x) => { delete x.upErr; }); attempts.clear(); await counts(); return run(); },
    setAuto: async (v) => { await store.setMeta('upload-auto', !!v); emit({ auto: !!v }); }, getAuto: async () => (await store.getMeta('upload-auto')) !== false,
  };
}
