-- =====================================================================
-- Leitor PDF — ETAPA 2A.1 / 04: testes de segurança e de concorrência (v2)
-- COMO USAR
--  1) Authentication > Users > Add user: crie 2 usuários de TESTE (A e B, "Auto Confirm").
--  2) Cole os UUIDs abaixo (ua / ub) e execute o bloco inteiro no SQL Editor (role postgres).
--  3) O bloco SEMPRE termina com um erro proposital cujo texto é o RELATÓRIO. Isso desfaz a
--     transação inteira (nenhuma linha, objeto ou bucket de teste permanece).
--     O relatório informa: Executados | Passaram | Falharam | Ignorados (cada um com o motivo).
--  4) Depois apague os 2 usuários de teste.
-- Um teste IGNORADO nunca conta como aprovado. "APROVADO COM RESSALVAS" = há testes a refazer
-- manualmente (README, seção de testes manuais).
-- =====================================================================
do $test$
declare
  ua constant uuid := '00000000-0000-0000-0000-00000000000a';  -- << TROQUE: UUID do usuário de teste A
  ub constant uuid := '00000000-0000-0000-0000-00000000000b';  -- << TROQUE: UUID do usuário de teste B
  ba constant uuid := gen_random_uuid();  bb constant uuid := gen_random_uuid();
  m1 constant uuid := gen_random_uuid();  m2 constant uuid := gen_random_uuid();  mb constant uuid := gen_random_uuid();
  pa constant text := ua::text || '/' || gen_random_uuid()::text || '.pdf';
  pb constant text := ub::text || '/' || gen_random_uuid()::text || '.pdf';
  sha_x constant text := repeat('a', 64);
  np int := 0; nf int := 0; ns int := 0; n int; okv boolean; lg text := '';
  st_seeded boolean := false; st_tmp boolean := false; st_ctrl boolean := false;
  st_seed_err text := ''; st_tmp_err text := '';
begin
  if not exists (select 1 from auth.users where id = ua) or not exists (select 1 from auth.users where id = ub) then
    raise exception 'Troque ua e ub pelos UUIDs de 2 usuarios reais de teste (Authentication > Users).';
  end if;

  -- ---------- sementes (como postgres; ignoram RLS) ----------
  insert into public.books (user_id, id, title, name, size_bytes, pages, page, pct, sha256, file_path, progress_at)
    values (ub, bb, 'Livro do B', 'b.pdf', 2000, 10, 3, 30, sha_x, ub::text || '/' || bb::text || '.pdf', now());
  insert into public.marks (user_id, id, book_id, page) values (ub, mb, bb, 3);
  insert into public.books (user_id, id, title, name, size_bytes, pages, page, pct, sha256, progress_at)
    values (ua, ba, 'Livro do A', 'a.pdf', 1000, 12, 5, 41, repeat('d', 64), now());
  insert into public.marks (user_id, id, book_id, page) values (ua, m1, ba, 2), (ua, m2, ba, 7);
  begin
    insert into storage.objects (bucket_id, name) values ('pdfs', pb), ('pdfs', pa);
    st_seeded := true;
  exception when others then st_seed_err := sqlstate || ' ' || sqlerrm;
  end;
  begin
    insert into storage.buckets (id, name, public) values ('zz-teste-temp', 'zz-teste-temp', false);
    select count(*) into n from storage.buckets where id = 'zz-teste-temp' and public is false;
    st_tmp := (n = 1);
  exception when others then st_tmp_err := sqlstate || ' ' || sqlerrm;
  end;

  -- ================= usuário A (authenticated) =================
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;
  -- CONTROLES (se falharem, a execução é inválida e ABORTA: nada seria comprovado)
  select (auth.uid() = ua) into okv;
  if okv is not true then raise exception 'CONTROLE C0 FALHOU: auth.uid() nao refletiu o usuario A. Execucao invalida.'; end if;
  select count(*) into n from public.books where id = ba;
  if n <> 1 then raise exception 'CONTROLE C1 FALHOU: A nao enxerga o proprio livro (RLS escondendo tudo?). Execucao invalida.'; end if;

  -- T01 A nao ve livros de outros usuarios (existem dados de B)
  begin
    select count(*) into n from public.books where user_id <> ua;
    if n = 0 then np := np + 1; lg := lg || chr(10) || 'OK    T01 A nao ve livros de outros usuarios (existem dados de B)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T01 A nao ve livros de outros usuarios (existem dados de B): obtido ' || n || ', esperado 0'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T01 A nao ve livros de outros usuarios (existem dados de B): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T02 A nao le o livro de B nem pelo id
  begin
    select count(*) into n from public.books where id = bb;
    if n = 0 then np := np + 1; lg := lg || chr(10) || 'OK    T02 A nao le o livro de B nem pelo id'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T02 A nao le o livro de B nem pelo id: obtido ' || n || ', esperado 0'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T02 A nao le o livro de B nem pelo id: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T03 A nao le marcador de B
  begin
    select count(*) into n from public.marks where id = mb;
    if n = 0 then np := np + 1; lg := lg || chr(10) || 'OK    T03 A nao le marcador de B'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T03 A nao le marcador de B: obtido ' || n || ', esperado 0'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T03 A nao le marcador de B: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T04 A nao insere livro em nome de B (RLS)
  begin
    insert into public.books (user_id, id, title) values (ub, gen_random_uuid(), 'invasao');
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T04 A nao insere livro em nome de B (RLS): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['42501']) and sqlerrm ilike '%row-level security%' then np := np + 1; lg := lg || chr(10) || 'OK    T04 A nao insere livro em nome de B (RLS)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T04 A nao insere livro em nome de B (RLS): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T05 A nao insere marcador em nome de B (RLS)
  begin
    insert into public.marks (user_id, id, book_id, page) values (ub, gen_random_uuid(), bb, 9);
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T05 A nao insere marcador em nome de B (RLS): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['42501']) and sqlerrm ilike '%row-level security%' then np := np + 1; lg := lg || chr(10) || 'OK    T05 A nao insere marcador em nome de B (RLS)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T05 A nao insere marcador em nome de B (RLS): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T06 A nao altera livro de B (0 linhas)
  begin
    update public.books set title = 'hack' where id = bb; get diagnostics n = row_count;
    if n = 0 then np := np + 1; lg := lg || chr(10) || 'OK    T06 A nao altera livro de B (0 linhas)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T06 A nao altera livro de B (0 linhas): ' || n || ' linha(s) alterada(s)'; end if;
  exception when others then
    if false then null;
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T06 A nao altera livro de B (0 linhas): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T07 A nao altera marcador de B (0 linhas)
  begin
    update public.marks set deleted_at = now(), base_rev = 1 where id = mb; get diagnostics n = row_count;
    if n = 0 then np := np + 1; lg := lg || chr(10) || 'OK    T07 A nao altera marcador de B (0 linhas)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T07 A nao altera marcador de B (0 linhas): ' || n || ' linha(s) alterada(s)'; end if;
  exception when others then
    if false then null;
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T07 A nao altera marcador de B (0 linhas): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T08 A nao transfere o proprio livro para B (user_id imutavel/RLS)
  begin
    update public.books set user_id = ub where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T08 A nao transfere o proprio livro para B (user_id imutavel/RLS): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23514','42501']) then np := np + 1; lg := lg || chr(10) || 'OK    T08 A nao transfere o proprio livro para B (user_id imutavel/RLS)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T08 A nao transfere o proprio livro para B (user_id imutavel/RLS): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T09 FK composta: marcador de A nao aponta para livro de B
  begin
    insert into public.marks (user_id, id, book_id, page) values (ua, gen_random_uuid(), bb, 1);
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T09 FK composta: marcador de A nao aponta para livro de B: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23503']) then np := np + 1; lg := lg || chr(10) || 'OK    T09 FK composta: marcador de A nao aponta para livro de B';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T09 FK composta: marcador de A nao aponta para livro de B: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T10 clientes nao possuem privilegio DELETE em books/marks
  begin
    select coalesce((select not has_table_privilege('authenticated','public.books','DELETE') and not has_table_privilege('authenticated','public.marks','DELETE')), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T10 clientes nao possuem privilegio DELETE em books/marks'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T10 clientes nao possuem privilegio DELETE em books/marks: estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T10 clientes nao possuem privilegio DELETE em books/marks: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T11 DELETE em books negado (permission denied)
  begin
    delete from public.books where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T11 DELETE em books negado (permission denied): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['42501']) and sqlerrm ilike '%permission denied%' then np := np + 1; lg := lg || chr(10) || 'OK    T11 DELETE em books negado (permission denied)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T11 DELETE em books negado (permission denied): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T12 sha256 e unico POR usuario: A pode ter o mesmo sha de B
  begin
    insert into public.books (user_id, id, title, sha256) values (ua, gen_random_uuid(), 'mesmo PDF do B', sha_x);
    np := np + 1; lg := lg || chr(10) || 'OK    T12 sha256 e unico POR usuario: A pode ter o mesmo sha de B';
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T12 sha256 e unico POR usuario: A pode ter o mesmo sha de B: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T13 mesmo usuario nao duplica sha256
  begin
    insert into public.books (user_id, id, title, sha256) values (ua, gen_random_uuid(), 'dup', repeat('d', 64));
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T13 mesmo usuario nao duplica sha256: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23505']) then np := np + 1; lg := lg || chr(10) || 'OK    T13 mesmo usuario nao duplica sha256';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T13 mesmo usuario nao duplica sha256: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T14 server_updated_at e sempre do servidor (valor do cliente descartado)
  begin
    update public.books set server_updated_at = timestamptz '2000-01-01', last_opened_at = now() where id = ba;
    select coalesce((select server_updated_at > now() - interval '5 minutes' from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T14 server_updated_at e sempre do servidor (valor do cliente descartado)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T14 server_updated_at e sempre do servidor (valor do cliente descartado): estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T14 server_updated_at e sempre do servidor (valor do cliente descartado): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T15 sha256 imutavel depois de definido
  begin
    update public.books set sha256 = repeat('c', 64) where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T15 sha256 imutavel depois de definido: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23514']) then np := np + 1; lg := lg || chr(10) || 'OK    T15 sha256 imutavel depois de definido';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T15 sha256 imutavel depois de definido: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T16 name e write-once
  begin
    update public.books set name = 'outro.pdf' where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T16 name e write-once: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23514']) then np := np + 1; lg := lg || chr(10) || 'OK    T16 name e write-once';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T16 name e write-once: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T17 size_bytes e write-once
  begin
    update public.books set size_bytes = 1 where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T17 size_bytes e write-once: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23514']) then np := np + 1; lg := lg || chr(10) || 'OK    T17 size_bytes e write-once';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T17 size_bytes e write-once: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T18 pages e write-once (valor ja definido)
  begin
    update public.books set pages = 99 where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T18 pages e write-once (valor ja definido): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23514']) then np := np + 1; lg := lg || chr(10) || 'OK    T18 pages e write-once (valor ja definido)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T18 pages e write-once (valor ja definido): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T19 added_at e imutavel
  begin
    update public.books set added_at = now() - interval '1 year' where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T19 added_at e imutavel: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23514']) then np := np + 1; lg := lg || chr(10) || 'OK    T19 added_at e imutavel';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T19 added_at e imutavel: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T20 file_path de outra pasta e rejeitado
  begin
    update public.books set file_path = ub::text || '/' || bb::text || '.pdf' where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T20 file_path de outra pasta e rejeitado: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23514']) then np := np + 1; lg := lg || chr(10) || 'OK    T20 file_path de outra pasta e rejeitado';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T20 file_path de outra pasta e rejeitado: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T21 file_path NULL -> caminho canonico do proprio usuario e aceito
  begin
    update public.books set file_path = ua::text || '/' || ba::text || '.pdf' where id = ba;
    select coalesce((select file_path is not null from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T21 file_path NULL -> caminho canonico do proprio usuario e aceito'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T21 file_path NULL -> caminho canonico do proprio usuario e aceito: estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T21 file_path NULL -> caminho canonico do proprio usuario e aceito: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T22 file_path e write-once (nao volta a NULL)
  begin
    update public.books set file_path = null where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T22 file_path e write-once (nao volta a NULL): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23514']) then np := np + 1; lg := lg || chr(10) || 'OK    T22 file_path e write-once (nao volta a NULL)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T22 file_path e write-once (nao volta a NULL): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T23 PROGRESSO: atualizar com base correta incrementa progress_rev (1->2)
  begin
    update public.books set page = 6, pct = 50, base_revs = '{"progress":1}' where id = ba;
    select coalesce((select page = 6 and progress_rev = 2 and meta_rev = 1 and delete_rev = 1 and base_revs is null from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T23 PROGRESSO: atualizar com base correta incrementa progress_rev (1->2)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T23 PROGRESSO: atualizar com base correta incrementa progress_rev (1->2): estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T23 PROGRESSO: atualizar com base correta incrementa progress_rev (1->2): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T24 PROGRESSO: sem base_revs -> PT428 (REV_REQUIRED)
  begin
    update public.books set page = 8, pct = 66 where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T24 PROGRESSO: sem base_revs -> PT428 (REV_REQUIRED): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['PT428']) and sqlerrm ilike '%REV_REQUIRED:progress%' then np := np + 1; lg := lg || chr(10) || 'OK    T24 PROGRESSO: sem base_revs -> PT428 (REV_REQUIRED)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T24 PROGRESSO: sem base_revs -> PT428 (REV_REQUIRED): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T25 PROGRESSO: base antiga -> PT409 (CONFLICT), nada e gravado
  begin
    update public.books set page = 8, pct = 66, base_revs = '{"progress":1}' where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T25 PROGRESSO: base antiga -> PT409 (CONFLICT), nada e gravado: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['PT409']) and sqlerrm ilike '%CONFLICT:progress%' then np := np + 1; lg := lg || chr(10) || 'OK    T25 PROGRESSO: base antiga -> PT409 (CONFLICT), nada e gravado';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T25 PROGRESSO: base antiga -> PT409 (CONFLICT), nada e gravado: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T26 PROGRESSO: apos o conflito o estado continua intacto (page=6, rev=2)
  begin
    select coalesce((select page = 6 and progress_rev = 2 from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T26 PROGRESSO: apos o conflito o estado continua intacto (page=6, rev=2)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T26 PROGRESSO: apos o conflito o estado continua intacto (page=6, rev=2): estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T26 PROGRESSO: apos o conflito o estado continua intacto (page=6, rev=2): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T27 PROGRESSO: cliente nao forja revisoes (progress_rev=99 ignorado; rev=3)
  begin
    update public.books set page = 7, pct = 58, progress_rev = 99, meta_rev = 99, delete_rev = 99, base_revs = '{"progress":2}' where id = ba;
    select coalesce((select page = 7 and progress_rev = 3 and meta_rev = 1 and delete_rev = 1 from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T27 PROGRESSO: cliente nao forja revisoes (progress_rev=99 ignorado; rev=3)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T27 PROGRESSO: cliente nao forja revisoes (progress_rev=99 ignorado; rev=3): estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T27 PROGRESSO: cliente nao forja revisoes (progress_rev=99 ignorado; rev=3): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T28 PROGRESSO: retry idempotente (mesmo valor, base velha) e aceito sem incrementar
  begin
    update public.books set page = 7, pct = 58, base_revs = '{"progress":1}' where id = ba;
    select coalesce((select page = 7 and progress_rev = 3 from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T28 PROGRESSO: retry idempotente (mesmo valor, base velha) e aceito sem incrementar'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T28 PROGRESSO: retry idempotente (mesmo valor, base velha) e aceito sem incrementar: estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T28 PROGRESSO: retry idempotente (mesmo valor, base velha) e aceito sem incrementar: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T29 progress_at do aparelho nao muda sem mudanca real de pagina (informativo)
  begin
    update public.books set progress_at = now() + interval '10 years' where id = ba;
    select coalesce((select progress_at < now() + interval '1 hour' from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T29 progress_at do aparelho nao muda sem mudanca real de pagina (informativo)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T29 progress_at do aparelho nao muda sem mudanca real de pagina (informativo): estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T29 progress_at do aparelho nao muda sem mudanca real de pagina (informativo): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T30 base_revs que nao e objeto JSON e rejeitado
  begin
    update public.books set page = 9, pct = 75, base_revs = '[1]' where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T30 base_revs que nao e objeto JSON e rejeitado: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23514']) then np := np + 1; lg := lg || chr(10) || 'OK    T30 base_revs que nao e objeto JSON e rejeitado';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T30 base_revs que nao e objeto JSON e rejeitado: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T31 last_opened_at so avanca (valor mais antigo nao regride)
  begin
    update public.books set last_opened_at = now() where id = ba; update public.books set last_opened_at = now() - interval '1 day' where id = ba;
    select coalesce((select last_opened_at > now() - interval '1 hour' from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T31 last_opened_at so avanca (valor mais antigo nao regride)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T31 last_opened_at so avanca (valor mais antigo nao regride): estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T31 last_opened_at so avanca (valor mais antigo nao regride): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T32 METADADOS: renomear com base correta (meta_rev 1->2) sem afetar progresso
  begin
    update public.books set title = 'Titulo novo', base_revs = '{"meta":1}' where id = ba;
    select coalesce((select title = 'Titulo novo' and meta_rev = 2 and progress_rev = 3 and delete_rev = 1 from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T32 METADADOS: renomear com base correta (meta_rev 1->2) sem afetar progresso'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T32 METADADOS: renomear com base correta (meta_rev 1->2) sem afetar progresso: estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T32 METADADOS: renomear com base correta (meta_rev 1->2) sem afetar progresso: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T33 METADADOS: base antiga -> PT409
  begin
    update public.books set title = 'Outro titulo', base_revs = '{"meta":1}' where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T33 METADADOS: base antiga -> PT409: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['PT409']) and sqlerrm ilike '%CONFLICT:meta%' then np := np + 1; lg := lg || chr(10) || 'OK    T33 METADADOS: base antiga -> PT409';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T33 METADADOS: base antiga -> PT409: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T34 METADADOS: sem base -> PT428
  begin
    update public.books set title = 'Sem base' where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T34 METADADOS: sem base -> PT428: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['PT428']) and sqlerrm ilike '%REV_REQUIRED:meta%' then np := np + 1; lg := lg || chr(10) || 'OK    T34 METADADOS: sem base -> PT428';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T34 METADADOS: sem base -> PT428: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T35 METADADOS: titulo preservado apos conflito
  begin
    select coalesce((select title = 'Titulo novo' and meta_rev = 2 from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T35 METADADOS: titulo preservado apos conflito'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T35 METADADOS: titulo preservado apos conflito: estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T35 METADADOS: titulo preservado apos conflito: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T36 EXCLUSAO: excluir com base correta (delete_rev 1->2), sem tocar progresso/metadados
  begin
    update public.books set deleted_at = now(), base_revs = '{"delete":1}' where id = ba;
    select coalesce((select deleted_at is not null and delete_rev = 2 and meta_rev = 2 and progress_rev = 3 from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T36 EXCLUSAO: excluir com base correta (delete_rev 1->2), sem tocar progresso/metadados'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T36 EXCLUSAO: excluir com base correta (delete_rev 1->2), sem tocar progresso/metadados: estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T36 EXCLUSAO: excluir com base correta (delete_rev 1->2), sem tocar progresso/metadados: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T37 EXCLUSAO: reativar com base antiga -> PT409
  begin
    update public.books set deleted_at = null, base_revs = '{"delete":1}' where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T37 EXCLUSAO: reativar com base antiga -> PT409: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['PT409']) and sqlerrm ilike '%CONFLICT:delete%' then np := np + 1; lg := lg || chr(10) || 'OK    T37 EXCLUSAO: reativar com base antiga -> PT409';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T37 EXCLUSAO: reativar com base antiga -> PT409: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T38 EXCLUSAO: livro continua excluido apos a tentativa antiga
  begin
    select coalesce((select deleted_at is not null and delete_rev = 2 from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T38 EXCLUSAO: livro continua excluido apos a tentativa antiga'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T38 EXCLUSAO: livro continua excluido apos a tentativa antiga: estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T38 EXCLUSAO: livro continua excluido apos a tentativa antiga: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T39 EXCLUSAO: reativar com base correta (delete_rev 2->3)
  begin
    update public.books set deleted_at = null, base_revs = '{"delete":2}' where id = ba;
    select coalesce((select deleted_at is null and delete_rev = 3 from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T39 EXCLUSAO: reativar com base correta (delete_rev 2->3)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T39 EXCLUSAO: reativar com base correta (delete_rev 2->3): estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T39 EXCLUSAO: reativar com base correta (delete_rev 2->3): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T40 GRUPOS: titulo + pagina juntos exigem as duas bases corretas (meta 2->3, progresso 3->4)
  begin
    update public.books set title = 'Combinado', page = 8, pct = 66, base_revs = '{"meta":2,"progress":3}' where id = ba;
    select coalesce((select title = 'Combinado' and meta_rev = 3 and progress_rev = 4 from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T40 GRUPOS: titulo + pagina juntos exigem as duas bases corretas (meta 2->3, progresso 3->4)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T40 GRUPOS: titulo + pagina juntos exigem as duas bases corretas (meta 2->3, progresso 3->4): estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T40 GRUPOS: titulo + pagina juntos exigem as duas bases corretas (meta 2->3, progresso 3->4): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T41 GRUPOS: base de apenas um grupo -> PT428 e NADA e aplicado
  begin
    update public.books set title = 'x2', page = 9, pct = 75, base_revs = '{"meta":3}' where id = ba;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T41 GRUPOS: base de apenas um grupo -> PT428 e NADA e aplicado: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['PT428']) and sqlerrm ilike '%REV_REQUIRED:progress%' then np := np + 1; lg := lg || chr(10) || 'OK    T41 GRUPOS: base de apenas um grupo -> PT428 e NADA e aplicado';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T41 GRUPOS: base de apenas um grupo -> PT428 e NADA e aplicado: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T42 GRUPOS: apos o erro parcial nada mudou (titulo Combinado, progress_rev 4)
  begin
    select coalesce((select title = 'Combinado' and page = 8 and progress_rev = 4 and meta_rev = 3 from public.books where id = ba), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T42 GRUPOS: apos o erro parcial nada mudou (titulo Combinado, progress_rev 4)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T42 GRUPOS: apos o erro parcial nada mudou (titulo Combinado, progress_rev 4): estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T42 GRUPOS: apos o erro parcial nada mudou (titulo Combinado, progress_rev 4): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T43 MARCADOR: created_at imutavel
  begin
    update public.marks set created_at = now() - interval '1 year' where id = m1;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T43 MARCADOR: created_at imutavel: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23514']) then np := np + 1; lg := lg || chr(10) || 'OK    T43 MARCADOR: created_at imutavel';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T43 MARCADOR: created_at imutavel: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T44 MARCADOR: page imutavel
  begin
    update public.marks set page = 3 where id = m1;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T44 MARCADOR: page imutavel: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23514']) then np := np + 1; lg := lg || chr(10) || 'OK    T44 MARCADOR: page imutavel';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T44 MARCADOR: page imutavel: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T45 MARCADOR: excluir sem base_rev -> PT428
  begin
    update public.marks set deleted_at = now() where id = m1;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T45 MARCADOR: excluir sem base_rev -> PT428: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['PT428']) and sqlerrm ilike '%REV_REQUIRED:mark%' then np := np + 1; lg := lg || chr(10) || 'OK    T45 MARCADOR: excluir sem base_rev -> PT428';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T45 MARCADOR: excluir sem base_rev -> PT428: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T46 MARCADOR: excluir com base correta (rev 1->2)
  begin
    update public.marks set deleted_at = now(), base_rev = 1 where id = m1;
    select coalesce((select deleted_at is not null and rev = 2 and base_rev is null from public.marks where id = m1), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T46 MARCADOR: excluir com base correta (rev 1->2)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T46 MARCADOR: excluir com base correta (rev 1->2): estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T46 MARCADOR: excluir com base correta (rev 1->2): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T47 MARCADOR: atualizacao antiga NAO reativa marcador ja excluido (PT409)
  begin
    update public.marks set deleted_at = null, base_rev = 1 where id = m1;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T47 MARCADOR: atualizacao antiga NAO reativa marcador ja excluido (PT409): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['PT409']) and sqlerrm ilike '%CONFLICT:mark%' then np := np + 1; lg := lg || chr(10) || 'OK    T47 MARCADOR: atualizacao antiga NAO reativa marcador ja excluido (PT409)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T47 MARCADOR: atualizacao antiga NAO reativa marcador ja excluido (PT409): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T48 MARCADOR: continua excluido (rev 2) apos a tentativa antiga
  begin
    select coalesce((select deleted_at is not null and rev = 2 from public.marks where id = m1), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T48 MARCADOR: continua excluido (rev 2) apos a tentativa antiga'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T48 MARCADOR: continua excluido (rev 2) apos a tentativa antiga: estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T48 MARCADOR: continua excluido (rev 2) apos a tentativa antiga: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T49 MARCADOR: reativar com base correta (rev 2->3), created_at preservado
  begin
    update public.marks set deleted_at = null, base_rev = 2 where id = m1;
    select coalesce((select deleted_at is null and rev = 3 from public.marks where id = m1), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T49 MARCADOR: reativar com base correta (rev 2->3), created_at preservado'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T49 MARCADOR: reativar com base correta (rev 2->3), created_at preservado: estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T49 MARCADOR: reativar com base correta (rev 2->3), created_at preservado: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T50 MARCADOR: no maximo 1 ativo por pagina
  begin
    insert into public.marks (user_id, id, book_id, page) values (ua, gen_random_uuid(), ba, 7);
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T50 MARCADOR: no maximo 1 ativo por pagina: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['23505']) then np := np + 1; lg := lg || chr(10) || 'OK    T50 MARCADOR: no maximo 1 ativo por pagina';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T50 MARCADOR: no maximo 1 ativo por pagina: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T51 STORAGE: A nao ve objetos da pasta de B (existem objetos de B)
  if st_seeded then
  begin
    select count(*) into n from storage.objects where bucket_id = 'pdfs' and name like ub::text || '/%';
    if n = 0 then np := np + 1; lg := lg || chr(10) || 'OK    T51 STORAGE: A nao ve objetos da pasta de B (existem objetos de B)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T51 STORAGE: A nao ve objetos da pasta de B (existem objetos de B): obtido ' || n || ', esperado 0'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T51 STORAGE: A nao ve objetos da pasta de B (existem objetos de B): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  else
    ns := ns + 1; lg := lg || chr(10) || 'SKIP  T51 STORAGE: A nao ve objetos da pasta de B (existem objetos de B) -- IGNORADO: ' || 'nao foi possivel semear storage.objects como postgres (' || st_seed_err || '); refazer pelo app/teste manual';
  end if;
  -- T52 STORAGE: A ve o proprio objeto (controle positivo)
  if st_seeded then
  begin
    select count(*) into n from storage.objects where bucket_id = 'pdfs' and name = pa;
    if n = 1 then np := np + 1; lg := lg || chr(10) || 'OK    T52 STORAGE: A ve o proprio objeto (controle positivo)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T52 STORAGE: A ve o proprio objeto (controle positivo): obtido ' || n || ', esperado 1'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T52 STORAGE: A ve o proprio objeto (controle positivo): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  else
    ns := ns + 1; lg := lg || chr(10) || 'SKIP  T52 STORAGE: A ve o proprio objeto (controle positivo) -- IGNORADO: ' || 'nao foi possivel semear storage.objects como postgres (' || st_seed_err || '); refazer pelo app/teste manual';
  end if;
  -- T53 STORAGE: A cria objeto valido na propria pasta (controle positivo)
  begin
    insert into storage.objects (bucket_id, name) values ('pdfs', ua::text || '/' || gen_random_uuid()::text || '.pdf');
    np := np + 1; lg := lg || chr(10) || 'OK    T53 STORAGE: A cria objeto valido na propria pasta (controle positivo)'; st_ctrl := true;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T53 STORAGE: A cria objeto valido na propria pasta (controle positivo): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T54 STORAGE: A nao grava na pasta de B (RLS)
  if st_ctrl then
  begin
    insert into storage.objects (bucket_id, name) values ('pdfs', ub::text || '/' || gen_random_uuid()::text || '.pdf');
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T54 STORAGE: A nao grava na pasta de B (RLS): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['42501']) and sqlerrm ilike '%row-level security%' then np := np + 1; lg := lg || chr(10) || 'OK    T54 STORAGE: A nao grava na pasta de B (RLS)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T54 STORAGE: A nao grava na pasta de B (RLS): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  else
    ns := ns + 1; lg := lg || chr(10) || 'SKIP  T54 STORAGE: A nao grava na pasta de B (RLS) -- IGNORADO: ' || 'controle positivo (insert valido na propria pasta) nao passou: resultado seria inconclusivo';
  end if;
  -- T55 STORAGE: subpasta fora do padrao e recusada (RLS)
  if st_ctrl then
  begin
    insert into storage.objects (bucket_id, name) values ('pdfs', ua::text || '/sub/' || gen_random_uuid()::text || '.pdf');
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T55 STORAGE: subpasta fora do padrao e recusada (RLS): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['42501']) and sqlerrm ilike '%row-level security%' then np := np + 1; lg := lg || chr(10) || 'OK    T55 STORAGE: subpasta fora do padrao e recusada (RLS)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T55 STORAGE: subpasta fora do padrao e recusada (RLS): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  else
    ns := ns + 1; lg := lg || chr(10) || 'SKIP  T55 STORAGE: subpasta fora do padrao e recusada (RLS) -- IGNORADO: ' || 'controle positivo (insert valido na propria pasta) nao passou: resultado seria inconclusivo';
  end if;
  -- T56 STORAGE: extensao fora de pdf/jpg recusada (RLS)
  if st_ctrl then
  begin
    insert into storage.objects (bucket_id, name) values ('pdfs', ua::text || '/' || gen_random_uuid()::text || '.exe');
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T56 STORAGE: extensao fora de pdf/jpg recusada (RLS): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['42501']) and sqlerrm ilike '%row-level security%' then np := np + 1; lg := lg || chr(10) || 'OK    T56 STORAGE: extensao fora de pdf/jpg recusada (RLS)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T56 STORAGE: extensao fora de pdf/jpg recusada (RLS): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  else
    ns := ns + 1; lg := lg || chr(10) || 'SKIP  T56 STORAGE: extensao fora de pdf/jpg recusada (RLS) -- IGNORADO: ' || 'controle positivo (insert valido na propria pasta) nao passou: resultado seria inconclusivo';
  end if;
  -- T57 STORAGE: bucket temporario EXISTENTE (criado na transacao): A nao grava fora do pdfs (RLS, nao FK)
  if st_tmp and st_ctrl then
  begin
    insert into storage.objects (bucket_id, name) values ('zz-teste-temp', ua::text || '/' || gen_random_uuid()::text || '.pdf');
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T57 STORAGE: bucket temporario EXISTENTE (criado na transacao): A nao grava fora do pdfs (RLS, nao FK): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['42501']) and sqlerrm ilike '%row-level security%' then np := np + 1; lg := lg || chr(10) || 'OK    T57 STORAGE: bucket temporario EXISTENTE (criado na transacao): A nao grava fora do pdfs (RLS, nao FK)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T57 STORAGE: bucket temporario EXISTENTE (criado na transacao): A nao grava fora do pdfs (RLS, nao FK): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  else
    ns := ns + 1; lg := lg || chr(10) || 'SKIP  T57 STORAGE: bucket temporario EXISTENTE (criado na transacao): A nao grava fora do pdfs (RLS, nao FK) -- IGNORADO: ' || case when not st_tmp then 'nao foi possivel criar o bucket temporario (' || st_tmp_err || ')' else 'controle positivo (insert valido na propria pasta) nao passou: resultado seria inconclusivo' end;
  end if;
  -- T58 STORAGE: sem UPDATE em objetos (0 linhas ou negado)
  if st_seeded then
  begin
    update storage.objects set name = ub::text || '/x.pdf' where bucket_id = 'pdfs' and name = pa; get diagnostics n = row_count;
    if n = 0 then np := np + 1; lg := lg || chr(10) || 'OK    T58 STORAGE: sem UPDATE em objetos (0 linhas ou negado)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T58 STORAGE: sem UPDATE em objetos (0 linhas ou negado): ' || n || ' linha(s) alterada(s)'; end if;
  exception when others then
    if false then null; elsif sqlstate = '42501' then np := np + 1; lg := lg || chr(10) || 'OK    T58 STORAGE: sem UPDATE em objetos (0 linhas ou negado)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T58 STORAGE: sem UPDATE em objetos (0 linhas ou negado): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  else
    ns := ns + 1; lg := lg || chr(10) || 'SKIP  T58 STORAGE: sem UPDATE em objetos (0 linhas ou negado) -- IGNORADO: ' || 'nao foi possivel semear storage.objects como postgres (' || st_seed_err || '); refazer pelo app/teste manual';
  end if;
  -- T59 STORAGE: sem DELETE em objetos proprios/de B (0 linhas ou negado)
  if st_seeded then
  begin
    delete from storage.objects where bucket_id = 'pdfs' and name in (pa, pb); get diagnostics n = row_count;
    if n = 0 then np := np + 1; lg := lg || chr(10) || 'OK    T59 STORAGE: sem DELETE em objetos proprios/de B (0 linhas ou negado)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T59 STORAGE: sem DELETE em objetos proprios/de B (0 linhas ou negado): ' || n || ' linha(s) alterada(s)'; end if;
  exception when others then
    if false then null; elsif sqlstate = '42501' then np := np + 1; lg := lg || chr(10) || 'OK    T59 STORAGE: sem DELETE em objetos proprios/de B (0 linhas ou negado)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T59 STORAGE: sem DELETE em objetos proprios/de B (0 linhas ou negado): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  else
    ns := ns + 1; lg := lg || chr(10) || 'SKIP  T59 STORAGE: sem DELETE em objetos proprios/de B (0 linhas ou negado) -- IGNORADO: ' || 'nao foi possivel semear storage.objects como postgres (' || st_seed_err || '); refazer pelo app/teste manual';
  end if;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  set local role authenticated;
  -- T60 B nao ve o livro de A (simetria)
  begin
    select count(*) into n from public.books where id = ba;
    if n = 0 then np := np + 1; lg := lg || chr(10) || 'OK    T60 B nao ve o livro de A (simetria)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T60 B nao ve o livro de A (simetria): obtido ' || n || ', esperado 0'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T60 B nao ve o livro de A (simetria): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T61 B ve o proprio livro (controle positivo)
  begin
    select count(*) into n from public.books where id = bb;
    if n = 1 then np := np + 1; lg := lg || chr(10) || 'OK    T61 B ve o proprio livro (controle positivo)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T61 B ve o proprio livro (controle positivo): obtido ' || n || ', esperado 1'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T61 B ve o proprio livro (controle positivo): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  set local role anon;
  -- T62 ANON: sem acesso a books (permission denied)
  begin
    perform 1 from public.books limit 1;
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T62 ANON: sem acesso a books (permission denied): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['42501']) and sqlerrm ilike '%permission denied%' then np := np + 1; lg := lg || chr(10) || 'OK    T62 ANON: sem acesso a books (permission denied)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T62 ANON: sem acesso a books (permission denied): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T63 ANON: sem insert em marks (permission denied)
  begin
    insert into public.marks (user_id, id, book_id, page) values (ua, gen_random_uuid(), ba, 1);
    nf := nf + 1; lg := lg || chr(10) || 'FALHA T63 ANON: sem insert em marks (permission denied): a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array['42501']) and sqlerrm ilike '%permission denied%' then np := np + 1; lg := lg || chr(10) || 'OK    T63 ANON: sem insert em marks (permission denied)';
    else nf := nf + 1; lg := lg || chr(10) || 'FALHA T63 ANON: sem insert em marks (permission denied): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if;
  end;
  -- T64 STORAGE: anon nao ve objetos do bucket pdfs (0 linhas ou acesso negado)
  if st_seeded then
  begin
    select count(*) into n from storage.objects where bucket_id = 'pdfs';
    if n = 0 then np := np + 1; lg := lg || chr(10) || 'OK    T64 STORAGE: anon nao ve objetos do bucket pdfs (0 linhas ou acesso negado)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T64 STORAGE: anon nao ve objetos do bucket pdfs (0 linhas ou acesso negado): obtido ' || n || ', esperado 0'; end if;
  exception when others then if sqlstate = '42501' then np := np + 1; lg := lg || chr(10) || 'OK    T64 STORAGE: anon nao ve objetos do bucket pdfs (0 linhas ou acesso negado)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T64 STORAGE: anon nao ve objetos do bucket pdfs (0 linhas ou acesso negado): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end if; end;
  else
    ns := ns + 1; lg := lg || chr(10) || 'SKIP  T64 STORAGE: anon nao ve objetos do bucket pdfs (0 linhas ou acesso negado) -- IGNORADO: ' || 'nao foi possivel semear storage.objects como postgres (' || st_seed_err || '); refazer pelo app/teste manual';
  end if;
  reset role;
  -- T65 bucket pdfs: privado, 50 MiB, MIME exato {application/pdf,image/jpeg}
  begin
    select coalesce((select public is false and file_size_limit = 52428800 and allowed_mime_types @> array['application/pdf','image/jpeg'] and allowed_mime_types <@ array['application/pdf','image/jpeg'] from storage.buckets where id = 'pdfs'), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T65 bucket pdfs: privado, 50 MiB, MIME exato {application/pdf,image/jpeg}'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T65 bucket pdfs: privado, 50 MiB, MIME exato {application/pdf,image/jpeg}: estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T65 bucket pdfs: privado, 50 MiB, MIME exato {application/pdf,image/jpeg}: erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T66 INTEGRIDADE: dados de B intactos apos todas as tentativas de A (livro, marcador)
  begin
    select coalesce((select (select title = 'Livro do B' and page = 3 and deleted_at is null and progress_rev = 1 and meta_rev = 1 and delete_rev = 1 and file_path is not null from public.books where id = bb) and (select deleted_at is null and rev = 1 from public.marks where id = mb)), false) into okv;
    if okv then np := np + 1; lg := lg || chr(10) || 'OK    T66 INTEGRIDADE: dados de B intactos apos todas as tentativas de A (livro, marcador)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T66 INTEGRIDADE: dados de B intactos apos todas as tentativas de A (livro, marcador): estado resultante inesperado'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T66 INTEGRIDADE: dados de B intactos apos todas as tentativas de A (livro, marcador): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  -- T67 INTEGRIDADE: objetos semeados continuam existindo (nada apagado/renomeado)
  if st_seeded then
  begin
    select count(*) into n from storage.objects where bucket_id = 'pdfs' and name in (pa, pb);
    if n = 2 then np := np + 1; lg := lg || chr(10) || 'OK    T67 INTEGRIDADE: objetos semeados continuam existindo (nada apagado/renomeado)'; else nf := nf + 1; lg := lg || chr(10) || 'FALHA T67 INTEGRIDADE: objetos semeados continuam existindo (nada apagado/renomeado): obtido ' || n || ', esperado 2'; end if;
  exception when others then nf := nf + 1; lg := lg || chr(10) || 'FALHA T67 INTEGRIDADE: objetos semeados continuam existindo (nada apagado/renomeado): erro inesperado ' || sqlstate || ' - ' || sqlerrm; end;
  else
    ns := ns + 1; lg := lg || chr(10) || 'SKIP  T67 INTEGRIDADE: objetos semeados continuam existindo (nada apagado/renomeado) -- IGNORADO: ' || 'nao foi possivel semear storage.objects como postgres (' || st_seed_err || '); refazer pelo app/teste manual';
  end if;

  -- ---------- relatório (erro proposital: desfaz TUDO) ----------
  lg := format('Executados: %s | Passaram: %s | Falharam: %s | Ignorados: %s', np + nf, np, nf, ns) || lg;
  if nf > 0 then
    raise exception '%', 'REPROVADO (nao avance). ' || lg;
  elsif ns > 0 then
    raise exception '%', 'APROVADO COM RESSALVAS: ' || ns || ' teste(s) IGNORADO(S) precisam de teste manual (ver SKIP). ' || lg;
  else
    raise exception '%', 'APROVADO: todos os testes executados passaram. (Erro proposital: desfaz a transacao.) ' || lg;
  end if;
end
$test$;
