-- =====================================================================
-- Leitor PDF — ETAPA 2A.3 / 06: prova que a trava do 03 detecta políticas permissivas genéricas,
-- inclusive as direcionadas a PAPÉIS PERSONALIZADOS dos quais anon/authenticated são membros.
-- Rode DEPOIS do 03_storage.sql (SQL Editor, role postgres). Não precisa de usuários de teste.
-- Tudo acontece dentro de UMA transação que termina com erro proposital (rollback): políticas, papéis
-- e associações CRIADOS PELO TESTE nunca permanecem. Nada existente é apagado ou alterado.
-- ATENÇÃO: para provar a associação, o teste cria papéis NOVOS (leitor_t_papel_*) e os concede a
-- authenticated/anon DENTRO da transação revertida; nenhuma associação pré-existente é tocada.
-- Exige permissão de criar papéis (o role postgres do SQL Editor tem); sem ela, os testes de papéis
-- aparecem como IGNORADOS (nunca como aprovados).
-- O bloco "do $$ ... $$" executado em (B) e (D) é IDÊNTICO ao do 03 (tools/lint_sql.py confere).
-- =====================================================================
do $t$
declare
  extra text; abortou text := ''; rep text := ''; falhas int := 0; skips int := 0;
  papeis_ok boolean := false; papeis_err text := ''; rev_ok boolean := false; rev_err text := '';
begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'leitor_pdfs_select_own') then
    raise exception 'Rode o 03_storage.sql antes deste teste.';
  end if;

  -- (A) precondição: nenhuma política extra agora
  select string_agg(p.policyname, ', ') into extra
    from pg_policies p
   where p.schemaname = 'storage' and p.tablename = 'objects'
     and p.permissive = 'PERMISSIVE'
     and p.roles && (select array_agg(x.rolname) from (select 'public'::name as rolname union select r.rolname from pg_roles r, pg_roles c where c.rolname in ('anon', 'authenticated') and pg_has_role(c.rolname, r.oid, 'MEMBER')) x)
     and p.policyname not in ('leitor_pdfs_select_own', 'leitor_pdfs_insert_own');
  if extra is not null then raise exception 'PRECONDICAO: ja existem politicas permissivas nao autorizadas: %. Resolva-as antes (README).', extra; end if;

  -- (B) a trava real (a mesma do 03) NÃO aborta quando só existem as 2 autorizadas
  begin
    execute $x$do $$
declare extra text;
begin
  select string_agg(p.policyname || ' (' || p.cmd || ', roles=' || p.roles::text || ')', '; ' order by p.policyname) into extra
    from pg_policies p
   where p.schemaname = 'storage' and p.tablename = 'objects'
     and p.permissive = 'PERMISSIVE'
     and p.roles && (select array_agg(x.rolname) from (select 'public'::name as rolname union select r.rolname from pg_roles r, pg_roles c where c.rolname in ('anon', 'authenticated') and pg_has_role(c.rolname, r.oid, 'MEMBER')) x)
     and p.policyname not in ('leitor_pdfs_select_own', 'leitor_pdfs_insert_own');
  if extra is not null then
    raise exception 'Politicas permissivas NAO autorizadas em storage.objects (aplicaveis a public, anon, authenticated ou a papeis dos quais anon/authenticated sao membros): %. Politicas permissivas se somam (OR): qualquer uma delas pode abrir acesso ao bucket pdfs. Nada foi apagado e nenhuma associacao de papeis foi alterada. Revise manualmente (remova/ajuste as politicas ou use um projeto Supabase dedicado ao leitor) e rode de novo.', extra;
  end if;
end $$;$x$;
    rep := rep || chr(10) || 'OK    B1 a trava do 03 nao aborta com apenas as 2 politicas autorizadas';
  exception when others then
    falhas := falhas + 1; rep := rep || chr(10) || 'FALHA B1 a trava abortou sem politica extra: ' || sqlerrm;
  end;

  -- (C) variantes de política (revertidas no fim)
  create policy leitor_t1_generica      on storage.objects for select to authenticated using (bucket_id <> 'avatars');
  create policy leitor_t2_all_public    on storage.objects for all to public using (true) with check (true);
  create policy leitor_t3_insert_anon   on storage.objects for insert to anon with check (bucket_id <> 'avatars');
  create policy leitor_t4_outro_bucket  on storage.objects for select to authenticated using (bucket_id = 'avatars');
  create policy leitor_t5_misto         on storage.objects for select to authenticated, service_role using (bucket_id <> 'avatars');
  create policy leitor_t6_restritiva    on storage.objects as restrictive for select to authenticated using (bucket_id = 'pdfs');
  create policy leitor_t7_service_role  on storage.objects for select to service_role using (true);

  -- (C2) PAPÉIS PERSONALIZADOS (criados só dentro desta transação; o subbloco inteiro é desfeito se falhar)
  begin
    create role leitor_t_papel_a nologin;   -- authenticated e MEMBRO DIRETO deste papel
    create role leitor_t_papel_b nologin;   -- anon e membro INDIRETO: anon -> c -> b
    create role leitor_t_papel_c nologin;
    create role leitor_t_papel_x nologin;   -- SEM relação com anon/authenticated
    grant leitor_t_papel_a to authenticated;
    grant leitor_t_papel_b to leitor_t_papel_c;
    grant leitor_t_papel_c to anon;
    create policy leitor_t8_papel_membro       on storage.objects for select to leitor_t_papel_a using (bucket_id <> 'avatars');
    create policy leitor_t9_papel_indireto     on storage.objects for select to leitor_t_papel_b using (bucket_id <> 'avatars');
    create policy leitor_t10_papel_sem_relacao on storage.objects for select to leitor_t_papel_x using (bucket_id <> 'avatars');
    papeis_ok := true;
  exception when others then papeis_err := sqlstate || ' ' || sqlerrm;
  end;
  -- (C3) direção INVERSA: o papel é MEMBRO de authenticated (authenticated NÃO é membro dele)
  begin
    create role leitor_t_papel_y nologin;
    grant authenticated to leitor_t_papel_y;
    create policy leitor_t11_papel_filho on storage.objects for select to leitor_t_papel_y using (bucket_id <> 'avatars');
    rev_ok := true;
  exception when others then rev_err := sqlstate || ' ' || sqlerrm;
  end;

  select string_agg(p.policyname, ', ') into extra
    from pg_policies p
   where p.schemaname = 'storage' and p.tablename = 'objects'
     and p.permissive = 'PERMISSIVE'
     and p.roles && (select array_agg(x.rolname) from (select 'public'::name as rolname union select r.rolname from pg_roles r, pg_roles c where c.rolname in ('anon', 'authenticated') and pg_has_role(c.rolname, r.oid, 'MEMBER')) x)
     and p.policyname not in ('leitor_pdfs_select_own', 'leitor_pdfs_insert_own');
  -- devem ser DETECTADAS (permissivas aplicáveis a clientes, não autorizadas)
  if extra like '%leitor_t1_generica%' then rep := rep || chr(10) || 'OK    C1 detectou USING (bucket_id <> ''avatars'') to authenticated'; else falhas := falhas + 1; rep := rep || chr(10) || 'FALHA C1 detectou USING (bucket_id <> ''avatars'') to authenticated -- NAO foi detectada'; end if;
  if extra like '%leitor_t2_all_public%' then rep := rep || chr(10) || 'OK    C2 detectou FOR ALL to public using (true)'; else falhas := falhas + 1; rep := rep || chr(10) || 'FALHA C2 detectou FOR ALL to public using (true) -- NAO foi detectada'; end if;
  if extra like '%leitor_t3_insert_anon%' then rep := rep || chr(10) || 'OK    C3 detectou INSERT to anon with check (bucket_id <> ''avatars'')'; else falhas := falhas + 1; rep := rep || chr(10) || 'FALHA C3 detectou INSERT to anon with check (bucket_id <> ''avatars'') -- NAO foi detectada'; end if;
  if extra like '%leitor_t4_outro_bucket%' then rep := rep || chr(10) || 'OK    C4 detectou politica de outro bucket (conservador)'; else falhas := falhas + 1; rep := rep || chr(10) || 'FALHA C4 detectou politica de outro bucket (conservador) -- NAO foi detectada'; end if;
  if extra like '%leitor_t5_misto%' then rep := rep || chr(10) || 'OK    C5 detectou politica to authenticated, service_role'; else falhas := falhas + 1; rep := rep || chr(10) || 'FALHA C5 detectou politica to authenticated, service_role -- NAO foi detectada'; end if;
  -- NÃO devem ser detectadas (não ampliam acesso de clientes)
  if extra like '%leitor_t6_restritiva%' then falhas := falhas + 1; rep := rep || chr(10) || 'FALHA C6 ignorou politica restritiva -- foi DETECTADA indevidamente'; else rep := rep || chr(10) || 'OK    C6 ignorou politica restritiva'; end if;
  if extra like '%leitor_t7_service_role%' then falhas := falhas + 1; rep := rep || chr(10) || 'FALHA C7 ignorou politica so de service_role -- foi DETECTADA indevidamente'; else rep := rep || chr(10) || 'OK    C7 ignorou politica so de service_role'; end if;
  if extra like '%leitor_pdfs_%' then falhas := falhas + 1; rep := rep || chr(10) || 'FALHA C8 listou politica autorizada do leitor'; else rep := rep || chr(10) || 'OK    C8 nao listou as 2 politicas autorizadas'; end if;

  -- (C2) papéis personalizados
  if papeis_ok then
    if extra like '%leitor_t8_papel_membro%' then rep := rep || chr(10) || 'OK    C9 detectou politica TO papel personalizado do qual authenticated e MEMBRO DIRETO'; else falhas := falhas + 1; rep := rep || chr(10) || 'FALHA C9 detectou politica TO papel personalizado do qual authenticated e MEMBRO DIRETO -- NAO foi detectada'; end if;
    if extra like '%leitor_t9_papel_indireto%' then rep := rep || chr(10) || 'OK    C10 detectou politica TO papel do qual anon e membro INDIRETO (anon -> c -> b)'; else falhas := falhas + 1; rep := rep || chr(10) || 'FALHA C10 detectou politica TO papel do qual anon e membro INDIRETO (anon -> c -> b) -- NAO foi detectada'; end if;
    if extra like '%leitor_t10_papel_sem_relacao%' then falhas := falhas + 1; rep := rep || chr(10) || 'FALHA C11 ignorou politica TO papel SEM relacao com anon/authenticated -- foi DETECTADA indevidamente'; else rep := rep || chr(10) || 'OK    C11 ignorou politica TO papel SEM relacao com anon/authenticated'; end if;
    rep := rep || chr(10) || 'INFO  C9: authenticated -> leitor_t_papel_a: MEMBER=' || pg_has_role('authenticated', 'leitor_t_papel_a', 'MEMBER')::text || ', USAGE (herda privilegios sem SET ROLE)=' || pg_has_role('authenticated', 'leitor_t_papel_a', 'USAGE')::text || ' (a regra bloqueia nos dois casos)';
  else
    skips := skips + 3;
    rep := rep || chr(10) || 'SKIP  C9-C11 testes de papeis personalizados -- IGNORADO: nao foi possivel criar papeis/associacoes (' || papeis_err || '); refazer manualmente (README)';
  end if;
  if rev_ok then
    if extra like '%leitor_t11_papel_filho%' then falhas := falhas + 1; rep := rep || chr(10) || 'FALHA C12 ignorou politica TO papel que e MEMBRO de authenticated (direcao inversa: authenticated nao herda dele) -- foi DETECTADA indevidamente'; else rep := rep || chr(10) || 'OK    C12 ignorou politica TO papel que e MEMBRO de authenticated (direcao inversa: authenticated nao herda dele)'; end if;
  else
    skips := skips + 1;
    rep := rep || chr(10) || 'SKIP  C12 direcao inversa -- IGNORADO: nao foi possivel conceder authenticated a um papel de teste (' || rev_err || ')';
  end if;

  -- (D) a trava real (a mesma do 03) ABORTA agora e lista as politicas
  begin
    execute $x$do $$
declare extra text;
begin
  select string_agg(p.policyname || ' (' || p.cmd || ', roles=' || p.roles::text || ')', '; ' order by p.policyname) into extra
    from pg_policies p
   where p.schemaname = 'storage' and p.tablename = 'objects'
     and p.permissive = 'PERMISSIVE'
     and p.roles && (select array_agg(x.rolname) from (select 'public'::name as rolname union select r.rolname from pg_roles r, pg_roles c where c.rolname in ('anon', 'authenticated') and pg_has_role(c.rolname, r.oid, 'MEMBER')) x)
     and p.policyname not in ('leitor_pdfs_select_own', 'leitor_pdfs_insert_own');
  if extra is not null then
    raise exception 'Politicas permissivas NAO autorizadas em storage.objects (aplicaveis a public, anon, authenticated ou a papeis dos quais anon/authenticated sao membros): %. Politicas permissivas se somam (OR): qualquer uma delas pode abrir acesso ao bucket pdfs. Nada foi apagado e nenhuma associacao de papeis foi alterada. Revise manualmente (remova/ajuste as politicas ou use um projeto Supabase dedicado ao leitor) e rode de novo.', extra;
  end if;
end $$;$x$;
    falhas := falhas + 1; rep := rep || chr(10) || 'FALHA D1 a trava do 03 NAO abortou com politicas genericas presentes';
  exception when others then
    abortou := sqlerrm;
  end;
  if abortou like 'Politicas permissivas NAO autorizadas%' and abortou like '%leitor_t1_generica%' and (not papeis_ok or abortou like '%leitor_t8_papel_membro%') then
    rep := rep || chr(10) || 'OK    D1 a trava do 03 abortou e listou as politicas' || case when papeis_ok then ', inclusive a de papel personalizado' else '' end || ' (nada foi apagado)';
  elsif abortou = '' then null;
  else
    falhas := falhas + 1; rep := rep || chr(10) || 'FALHA D1 erro inesperado/lista incompleta: ' || abortou;
  end if;

  if falhas > 0 then
    raise exception '%', 'REPROVADO (' || falhas || ' falha(s), ' || skips || ' ignorado(s)). ' || rep;
  elsif skips > 0 then
    raise exception '%', 'APROVADO COM RESSALVAS: ' || skips || ' teste(s) IGNORADO(S) (veja SKIP) precisam de execucao manual. (Erro proposital: desfaz a transacao; nada de teste permanece.) ' || rep;
  else
    raise exception '%', 'APROVADO: a trava detecta politicas permissivas genericas, inclusive de papeis personalizados. (Erro proposital: desfaz a transacao; nenhuma politica, papel ou associacao de teste permanece.) ' || rep;
  end if;
end
$t$;
