// Casos do leitor de ZIP/CBZ. O mesmo arquivo roda no Node (unit.mjs) e no Chromium (e2e.py).
import { openZip, ZipError, crc32, supportsDeflate } from '../../cbz/zip.js';
import { openCbz, comparePaths, isAuxiliary } from '../../cbz/pages.js';
import { LIMITS } from '../../cbz/limits.js';
import { IMG } from './fixtures.mjs';

const enc = new TextEncoder();
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const IM = Object.fromEntries(Object.entries(IMG).map(([k, v]) => [k, b64(v)]));
const deflate = async (d) => new Uint8Array(await new Response(new Blob([d]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
const le = (...fields) => { const out = []; for (const [size, v] of fields) for (let i = 0; i < size; i++) out.push(Math.floor(v / 256 ** i) % 256); return new Uint8Array(out); };

/* Gerador de ZIP com todos os campos manipuláveis, para construir arquivos defeituosos. */
async function zip(files, o = {}) {
  const parts = [], central = []; let at = 0;
  for (const f of files) {
    const name = f.rawName || enc.encode(f.name), data = typeof f.data === 'string' ? enc.encode(f.data) : f.data || new Uint8Array();
    const method = f.method ?? 0, body = f.body || (method === 8 ? await deflate(data) : data);
    const flags = f.flags ?? 0x800, crc = f.crc ?? crc32(data), csize = f.csize ?? body.length, size = f.size ?? data.length, extra = f.extra || new Uint8Array(), dd = flags & 8;
    const lname = f.localName ? enc.encode(f.localName) : name;
    const lx = f.localExtra || new Uint8Array();
    const local = le([4, f.localSig ?? 0x04034b50], [2, 20], [2, f.localFlags ?? flags], [2, f.localMethod ?? method], [4, 0], [4, dd ? 0 : f.localCrc ?? crc], [4, dd ? 0 : f.localCsize ?? csize], [4, dd ? 0 : f.localSize ?? size], [2, lname.length], [2, lx.length]);
    const offset = f.offset ?? at;
    central.push(le([4, f.centralSig ?? 0x02014b50], [2, 20], [2, 20], [2, flags], [2, method], [4, 0], [4, crc], [4, csize], [4, size], [2, name.length], [2, extra.length], [2, 0], [2, f.disk ?? 0], [2, 0], [4, 0], [4, offset]), name, extra);
    const descriptor = f.descriptor ? f.descriptor : dd ? le([4, 0x08074b50], [4, crc], [4, csize], [4, size]) : new Uint8Array();
    for (const p of [local, lname, lx, body, descriptor]) { parts.push(p); at += p.length; }
  }
  const cd = new Uint8Array(await new Blob(central).arrayBuffer()), comment = enc.encode(o.comment || '');
  const locator = o.locator ? le([4, 0x07064b50], [4, 0], [4, 0], [4, 0], [4, 1]) : new Uint8Array();
  const count = o.count ?? files.length;
  const end = le([4, 0x06054b50], [2, o.disk ?? 0], [2, 0], [2, o.onDisk ?? count], [2, count], [4, o.cdSize ?? cd.length], [4, o.cdOffset ?? at + (o.locator ? 0 : 0)], [2, comment.length]);
  return new Blob([...parts, cd, locator, end, comment, o.trailing || new Uint8Array()]);
}
const page = (name, extra = {}) => ({ name, data: IM.jpeg, ...extra });
const names = (cbz) => cbz.pages.map((p) => p.name);
/* Devolve `data` + 4 bytes escolhidos para que o CRC32 do conjunto seja `target`. */
function forge(data, target) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const index = []; let r = (target ^ 0xffffffff) >>> 0;
  for (let i = 3; i >= 0; i--) { index[i] = table.findIndex((t) => t >>> 24 === r >>> 24); r = ((r ^ table[index[i]]) << 8) >>> 0; }
  let reg = (crc32(data) ^ 0xffffffff) >>> 0; const tail = index.map((i) => { const b = (reg ^ i) & 255; reg = (table[i] ^ (reg >>> 8)) >>> 0; return b; });
  return new Uint8Array([...data, ...tail]);
}

export async function run() {
  const results = [];
  const ok = (name, cond, detail) => results.push([name, !!cond, cond ? '' : String(detail ?? '')]);
  const code = async (fn) => { try { await fn(); return 'sem erro'; } catch (e) { return e instanceof ZipError ? e.code : `${e.name}: ${e.message}`; } };
  const rejects = async (name, expected, blob, opts) => { const c = await code(async () => { const z = await openCbz(await blob, opts); for (let i = 1; i <= z.pages.length; i++) await z.readPage(i); }); ok(name, c === expected, c); };
  const guard = async (name, fn) => { try { await fn(); } catch (e) { ok(name, false, e.stack || e); } };

  await guard('válidos', async () => {
    for (const method of [0, 8]) {
      const z = await openCbz(await zip([page('01.jpg', { method }), page('02.jpg', { method })]));
      const r = await z.readPage(2);
      ok(`ZIP válido ${method ? 'com Deflate' : 'sem compactação'}: índice, páginas e bytes idênticos`, z.pages.length === 2 && z.pageOrder === 1 && r.blob.type === 'image/jpeg' && crc32(new Uint8Array(await r.blob.arrayBuffer())) === crc32(IM.jpeg));
    }
    for (const [k, type] of [['jpeg', 'image/jpeg'], ['jpegProgExif', 'image/jpeg'], ['png', 'image/png'], ['gif', 'image/gif'], ['webp', 'image/webp'], ['webpLossless', 'image/webp'], ['webpAlpha', 'image/webp']]) {
      for (const method of [0, 8]) {
        const z = await openCbz(await zip([{ name: 'pagina.bin', data: IM[k], method }])), r = await z.readPage(1);
        ok(`imagem ${k} (método ${method}): reconhecida pelo conteúdo, 7x5`, r.blob.type === type && r.width === 7 && r.height === 5, `${r.blob.type} ${r.width}x${r.height}`);
      }
    }
    const dd = await openCbz(await zip([page('a.jpg', { flags: 0x808, method: 8 })], { comment: 'comentário do arquivo' }));
    ok('descritor de dados e comentário no fim são aceitos', (await dd.readPage(1)).width === 7);
  });

  await guard('nomes e ordem', async () => {
    const z = await openCbz(await zip([page('Capítulo 2/p1.jpg'), { name: 'Capítulo 2/', data: '' }, page('Capítulo 10/p1.jpg'), page('Capítulo 2/p10.jpg'), page('Capítulo 2/p9.jpg'), page('capa.jpg'), { name: 'vazia/', data: '' }]));
    ok('subpastas: capítulos e páginas em ordem natural', names(z).join('|') === 'capa.jpg|Capítulo 2/p1.jpg|Capítulo 2/p9.jpg|Capítulo 2/p10.jpg|Capítulo 10/p1.jpg', names(z));
    const sorted = ['001.jpg', '1a.jpg', '2.jpg', '10.jpg', 'arvore.jpg', 'Árvore 2.jpg', 'Zebra.jpg'];
    ok('números pelo valor; acentos e maiúsculas não mudam a posição', [...sorted].reverse().sort(comparePaths).join() === sorted.join(), [...sorted].reverse().sort(comparePaths));
    ok('nome sem sufixo vem antes do com sufixo', ['p 2.jpg', 'p-extra.jpg', 'p.jpg'].sort(comparePaths)[0] === 'p.jpg');
    ok('números muito longos sem perda de precisão', comparePaths('9007199254740993.jpg', '9007199254740992.jpg') > 0);
    const mix = ['b/2.jpg', 'B/1.jpg', '01.jpg', '1.jpg', 'É.jpg', 'e.jpg'], a = [...mix].sort(comparePaths).join(), b = [...mix].reverse().sort(comparePaths).join();
    ok('ordem total: independe da ordem de entrada', a === b && mix.every((x) => mix.every((y) => x === y || comparePaths(x, y) !== 0)));
    const nfd = await openCbz(await zip([page('e\u0301 2.jpg'), page('é 1.jpg')]));
    ok('acentos compostos e decompostos ordenam juntos', nfd.pages[0].name === 'é 1.jpg');
    const one = async (f) => (await openCbz(await zip([f]))).pages[0].name;
    ok('UTF-8 com o bit ligado', (await one(page('Ação/página.jpg'))) === 'Ação/página.jpg');
    ok('UTF-8 sem o bit', (await one(page('página.jpg', { flags: 0 }))) === 'página.jpg');
    ok('CP437 (ZIP antigo)', (await one(page('', { rawName: new Uint8Array([0x70, 0xa0, 0x67, 0x2e, 0x6a, 0x70, 0x67]), flags: 0 }))) === 'pág.jpg');
    const raw = new Uint8Array([0x78, 0x2e, 0x6a, 0x70, 0x67]), uni = enc.encode('ção.jpg'), field = new Uint8Array([...le([2, 0x7075], [2, 5 + uni.length], [1, 1], [4, crc32(raw)]), ...uni]);
    ok('campo extra de nome Unicode', (await one(page('', { rawName: raw, extra: field, flags: 0 }))) === 'ção.jpg');
  });

  await guard('auxiliares e não imagens', async () => {
    const z = await openCbz(await zip([page('__MACOSX/a.jpg'), page('x/__macosx/b.jpg'), page('.oculto.jpg'), page('.git/c.jpg'), page('x/.d/e.jpg'), page('Thumbs.db'), page('x/THUMBS.DB'),
      { name: 'ComicInfo.xml', data: '<ComicInfo/>' }, { name: 'leia.jpg', data: 'isto é texto' }, { name: 'desenho.svg', data: '<svg xmlns="http://www.w3.org/2000/svg"/>' }, { name: 'falso.jpg', data: '<?xml version="1.0"?><svg/>' }, { name: 'vazio.jpg', data: '' }, page('ok.jpg')]));
    ok('auxiliares, ocultos, Thumbs.db e não imagens ficam de fora', names(z).join() === 'ok.jpg' && z.ignored.length === 12, JSON.stringify([names(z), z.ignored.length]));
    ok('SVG é ignorado mesmo com extensão de imagem', ['desenho.svg', 'falso.jpg'].every((n) => z.ignored.some((i) => i.name === n && i.reason === 'not-image')));
    ok('isAuxiliary não descarta nomes comuns', !isAuxiliary('capítulo.1/pagina.01.jpg') && !isAuxiliary('thumbs/1.jpg'));
    await rejects('só SVG: sem páginas', 'no-pages', zip([{ name: 'a.svg', data: '<svg/>' }]));
    await rejects('ZIP vazio: sem páginas', 'no-pages', zip([]));
    await rejects('imagem só com assinatura', 'bad-image', zip([{ name: 'a.jpg', data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) }]));
    await rejects('PNG cortado no cabeçalho', 'bad-image', zip([{ name: 'a.png', data: IM.png.slice(0, 18) }]));
    const huge = IM.png.slice(); new DataView(huge.buffer).setUint32(16, 100000); new DataView(huge.buffer).setUint32(20, 100000);
    await rejects('resolução excessiva declarada no cabeçalho', 'image-too-large', zip([{ name: 'a.png', data: huge }]));
  });

  await guard('rejeições estruturais', async () => {
    const good = await zip([page('a.jpg', { method: 8 }), page('b.jpg')]);
    await rejects('não é ZIP (RAR renomeado)', 'not-zip', new Blob(['Rar!\x1a\x07\x00', new Uint8Array(100)]));
    await rejects('arquivo vazio', 'not-zip', new Blob([]));
    for (const [nome, end] of [['sem o último byte', good.size - 1], ['sem o registro final', good.size - 22], ['pela metade', good.size >> 1], ['só o começo', 40]]) await rejects('truncado: ' + nome, 'malformed', good.slice(0, end));
    await rejects('começo cortado', 'malformed', good.slice(10));
    await rejects('dados sobrando no fim', 'malformed', zip([page('a.jpg')], { trailing: enc.encode('lixo') }));
    await rejects('dados antes do ZIP', 'malformed', new Blob(['PK\x03\x04prefixo', good]));
    for (const [nome, f] of [['assinatura local', { localSig: 0x11111111 }], ['nome local', { localName: 'z.jpg' }], ['método local', { localMethod: 8 }], ['CRC local', { localCrc: 1 }], ['tamanho local', { localSize: 3 }], ['tamanho compactado local', { localCsize: 3 }]])
      await rejects(`cabeçalho inconsistente: ${nome}`, 'malformed', zip([page('a.jpg', f)]));
    await rejects('assinatura do índice', 'malformed', zip([page('a.jpg', { centralSig: 5 })]));
    await rejects('contagem maior que o índice', 'malformed', zip([page('a.jpg')], { count: 2 }));
    await rejects('contagem menor que o índice', 'malformed', zip([page('a.jpg'), page('b.jpg')], { count: 1 }));
    await rejects('posição do índice errada', 'malformed', zip([page('a.jpg')], { cdOffset: 3 }));
    await rejects('offset além do arquivo', 'malformed', zip([page('a.jpg', { offset: 999999 })]));
    await rejects('offset dentro do índice', 'malformed', zip([page('a.jpg', { offset: 700 })]));
    await rejects('entradas sobrepostas (mesmos dados)', 'malformed', zip([page('a.jpg'), page('b.jpg', { offset: 0, localName: 'a.jpg' })]));
    await rejects('nome repetido', 'malformed', zip([page('a.jpg'), page('a.jpg')]));
    for (const p of ['../a.jpg', 'x/../../a.jpg', '/a.jpg', 'C:/a.jpg', 'x\\a.jpg', 'x//a.jpg', './a.jpg', 'a\u0000.jpg']) await rejects('caminho inválido: ' + JSON.stringify(p), 'bad-path', zip([page(p)]));
    await rejects('UTF-8 marcado e inválido', 'malformed', zip([page('', { rawName: new Uint8Array([0xff, 0xfe]) })]));
    for (const m of [1, 9, 12, 14, 93]) await rejects(`método ${m} não suportado`, 'method', zip([page('a.jpg', { method: m })]));
    await rejects('cifrado (bit de senha)', 'encrypted', zip([page('a.jpg', { flags: 0x801 })]));
    await rejects('cifrado forte', 'encrypted', zip([page('a.jpg', { flags: 0x840 })]));
    await rejects('cifrado AES (método 99)', 'encrypted', zip([page('a.jpg', { method: 99 })]));
    await rejects('cifrado só no cabeçalho local', 'encrypted', zip([page('a.jpg', { localFlags: 0x801 })]));
    await rejects('ZIP64: tamanho sentinela', 'zip64', zip([page('a.jpg', { size: 0xffffffff })]));
    await rejects('ZIP64: offset sentinela', 'zip64', zip([page('a.jpg', { offset: 0xffffffff })]));
    await rejects('ZIP64: campo extra', 'zip64', zip([page('a.jpg', { extra: le([2, 1], [2, 8], [4, 0], [4, 0]) })]));
    await rejects('ZIP64: só no cabeçalho local', 'zip64', zip([page('a.jpg', { localSize: 0xffffffff, localCsize: 0xffffffff })]));
    await rejects('ZIP64: localizador', 'zip64', zip([page('a.jpg')], { locator: true, cdOffset: 0 }));
    await rejects('ZIP64: contagem sentinela', 'zip64', zip([page('a.jpg')], { count: 0xffff }));
    await rejects('vários discos (registro final)', 'multi-disk', zip([page('a.jpg')], { disk: 1 }));
    await rejects('vários discos (entrada)', 'multi-disk', zip([page('a.jpg', { disk: 2 })]));
  });

  await guard('integridade', async () => {
    for (const method of [0, 8]) await rejects(`CRC32 incorreto (método ${method})`, 'crc', zip([page('a.jpg', { method, crc: 12345 })]));
    const changed = IM.jpeg.slice(); changed[changed.length - 3] ^= 1;
    await rejects('byte alterado nos dados', 'crc', zip([page('a.jpg', { body: changed })]));
    const zeros = new Uint8Array(200000); zeros.set(IM.jpeg);
    await rejects('mentira: descompacta MAIS que o declarado (bomba)', 'malformed', zip([{ name: 'a.jpg', data: zeros, method: 8, size: 1000 }]));
    await rejects('mentira: descompacta MENOS que o declarado', 'malformed', zip([page('a.jpg', { method: 8, size: IM.jpeg.length + 10 })]));
    await rejects('dados deflate corrompidos', 'malformed', zip([page('a.jpg', { method: 8, body: new Uint8Array([7, 255, 255, 255]) })]));
    /* Sobra depois do fim do deflate: o Chromium acusa erro; o Node ignora. Nos dois casos, o que for entregue tem de ser exato. */
    const junk = await zip([page('a.jpg', { method: 8, body: new Uint8Array([...await deflate(IM.jpeg), 1, 2, 3, 4]) })]);
    let got = null; const c = await code(async () => { got = new Uint8Array(await (await (await openCbz(junk)).readPage(1)).blob.arrayBuffer()); });
    ok(`lixo depois do fluxo deflate: recusado ou ignorado sem alterar o conteúdo (aqui: ${c})`, c === 'malformed' || (c === 'sem erro' && crc32(got) === crc32(IM.jpeg)), c);
    await rejects('stored com tamanhos diferentes', 'malformed', zip([page('a.jpg', { size: 10 })]));
  });

  await guard('limites', async () => {
    const three = () => zip([page('1.jpg'), page('2.jpg'), page('3.jpg')]);
    await rejects('entradas demais', 'too-many-entries', three(), { limits: { maxEntries: 2 } });
    await rejects('páginas demais', 'too-many-pages', three(), { limits: { maxPages: 2 } });
    await rejects('entrada grande demais (declarado)', 'entry-too-large', zip([page('a.jpg', { method: 8, size: LIMITS.maxEntryBytes + 1 })]));
    await rejects('total descompactado excessivo', 'total-too-large', three(), { limits: { maxTotalBytes: IM.jpeg.length * 2 } });
    await rejects('total excessivo com os limites padrão (27 x 39 MiB declarados)', 'total-too-large', zip(Array.from({ length: 27 }, (_, i) => page(`${i}.jpg`, { method: 8, size: 39 * 1048576 }))));
    await rejects('índice grande demais', 'directory-too-large', three(), { limits: { maxCentralDirectoryBytes: 100 } });
    await rejects('arquivo grande demais', 'file-too-large', three(), { limits: { maxFileBytes: 100 } });
    await rejects('5001 entradas com os limites padrão', 'too-many-entries', zip(Array.from({ length: 5001 }, (_, i) => ({ name: `${i}.txt`, data: '' }))));
    const exact = await openCbz(await three(), { limits: { maxPages: 3, maxEntries: 3, maxTotalBytes: IM.jpeg.length * 3 } });
    ok('valores exatamente no limite são aceitos', exact.pages.length === 3 && Object.isFrozen(LIMITS));
    let typo = false; try { await openZip(await three(), { limits: { maxPage: 1 } }); } catch (e) { typo = e instanceof TypeError; }
    ok('limite com nome errado não é ignorado em silêncio', typo);
  });

  await guard('recursos', async () => {
    const filler = new Uint8Array(1 << 20); filler.set(IM.jpeg);
    const big = await zip(Array.from({ length: 20 }, (_, i) => ({ name: `${i}.jpg`, data: filler })));
    let bytes = 0; const real = Blob.prototype.arrayBuffer;   // conta o que é LIDO (recortar um Blob não lê nada)
    Blob.prototype.arrayBuffer = function () { bytes += this.size; return real.call(this); };
    let z; try {
    z = await openCbz(big); const listing = bytes;
    ok('listar lê só o índice e o começo de cada página (< 1% de 20 MiB)', z.pages.length === 20 && listing < big.size / 100, listing);
    bytes = 0; await z.readPage(7); ok('ler uma página lê só aquela entrada', bytes >= (1 << 20) && bytes < (1 << 20) + 200, bytes);
    } finally { Blob.prototype.arrayBuffer = real; }
    const ac = new AbortController(); ac.abort();
    ok('cancelamento interrompe a abertura e a leitura', (await code(() => openCbz(big, { signal: ac.signal }))).startsWith('AbortError') && (await code(() => z.readPage(1, { signal: ac.signal }))).startsWith('AbortError'));
    const stored = await zip([page('a.jpg')]), packed = await zip([page('a.jpg', { method: 8 })]), original = globalThis.DecompressionStream;
    globalThis.DecompressionStream = undefined;
    try {
      ok('sem DecompressionStream: detectado; stored abre e deflate avisa', !supportsDeflate() && (await (await openCbz(stored)).readPage(1)).width === 7 && (await code(() => openCbz(packed))) === 'no-deflate');
    } finally { globalThis.DecompressionStream = original; }
  });

  /* Regressões da revisão independente da Etapa 1: indicadores e campos extras. */
  const field = (id, data) => new Uint8Array([...le([2, id], [2, data.length]), ...data]);
  const cat = (...a) => new Uint8Array(a.flatMap((x) => [...x]));
  const opensOnly = async (blob) => code(async () => { await openZip(await blob); });   // sem depender de ler a página
  const both = async (name, expected, f) => { const c = await opensOnly(zip([page('a.jpg', f)])); ok(name, c === expected, c); await rejects(name + ' (também pelo openCbz)', expected, zip([page('a.jpg', f)])); };

  await guard('indicadores', async () => {
    for (const [nome, flags, localFlags] of [['UTF-8 só no central', 0x800, 0], ['UTF-8 só no local', 0, 0x800], ['descritor de dados só no local', 0x800, 0x808], ['descritor de dados só no central', 0x808, 0x800],
      ['opção de compactação diferente', 0x800, 0x802], ['bit de dados remendados só no local', 0x800, 0x820], ['bit reservado só no local', 0x800, 0x880]])
      await both('indicadores local/central diferentes: ' + nome, 'malformed', { method: 8, flags, localFlags });
    await both('cifra forte só no cabeçalho local continua identificada como cifra', 'encrypted', { localFlags: 0x840 });
  });

  await guard('campos extras', async () => {
    const stamp = field(0x5455, new Uint8Array([3, 1, 2, 3, 4])), unix = field(0x7875, new Uint8Array([1, 4, 0, 0, 0, 0, 4, 0, 0, 0, 0]));
    await both('ZIP64 local sem valores sentinela', 'zip64', { localExtra: field(1, new Uint8Array(16)) });
    await both('ZIP64 local vazio', 'zip64', { localExtra: field(1, new Uint8Array()) });
    await both('ZIP64 local depois de outro campo', 'zip64', { localExtra: cat(stamp, field(1, new Uint8Array(8))) });
    await both('AES só no campo extra local', 'encrypted', { localExtra: field(0x9901, new Uint8Array(7)) });
    await both('campo local truncado (comprimento maior que o disponível)', 'malformed', { localExtra: cat(le([2, 0x5455], [2, 10]), new Uint8Array(3)) });
    for (const n of [1, 2, 3]) {
      await both(`campo extra local com ${n} byte(s) sobrando`, 'malformed', { localExtra: cat(stamp, new Uint8Array(n)) });
      await both(`campo extra central com ${n} byte(s) sobrando`, 'malformed', { extra: cat(stamp, new Uint8Array(n)) });
    }
    await both('campo central truncado', 'malformed', { extra: cat(le([2, 0x5455], [2, 10]), new Uint8Array(3)) });
    for (const method of [0, 8]) {
      const z = await openCbz(await zip([page('1.jpg', { method, extra: cat(stamp, unix), localExtra: cat(field(0x5455, new Uint8Array(13)), unix, field(0, new Uint8Array(3))) }), page('2.jpg', { method })]));
      ok(`campos extras válidos, locais e centrais, de tamanhos diferentes (método ${method})`, (await z.readPage(1)).width === 7 && (await z.readPage(2)).width === 7);
      const d = await openCbz(await zip([page('1.jpg', { method, flags: 0x808, extra: stamp, localExtra: stamp }), page('2.jpg', { method, flags: 0x808 })]));
      ok(`ZIP com descritor de dados (método ${method}) continua aceito`, (await d.readPage(1)).width === 7 && (await d.readPage(2)).width === 7);
    }
    const dup = await openCbz(await zip([page('a.jpg', { extra: cat(stamp, stamp, field(0, new Uint8Array()), field(0, new Uint8Array())), localExtra: cat(stamp, stamp) })]));
    ok('campos extras repetidos e sem significado para o leitor são aceitos', dup.pages.length === 1);
    const raw = new Uint8Array([0x78, 0x2e, 0x6a, 0x70, 0x67]), uni = (n) => field(0x7075, cat([1], le([4, crc32(raw)]), enc.encode(n)));
    await both('dois nomes Unicode diferentes para o mesmo arquivo', 'malformed', { rawName: raw, flags: 0, extra: cat(uni('um.jpg'), uni('dois.jpg')) });
    ok('nome Unicode repetido e idêntico é aceito', (await openCbz(await zip([page('', { rawName: raw, flags: 0, extra: cat(uni('um.jpg'), uni('um.jpg')) })]))).pages[0].name === 'um.jpg');
    for (const [nome, f] of [['ignorado (__MACOSX)', page('__MACOSX/x', { localExtra: field(1, new Uint8Array(16)) })], ['de pasta', { name: 'p/', data: '', localExtra: field(1, new Uint8Array(16)) }]])
      await rejects(`ZIP64 local em arquivo ${nome} também é recusado`, 'zip64', zip([page('a.jpg'), f]));
    /* o campo extra local empurra os dados: eles não podem invadir a entrada seguinte */
    const first = page('a.jpg', { localExtra: field(0x5455, new Uint8Array(40)) }), second = page('b.jpg');
    const whole = new Uint8Array(await (await zip([first, second])).arrayBuffer()); new DataView(whole.buffer).setUint16(28, 60, true);
    const c = await opensOnly(new Blob([whole])); ok('comprimento extra local que leva os dados para cima da próxima entrada', c === 'malformed', c);
  });

  /* Segunda revisão da Etapa 1: indicadores aceitos (APPNOTE 4.4.4) e descritor de dados (4.3.9). */
  await guard('indicadores aceitos', async () => {
    const flag = async (name, expected, method, bits) => {
      const blob = () => zip([page('a.jpg', { method, flags: 0x800 | bits })]);
      const c = await code(async () => { await openZip(await blob()); });   // já na abertura
      ok(name, c === expected, c);
    };
    for (let bit = 0; bit < 16; bit++) {
      const v = 1 << bit; if (v === 0x800 || v === 8) continue;
      const crypto = v === 1 || v === 64 || v === 8192;
      for (const method of [0, 8]) {
        const expected = crypto ? 'encrypted' : (v === 2 || v === 4) && method === 8 ? 'sem erro' : 'flags';
        await flag(`bit ${bit} (0x${v.toString(16).padStart(4, '0')}) em ${method ? 'Deflate' : 'Stored'}: ${expected === 'sem erro' ? 'aceito' : 'recusado (' + expected + ')'}`, expected, method, v);
      }
    }
    await flag('Deflate com os dois bits de opção (0x0006)', 'sem erro', 8, 6);
    await flag('Stored com os dois bits de opção (0x0006)', 'flags', 0, 6);
    for (const method of [0, 8]) for (const utf of [0, 0x800]) for (const dd of [0, 8]) {
      const z = await openCbz(await zip([page('a.jpg', { method, flags: utf | dd | (method ? 6 : 0) })]));
      ok(`combinação válida: método ${method}, UTF-8 ${utf ? 'sim' : 'não'}, descritor ${dd ? 'sim' : 'não'}`, (await z.readPage(1)).width === 7);
    }
  });

  await guard('descritor de dados', async () => {
    const SIG = 0x08074b50, dsc = (signed, crc, csize, size) => le(...(signed ? [[4, SIG]] : []), [4, crc], [4, csize], [4, size]);
    const opens = async (name, expected, files) => { const c = await code(async () => { await openZip(await zip(files)); }); ok(name, c === expected, c); };
    for (const method of [0, 8]) {
      const body = method ? await deflate(IM.jpeg) : IM.jpeg, crc = crc32(IM.jpeg), n = body.length, m = `método ${method}`;
      const one = (descriptor, extra = {}) => page('a.jpg', { method, flags: 0x808, descriptor, ...extra });
      for (const signed of [true, false]) {
        const s = signed ? 'com assinatura' : 'sem assinatura';
        const z = await openCbz(await zip([one(dsc(signed, crc, n, IM.jpeg.length)), page('b.jpg', { method, flags: 0x808, descriptor: dsc(signed, crc, n, IM.jpeg.length) })]));
        ok(`descritor ${s} válido (${m}), seguido de entrada e de índice`, (await z.readPage(1)).width === 7 && (await z.readPage(2)).width === 7);
        await opens(`descritor ${s}: CRC32 incorreto (${m})`, 'malformed', [one(dsc(signed, crc ^ 1, n, IM.jpeg.length))]);
        await opens(`descritor ${s}: tamanho compactado incorreto (${m})`, 'malformed', [one(dsc(signed, crc, n + 1, IM.jpeg.length))]);
        await opens(`descritor ${s}: tamanho descompactado incorreto (${m})`, 'malformed', [one(dsc(signed, crc, n, IM.jpeg.length + 1))]);
        const short = dsc(signed, crc, n, IM.jpeg.length).slice(0, 8);
        await opens(`descritor ${s} truncado antes da entrada seguinte (${m})`, 'malformed', [one(short), page('b.jpg')]);
        await opens(`descritor ${s} truncado antes do índice (${m})`, 'malformed', [one(short)]);
        const cut = dsc(signed, crc, n, IM.jpeg.length).slice(0, -1);   // falta um byte: o último cairia sobre o que vem depois
        await opens(`descritor ${s} invade a entrada seguinte (${m})`, 'malformed', [one(cut), page('b.jpg')]);
        await opens(`descritor ${s} invade o diretório central (${m})`, 'malformed', [one(cut)]);
      }
      await opens(`descritor ausente antes do índice (${m})`, 'malformed', [one(new Uint8Array())]);
      await opens(`descritor ausente antes da entrada seguinte (${m})`, 'malformed', [one(new Uint8Array()), page('b.jpg')]);
      await opens(`descritor separado dos dados por um byte (${m})`, 'malformed', [one(new Uint8Array([0, ...dsc(true, crc, n, IM.jpeg.length)]))]);
      await opens(`descritor de 64 bits (ZIP64) não é aceito (${m})`, 'malformed', [one(le([4, SIG], [4, crc], [8, n], [8, IM.jpeg.length]))]);
      await opens(`descritor de arquivo ignorado também é conferido (${m})`, 'malformed', [page('a.jpg'), page('__MACOSX/x', { method, flags: 0x808, descriptor: dsc(true, 0, n, IM.jpeg.length) })]);

      /* CRC32 do conteúdo igual à assinatura opcional: 4 bytes forjados no fim da imagem produzem esse CRC. */
      const data = forge(IM.jpeg, SIG), fbody = method ? await deflate(data) : data;
      ok(`preparo: CRC32 forjado igual à assinatura (${m})`, crc32(data) === SIG);
      for (const signed of [true, false]) {
        const z = await openCbz(await zip([page('a.jpg', { method, data, flags: 0x808, descriptor: dsc(signed, SIG, fbody.length, data.length) })]));
        ok(`colisão CRC = assinatura, descritor ${signed ? 'com' : 'sem'} assinatura: aceito (${m})`, (await z.readPage(1)).width === 7);
      }
      await opens(`colisão: assinatura sozinha não vale como CRC (${m})`, 'malformed', [page('a.jpg', { method, data, flags: 0x808, descriptor: le([4, SIG], [4, fbody.length + 1], [4, data.length]) })]);
    }
    const plain = await openCbz(await zip([page('a.jpg'), page('b.jpg', { method: 8 })]));
    ok('sem o bit 3, nada é exigido depois dos dados', (await plain.readPage(2)).width === 7);
  });

  await guard('mutações', async () => {
    const base = new Uint8Array(await (await zip([page('a/1.jpg', { method: 8 }), page('a/2.jpg'), { name: 'i.xml', data: '<x/>' }])).arrayBuffer());
    let seed = 7; const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    let other = null;
    for (let i = 0; i < 1500 && !other; i++) {
      const m = base.slice(); for (let k = 0; k <= rnd(3); k++) m[rnd(m.length)] = rnd(256);
      const c = await code(async () => { const z = await openCbz(new Blob([m])); for (const p of z.pages) await z.readPage(p.number); });
      if (c.includes(':')) other = `#${i} ${c}`;
    }
    ok('1500 arquivos corrompidos ao acaso: só sucesso ou ZipError, sem travar', !other, other);
  });
  return results;
}
