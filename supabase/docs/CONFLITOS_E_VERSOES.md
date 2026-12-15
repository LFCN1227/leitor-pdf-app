# Conflitos entre dispositivos — contrato para o futuro cliente (Etapa 3)

Nada aqui está implementado no app. Define o que o servidor garante (já em `sql/01_schema.sql`) e como o cliente deverá se comportar.

## Princípio
**O relógio do aparelho não decide quem vence.** Cada grupo de campos tem uma revisão numérica controlada pelo servidor. Quem grava informa a revisão que leu; se ela não é mais a atual, o servidor **recusa** (nada é sobrescrito em silêncio) e o cliente resolve.

| Grupo | Campos | Revisão | Regra do servidor |
|---|---|---|---|
| Progresso | `page`, `pct` | `books.progress_rev` | exige `base_revs.progress` = revisão atual |
| Metadados | `title` | `books.meta_rev` | exige `base_revs.meta` |
| Exclusão lógica | `deleted_at` | `books.delete_rev` | exige `base_revs.delete` (excluir **e** reativar) |
| Marcador | `deleted_at` | `marks.rev` | exige `base_rev` |
| Imutáveis | `id`, `user_id`, `added_at`, `marks.book_id/page/created_at` | — | alterar ⇒ erro `23514` |
| Write-once | `name`, `size_bytes`, `sha256`, `file_path`, `cover_path`, `pages` | — | `NULL`(ou 0)→valor ok; depois de definido não muda (`23514`) |
| Informativos | `progress_at`, `client_updated_at` | — | hora do aparelho, só para exibir; só mudam junto com mudança real do grupo |
| Informativo monotônico | `last_opened_at` | — | só avança (máximo) |
| Servidor | `*_rev`, `server_updated_at`, `base_*` | — | clientes não conseguem forjar; `base_*` é zerado pelo trigger |

Grupos independentes: renomear (meta) não conflita com ler (progresso) nem com excluir. Um `UPDATE` que muda mais de um grupo precisa das bases de todos; se faltar ou estiver velha qualquer uma, **nada** é aplicado.

## Códigos de erro (SQLSTATE → HTTP no PostgREST)
- `PT409` `CONFLICT:<grupo>` (`detail = current_rev=N`): base antiga. → puxar a linha e resolver.
- `PT428` `REV_REQUIRED:<grupo>`: faltou `base_revs`. → bug do cliente.
- `23514`: tentou alterar campo imutável/write-once, `base_revs` inválido ou caminho de arquivo não canônico. → bug; parar de sincronizar aquele registro.
- `23505`: PK duplicada, `unique (user_id, sha256)` ou 2 marcadores ativos na mesma página. → ver "Duplicatas".
- `42501`: RLS/privilégio. → sessão inválida ou bug.
*(O formato exato do JSON de erro do PostgREST/supabase-js para `PT409`/`PT428` deve ser confirmado no teste manual 7 do README antes da Etapa 3.)*

## Como o cliente deve escrever
1. **Guardar localmente** as últimas revisões vistas por registro (`remote.progressRev/metaRev/deleteRev`, `remote.rev` nos marcadores) e o cursor de pull. Exigirá IndexedDB v3 (Etapa 3).
2. **Inserir** registro novo sem base (revisões nascem em 1). Erro de PK/`sha256` ⇒ puxar e tratar (abaixo).
3. **Alterar**: `update … set <campos>, base_revs = {"progress": n}` por registro (**um registro por requisição**: um erro em lote aborta o lote inteiro). Resposta ok ⇒ gravar as revisões devolvidas.
4. **Retry após timeout**: reler a linha; se o valor remoto já é o desejado, considerar sucesso (regravar o mesmo valor também é aceito pelo servidor sem incrementar).
5. **Arquivos**: enviar o PDF/capa para o Storage **sem upsert**; só depois gravar `file_path`/`cover_path` (write-once).

## Como o cliente deve resolver `PT409`
Sempre puxar a linha remota (`select` do registro) e atualizar as revisões locais antes de decidir.
- **Progresso**: se `page` remota == local, só adotar a revisão. Senão, perguntar uma vez: "continuar da pág. X (outro aparelho) ou manter a pág. Y?". Sugestão padrão = a de `progress_at` mais recente **somente se** o relógio do aparelho estiver confiável (comparar com o cabeçalho `Date` das respostas; diferença > 2 min ⇒ não usar `progress_at`, só perguntar). Guardar a versão perdedora em um log local de conflitos (30 dias).
- **Título**: se iguais, adotar a revisão; se diferentes, manter o remoto e oferecer o local como alternativa.
- **Exclusão × reativação**: o estado remoto vence por padrão. Se o livro foi excluído remotamente e há alterações locais não enviadas, perguntar "restaurar livro?"; se sim, `deleted_at = null` com `base_revs.delete` atual.
- **Marcador**: tombstone remoto vence sobre cópia antiga local. Se o usuário quiser o marcador de volta, reativar com `base_rev` atual. Dois marcadores ativos na mesma página (`23505`): manter o de menor `created_at` e excluir o outro com `base_rev` correto.
- **Pull**: `server_updated_at > cursor − 2 min` (sobreposição, aplicação idempotente por revisão). Aplicar registro remoto só se suas revisões forem maiores que as locais conhecidas; se o grupo local tem alteração pendente e a revisão remota avançou, resolver o conflito **antes** de empurrar.

## Nunca
Gravar sem `base_revs`, repetir às cegas um `PT409`, ou escolher vencedor só pela hora do aparelho.
