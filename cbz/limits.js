// cbz/limits.js — limites centralizados. Valores INICIAIS (docs/ETAPA1_ZIP.md); medir no aparelho antes de fixar.
const MiB = 1024 * 1024;
export const LIMITS = Object.freeze({
  maxFileBytes: 500 * MiB,            // arquivo CBZ
  warnFileBytes: 300 * MiB,           // apenas informativo, para a futura importação
  maxEntries: 5000,                   // entradas do ZIP (arquivos e pastas)
  maxPages: 2000,
  maxEntryBytes: 40 * MiB,            // descompactado, por entrada
  maxTotalBytes: 1024 * MiB,          // descompactado, soma de todas as entradas
  maxCentralDirectoryBytes: 8 * MiB,
  maxNameBytes: 1024,
  maxPixels: 40_000_000,              // largura x altura de uma página
});
/* Só aceita chaves conhecidas com inteiro positivo: um erro de digitação não desliga um limite em silêncio. */
export function withLimits(overrides = {}) {
  for (const [k, v] of Object.entries(overrides)) if (!(k in LIMITS) || !Number.isInteger(v) || v <= 0) throw new TypeError('limite inválido: ' + k);
  return Object.freeze({ ...LIMITS, ...overrides });
}
