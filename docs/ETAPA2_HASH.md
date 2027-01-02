# Etapa 2 — identificação por SHA-256

Referência: `ARQUITETURA_HQS_CBZ.md`. **Sem importação, gravação de hash, detecção de duplicatas ou leitor.**
O app ainda não importa estes módulos; o comportamento publicado não muda e `sw.js` não foi alterado.

O hash é o dos **bytes originais do arquivo inteiro**. Renomear não muda; alterar um byte muda; as mesmas
imagens compactadas de outro jeito dão outro hash. Nome, extensão e tamanho não entram.

## API
| Módulo | Exportações |
|---|---|
| `cbz/sha256.js` | `Sha256` (`update(bytes)`, `hex()`), `hashBlob(blob, opções)`, `HASH_CONFIG`, `HashError`, `abortError` |
| `cbz/worker.js` | script do Worker; `createHashHandler(post)` (a lógica, para teste) |
| `cbz/hasher.js` | `createHasher(opções)` → `{ hash(blob, opções), close(), mode, active }` |

```js
const hasher = createHasher();
const hex = await hasher.hash(file, { signal, onProgress: ({ processed, total, percent }) => {} });
hasher.close();
```
Opções de `hash`/`hashBlob`: `blockSize`, `maxBlockSize`, `signal`, `onProgress`.
Erros: `AbortError` (cancelado), `HashError` com `code` `read` (leitura) ou `worker` (o Worker caiu),
`TypeError`/`RangeError` (entrada inválida). Nunca há resultado parcial.
`update` aceita `ArrayBuffer`, TypedArray ou `DataView`; depois de `hex()` a instância não pode ser usada.

## Cálculo incremental
`Sha256` guarda os 8 registradores, o total de bytes e até 63 bytes que não completaram um bloco de 64.
`hashBlob` faz `blob.slice()` → `arrayBuffer()` → `update()` para um bloco por vez; o padding e o comprimento
em bits (64 bits) só são aplicados em `hex()`. `crypto.subtle` não é usado na produção.

## Bloco
Padrão **2 MiB**, teto padrão 8 MiB (ajustável até 32 MiB), em `HASH_CONFIG`. É pequeno para a memória de um
celular, dá progresso e cancelamento a cada bloco (cerca de 250 atualizações em 500 MiB) e, nas medições
neste computador, blocos maiores não trouxeram ganho relevante. Falta medir no Galaxy A15.
A memória real fica acima do bloco: cada leitura cria um buffer novo, liberado pela coleta de lixo.

## Worker
Worker de módulo. Mensagens:

| Direção | Mensagem |
|---|---|
| para o Worker | `{type:'hash', id, blob, blockSize?, maxBlockSize?}`, `{type:'cancel', id}`, `{type:'status'}` |
| do Worker | `{type:'ready'}`, `{type:'progress', id, processed, total, percent}`, `{type:'done', id, hash, size}`, `{type:'error', id, error:{name, code, message}}`, `{type:'status', active}` |

O `Blob` vai por referência, sem copiar o arquivo. **Um arquivo por vez**; os outros esperam na fila.
`code` em `error`: `aborted`, `read`, `invalid`, `duplicate-id`, `internal`.

**Sem Worker:** se não puder ser criado, não carregar ou não responder em 10 s, `createHasher` calcula na própria
thread, com a mesma API (também um por vez). A interface pode ficar menos fluida. Se o Worker cair no meio, a
operação falha (`worker`) e a próxima cria outro; não há repetição automática.

## Navegadores
Worker de módulo: Chrome/Edge 80, Firefox 114, Safari 15, Samsung Internet 13
(caniuse.com, consultado em 01/01/2027). `Blob.arrayBuffer()` é exigido também no modo sem Worker.
Executado apenas em Chromium 159 e Node 22.

## Para a etapa 3
Incluir `cbz/sha256.js`, `cbz/worker.js` e `cbz/hasher.js` (além dos módulos da etapa 1) na lista do `sw.js`
e subir a versão do cache: sem isso o Worker não carrega offline.
