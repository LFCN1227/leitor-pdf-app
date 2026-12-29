# Plano: leitor CBZ local (não implementado)

## Escopo
Importar CBZ, listar, ler, salvar progresso e marcadores. Sem Supabase, sem conta, sem PDF, sem catálogo, sem IA.

## Estrutura
    hq/index.html, hq.css, main.js
    hq/db.js        IndexedDB "leitor-hq" v1 (o banco "leitor-pdf" não é aberto)
    hq/zip.js       índice do ZIP + extração de uma entrada
    hq/cbz.js       ordem natural das páginas, validação, ComicInfo.xml
    hq/reader.js    exibição, gestos, pré-carregamento
    tests/hq/

## Banco
| Store | Chave | Conteúdo |
|---|---|---|
| comics | id | título, tamanho, sha256, nº de páginas, lista de entradas, capa, datas |
| files | id | Blob do CBZ |
| progress | comicId | página, % , data |
| bookmarks | id (índice comicId) | página, data |

## ZIP sob demanda
- Ler o fim do arquivo com `Blob.slice`, localizar o diretório central e guardar posição e tamanhos de cada imagem.
- Extrair só a página pedida: método 0 (sem compressão) direto; método 8 com `DecompressionStream('deflate-raw')`.
- Recusar com mensagem clara: ZIP cifrado, ZIP64 (na primeira versão), RAR renomeado, sem imagens.
- Limites: até 5000 entradas e 50 MB por página descompactada, abortando durante a leitura. Conferir CRC-32.
- Aceitar JPEG, PNG, WebP e GIF, pela assinatura do conteúdo. Nunca SVG. Ignorar `__MACOSX` e ocultos.
- `ComicInfo.xml` e nomes são entrada não confiável: exibir somente com `textContent`.

## Memória
Decodificar apenas a página anterior, a atual e a próxima; liberar com `ImageBitmap.close()`.
O sha256 do Web Crypto lê o arquivo inteiro: para CBZ grande, identificar por tamanho + CRCs do diretório central.

## Integração com o app atual
- Um link "HQs" na tela principal (única mudança visível).
- `sw.js`: incluir os arquivos de `hq/`, subir a versão e fazer a navegação offline de `hq/` abrir `hq/index.html`.
- Backup próprio das HQs fica para depois; a tela deve avisar que o backup atual não as inclui.

## Etapas
1. `zip.js` e `cbz.js` com testes em Node (arquivos bons, corrompidos e maliciosos).
2. Banco e importação, com aviso de falta de espaço.
3. Leitor, progresso e marcadores.
4. Offline, link no app e regressão do leitor PDF.
5. Teste no seu Android com um CBZ grande.

## Critérios de aceite
Testes do PDF continuam passando; o banco `leitor-pdf` não muda; CBZ de 300 MB abre sem travar (a medir).
