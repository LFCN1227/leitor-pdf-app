// node tests/cbz/unit.mjs
import { run } from './cases.mjs';
const r = await run();
for (const [name, pass, detail] of r) console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  -> ' + detail : ''));
const n = r.filter((x) => x[1]).length; console.log(`\nZIP/CBZ (Node): ${n}/${r.length} OK`); process.exit(n === r.length ? 0 : 1);
