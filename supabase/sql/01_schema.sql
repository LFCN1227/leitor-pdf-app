-- =====================================================================
-- Leitor PDF — ETAPA 2A.1 / 01: tabelas, índices, triggers (v2)
-- Execute no Supabase (SQL Editor). Sem DROP TABLE/DELETE/TRUNCATE. Idempotente.
--
-- Modelo de concorrência (offline-first, SEM confiar no relógio do aparelho):
--   * Cada grupo de campos tem uma REVISÃO controlada pelo servidor:
--       books.progress_rev  -> page, pct
--       books.meta_rev      -> title
--       books.delete_rev    -> deleted_at (exclusão lógica / reativação)
--       marks.rev           -> deleted_at do marcador
--   * Para ALTERAR um grupo, o cliente informa a revisão que ele LEU
--     (books.base_revs jsonb {"progress":n,"meta":n,"delete":n} / marks.base_rev).
--       - sem base  -> erro PT428 (REV_REQUIRED:<grupo>)
--       - base != revisão atual -> erro PT409 (CONFLICT:<grupo>), nada é gravado
--       - base == revisão atual -> grava e o SERVIDOR incrementa a revisão
--     Regravar o mesmo valor (retry) não é mudança: não exige base nem incrementa.
--   * Relógios do aparelho (progress_at, client_updated_at, last_opened_at) são
--     apenas INFORMATIVOS. Quem decide conflito é a revisão. Ver docs/.
--   * server_updated_at = relógio do servidor: cursor de "o que mudou".
-- =====================================================================
begin;

create table if not exists public.books (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                uuid        not null,                       -- IndexedDB: books.id
  title             text        not null check (char_length(title) between 1 and 500),   -- title        [META]
  name              text        check (name is null or char_length(name) <= 500),        -- name         [WRITE-ONCE]
  size_bytes        bigint      check (size_bytes is null or size_bytes >= 0),           -- size         [WRITE-ONCE]
  pages             integer     not null default 0 check (pages >= 0),                   -- pages        [WRITE-ONCE: 0 -> n]
  page              integer     not null default 1 check (page >= 1),                    -- page         [PROGRESSO]
  pct               smallint    not null default 0 check (pct between 0 and 100),        -- pct          [PROGRESSO]
  sha256            text        check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),     -- sha256       [WRITE-ONCE]
  file_path         text,                                       -- Storage "<user_id>/<id>.pdf"  [WRITE-ONCE]
  cover_path        text,                                       -- Storage "<user_id>/<id>.jpg"  [WRITE-ONCE]
  added_at          timestamptz not null default now(),         -- added        [IMUTÁVEL]
  last_opened_at    timestamptz,                                -- last         [INFORMATIVO: só avança (máximo)]
  progress_at       timestamptz not null default timestamptz 'epoch',  -- progressAt   [INFORMATIVO: hora do aparelho]
  client_updated_at timestamptz not null default now(),         -- updatedAt    [INFORMATIVO: hora do aparelho]
  deleted_at        timestamptz,                                -- deletedAt    [EXCLUSÃO LÓGICA]
  progress_rev      bigint      not null default 1,             -- [SERVIDOR]
  meta_rev          bigint      not null default 1,             -- [SERVIDOR]
  delete_rev        bigint      not null default 1,             -- [SERVIDOR]
  base_revs         jsonb,                                      -- [ENTRADA TRANSITÓRIA: sempre NULL em repouso]
  server_updated_at timestamptz not null default now(),         -- [SERVIDOR] cursor de sincronização
  -- syncPending NÃO existe aqui: é estado local do aparelho.
  primary key (user_id, id),
  constraint books_sha_per_user_uq unique (user_id, sha256),
  constraint books_file_path_chk  check (file_path  is null or file_path  = user_id::text || '/' || id::text || '.pdf'),
  constraint books_cover_path_chk check (cover_path is null or cover_path = user_id::text || '/' || id::text || '.jpg')
);

create table if not exists public.marks (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                uuid        not null,                       -- IndexedDB: marks.id
  book_id           uuid        not null,                       -- bookId          [IMUTÁVEL]
  page              integer     not null check (page >= 1),     -- page            [IMUTÁVEL]
  created_at        timestamptz not null default now(),         -- created         [IMUTÁVEL]
  client_updated_at timestamptz not null default now(),         -- updatedAt       [INFORMATIVO]
  deleted_at        timestamptz,                                -- deletedAt       [EXCLUSÃO LÓGICA]
  rev               bigint      not null default 1,             -- [SERVIDOR]
  base_rev          bigint,                                     -- [ENTRADA TRANSITÓRIA]
  server_updated_at timestamptz not null default now(),
  primary key (user_id, id),
  constraint marks_book_fk foreign key (user_id, book_id) references public.books (user_id, id) on delete cascade
);

-- Reexecução em projeto que já rodou a versão 2A original: só acrescenta as colunas novas.
alter table public.books add column if not exists progress_rev bigint not null default 1;
alter table public.books add column if not exists meta_rev     bigint not null default 1;
alter table public.books add column if not exists delete_rev   bigint not null default 1;
alter table public.books add column if not exists base_revs    jsonb;
alter table public.marks add column if not exists rev          bigint not null default 1;
alter table public.marks add column if not exists base_rev     bigint;

create unique index if not exists marks_live_page_uq on public.marks (user_id, book_id, page) where deleted_at is null;
create index if not exists marks_book_idx on public.marks (user_id, book_id);
create index if not exists books_pull_idx on public.books (user_id, server_updated_at);
create index if not exists marks_pull_idx on public.marks (user_id, server_updated_at);

-- ---------------------------------------------------------------------
-- Guarda de livros (SECURITY INVOKER, search_path vazio)
-- ---------------------------------------------------------------------
create or replace function public.leitor_books_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
  b jsonb := new.base_revs;
  bad text := '';
  ch_progress boolean;
  ch_meta boolean;
  ch_delete boolean;
begin
  if tg_op = 'INSERT' then
    new.progress_rev := 1; new.meta_rev := 1; new.delete_rev := 1;
    new.base_revs := null;
    new.server_updated_at := clock_timestamp();
    return new;
  end if;

  -- (1) IMUTÁVEIS
  if new.user_id  is distinct from old.user_id  then bad := bad || ' user_id';  end if;
  if new.id       is distinct from old.id       then bad := bad || ' id';       end if;
  if new.added_at is distinct from old.added_at then bad := bad || ' added_at'; end if;
  -- (2) WRITE-ONCE: NULL (ou 0 em pages) -> valor é permitido; depois de definido não muda mais
  if old.name       is not null and new.name       is distinct from old.name       then bad := bad || ' name';       end if;
  if old.size_bytes is not null and new.size_bytes is distinct from old.size_bytes then bad := bad || ' size_bytes'; end if;
  if old.sha256     is not null and new.sha256     is distinct from old.sha256     then bad := bad || ' sha256';     end if;
  if old.file_path  is not null and new.file_path  is distinct from old.file_path  then bad := bad || ' file_path';  end if;
  if old.cover_path is not null and new.cover_path is distinct from old.cover_path then bad := bad || ' cover_path'; end if;
  if old.pages <> 0 and new.pages is distinct from old.pages then bad := bad || ' pages'; end if;
  if bad <> '' then
    raise exception 'books: campos imutaveis/write-once alterados:%', bad using errcode = 'check_violation';
  end if;

  -- (3) CONTROLADOS PELO SERVIDOR: valores enviados pelo cliente são descartados
  new.progress_rev := old.progress_rev;
  new.meta_rev     := old.meta_rev;
  new.delete_rev   := old.delete_rev;

  -- (4) INFORMATIVO: último acesso só avança (máximo; NULLs ignorados)
  new.last_opened_at := greatest(old.last_opened_at, new.last_opened_at);

  ch_progress := new.page  is distinct from old.page  or new.pct is distinct from old.pct;
  ch_meta     := new.title is distinct from old.title;
  ch_delete   := new.deleted_at is distinct from old.deleted_at;

  if (ch_progress or ch_meta or ch_delete) and b is not null and jsonb_typeof(b) <> 'object' then
    raise exception 'books: base_revs deve ser um objeto JSON' using errcode = 'check_violation';
  end if;

  -- (5) PROGRESSO
  if ch_progress then
    if b is null or b ->> 'progress' is null then
      raise exception 'REV_REQUIRED:progress' using errcode = 'PT428', detail = format('current_rev=%s', old.progress_rev);
    elsif (b ->> 'progress')::bigint <> old.progress_rev then
      raise exception 'CONFLICT:progress' using errcode = 'PT409', detail = format('current_rev=%s', old.progress_rev);
    end if;
    new.progress_rev := old.progress_rev + 1;
  else
    new.progress_at := old.progress_at;       -- hora do aparelho só acompanha mudança real de página
  end if;

  -- (6) METADADOS (título)
  if ch_meta then
    if b is null or b ->> 'meta' is null then
      raise exception 'REV_REQUIRED:meta' using errcode = 'PT428', detail = format('current_rev=%s', old.meta_rev);
    elsif (b ->> 'meta')::bigint <> old.meta_rev then
      raise exception 'CONFLICT:meta' using errcode = 'PT409', detail = format('current_rev=%s', old.meta_rev);
    end if;
    new.meta_rev := old.meta_rev + 1;
  end if;

  -- (7) EXCLUSÃO LÓGICA / REATIVAÇÃO
  if ch_delete then
    if b is null or b ->> 'delete' is null then
      raise exception 'REV_REQUIRED:delete' using errcode = 'PT428', detail = format('current_rev=%s', old.delete_rev);
    elsif (b ->> 'delete')::bigint <> old.delete_rev then
      raise exception 'CONFLICT:delete' using errcode = 'PT409', detail = format('current_rev=%s', old.delete_rev);
    end if;
    new.delete_rev := old.delete_rev + 1;
  end if;

  if not (ch_meta or ch_delete) then
    new.client_updated_at := old.client_updated_at;
  end if;

  new.base_revs := null;
  new.server_updated_at := clock_timestamp();
  return new;
end $$;

-- ---------------------------------------------------------------------
-- Guarda de marcadores
-- ---------------------------------------------------------------------
create or replace function public.leitor_marks_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
  bad text := '';
begin
  if tg_op = 'INSERT' then
    new.rev := 1; new.base_rev := null;
    new.server_updated_at := clock_timestamp();
    return new;
  end if;

  if new.user_id    is distinct from old.user_id    then bad := bad || ' user_id';    end if;
  if new.id         is distinct from old.id         then bad := bad || ' id';         end if;
  if new.book_id    is distinct from old.book_id    then bad := bad || ' book_id';    end if;
  if new.page       is distinct from old.page       then bad := bad || ' page';       end if;
  if new.created_at is distinct from old.created_at then bad := bad || ' created_at'; end if;
  if bad <> '' then
    raise exception 'marks: campos imutaveis alterados:%', bad using errcode = 'check_violation';
  end if;

  new.rev := old.rev;                          -- controlado pelo servidor
  if new.deleted_at is distinct from old.deleted_at then
    if new.base_rev is null then
      raise exception 'REV_REQUIRED:mark' using errcode = 'PT428', detail = format('current_rev=%s', old.rev);
    elsif new.base_rev <> old.rev then
      raise exception 'CONFLICT:mark' using errcode = 'PT409', detail = format('current_rev=%s', old.rev);
    end if;
    new.rev := old.rev + 1;
  else
    new.client_updated_at := old.client_updated_at;
  end if;

  new.base_rev := null;
  new.server_updated_at := clock_timestamp();
  return new;
end $$;

drop trigger if exists leitor_books_guard on public.books;
create trigger leitor_books_guard before insert or update on public.books
  for each row execute function public.leitor_books_guard();
drop trigger if exists leitor_marks_guard on public.marks;
create trigger leitor_marks_guard before insert or update on public.marks
  for each row execute function public.leitor_marks_guard();

comment on table public.books is 'Leitor PDF: biblioteca por usuário. Concorrência por revisões do servidor (progress_rev/meta_rev/delete_rev). Exclusão lógica; sem DELETE para clientes.';
comment on table public.marks is 'Leitor PDF: marcadores por usuário. Concorrência por rev. Exclusão lógica.';
comment on column public.books.progress_at is 'Informativo (hora do aparelho). Não decide conflitos.';
comment on column public.books.client_updated_at is 'Informativo (hora do aparelho). Não decide conflitos.';
comment on column public.books.base_revs is 'Entrada transitória: revisões lidas pelo cliente. O trigger a zera.';
comment on column public.marks.base_rev is 'Entrada transitória: revisão lida pelo cliente. O trigger a zera.';

commit;
