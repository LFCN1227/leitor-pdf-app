// cbz/pages.js — quais entradas são páginas e em que ordem (pageOrder: 1). Não importa nada para a biblioteca.
import { PAGE_ORDER } from '../formats.js';
import { openZip, ZipError } from './zip.js';
import { sniff, dimensions, SIGNATURE_BYTES } from './images.js';

export function isAuxiliary(name) {
  const parts = name.split('/').filter(Boolean);
  return parts.some((p) => p.startsWith('.') || p.toLowerCase() === '__macosx') || ['thumbs.db', 'desktop.ini'].includes(parts.at(-1).toLowerCase());
}

/* ---------- ordem: REGRA CONGELADA (pageOrder 1). Mudar qualquer coisa aqui exige um novo pageOrder. ----------
   Caminho comparado pasta a pasta; no último trecho, nome antes da extensão. Sem acentos e sem maiúsculas,
   números pelo valor. Empates: pontos de código do caminho e, por fim, a ordem no ZIP. Não usa localidade. */
const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function natural(a, b) {
  const x = a.match(/\d+|\D+/g) || [], y = b.match(/\d+|\D+/g) || [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    let r;
    if (/^\d/.test(x[i]) && /^\d/.test(y[i])) {
      const m = x[i].replace(/^0+/, ''), n = y[i].replace(/^0+/, '');
      r = cmp(m.length, n.length) || cmp(m, n);
    } else r = cmp(x[i], y[i]);
    if (r) return r;
  }
  return cmp(x.length, y.length);
}
export function comparePaths(a, b) {
  const x = fold(a).split('/'), y = fold(b).split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const split = (s, last) => { const dot = last ? s.lastIndexOf('.') : -1; return dot > 0 ? [s.slice(0, dot), s.slice(dot + 1)] : [s, '']; };
    const [s, e] = split(x[i], i === x.length - 1), [t, f] = split(y[i], i === y.length - 1);
    const r = natural(s, t) || natural(e, f);
    if (r) return r;
  }
  return cmp(x.length, y.length) || cmp(a.normalize('NFC'), b.normalize('NFC'));
}

/** Abre o CBZ e devolve a lista ordenada de páginas. Lê só o índice e o início de cada arquivo. */
export async function openCbz(blob, options = {}) {
  const zip = await openZip(blob, options), found = [], ignored = [];
  for (const entry of zip.entries) {
    if (entry.directory) continue;
    if (isAuxiliary(entry.name)) { ignored.push({ name: entry.name, reason: 'auxiliary' }); continue; }
    const type = sniff(await zip.readPrefix(entry, SIGNATURE_BYTES, options));
    if (!type) { ignored.push({ name: entry.name, reason: 'not-image' }); continue; }
    found.push({ entry, type });
    if (found.length > zip.limits.maxPages) throw new ZipError('too-many-pages', 'O CBZ tem páginas demais.');
  }
  if (!found.length) throw new ZipError('no-pages', 'O arquivo não contém páginas em JPEG, PNG, WebP ou GIF.');
  found.sort((a, b) => comparePaths(a.entry.name, b.entry.name) || a.entry.order - b.entry.order);
  const pages = Object.freeze(found.map(({ entry, type }, i) => Object.freeze({ number: i + 1, name: entry.name, type, size: entry.size, entry })));

  return Object.freeze({
    pageOrder: PAGE_ORDER, pages, ignored: Object.freeze(ignored), zip,
    /** Uma página: confere CRC32, tamanho, assinatura e dimensões. Devolve o Blob da imagem (não a decodifica). */
    async readPage(number, { signal } = {}) {
      const page = pages[number - 1];
      if (!page) throw new RangeError('página inexistente');
      const bytes = await zip.readEntry(page.entry, { signal });
      const d = sniff(bytes) === page.type ? dimensions(bytes, page.type) : null;
      if (!d) throw new ZipError('bad-image', `A página ${number} não é uma imagem válida.`);
      if (d.width * d.height > zip.limits.maxPixels) throw new ZipError('image-too-large', `A página ${number} tem resolução alta demais.`);
      return { blob: new Blob([bytes], { type: page.type }), width: d.width, height: d.height };
    },
  });
}
