// cbz/zip.js — leitura e validação de ZIP a partir de um Blob. Só lê os trechos necessários; não sabe nada de imagens.
// Conteúdo do arquivo é entrada não confiável. Sem ZIP64, cifra, vários discos ou métodos além de 0 (stored) e 8 (deflate).
import { withLimits } from './limits.js';

export class ZipError extends Error {
  constructor(code, message) { super(message); this.name = 'ZipError'; this.code = code; }
}
const fail = (code, message) => { throw new ZipError(code, message); };
const bad = (why) => fail('malformed', 'ZIP corrompido ou inválido: ' + why);

const SIG_LOCAL = 0x04034b50, SIG_CENTRAL = 0x02014b50, SIG_END = 0x06054b50, SIG_END64_LOCATOR = 0x07064b50, SIG_DESCRIPTOR = 0x08074b50;
/* Indicadores (APPNOTE 4.4.4). Lista do que é ACEITO; o resto é recusado. Cifra (bits 0, 6 e 13) é tratada antes. */
const FLAG_DESCRIPTOR = 0x0008, FLAG_UTF8 = 0x0800, FLAG_DEFLATE_OPTIONS = 0x0006;   // bits 1 e 2 só existem no Deflate
const allowedFlags = (method) => FLAG_DESCRIPTOR | FLAG_UTF8 | (method === 8 ? FLAG_DEFLATE_OPTIONS : 0);

export function supportsDeflate() {
  try { new DecompressionStream('deflate-raw'); return true; } catch { return false; }
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(bytes, crc = 0) {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const checkAbort = (signal) => { if (signal?.aborted) throw new DOMException('Operação cancelada', 'AbortError'); };
async function read(blob, start, length) {
  if (start < 0 || length < 0 || start + length > blob.size) bad('posição fora do arquivo');
  const bytes = new Uint8Array(await blob.slice(start, start + length).arrayBuffer());
  if (bytes.length !== length) bad('leitura incompleta');
  return bytes;
}
const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/* Nomes: UTF-8 (com ou sem o bit 11); se não for UTF-8 válido e o bit não estiver ligado, CP437 (padrão do ZIP). */
const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';
function decodeName(raw, utf8Flag, extra) {
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const unicode = extra.get(0x7075);   // "Info-ZIP Unicode Path": só vale se conferir com o nome original
  if (unicode && unicode.length > 5 && unicode[0] === 1 && view(unicode).getUint32(1, true) === crc32(raw)) {
    try { return utf8.decode(unicode.subarray(5)); } catch { bad('nome Unicode inválido'); }
  }
  try { return utf8.decode(raw); } catch { if (utf8Flag) bad('nome marcado como UTF-8 é inválido'); }
  return Array.from(raw, (c) => (c < 128 ? String.fromCharCode(c) : CP437[c - 128])).join('');
}
function checkPath(name) {
  const parts = name.replace(/\/$/, '').split('/');
  if (!name || /[\u0000-\u001f\u007f\\]/.test(name) || /^[A-Za-z]:/.test(name) || parts.some((p) => p === '' || p === '.' || p === '..'))
    fail('bad-path', 'O ZIP contém um caminho de arquivo inválido.');
}
/* Campos extras (central e local): a sequência tem de ser consumida por inteiro. IDs repetidos são permitidos;
   só o 0x7075 é lido como conteúdo, então duas versões diferentes dele tornariam o nome ambíguo. */
function extraFields(bytes) {
  const out = new Map(), v = view(bytes); let p = 0;
  while (p < bytes.length) {
    if (p + 4 > bytes.length) bad('bytes sobrando nos campos extras');
    const id = v.getUint16(p, true), size = v.getUint16(p + 2, true);
    if (p + 4 + size > bytes.length) bad('campo extra truncado');
    const data = bytes.subarray(p + 4, p + 4 + size);
    if (id === 0x7075 && out.has(id) && !same(out.get(id), data)) bad('nomes Unicode conflitantes');
    out.set(id, data); p += 4 + size;
  }
  return out;
}
const zip64 = () => fail('zip64', 'ZIP64 ainda não é suportado.');
const encrypted = () => fail('encrypted', 'O arquivo é protegido por senha ou cifrado, o que não é suportado.');

async function findEnd(blob) {
  if (blob.size < 22) fail('not-zip', 'O arquivo não é um ZIP.');
  const length = Math.min(blob.size, 22 + 65535), tail = await read(blob, blob.size - length, length), v = view(tail);
  for (let i = length - 22; i >= 0; i--) {
    // o registro final precisa terminar exatamente no fim do arquivo
    if (v.getUint32(i, true) === SIG_END && i + 22 + v.getUint16(i + 20, true) === length) return { at: blob.size - length + i, v: view(tail.subarray(i, i + 22)) };
  }
  const head = await read(blob, 0, 4);
  if (view(head).getUint32(0, true) !== SIG_LOCAL) fail('not-zip', 'O arquivo não é um ZIP.');
  return bad('fim do arquivo ausente (arquivo truncado ou com dados sobrando)');
}

/** Lê e valida o diretório central. Não descompacta nada. */
export async function openZip(blob, { limits: overrides, signal } = {}) {
  const limits = withLimits(overrides);
  if (!(blob instanceof Blob)) throw new TypeError('openZip espera um Blob ou File');
  if (blob.size > limits.maxFileBytes) fail('file-too-large', 'O arquivo excede o tamanho máximo.');
  checkAbort(signal);
  const end = await findEnd(blob);
  const disk = end.v.getUint16(4, true), cdDisk = end.v.getUint16(6, true), onDisk = end.v.getUint16(8, true),
    count = end.v.getUint16(10, true), cdSize = end.v.getUint32(12, true), cdOffset = end.v.getUint32(16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff || disk === 0xffff) zip64();
  if (end.at >= 20 && view(await read(blob, end.at - 20, 4)).getUint32(0, true) === SIG_END64_LOCATOR) zip64();
  if (disk !== 0 || cdDisk !== 0 || onDisk !== count) fail('multi-disk', 'ZIP dividido em vários discos não é suportado.');
  if (count > limits.maxEntries) fail('too-many-entries', 'O ZIP tem entradas demais.');
  if (cdSize > limits.maxCentralDirectoryBytes) fail('directory-too-large', 'O índice do ZIP é grande demais.');
  if (cdOffset + cdSize !== end.at) bad('posição do índice não confere');

  const cd = await read(blob, cdOffset, cdSize), v = view(cd), entries = [], names = new Set();
  let p = 0, total = 0;
  for (let order = 0; order < count; order++) {
    if (p + 46 > cd.length || v.getUint32(p, true) !== SIG_CENTRAL) bad('entrada do índice inválida');
    const flags = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true), crc = v.getUint32(p + 16, true),
      compressedSize = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true),
      nameLength = v.getUint16(p + 28, true), extraLength = v.getUint16(p + 30, true), commentLength = v.getUint16(p + 32, true),
      diskStart = v.getUint16(p + 34, true), offset = v.getUint32(p + 42, true);
    const next = p + 46 + nameLength + extraLength + commentLength;
    if (next > cd.length) bad('entrada do índice truncada');
    if (!nameLength || nameLength > limits.maxNameBytes) fail('bad-path', 'O ZIP contém um nome de arquivo vazio ou longo demais.');
    const rawName = cd.slice(p + 46, p + 46 + nameLength), extra = extraFields(cd.subarray(p + 46 + nameLength, p + 46 + nameLength + extraLength));
    if (flags & (1 | 64 | 8192) || method === 99 || extra.has(0x9901)) encrypted();
    if (compressedSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff || diskStart === 0xffff || extra.has(0x0001)) zip64();
    if (diskStart !== 0) fail('multi-disk', 'ZIP dividido em vários discos não é suportado.');
    if (method !== 0 && method !== 8) fail('method', `Método de compactação não suportado (${method}).`);
    if (flags & ~allowedFlags(method)) fail('flags', `O ZIP usa um recurso não suportado (indicadores 0x${flags.toString(16)}).`);
    const name = decodeName(rawName, !!(flags & FLAG_UTF8), extra);
    checkPath(name);
    if (names.has(name)) bad('nome repetido');
    names.add(name);
    const directory = name.endsWith('/');
    if (directory && size !== 0) bad('pasta com conteúdo');
    if (method === 0 && compressedSize !== size) bad('tamanhos diferentes em entrada sem compactação');
    if (size > limits.maxEntryBytes) fail('entry-too-large', 'Um arquivo dentro do ZIP excede o tamanho máximo.');
    total += size;
    if (total > limits.maxTotalBytes) fail('total-too-large', 'O conteúdo descompactado excede o tamanho máximo.');
    if (offset + 30 + nameLength + compressedSize > cdOffset) bad('dados fora dos limites');
    entries.push(Object.freeze({ name, rawName, directory, method, flags, crc, compressedSize, size, offset, order }));
    p = next;
  }
  if (p !== cd.length) bad('número de entradas não confere');
  // entradas sobrepostas reaproveitam os mesmos dados (técnica de "zip bomb")
  const byOffset = [...entries].sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < byOffset.length; i++) {
    const a = byOffset[i - 1];
    if (a.offset + 30 + a.rawName.length + a.compressedSize > byOffset[i].offset) bad('entradas sobrepostas');
  }

  /* Descritor de dados (APPNOTE 4.3.9), logo após os dados e antes de `limit`: CRC, tamanho compactado e tamanho,
     com ou sem a assinatura opcional. As duas formas são comparadas com o índice por inteiro, então um CRC igual à
     assinatura não confunde a leitura. Tamanhos de 64 bits (ZIP64) não conferem e são recusados. */
  async function checkDescriptor(entry, at, limit) {
    const length = Math.min(16, limit - at);
    if (length < 12) bad('descritor de dados ausente ou truncado');
    const d = view(await read(blob, at, length));
    const matches = (from) => d.getUint32(from, true) === entry.crc && d.getUint32(from + 4, true) === entry.compressedSize && d.getUint32(from + 8, true) === entry.size;
    const signed = length === 16 && d.getUint32(0, true) === SIG_DESCRIPTOR && matches(4);
    if (!signed && !matches(0)) bad('descritor de dados diferente do índice');
  }

  /* Confere o cabeçalho local contra o índice e devolve onde começam os dados. `limit` = próxima entrada ou índice. */
  async function checkLocal(entry, limit) {
    const head = await read(blob, entry.offset, 30), h = view(head);
    if (h.getUint32(0, true) !== SIG_LOCAL) bad('cabeçalho local ausente');
    const flags = h.getUint16(6, true), method = h.getUint16(8, true), nameLength = h.getUint16(26, true), extraLength = h.getUint16(28, true);
    if (flags & (1 | 64 | 8192)) encrypted();
    if (h.getUint32(18, true) === 0xffffffff || h.getUint32(22, true) === 0xffffffff) zip64();
    if (method !== entry.method || nameLength !== entry.rawName.length) bad('cabeçalho local diferente do índice');
    const rest = await read(blob, entry.offset + 30, nameLength + extraLength);
    if (!same(rest.subarray(0, nameLength), entry.rawName)) bad('cabeçalho local diferente do índice');
    const extra = extraFields(rest.subarray(nameLength));
    if (extra.has(0x0001)) zip64();
    if (extra.has(0x9901)) encrypted();
    if (flags !== entry.flags) bad('indicadores do cabeçalho local diferentes do índice');   // os dois campos são o mesmo dado
    const descriptor = !!(flags & FLAG_DESCRIPTOR);   // com descritor de dados, o cabeçalho local pode trazer zeros
    for (const [at, value] of [[14, entry.crc], [18, entry.compressedSize], [22, entry.size]]) {
      const local = h.getUint32(at, true);
      if (local !== value && !(descriptor && local === 0)) bad('tamanho ou CRC diferente do índice');
    }
    const start = entry.offset + 30 + nameLength + extraLength;
    const end = start + entry.compressedSize;
    if (end > limit) bad('dados fora dos limites');
    if (descriptor) await checkDescriptor(entry, end, limit);
    return start;
  }
  // todos os cabeçalhos locais, inclusive de pastas e arquivos que serão ignorados
  const starts = new Map();
  for (let i = 0; i < byOffset.length; i++) {
    checkAbort(signal);
    starts.set(byOffset[i], await checkLocal(byOffset[i], byOffset[i + 1]?.offset ?? cdOffset));
  }
  const dataOf = (entry) => blob.slice(starts.get(entry), starts.get(entry) + entry.compressedSize);

  /* Descompacta até `stopAt` bytes. Nunca passa do tamanho declarado, seja qual for o conteúdo real. */
  async function inflate(data, entry, stopAt, signal) {
    if (!supportsDeflate()) fail('no-deflate', 'Este navegador não descompacta este tipo de ZIP. Atualize o navegador.');
    const out = new Uint8Array(Math.min(entry.size, stopAt));
    const reader = data.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    let length = 0, finished = false;
    try {
      for (;;) {
        checkAbort(signal);
        let chunk;
        try { chunk = await reader.read(); } catch { bad('dados compactados corrompidos'); }
        if (chunk.done) { finished = true; break; }
        if (length + chunk.value.length > entry.size) bad('conteúdo maior que o declarado');
        out.set(chunk.value.subarray(0, out.length - length), length);
        length += chunk.value.length;
        if (stopAt < entry.size && length >= stopAt) return out;
      }
    } finally { if (!finished) reader.cancel().catch(() => {}); }
    if (length !== entry.size) bad('conteúdo menor que o declarado');
    return out;
  }

  const own = new Set(entries);
  const need = (entry) => { if (!own.has(entry) || entry.directory) throw new TypeError('entrada inválida'); };
  return Object.freeze({
    limits, size: blob.size, entries: Object.freeze(entries),
    /** Conteúdo completo de uma entrada, com tamanho e CRC32 conferidos. */
    async readEntry(entry, { signal } = {}) {
      need(entry); checkAbort(signal);
      const data = dataOf(entry);
      const bytes = entry.method === 0 ? new Uint8Array(await data.arrayBuffer()) : await inflate(data, entry, Infinity, signal);
      if (bytes.length !== entry.size) bad('tamanho não confere');
      if (crc32(bytes) !== entry.crc) fail('crc', 'Arquivo corrompido dentro do ZIP (CRC não confere).');
      return bytes;
    },
    /** Primeiros bytes de uma entrada, para identificar o conteúdo. NÃO confere o CRC. */
    async readPrefix(entry, length, { signal } = {}) {
      need(entry); checkAbort(signal);
      const data = dataOf(entry), n = Math.min(length, entry.size);
      if (entry.method === 0) return new Uint8Array(await data.slice(0, n).arrayBuffer());
      return inflate(data, entry, n, signal);
    },
  });
}
