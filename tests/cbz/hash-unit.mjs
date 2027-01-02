// node tests/cbz/hash-unit.mjs
import { createHash } from 'node:crypto';
import { run } from './hash-cases.mjs';
import { Sha256 } from '../../cbz/sha256.js';
const r = await run();
// comprimento em bits acima de 2^32 (mensagem > 512 MiB): usa a parte alta do campo de comprimento
const block = new Uint8Array(1048576 + 1).map((_, i) => i * 31), mine = new Sha256(), ref = createHash('sha256');
for (let i = 0; i < 600; i++) { mine.update(block); ref.update(block); }
r.push(['SHA-256', '600 MiB em blocos (comprimento > 2^32 bits) igual ao node:crypto', mine.hex() === ref.digest('hex'), '']);
for (const [group, name, pass, detail] of r) console.log((pass ? 'PASS ' : 'FAIL ') + `[${group}] ${name}` + (detail ? '  -> ' + detail : ''));
for (const g of new Set(r.map((x) => x[0]))) console.log(`${g} (Node): ${r.filter((x) => x[0] === g && x[2]).length}/${r.filter((x) => x[0] === g).length} OK`);
process.exit(r.every((x) => x[2]) ? 0 : 1);
