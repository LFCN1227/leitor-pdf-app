-- Somente leitura. Esperado:
--  (1) RLS = true em books e marks; (2) exatamente 6 políticas em public (3 por tabela) + 2 leitor_pdfs_*;
--  (3) grants: anon NENHUM; authenticated só SELECT/INSERT/UPDATE; (4) bucket pdfs: public=false, 52428800, {application/pdf,image/jpeg};
--  (5) 2 triggers em books/marks; (6a) e (6b) SEM linhas ("políticas extras"); (6c) sem papéis personalizados inesperados; (6d) mostra tudo, com as colunas autorizada/aplicavel_a_clientes.
select tablename, rowsecurity from pg_tables where schemaname = 'public' and tablename in ('books','marks');
select schemaname, tablename, policyname, cmd, roles, qual, with_check from pg_policies
 where (schemaname = 'public' and tablename in ('books','marks')) or (schemaname = 'storage' and policyname like 'leitor_pdfs_%') order by 1, 2, 3;
select grantee, table_name, privilege_type from information_schema.role_table_grants
 where table_schema = 'public' and table_name in ('books','marks') and grantee in ('anon','authenticated','public') order by 1, 2, 3;
select id, name, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'pdfs';
select event_object_table, trigger_name, action_timing, event_manipulation from information_schema.triggers
 where trigger_schema = 'public' and event_object_table in ('books','marks') order by 1, 2;
-- (6a) políticas EXTRAS em public.books/marks (devem vir VAZIAS): qualquer uma fora das 6 do leitor.
select schemaname, tablename, policyname, cmd, roles
  from pg_policies
 where schemaname = 'public' and tablename in ('books','marks')
   and policyname not in ('books_select_own','books_insert_own','books_update_own','marks_select_own','marks_insert_own','marks_update_own');
-- (6b) políticas EXTRAS em storage.objects (devem vir VAZIAS). Mesma regra do 03, com PAPÉIS EXPANDIDOS:
--      permissivas aplicáveis a PUBLIC ou a qualquer papel do qual anon/authenticated seja membro (direto ou indireto).
select p.schemaname, p.tablename, p.policyname, p.cmd, p.roles, p.qual, p.with_check
  from pg_policies p
   where p.schemaname = 'storage' and p.tablename = 'objects'
     and p.permissive = 'PERMISSIVE'
     and p.roles && (select array_agg(x.rolname) from (select 'public'::name as rolname union select r.rolname from pg_roles r, pg_roles c where c.rolname in ('anon', 'authenticated') and pg_has_role(c.rolname, r.oid, 'MEMBER')) x)
     and p.policyname not in ('leitor_pdfs_select_own', 'leitor_pdfs_insert_own');
-- (6c) papéis que tornam uma política "aplicável a clientes" (public + papéis dos quais anon/authenticated são membros).
--      Conferir se há papéis personalizados inesperados aqui.
select x.rolname from (select 'public'::name as rolname union select r.rolname from pg_roles r, pg_roles c where c.rolname in ('anon', 'authenticated') and pg_has_role(c.rolname, r.oid, 'MEMBER')) x order by 1;
-- (6d) diagnóstico: TODAS as políticas de storage.objects, se são autorizadas e se são aplicáveis a clientes (regra expandida)
select p.policyname, p.cmd, p.permissive, p.roles,
       (p.policyname in ('leitor_pdfs_select_own', 'leitor_pdfs_insert_own')) as autorizada,
       (p.roles && (select array_agg(x.rolname) from (select 'public'::name as rolname union select r.rolname from pg_roles r, pg_roles c where c.rolname in ('anon', 'authenticated') and pg_has_role(c.rolname, r.oid, 'MEMBER')) x)) as aplicavel_a_clientes
  from pg_policies p where p.schemaname = 'storage' and p.tablename = 'objects' order by p.policyname;
-- colunas de controle de versão presentes?
select table_name, column_name from information_schema.columns where table_schema = 'public' and table_name in ('books','marks')
   and column_name in ('progress_rev','meta_rev','delete_rev','base_revs','rev','base_rev','server_updated_at') order by 1, 2;
