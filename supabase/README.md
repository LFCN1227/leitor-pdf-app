# Supabase — Etapa 2A.3 (infraestrutura revisada; nenhum código no app)

Nada aqui altera o leitor. Não há login, sincronização, upload nem download, e nenhuma chave é necessária.

## 1. O que existe
| Arquivo | Função |
|---|---|
| `sql/00_prontidao_etapa3.sql` | **verificação de prontidão** (somente leitura, UMA tabela de OK/FALHA) antes de começar a Etapa 3 — ver `docs/PRONTIDAO_ETAPA3.md` |
| `sql/01_schema.sql` | tabelas `books`/`marks`, índices, triggers de proteção e **controle de versões** |
| `sql/02_rls.sql` | RLS, privilégios mínimos e trava contra políticas extras |
| `sql/03_storage.sql` | bucket privado `pdfs` (validação estrita) + políticas do Storage + **trava de políticas permissivas não autorizadas** |
| `sql/04_testes_seguranca.sql` | 67 testes (isolamento, revisões, Storage) com relatório Executados/Passaram/Falharam/Ignorados |
| `sql/05_verificacao.sql` | consultas somente de leitura (mesma regra de políticas do 03, com papéis expandidos; 6c lista os papéis alcançados) |
| `sql/06_teste_detecta_politica_extra.sql` | prova, no Supabase, que a trava detecta políticas genéricas como `USING (bucket_id <> 'avatars')` **e políticas de papéis personalizados** dos quais `anon`/`authenticated` são membros (transação sempre revertida) |
| `sql/99_opcional_futuro.sql` | DELETE para a Etapa 6. **Não executar agora** |
| `docs/CONFLITOS_E_VERSOES.md` | contrato de conflitos para o futuro cliente |
| `docs/DUPLICATAS_E_MIGRACAO.md` | estratégia para duplicatas de PDFs antigos |
| `tools/lint_sql.py`, `tools/model_triggers.py`, `tools/gen_tests.py` | validação estática, modelo da lógica dos triggers e gerador do 04 |
| `tools/check-secrets.py` | detector de `service_role`/segredos no site |

## 2. Arquitetura
- **Usuários:** `auth.users` (Supabase Auth). PK composta `(user_id, id)` em `books` e `marks`; `id` = UUID do IndexedDB.
- **Isolamento:** RLS `user_id = auth.uid()` em select/insert/update; `anon` sem privilégio; clientes sem DELETE; FK composta (marcador só em livro próprio); `unique (user_id, sha256)` por usuário.
- **Storage:** bucket `pdfs` privado, 50 MiB, MIME `application/pdf` e `image/jpeg`, `pdfs/<user_id>/<book_id>.pdf|jpg`; clientes só leem e criam na própria pasta (sem UPDATE/DELETE). Em `storage.objects` só as 2 políticas do leitor podem ser permissivas para `public`/`anon`/`authenticated` (ver seção "Regra das políticas do Storage").
- **Concorrência sem depender do relógio do aparelho:** revisões por grupo (`progress_rev`, `meta_rev`, `delete_rev`, `marks.rev`) + escrita condicional (`base_revs`/`base_rev`). Conflito ⇒ `PT409`; base ausente ⇒ `PT428`. `server_updated_at` (relógio do servidor) é o cursor de pull. Detalhes: `docs/CONFLITOS_E_VERSOES.md`.
- **Grupos de campos:** progresso (`page`,`pct`) · metadados (`title`) · exclusão lógica (`deleted_at`) · imutáveis/write-once (`id`,`user_id`,`added_at`,`name`,`size_bytes`,`pages`,`sha256`,`file_path`,`cover_path`; marcador: `book_id`,`page`,`created_at`) · informativos (`progress_at`,`client_updated_at`,`last_opened_at`) · servidor (`*_rev`,`server_updated_at`).

Mapa IndexedDB → nuvem: `id`→`id`; `title/name/size/pages/page/pct/sha256`→`title/name/size_bytes/pages/page/pct/sha256`; `added`→`added_at`; `last`→`last_opened_at` (0→NULL); `progressAt`→`progress_at` (0→epoch); `updatedAt`→`client_updated_at`; `deletedAt`→`deleted_at`; `syncPending`→não existe na nuvem; marcador `created`→`created_at`. Ids locais que não sejam UUID precisam ser regerados antes do envio (Etapa 3).

## Regra das políticas do Storage (allowlist conservadora, com papéis expandidos)
Políticas **permissivas** se somam (OR): uma única política genérica — por exemplo `USING (bucket_id <> 'avatars')` — já abre o bucket `pdfs`. Por isso o `03_storage.sql` **não procura textos suspeitos**; ele aplica uma lista de permitidas:

- Em `storage.objects`, as **únicas** políticas permissivas aplicáveis a clientes são `leitor_pdfs_select_own` (SELECT) e `leitor_pdfs_insert_own` (INSERT), ambas `to authenticated`.
- **"Aplicável a clientes"** = o papel-alvo da política é `public` **ou qualquer papel do qual `anon` ou `authenticated` seja membro, direta ou indiretamente** (ver abaixo).
- **Qualquer outra** política permissiva aplicável a clientes é incompatível — mesmo que pareça inofensiva (de outro bucket, `using (true)`, `to public`, `to authenticated, service_role`, papel personalizado, condição complexa).
- A verificação roda **antes** de criar qualquer política do leitor. Se houver extras, o script **aborta a transação inteira** com a lista `nome (comando, papéis)` e **não apaga nem altera nenhuma política** nem associação de papéis. Você decide: remover/ajustar a política, revogar a associação manualmente, ou usar um **projeto Supabase dedicado** ao leitor.
- Depois de criar as 2 políticas, o script confirma que elas existem exatamente como esperado (`PERMISSIVE`, `to authenticated`, SELECT/INSERT).
- **Ignoradas** (não ampliam o acesso de clientes): políticas `RESTRICTIVE` e políticas direcionadas somente a papéis **sem** relação de pertencimento com `anon`/`authenticated` (ex.: `service_role`).
- Consequência prática: se o projeto for compartilhado com outro app que tenha políticas em `storage.objects` aplicáveis a esses papéis, o `03` **vai abortar** (por desenho). O `05_verificacao.sql` usa a mesma expressão: (6b) extras, (6c) papéis alcançados, (6d) todas as políticas com `autorizada`/`aplicavel_a_clientes`.
- Em `public.books`/`public.marks` a regra é ainda mais estrita: qualquer política fora das 6 do leitor aborta o `02`, sem olhar papéis.

### Papéis personalizados e associação de papéis
- No PostgreSQL, `TO meu_papel` vale para a sessão cujo usuário atual é, ou tem os privilégios de, `meu_papel`. Comparar só os nomes de `pg_policies.roles` (`public`, `anon`, `authenticated`) **deixaria passar** `TO meu_papel` quando `authenticated` é membro de `meu_papel`.
- A regra expande os papéis assim: `public` mais todo papel `r` de `pg_roles` tal que `pg_has_role(cliente, r, 'MEMBER')` para `cliente` em `{anon, authenticated}` — associação **direta ou indireta** (cadeia `anon → c → b` inclusa), **sem depender de herança**. A mesma expressão está nos 3 arquivos (o `lint_sql.py` confere que são idênticas).
- **Por que `MEMBER` e não só herança (`USAGE`):** no Supabase `anon` e `authenticated` são `NOINHERIT`, então um papel concedido a eles só é alcançável por `SET ROLE`; no PostgreSQL 16+ também existem concessões com `INHERIT FALSE`/`SET FALSE`. A regra trata todos esses casos como incompatíveis (**conservador**): pode abortar sem necessidade real (falso positivo), mas não deixa passar um papel por associação.
- **Direção importa:** só entram os papéis dos quais o cliente é membro. Um papel que é *membro de* `authenticated` (direção inversa) não torna a política aplicável à sessão `authenticated` e é ignorado.
- O script **só lê** `pg_roles`/`pg_has_role`: nunca concede, revoga, cria, altera ou remove papéis/associações, nem apaga políticas. Se a verificação de associação não puder ser feita (erro na consulta), a transação **aborta** — nunca segue em silêncio.
- **Limites:** a regra é avaliada no momento da execução (concessões de papéis feitas depois exigem rodar `05`/`03` de novo); não cobre funções `SECURITY DEFINER` nem papéis administrativos que ignoram RLS por desenho (`service_role`, `postgres`).

## 3. Configurar o Supabase do zero
1. supabase.com → **New project** (Free; região **South America (São Paulo)**; guarde a senha do banco — o app nunca a usa).
2. **Authentication → Providers:** Email ligado; **desligue "Allow anonymous sign-ins"**.
3. **SQL Editor → New query:** rode, **um arquivo por vez e nesta ordem**: `01_schema.sql`, `02_rls.sql`, `03_storage.sql`. Cada um é uma transação: se um aviso de segurança/compatibilidade aparecer (bucket diferente, política permissiva extra no Storage ou em `books`/`marks`), **nada foi alterado** — leia a mensagem, corrija manualmente e rode de novo.
4. Rode `05_verificacao.sql` e confira: RLS `true`; `anon` sem grants; `authenticated` só `SELECT/INSERT/UPDATE`; bucket `pdfs` (`public=false`, `52428800`, `{application/pdf,image/jpeg}`); 2 triggers por tabela; as consultas (6a) e (6b) de "políticas extras" **vazias**; (6c) listando só `public`, `anon`, `authenticated` (qualquer papel personalizado ali precisa ser entendido); (6d) com só as 2 `leitor_pdfs_*` com `autorizada = true`; colunas de versão presentes.
5. **Authentication → Users → Add user** ×2 (Auto Confirm): `teste-a` e `teste-b`. Cole os UUIDs em `04_testes_seguranca.sql` (`ua`/`ub`) e rode o bloco inteiro. O resultado é um erro **proposital** cujo texto é o relatório (reverte tudo). Leia a primeira linha:
   - `APROVADO` → todos executados passaram.
   - `APROVADO COM RESSALVAS` → há testes **IGNORADOS** (veja as linhas `SKIP` e o motivo); refaça-os com os testes manuais abaixo.
   - `REPROVADO` → **não avance**; envie o relatório.
   Depois apague os 2 usuários de teste.
   **Passo extra recomendado:** rode `06_teste_detecta_politica_extra.sql`. Esperado: erro proposital começando com `APROVADO: a trava detecta politicas permissivas genericas, inclusive de papeis personalizados`. Ele cria, **numa transação sempre revertida**, políticas de teste (incluindo `bucket_id <> 'avatars'`) e papéis **novos** `leitor_t_papel_*` concedidos temporariamente a `authenticated`/`anon` para provar a associação (direta, indireta, sem relação e direção inversa). Nenhuma associação pré-existente é alterada e nada de teste permanece. Se seu usuário não puder criar papéis, os casos C9–C12 aparecem como **IGNORADOS** (`APROVADO COM RESSALVAS`), nunca como aprovados.
6. **Project Settings → API:** anote **Project URL** e a **publishable (anon) key** (só elas podem ir ao site). **Nunca** `service_role`/secret.
7. (Etapa 2B) **Authentication → URL Configuration:** Site URL `https://SEU-USUARIO.github.io/leitor-pdf-app/`.
8. Uso pessoal: após criar sua conta, considere desativar novos cadastros (nome exato varia no painel).
9. **Advisors → Security:** sem alertas de "RLS disabled".
10. Antes de publicar qualquer coisa: `python3 supabase/tools/check-secrets.py .`.

**Reexecução e compatibilidade.** `01` usa `create … if not exists`, `alter table … add column if not exists` (acrescenta só as colunas de versão se você já rodou a 2A original), `create or replace` e recria triggers; `02`/`03` recriam apenas as políticas `books_*`, `marks_*` e `leitor_pdfs_*`. Nenhum dado é apagado ou alterado; linhas existentes recebem revisões iniciais = 1. Em projeto novo a ordem 01→02→03 funciona sem passos extras.

## 4. O que foi validado (e o que não foi)
**Executado neste ambiente (sem PostgreSQL):**
| Ferramenta | Natureza | Resultado |
|---|---|---|
| `python3 tools/lint_sql.py` — 93 verificações | **Estático**: estrutura/sintaxe (tokenizador, blocos PL/pgSQL, `RAISE`), não destrutividade, RLS, grants, Storage; regra de políticas e **expansão por associação de papéis idêntica em 03/05/06**; 06 com os 4 cenários de papéis e sem grants/revokes indevidos | 93/93 |
| `python3 tools/lint_sql.py` — 16 itens `MODELADO` | **Modelado em Python** (não é PostgreSQL): grafo de papéis (`anon → c → b`, `authenticated → a`, papel-filho, papel sem relação) + a regra extraída do `03` aplicada a políticas no formato de `pg_policies`; regressões da regra por nomes e da heurística de texto; herança (`USAGE`) vs `MEMBER` | 16/16 |
| `python3 tools/model_triggers.py` | **Modelado em Python**: 48 cenários dos triggers | 48/48 |
| `python3 tools/gen_tests.py` | gerador do `04` (saída idêntica ao arquivo entregue) | idêntico |
| controles negativos (6) | regra enfraquecida de propósito (USAGE no lugar de MEMBER, 05 por nomes, listas divergentes, teste de papel removido, revoke/grant indevidos) — o verificador acusou todas | 6/6 |

**Pendente de execução real (PostgreSQL/Supabase) — nada disto foi executado:** `01`, `02`, `03` (incluindo a trava e a expansão por associação), `04_testes_seguranca.sql` (67 testes), `06_teste_detecta_politica_extra.sql` (inclui C9–C12 com papéis reais) e os testes manuais abaixo.

### Testes manuais (obrigatórios para o que o 04 ignorar e para o que o SQL não alcança)
1. Sem login, `GET /rest/v1/books` com a publishable key ⇒ 401/403 ou vazio.
2. Sessão de A: `GET /rest/v1/books?id=eq.<id de B>` ⇒ `[]`.
3. A tenta baixar `pdfs/<uid de B>/<id>.pdf` (download e `createSignedUrl`) ⇒ erro.
4. `/storage/v1/object/public/pdfs/<qualquer>` ⇒ não entrega arquivo.
5. A faz upload com `upsert: true` sobre objeto existente ⇒ negado; upload válido na própria pasta ⇒ ok.
6. `check-secrets.py` limpo e nenhum `service_role` no JS publicado.
7. Com sessão de A: `PATCH /rest/v1/books?id=eq.<id>` com `base_revs` velho ⇒ HTTP 409 e corpo com `PT409`/`CONFLICT:progress`; sem `base_revs` ⇒ 428. **Registrar o formato exato do erro** para a Etapa 3.
8. **Papéis personalizados:** rode `05_verificacao.sql` e confira (6c) e (6d). Se existir qualquer papel personalizado em (6c), entenda por que `anon`/`authenticated` são membros dele e se há política para ele em `storage.objects`; o `03` abortará se houver.

## 5. Limitações
- O SQL e os testes de segurança (`03`, `04`, `06`, manuais) **ainda não rodaram** em PostgreSQL/Supabase. A detecção de políticas extras e a expansão por associação de papéis foram provadas apenas de forma **estática e modelada**; o `06` é o que as prova no banco real.
- A expansão de papéis usa `MEMBER` de propósito (conservador): pode abortar por papéis que `authenticated` só alcança com `SET ROLE` ou com `INHERIT FALSE`. Ver "Papéis personalizados".
- Os testes de Storage (04) inserem direto em `storage.objects` como `postgres`; se a versão do Supabase impedir a semente, eles aparecem como **IGNORADOS** (não aprovados) e valem os testes manuais 3–5.
- Mapeamento de `PT409/PT428` para HTTP/JSON no PostgREST/supabase-js é conhecido da documentação, mas **não foi confirmado** aqui (teste manual 7).
- Plano Free: pausa após 1 semana sem uso; sem backups automáticos (mantenha o backup JSON); confira o limite real de arquivo em Storage → Settings.
- A consolidação de duplicatas e a lixeira (DELETE) ficam para a Etapa 6.

## 6. Arquivos que mudarão nas próximas etapas
Novos: `config.js`, `vendor/supabase.js` (versão fixa), `cloud.js`. Alterados: `app.js` (sessão, ganchos nas gravações, revisões locais → IndexedDB v3, `syncHold`, cards "só na nuvem"), `index.html`, `style.css`, `sw.js` (pré-cache dos novos arquivos; nova versão do cache), `README.md`. Inalterados: `manifest.webmanifest`, `icons/`, `vendor/pdf*.js`.

## 7. Antes da Etapa 3 (sincronização)
A sincronização só deve começar depois de confirmar que esta infraestrutura está **aplicada no seu projeto Supabase**: execute `sql/00_prontidao_etapa3.sql` e siga `docs/PRONTIDAO_ETAPA3.md` (passos ordenados e resultados a devolver). Estado atual: **não confirmado**.
