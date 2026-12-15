-- =====================================================================
-- Leitor PDF — ETAPA 2A.1 / 03: bucket privado + políticas do Storage (v2)
-- Layout:  pdfs/<user_id>/<book_id>.pdf   e   pdfs/<user_id>/<book_id>.jpg
-- Cliente só LÊ e CRIA na própria pasta. Sem UPDATE e sem DELETE.
-- Todo o script é uma transação: qualquer incompatibilidade ABORTA e reverte tudo.
-- Nada é tornado público, nada é ampliado, nenhum bucket existente é alterado e NENHUMA política
-- existente é apagada: se houver política permissiva não autorizada, o script ABORTA e a lista.
-- =====================================================================
begin;

-- (1) cria o bucket SOMENTE se não existir
do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pdfs') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('pdfs', 'pdfs', false, 52428800, array['application/pdf', 'image/jpeg']);   -- 50 MiB
  end if;
end $$;

-- (2) valida a configuração do bucket (novo OU preexistente); incompatível => erro claro
do $$
declare
  b record;
  problemas text := '';
begin
  select * into b from storage.buckets where id = 'pdfs';
  if not found then raise exception 'Bucket pdfs não existe após a criação.'; end if;
  if b.name is distinct from 'pdfs' then problemas := problemas || ' [name=' || coalesce(b.name, 'NULL') || ', esperado pdfs]'; end if;
  if b.public is distinct from false then problemas := problemas || ' [PUBLICO ou indefinido, esperado privado]'; end if;
  if b.file_size_limit is distinct from 52428800 then problemas := problemas || ' [file_size_limit=' || coalesce(b.file_size_limit::text, 'NULL') || ', esperado 52428800 (50 MiB)]'; end if;
  if b.allowed_mime_types is null
     or not (b.allowed_mime_types @> array['application/pdf', 'image/jpeg']
             and b.allowed_mime_types <@ array['application/pdf', 'image/jpeg']) then
    problemas := problemas || ' [allowed_mime_types=' || coalesce(b.allowed_mime_types::text, 'NULL') || ', esperado exatamente {application/pdf,image/jpeg}]';
  end if;
  if problemas <> '' then
    raise exception 'Bucket "pdfs" com configuracao incompativel:%. Nada foi alterado automaticamente. Corrija em Storage > pdfs > Edit bucket (ou, se estiver vazio, remova-o) e rode de novo.', problemas;
  end if;
  if not (select relrowsecurity from pg_class where oid = 'storage.objects'::regclass) then
    raise exception 'RLS está DESLIGADO em storage.objects. Ative-o antes de continuar (nao e feito automaticamente).';
  end if;
end $$;

-- (3) REGRA DE POLÍTICAS (conservadora, sem heurística de texto):
--     Políticas PERMISSIVAS se somam (OR). As ÚNICAS permitidas em storage.objects aplicáveis a clientes
--     são as 2 do leitor (leitor_pdfs_select_own e leitor_pdfs_insert_own).
--     "Aplicável a clientes" = o papel-alvo da política é PUBLIC **ou qualquer papel do qual anon ou
--     authenticated seja MEMBRO, direta ou indiretamente** (pg_has_role(cliente, papel, 'MEMBER')).
--     Isso cobre papéis personalizados e também os que só se alcançam via SET ROLE (anon/authenticated são
--     NOINHERIT no Supabase, então checar só herança deixaria passar). Comparar nomes não basta.
--     Nenhuma associação de papéis é criada, alterada ou revogada por este script.
--     Qualquer outra política permissiva (inclusive 'using (bucket_id <> ''avatars'')', 'using (true)' ou de outro
--     bucket) é incompatível: aborta e lista, sem apagar nada. Restritivas e políticas só de papéis sem relação
--     com os clientes (ex.: service_role) não ampliam o acesso e são ignoradas.
do $$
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
end $$;

-- (4) políticas autorizadas (somente SELECT e INSERT; recriadas de forma idempotente)
drop policy if exists leitor_pdfs_select_own on storage.objects;
create policy leitor_pdfs_select_own on storage.objects for select to authenticated
  using (bucket_id = 'pdfs' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists leitor_pdfs_insert_own on storage.objects;
create policy leitor_pdfs_insert_own on storage.objects for insert to authenticated
  with check (
    bucket_id = 'pdfs'
    and name ~ ('^' || (select auth.uid())::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg)$')
  );

-- (5) confirma que as 2 autorizadas existem exatamente como esperado (comando e papel)
do $$
declare ok_count int;
begin
  select count(*) into ok_count from pg_policies
   where schemaname = 'storage' and tablename = 'objects' and permissive = 'PERMISSIVE'
     and roles = array['authenticated']::name[]
     and ((policyname = 'leitor_pdfs_select_own' and cmd = 'SELECT') or (policyname = 'leitor_pdfs_insert_own' and cmd = 'INSERT'));
  if ok_count <> 2 then
    raise exception 'As 2 politicas autorizadas (leitor_pdfs_select_own SELECT e leitor_pdfs_insert_own INSERT, to authenticated) nao ficaram como esperado (encontradas: %).', ok_count;
  end if;
end $$;

commit;
