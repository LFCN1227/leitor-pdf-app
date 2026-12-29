// Validação de backup (sem navegador): node tests/backup/unit.mjs
import { parseBackup, BackupError } from '../../backup.js';
let n = 0, bad = 0;
const ok = (name, c) => { n++; if (!c) bad++; console.log((c ? 'PASS ' : 'FAIL ') + name); };
const PDF = 'data:application/pdf;base64,JVBERi0=';
const book = (x = {}) => ({ id: 'abc-1', name: 'a.pdf', size: 5, title: 'A', pages: 3, page: 2, pct: 67, last: 5, added: 1, cover: null, file: null, ...x });
const mark = (x = {}) => ({ id: 'm1', bookId: 'abc-1', page: 2, created: 4, ...x });
const file = (books = [book()], marks = [mark()], x = {}) => JSON.stringify({ v: 2, books, marks, ...x });
const accepts = (s) => { try { parseBackup(s); return true; } catch (e) { console.log('   ', e.message); return false; } };
const rejects = (s) => { try { parseBackup(s); return false; } catch (e) { return e instanceof BackupError; } };

ok('v1 mínimo (primeira versão, id sem formato UUID)', accepts(JSON.stringify({ v: 1, books: [book({ id: '1700000000000-a1b2c3' })], marks: [mark({ bookId: '1700000000000-a1b2c3' })] })));
ok('v2 com todos os campos atuais', accepts(file([book({ sha256: 'a'.repeat(64), updatedAt: 9, progressAt: 0, deletedAt: null, syncPending: 0, file: PDF, cover: 'data:image/jpeg;base64,/9j/' })], [mark({ updatedAt: 4, deletedAt: null, syncPending: 1 })])));
ok('v2 antigo com estado de sincronização: aceito e descartado', (() => { const r = parseBackup(file([book({ remote: { p: 1 }, syncHold: 'x', cloudFile: { path: 'y' }, upErr: {} })], [mark({ remote: {}, syncHold: 'x' })])); return !('remote' in r.books[0].rec) && !('cloudFile' in r.books[0].rec) && !('remote' in r.marks[0]); })());
ok('sem a lista de marcadores', accepts('{"v":2,"books":[]}'));
ok('título longo e vazio são aceitos', accepts(file([book({ title: 'x'.repeat(2000) }), book({ id: 'b', title: '' })])));
for (const [nome, s] of [
  ['JSON truncado', file().slice(0, -5)], ['não é JSON', '<html>'], ['null', 'null'], ['lista na raiz', '[]'], ['sem books', '{"v":2}'], ['books não é lista', '{"v":2,"books":{}}'], ['books como texto', '{"v":2,"books":"abc"}'],
  ['versão desconhecida', file(undefined, undefined, { v: 3 })], ['propriedade extra na raiz', file(undefined, undefined, { extra: 1 })], ['livro nulo', file([null])], ['marcador não é objeto', file(undefined, [7])],
  ['propriedade extra no livro', file([book({ onload: 'x' })])], ['__proto__ no livro', '{"v":2,"books":[{"__proto__":{"a":1},"id":"a","title":"t","pages":1}]}'], ['propriedade extra no marcador', file(undefined, [mark({ html: 'x' })])],
  ['id com aspas', file([book({ id: 'a"><img>' })])], ['id numérico', file([book({ id: 5 })])], ['bookId malicioso', file(undefined, [mark({ bookId: '"><x>' })])], ['id repetido', file([book(), book()])], ['marcador repetido', file(undefined, [mark(), mark()])],
  ['pages com HTML', file([book({ pages: '<img src=x onerror=alert(1)>' })])], ['page com HTML', file([book({ page: '<b>' })])], ['pct com HTML', file([book({ pct: '1%"><x>' })])], ['pct acima de 100', file([book({ pct: 101 })])], ['page zero', file([book({ page: 0 })])], ['page decimal', file([book({ page: 1.5 })])], ['mark.page com HTML', file(undefined, [mark({ page: '<svg>' })])],
  ['title como objeto', file([book({ title: {} })])], ['sem title', file([book({ title: undefined })])], ['data negativa', file([book({ added: -1 })])], ['sha256 inválido', file([book({ sha256: 'zz' })])],
  ['cover com URL externa', file([book({ cover: 'https://exemplo.invalid/x.png' })])], ['cover SVG', file([book({ cover: 'data:image/svg+xml;base64,PHN2Zz4=' })])], ['cover javascript:', file([book({ cover: 'javascript:alert(1)' })])],
  ['file com URL externa', file([book({ file: 'https://exemplo.invalid/a.pdf' })])], ['file relativo', file([book({ file: 'config.js' })])], ['file sem base64', file([book({ file: 'data:text/html,<script>' })])],
]) ok('rejeita ' + nome, rejects(s));
console.log(`\nBACKUP (validação): ${n - bad}/${n} OK`); process.exit(bad ? 1 : 0);
