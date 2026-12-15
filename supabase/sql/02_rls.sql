-- =====================================================================
-- Leitor PDF — ETAPA 2A / 02: RLS + privilégios (executar DEPOIS do 01)
-- Regra única: linha só é visível/alterável se user_id = auth.uid().
-- anon (não logado) não recebe NENHUM privilégio. Clientes NÃO podem DELETE
-- (exclusão é lógica). Mexe apenas em políticas/grants de books e marks.
-- =====================================================================
begin;

alter table public.books enable row level security;
alter table public.marks enable row level security;

-- Privilégios explícitos (obrigatórios em projetos novos: tabelas novas não são
-- expostas à Data API por padrão). Mínimo necessário: SELECT/INSERT/UPDATE.
revoke all on table public.books, public.marks from public, anon, authenticated;
grant select, insert, update on table public.books, public.marks to authenticated;

-- ---- books ----
drop policy if exists books_select_own on public.books;
create policy books_select_own on public.books for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists books_insert_own on public.books;
create policy books_insert_own on public.books for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists books_update_own on public.books;
create policy books_update_own on public.books for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- ---- marks ----
drop policy if exists marks_select_own on public.marks;
create policy marks_select_own on public.marks for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists marks_insert_own on public.marks;
create policy marks_insert_own on public.marks for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists marks_update_own on public.marks;
create policy marks_update_own on public.marks for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Trava: políticas PERMISSIVAS se somam (OR). Se existir qualquer política extra em
-- books/marks (criada à mão, por outro script, etc.), ela pode abrir acesso a dados
-- de outros usuários. Em vez de apagar algo, ABORTA e mostra quais são (a transação inteira é revertida).
do $$
declare extra text;
begin
  select string_agg(tablename || '.' || policyname, ', ') into extra
    from pg_policies
   where schemaname = 'public' and tablename in ('books', 'marks')
     and policyname not in ('books_select_own','books_insert_own','books_update_own',
                            'marks_select_own','marks_insert_own','marks_update_own');
  if extra is not null then
    raise exception 'Politicas extras em books/marks podem ampliar o acesso: %. Revise-as manualmente (nada foi apagado) e rode de novo.', extra;
  end if;
end $$;

commit;
