# Relatório — Etapa 4 corrigida (HEAD 400 = objeto ausente)

## Problema (observado por você no Supabase real)
Dois PDFs diferentes ficaram com o erro `head-400`: o Storage real responde HTTP **400** (não 404) ao HEAD de um objeto inexistente, e `headObject()` só aceitava 404 como "ausente".

## Alteração
Somente `upload.js` (função `headObject()`), mais arquivos de teste:
| HEAD | Resultado |
|---|---|
| 200 | objeto existe |
| **400 ou 404** | objeto **ausente** (igual a `exists()` do `@supabase/storage-js`) |
| 403 | falha de autorização (`head-forbidden`): não envia, não grava, nunca é "ausente" |
| 408, 425, 429, 5xx | falha transitória: não envia, não grava, repete depois |
| demais (ex.: 405) | erro `head-<código>`: nunca presume ausência |

Travas mantidas (inalteradas): após POST 409 só há PATCH de `file_path` se um HEAD confirmar 200 (HEAD 400/404 ⇒ sem PATCH, recuperável; 3ª ocorrência ⇒ `duplicate-unverified`); `x-upsert: false`, nenhuma sobrescrita; PDF local nunca apagado; checagens de conta/dono, tamanho, tipo e propriedade (RLS); `file_path` só depois do upload confirmado.
Não modificados: SQL/políticas (idênticos ao pacote), `auth.js`, `config.js`, `sync.js`.

## Arquivos modificados em relação a `leitor-pdf-app-etapa4-revisado.zip`
- `upload.js`
- `tests/sync/upload.mjs`, `tests/sync/mock_supabase.py`, `tests/sync/e2e.py`
- `docs/UPLOAD_PDFS.md`, `docs/RELATORIO_TESTES_ETAPA4_CORRIGIDO.md` (novo)

## Testes SIMULADOS (servidor local `tests/sync/mock_supabase.py`; o simulador agora pode responder 404 **ou 400** para objeto ausente, `--head-missing` / `HEAD_MISSING`)
| Suíte | Modo 404 | Modo 400 |
|---|---|---|
| Etapa 3 — motor de metadados (`engine.mjs`) | 65/65 | (não usa Storage) |
| Etapa 4 — envio (`upload.mjs`) | 64/64 | 64/64 |
| Interface Chromium, 2 perfis (`e2e.py`) | 26/26 | 26/26 |
| Autenticação — unidade (`tests/auth/unit.mjs`) | 63/63 | — |
| Verificação de segredos | OK | — |

Testes pedidos (todos no `upload.mjs`): HEAD 400 antes do POST permite o envio; HEAD 404 antes do POST permite o envio; HEAD 403 não permite envio (antes do POST e após 409); HEAD 500 não permite envio e a retentativa conclui; POST 409 + HEAD 400 não faz PATCH (e a retentativa adota sem reenviar); POST 409 + HEAD 200 adota; HEAD 405 ⇒ `head-405`, nunca "ausente"; mais 503/429/408 transitórios. Os 43 testes anteriores continuam passando.

Verificação de que o teste pega o defeito: o `upload.js` anterior, contra o simulador em modo 400, **falha logo no primeiro envio** (erro `head-400`, o mesmo sintoma que você viu) e a suíte aborta; o código corrigido passa 64/64.

## Testes REAIS (Supabase de verdade)
**Nenhum foi executado por mim** (o ambiente de desenvolvimento não alcança `supabase.co`) e **nenhum é declarado aprovado**. A única evidência real é a sua observação anterior (`head-400` em dois PDFs), que motivou a correção. A correção só está validada contra simulador; falta rodar o procedimento real:
1. Publique/abra esta versão (cache `v7` já está em uso: recarregue duas vezes se necessário).
2. Em Conta → "PDFs na nuvem", use "Tentar novamente" nos dois PDFs com erro `head-400`.
3. Esperado: selo "☁ na nuvem"; em Storage → `pdfs/<user_id>/<book_id>.pdf` com o tamanho do arquivo; `books.file_path` igual ao caminho.
4. Envie um PDF novo e confirme o mesmo; repita "Enviar PDFs agora" e confirme que não há novo upload (um só objeto por livro).
5. Se aparecer outro erro `head-<código>`, anote o código: o app não presume ausência para códigos fora de 400/404.

## Não aprovado / pendências
- `tests/auth/e2e.py` (interface da Etapa 2B) continua falhando como antes das Etapas 3/4: assume `config.js` vazio e o do repositório tem a chave real. Não corrigido.
- Não verificado no real: código exato de "já existe" no POST, CORS do Storage e tamanho em `Content-Length` do HEAD (se ausente, o app aceita o objeto existente sem conferir o tamanho).
