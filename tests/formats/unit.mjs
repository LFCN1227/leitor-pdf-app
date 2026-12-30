// Regras de formato e validação de backup: node tests/formats/unit.mjs
import { formatOf, isPdf, isSupported, canCloud, openBlock } from '../../formats.js';
import { parseBackup, BackupError } from '../../backup.js';
let n = 0, bad = 0;
const ok = (name, c) => { n++; if (!c) bad++; console.log((c ? 'PASS ' : 'FAIL ') + name); };
const book = (x = {}) => ({ id: 'a1', title: 'A', pages: 3, ...x });
const hq = (x = {}) => book({ format: 'cbz', pageOrder: 1, ...x });
const file = (v, b) => JSON.stringify({ v, books: [b], marks: [] });
const rec = (v, b) => parseBackup(file(v, b)).books[0].rec;
const rejects = (v, b) => { try { parseBackup(file(v, b)); return false; } catch (e) { return e instanceof BackupError; } };

ok('registro antigo sem format é PDF', formatOf({}) === 'pdf' && isPdf({}) && canCloud({}) && openBlock({}) === null);
ok('format "pdf" explícito é PDF', isPdf({ format: 'pdf' }) && canCloud({ format: 'pdf' }));
ok('CBZ não é PDF, não vai à nuvem e não abre', !isPdf(hq()) && isSupported(hq()) && !canCloud(hq()) && openBlock(hq()).includes('CBZ'));
ok('formato desconhecido nunca é tratado como PDF', ['epub', 'cbr', '', 'PDF', 1].every((f) => !isPdf({ format: f }) && !canCloud({ format: f }) && !isSupported({ format: f }) && openBlock({ format: f })));
ok('CBZ com ordem de páginas de outra versão não é suportado', !isSupported(hq({ pageOrder: 2 })));
for (const v of [1, 2, 3]) ok(`v${v}: PDF sem format e com format "pdf" são aceitos sem gravar o campo`, !('format' in rec(v, book())) && !('format' in rec(v, book({ format: 'pdf' }))));
ok('v3: metadados de HQ preservados', rec(3, hq()).format === 'cbz' && rec(3, hq()).pageOrder === 1 && rec(3, hq({ file: null })).format === 'cbz');
for (const [nome, v, b] of [
  ['formato desconhecido', 3, book({ format: 'epub' })], ['CBR', 3, book({ format: 'cbr' })], ['format vazio', 3, book({ format: '' })], ['format objeto', 3, book({ format: {} })], ['format com HTML', 3, book({ format: '<img>' })],
  ['HQ em v2', 2, hq()], ['HQ em v1', 1, hq()], ['HQ sem pageOrder', 3, book({ format: 'cbz' })], ['pageOrder desconhecido', 3, hq({ pageOrder: 2 })], ['pageOrder em texto', 3, hq({ pageOrder: '1' })],
  ['pageOrder em PDF', 2, book({ pageOrder: 1 })], ['HQ com arquivo embutido', 3, hq({ file: 'data:application/zip;base64,UEsDBA==' })], ['HQ com propriedade extra', 3, hq({ entries: [] })], ['versão 4', 4, book()],
]) ok('rejeita ' + nome, rejects(v, b));
console.log(`\nFORMATOS (regras e validação): ${n - bad}/${n} OK`); process.exit(bad ? 1 : 0);
