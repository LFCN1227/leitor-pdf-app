# Arquitetura do módulo de HQs (CBZ)

Base analisada: `main` no commit `92ad009` (v4, cache `v10`). Data: 29/12/2026. **Nada foi implementado.**
Legenda: **[V]** verificado no código ou em experimento; **[I]** inferido; **[N]** não verificado.

## Decisões recomendadas

| # | Decisão | Motivo |
|---|---|---|
| D1 | **Biblioteca única**: mesmos stores `books`, `files`, `marks`, com um campo `format` (`ausente` = PDF) | Reaproveita progresso, marcadores, restauração e a regra da v4 (registro independente do arquivo) |
| D2 | **Sem subir a versão do IndexedDB** | Campo novo não exige migração; voltar de versão não quebra a abertura do banco |
| D3 | **Primeiro publicar uma versão que entende `format`**, sem importar CBZ | Impede que sincronização, envio e backup tratem HQ como PDF |
| D4 | Identidade continua sendo o **SHA-256 do arquivo inteiro**, calculado em blocos | Mantém as garantias da v3/v4 sem carregar o CBZ na memória |
| D5 | O backup JSON **nunca embute CBZ** | O formato atual não comporta arquivos grandes |
| D6 | HQs **só locais** na primeira fase | Nuvem exige mudanças no Supabase |
| D7 | Leitor de HQ **separado** do leitor de PDF; leitor de ZIP próprio, sem dependências | Não arrisca o PDF |

Este documento **substitui** `docs/PLANO_LEITOR_CBZ.md`, escrito antes da v4. Ele propunha banco `leitor-hq` e
biblioteca separada, identificação por tamanho + CRCs (insuficiente para as regras atuais, que só anexam arquivo
com prova de igualdade) e backup próprio "para depois". As regras de validação de ZIP dele continuam válidas.

## 1. Diagnóstico da arquitetura atual

PWA em JavaScript puro, sem build. `app.js` (biblioteca, importação, leitor, exportação), `backup.js`
(restauração), `sync.js`/`sync-ui.js`, `upload.js`, `auth.js`/`auth-ui.js`, `sw.js`.

IndexedDB `leitor-pdf`, versão 2 [V]: `books`, `files` (um Blob por livro), `marks` (índice `bookId`),
`meta` (chave `key`; a sincronização usa o prefixo `sync:`).

O que já serve para HQs [V]:
- Um livro está disponível se existe entrada em `files`; o registro vive sem ela.
- `page`, `pages`, `pct`, `last`, `progressAt` e os marcadores por página não dependem de PDF.
- `sameBytes()` compara arquivos em blocos de 1 MB.
- Restauração validada e atômica; anexação posterior do arquivo por `sha256`.

O que assume PDF [V]:

| Onde | Comportamento | Efeito com um CBZ, sem adaptação |
|---|---|---|
| `index.html` | `accept` só de PDF | Não dá para escolher o arquivo |
| Importação (`app.js`) | `file.arrayBuffer()` inteiro + PDF.js | Memória alta e erro |
| `attach()` | grava tipo `application/pdf`, páginas vindas do PDF.js | Anexação errada |
| `openBook()` | sempre PDF.js | Não abre |
| Exportação | arquivo inteiro em base64 dentro do JSON | Backup gigante ou falha |
| `backup.js` | lista fechada de propriedades; arquivo precisa ter `%PDF-`; só `v` 1 e 2 | Rejeita |
| `sync.js` / tabela `books` | não há coluna de formato | HQ subiria como se fosse PDF |
| `upload.js` | todo livro sincronizado com arquivo é enviado como PDF | Erro permanente no item |
| Mensagens | "PDF não está neste aparelho", "PDFs na nuvem" | Texto errado |

Outros pontos que afetam HQs:
- **Excluir não apaga o arquivo** [V]. Com CBZs de centenas de MB, o espaço nunca é liberado.
- **`manifest.webmanifest` fixa `"orientation":"portrait"`** [V]. O app instalado não gira.
- **O leitor de PDF não tem gesto de pinça próprio** [V]; o zoom do app é por botões (1× a 3×).
- **A sincronização não cria registros em um aparelho novo** [V]: um livro que só existe na nuvem vira apenas uma
  contagem. Hoje, a continuidade entre aparelhos depende de o mesmo ID estar nos dois (via backup). Importar o mesmo
  arquivo em separado gera outro ID, retido como duplicata.
- **Download da nuvem não existe**, nem para PDF [V].

## 2. Estrutura proposta

```mermaid
flowchart TD
  UI[Biblioteca unificada] --> F{format}
  F -->|pdf| PR[Leitor PDF atual]
  F -->|cbz| CR[cbz/reader.js]
  CR --> PG[cbz/pages.js: ordem e validação]
  PG --> ZIP[cbz/zip.js: índice e uma página por vez]
  ZIP --> FS[(files: arquivo original)]
  PR --> FS
  PR --> PROG[progress.js: progresso e marcadores]
  CR --> PROG
  PROG --> DB[(books e marks)]
```

```
formats.js          regras por formato (tipo, extensão, pode sincronizar, pode enviar)
progress.js         salvar página e marcadores (extraído de app.js)
cbz/zip.js          diretório central e extração de uma entrada
cbz/pages.js        filtro, ordem, limites
cbz/sha256.js       SHA-256 incremental
cbz/worker.js       hash fora da thread da interface
cbz/reader.js       exibição e gestos
tests/cbz/
```

Todo arquivo novo precisa entrar na lista `A` do `sw.js`, com nova versão de cache.

## 3. Componentes compartilhados com PDF

Biblioteca, abas, histórico, marcadores, renomear e excluir, capas (JPEG de 360 px), disponibilidade via `files`,
progresso, `sameBytes`, restauração atômica, persistência de armazenamento e autenticação.

`progress.js` é a única refatoração do código PDF: extrair `flush()` e o botão ☆, com os testes atuais como proteção.

## 4. Componentes específicos de CBZ

### Importação

```mermaid
flowchart TD
  A[Arquivo escolhido] --> B{Assinatura ZIP?}
  B -->|RAR, 7z ou outro| X[Recusa com mensagem clara]
  B -->|sim| C[Índice e validação]
  C --> D[SHA-256 em blocos]
  D --> E{Mesmo conteúdo já existe?}
  E -->|com arquivo| Y[Já está na biblioteca ou reativa]
  E -->|registro sem arquivo| Z[Anexa ao registro]
  E -->|não| G[Capa e gravação em uma transação]
```

- **Identificar pelo conteúdo**, não pela extensão. Um `.cbz` que é RAR deve ser recusado como CBR.
- **Armazenar o CBZ original** em `files`, sem extrair. Extrair dobraria o espaço e criaria centenas de registros.
- **Índice de páginas** em `meta`, chave `pages:<id>`: nome, posição, tamanhos, método e CRC. É um cache
  reconstruível: não vai para o backup nem fica em `books` (que é lido inteiro a cada redesenho).
- Antes de gravar, conferir o espaço com `navigator.storage.estimate()` e tratar `QuotaExceededError`.

### Leitura do ZIP
Ler o fim do arquivo com `Blob.slice`, localizar o diretório central e extrair só a página pedida. Método 0 direto;
método 8 com `DecompressionStream('deflate-raw')`. Experimento no Chromium 159 [V]: entradas com e sem compressão,
pasta interna e nomes acentuados foram lidas e decodificadas. No Android do usuário e em Firefox/Safari: [N].

### Ordem das páginas
1. Só imagens reconhecidas **pela assinatura**: JPEG, PNG, WebP e GIF. Nunca SVG.
2. Ignorar pastas, `__MACOSX`, ocultos e `Thumbs.db`.
3. Ordenar o **caminho completo**, pasta a pasta, com comparação numérica (`2` antes de `10`) e localidade fixa,
   para o resultado ser igual em qualquer aparelho.
4. Desempate pela ordem no ZIP. A capa é a primeira página.

A regra é congelada e registrada como `pageOrder: 1`. Mudar a ordenação sem isso deslocaria progresso e marcadores.
`ComicInfo.xml`, se usado, serve só para título e sentido de leitura, exibido como texto.

## 5. Alterações no IndexedDB

Nenhum store, índice ou versão nova.

| Onde | Campo | Observação |
|---|---|---|
| `books` | `format: 'cbz'` | Ausente significa PDF; nenhum registro atual é reescrito |
| `books` | `pageOrder: 1` | Só em CBZ |
| `meta` | `pages:<id>` | Índice de páginas; apagado junto com o arquivo |

**Volta de versão:** depois de importar HQs, instalar uma versão anterior à preparatória faria o app antigo
tentar abri-las como PDF e sincronizá-las. Não há perda local, mas a preparatória deve ser o piso de retorno.

## 6. Armazenamento local e na nuvem

**Local:** o CBZ fica inteiro no IndexedDB, então a leitura offline é automática. Limites iniciais (ajustar após
medir no seu aparelho): arquivo até 500 MB (aviso acima de 300 MB); até 2000 páginas e 5000 entradas.

Novo comando **"Remover arquivo deste aparelho"**: apaga `files` e o índice, mantém o registro, o progresso e os
marcadores. Reimportar anexa de novo. Só é seguro quando há `sha256`, o que todo CBZ terá.

**Nuvem (fase posterior):** o bucket `pdfs` aceita só PDF e JPEG até 50 MiB, o caminho tem de terminar em `.pdf`,
e os scripts SQL recusam políticas extras no Storage [V no repositório, N no servidor]. Enviar CBZ exige bucket ou
regras novas, revisão dos scripts `00`, `03`, `05` e `06`, implementar download e avaliar o custo do plano.

## 7. Backup e restauração

**Por que não embutir:** o app monta e lê o backup como texto. No Chromium, um texto de 512 MiB já falha com
`Invalid string length` [V]. Base64 aumenta o arquivo em um terço, e a restauração lê tudo de uma vez.

- O backup de HQ leva registro, capa, progresso e marcadores, com `file: null`, mesmo no backup "completo".
  O app deve avisar: "N HQs sem o arquivo: guarde os CBZs originais".
- Depois de restaurar, importar o mesmo CBZ anexa pelo `sha256` (mecanismo da v4).
- **Versão:** `v: 2` quando houver só PDFs (compatível como hoje); `v: 3` quando houver HQ. A v4 rejeita o
  arquivo inteiro sem gravar nada, o que é a falha segura. v1 e v2 continuam aceitos.
- A lista fechada ganha apenas `format` (`'cbz'`) e `pageOrder` (`1`). CBZ com `file` preenchido é rejeitado.
  A exigência de `%PDF-` para PDFs não muda.
- A fusão por `sha256` da v4 vale igualmente para HQs.

No futuro, se for preciso levar os CBZs juntos, usar um contêiner próprio (ZIP com manifesto), lido em blocos.

## 8. Sincronização

**Progresso:** o modelo atual serve sem extensão: `page` (1 = primeira da ordem congelada), `pages`,
`pct = round(page / pages * 100)`, `last` e `progressAt`. Página dupla futura não altera a numeração.

| Fase | Comportamento | Muda o Supabase? |
|---|---|---|
| A (inicial) | HQs fora do envio e da sincronização, com o rótulo "só neste aparelho"; contagens as ignoram | Não |
| B | Sincronizar metadados e marcadores de HQ | Sim, aditivo |
| C | Criar no aparelho registros "sem arquivo" para livros que só estão na nuvem (vale também para PDF) | Não [I] |
| D | Upload e download dos arquivos | Sim |

Os marcadores de HQ ficam de fora na fase A sem código extra: `pushMarks` só envia marcador de livro que já está
na nuvem [V].

Fase B, proposta **não executada**: coluna `format text not null default 'pdf'` com `check`, tratada como
gravação única em `leitor_books_guard`. Testar antes como um cliente antigo reage a linhas de HQ.

Fase C precisa redefinir o cursor de sincronização para buscar de novo o que já foi visto, sem transformar
exclusões remotas em registros visíveis. A v4 tornou essa fase possível.

## 9. Interface

```
Biblioteca                        Leitor de HQ
┌────────┐ ┌────────┐             ┌──────────────────────┐
│ capa   │ │ capa   │             │ ← Título           ☆ │  barras somem ao
│    HQ  │ │    PDF │             │                      │  tocar no centro
│ 12/24  │ │ 3/200  │             │        página        │
└────────┘ └────────┘             │ ‹ ──●──── › 12/24 ⚙  │
                                  └──────────────────────┘
```

- **Uma página por vez**, com ajuste "página inteira" (padrão em retrato), "largura" (padrão em paisagem) e "altura".
  Preferência guardada no aparelho.
- Deslizar ou tocar nas bordas para avançar; pinça e toque duplo para ampliar. Ampliado, arrastar move a página.
- Barra de posição, ir para a página, ☆, teclado.
- Sentido da direita para a esquerda (mangá) como opção por obra.
- Retrato e paisagem: trocar o manifesto para `"orientation":"any"` afeta também o PDF. Um app já instalado pode
  demorar a aplicar o manifesto novo [I].
- Depois: rolagem contínua vertical e página dupla em paisagem. O leitor deve receber páginas por número, sem
  supor que só uma está visível.
- Cartão sem arquivo: "Arquivo não está neste aparelho".

## 10. Riscos técnicos, segurança e desempenho

| Risco | Solução |
|---|---|
| Falta de memória | Manter decodificadas só a anterior, a atual e a próxima; `ImageBitmap.close()`; canvas até 16 milhões de pixels, como no PDF |
| Imagem gigante | Ler as dimensões no cabeçalho **antes** de decodificar; recusar acima de 40 megapixels |
| Zip bomb | Até 40 MB por página descompactada, contados durante a extração; diretório central até 8 MB |
| ZIP malformado | Conferir posições e tamanhos contra o arquivo, e o CRC-32; página ruim mostra erro sem fechar o leitor |
| ZIP cifrado, ZIP64, outros métodos | Recusar com mensagem específica na primeira versão |
| Nomes e XML maliciosos | Nomes nunca viram caminho nem HTML; `textContent`; XML até 1 MB, só alguns campos |
| Hash lento em arquivo grande | Em blocos, no Worker, com barra de progresso e cancelamento; medir no celular [N] |
| SHA-256 próprio incorreto | Testar contra vetores oficiais e contra `crypto.subtle` |
| Navegador apagar dados | Já se pede persistência; avisar que o CBZ original é o backup do arquivo |
| Troca rápida de página | Cancelar ou descartar decodificação atrasada |
| Navegador sem `deflate-raw` | Detectar na importação e avisar |

As validações existentes permanecem; o CBZ só acrescenta outras.

## 11. e 12. Etapas e testes

Cada etapa termina com `python3 tests/run_all.py` passando e um ZIP para sua revisão.

| Etapa | Entrega | Testes necessários |
|---|---|---|
| 0. Preparação (publicar) | `format` e `pageOrder`; sync, envio, exportação, restauração e abertura cientes do formato; `progress.js` | Registro CBZ semeado não sobe, não é enviado, não embute arquivo; v3 restaura; chave ou formato desconhecido rejeitado; PDF idêntico ao atual |
| 1. ZIP e páginas | `zip.js`, `pages.js` | Ordem (`2`/`10`, pastas, acentos, nomes não UTF-8); stored e deflate; truncado, CRC errado, cifrado, bomba, sem imagens, RAR renomeado |
| 2. Hash | `sha256.js`, worker | Vetores; igualdade com `crypto.subtle`; tamanhos nas bordas de bloco; cancelamento |
| 3. Importação e biblioteca | Importar, capa, duplicata, anexar, remover arquivo | Identidade e anexação (mesmos casos de `reimport.py`); falta de espaço sem gravação parcial |
| 4. Leitor básico | Página, navegação, progresso, marcadores, offline | Progresso após recarregar; memória limitada em 500 páginas; página corrompida; modo avião |
| 5. Uso no celular | Ajustes, pinça, rotação, mangá, mensagens | Gestos em tela emulada; rotação; teste manual no Android com um CBZ grande |
| 6. Sincronização (B) | Metadados e marcadores | Simulador atualizado; RLS e triggers no Supabase real, com sua autorização |
| 7. Registros da nuvem (C) | Continuidade entre aparelhos | Dois aparelhos, conflitos, exclusões |
| 8. Arquivos na nuvem (D) | Upload e download | Retomada, limite, integridade por `sha256`, custo |

As etapas 3 e 4 devem ser publicadas juntas. Os itens de backup de HQ entram já na etapa 0, antes de existir
qualquer CBZ no aparelho.

## Questões em aberto

1. Qual o tamanho e o número de páginas típicos dos seus CBZs, e qual o seu celular? Isso define os limites.
2. HQs só no aparelho, no começo, é aceitável?
3. Liberar a rotação no app inteiro, inclusive no PDF?
4. Ao excluir uma HQ, apagar também o arquivo (com confirmação) ou só pelo comando separado?
5. Você lê mangá (direita para a esquerda)?
6. CBR (RAR) ficará de fora?
