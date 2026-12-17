# Relatório — Etapa 4 revisada (correção do fluxo de duplicidade/HEAD)

## Defeito corrigido (`upload.js`, `uploadOne()`)
`headSize()` devolvia `exists:false` para **qualquer** resposta diferente de 200. Assim, depois de um POST "já existe" (409/Duplicate), um HEAD 404, 403 ou 5xx não impedia o PATCH de `books.file_path`, e antes do POST um HEAD 5xx/403 era lido como "objeto inexistente".

## Correção (sem refazer a implementação)
- `headSize()` foi substituída por `headObject()` com três resultados: `exists` (200), `missing` (**somente 404**) ou falha (lança erro).
  - 5xx, 408, 425, 429 ⇒ falha transitória (retenta; não vira erro definitivo).
  - 403 ⇒ erro definitivo `head-forbidden` (não envia, não grava).
  - qualquer outro código (ex.: 400) ⇒ erro definitivo `head-<código>`; nunca é "não existe".
- Após POST de duplicidade: só segue para o PATCH se o HEAD confirmar `exists`. HEAD 404 ⇒ sem PATCH; é recuperável (transitório nas 2 primeiras vezes por livro; na 3ª vira `duplicate-unverified`, para não repetir o envio indefinidamente).
- Antes do PATCH há uma trava: só passa se o objeto foi enviado agora (2xx) ou confirmado por HEAD 200.
- Preservado: nunca há upsert nem sobrescrita; objeto de tamanho diferente continua gerando `remote-size-mismatch`.
- Não alterados: SQL (`supabase/sql/*` idênticos ao pacote original), `auth.js`, `config.js`, `sync.js`.
- Para testar: o servidor simulado ganhou `head_seq` (respostas forçadas de HEAD, uma por requisição).

## Testes executados (todos contra servidor SIMULADO; nada foi executado no Supabase real)
| Suíte | Resultado |
|---|---|
| Etapa 3 — motor de metadados (`tests/sync/engine.mjs`) | 65/65 |
| Etapa 4 — envio de PDFs (`tests/sync/upload.mjs`) | 58/58 (43 anteriores + 15 novos) |
| Interface em Chromium, 2 perfis (`tests/sync/e2e.py`) | 26/26 |
| Autenticação — unidade (`tests/auth/unit.mjs`) | 63/63 |
| Verificação de segredos (`tests/auth/check_no_secrets.py`) | OK |

### Novos testes (os pedidos)
1. POST 409 → HEAD 200: adota o arquivo (file_path gravado, 1 objeto, conteúdo intacto, nenhum upsert).
2. POST 409 → HEAD 404: nenhum PATCH, `file_path` nulo, sem `cloudFile`, sem erro definitivo; depois, com HEAD normal, **não reenvia** (1 POST no total) e só então grava. Contradição persistente: 3 tentativas ⇒ `duplicate-unverified`, ainda sem file_path.
3. POST 409 → HEAD 500: nenhum PATCH, sem erro definitivo, status "error"; a retentativa conclui sem novo POST.
4. HEAD 403 (antes do POST e depois do 409): nenhum POST/PATCH, erro `head-forbidden`, objeto existente intacto, PDF local preservado.
5. Extras: HEAD 400 ⇒ `head-400` (não é "inexistente"); HEAD 503/429/408 antes do POST ⇒ transitório, nenhum POST/PATCH; depois envia normalmente.

### Prova de que os testes pegam o defeito
Os 58 testes foram executados também contra o `upload.js` ANTIGO (do ZIP anterior): **48/58** — 10 testes novos falharam (b, c, d e extras), exatamente o comportamento errado descrito. Com o código corrigido: 58/58.

## Resultados que NÃO são aprovação
- `tests/auth/e2e.py` (interface da Etapa 2B) **continua falhando** no mesmo ponto de antes de qualquer alteração da Etapa 3/4: o primeiro passo assume `config.js` vazio (estado "disabled"), mas o `config.js` do repositório tem a chave real. Não é regressão destas etapas; não foi corrigido.
- Nada foi executado contra o Supabase real. Pontos ainda NÃO verificados no real: formato exato da resposta do HEAD de `/storage/v1/object/authenticated/...` (se um objeto ausente responder 400 em vez de 404, o app mostra erro `head-400` em vez de enviar — comportamento deliberado, mas precisa ser confirmado), código HTTP de "já existe" e CORS do Storage.
