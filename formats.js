// formats.js — regras por formato de obra. Registro SEM `format` é PDF (todos os anteriores à Etapa 0).
// Um formato desconhecido nunca é tratado como PDF: não abre, não sincroniza, não é enviado nem exportado.
export const PDF = 'pdf', CBZ = 'cbz';
export const PAGE_ORDER = 1;   // versão da regra de ordenação das páginas de CBZ (docs/ARQUITETURA_HQS_CBZ.md, seção 4)
export const formatOf = (b) => (b && b.format !== undefined && b.format !== null ? b.format : PDF);
export const isPdf = (b) => formatOf(b) === PDF;
/* Este app sabe representar o registro (backup/restauração)? HQ criada com outra regra de ordem não é reinterpretada. */
export const isSupported = (b) => isPdf(b) || (formatOf(b) === CBZ && (b.pageOrder ?? PAGE_ORDER) === PAGE_ORDER);
export const canCloud = isPdf;   // fase A: só PDF sincroniza e sobe para a nuvem
export const openBlock = (b) => (isPdf(b) ? null : !isSupported(b) ? 'Este livro usa um formato que esta versão do app não suporta. Atualize o app.' : 'A leitura de HQ (CBZ) ainda não está disponível nesta versão.');
export const cardNote = (b) => (isPdf(b) ? '' : isSupported(b) ? 'HQ · só neste aparelho' : 'Formato não suportado · só neste aparelho');
export const missingNote = (b) => (isPdf(b) ? 'PDF não está neste aparelho' : 'Arquivo não está neste aparelho');
