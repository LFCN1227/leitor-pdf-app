// Testes do envio de PDFs (upload.js) em Node: HTTP REAL contra o servidor SIMULADO (mock_supabase.py, Auth+REST+Storage) — NÃO é o Supabase real.
// IndexedDB SIMULADO em memória. Uso: MOCK_URL=http://localhost:9150 node upload.mjs
import { createAuth } from '../../auth.js';
import { createSync } from '../../sync.js';
import { createUploader, MAX_BYTES, jwtSub } from '../../upload.js';
const MOCK = process.env.MOCK_URL || 'http://localhost:9150', KEY = 'sb_publishable_test_key_000000', PW = 'senha-Segura-123';
const R = []; const ok = (n, c, x = '') => { R.push([n, !!c]); console.log((c ? 'PASS ' : 'FAIL ') + n + (!c && x ? '  [' + x + ']' : '')); };
const post = (p, b) => fetch(MOCK + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }).then((r) => r.json());
const srv = () => fetch(MOCK + '/__rest/state').then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uuid = () => crypto.randomUUID(), hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (blob) => hex(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
function memStore() {
  const T = { books: new Map(), marks: new Map(), files: new Map(), meta: new Map() }, c = (v) => structuredClone(v);
  return { T, all: async (s) => [...T[s].values()].map(c), get: async (s, k) => { const v = T[s].get(k); return v ? c(v) : undefined; }, put: async (s, v) => { T[s].set(v.id ?? v.key, c(v)); },
    mutate: async (s, id, fn) => { const v = T[s].get(id); if (!v) return; const x = c(v), o = fn(x); T[s].set(id, x); return o; },
    getMeta: async (k) => T.meta.get('sync:' + k)?.v, setMeta: async (k, v) => { T.meta.set('sync:' + k, { key: 'sync:' + k, v }); } };
}
const pdf = (n = 400, seed = 'a') => new Blob(['%PDF-1.4\n' + seed.repeat(n)], { type: 'application/pdf' });
async function addBook(st, o = {}) { const blob = o.blob || pdf(400, String(Math.random())), id = o.id || uuid();
  await st.put('books', { id, name: 'livro.pdf', size: blob.size, title: o.title || 'Livro ' + id.slice(0, 4), pages: 9, page: 1, pct: 0, last: 0, added: Date.now(), cover: null, sha256: o.sha256 || await sha(blob), updatedAt: Date.now(), progressAt: 0, deletedAt: null, syncPending: 1 });
  await st.put('files', { id, blob }); return { id, blob }; }
const reg = (e) => fetch(MOCK + '/auth/v1/signup', { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: e, password: PW }) });
async function device(email, over = {}) {
  const mem = new Map(), storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const auth = createAuth({ url: MOCK, key: KEY, storage, locks: null }); await auth.init(); await auth.signIn(email, PW);
  const st = over.store || memStore(); let net = true; const reqs = [];
  const fetchImpl = async (u, i) => { if (!net) throw new TypeError('offline'); let url = String(u); if (over.rewrite) url = over.rewrite(url); reqs.push({ m: i.method || 'GET', u: url, b: typeof i.body === 'string' ? JSON.parse(i.body) : null }); return fetch(url, i); };
  const common = { store: st, url: MOCK, key: KEY, getToken: () => auth.getAccessToken(), getUserId: over.getUserId || (() => auth.getState().user?.id), fetchImpl, onUnauthorized: () => auth.revalidate(true) };
  const eng = createSync({ ...common, timeoutMs: 5000 }), up = createUploader(common);
  return { st, eng, up, auth, reqs, mem, setNet: (v) => { net = v; }, uid: auth.getState().user.id, sess: () => JSON.parse([...mem.values()].find((v) => v.includes('access_token'))) };
}
const objs = async () => (await srv()).objects, books = async () => (await srv()).books;
const posts = (d) => d.reqs.filter((r) => r.m === 'POST' && /storage/.test(r.u)).length;
const heads = (d) => d.reqs.filter((r) => r.m === 'HEAD').length;
const fp = async (id, uid) => (await books()).find((b) => b.id === id && (!uid || b.user_id === uid))?.file_path;
const HM = Number(process.env.HEAD_MISSING || 404);
await post('/__reset', { confirm_email: false }); await post('/__rest/reset'); await post('/__rest/config', { limit: MAX_BYTES, wrap400: false, slow: 0, reject_mime: false, head_missing: HM }); console.log(`# servidor SIMULADO: HEAD de objeto ausente responde ${HM}`);
await reg('envio@example.com'); await reg('outro@example.com');

/* ---- U1-U3: upload bem-sucedido, file_path, estados e progresso ---- */
const A = await device('envio@example.com'); const b1 = await addBook(A.st, { title: 'Primeiro' }); const seen = [];
A.up.subscribe((s) => { if (s.current) seen.push(s.current.pct); });
ok('[ESTADO] antes de sincronizar os metadados o livro está "pendente" (aguardando metadados) e nada é enviado', (await A.up.items())[0].state === 'pending' && (await A.up.items())[0].note.includes('sincronização') && (await (async () => { await A.up.run(); return (await objs()).length; })()) === 0);
await A.eng.run(); const before = await A.up.items(); ok('[ESTADO] metadados sincronizados: continua "pendente", file_path ainda nulo no servidor', before[0].state === 'pending' && (await fp(b1.id)) === null);
await A.up.run(); const O = await objs(), path = `${A.uid}/${b1.id}.pdf`;
ok('[UPLOAD] objeto criado em pdfs/<user_id>/<book_id>.pdf com o mesmo tamanho e o mesmo SHA-256 do arquivo local', O.length === 1 && O[0].name === path && O[0].size === b1.blob.size && O[0].sha === await sha(b1.blob) && O[0].ctype === 'application/pdf');
ok('[FILE_PATH] books.file_path atualizado para <user_id>/<book_id>.pdf (e a linha devolvida confirmou)', (await fp(b1.id)) === path);
const lr = await A.st.get('books', b1.id), lf = await A.st.get('files', b1.id);
ok('[LOCAL] PDF local preservado byte a byte após o envio; livro marcado como enviado (cloudFile) sem virar pendência de metadados', lf && await sha(lf.blob) === O[0].sha && lr.cloudFile?.path === path && lr.cloudFile.size === b1.blob.size && !lr.upErr && lr.syncPending === 0);
const log = A.reqs.filter((r) => /storage|rest\/v1\/books/.test(r.u) && !(r.m === 'GET' && !/storage/.test(r.u))); const order = A.reqs.filter((r) => /storage/.test(r.u) || (r.m === 'PATCH' && r.b && 'file_path' in r.b)).map((r) => r.m);
ok('[ORDEM] HEAD (já existe?) -> POST (envia) -> PATCH file_path: o caminho só é gravado DEPOIS do upload', JSON.stringify(order.slice(-3)) === JSON.stringify(['HEAD', 'POST', 'PATCH']));
ok('[CONTRATO] POST sem upsert, MIME application/pdf; PATCH só com { file_path }', (await srv()).log.filter((l) => l.t === 'storage' && l.m === 'POST').every((l) => l.body.upsert === 'false' && l.body.ctype === 'application/pdf') && A.reqs.filter((r) => r.m === 'PATCH' && r.b && 'file_path' in r.b).every((r) => Object.keys(r.b).join() === 'file_path'));
ok('[ESTADO] "enviado" nos itens e contagem; progresso chegou a 100%', (await A.up.items())[0].state === 'sent' && A.up.getState().counts.sent === 1 && seen.at(-1) === 100 && A.up.getState().status === 'idle');
const nP = posts(A); await A.up.run(); await A.eng.run(); await A.up.run();
ok('[DUPLICADO] rodar de novo (e sincronizar metadados no meio) NÃO reenvia: nenhum POST novo, file_path e cloudFile intactos, sem conflitos', posts(A) === nP && (await objs()).length === 1 && (await A.st.get('books', b1.id)).cloudFile?.path === path && A.eng.getState().conflicts === 0 && (await fp(b1.id)) === path);

/* ---- U4-U6: arquivo inválido, acima do limite, MIME ---- */
const bad = await addBook(A.st, { title: 'Não é PDF', blob: new Blob(['Olá, isto é texto puro. '.repeat(30)], { type: 'application/pdf' }) });
const big = await addBook(A.st, { title: 'Gigante', blob: new Blob([new Uint8Array(MAX_BYTES + 1)], { type: 'application/pdf' }) });
await A.eng.run(); const pBad = posts(A); await A.up.run();
const eb = await A.st.get('books', bad.id), eg = await A.st.get('books', big.id);
ok('[INVÁLIDO] arquivo que não é PDF: erro definitivo "invalid-pdf", nada enviado, PDF local preservado, file_path nulo', eb.upErr?.code === 'invalid-pdf' && posts(A) === pBad && (await A.st.get('files', bad.id)) && (await fp(bad.id)) === null);
ok('[LIMITE] 50 MiB + 1 byte: erro "too-large" ANTES de usar a rede (nenhum POST), arquivo local preservado', eg.upErr?.code === 'too-large' && /50 MB/.test(eg.upErr.msg) && posts(A) === pBad && (await A.st.get('files', big.id)).blob.size === MAX_BYTES + 1 && (await fp(big.id)) === null);
const items = await A.up.items(); ok('[ESTADO] estado "erro" com mensagem em português e contagem', items.find((i) => i.id === bad.id).state === 'error' && A.up.getState().counts.error === 2);
const nr = posts(A); await A.up.run(); ok('[RETENTATIVA SEGURA] erro definitivo NÃO é repetido sozinho (nenhum POST novo a cada rodada)', posts(A) === nr);
await A.up.retry(bad.id); ok('[RETENTATIVA] "Tentar novamente" reavalia e registra o erro de novo (continua inválido), sem enviar', (await A.st.get('books', bad.id)).upErr?.code === 'invalid-pdf' && posts(A) === nr);
await A.st.mutate('books', bad.id, (b) => { b.deletedAt = Date.now(); }); await A.st.mutate('books', big.id, (b) => { b.deletedAt = Date.now(); });
const edge = await addBook(A.st, { title: 'No limite', blob: new Blob(['%PDF-1.4\n', new Uint8Array(MAX_BYTES - 9)], { type: 'application/pdf' }) }); await A.eng.run(); await A.up.run();
ok('[LIMITE] arquivo com EXATAMENTE 50 MiB é aceito e enviado (limite do bucket é inclusivo)', edge.blob.size === MAX_BYTES && (await fp(edge.id)) === `${A.uid}/${edge.id}.pdf` && (await objs()).find((o) => o.name.endsWith(edge.id + '.pdf'))?.size === MAX_BYTES);
await post('/__rest/config', { limit: 300 }); const small = await addBook(A.st, { title: 'Servidor recusa', blob: pdf(900) }); await A.eng.run(); await A.up.run();
ok('[LIMITE no servidor] 413 do Storage (limite menor que o local): erro "too-large", nada gravado, file_path nulo, PDF local intacto', (await A.st.get('books', small.id)).upErr?.code === 'too-large' && (await fp(small.id)) === null && (await A.st.get('files', small.id)));
await post('/__rest/config', { limit: MAX_BYTES, reject_mime: true }); const mm = await addBook(A.st, { title: 'MIME', blob: pdf(50) }); await A.eng.run(); await A.up.run(); await post('/__rest/config', { reject_mime: false });
ok('[MIME] 415 do Storage: erro "invalid-mime", file_path nulo', (await A.st.get('books', mm.id)).upErr?.code === 'invalid-mime' && (await fp(mm.id)) === null);
for (const x of [small, mm]) await A.st.mutate('books', x.id, (b) => { b.deletedAt = Date.now(); });

/* ---- U7: falhas de conexão e retentativas ---- */
const n1 = await addBook(A.st, { title: 'Rede' }); await A.eng.run(); A.setNet(false); await A.up.run();
ok('[REDE] offline: status "offline", sem erro definitivo, PDF local e pendência preservados, file_path nulo', A.up.getState().status === 'offline' && !(await A.st.get('books', n1.id)).upErr && (await A.st.get('files', n1.id)) && (await fp(n1.id)) === null && (await A.up.items()).find((i) => i.id === n1.id).state === 'pending');
A.setNet(true); await A.up.run(); ok('[REDE] conexão de volta: envia sem intervenção e confirma', (await fp(n1.id)) === `${A.uid}/${n1.id}.pdf` && A.up.getState().status === 'idle');
const n2 = await addBook(A.st, { title: 'Servidor 500' }); await A.eng.run(); await post('/__rest/fail', { phase: 'before', n: 1, method: 'POST', status: 503, target: 'storage' }); await A.up.run();
ok('[500] servidor devolve 503 no envio: status "error" (repetível), sem erro definitivo, nada gravado, file_path nulo', A.up.getState().status === 'error' && !(await A.st.get('books', n2.id)).upErr && (await fp(n2.id)) === null && !(await objs()).some((o) => o.name.includes(n2.id)));
await A.up.run(); ok('[500] nova rodada conclui o envio', (await fp(n2.id)) === `${A.uid}/${n2.id}.pdf`);
const n3 = await addBook(A.st, { title: 'Resposta perdida (POST)' }); await A.eng.run(); await post('/__rest/fail', { phase: 'after', n: 1, method: 'POST', status: 504, target: 'storage' }); await A.up.run();
const pa = posts(A); ok('[RESPOSTA PERDIDA] o Storage gravou o arquivo mas o app não soube: objeto existe, file_path ainda nulo', (await objs()).some((o) => o.name.includes(n3.id)) && (await fp(n3.id)) === null);
await A.up.run(); ok('[RESPOSTA PERDIDA] rodada seguinte NÃO reenvia os bytes (HEAD acha o objeto): só confirma file_path', posts(A) === pa && (await fp(n3.id)) === `${A.uid}/${n3.id}.pdf` && (await objs()).filter((o) => o.name.includes(n3.id)).length === 1);
const n4 = await addBook(A.st, { title: 'Resposta perdida (PATCH)' }); await A.eng.run(); await post('/__rest/fail', { phase: 'after', n: 1, method: 'PATCH', status: 504 }); await A.up.run();
ok('[RESPOSTA PERDIDA] PATCH de file_path gravou mas a resposta se perdeu: app mantém pendente', (await fp(n4.id)) !== null && !(await A.st.get('books', n4.id)).cloudFile);
const pb = posts(A), hb = heads(A); await A.up.run(); ok('[RESPOSTA PERDIDA] rodada seguinte adota o file_path existente SEM POST e SEM HEAD', posts(A) === pb && heads(A) === hb && (await A.st.get('books', n4.id)).cloudFile?.path === `${A.uid}/${n4.id}.pdf`);

/* ---- U8: duplicidade entre aparelhos e conflitos de objeto ---- */
const B = await device('envio@example.com');   // outro aparelho, mesma conta, mesmos livros (backup restaurado)
const shared = await addBook(A.st, { title: 'Compartilhado' }); await A.eng.run();
await B.st.put('books', { ...(await A.st.get('books', shared.id)), remote: undefined, cloudFile: undefined, syncPending: 1 }); await B.st.put('files', { id: shared.id, blob: shared.blob });
await post('/__rest/fail', { phase: 'before', n: 1, method: 'PATCH', status: 500 }); await A.up.run();
ok('[DUPLICADO] A envia o objeto mas o PATCH falha (500): objeto no Storage, file_path nulo', (await objs()).some((o) => o.name.includes(shared.id)) && (await fp(shared.id)) === null);
await B.eng.run(); const pAll = posts(A) + posts(B); await B.up.run();
ok('[DUPLICADO] o outro aparelho (B) acha o objeto por HEAD, NÃO envia de novo e grava file_path', posts(A) + posts(B) === pAll && (await fp(shared.id)) === `${B.uid}/${shared.id}.pdf` && (await objs()).filter((o) => o.name.includes(shared.id)).length === 1);
await A.up.run(); ok('[DUPLICADO] A, ao rodar, adota o file_path que B gravou, sem POST', (await A.st.get('books', shared.id)).cloudFile && posts(A) + posts(B) === pAll);
const dif = await addBook(A.st, { title: 'Objeto diferente no caminho' }); await A.eng.run();
await fetch(`${MOCK}/storage/v1/object/pdfs/${A.uid}/${dif.id}.pdf`, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + await A.auth.getAccessToken(), 'Content-Type': 'application/pdf' }, body: pdf(77, 'z') });
const shaBefore = (await objs()).find((o) => o.name.includes(dif.id)).sha; const pp = posts(A); await A.up.run();
ok('[DUPLICADO] já existe OUTRO arquivo (tamanho diferente) no caminho: erro "remote-size-mismatch", NÃO sobrescreve (sem upsert), file_path nulo', (await A.st.get('books', dif.id)).upErr?.code === 'remote-size-mismatch' && (await objs()).find((o) => o.name.includes(dif.id)).sha === shaBefore && posts(A) === pp && (await fp(dif.id)) === null);
await post('/__rest/config', { wrap400: true }); const w4 = await addBook(A.st, { title: 'Duplicado via 400' }); await A.eng.run();
await fetch(`${MOCK}/storage/v1/object/pdfs/${A.uid}/${w4.id}.pdf`, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + await A.auth.getAccessToken(), 'Content-Type': 'application/pdf' }, body: w4.blob });
const hBefore = heads(A); await A.up.run(); await post('/__rest/config', { wrap400: false });
ok('[DUPLICADO] Storage que devolve o código só no corpo (HTTP 400 + statusCode 409) também é entendido', (await fp(w4.id)) === `${A.uid}/${w4.id}.pdf` && heads(A) > hBefore);

/* ---- U9: sessão expirada ---- */
const s1 = await addBook(A.st, { title: 'Sessão' }); await A.eng.run(); const sid = JSON.parse(Buffer.from(A.sess().access_token.split('.')[1], 'base64url').toString()).session_id;
await post('/__rest/revoke_token', { session_id: sid }); const px = posts(A); await A.up.run();
ok('[SESSÃO] sessão expirada/revogada (401): status "auth", nenhum erro definitivo no livro, nada enviado, PDF local intacto', A.up.getState().status === 'auth' && !(await A.st.get('books', s1.id)).upErr && posts(A) === px && (await A.st.get('files', s1.id)) && (await fp(s1.id)) === null);
await A.auth.signIn('envio@example.com', PW); await A.up.run(); ok('[SESSÃO] após entrar de novo o envio pendente é concluído', (await fp(s1.id)) === `${A.uid}/${s1.id}.pdf`);

/* ---- U10: sem autorização / conta errada ---- */
const U = await device('outro@example.com'); const x1 = await addBook(U.st, { title: 'Da outra conta' }); await U.eng.run(); await U.up.run();
const rewritten = await device('outro@example.com', { store: U.st, rewrite: (u) => u.replace(U.uid, A.uid) }); const x2 = await addBook(U.st, { title: 'Pasta alheia' }); await rewritten.eng.run();
await rewritten.up.run();
ok('[AUTORIZAÇÃO] tentativa de gravar na pasta de OUTRO usuário: Storage recusa (403) => erro "forbidden", nada criado na pasta alheia, file_path nulo', (await U.st.get('books', x2.id)).upErr?.code === 'forbidden' && !(await objs()).some((o) => o.name.includes(x2.id)) && (await fp(x2.id, U.uid)) === null);
ok('[AUTORIZAÇÃO] o livro legítimo da mesma conta (caminho correto) foi enviado normalmente', (await fp(x1.id, U.uid)) === `${U.uid}/${x1.id}.pdf`);
const wst = memStore(), wid = uuid(); await wst.put('books', { id: wid, name: 'w.pdf', size: pdf(40).size, title: 'W', sha256: 'b'.repeat(64), remote: { p: {}, m: {}, d: {} }, deletedAt: null }); await wst.put('files', { id: wid, blob: pdf(40) });
const wrongId = await device('outro@example.com', { store: wst, getUserId: () => uuid() }); const pw0 = posts(wrongId); await wrongId.up.run();
ok('[CONTA] identificador de usuário que não bate com o token: bloqueia antes de qualquer envio', wrongId.up.getState().status === 'auth' && posts(wrongId) === pw0);
const forged = memStore(); const xid = uuid(); await forged.put('books', { id: xid, name: 'f.pdf', size: 50, title: 'Forjado', sha256: 'a'.repeat(64), remote: { p: {}, m: {}, d: {} }, deletedAt: null }); await forged.put('files', { id: xid, blob: pdf(40) }); await forged.setMeta('owner', { userId: U.uid, at: 1 });
const FG = await device('outro@example.com', { store: forged }); await FG.up.run();
ok('[AUTORIZAÇÃO] livro que NÃO existe na conta atual (RLS devolve vazio): não envia nada', posts(FG) === 0 && !(await objs()).some((o) => o.name.includes(xid)));
const pend = await addBook(A.st, { title: 'Pendente para troca de conta' }); await A.eng.run();
const swapStore = memStore(); for (const k of ['books', 'files', 'meta']) for (const [i, v] of A.st.T[k]) swapStore.T[k].set(i, structuredClone(v));
const SW = await device('outro@example.com', { store: swapStore }); const ps = posts(SW); await SW.up.run();
ok('[CONTA] biblioteca local vinculada à conta A aberta com a conta B: envio BLOQUEADO, nenhum arquivo enviado e nada local apagado', SW.up.getState().status === 'blocked' && posts(SW) === ps && swapStore.T.files.size === A.st.T.files.size);

/* ---- U11: aborto, concorrência com leitura/sincronização, outros estados ---- */
await post('/__rest/config', { slow: 1.2 }); const ab = await addBook(A.st, { title: 'Abortado' }); await A.eng.run(); const pr = A.up.run(); await sleep(400); A.up.abort(); await pr;
ok('[ABORTO] sair da conta/abortar durante o envio: execução termina limpa, sem erro definitivo e sem file_path; PDF local intacto', A.up.getState().status === 'idle' && !(await A.st.get('books', ab.id)).upErr && (await A.st.get('files', ab.id)) && (await fp(ab.id)) === null);
await sleep(1500); await post('/__rest/config', { slow: 0 }); const pc = posts(A), existed = (await objs()).some((o) => o.name.includes(ab.id)); await A.up.run();
const postsOf = async (id) => (await srv()).log.filter((l) => l.t === 'storage' && l.m === 'POST' && String(l.q.path).includes(id)).length;
ok('[ABORTO] depois, conclui sem duplicar: se o servidor chegou a gravar o objeto ele é reaproveitado (sem reenvio); se não chegou, é enviado uma única vez', (await fp(ab.id)) === `${A.uid}/${ab.id}.pdf` && (await objs()).filter((o) => o.name.includes(ab.id)).length === 1 && (await postsOf(ab.id)) === (existed ? 1 : 2), `existed=${existed} posts=${await postsOf(ab.id)}`);
await post('/__rest/config', { slow: 0.8 }); const cc = await addBook(A.st, { title: 'Concorrência' }); await A.eng.run(); const t0 = Date.now(); const upP = A.up.run();
await sleep(150); await A.st.mutate('books', cc.id, (b) => { b.page = 4; b.pct = 44; b.progressAt = Date.now(); b.updatedAt = Date.now(); b.syncPending = 1; }); const tSync = Date.now(); await A.eng.run(); const syncMs = Date.now() - tSync; await upP;
ok('[CONCORRÊNCIA] durante um envio lento, a leitura (IndexedDB) e a sincronização de progresso continuam funcionando sem esperar o upload', syncMs < 600 && (await books()).find((b) => b.id === cc.id && b.user_id === A.uid).page === 4 && (await fp(cc.id)) !== null, 'syncMs=' + syncMs);
await post('/__rest/config', { slow: 0 });
const del = await addBook(A.st, { title: 'Excluído', blob: pdf(30, 'q') }); await A.eng.run(); await A.st.mutate('books', del.id, (b) => { b.deletedAt = Date.now(); }); await A.up.run();
const noMeta = await addBook(A.st, { title: 'Sem metadados' }); await A.up.run();
ok('[ELEGIBILIDADE] livro excluído e livro cujos metadados ainda não subiram NÃO são enviados', !(await objs()).some((o) => o.name.includes(del.id) || o.name.includes(noMeta.id)));
const dupSha = await sha(pdf(10, 'd')), d1 = await addBook(A.st, { title: 'Dup 1', blob: pdf(10, 'd'), sha256: dupSha }), d2 = await addBook(A.st, { title: 'Dup 2', blob: pdf(10, 'd'), sha256: dupSha }); await A.eng.run(); await A.up.run();
ok('[DUPLICADO por hash] dois livros com o mesmo conteúdo: só o que subiu os metadados é enviado; o outro (só local) não gera upload', (await objs()).filter((o) => o.name.includes(d1.id) || o.name.includes(d2.id)).length === 1);
/* ---- U12: revisão — duplicidade só vale com HEAD confirmando; HEAD 404 × 403 × 5xx (404 é o ÚNICO "não existe") ---- */
await A.eng.run(); await A.up.run(); await post('/__rest/config', { head_seq: [] });   // zera pendências para a sequência forçada de HEAD só afetar o livro do teste
const putObj = async (d, b) => fetch(`${MOCK}/storage/v1/object/pdfs/${d.uid}/${b.id}.pdf`, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + await d.auth.getAccessToken(), 'Content-Type': 'application/pdf' }, body: b.blob });
const seqHead = (a) => post('/__rest/config', { head_seq: a }), clientPosts = (d, id) => d.reqs.filter((r) => r.m === 'POST' && r.u.includes(id)).length;
const filePatches = (d, id) => d.reqs.filter((r) => r.m === 'PATCH' && r.b && 'file_path' in r.b && r.u.includes('id=eq.' + id)).length, objSha = async (id) => (await objs()).find((o) => o.name.includes(id))?.sha;
const newBook = async (title, withObj) => { const b = await addBook(A.st, { title }); await A.eng.run(); if (withObj) await putObj(A, b); return b; };
const P = (b) => `${A.uid}/${b.id}.pdf`;
// (a) POST 409 + HEAD 200 => adota o arquivo
const rva = await newBook('409 + HEAD 200', true); await seqHead([404, 'real']); await A.up.run();
ok('[REVISÃO a] POST 409 seguido de HEAD 200: ADOTA o arquivo existente (file_path gravado, 1 objeto, conteúdo do objeto intacto, sem sobrescrever)', clientPosts(A, rva.id) === 1 && (await fp(rva.id)) === P(rva) && (await A.st.get('books', rva.id)).cloudFile?.path === P(rva) && (await objs()).filter((o) => o.name.includes(rva.id)).length === 1 && await objSha(rva.id) === await sha(rva.blob) && filePatches(A, rva.id) === 1);
// (b) POST 409 + HEAD 404 => NÃO grava file_path; recuperável
const rvb = await newBook('409 + HEAD 404', true); const shaB = await objSha(rvb.id); await seqHead([404, 404]); await A.up.run();
ok('[REVISÃO b] POST 409 seguido de HEAD 404: NÃO atualiza file_path (nenhum PATCH, linha segue nula, sem cloudFile), objeto existente intacto, sem erro definitivo (recuperável)', clientPosts(A, rvb.id) === 1 && filePatches(A, rvb.id) === 0 && (await fp(rvb.id)) === null && !(await A.st.get('books', rvb.id)).cloudFile && !(await A.st.get('books', rvb.id)).upErr && A.up.getState().status === 'error' && await objSha(rvb.id) === shaB && (await A.st.get('files', rvb.id)));
await seqHead([]); await A.up.run();
ok('[REVISÃO b] recuperação: na rodada seguinte o HEAD (200) acha o objeto, NÃO reenvia (1 POST no total) e só então grava file_path', clientPosts(A, rvb.id) === 1 && filePatches(A, rvb.id) === 1 && (await fp(rvb.id)) === P(rvb) && (await A.st.get('books', rvb.id)).cloudFile?.path === P(rvb));
const rvb2 = await newBook('409 + HEAD 404 persistente', true);
for (let i = 0; i < 3; i++) { await seqHead([404, 404]); await A.up.run(); const e = (await A.st.get('books', rvb2.id)).upErr; if (i < 2) ok(`[REVISÃO b] contradição persistente, tentativa ${i + 1}/3: continua recuperável (sem erro definitivo, sem file_path)`, !e && (await fp(rvb2.id)) === null && filePatches(A, rvb2.id) === 0); }
const eb2 = (await A.st.get('books', rvb2.id)).upErr;
ok('[REVISÃO b] depois de 3 tentativas a contradição vira erro "duplicate-unverified" (sem laço infinito), ainda SEM file_path e SEM PATCH', eb2?.code === 'duplicate-unverified' && (await fp(rvb2.id)) === null && filePatches(A, rvb2.id) === 0 && (await objs()).filter((o) => o.name.includes(rvb2.id)).length === 1);
await seqHead([]);
// (c) POST 409 + HEAD 500 => transitório
const rvc = await newBook('409 + HEAD 500', true); await seqHead([404, 500]); await A.up.run();
ok('[REVISÃO c] POST 409 seguido de HEAD 500: NÃO atualiza file_path, não vira erro definitivo, status "error" (repetível)', clientPosts(A, rvc.id) === 1 && filePatches(A, rvc.id) === 0 && (await fp(rvc.id)) === null && !(await A.st.get('books', rvc.id)).upErr && A.up.getState().status === 'error' && !(await A.st.get('books', rvc.id)).cloudFile);
await seqHead([]); await A.up.run();
ok('[REVISÃO c] retentativa: HEAD 200 acha o objeto, sem novo POST (1 no total), grava file_path', clientPosts(A, rvc.id) === 1 && (await fp(rvc.id)) === P(rvc) && (await A.st.get('books', rvc.id)).cloudFile);
// (d) HEAD 403 => nem "inexistente" nem file_path
const rvd1 = await newBook('HEAD 403 antes do POST', false); await seqHead([403]); await A.up.run(); const e1 = (await A.st.get('books', rvd1.id)).upErr;
ok('[REVISÃO d] HEAD 403 antes de enviar: NÃO é tratado como "não existe" => nenhum POST, nenhum PATCH, nada criado; erro "head-forbidden"; PDF local intacto', e1?.code === 'head-forbidden' && clientPosts(A, rvd1.id) === 0 && filePatches(A, rvd1.id) === 0 && !(await objs()).some((o) => o.name.includes(rvd1.id)) && (await fp(rvd1.id)) === null && (await A.st.get('files', rvd1.id)));
const rvd2 = await newBook('409 + HEAD 403', true); await seqHead([404, 403]); await A.up.run(); const e2 = (await A.st.get('books', rvd2.id)).upErr;
ok('[REVISÃO d] POST 409 seguido de HEAD 403: NÃO grava file_path (nenhum PATCH); erro "head-forbidden"; objeto existente intacto', e2?.code === 'head-forbidden' && filePatches(A, rvd2.id) === 0 && (await fp(rvd2.id)) === null && (await objs()).filter((o) => o.name.includes(rvd2.id)).length === 1);
// 400 e 404 = AUSENTE (comportamento do Storage real e de exists() do storage-js): permitem o envio
const rvd3 = await newBook('HEAD 400 antes do POST', false); await seqHead([400]); await A.up.run();
ok('[REVISÃO] HEAD 400 antes do POST = objeto ausente: o envio É permitido (1 POST, file_path gravado depois, sem erro)', clientPosts(A, rvd3.id) === 1 && (await fp(rvd3.id)) === P(rvd3) && !(await A.st.get('books', rvd3.id)).upErr && (await A.st.get('books', rvd3.id)).cloudFile?.path === P(rvd3) && (await objs()).filter((o) => o.name.includes(rvd3.id)).length === 1);
const rvd3b = await newBook('HEAD 404 antes do POST', false); await seqHead([404]); await A.up.run();
ok('[REVISÃO] HEAD 404 antes do POST = objeto ausente: o envio É permitido (1 POST, file_path gravado depois, sem erro)', clientPosts(A, rvd3b.id) === 1 && (await fp(rvd3b.id)) === P(rvd3b) && !(await A.st.get('books', rvd3b.id)).upErr);
const rv400 = await newBook('409 + HEAD 400', true); const sha400 = await objSha(rv400.id); await seqHead([404, 400]); await A.up.run();
ok('[REVISÃO] POST 409 seguido de HEAD 400: NÃO há PATCH, file_path segue nulo, objeto existente intacto, sem erro definitivo (recuperável)', clientPosts(A, rv400.id) === 1 && filePatches(A, rv400.id) === 0 && (await fp(rv400.id)) === null && !(await A.st.get('books', rv400.id)).cloudFile && !(await A.st.get('books', rv400.id)).upErr && A.up.getState().status === 'error' && await objSha(rv400.id) === sha400);
await seqHead([]); await A.up.run();
ok('[REVISÃO] ... na rodada seguinte HEAD 200 acha o objeto, não reenvia (1 POST no total) e só então grava file_path', clientPosts(A, rv400.id) === 1 && filePatches(A, rv400.id) === 1 && (await fp(rv400.id)) === P(rv400));
const rv500 = await newBook('HEAD 500', false); await seqHead([500]); await A.up.run();
ok('[REVISÃO] HEAD 500 antes do POST: NÃO envia (nenhum POST/PATCH), sem erro definitivo, status "error"; depois envia (retentativa permitida)', clientPosts(A, rv500.id) === 0 && filePatches(A, rv500.id) === 0 && !(await A.st.get('books', rv500.id)).upErr && A.up.getState().status === 'error' && (await fp(rv500.id)) === null);
await seqHead([]); await A.up.run(); ok('[REVISÃO] ... retentativa após o HEAD 500 conclui o envio (1 POST) e confirma', clientPosts(A, rv500.id) === 1 && (await fp(rv500.id)) === P(rv500));
const rv405 = await newBook('HEAD 405 (inesperado)', false); await seqHead([405]); await A.up.run();
ok('[REVISÃO] HEAD com código inesperado (405) NUNCA é "ausente": nenhum POST/PATCH, erro "head-405"', (await A.st.get('books', rv405.id)).upErr?.code === 'head-405' && clientPosts(A, rv405.id) === 0 && filePatches(A, rv405.id) === 0);
const rvd4 = await newBook('HEAD 503 e 429', false); await seqHead([503]); await A.up.run(); const st503 = A.up.getState().status, np503 = clientPosts(A, rvd4.id);
await seqHead([429]); await A.up.run(); const st429 = A.up.getState().status;
ok('[REVISÃO] HEAD 503 e HEAD 429 antes do POST: falha transitória (status "error"), NENHUM POST/PATCH, sem erro definitivo', st503 === 'error' && st429 === 'error' && np503 === 0 && clientPosts(A, rvd4.id) === 0 && filePatches(A, rvd4.id) === 0 && !(await A.st.get('books', rvd4.id)).upErr);
await seqHead([]); await A.up.run(); ok('[REVISÃO] passada a falha transitória, o livro é enviado normalmente (1 POST) e confirmado', clientPosts(A, rvd4.id) === 1 && (await fp(rvd4.id)) === P(rvd4));
const rvd5 = await newBook('HEAD 408', false); await seqHead([408]); await A.up.run();
ok('[REVISÃO] HEAD 408: falha transitória; nada enviado nem gravado', A.up.getState().status === 'error' && clientPosts(A, rvd5.id) === 0 && !(await A.st.get('books', rvd5.id)).upErr && (await fp(rvd5.id)) === null); await seqHead([]); await A.up.run();
ok('[REVISÃO] comportamento preservado: nenhum objeto foi sobrescrito em todo o bloco (cada objeto tem 1 POST aceito e sem x-upsert)', (await srv()).log.filter((l) => l.t === 'storage' && l.m === 'POST').every((l) => l.body.upsert !== 'true') && (await objs()).every((o) => o.size > 0));
/* registro sem arquivo (ex.: restaurado de um backup sem PDFs): não é erro e sobe quando o PDF voltar */
{ await post('/__rest/config', { limit: MAX_BYTES, reject_mime: false });
  const nf = await addBook(A.st, { title: 'Sem arquivo' }); const keep = A.st.T.files.get(nf.id); A.st.T.files.delete(nf.id);
  await A.eng.run(); await A.up.run();
  const rec = await A.st.get('books', nf.id), item = (await A.up.items()).find((x) => x.id === nf.id);
  ok('[SEM ARQUIVO] nenhum envio, nenhum erro definitivo, item explica o motivo', !rec.upErr && (await fp(nf.id)) === null && item.note === 'o PDF não está neste aparelho', JSON.stringify([rec.upErr, item]));
  A.st.T.files.set(nf.id, keep); await A.up.run();
  ok('[SEM ARQUIVO] com o PDF de volta, o envio acontece normalmente', (await fp(nf.id)) === `${A.uid}/${nf.id}.pdf`); }
/* HQ nunca entra no envio de PDFs, mesmo no pior caso (registro marcado como já sincronizado e com arquivo) */
{ const hq = await addBook(A.st, { title: 'HQ' }); await A.st.mutate('books', hq.id, (b) => { b.format = 'cbz'; b.pageOrder = 1; b.remote = { p: {}, m: {}, d: {} }; });
  const antes = posts(A), nReqs = A.reqs.length; await A.up.run(); const rec = await A.st.get('books', hq.id);
  ok('[HQ] nenhum byte enviado, nenhuma consulta e nenhum erro gravado', posts(A) === antes && !A.reqs.slice(nReqs).some((r) => r.u.includes(hq.id)) && !rec.upErr && !rec.cloudFile);
  ok('[HQ] não aparece na lista nem nas contagens de PDFs', !(await A.up.items()).some((i) => i.id === hq.id)); }
ok('[GERAL] nenhuma requisição DELETE; nenhum upsert; nenhum download (GET de objeto); capas não enviadas', [A, B, U].flatMap((d) => d.reqs).every((r) => r.m !== 'DELETE') && (await srv()).log.filter((l) => l.t === 'storage').every((l) => l.m !== 'GET' && l.body?.upsert !== 'true') && (await books()).every((b) => b.cover_path === null) && (await objs()).every((o) => o.name.endsWith('.pdf')));
const bad2 = R.filter((x) => !x[1]); console.log(`\n${R.length - bad2.length}/${R.length} aprovados (servidor SIMULADO; nada disto foi executado contra o Supabase real)`); process.exit(bad2.length ? 1 : 0);
