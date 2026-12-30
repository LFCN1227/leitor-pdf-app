// Testes do MOTOR de sincronização (sync.js) em Node: HTTP REAL contra o servidor SIMULADO (mock_supabase.py) — NÃO é o Supabase real.
// O armazenamento local é um IndexedDB SIMULADO em memória (mesma interface do idbStore). Uso: MOCK_URL=http://localhost:9150 node engine.mjs
import { createAuth } from '../../auth.js';
import { createSync, planBook, planMark, computeHolds, bookRow } from '../../sync.js';
const MOCK = process.env.MOCK_URL || 'http://localhost:9150', KEY = 'sb_publishable_test_key_000000';
const R = []; const ok = (n, c, x = '') => { R.push([n, !!c]); console.log((c ? 'PASS ' : 'FAIL ') + n + (!c && x ? '  [' + x + ']' : '')); };
const post = (p, b) => fetch(MOCK + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }).then((r) => r.json());
const srv = () => fetch(MOCK + '/__rest/state').then((r) => r.json());
const uuid = () => crypto.randomUUID(), hex = () => [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, '0')).join('');
function memStore() {
  const T = { books: new Map(), marks: new Map(), files: new Map(), meta: new Map() }, c = (v) => structuredClone(v);
  return { T, all: async (s) => [...T[s].values()].map(c), get: async (s, k) => { const v = T[s].get(k); return v ? c(v) : undefined; }, put: async (s, v) => { T[s].set(v.id ?? v.key, c(v)); },
    mutate: async (s, id, fn) => { const v = T[s].get(id); if (!v) return; const x = c(v), o = fn(x); T[s].set(id, x); return o; },
    getMeta: async (k) => T.meta.get('sync:' + k)?.v, setMeta: async (k, v) => { T.meta.set('sync:' + k, { key: 'sync:' + k, v }); } };
}
const cloneStore = (st) => { const n = memStore(); for (const k of Object.keys(st.T)) for (const [id, v] of st.T[k]) n.T[k].set(id, structuredClone(v)); return n; };
const mkBook = (o = {}) => ({ id: uuid(), name: 'livro.pdf', size: 1000, title: 'livro', pages: 20, page: 1, pct: 0, last: 0, added: Date.now(), cover: null, sha256: hex(), updatedAt: Date.now(), progressAt: 0, deletedAt: null, syncPending: 1, ...o });
const mkMark = (bookId, page, o = {}) => ({ id: uuid(), bookId, page, created: Date.now(), updatedAt: Date.now(), deletedAt: null, syncPending: 1, ...o });
const addFile = (st, id) => st.T.files.set(id, { id, blob: 'PDF-' + id });   // o PDF local nunca pode ser tocado
const read = (st, id, page, at = Date.now()) => st.mutate('books', id, (b) => { b.page = page; b.pct = Math.round(page / b.pages * 100); b.progressAt = at; b.updatedAt = at; b.last = at; b.syncPending = 1; });
const rename = (st, id, t) => st.mutate('books', id, (b) => { b.title = t; b.updatedAt = Date.now(); b.syncPending = 1; });
const delBook = (st, id) => st.mutate('books', id, (b) => { b.deletedAt = Date.now(); b.updatedAt = b.deletedAt; b.syncPending = 1; });
async function device(email, pw, over = {}) {
  const mem = new Map(), storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const auth = createAuth({ url: MOCK, key: KEY, storage, locks: null }); await auth.init(); await auth.signIn(email, pw);
  const st = over.store || memStore(); let net = true; const reqs = [];
  const fetchImpl = async (u, i) => { if (!net) throw new TypeError('offline'); reqs.push({ m: i.method, u: String(u), b: i.body ? JSON.parse(i.body) : null }); return fetch(u, i); };
  const eng = createSync({ store: st, url: MOCK, key: KEY, getToken: () => auth.getAccessToken(), getUserId: () => auth.getState().user?.id, fetchImpl, onUnauthorized: () => auth.revalidate(true), timeoutMs: 5000 });
  return { st, eng, auth, reqs, setNet: (v) => { net = v; }, mem };
}
const reg = async (email, pw) => { await fetch(MOCK + '/auth/v1/signup', { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }) }); };
const PW = 'senha-Segura-123';
const rowOf = (s, id) => s.books.find((b) => b.id === id), mOf = (s, id) => s.marks.find((m) => m.id === id);

/* ============ A. lógica pura (planBook / planMark / holds) — sem rede ============ */
{
  const b = mkBook({ page: 5, pct: 25, progressAt: 100, title: 'x' }), Rm = { id: b.id, title: 'x', page: 5, pct: 25, progress_rev: 3, meta_rev: 1, delete_rev: 1, deleted_at: null, progress_at: new Date(100).toISOString(), last_opened_at: null, client_updated_at: new Date().toISOString() };
  let p = planBook({ ...b, remote: { p: { rev: 3, page: 5, pct: 25 }, m: { rev: 1, title: 'x' }, d: { rev: 1, deleted: false } } }, Rm);
  ok('[PURO] sem alteração local nem remota: nada a fazer', !p.conflicts.length && !Object.keys(p.push).length && !Object.keys(p.set).length);
  p = planBook({ ...b, page: 9, remote: { p: { rev: 3, page: 5, pct: 25 }, m: { rev: 1, title: 'x' }, d: { rev: 1, deleted: false } } }, Rm);
  ok('[PURO] só local alterou: empurra progresso com a revisão conhecida', p.push.p && p.snap.p.rev === 3 && !p.conflicts.length);
  p = planBook({ ...b, page: 4, pct: 20, remote: { p: { rev: 2, page: 4, pct: 20 }, m: { rev: 1, title: 'x' }, d: { rev: 1, deleted: false } } }, Rm);
  ok('[PURO] só o remoto avançou: adota o remoto', p.set.page === 5 && p.snap.p.rev === 3 && !p.conflicts.length);
  p = planBook({ ...b, page: 9, remote: { p: { rev: 2, page: 4, pct: 20 }, m: { rev: 1, title: 'x' }, d: { rev: 1, deleted: false } } }, Rm);
  ok('[PURO] local alterou E remoto avançou com valor diferente: CONFLITO, nada adotado', p.conflicts.length === 1 && p.conflicts[0].kind === 'progress' && p.set.page === undefined && p.snap.p === undefined);
  p = planBook({ ...b, page: 5, remote: { p: { rev: 2, page: 4, pct: 20 }, m: { rev: 1, title: 'x' }, d: { rev: 1, deleted: false } } }, Rm);
  ok('[PURO] mesma página nos dois lados (reenvio/resposta perdida): só adota a revisão, sem conflito', !p.conflicts.length && p.snap.p.rev === 3);
  p = planBook({ ...b, page: 1, pct: 0, progressAt: 0 }, { ...Rm, page: 12, pct: 60, progress_rev: 4 });
  ok('[PURO] 1º contato com livro nunca lido localmente: adota o progresso remoto', p.set.page === 12 && !p.conflicts.length);
  p = planBook({ ...b, page: 7, pct: 35, progressAt: 500 }, { ...Rm, page: 12, pct: 60, progress_rev: 4 });
  ok('[PURO] 1º contato com leitura local E remota diferentes: conflito (não escolhe sozinho)', p.conflicts.length === 1);
  p = planBook({ ...b, page: 7, pct: 35, progressAt: 500 }, { ...Rm, page: 1, pct: 0, progress_rev: 1 });
  ok('[PURO] 1º contato com remoto nunca lido (rev 1): envia o progresso local', p.push.p === true);
  p = planBook({ ...b, deletedAt: null, remote: { p: { rev: 3, page: 5, pct: 25 }, m: { rev: 1, title: 'x' }, d: { rev: 1, deleted: false } } }, { ...Rm, delete_rev: 2, deleted_at: new Date().toISOString() });
  ok('[PURO] excluído em outro aparelho, sem alteração local: adota a exclusão lógica', p.set.deletedAt > 0 && !p.conflicts.length);
  p = planBook({ ...b, page: 9, remote: { p: { rev: 3, page: 5, pct: 25 }, m: { rev: 1, title: 'x' }, d: { rev: 1, deleted: false } } }, { ...Rm, delete_rev: 2, deleted_at: new Date().toISOString() });
  ok('[PURO] excluído em outro aparelho COM leitura local não enviada: pergunta (conflito de exclusão)', p.conflicts.some((c) => c.kind === 'delete'));
  const m = mkMark(b.id, 3); let pm = planMark({ ...m, remote: { rev: 1, deleted: false } }, { id: m.id, rev: 2, deleted_at: new Date().toISOString(), client_updated_at: new Date().toISOString() });
  ok('[PURO] marcador excluído remotamente vence cópia local antiga', pm.set.deletedAt > 0 && !pm.conflicts.length);
  pm = planMark({ ...m, deletedAt: Date.now(), remote: { rev: 1, deleted: false } }, { id: m.id, rev: 2, deleted_at: null, client_updated_at: new Date().toISOString() });
  ok('[PURO] marcador: exclusão local × reativação remota => conflito', pm.conflicts.length === 1);
  const h = computeHolds([mkBook({ id: 'abc' }), mkBook({ sha256: null }), mkBook({ sha256: 'a'.repeat(64), progressAt: 5 }), mkBook({ sha256: 'a'.repeat(64) })]);
  ok('[PURO] holds: id inválido, sem hash e duplicata de conteúdo (um livro sobe, o outro fica local)', [...h.values()].filter((v) => v === 'bad-id').length === 1 && [...h.values()].includes('no-hash') && [...h.values()].filter((v) => v.startsWith('duplicate-of:')).length === 1);
}

/* ============ B. contra o servidor SIMULADO ============ */
await post('/__reset', { confirm_email: false }); await post('/__rest/reset');
const E1 = 'leitora@example.com'; await reg(E1, PW); await reg('outra@example.com', PW);

// --- [1] primeiro login com biblioteca local existente + [2] sincronização inicial ---
const A = await device(E1, PW);
const b1 = mkBook({ title: 'Cálculo', name: 'calculo.pdf' }), b2 = mkBook({ title: 'Física', name: 'fisica.pdf', page: 4, pct: 20, progressAt: 1000, last: 1000 }), b3 = mkBook({ title: 'Quimica', name: 'q.pdf' });
for (const b of [b1, b2, b3]) { await A.st.put('books', b); addFile(A.st, b.id); }
const m1 = mkMark(b2.id, 4), m2 = mkMark(b2.id, 7); await A.st.put('marks', m1); await A.st.put('marks', m2);
await A.eng.run(); let S = await srv();
ok('[1-2] primeiro login com biblioteca local: 3 livros e 2 marcadores subiram', S.books.length === 3 && S.marks.length === 2 && A.eng.getState().status === 'ok');
ok('[2] campos preservados: id, título, nome, tamanho, páginas, progresso, sha256', (() => { const r = rowOf(S, b2.id); return r && r.title === 'Física' && r.name === 'fisica.pdf' && r.size_bytes === 1000 && r.pages === 20 && r.page === 4 && r.pct === 20 && r.sha256 === b2.sha256; })());
ok('[2] NENHUM PDF/capa foi enviado: file_path e cover_path são nulos; só /rest/v1/books|marks foi chamado', S.books.every((r) => r.file_path === null && r.cover_path === null) && A.reqs.every((r) => /\/rest\/v1\/(books|marks)/.test(r.u) && !/storage/.test(r.u)));
ok('[2] revisões iniciais = 1 e snapshot local gravado (syncPending zerado)', S.books.every((r) => r.progress_rev === 1 && r.meta_rev === 1 && r.delete_rev === 1) && (await A.st.all('books')).every((b) => b.remote && b.syncPending === 0) && (await A.st.all('marks')).every((m) => m.remote?.rev === 1 && m.syncPending === 0));
ok('[2] PDFs locais intactos (store files não foi tocado)', A.st.T.files.size === 3 && [...A.st.T.files.values()].every((f) => f.blob.startsWith('PDF-')));
// --- [13] repetição sem duplicar ---
const nBefore = A.reqs.filter((r) => r.m === 'POST' || r.m === 'PATCH').length; await A.eng.run(); await A.eng.run();
S = await srv(); ok('[13] sincronizar de novo (2x) NÃO duplica nem reenvia: ainda 3 livros/2 marcadores e nenhum POST/PATCH novo', S.books.length === 3 && S.marks.length === 2 && A.reqs.filter((r) => r.m === 'POST' || r.m === 'PATCH').length === nBefore);

// --- [3] cadastro de livro, [4] metadados, [5] progresso ---
const b4 = mkBook({ title: 'Novo', name: 'novo.pdf' }); await A.st.put('books', b4); addFile(A.st, b4.id); await A.eng.run();
ok('[3] livro novo cadastrado depois do login sobe uma vez', (await srv()).books.length === 4);
await rename(A.st, b1.id, 'Cálculo I'); await A.eng.run(); S = await srv();
ok('[4] renomear: PATCH com base_revs.meta=1; servidor sobe meta_rev para 2', rowOf(S, b1.id).title === 'Cálculo I' && rowOf(S, b1.id).meta_rev === 2 && A.reqs.filter((r) => r.m === 'PATCH').pop().b.base_revs.meta === 1);
await read(A.st, b1.id, 9); await A.eng.run(); S = await srv();
ok('[5] progresso: page/pct no servidor e progress_rev 2; local guarda a nova revisão', rowOf(S, b1.id).page === 9 && rowOf(S, b1.id).progress_rev === 2 && (await A.st.get('books', b1.id)).remote.p.rev === 2);
await read(A.st, b1.id, 10); await A.eng.run(); await read(A.st, b1.id, 11); await A.eng.run(); S = await srv();
ok('[5] várias leituras seguidas: progress_rev acompanha (4) sem conflito consigo mesmo', rowOf(S, b1.id).progress_rev === 4 && rowOf(S, b1.id).page === 11 && A.eng.getState().conflicts === 0);

// --- [6] marcadores: criar, excluir (lógico), reativar ---
const m3 = mkMark(b1.id, 5); await A.st.put('marks', m3); await A.eng.run();
ok('[6] marcador criado sobe com rev 1', mOf(await srv(), m3.id)?.rev === 1);
await A.st.mutate('marks', m3.id, (m) => { m.deletedAt = Date.now(); m.updatedAt = Date.now(); m.syncPending = 1; }); await A.eng.run(); S = await srv();
ok('[6] marcador excluído: exclusão LÓGICA (linha continua, deleted_at preenchido, rev 2, base_rev enviada)', mOf(S, m3.id).deleted_at && mOf(S, m3.id).rev === 2 && A.reqs.filter((r) => r.m === 'PATCH').pop().b.base_rev === 1);
await A.st.mutate('marks', m3.id, (m) => { m.deletedAt = null; m.updatedAt = Date.now(); m.syncPending = 1; }); await A.eng.run(); S = await srv();
ok('[6] marcador reativado (mesmo id): deleted_at nulo e rev 3', mOf(S, m3.id).deleted_at === null && mOf(S, m3.id).rev === 3);

// --- [7] exclusão lógica de livro ---
await delBook(A.st, b3.id); await A.eng.run(); S = await srv();
ok('[7] livro excluído: servidor mantém a linha com deleted_at e delete_rev 2; PDF local NÃO apagado', rowOf(S, b3.id).deleted_at && rowOf(S, b3.id).delete_rev === 2 && A.st.T.files.has(b3.id) && S.books.length === 4);
await A.st.mutate('books', b3.id, (b) => { b.deletedAt = null; b.updatedAt = Date.now(); b.syncPending = 1; }); await A.eng.run(); S = await srv();
ok('[7] reativar livro (reimportar): delete_rev 3, deleted_at nulo', rowOf(S, b3.id).deleted_at === null && rowOf(S, b3.id).delete_rev === 3);

// --- [8-9] offline e retorno da conexão; [15-16] falhas de conexão sem perda ---
A.setNet(false); await read(A.st, b2.id, 12); await rename(A.st, b2.id, 'Física Geral'); const mo = mkMark(b2.id, 12); await A.st.put('marks', mo); await A.eng.run();
ok('[8] offline: status "offline", nada enviado, alterações continuam no IndexedDB e pendentes', A.eng.getState().status === 'offline' && (await A.st.get('books', b2.id)).page === 12 && (await A.st.get('books', b2.id)).title === 'Física Geral' && (await A.st.get('marks', mo.id)).syncPending === 1 && A.eng.getState().pending >= 2);
A.setNet(true); await A.eng.run(); S = await srv();
ok('[9] conexão de volta: leitura, título e marcador novo sobem; pendências zeradas', rowOf(S, b2.id).page === 12 && rowOf(S, b2.id).title === 'Física Geral' && !!mOf(S, mo.id) && A.eng.getState().pending === 0 && A.eng.getState().status === 'ok');
await post('/__rest/fail', { phase: 'before', n: 1, method: 'PATCH', status: 500 }); await read(A.st, b2.id, 13); await A.eng.run();
ok('[15-16] servidor devolve 500 durante a escrita: status erro, página 13 continua local e pendente', A.eng.getState().status === 'error' && (await A.st.get('books', b2.id)).page === 13 && (await A.st.get('books', b2.id)).syncPending === 1 && rowOf(await srv(), b2.id).page === 12);
await A.eng.run(); ok('[15-16] nova rodada conclui o envio (nada se perdeu)', rowOf(await srv(), b2.id).page === 13 && A.eng.getState().status === 'ok');
await post('/__rest/fail', { phase: 'after', n: 1, method: 'PATCH', status: 504 }); await read(A.st, b2.id, 14); await A.eng.run();
ok('[15] RESPOSTA PERDIDA após o servidor gravar (PATCH): app não sabe, mantém pendente', A.eng.getState().status === 'error' && rowOf(await srv(), b2.id).page === 14 && (await A.st.get('books', b2.id)).syncPending === 1);
await A.eng.run(); S = await srv(); const lb = await A.st.get('books', b2.id);
ok('[15] na rodada seguinte o 409 é reconhecido como "meu próprio envio": adota a revisão, SEM conflito e sem reenviar', A.eng.getState().conflicts === 0 && lb.remote.p.rev === rowOf(S, b2.id).progress_rev && lb.syncPending === 0 && A.eng.getState().status === 'ok');
const b5 = mkBook({ title: 'Perdido', name: 'p.pdf' }); await A.st.put('books', b5); await post('/__rest/fail', { phase: 'after', n: 1, method: 'POST', status: 504 }); await A.eng.run();
ok('[15] RESPOSTA PERDIDA no cadastro (POST): livro existe no servidor mas o app ainda não sabe', A.eng.getState().status === 'error' || !!rowOf(await srv(), b5.id));
await A.eng.run(); S = await srv();
ok('[13-15] rodada seguinte: 23505 tratado, livro adotado, SEM duplicata (1 linha com esse id)', S.books.filter((r) => r.id === b5.id).length === 1 && (await A.st.get('books', b5.id)).remote && A.eng.getState().status === 'ok');

// --- [11-12] dois aparelhos (mesma conta), conflitos de revisão ---
const Bd = await device(E1, PW);   // aparelho B: biblioteca restaurada de backup (mesmos ids, sem snapshot remoto)
for (const id of [b1.id, b2.id]) { const x = await A.st.get('books', id); await Bd.st.put('books', { ...x, remote: undefined, syncPending: 1, page: 1, pct: 0, progressAt: 0, last: 0, title: x.name.replace('.pdf', ''), updatedAt: 1 }); addFile(Bd.st, id); }
await Bd.eng.run(); const bb1 = await Bd.st.get('books', b1.id), bb2 = await Bd.st.get('books', b2.id);
ok('[11] aparelho B (biblioteca restaurada): 1º contato adota o progresso e o título do A, sem conflito e sem sobrescrever o servidor', bb1.page === 11 && bb2.page === 14 && bb1.title === 'Cálculo I' && Bd.eng.getState().conflicts === 0 && rowOf(await srv(), b1.id).progress_rev === 4);
ok('[11] B recebeu os marcadores dos livros que possui e NÃO criou registro para livros que só existem na nuvem (b4,b5)', (await Bd.st.all('marks')).length === 4 && Bd.st.T.books.size === 2 && Bd.eng.getState().cloudOnly >= 3);
// conflito de progresso: ambos leem offline, A empurra, B sincroniza depois — relógio do B ADIANTADO 3h não pode decidir
Bd.setNet(false); await read(Bd.st, b1.id, 40, Date.now() + 3 * 3600e3); await Bd.eng.run(); await read(A.st, b1.id, 30); await A.eng.run(); Bd.setNet(true);
const before = rowOf(await srv(), b1.id); await Bd.eng.run(); const afterB = await Bd.st.get('books', b1.id), cf = await Bd.eng.conflicts();
ok('[12] conflito de revisão: B (página 40, relógio +3h) NÃO sobrescreve o servidor (página 30 do A segue); fica um conflito "progress"', rowOf(await srv(), b1.id).page === 30 && rowOf(await srv(), b1.id).progress_rev === before.progress_rev && cf.length === 1 && cf[0].kind === 'progress' && cf[0].local.page === 40 && cf[0].remote.page === 30);
ok('[12] no B nada local foi alterado (continua na pág. 40) e o status é "conflict"', afterB.page === 40 && Bd.eng.getState().status === 'conflict');
await Bd.eng.run(); ok('[12] repetir a sincronização não cria conflito duplicado nem reenvia às cegas (ainda 1 conflito, servidor igual)', (await Bd.eng.conflicts()).length === 1 && rowOf(await srv(), b1.id).page === 30);
await Bd.eng.resolveConflict(cf[0].key, 'remote'); const rb = await Bd.st.get('books', b1.id);
ok('[12] resolver "usar o outro aparelho": local vai para a pág. 30 e a versão perdida fica no log de conflitos', rb.page === 30 && (await Bd.eng.conflicts()).length === 0 && (await Bd.eng.conflictLog()).length === 1 && (await Bd.eng.conflictLog())[0].discarded.page === 40);
await read(Bd.st, b1.id, 31); await read(A.st, b1.id, 50); await A.eng.run(); await Bd.eng.run(); const cf2 = await Bd.eng.conflicts();
ok('[12] novo conflito (B 31 × A 50)', cf2.length === 1);
await Bd.eng.resolveConflict(cf2[0].key, 'local'); await Bd.eng.run();
ok('[12] resolver "manter este aparelho": o B envia a pág. 31 com a revisão ATUAL e o servidor passa a ter 31', rowOf(await srv(), b1.id).page === 31 && (await Bd.eng.conflicts()).length === 0);
await A.eng.run(); ok('[11] A recebe a pág. 31 do B na próxima rodada', (await A.st.get('books', b1.id)).page === 31);
// conflito de título
Bd.setNet(false); await rename(Bd.st, b1.id, 'Título do B'); await rename(A.st, b1.id, 'Título do A'); await A.eng.run(); Bd.setNet(true); await Bd.eng.run();
ok('[12] renomear nos dois aparelhos: conflito "meta"; servidor mantém "Título do A"', (await Bd.eng.conflicts()).some((c) => c.kind === 'meta') && rowOf(await srv(), b1.id).title === 'Título do A' && (await Bd.st.get('books', b1.id)).title === 'Título do B');
await Bd.eng.resolveConflict((await Bd.eng.conflicts()).find((c) => c.kind === 'meta').key, 'remote');
// exclusão x leitura
await delBook(A.st, b2.id); await A.eng.run(); await read(Bd.st, b2.id, 17); await Bd.eng.run();
ok('[12] excluído no A enquanto o B tem leitura não enviada: conflito "delete" (perguntar "restaurar livro?"), B não esconde o livro sozinho', (await Bd.eng.conflicts()).some((c) => c.kind === 'delete') && !(await Bd.st.get('books', b2.id)).deletedAt);
await Bd.eng.resolveConflict((await Bd.eng.conflicts()).find((c) => c.kind === 'delete').key, 'local'); await Bd.eng.run(); S = await srv();
ok('[12] "restaurar": livro reativado no servidor (delete_rev atual +1) e leitura 17 enviada', rowOf(S, b2.id).deleted_at === null && rowOf(S, b2.id).page === 17);
await A.eng.run(); ok('[11] A volta a ver o livro restaurado', !(await A.st.get('books', b2.id)).deletedAt);
// marcadores concorrentes na mesma página (ids diferentes)
const ma = mkMark(b1.id, 20, { created: 1000 }), mb = mkMark(b1.id, 20, { created: 2000 }); await A.st.put('marks', ma); await Bd.st.put('marks', mb); await A.eng.run(); await Bd.eng.run(); await A.eng.run(); S = await srv();
ok('[12] dois marcadores ativos na mesma página (ids diferentes): fica o mais antigo na nuvem e nos dois aparelhos, sem erro', S.marks.filter((m) => m.book_id === b1.id && m.page === 20 && !m.deleted_at).length === 1 && mOf(S, ma.id).deleted_at === null && [A, Bd].every(async (d) => (await d.st.all('marks')).filter((m) => m.bookId === b1.id && m.page === 20 && !m.deletedAt).length === 1));
const liveA = (await A.st.all('marks')).filter((m) => m.bookId === b1.id && m.page === 20 && !m.deletedAt), liveB = (await Bd.st.all('marks')).filter((m) => m.bookId === b1.id && m.page === 20 && !m.deletedAt);
ok('[12] ... e o mesmo marcador (o de menor created_at) é o único ativo em A e B', liveA.length === 1 && liveB.length === 1 && liveA[0].id === ma.id && liveB[0].id === ma.id);

// --- duplicatas de conteúdo (docs/DUPLICATAS_E_MIGRACAO.md) ---
const dupSha = hex(), d1 = mkBook({ title: 'Cópia 1', name: 'c1.pdf', sha256: dupSha, progressAt: 9 }), d2 = mkBook({ title: 'Cópia 2', name: 'c2.pdf', sha256: dupSha }), nh = mkBook({ title: 'sem hash', sha256: null });
for (const b of [d1, d2, nh]) { await A.st.put('books', b); addFile(A.st, b.id); } await A.eng.run(); S = await srv();
ok('[DUP] mesmo sha256 em dois livros locais: só UM sobe; o outro fica local ("duplicate-of"), com dados e PDF intactos', S.books.filter((r) => r.sha256 === dupSha).length === 1 && (await A.st.get('books', d2.id)).syncHold === 'duplicate-of:' + d1.id && A.st.T.files.has(d2.id) && A.eng.getState().held >= 2);
ok('[DUP] livro sem hash não é enviado (hold "no-hash") e nada é apagado', !rowOf(S, nh.id) && (await A.st.get('books', nh.id)).syncHold === 'no-hash');
const C = await device(E1, PW); const same = mkBook({ title: 'Mesmo PDF', sha256: b1.sha256, name: 'x.pdf' }); await C.st.put('books', same); addFile(C.st, same.id); await C.eng.run(); S = await srv();
ok('[DUP] mesmo PDF importado em outro aparelho com id diferente: 23505 tratado, "same-as-remote", nada é fundido nem renomeado', (await C.st.get('books', same.id)).syncHold === 'same-as-remote:' + b1.id && S.books.filter((r) => r.sha256 === b1.sha256).length === 1 && (await C.st.get('books', same.id)).title === 'Mesmo PDF');
ok('[DUP] "Tentar novamente" limpa o hold e re-tenta sem duplicar', (await (async () => { await C.eng.retryHeld(); return (await srv()).books.filter((r) => r.sha256 === b1.sha256).length === 1; })()));

// --- [14] separação de contas ---
const U2 = await device('outra@example.com', PW); const o1 = mkBook({ title: 'Do outro usuário' }); await U2.st.put('books', o1); await U2.eng.run(); S = await srv();
const tok2 = U2.auth.getState().user.id, r2 = await (await fetch(MOCK + '/rest/v1/books?select=*', { headers: { apikey: KEY, Authorization: 'Bearer ' + await U2.auth.getAccessToken() } })).json();
ok('[14] RLS: a outra conta enxerga SÓ o próprio livro (não vê os da primeira) e a 1ª conta não vê o dele', r2.length === 1 && r2[0].id === o1.id && r2[0].user_id === tok2 && !(await A.st.all('books')).some((b) => b.id === o1.id));
const rx = await fetch(MOCK + '/rest/v1/books?id=eq.' + b1.id, { headers: { apikey: KEY, Authorization: 'Bearer ' + await U2.auth.getAccessToken() } }); ok('[14] a outra conta consultando o id de um livro da 1ª: lista vazia', (await rx.json()).length === 0);
const anon = await fetch(MOCK + '/rest/v1/books', { headers: { apikey: KEY, Authorization: 'Bearer ' + KEY } }); ok('[14] sem login (só a chave publishable): 401', anon.status === 401);
const swapStore = cloneStore(A.st), swap = await device(E1, PW, { store: swapStore }); // cópia do mesmo IndexedDB, agora logado como a OUTRA conta:
await swap.auth.signOut(); await swap.auth.signIn('outra@example.com', PW); const nBooks = (await srv()).books.length; await swap.eng.run();
ok('[14] trocar de conta no mesmo aparelho: sincronização BLOQUEADA, nada enviado, biblioteca local intacta', swap.eng.getState().status === 'blocked' && (await srv()).books.length === nBooks && swapStore.T.books.size >= 8 && [...swapStore.T.books.values()].every((b) => !b.remote || b.remote));
await swap.eng.relink(); S = await srv();
ok('[14] "vincular à conta atual" (ação explícita): biblioteca local é enviada para a conta nova (cada linha com user_id da nova conta), nada local apagado', S.books.filter((r) => r.user_id === tok2).length > 1 && swapStore.T.books.size >= 8 && swapStore.T.files.size >= 5 && S.books.filter((r) => r.user_id !== tok2).length >= 5, JSON.stringify({ u2: S.books.filter((r) => r.user_id === tok2).length, other: S.books.filter((r) => r.user_id !== tok2).length, local: swapStore.T.books.size, files: swapStore.T.files.size, st: swap.eng.getState() }));

// --- [10] recuperação de sessão ---
const sess = JSON.parse([...A.mem.values()].find((v) => v.includes('access_token'))); const sid = JSON.parse(atob(sess.access_token.split('.')[1] + '==')).session_id;
await post('/__rest/revoke_token', { session_id: sid }); await read(A.st, b1.id, 55); await A.eng.run();
ok('[10] sessão revogada no servidor (401): sincronização para com aviso de sessão, dado local preservado e pendente', ['auth', 'noSession'].includes(A.eng.getState().status) && (await A.st.get('books', b1.id)).page === 55 && (await A.st.get('books', b1.id)).syncPending === 1);
await A.auth.signIn(E1, PW); await A.eng.run(); ok('[10] após entrar de novo, a leitura pendente sobe', rowOf(await srv(), b1.id).page === 55 && A.eng.getState().status === 'ok');
const dev2 = await device(E1, PW, { store: A.st }); await dev2.eng.run(); ok('[10] reabrir o app (nova instância com a mesma sessão/IndexedDB): continua sem duplicar nada', (await srv()).books.filter((r) => r.id === b1.id && r.user_id !== tok2).length === 1 && dev2.eng.getState().status === 'ok', JSON.stringify(dev2.eng.getState()));

// --- [REQ] contrato: toda escrita de grupo vai com base ---
const patches = [A, Bd, C, U2, swap, dev2].flatMap((d) => d.reqs.filter((r) => r.m === 'PATCH' && r.b));
ok('[CONTRATO] nenhuma escrita de página/título/exclusão foi enviada sem base_revs (PT428 nunca ocorreu por bug do cliente)', patches.filter((r) => /rest\/v1\/books/.test(r.u) && (r.b.page !== undefined || r.b.title !== undefined || 'deleted_at' in r.b)).every((r) => r.b.base_revs) && patches.filter((r) => /rest\/v1\/marks/.test(r.u)).every((r) => r.b.base_rev !== undefined));
ok('[CONTRATO] nenhuma requisição DELETE e nenhuma chamada fora de /rest/v1/books|marks', [A, Bd, C, U2].flatMap((d) => d.reqs).every((r) => r.m !== 'DELETE' && /\/rest\/v1\/(books|marks)/.test(r.u)));

// --- [FORMATO] HQ e formatos desconhecidos nunca viram PDF na nuvem ---
{ await reg('formato@example.com', PW); const D = await device('formato@example.com', PW);
  const pdfB = mkBook(), cbz = mkBook({ name: 'hq.cbz', format: 'cbz', pageOrder: 1, page: 7, progressAt: 5 }), estranho = mkBook({ format: 'epub' }), explicito = mkBook({ format: 'pdf' });
  for (const b of [pdfB, cbz, estranho, explicito]) await D.st.put('books', b);
  await D.st.put('marks', mkMark(cbz.id, 7)); await D.st.put('marks', mkMark(estranho.id, 2)); await D.st.put('marks', mkMark(pdfB.id, 3));
  await D.eng.run(); const s1 = await srv(), ids = s1.books.map((b) => b.id);
  ok('[FORMATO] PDFs (sem format e com format pdf) sobem; HQ e formato desconhecido não', ids.includes(pdfB.id) && ids.includes(explicito.id) && !ids.includes(cbz.id) && !ids.includes(estranho.id));
  ok('[FORMATO] marcadores de HQ e de formato desconhecido não sobem; o de PDF sobe', s1.marks.some((m) => m.book_id === pdfB.id) && !s1.marks.some((m) => m.book_id === cbz.id || m.book_id === estranho.id));
  ok('[FORMATO] nada de HQ fica contado como pendente ou retido', D.eng.getState().pending === 0 && D.eng.getState().held === 0, JSON.stringify(D.eng.getState()));
  const local = structuredClone(D.st.T.books.get(cbz.id));
  ok('[FORMATO] HQ local permanece intacta após a rodada', local.page === 7 && local.format === 'cbz' && !local.remote && !local.syncHold);
  let recusou = false; try { bookRow(cbz); } catch { recusou = true; } ok('[FORMATO] bookRow recusa converter HQ em linha da nuvem', recusou && !('format' in bookRow(explicito)));
  // linha na nuvem com o mesmo id de uma HQ local (enviada por um app antigo): não sobrescreve a HQ
  await D.st.mutate('books', pdfB.id, (b) => { b.format = 'cbz'; b.pageOrder = 1; b.page = 9; delete b.remote; }); await D.st.setMeta('cursor', null); await D.eng.run();
  const k = D.st.T.books.get(pdfB.id); ok('[FORMATO] dados da nuvem nunca são aplicados sobre uma HQ', k.page === 9 && !k.remote && k.format === 'cbz'); }

const bad = R.filter((x) => !x[1]); console.log(`\n${R.length - bad.length}/${R.length} aprovados (servidor SIMULADO; nada disto foi executado contra o Supabase real)`); process.exit(bad.length ? 1 : 0);
