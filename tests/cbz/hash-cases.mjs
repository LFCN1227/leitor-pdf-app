// Casos do SHA-256 e do hash de Blob. O mesmo arquivo roda no Node (hash-unit.mjs) e no Chromium (hash-e2e.py).
import { Sha256, hashBlob, HashError, HASH_CONFIG } from '../../cbz/sha256.js';
import { createHashHandler } from '../../cbz/worker.js';
import { createHasher } from '../../cbz/hasher.js';

const enc = new TextEncoder();
const oneShot = (d) => new Sha256().update(d).hex();
const reference = async (d) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', d)), (x) => x.toString(16).padStart(2, '0')).join('');
export function random(n, seed = 1) { const a = new Uint8Array(n); let s = seed; for (let i = 0; i < n; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; a[i] = s >>> 24; } return a; }

/* Vetores: FIPS 180 / NIST para os textos conhecidos; os de 'a' repetido foram gerados com o hashlib do Python. */
const NIST = [
  ['string vazia', '', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['"abc"', 'abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ['448 bits (padding em bloco extra)', 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
  ['896 bits (vários blocos)', 'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu', 'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1'],
  ['um milhão de "a" (mensagem longa)', 'a'.repeat(1e6), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'],
];
const REPEATED = {
  1: 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb', 55: '9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318',
  56: 'b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a', 57: 'f13b2d724659eb3bf47f2dd6af1accc87b81f09f59f2b75e5c0bed6589dfe8c6',
  63: '7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34', 64: 'ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb',
  65: '635361c48bb9eab14198e76ea8ab7f1a41685d6ad62aa9146d301d4f17eb0ae0', 111: '6374f73208854473827f6f6a3f43b1f53eaa3b82c21c1a6d69a2110b2a79baad',
  112: 'f54353008a2553262ecdc4a34749563ba0950e8b0fc8652780b0a614b99683c1', 119: '31eba51c313a5c08226adf18d4a359cfdfd8d2e816b13f4af952f7ea6584dcfb',
  120: '2f3d335432c70b580af0e8e1b3674a7c020d683aa5f73aaaedfdc55af904c21c', 127: 'c57e9278af78fa3cab38667bef4ce29d783787a2f731d4e12200270f0c32320a',
  128: '6836cf13bac400e9105071cd6af47084dfacad4e5e302c94bfed24e013afb73e', 129: 'c12cb024a2e5551cca0e08fce8f1c5e314555cc3fef6329ee994a3db752166ae',
  1000: '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3',
};

export async function run() {
  const results = [];
  const ok = (group, name, cond, detail) => results.push([group, name, !!cond, cond ? '' : String(detail ?? '')]);
  const errorOf = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
  const guard = async (group, fn) => { try { await fn(); } catch (e) { ok(group, 'execução do grupo', false, e.stack || e); } };

  await guard('SHA-256', async () => {
    for (const [name, text, hex] of NIST) ok('SHA-256', name, oneShot(enc.encode(text)) === hex, oneShot(enc.encode(text)));
    for (const [n, hex] of Object.entries(REPEATED)) ok('SHA-256', `${n} bytes "a"`, oneShot(enc.encode('a'.repeat(+n))) === hex);
    ok('SHA-256', 'bytes zero e todos os valores de byte', oneShot(new Uint8Array(64)) === 'f5a5fd42d16a20302798ef6ed309979b43003d2320d9f0e8ea9831a92759fb4b' && oneShot(Uint8Array.from({ length: 1024 }, (_, i) => i % 256)) === '785b0751fc2c53dc14a4ce3d800e69ef9ce1009eb327ccf458afe09c242c26c9');
    let wrong = null;
    for (let n = 0; n <= 300 && wrong === null; n++) { const d = random(n, n + 1); if (oneShot(d) !== await reference(d)) wrong = n; }
    ok('SHA-256', 'todos os comprimentos de 0 a 300 iguais ao crypto.subtle', wrong === null, wrong);
    for (const n of [4095, 4096, 4097, 65535, 1048576, 5_000_003]) { const d = random(n, 7); ok('SHA-256', `${n} bytes iguais ao crypto.subtle`, oneShot(d) === await reference(d)); }
    const d = random(200000, 3), want = await reference(d);
    let bad = null;
    for (const step of [1, 3, 55, 56, 63, 64, 65, 127, 128, 1000, 65537]) { const h = new Sha256(); for (let i = 0; i < d.length; i += step) h.update(d.subarray(i, i + step)); if (h.hex() !== want) bad = step; }
    ok('SHA-256', 'incremental: o mesmo resultado em pedaços de 1 a 65537 bytes', bad === null, bad);
    const mixed = new Sha256(); let at = 0, s = 11; while (at < d.length) { s = (s * 48271) % 2147483647; const n = s % 300; mixed.update(d.subarray(at, at + n)); mixed.update(new Uint8Array()); at += n; }
    ok('SHA-256', 'incremental: pedaços irregulares e atualizações vazias', mixed.hex() === want);
    const buffer = random(100, 9), view = new DataView(buffer.buffer, 10, 50);
    ok('SHA-256', 'aceita ArrayBuffer, DataView e subarray com deslocamento', oneShot(buffer.buffer) === await reference(buffer) && oneShot(view) === await reference(buffer.subarray(10, 60)) && oneShot(new Uint16Array(buffer.buffer, 2, 4)) === await reference(buffer.subarray(2, 10)));
    for (const [name, value] of [['texto', 'abc'], ['número', 5], ['null', null], ['undefined', undefined], ['array comum', [1, 2]], ['Blob', new Blob(['x'])]]) ok('SHA-256', `entrada inválida recusada: ${name}`, (await errorOf(() => new Sha256().update(value))) instanceof TypeError);
    const done = new Sha256(); const first = done.update(enc.encode('abc')).hex();
    ok('SHA-256', 'instância finalizada não pode ser reutilizada', /já finalizada/.test((await errorOf(() => done.update(new Uint8Array(1))))?.message) && /já finalizada/.test((await errorOf(() => done.hex()))?.message));
    ok('SHA-256', 'saída: 64 caracteres hexadecimais minúsculos', /^[0-9a-f]{64}$/.test(first));
  });

  await guard('Blob', async () => {
    const data = random(1_000_003, 5), blob = new Blob([data]), want = await reference(data);
    ok('Blob', 'vazio', (await hashBlob(new Blob([]))) === NIST[0][2]);
    ok('Blob', 'pequeno', (await hashBlob(new Blob(['abc']))) === NIST[1][2]);
    for (const blockSize of [1000, 4096, 65536, 1_000_002, 1_000_003, 1_000_004]) ok('Blob', `blocos de ${blockSize} bytes: mesmo hash`, (await hashBlob(blob, { blockSize })) === want);
    ok('Blob', 'bloco padrão: mesmo hash', (await hashBlob(blob)) === want && HASH_CONFIG.blockSize === 2097152 && Object.isFrozen(HASH_CONFIG));
    const big = random(5 * 1048576 + 7, 8); ok('Blob', 'vários blocos do tamanho padrão', (await hashBlob(new Blob([big]))) === await reference(big));
    ok('Blob', 'nomes diferentes, mesmo conteúdo: mesmo hash', (await hashBlob(new File([data], 'a.cbz'))) === (await hashBlob(new File([data], 'outro nome.zip', { type: 'x/y' }))));
    const flip = data.slice(); flip[500000] ^= 1; ok('Blob', 'um byte alterado (mesmo tamanho): hash diferente', (await hashBlob(new Blob([flip]))) !== want);
    const zip = async (format) => new Blob([await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream(format))).arrayBuffer()]);
    ok('Blob', 'mesmo conteúdo compactado de formas diferentes: hashes dos bytes do arquivo', (await hashBlob(await zip('gzip'))) !== (await hashBlob(await zip('deflate'))));

    /* Blob falso que registra como é lido */
    const spy = (bytes, hooks = {}) => { const log = { open: 0, max: 0, reads: [], whole: 0 }; return { log, size: bytes.length, arrayBuffer() { log.whole++; return Promise.reject(new Error('não usar')); },
      slice(a, b) { return { arrayBuffer: async () => { log.open++; log.max = Math.max(log.max, log.open); log.reads.push(b - a); await null; log.open--; return hooks.read ? hooks.read(a, b) : bytes.slice(a, b).buffer; } }; } }; };
    const s = spy(data); const hex = await hashBlob(s, { blockSize: 100000 });
    ok('Blob', 'um bloco por vez, nunca o arquivo inteiro', hex === want && s.log.max === 1 && s.log.whole === 0 && s.log.reads.length === 11 && Math.max(...s.log.reads) === 100000);

    for (const [name, read] of [['erro do sistema', () => Promise.reject(new DOMException('x', 'NotReadableError'))], ['leitura curta', (a, b) => Promise.resolve(new ArrayBuffer(b - a - 1))]]) {
      let count = 0; const f = spy(data, { read: (a, b) => (++count === 3 ? read(a, b) : data.slice(a, b).buffer) });
      const e = await errorOf(() => hashBlob(f, { blockSize: 100000 }));
      ok('Blob', `falha de leitura (${name}): HashError 'read', sem hash`, e instanceof HashError && e.code === 'read' && count === 3, e);
    }
    for (const [name, value] of [['null', null], ['ArrayBuffer', new ArrayBuffer(1)], ['sem slice', { size: 1 }], ['size inválido', { size: -1, slice() {} }]]) ok('Blob', `objeto inválido recusado: ${name}`, (await errorOf(() => hashBlob(value))) instanceof TypeError);
    for (const o of [{ blockSize: 0 }, { blockSize: 1.5 }, { blockSize: -1 }, { blockSize: HASH_CONFIG.maxBlockSize + 1 }, { maxBlockSize: HASH_CONFIG.hardMaxBlockSize + 1 }, { blockSize: 100, maxBlockSize: 50 }]) ok('Blob', `tamanho de bloco recusado: ${JSON.stringify(o)}`, (await errorOf(() => hashBlob(blob, o))) instanceof RangeError);
    ok('Blob', 'teto de bloco configurável', (await hashBlob(blob, { blockSize: 16 * 1048576, maxBlockSize: 16 * 1048576 })) === want);

    const seen = []; await hashBlob(blob, { blockSize: 300000, onProgress: (p) => seen.push(p) });
    ok('Blob', 'progresso: 0, crescente, 100% no fim', seen[0].processed === 0 && seen[0].percent === 0 && seen.at(-1).percent === 100 && seen.at(-1).processed === blob.size && seen.every((p, i) => p.total === blob.size && (!i || (p.processed > seen[i - 1].processed && p.percent > seen[i - 1].percent))));
    const empty = []; await hashBlob(new Blob([]), { onProgress: (p) => empty.push(p) });
    ok('Blob', 'progresso de arquivo vazio: um único 100%', empty.length === 1 && empty[0].percent === 100);

    for (const [name, stopAt] of [['antes de começar', -1], ['no meio', 300000], ['no último bloco', data.length]]) {
      const ac = new AbortController(), f = spy(data); if (stopAt < 0) ac.abort();
      const e = await errorOf(() => hashBlob(f, { blockSize: 100000, signal: ac.signal, onProgress: (p) => { if (p.processed >= stopAt) ac.abort(); } }));
      ok('Blob', `cancelamento ${name}: AbortError e leitura interrompida`, e?.name === 'AbortError' && !(e instanceof HashError) && f.log.reads.length <= Math.max(0, Math.ceil(stopAt / 100000)), `${e} ${f.log.reads.length}`);
    }
    const thrown = await errorOf(() => hashBlob(blob, { onProgress: () => { throw new Error('do chamador'); } }));
    ok('Blob', 'erro do onProgress é propagado', thrown?.message === 'do chamador');
  });

  /* Protocolo e chamador sem Worker real (SIMULADO). O Worker real é testado em hash-e2e.py. */
  await guard('Protocolo (simulado)', async () => {
    const G = 'Protocolo (simulado)', out = [], handle = createHashHandler((m) => out.push(m));
    const until = async (f) => { for (let i = 0; i < 5000 && !f(); i++) await new Promise((r) => setTimeout(r, 1)); };
    const a = random(300000, 1), b = random(300000, 2), of = (id) => out.filter((m) => m.id === id);
    handle({ type: 'hash', id: 'a', blob: new Blob([a]), blockSize: 100000 }); handle({ type: 'hash', id: 'b', blob: new Blob([b]), blockSize: 100000 }); handle({ type: 'hash', id: 'c', blob: new Blob([a]) });
    handle({ type: 'hash', id: 'a', blob: new Blob([b]) }); handle({ type: 'cancel', id: 'c' }); handle({ type: 'cancel', id: 'inexistente' });
    await until(() => of('b').some((m) => m.type === 'done'));
    ok(G, 'resultados separados por identificador', of('a').at(-1).hash === await reference(a) && of('b').at(-1).hash === await reference(b) && of('b').at(-1).size === 300000);
    ok(G, 'um arquivo por vez: b só começa depois de a terminar', out.findIndex((m) => m.id === 'b' && m.type === 'progress') > out.findIndex((m) => m.id === 'a' && m.type === 'done'));
    ok(G, 'identificador repetido é recusado sem afetar o original', of('a').some((m) => m.error?.code === 'duplicate-id'));
    ok(G, 'cancelar na fila responde aborted, sem resultado', of('c').length === 1 && of('c')[0].error.code === 'aborted');
    handle({ type: 'hash', id: 'd', blob: {} }); await until(() => of('d').length); handle({ type: 'status' });
    ok(G, 'objeto inválido: erro estruturado', of('d')[0].error.code === 'invalid' && of('d')[0].error.name === 'TypeError');
    ok(G, 'nenhum estado retido depois de concluir, falhar ou cancelar', out.at(-1).type === 'status' && out.at(-1).active === 0);
    const inline = createHasher({ useWorker: false });
    const [x, y] = await Promise.all([inline.hash(new Blob([a])), inline.hash(new Blob([b]))]);
    ok(G, 'sem Worker: mesma API, resultados corretos', inline.mode === 'inline' && x === await reference(a) && y === await reference(b) && inline.active === 0);
    const ac = new AbortController(), p = errorOf(() => inline.hash(new Blob([a]), { signal: ac.signal, blockSize: 1000, onProgress: (q) => { if (q.processed) ac.abort(); } }));
    ok(G, 'sem Worker: cancelamento', (await p)?.name === 'AbortError' && inline.active === 0);
    inline.close(); ok(G, 'depois de close() não aceita trabalho', /encerrado/.test((await errorOf(() => inline.hash(new Blob([a]))))?.message));
  });
  return results;
}
