# Etapa 1 — leitura e validação de ZIP (CBZ)

Referência: `ARQUITETURA_HQS_CBZ.md`. **Sem hash do arquivo, importação, gravação, leitor ou interface.**
O app não importa estes módulos ainda: o comportamento publicado não muda, e por isso `sw.js` não foi alterado.
A etapa 3 deve incluir `cbz/*.js` na lista do `sw.js` e subir a versão do cache.

## Módulos
| Arquivo | Responsabilidade |
|---|---|
| `cbz/limits.js` | limites centralizados (`withLimits` para ajustar) |
| `cbz/zip.js` | índice, cabeçalhos locais, descompactação, CRC32. `openZip`, `readEntry`, `readPrefix` |
| `cbz/images.js` | assinatura e dimensões de JPEG, PNG, GIF, WebP |
| `cbz/pages.js` | filtro, ordem (`pageOrder: 1`), `openCbz`, `readPage` |

```js
const cbz = await openCbz(file, { signal });
cbz.pages;                      // [{ number, name, type, size }]
const { blob, width, height } = await cbz.readPage(1, { signal });
```
Erros do conteúdo são `ZipError` com `code`: `not-zip`, `malformed`, `encrypted`, `zip64`, `multi-disk`,
`method`, `flags`, `bad-path`, `crc`, `no-deflate`, `no-pages`, `bad-image`, `image-too-large`, `file-too-large`,
`too-many-entries`, `too-many-pages`, `entry-too-large`, `total-too-large`, `directory-too-large`.

## O que é validado, e quando
- **Ao abrir:** registro final, índice, limites, nomes, métodos, cifra, ZIP64, sobreposição e **todos** os
  cabeçalhos locais (inclusive de pastas e arquivos ignorados); assinatura da imagem.
- **Cabeçalho local x índice:** indicadores (todos os 16 bits), método, nome, CRC e tamanhos iguais (zeros só com
  descritor de dados). Campos extras dos dois lados são lidos por inteiro: sobra ou truncamento recusa o arquivo;
  ZIP64 (`0x0001`) e AES (`0x9901`) são recusados. IDs repetidos são aceitos, salvo dois `0x7075` diferentes.
  Os dados, contando o extra local real, não podem invadir a entrada seguinte.
- **Indicadores aceitos (APPNOTE 4.4.4):** bit 3 (descritor), bit 11 (UTF-8) e, só no Deflate, bits 1 e 2. Bits 0, 6 e 13
  = cifra; qualquer outro = erro `flags`. Vale também para pastas e arquivos ignorados.
- **Descritor de dados (APPNOTE 4.3.9):** com o bit 3, deve vir logo após os dados, com ou sem assinatura, com CRC e
  tamanhos iguais aos do índice e sem invadir o que vem depois.
- **Ao ler a página:** tamanho real, CRC32, assinatura e dimensões. **Abrir não confere o CRC de todas as páginas.**
  A etapa 3 decide se percorre todas na importação.
- As dimensões vêm do cabeçalho; a decodificação (e a detecção de imagem truncada no meio) é da etapa do leitor.

## Ordem (`pageOrder: 1`, congelada)
Caminho completo, pasta a pasta; no último trecho, nome antes da extensão; sem diferenciar acentos e maiúsculas;
números pelo valor; empate por pontos de código e, por último, pela ordem no ZIP. Não usa a localidade do aparelho.

## Limites iniciais
| Limite | Valor | Justificativa |
|---|---|---|
| Arquivo | 500 MiB (aviso: 300) | cobre volumes grandes; o ZIP não é carregado inteiro |
| Entradas | 5000 | 2000 páginas mais pastas e auxiliares |
| Páginas | 2000 | acima de um volume encadernado comum |
| Por entrada | 40 MiB | uma página em altíssima resolução |
| Total descompactado | 1 GiB | 2 vezes o arquivo máximo; imagens já comprimidas quase não encolhem no ZIP |
| Índice | 8 MiB | folga para 5000 nomes longos |
| Nome | 1024 bytes | |
| Resolução | 40 megapixels | cerca de 160 MB de memória por página decodificada |

**A validar no Galaxy A15:** resolução máxima (o leitor deve decodificar reduzido: três páginas de 40 MP
decodificadas somariam cerca de 480 MB), arquivo de 500 MiB, tempo de abertura e de SHA-256 (etapa 2).

O total é conferido pelos tamanhos declarados e cada entrada é interrompida ao passar do seu tamanho declarado;
assim o conteúdo real não ultrapassa o total aprovado. Entradas sobrepostas são recusadas.

## Recusas que podem atingir arquivos reais (decisão consciente, rever se aparecerem)
Dados antes ou depois do ZIP; `\` ou `./` nos caminhos; nomes repetidos; um único arquivo com método não
suportado ou cifrado recusa o CBZ inteiro; qualquer marca de ZIP64, mesmo em arquivo pequeno (algumas ferramentas, ao gravar em fluxo, incluem o campo ZIP64
mesmo sem precisar); indicadores diferentes entre os dois cabeçalhos, inclusive bits sem efeito na leitura.

## Navegadores
`DecompressionStream('deflate-raw')`: Chrome/Edge 103+, Firefox 113+, Safari 16.4+, Samsung Internet 20+
(fonte: caniuse.com, consultado em 30/12/2026). Sem ele, CBZ sem compactação abre; com Deflate, erro `no-deflate`.
Sobras depois do fim de um fluxo Deflate: o Chromium recusa, o Node ignora; o conteúdo entregue é sempre conferido.
Executado apenas em Chromium 159 e Node 22. Android, Firefox e Safari reais: não testados.
