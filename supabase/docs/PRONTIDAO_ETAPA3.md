# Prontidão da infraestrutura para a Etapa 3 (sincronização de metadados)

**Situação:** não há confirmação de que os scripts da Etapa 2A foram aplicados no projeto Supabase real (`nupefsciobwkkyrysrcw`). Ter login e confirmação de e-mail funcionando **não prova** que as tabelas `books`/`marks`, o RLS, os triggers e o Storage existem (a autenticação usa o `auth.users`, que já vem pronto). Por isso a sincronização **não foi implementada**. Siga os passos abaixo e me envie os resultados pedidos no passo 7.

Nenhum passo apaga dados. O script 00 só lê. Os scripts 04 e 06 terminam com um erro **proposital** (é assim que desfazem tudo); o texto do erro é o relatório.

## Como abrir o SQL Editor
1. Entre em https://supabase.com/dashboard e abra o projeto **`nupefsciobwkkyrysrcw`** (o endereço do painel termina com esse código).
2. No menu da esquerda, clique em **SQL Editor** → **+ New query** (ou "New SQL snippet").
3. Cole o conteúdo do arquivo e clique em **Run** (ou Ctrl/Cmd + Enter).
4. O editor mostra o resultado **somente do último comando**; por isso o script 00 foi feito como uma única consulta.

## Passo 1 — diagnóstico (somente leitura)
Execute `supabase/sql/00_prontidao_etapa3.sql`. Resultado esperado: uma tabela com ~23 linhas e a última (`RESUMO`) com `0 FALHA`.
- **Sem nenhuma FALHA** → pule para o passo 4.
- **Com FALHA** (ou tabelas ausentes) → passo 2.
- **Se der erro de execução** (mensagem vermelha): copie a mensagem inteira e envie; não siga adiante.

## Passo 2 — aplicar a infraestrutura (só se o passo 1 mostrou FALHA)
Execute, **um arquivo por vez e nesta ordem** (cada um é reexecutável e roda numa transação):
1. `01_schema.sql` → deve terminar com "Success".
2. `02_rls.sql` → idem.
3. `03_storage.sql` → idem.

Se algum deles **abortar com mensagem** (por exemplo "Bucket pdfs com configuracao incompativel" ou "Politicas permissivas NAO autorizadas"), isso é proposital e **nada foi alterado**: copie a mensagem e envie, sem tentar contornar.

## Passo 3 — repetir o diagnóstico
Execute o `00_prontidao_etapa3.sql` de novo. Precisa terminar com `0 FALHA`.

## Passo 4 — usuários de teste
**Authentication → Users → Add user → Create new user**: crie dois usuários (por exemplo `teste-a@example.com` e `teste-b@example.com`, qualquer senha, marcando **Auto Confirm User**). Copie o **UID** de cada um (coluna UID da lista).
*(Alternativa: usar duas contas já existentes; os testes não gravam nada, porque terminam desfazendo tudo.)*

## Passo 5 — testes de segurança no banco
1. Abra `04_testes_seguranca.sql`, troque os dois UUIDs de exemplo no início (`ua` e `ub`) pelos UIDs do passo 4 e execute.
2. O resultado é uma mensagem de **erro** cujo começo é o veredito: `APROVADO`, `APROVADO COM RESSALVAS` ou `REPROVADO`, seguido da lista de testes. Copie a mensagem inteira.
3. Execute `06_teste_detecta_politica_extra.sql` (sem alterar nada) e copie a mensagem do mesmo jeito. Ele cria papéis e políticas **temporários**, sempre desfeitos.

## Passo 6 — limpeza
Apague os dois usuários de teste (Authentication → Users → ⋯ → Delete user).

## Passo 7 — o que me enviar
1. A tabela final do `00` (após o passo 3, ou do passo 1 se já estava tudo OK): exporte/copie como CSV ou Markdown pelo botão do painel, ou envie uma captura de tela da tabela inteira.
2. A mensagem completa do `04`.
3. A mensagem completa do `06`.
4. Qualquer mensagem de erro/aborto que tenha aparecido (passos 1–2).

**Não envie senhas nem chaves.** Esses resultados não contêm dados pessoais.

## Critério para eu iniciar a Etapa 3
- `00`: resumo com **0 FALHA**.
- `04`: começa com `APROVADO`. `APROVADO COM RESSALVAS` só é aceitável se os testes ignorados forem os de **Storage** (e o motivo for a semente em `storage.objects`); a Etapa 3 não usa PDFs, mas peço os testes manuais de Storage do README antes da Etapa 4.
- `06`: começa com `APROVADO` (se os testes de papéis aparecerem como ignorados por falta de permissão, avise).

## Limitações desta verificação
- O script `00` foi validado **apenas de forma estática** (estrutura e somente leitura); **nunca foi executado em um PostgreSQL** (o ambiente de desenvolvimento não tem PostgreSQL nem acesso ao seu projeto). Se ele apontar uma FALHA que pareça incorreta, envie o resultado: pode ser um defeito do próprio script.
- Ele não verifica configurações do Auth que não estão no banco (por exemplo, "anonymous sign-ins" desligado); confira em Authentication → Sign In / Providers.

## O que será implementado depois (resumo, não feito)
Sincronização **somente de metadados** (livros, progresso, marcadores, exclusões lógicas) via API REST do Supabase usando o token da sessão atual, com escrita condicional por revisão (`base_revs`/`base_rev`, erros `PT409`/`PT428`) conforme `docs/CONFLITOS_E_VERSOES.md`. Será necessário guardar localmente as últimas revisões remotas vistas (alteração **aditiva** do IndexedDB) e o identificador do usuário dono da fila de sincronização, para nunca misturar contas. PDFs continuam só no aparelho.
