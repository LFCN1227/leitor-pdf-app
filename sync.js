// sync.js — Etapa 3: sincronização de METADADOS (livros, progresso, marcadores) entre o IndexedDB e o Supabase.
// NÃO envia nem baixa PDFs/capas. Sem dependências. Contrato do banco: supabase/sql/01_schema.sql e
// supabase/docs/CONFLITOS_E_VERSOES.md (revisões por grupo + base_revs/base_rev; PT409 = conflito, PT428 = faltou base).
//
// Princípios:
//  * O IndexedDB continua sendo a fonte local. Nada local é apagado/sobrescrito por falha de rede ou de servidor.
//  * Cada registro guarda `remote` = último estado CONHECIDO do servidor (revisões + valores). "Alteração local pendente"
//    de um grupo = valor local diferente do valor conhecido. Assim o app.js não precisa saber de grupos nem de revisões.
//  * Alterou em dois lugares (revisão do servidor avançou E há alteração local diferente) => CONFLITO: nada é gravado
//    em silêncio; fica na lista de conflitos até o usuário escolher. O relógio do aparelho nunca decide quem vence.
//  * Uma requisição de escrita por registro; resposta ok => grava as revisões devolvidas.

import { canCloud } from './formats.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const OVERLAP_MS = 120000;      // pull relê os últimos 2 min (aplicação é idempotente por revisão)
export const LAST_PUSH_MS = 600000;    // "último acesso" (informativo) só é enviado sozinho a cada 10 min
const iso = (t) => new Date(t).toISOString();
const tms = (s) => { if (!s) return 0; const n = Date.parse(s); return Number.isFinite(n) ? n : 0; };
const clip = (s, n = 500) => { const a = Array.from(String(s ?? '')); return a.length > n ? a.slice(0, n).join('') : a.join(''); };
const pg = (b) => Math.max(1, Math.trunc(+b.page || 1));
const pc = (b) => Math.min(100, Math.max(0, Math.round(+b.pct || 0)));
const defTitle = (b) => clip(String(b.name || '').replace(/\.pdf$/i, ''));
const eqP = (a, b) => a.page === b.page && a.pct === b.pct;

/* ------------------------------------------------------------------ conversões local <-> nuvem */
export function bookRow(b) {
  if (!canCloud(b)) throw new Error('formato não sincronizado');   // a tabela não tem coluna de formato: nunca subir como PDF
  return { id: b.id, title: clip(b.title || b.name || 'Sem título') || 'Sem título', name: b.name ? clip(b.name) : null,
    size_bytes: Number.isFinite(+b.size) && +b.size >= 0 ? Math.trunc(+b.size) : null, pages: Math.max(0, Math.trunc(+b.pages || 0)),
    page: pg(b), pct: pc(b), sha256: b.sha256 || null, added_at: iso(b.added || Date.now()), last_opened_at: b.last ? iso(b.last) : null,
    progress_at: iso(b.progressAt || 0), client_updated_at: iso(b.updatedAt || Date.now()), deleted_at: null };
}
export const markRow = (m) => ({ id: m.id, book_id: m.bookId, page: Math.max(1, Math.trunc(+m.page || 1)), created_at: iso(m.created || Date.now()),
  client_updated_at: iso(m.updatedAt || m.created || Date.now()), deleted_at: null });
export function snapFromBook(R) {
  return { p: { rev: R.progress_rev, page: R.page, pct: R.pct }, m: { rev: R.meta_rev, title: R.title }, d: { rev: R.delete_rev, deleted: !!R.deleted_at }, last: tms(R.last_opened_at) };
}

/* ------------------------------------------------------------------ planejamento (puro, testável) */
// Decide, por grupo, o que fazer ao conhecer o estado remoto R de um livro local `rec`.
export function planBook(rec, R, now = Date.now()) {
  const S = rec.remote || {}, plan = { set: {}, snap: { last: tms(R.last_opened_at) }, conflicts: [], clear: [], push: {} };
  const decide = (key, kind, dirty, advanced, equalNow, snapNow, base, adopt, local, remote) => {
    if (!dirty && !advanced) { plan.snap[key] = snapNow; plan.clear.push(kind); }
    else if (!dirty) { adopt(); plan.snap[key] = snapNow; plan.clear.push(kind); }
    else if (!advanced) { plan.snap[key] = base; plan.push[key] = true; plan.clear.push(kind); }
    else if (equalNow) { plan.snap[key] = snapNow; plan.clear.push(kind); }
    else plan.conflicts.push({ kind, local, remote });   // snapshot do grupo NÃO muda: segue "alterado local + avançado remoto" até resolver
  };
  { // PROGRESSO
    const L = { page: pg(rec), pct: pc(rec) }, Rv = { page: R.page, pct: R.pct };
    const base = S.p || (R.progress_rev === 1 ? { rev: 1, ...Rv } : null), advanced = base ? R.progress_rev > base.rev : true;
    const dirty = base ? !eqP(L, base) : (!rec.progressAt ? false : !eqP(L, Rv));
    decide('p', 'progress', dirty, advanced, eqP(L, Rv), { rev: R.progress_rev, ...Rv }, base,
      () => { plan.set.page = R.page; plan.set.pct = R.pct; plan.set.progressAt = Math.max(rec.progressAt || 0, tms(R.progress_at)); }, L, Rv);
  }
  { // METADADOS (título)
    const L = { title: clip(rec.title) }, Rv = { title: R.title };
    const base = S.m || (R.meta_rev === 1 ? { rev: 1, title: R.title } : null), advanced = base ? R.meta_rev > base.rev : true;
    const dirty = base ? L.title !== base.title : (L.title === defTitle(rec) ? false : L.title !== Rv.title);
    decide('m', 'meta', dirty, advanced, L.title === Rv.title, { rev: R.meta_rev, ...Rv }, base,
      () => { plan.set.title = R.title; plan.set.updatedAt = Math.max(rec.updatedAt || 0, tms(R.client_updated_at)); }, L, Rv);
  }
  { // EXCLUSÃO LÓGICA / REATIVAÇÃO
    const L = { deleted: !!rec.deletedAt }, Rv = { deleted: !!R.deleted_at };
    const base = S.d || (R.delete_rev === 1 ? { rev: 1, deleted: Rv.deleted } : null), advanced = base ? R.delete_rev > base.rev : true;
    const dirty = base ? L.deleted !== base.deleted : L.deleted !== Rv.deleted;
    const unsent = plan.push.p || plan.conflicts.some((c) => c.kind === 'progress');
    if (!dirty && advanced && Rv.deleted && !L.deleted && unsent) plan.conflicts.push({ kind: 'delete', local: { deleted: false, unsent: true }, remote: Rv });   // excluído em outro aparelho, mas há leitura local não enviada
    else decide('d', 'delete', dirty, advanced, L.deleted === Rv.deleted, { rev: R.delete_rev, ...Rv }, base,
      () => { plan.set.deletedAt = Rv.deleted ? (tms(R.deleted_at) || now) : null; plan.set.updatedAt = Math.max(rec.updatedAt || 0, tms(R.client_updated_at)); }, L, Rv);
  }
  const lastR = tms(R.last_opened_at); if (lastR > (rec.last || 0)) plan.set.last = lastR;   // informativo: só avança
  return plan;
}
export function planMark(rec, R, now = Date.now()) {
  const S = rec.remote || null, Rv = { deleted: !!R.deleted_at }, L = { deleted: !!rec.deletedAt };
  const base = S ? { rev: S.rev, deleted: S.deleted } : (R.rev === 1 ? { rev: 1, deleted: Rv.deleted } : null), advanced = base ? R.rev > base.rev : true;
  const dirty = base ? L.deleted !== base.deleted : false;   // 1º contato: o marcador remoto vence (tombstone remoto > cópia local antiga)
  const snapNow = { rev: R.rev, deleted: Rv.deleted }, plan = { set: {}, snap: null, conflicts: [], clear: ['mark'], push: false };
  if (!dirty) { plan.snap = snapNow; if (advanced) { plan.set.deletedAt = Rv.deleted ? (tms(R.deleted_at) || now) : null; plan.set.updatedAt = tms(R.client_updated_at) || now; } }
  else if (!advanced) { plan.snap = base; plan.push = true; }
  else if (L.deleted === Rv.deleted) plan.snap = snapNow;
  else { plan.conflicts.push({ kind: 'mark', local: L, remote: Rv }); plan.clear = []; }
  return plan;
}
export function applyBook(rec, plan) { Object.assign(rec, plan.set); rec.remote = { ...(rec.remote || {}), ...plan.snap }; rec.syncPending = bookDirty(rec) ? 1 : 0; return rec; }
export function applyMark(rec, plan) { Object.assign(rec, plan.set); if (plan.snap) rec.remote = plan.snap; rec.syncPending = markDirty(rec) ? 1 : 0; return rec; }

export function diffBook(rec, skip = new Set()) {
  const S = rec.remote || {}, d = { p: false, m: false, d: false, touch: false };
  if (S.p && !skip.has('progress') && !eqP({ page: pg(rec), pct: pc(rec) }, S.p)) d.p = true;
  if (S.m && !skip.has('meta') && clip(rec.title) !== S.m.title) d.m = true;
  if (S.d && !skip.has('delete') && !!rec.deletedAt !== S.d.deleted) d.d = true;
  d.touch = (rec.last || 0) > (S.last || 0) + LAST_PUSH_MS; d.any = d.p || d.m || d.d; return d;
}
export function bookDirty(rec) { if (!rec.remote) return !rec.deletedAt; const d = diffBook(rec); return d.any || !rec.remote.p || !rec.remote.m || !rec.remote.d; }
export function markDirty(rec) { if (!rec.remote) return !rec.deletedAt; return !!rec.deletedAt !== rec.remote.deleted; }

// Livros que NÃO sobem (nada é apagado/fundido): id inválido, sem hash, ou mesmo conteúdo (sha256) de outro livro.
export function computeHolds(books) {
  const holds = new Map(), by = new Map();
  for (const b of books) {
    if (!canCloud(b) || (b.deletedAt && !b.remote)) continue;
    if (!UUID.test(String(b.id))) { holds.set(b.id, 'bad-id'); continue; }
    if (!b.sha256 && !b.remote) { holds.set(b.id, 'no-hash'); continue; }
    if (b.sha256) { if (!by.has(b.sha256)) by.set(b.sha256, []); by.get(b.sha256).push(b); }
  }
  for (const arr of by.values()) {
    if (arr.length < 2) continue;
    const main = arr.find((b) => b.remote) || [...arr].sort((a, b) => (b.progressAt || 0) - (a.progressAt || 0) || (a.added || 0) - (b.added || 0))[0];
    for (const b of arr) if (b !== main && !b.remote) holds.set(b.id, 'duplicate-of:' + main.id);
  }
  return holds;
}
const DERIVED = /^(bad-id|no-hash|duplicate-of:)/;

/* ------------------------------------------------------------------ armazenamento (IndexedDB) */
export function idbStore(db) {
  const tx = (names, mode, f) => new Promise((ok, no) => { const t = db.transaction(names, mode); let r; try { r = f(t); } catch (e) { return no(e); } t.oncomplete = () => ok(r && 'result' in r ? r.result : r); t.onerror = t.onabort = () => no(t.error); });
  return {
    all: (s) => tx(s, 'readonly', (t) => t.objectStore(s).getAll()), get: (s, k) => tx(s, 'readonly', (t) => t.objectStore(s).get(k)),
    put: (s, v) => tx(s, 'readwrite', (t) => t.objectStore(s).put(v)),
    mutate: (s, id, fn) => new Promise((ok, no) => { const t = db.transaction(s, 'readwrite'), o = t.objectStore(s); let out;
      o.get(id).onsuccess = (e) => { const v = e.target.result; if (v) { try { out = fn(v); } catch (er) { t.abort(); return no(er); } o.put(v); } };
      t.oncomplete = () => ok(out); t.onerror = t.onabort = () => no(t.error); }),
    getMeta: async (k) => (await tx('meta', 'readonly', (t) => t.objectStore('meta').get('sync:' + k)))?.v,
    setMeta: (k, v) => tx('meta', 'readwrite', (t) => t.objectStore('meta').put({ key: 'sync:' + k, v })),
  };
}
export const openLeitorDb = () => new Promise((ok, no) => { const r = indexedDB.open('leitor-pdf'); r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); }; r.onerror = () => no(r.error); });

/* ------------------------------------------------------------------ motor */
export class NetError extends Error { constructor(m) { super(m || 'network'); this.name = 'NetError'; } }
export class HttpError extends Error { constructor(status, body) { super((body && body.message) || 'HTTP ' + status); this.status = status; this.code = (body && body.code) || ''; this.detail = (body && body.details) || ''; } }
const isConflict = (e) => e instanceof HttpError && (e.code === 'PT409' || (e.status === 409 && /^CONFLICT:/.test(e.message)));
const isDup = (e) => e instanceof HttpError && (e.code === '23505' || (e.status === 409 && !/^CONFLICT:/.test(e.message) && /duplicate|unique/i.test(e.message)));
const isRevReq = (e) => e instanceof HttpError && (e.code === 'PT428' || e.status === 428);
const fatal = (e) => !(e instanceof HttpError) || e.status >= 500 || e.status === 429 || e.status === 401;   // rede, servidor, sessão: interrompe a rodada (nada local é perdido)

export function createSync(o) {
  const { store, getToken, getUserId } = o, url = (o.url || '').replace(/\/+$/, ''), key = o.key || '';
  const fetchImpl = o.fetchImpl || ((...a) => fetch(...a)), now = o.now || (() => Date.now()), timeoutMs = o.timeoutMs || 20000;
  let st = { status: 'idle', lastSyncAt: 0, lastError: null, pending: 0, conflicts: 0, held: 0, cloudOnly: 0, errors: 0, userId: null }, subs = new Set(), running = null, again = false;
  const emit = (p) => { st = { ...st, ...p }; for (const f of subs) { try { f(st); } catch { /* ouvinte não pode quebrar o motor */ } } };

  async function rest(method, path, { query, body, prefer } = {}, retry = true) {
    const token = await getToken(); if (!token) throw new NetError('no-session');
    const u = new URL(url + '/rest/v1/' + path); for (const [k, v] of Object.entries(query || {})) u.searchParams.set(k, v);
    const headers = { apikey: key, Authorization: 'Bearer ' + token, Accept: 'application/json' }; if (body !== undefined) headers['Content-Type'] = 'application/json'; if (prefer) headers.Prefer = prefer;
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), timeoutMs); let res, text;
    try { res = await fetchImpl(u.toString(), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ac.signal }); text = await res.text(); }
    catch { throw new NetError('network'); } finally { clearTimeout(tm); }
    let data = null; if (text) { try { data = JSON.parse(text); } catch { /* corpo não JSON */ } }
    if (res.status === 401 && retry && o.onUnauthorized) { await o.onUnauthorized(); return rest(method, path, { query, body, prefer }, false); }
    if (!res.ok) throw new HttpError(res.status, data);
    return data;
  }
  const getRow = async (table, id) => (await rest('GET', table, { query: { select: '*', id: 'eq.' + id } }))[0] || null;

  /* ---- metadados de sincronização */
  const metaList = async (k) => (await store.getMeta(k)) || [];
  async function putConflicts(kindId, plan, ctx) {
    let list = await metaList('conflicts'); const before = list.length;
    for (const k of plan.clear || []) list = list.filter((c) => c.key !== k + ':' + kindId);
    for (const c of plan.conflicts || []) { const kk = c.kind + ':' + kindId; list = list.filter((x) => x.key !== kk); list.push({ key: kk, kind: c.kind, id: kindId, bookId: ctx.bookId, title: ctx.title, local: c.local, remote: c.remote, at: now() }); }
    if (list.length !== before || (plan.conflicts || []).length) await store.setMeta('conflicts', list);
  }
  const openConflicts = async () => await metaList('conflicts');
  async function cloudOnly(op, R) {
    let l = await metaList('cloud-only'); const i = l.findIndex((x) => x.id === (R.id || R));
    if (op === 'set') { const v = { id: R.id, title: R.title, pages: R.pages, page: R.page, pct: R.pct, sha256: R.sha256, deleted: !!R.deleted_at }; if (i < 0) l.push(v); else l[i] = v; await store.setMeta('cloud-only', l); }
    else if (i >= 0) { l.splice(i, 1); await store.setMeta('cloud-only', l); }
  }
  async function counts() {
    const every = await store.all('books'), books = every.filter(canCloud), holds = computeHolds(books);
    const localOnly = new Set(every.filter((b) => !canCloud(b)).map((b) => b.id)), marks = (await store.all('marks')).filter((m) => !localOnly.has(m.bookId));
    const held = books.filter((b) => b.syncHold || holds.has(b.id)).length;
    const pending = books.filter((b) => !b.syncHold && !holds.has(b.id) && bookDirty(b)).length + marks.filter((m) => !m.syncHold && markDirty(m)).length;
    emit({ pending, held, conflicts: (await openConflicts()).length, cloudOnly: (await metaList('cloud-only')).length });
  }

  /* ---- pull */
  async function fetchAll(table, since) {
    const out = []; let off = 0;
    for (;;) { const q = { select: '*', order: 'server_updated_at.asc,id.asc', limit: '500', offset: String(off) }; if (since) q.server_updated_at = 'gt.' + since;
      const rows = await rest('GET', table, { query: q }); out.push(...rows); if (rows.length < 500) break; off += 500; }
    return out;
  }
  async function applyRemoteBook(R) {
    const local = await store.get('books', R.id);
    if (!local) { await cloudOnly('set', R); return; }   // PDF não está neste aparelho (download é a Etapa 4): só registra
    await cloudOnly('del', R.id);
    if (!canCloud(local)) return;   // nunca aplica dados da nuvem sobre uma HQ
    const plan = await store.mutate('books', R.id, (rec) => { const p = planBook(rec, R, now()); applyBook(rec, p); return p; });
    if (plan) await putConflicts(R.id, plan, { bookId: R.id, title: local.title });
  }
  async function applyRemoteMark(R) {
    const book = await store.get('books', R.book_id); if (!book || !canCloud(book)) return;   // livro só na nuvem: marcadores ficam para a Etapa 4
    const local = await store.get('marks', R.id);
    if (!local) {
      if (R.deleted_at) return;
      const copy = { id: R.id, bookId: R.book_id, page: R.page, created: tms(R.created_at), updatedAt: tms(R.client_updated_at) || tms(R.created_at), deletedAt: null, syncPending: 0, remote: { rev: R.rev, deleted: false } };
      const dup = (await store.all('marks')).find((m) => m.bookId === R.book_id && m.page === R.page && !m.deletedAt && m.id !== R.id && !m.remote);
      if (dup) {
        if (tms(R.created_at) <= (dup.created || 0)) { await store.mutate('marks', dup.id, (m) => { m.deletedAt = now(); m.updatedAt = now(); m.syncPending = 0; }); }   // o remoto é mais antigo: fica
        else { copy.deletedAt = now(); copy.syncPending = 1; }   // o local é mais antigo: fica; o remoto será excluído com base_rev correto
      }
      await store.put('marks', copy); return;
    }
    const plan = await store.mutate('marks', R.id, (rec) => { const p = planMark(rec, R, now()); applyMark(rec, p); return p; });
    if (plan) await putConflicts(R.id, plan, { bookId: R.book_id, title: book.title });
  }
  async function pull() {
    const cur = await store.getMeta('cursor'), since = cur ? iso(tms(cur) - OVERLAP_MS) : null;
    const books = await fetchAll('books', since), marks = await fetchAll('marks', since); let max = cur || null;
    for (const r of [...books, ...marks]) if (!max || tms(r.server_updated_at) > tms(max)) max = r.server_updated_at;
    for (const b of books) await applyRemoteBook(b);
    for (const m of marks) await applyRemoteMark(m);
    if (max) await store.setMeta('cursor', max);   // só avança depois de aplicar tudo
  }

  /* ---- push: livros */
  const hold = (id, v) => store.mutate('books', id, (b) => { b.syncHold = v; });
  async function insertBook(rec) {
    try {
      const R = (await rest('POST', 'books', { body: bookRow(rec), prefer: 'return=representation' }))[0];
      await store.mutate('books', rec.id, (b) => { b.remote = snapFromBook(R); delete b.syncHold; b.syncPending = bookDirty(b) ? 1 : 0; }); return 'ok';
    } catch (e) {
      if (isDup(e)) {
        const same = await getRow('books', rec.id);
        if (same) { await applyRemoteBook(same); return 'adopted'; }   // resposta perdida de um envio anterior, ou mesmo id vindo de backup
        if (rec.sha256) { const o2 = (await rest('GET', 'books', { query: { select: '*', sha256: 'eq.' + rec.sha256 } }))[0]; if (o2) { await cloudOnly('set', o2); await hold(rec.id, 'same-as-remote:' + o2.id); return 'hold'; } }
      }
      if (fatal(e)) throw e; await hold(rec.id, 'error:' + (e.code || e.status)); st.errors++; return 'hold';
    }
  }
  async function patchBook(rec) {
    const skip = new Set((await openConflicts()).filter((c) => c.id === rec.id).map((c) => c.kind)), d = diffBook(rec, skip), S = rec.remote;
    if (!d.any && !d.touch) { await store.mutate('books', rec.id, (b) => { b.syncPending = bookDirty(b) ? 1 : 0; }); return 'done'; }
    const body = {}, base = {}, sent = {};
    if (d.p) { sent.p = { page: pg(rec), pct: pc(rec) }; body.page = sent.p.page; body.pct = sent.p.pct; body.progress_at = iso(rec.progressAt || now()); base.progress = S.p.rev; }
    if (d.m) { sent.m = clip(rec.title); body.title = sent.m; base.meta = S.m.rev; }
    if (d.d) { sent.d = !!rec.deletedAt; body.deleted_at = sent.d ? iso(rec.deletedAt) : null; base.delete = S.d.rev; }
    if (d.m || d.d) body.client_updated_at = iso(rec.updatedAt || now());
    if (rec.last) body.last_opened_at = iso(rec.last);
    if (Object.keys(base).length) body.base_revs = base;
    try {
      const R = (await rest('PATCH', 'books', { query: { id: 'eq.' + rec.id }, body, prefer: 'return=representation' }))[0];
      if (!R) { await hold(rec.id, 'error:not-found'); st.errors++; return 'hold'; }
      await store.mutate('books', rec.id, (b) => { const r = (b.remote = b.remote || {});
        if (sent.p) r.p = { rev: R.progress_rev, ...sent.p }; if (sent.m !== undefined) r.m = { rev: R.meta_rev, title: sent.m }; if (sent.d !== undefined) r.d = { rev: R.delete_rev, deleted: sent.d };
        r.last = tms(R.last_opened_at); b.syncPending = bookDirty(b) ? 1 : 0; });
      return 'pushed';
    } catch (e) {
      if (isConflict(e)) { const R = await getRow('books', rec.id); if (!R) { await hold(rec.id, 'error:not-found'); st.errors++; return 'hold'; } await applyRemoteBook(R); return 'retry'; }
      if (fatal(e)) throw e; await hold(rec.id, 'error:' + (isRevReq(e) ? 'PT428' : e.code || e.status)); st.errors++; return 'hold';
    }
  }
  async function pushBook(id) {
    for (let i = 0; i < 4; i++) {
      const rec = await store.get('books', id); if (!rec || !canCloud(rec)) return;
      let r;
      if (!rec.remote) { if (rec.deletedAt) { await store.mutate('books', id, (b) => { b.syncPending = 0; }); return; } r = await insertBook(rec); if (r === 'ok' || r === 'hold') return; }
      else { r = await patchBook(rec); if (r !== 'retry') return; }
    }
  }
  async function pushBooks() {
    const books = (await store.all('books')).filter(canCloud), holds = computeHolds(books);
    for (const b of books) {
      const h = holds.get(b.id) || null;
      if (h !== null && b.syncHold !== h) await hold(b.id, h);
      else if (h === null && b.syncHold && DERIVED.test(b.syncHold)) await store.mutate('books', b.id, (x) => { delete x.syncHold; });
      if (h !== null || (b.syncHold && !DERIVED.test(b.syncHold))) continue;
      await pushBook(b.id);
    }
  }

  /* ---- push: marcadores */
  const markBody = (m) => ({ deleted_at: m.deletedAt ? iso(m.deletedAt) : null, client_updated_at: iso(m.updatedAt || now()) });
  async function insertMark(m) {
    try {
      const R = (await rest('POST', 'marks', { body: markRow(m), prefer: 'return=representation' }))[0];
      await store.mutate('marks', m.id, (x) => { x.remote = { rev: R.rev, deleted: false }; x.syncPending = markDirty(x) ? 1 : 0; }); return 'ok';
    } catch (e) {
      if (isDup(e)) {
        const same = await getRow('marks', m.id); if (same) { await applyRemoteMark(same); return 'ok'; }
        const o2 = (await rest('GET', 'marks', { query: { select: '*', book_id: 'eq.' + m.bookId, page: 'eq.' + m.page, deleted_at: 'is.null' } }))[0];
        if (o2) {
          if (tms(o2.created_at) <= (m.created || 0)) { await store.mutate('marks', m.id, (x) => { x.deletedAt = now(); x.updatedAt = now(); x.syncPending = 0; }); await applyRemoteMark(o2); return 'ok'; }
          try { await rest('PATCH', 'marks', { query: { id: 'eq.' + o2.id }, body: { deleted_at: iso(now()), client_updated_at: iso(now()), base_rev: o2.rev } }); return 'retry'; }
          catch (e2) { if (fatal(e2)) throw e2; return 'skip'; }
        }
      }
      if (e instanceof HttpError && (e.code === '23503')) return 'skip';   // livro ainda não existe na nuvem: tenta na próxima rodada
      if (isConflict(e)) return 'ok';
      if (fatal(e)) throw e; await store.mutate('marks', m.id, (x) => { x.syncHold = 'error:' + (e.code || e.status); }); st.errors++; return 'hold';
    }
  }
  async function patchMark(m) {
    try {
      const R = (await rest('PATCH', 'marks', { query: { id: 'eq.' + m.id }, body: { ...markBody(m), base_rev: m.remote.rev }, prefer: 'return=representation' }))[0];
      if (!R) { await store.mutate('marks', m.id, (x) => { x.syncHold = 'error:not-found'; }); st.errors++; return 'hold'; }
      const sentDeleted = !!m.deletedAt;
      await store.mutate('marks', m.id, (x) => { x.remote = { rev: R.rev, deleted: sentDeleted }; x.syncPending = markDirty(x) ? 1 : 0; }); return 'ok';
    } catch (e) {
      if (isConflict(e)) { const R = await getRow('marks', m.id); if (R) await applyRemoteMark(R); return 'ok'; }
      if (isDup(e)) { await store.mutate('marks', m.id, (x) => { x.deletedAt = now(); x.syncPending = markDirty(x) ? 1 : 0; }); return 'ok'; }   // já há outro marcador ativo nesta página na nuvem: o remoto vence
      if (fatal(e)) throw e; await store.mutate('marks', m.id, (x) => { x.syncHold = 'error:' + (isRevReq(e) ? 'PT428' : e.code || e.status); }); st.errors++; return 'hold';
    }
  }
  async function pushMarks() {
    const marks = await store.all('marks'), books = new Map((await store.all('books')).map((b) => [b.id, b])), skip = new Set((await openConflicts()).filter((c) => c.kind === 'mark').map((c) => c.id));
    const todo = marks.filter((m) => !m.syncHold && !skip.has(m.id) && (!books.has(m.bookId) || canCloud(books.get(m.bookId)))).sort((a, b) => (a.remote ? 0 : 1) - (b.remote ? 0 : 1));   // exclusões/reativações antes dos inserts
    for (const m0 of todo) {
      for (let i = 0; i < 3; i++) {
        const m = await store.get('marks', m0.id); if (!m) break;
        if (!m.remote) { if (m.deletedAt) { await store.mutate('marks', m.id, (x) => { x.syncPending = 0; }); break; } const b = books.get(m.bookId); if (!b || !b.remote) break; if ((await insertMark(m)) !== 'retry') break; }
        else { if (!markDirty(m)) { if (m.syncPending) await store.mutate('marks', m.id, (x) => { x.syncPending = 0; }); break; } await patchMark(m); break; }
      }
    }
  }

  /* ---- rodada completa */
  async function doRun() {
    st.errors = 0; emit({ status: 'syncing', lastError: null });
    try {
      const token = await getToken(); if (!token) { emit({ status: 'noSession' }); await counts(); return; }
      const uid = getUserId(), own = await store.getMeta('owner');
      if (own && own.userId !== uid) {
        const linked = (await store.all('books')).some((b) => b.remote) || (await store.all('marks')).some((m) => m.remote);
        if (linked) { emit({ status: 'blocked', lastError: 'Esta biblioteca está vinculada a outra conta.' }); await counts(); return; }
      }
      if (!own || own.userId !== uid) await store.setMeta('owner', { userId: uid, at: now() });
      await pull(); await pushBooks(); await pushMarks();
      const at = now(); await store.setMeta('last', { at });
      await counts(); const c = st.conflicts;
      emit({ status: st.errors ? 'error' : c ? 'conflict' : 'ok', lastSyncAt: at, lastError: st.errors ? st.errors + ' registro(s) não puderam ser sincronizados.' : null });
    } catch (e) {
      await counts().catch(() => {});
      if (e instanceof NetError) emit({ status: 'offline', lastError: 'Sem conexão. Suas alterações continuam salvas neste aparelho e serão enviadas depois.' });
      else if (e instanceof HttpError && e.status === 401) emit({ status: 'auth', lastError: 'Sessão expirada. Entre novamente para sincronizar.' });
      else emit({ status: 'error', lastError: e instanceof HttpError ? `Servidor respondeu ${e.status}${e.code ? ' (' + e.code + ')' : ''}.` : 'Falha inesperada na sincronização.' });
      if (!(e instanceof NetError) && !(e instanceof HttpError)) console.warn('sync', e);
    }
  }
  function run() {
    if (running) { again = true; return running; }
    running = doRun().finally(() => { running = null; if (again) { again = false; setTimeout(run, 0); } });
    return running;
  }

  /* ---- ações do usuário */
  const GROUP = { progress: 'p', meta: 'm', delete: 'd' };
  async function resolveConflict(k, choice) {
    if (choice !== 'local' && choice !== 'remote') throw new Error('escolha inválida');
    const list = await openConflicts(), c = list.find((x) => x.key === k); if (!c) return false;
    const table = c.kind === 'mark' ? 'marks' : 'books', R = await getRow(table, c.id);
    if (!R) { await store.setMeta('conflicts', list.filter((x) => x.key !== k)); return false; }
    await store.mutate(table, c.id, (rec) => {
      if (table === 'books') {
        const r = rec.remote || (rec.remote = {});
        if (c.kind === 'progress') { r.p = { rev: R.progress_rev, page: R.page, pct: R.pct }; if (choice === 'remote') { rec.page = R.page; rec.pct = R.pct; rec.progressAt = Math.max(rec.progressAt || 0, tms(R.progress_at)); } }
        else if (c.kind === 'meta') { r.m = { rev: R.meta_rev, title: R.title }; if (choice === 'remote') { rec.title = R.title; rec.updatedAt = Math.max(rec.updatedAt || 0, tms(R.client_updated_at)); } }
        else { r.d = { rev: R.delete_rev, deleted: !!R.deleted_at }; if (choice === 'remote') rec.deletedAt = R.deleted_at ? (tms(R.deleted_at) || now()) : null; }
        r.last = tms(R.last_opened_at);
      } else { rec.remote = { rev: R.rev, deleted: !!R.deleted_at }; if (choice === 'remote') rec.deletedAt = R.deleted_at ? (tms(R.deleted_at) || now()) : null; }
      rec.syncPending = (table === 'books' ? bookDirty(rec) : markDirty(rec)) ? 1 : 0;
    });
    const log = (await metaList('conflict-log')).filter((x) => now() - x.at < 30 * 86400000);   // versão perdedora guardada por 30 dias
    log.push({ at: now(), key: k, kept: choice, discarded: choice === 'local' ? c.remote : c.local, title: c.title }); await store.setMeta('conflict-log', log);
    await store.setMeta('conflicts', (await openConflicts()).filter((x) => x.key !== k)); await counts(); return true;
  }
  async function retryHeld() {
    for (const s of ['books', 'marks']) for (const r of await store.all(s)) if (r.syncHold && !DERIVED.test(r.syncHold)) await store.mutate(s, r.id, (x) => { delete x.syncHold; x.syncPending = 1; });
    return run();
  }
  async function relink() {   // vincula a biblioteca local à conta ATUAL (explícito); não apaga nada local
    for (const s of ['books', 'marks']) for (const r of await store.all(s)) await store.mutate(s, r.id, (x) => { x.remote = null; delete x.syncHold; x.syncPending = 1; });
    for (const k of ['cursor', 'cloud-only', 'conflicts']) await store.setMeta(k, k === 'cursor' ? null : []);
    await store.setMeta('owner', { userId: getUserId(), at: now() }); return run();
  }
  return { run, counts, resolveConflict, retryHeld, relink, conflicts: openConflicts, cloudOnly: () => metaList('cloud-only'), conflictLog: () => metaList('conflict-log'),
    getState: () => st, subscribe: (f) => { subs.add(f); f(st); return () => subs.delete(f); } };
}
