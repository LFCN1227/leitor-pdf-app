// backup.js — validação e restauração de backups. O arquivo importado é SEMPRE entrada não confiável.
// Ordem: (1) valida a estrutura inteira; (2) decodifica capas e PDFs; (3) grava TUDO numa única transação.
// Qualquer problema em (1) ou (2) não toca no banco; qualquer falha em (3) desfaz tudo.
// Versões aceitas: v1 (primeira), v2 (só PDFs) e v3 (com HQs: registros com format/pageOrder e SEM arquivo).
import { formatOf, isPdf, CBZ, PAGE_ORDER } from './formats.js';
export class BackupError extends Error { constructor(m) { super(m); this.name = 'BackupError'; } }

const MAX_BOOKS = 10000, MAX_MARKS = 100000, MAX_TEXT = 10000, MAX_TIME = 8.64e15;
const fail = (where, why) => { throw new BackupError(`arquivo inválido (${where}: ${why})`); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const none = (v) => v === undefined || v === null;
const onlyKeys = (o, allowed, where) => { for (const k of Object.keys(o)) if (!allowed.includes(k)) fail(where, 'propriedade inesperada'); };
const id = (v, w) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : fail(w, 'identificador'));
const text = (v, w) => (typeof v === 'string' && v.length <= MAX_TEXT ? v : fail(w, 'texto'));
const int = (v, w, min, max = Number.MAX_SAFE_INTEGER) => (Number.isInteger(v) && v >= min && v <= max ? v : fail(w, 'número'));
const time = (v, w) => (typeof v === 'number' && v >= 0 && v <= MAX_TIME ? v : fail(w, 'data'));
const hash = (v, w) => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : fail(w, 'sha256'));
// só "data:" em base64: nunca um endereço que faça o app buscar algo na rede
const dataUrl = (v, w, mime) => (typeof v === 'string' && new RegExp(`^data:${mime};base64,`).test(v.slice(0, 120)) ? v : fail(w, 'conteúdo embutido'));
const opt = (v, check, w, fallback) => (none(v) ? fallback : check(v, w));

// remote/syncHold/cloudFile/upErr: estado local de outro aparelho (alguns backups antigos o trazem). Aceito e DESCARTADO.
const BOOK_KEYS = ['id', 'name', 'size', 'title', 'pages', 'page', 'pct', 'last', 'added', 'cover', 'file', 'sha256', 'updatedAt', 'progressAt', 'deletedAt', 'syncPending', 'remote', 'syncHold', 'cloudFile', 'upErr', 'format', 'pageOrder'];
const MARK_KEYS = ['id', 'bookId', 'page', 'created', 'updatedAt', 'deletedAt', 'syncPending', 'remote', 'syncHold'];

// Sem `format` = PDF. HQ só em v3, com a regra de ordem conhecida e sem arquivo embutido. Qualquer outro valor é rejeitado.
function cleanFormat(b, v, w) {
  if (none(b.format) || b.format === 'pdf') { if (!none(b.pageOrder)) fail(w, 'pageOrder só vale para HQ'); return {}; }
  if (b.format !== CBZ) fail(w, 'formato desconhecido');
  if (v !== 3) fail(w, 'HQ em um backup de versão anterior');
  if (b.pageOrder !== PAGE_ORDER) fail(w, 'ordem de páginas não suportada');
  if (!none(b.file)) fail(w, 'arquivo de HQ embutido não é aceito');
  return { format: CBZ, pageOrder: PAGE_ORDER };
}
function cleanBook(b, i, v) {
  const w = `livro ${i + 1}`; if (!isObj(b)) fail(w, 'estrutura'); onlyKeys(b, BOOK_KEYS, w);
  const format = cleanFormat(b, v, w);
  opt(b.deletedAt, time, w); opt(b.syncPending, (v) => int(v, w, 0, 1), w);
  const last = opt(b.last, time, w, 0), added = opt(b.added, time, w, Date.now());
  const rec = { id: id(b.id, w), title: text(b.title, w), pages: int(b.pages, w, 0), page: opt(b.page, (v) => int(v, w, 1), w, 1), pct: opt(b.pct, (v) => int(v, w, 0, 100), w, 0),
    last, added, updatedAt: opt(b.updatedAt, time, w, Math.max(last, added)), progressAt: opt(b.progressAt, time, w, last),
    deletedAt: null, sha256: opt(b.sha256, hash, w, null), syncPending: 1, ...format };
  if (!none(b.name)) rec.name = text(b.name, w);
  if (!none(b.size)) rec.size = int(b.size, w, 0);
  return { rec, cover: opt(b.cover, (v) => dataUrl(v, w, 'image/(jpeg|png|webp)'), w, null), file: opt(b.file, (v) => dataUrl(v, w, '[\\w.+/-]*'), w, null) };
}
function cleanMark(m, i) {
  const w = `marcador ${i + 1}`; if (!isObj(m)) fail(w, 'estrutura'); onlyKeys(m, MARK_KEYS, w);
  opt(m.deletedAt, time, w); opt(m.syncPending, (v) => int(v, w, 0, 1), w);
  const created = opt(m.created, time, w, 0);
  return { id: id(m.id, w), bookId: id(m.bookId, w), page: int(m.page, w, 1), created, updatedAt: opt(m.updatedAt, time, w, created), deletedAt: null, syncPending: 1 };
}
const unique = (list, what) => { if (new Set(list).size !== list.length) fail(what, 'identificador repetido'); };

export function parseBackup(source) {
  let j; try { j = JSON.parse(source); } catch { throw new BackupError('arquivo inválido (não é um JSON completo)'); }
  if (!isObj(j)) fail('arquivo', 'estrutura'); onlyKeys(j, ['v', 'books', 'marks'], 'arquivo');
  if (j.v !== 1 && j.v !== 2 && j.v !== 3) fail('arquivo', 'versão de backup não suportada');
  if (!Array.isArray(j.books) || j.books.length > MAX_BOOKS) fail('arquivo', 'lista de livros');
  const marks = j.marks ?? []; if (!Array.isArray(marks) || marks.length > MAX_MARKS) fail('arquivo', 'lista de marcadores');
  const out = { books: j.books.map((b, i) => cleanBook(b, i, j.v)), marks: marks.map(cleanMark) };
  unique(out.books.map((b) => b.rec.id), 'livros'); unique(out.marks.map((m) => m.id), 'marcadores');
  return out;
}

const toBlob = async (url, w) => { try { return await (await fetch(url)).blob(); } catch { return fail(w, 'conteúdo corrompido'); } };
async function decode(books, sha256) {
  for (const [i, b] of books.entries()) {
    const w = `livro ${i + 1}`;
    b.rec.cover = b.cover ? await toBlob(b.cover, w) : null;
    if (!b.file) continue;
    const raw = await toBlob(b.file, w);
    if (!new TextDecoder('latin1').decode(await raw.slice(0, 1024).arrayBuffer()).includes('%PDF-')) fail(w, 'o arquivo embutido não é um PDF');
    const h = await sha256(await raw.arrayBuffer());
    if (h && b.rec.sha256 && h !== b.rec.sha256) fail(w, 'o PDF não confere com o sha256');
    b.rec.sha256 = h; b.rec.size = raw.size; b.blob = new Blob([raw], { type: 'application/pdf' });
  }
}

const req = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
// Compara o conteúdo real, em blocos de 1 MB. Não usa hash, então funciona sem crypto.subtle.
const CHUNK = 1 << 20;
export async function sameBytes(a, b) {
  if (a.size !== b.size) return false;
  for (let at = 0; at < a.size; at += CHUNK) {
    const [x, y] = await Promise.all([a, b].map(async (f) => new Uint8Array(await f.slice(at, at + CHUNK).arrayBuffer())));
    if (x.length !== y.length || x.some((v, i) => v !== y[i])) return false;
  }
  return true;
}
// ANTES da transação de gravação (ler Blobs é assíncrono e encerraria a transação): confere os PDFs já salvos.
async function checkLocalFiles(db, books, sha256) {
  const seen = new Map();   // id -> { size, hash } do PDF que está de fato no aparelho
  for (const [i, { rec, blob }] of books.entries()) {
    if (!blob) continue;
    const w = `livro ${i + 1}`;
    const t = db.transaction(['books', 'files'], 'readonly');
    const [local, ex] = await Promise.all([req(t.objectStore('files').get(rec.id)), req(t.objectStore('books').get(rec.id))]);
    if (!local) continue;
    let same, hash = null;
    try {
      same = await sameBytes(local.blob, blob);
      if (same && !(ex && ex.sha256)) hash = await sha256(await local.blob.arrayBuffer());
    } catch { fail(w, 'não foi possível ler o PDF salvo para comparar'); }
    if (!same) fail(w, 'o PDF é diferente do já salvo com o mesmo identificador');
    seen.set(rec.id, { size: local.blob.size, hash });
  }
  return seen;
}
async function write(db, { books, marks }, seen) {
  const t = db.transaction(['books', 'files', 'marks'], 'readwrite');
  const done = new Promise((ok, no) => { t.oncomplete = () => ok(); t.onabort = () => no(t.error || new Error('gravação cancelada')); });
  done.catch(() => {});
  const S = t.objectStore('books'), F = t.objectStore('files'), M = t.objectStore('marks'); const count = { n: 0, u: 0, m: 0, h: 0 };
  try {
    // livros que JÁ têm arquivo aqui, por sha256: evita duplicar quando o backup sem PDFs traz a mesma obra com outro id
    const mine = new Map(), moved = new Map();
    const withFile = new Set(await req(F.getAllKeys()));
    for (const b of await req(S.getAll())) if (b.sha256 && !b.deletedAt && withFile.has(b.id)) mine.set(formatOf(b) + ':' + b.sha256, b.id);
    for (const { rec, blob } of books) {
      const ex = await req(S.get(rec.id));
      if (ex && formatOf(ex) !== formatOf(rec)) fail('livro', 'o formato é diferente do já salvo com o mesmo identificador');
      if (blob) {
        const local = await req(F.get(rec.id)), checked = seen.get(rec.id);
        // reconfere dentro da transação: o arquivo não pode ter surgido, sumido ou mudado desde a comparação
        if (!!local !== !!checked || (local && local.blob?.size !== checked.size)) fail('livro', 'a biblioteca mudou durante a restauração; tente novamente');
        const next = { ...rec, remote: (ex && ex.remote) || null };
        if (ex) { if (ex.syncHold) next.syncHold = ex.syncHold; if (ex.cloudFile) next.cloudFile = ex.cloudFile; }
        if (local) {   // PDF idêntico: ele e os metadados de integridade dele permanecem
          next.sha256 = (ex && ex.sha256) || checked.hash;
          next.size = checked.size;
          if (ex) for (const k of ['name', 'size', 'pages']) if (ex[k] !== undefined) next[k] = ex[k];
        } else if (ex && ex.sha256) {   // registro sem PDF: só aceita o arquivo se o hash calculado conferir
          if (rec.sha256 !== ex.sha256) fail('livro', rec.sha256 ? 'o PDF é diferente do registrado com o mesmo identificador' : 'não é possível verificar o sha256 deste PDF neste navegador');
          next.sha256 = ex.sha256;
        }
        S.put(next); if (!local) F.put({ id: rec.id, blob }); count.n++;
      } else if (ex) {
        S.put({ ...ex, cover: ex.cover || rec.cover, page: rec.page, pct: rec.pct, last: rec.last, progressAt: rec.progressAt, deletedAt: null, updatedAt: Math.max(ex.updatedAt || 0, rec.updatedAt), syncPending: 1 }); count.u++;
      } else if (rec.sha256 && mine.has(formatOf(rec) + ':' + rec.sha256)) {   // mesma obra já salva: leva progresso (se mais novo), capa e marcadores
        const twin = await req(S.get(mine.get(formatOf(rec) + ':' + rec.sha256)));
        const newer = rec.progressAt > (twin.progressAt || 0);
        const progress = newer ? { page: rec.page, pct: rec.pct, last: rec.last, progressAt: rec.progressAt, updatedAt: Math.max(twin.updatedAt || 0, rec.updatedAt), syncPending: 1 } : {};
        S.put({ ...twin, ...progress, cover: twin.cover || rec.cover }); moved.set(rec.id, twin.id); count.u++;
      } else {   // o registro existe mesmo sem arquivo: a disponibilidade é dada apenas por 'files'
        const orphan = (await req(F.getKey(rec.id))) !== undefined;   // arquivo sem registro: não herda um hash não conferido
        S.put({ ...rec, sha256: orphan ? null : rec.sha256, remote: null }); count.n++; if (!orphan) count[isPdf(rec) ? 'm' : 'h']++;
      }
    }
    for (const mark of marks) {
      const m = moved.has(mark.bookId) ? { ...mark, bookId: moved.get(mark.bookId) } : mark;
      if (!(await req(S.getKey(m.bookId)))) continue;
      if (moved.has(mark.bookId) && (await req(M.index('bookId').getAll(m.bookId))).some((v) => v.page === m.page && v.id !== m.id && !v.deletedAt)) continue;
      const ex = await req(M.get(m.id));
      if (ex && (ex.bookId !== m.bookId || ex.page !== m.page)) continue;   // nunca reaproveita o id de um marcador para outro
      M.put({ ...m, remote: (ex && ex.remote) || null, ...(ex && ex.syncHold ? { syncHold: ex.syncHold } : {}) });
    }
  } catch (e) { try { t.abort(); } catch { /* já encerrada */ } throw e; }
  await done; return count;
}

export async function restoreBackup(db, source, sha256) {
  const data = parseBackup(source); await decode(data.books, sha256); return write(db, data, await checkLocalFiles(db, data.books, sha256));
}
