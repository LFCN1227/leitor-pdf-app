// cbz/images.js — reconhece JPEG, PNG, WebP e GIF pelos bytes e lê as dimensões do cabeçalho, sem decodificar. SVG nunca.
export const SIGNATURE_BYTES = 16;
const ascii = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n));
export function sniff(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && ascii(b, 4, 4) === '\r\n\x1a\n') return 'image/png';
  if (b.length >= 6 && (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a')) return 'image/gif';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'image/webp';
  return null;
}
/** {width, height} declarados no cabeçalho, ou null se o cabeçalho for inválido ou incompleto. */
export function dimensions(b, type) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const size = (width, height) => (width > 0 && height > 0 ? { width, height } : null);
  if (type === 'image/png') return b.length >= 24 && ascii(b, 12, 4) === 'IHDR' ? size(v.getUint32(16), v.getUint32(20)) : null;
  if (type === 'image/gif') return b.length >= 10 ? size(v.getUint16(6, true), v.getUint16(8, true)) : null;
  if (type === 'image/webp') {
    if (b.length < 30) return null;
    const kind = ascii(b, 12, 4), u24 = (at) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
    if (kind === 'VP8X') return size(u24(24) + 1, u24(27) + 1);
    if (kind === 'VP8 ') return b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a ? size(v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff) : null;
    if (kind === 'VP8L') { if (b[20] !== 0x2f) return null; const bits = v.getUint32(21, true); return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1); }
    return null;
  }
  if (type === 'image/jpeg') {
    for (let p = 2; p + 4 <= b.length;) {
      if (b[p] !== 0xff) return null;
      const marker = b[p + 1];
      if (marker === 0xff) { p++; continue; }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { p += 2; continue; }
      if (marker === 0xd9 || marker === 0xda) return null;   // fim ou início dos dados sem cabeçalho de quadro
      const length = v.getUint16(p + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return p + 9 <= b.length ? size(v.getUint16(p + 7), v.getUint16(p + 5)) : null;
      if (length < 2) return null;
      p += 2 + length;
    }
  }
  return null;
}
