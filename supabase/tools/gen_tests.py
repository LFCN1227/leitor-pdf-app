"""Gera sql/04_testes_seguranca.sql (evita erros de digitação nos blocos repetitivos). Uso: python3 tools/gen_tests.py"""
import re, os
tid=[0]
def nid(): tid[0]+=1; return f"T{tid[0]:02d}"
def q(s): return s.replace("'","''")
PASS="np := np + 1; lg := lg || chr(10) || 'OK    {ID} {D}';"
FAILX="nf := nf + 1; lg := lg || chr(10) || 'FALHA {ID} {D}: erro inesperado ' || sqlstate || ' - ' || sqlerrm;"
def wrap(desc,body,cond=None,reason_sql=None):
    i=nid(); d=q(desc); b=body.replace("{ID}",i).replace("{D}",d)
    s=f"  -- {i} {desc}\n"
    if cond:
        return s+f"  if {cond} then\n{b}\n  else\n    ns := ns + 1; lg := lg || chr(10) || 'SKIP  {i} {d} -- IGNORADO: ' || {reason_sql};\n  end if;\n"
    return s+b+"\n"
def err(desc,stmt,states,msg=None,cond=None,reason_sql=None):
    c=f" and sqlerrm ilike '%{msg}%'" if msg else ""
    arr=",".join("'"+x+"'" for x in states)
    body=f"""  begin
    {stmt};
    nf := nf + 1; lg := lg || chr(10) || 'FALHA {{ID}} {{D}}: a operacao foi ACEITA';
  exception when others then
    if sqlstate = any (array[{arr}]){c} then {PASS}
    else {FAILX} end if;
  end;"""
    return wrap(desc,body,cond,reason_sql)
def okchk(desc,stmt=None,expr=None,cond=None,reason_sql=None,flag=None):
    s1=f"    {stmt};\n" if stmt else ""
    s2=f"    select coalesce(({expr}), false) into okv;\n    if okv then {PASS}{' '+flag+' := true;' if flag else ''} else nf := nf + 1; lg := lg || chr(10) || 'FALHA {{ID}} {{D}}: estado resultante inesperado'; end if;\n" if expr else f"    {PASS}{' '+flag+' := true;' if flag else ''}\n"
    body=f"  begin\n{s1}{s2}  exception when others then {FAILX} end;"
    return wrap(desc,body,cond,reason_sql)
def cnt(desc,query,exp,cond=None,reason_sql=None,allow_denied=False):
    den=f" if sqlstate = '42501' then {PASS} else {FAILX} end if;" if allow_denied else f" {FAILX}"
    body=f"""  begin
    {query};
    if n = {exp} then {PASS} else nf := nf + 1; lg := lg || chr(10) || 'FALHA {{ID}} {{D}}: obtido ' || n || ', esperado {exp}'; end if;
  exception when others then{den} end;"""
    return wrap(desc,body,cond,reason_sql)
def rows0(desc,stmt,allow_denied=False,cond=None,reason_sql=None):
    den=" elsif sqlstate = '42501' then "+PASS if allow_denied else ""
    body=f"""  begin
    {stmt}; get diagnostics n = row_count;
    if n = 0 then {PASS} else nf := nf + 1; lg := lg || chr(10) || 'FALHA {{ID}} {{D}}: ' || n || ' linha(s) alterada(s)'; end if;
  exception when others then
    if false then null;{den}
    else {FAILX} end if;
  end;"""
    return wrap(desc,body,cond,reason_sql)
A="  reset role;\n  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);\n  set local role authenticated;\n"
B="  reset role;\n  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);\n  set local role authenticated;\n"
ANON="  reset role;\n  perform set_config('request.jwt.claims', '', true);\n  set local role anon;\n"
PG="  reset role;\n"
RLS="row-level security"; BK="auth_dummy"
o=[]
o.append("""-- =====================================================================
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
""")
o.append(A)
o.append("""  -- CONTROLES (se falharem, a execução é inválida e ABORTA: nada seria comprovado)
  select (auth.uid() = ua) into okv;
  if okv is not true then raise exception 'CONTROLE C0 FALHOU: auth.uid() nao refletiu o usuario A. Execucao invalida.'; end if;
  select count(*) into n from public.books where id = ba;
  if n <> 1 then raise exception 'CONTROLE C1 FALHOU: A nao enxerga o proprio livro (RLS escondendo tudo?). Execucao invalida.'; end if;

""")
# --- isolamento
o.append(cnt("A nao ve livros de outros usuarios (existem dados de B)","select count(*) into n from public.books where user_id <> ua",0))
o.append(cnt("A nao le o livro de B nem pelo id","select count(*) into n from public.books where id = bb",0))
o.append(cnt("A nao le marcador de B","select count(*) into n from public.marks where id = mb",0))
o.append(err("A nao insere livro em nome de B (RLS)","insert into public.books (user_id, id, title) values (ub, gen_random_uuid(), 'invasao')",["42501"],RLS))
o.append(err("A nao insere marcador em nome de B (RLS)","insert into public.marks (user_id, id, book_id, page) values (ub, gen_random_uuid(), bb, 9)",["42501"],RLS))
o.append(rows0("A nao altera livro de B (0 linhas)","update public.books set title = 'hack' where id = bb"))
o.append(rows0("A nao altera marcador de B (0 linhas)","update public.marks set deleted_at = now(), base_rev = 1 where id = mb"))
o.append(err("A nao transfere o proprio livro para B (user_id imutavel/RLS)","update public.books set user_id = ub where id = ba",["23514","42501"]))
o.append(err("FK composta: marcador de A nao aponta para livro de B","insert into public.marks (user_id, id, book_id, page) values (ua, gen_random_uuid(), bb, 1)",["23503"]))
o.append(okchk("clientes nao possuem privilegio DELETE em books/marks",None,"select not has_table_privilege('authenticated','public.books','DELETE') and not has_table_privilege('authenticated','public.marks','DELETE')"))
o.append(err("DELETE em books negado (permission denied)","delete from public.books where id = ba",["42501"],"permission denied"))
o.append(okchk("sha256 e unico POR usuario: A pode ter o mesmo sha de B",
  "insert into public.books (user_id, id, title, sha256) values (ua, gen_random_uuid(), 'mesmo PDF do B', sha_x)",None))
o.append(err("mesmo usuario nao duplica sha256","insert into public.books (user_id, id, title, sha256) values (ua, gen_random_uuid(), 'dup', repeat('d', 64))",["23505"]))
o.append(okchk("server_updated_at e sempre do servidor (valor do cliente descartado)",
  "update public.books set server_updated_at = timestamptz '2000-01-01', last_opened_at = now() where id = ba",
  "select server_updated_at > now() - interval '5 minutes' from public.books where id = ba"))
# --- imutaveis / write-once
o.append(err("sha256 imutavel depois de definido","update public.books set sha256 = repeat('c', 64) where id = ba",["23514"]))
o.append(err("name e write-once","update public.books set name = 'outro.pdf' where id = ba",["23514"]))
o.append(err("size_bytes e write-once","update public.books set size_bytes = 1 where id = ba",["23514"]))
o.append(err("pages e write-once (valor ja definido)","update public.books set pages = 99 where id = ba",["23514"]))
o.append(err("added_at e imutavel","update public.books set added_at = now() - interval '1 year' where id = ba",["23514"]))
o.append(err("file_path de outra pasta e rejeitado","update public.books set file_path = ub::text || '/' || bb::text || '.pdf' where id = ba",["23514"]))
o.append(okchk("file_path NULL -> caminho canonico do proprio usuario e aceito","update public.books set file_path = ua::text || '/' || ba::text || '.pdf' where id = ba","select file_path is not null from public.books where id = ba"))
o.append(err("file_path e write-once (nao volta a NULL)","update public.books set file_path = null where id = ba",["23514"]))
# --- progresso
o.append(okchk("PROGRESSO: atualizar com base correta incrementa progress_rev (1->2)",
  "update public.books set page = 6, pct = 50, base_revs = '{\"progress\":1}' where id = ba",
  "select page = 6 and progress_rev = 2 and meta_rev = 1 and delete_rev = 1 and base_revs is null from public.books where id = ba"))
o.append(err("PROGRESSO: sem base_revs -> PT428 (REV_REQUIRED)","update public.books set page = 8, pct = 66 where id = ba",["PT428"],"REV_REQUIRED:progress"))
o.append(err("PROGRESSO: base antiga -> PT409 (CONFLICT), nada e gravado","update public.books set page = 8, pct = 66, base_revs = '{\"progress\":1}' where id = ba",["PT409"],"CONFLICT:progress"))
o.append(okchk("PROGRESSO: apos o conflito o estado continua intacto (page=6, rev=2)",None,"select page = 6 and progress_rev = 2 from public.books where id = ba"))
o.append(okchk("PROGRESSO: cliente nao forja revisoes (progress_rev=99 ignorado; rev=3)",
  "update public.books set page = 7, pct = 58, progress_rev = 99, meta_rev = 99, delete_rev = 99, base_revs = '{\"progress\":2}' where id = ba",
  "select page = 7 and progress_rev = 3 and meta_rev = 1 and delete_rev = 1 from public.books where id = ba"))
o.append(okchk("PROGRESSO: retry idempotente (mesmo valor, base velha) e aceito sem incrementar",
  "update public.books set page = 7, pct = 58, base_revs = '{\"progress\":1}' where id = ba",
  "select page = 7 and progress_rev = 3 from public.books where id = ba"))
o.append(okchk("progress_at do aparelho nao muda sem mudanca real de pagina (informativo)",
  "update public.books set progress_at = now() + interval '10 years' where id = ba",
  "select progress_at < now() + interval '1 hour' from public.books where id = ba"))
o.append(err("base_revs que nao e objeto JSON e rejeitado","update public.books set page = 9, pct = 75, base_revs = '[1]' where id = ba",["23514"]))
o.append(okchk("last_opened_at so avanca (valor mais antigo nao regride)",
  "update public.books set last_opened_at = now() where id = ba; update public.books set last_opened_at = now() - interval '1 day' where id = ba",
  "select last_opened_at > now() - interval '1 hour' from public.books where id = ba"))
# --- metadados
o.append(okchk("METADADOS: renomear com base correta (meta_rev 1->2) sem afetar progresso",
  "update public.books set title = 'Titulo novo', base_revs = '{\"meta\":1}' where id = ba",
  "select title = 'Titulo novo' and meta_rev = 2 and progress_rev = 3 and delete_rev = 1 from public.books where id = ba"))
o.append(err("METADADOS: base antiga -> PT409","update public.books set title = 'Outro titulo', base_revs = '{\"meta\":1}' where id = ba",["PT409"],"CONFLICT:meta"))
o.append(err("METADADOS: sem base -> PT428","update public.books set title = 'Sem base' where id = ba",["PT428"],"REV_REQUIRED:meta"))
o.append(okchk("METADADOS: titulo preservado apos conflito",None,"select title = 'Titulo novo' and meta_rev = 2 from public.books where id = ba"))
# --- exclusao logica
o.append(okchk("EXCLUSAO: excluir com base correta (delete_rev 1->2), sem tocar progresso/metadados",
  "update public.books set deleted_at = now(), base_revs = '{\"delete\":1}' where id = ba",
  "select deleted_at is not null and delete_rev = 2 and meta_rev = 2 and progress_rev = 3 from public.books where id = ba"))
o.append(err("EXCLUSAO: reativar com base antiga -> PT409","update public.books set deleted_at = null, base_revs = '{\"delete\":1}' where id = ba",["PT409"],"CONFLICT:delete"))
o.append(okchk("EXCLUSAO: livro continua excluido apos a tentativa antiga",None,"select deleted_at is not null and delete_rev = 2 from public.books where id = ba"))
o.append(okchk("EXCLUSAO: reativar com base correta (delete_rev 2->3)",
  "update public.books set deleted_at = null, base_revs = '{\"delete\":2}' where id = ba",
  "select deleted_at is null and delete_rev = 3 from public.books where id = ba"))
o.append(okchk("GRUPOS: titulo + pagina juntos exigem as duas bases corretas (meta 2->3, progresso 3->4)",
  "update public.books set title = 'Combinado', page = 8, pct = 66, base_revs = '{\"meta\":2,\"progress\":3}' where id = ba",
  "select title = 'Combinado' and meta_rev = 3 and progress_rev = 4 from public.books where id = ba"))
o.append(err("GRUPOS: base de apenas um grupo -> PT428 e NADA e aplicado","update public.books set title = 'x2', page = 9, pct = 75, base_revs = '{\"meta\":3}' where id = ba",["PT428"],"REV_REQUIRED:progress"))
o.append(okchk("GRUPOS: apos o erro parcial nada mudou (titulo Combinado, progress_rev 4)",None,"select title = 'Combinado' and page = 8 and progress_rev = 4 and meta_rev = 3 from public.books where id = ba"))
# --- marcadores
o.append(err("MARCADOR: created_at imutavel","update public.marks set created_at = now() - interval '1 year' where id = m1",["23514"]))
o.append(err("MARCADOR: page imutavel","update public.marks set page = 3 where id = m1",["23514"]))
o.append(err("MARCADOR: excluir sem base_rev -> PT428","update public.marks set deleted_at = now() where id = m1",["PT428"],"REV_REQUIRED:mark"))
o.append(okchk("MARCADOR: excluir com base correta (rev 1->2)","update public.marks set deleted_at = now(), base_rev = 1 where id = m1","select deleted_at is not null and rev = 2 and base_rev is null from public.marks where id = m1"))
o.append(err("MARCADOR: atualizacao antiga NAO reativa marcador ja excluido (PT409)","update public.marks set deleted_at = null, base_rev = 1 where id = m1",["PT409"],"CONFLICT:mark"))
o.append(okchk("MARCADOR: continua excluido (rev 2) apos a tentativa antiga",None,"select deleted_at is not null and rev = 2 from public.marks where id = m1"))
o.append(okchk("MARCADOR: reativar com base correta (rev 2->3), created_at preservado","update public.marks set deleted_at = null, base_rev = 2 where id = m1","select deleted_at is null and rev = 3 from public.marks where id = m1"))
o.append(err("MARCADOR: no maximo 1 ativo por pagina","insert into public.marks (user_id, id, book_id, page) values (ua, gen_random_uuid(), ba, 7)",["23505"]))
# --- storage
SK="st_seeded"; SKR="'nao foi possivel semear storage.objects como postgres (' || st_seed_err || '); refazer pelo app/teste manual'"
o.append(cnt("STORAGE: A nao ve objetos da pasta de B (existem objetos de B)","select count(*) into n from storage.objects where bucket_id = 'pdfs' and name like ub::text || '/%'",0,SK,SKR))
o.append(cnt("STORAGE: A ve o proprio objeto (controle positivo)","select count(*) into n from storage.objects where bucket_id = 'pdfs' and name = pa",1,SK,SKR))
o.append(okchk("STORAGE: A cria objeto valido na propria pasta (controle positivo)",
  "insert into storage.objects (bucket_id, name) values ('pdfs', ua::text || '/' || gen_random_uuid()::text || '.pdf')",None,flag="st_ctrl"))
CT="st_ctrl"; CTR="'controle positivo (insert valido na propria pasta) nao passou: resultado seria inconclusivo'"
o.append(err("STORAGE: A nao grava na pasta de B (RLS)","insert into storage.objects (bucket_id, name) values ('pdfs', ub::text || '/' || gen_random_uuid()::text || '.pdf')",["42501"],RLS,CT,CTR))
o.append(err("STORAGE: subpasta fora do padrao e recusada (RLS)","insert into storage.objects (bucket_id, name) values ('pdfs', ua::text || '/sub/' || gen_random_uuid()::text || '.pdf')",["42501"],RLS,CT,CTR))
o.append(err("STORAGE: extensao fora de pdf/jpg recusada (RLS)","insert into storage.objects (bucket_id, name) values ('pdfs', ua::text || '/' || gen_random_uuid()::text || '.exe')",["42501"],RLS,CT,CTR))
o.append(err("STORAGE: bucket temporario EXISTENTE (criado na transacao): A nao grava fora do pdfs (RLS, nao FK)","insert into storage.objects (bucket_id, name) values ('zz-teste-temp', ua::text || '/' || gen_random_uuid()::text || '.pdf')",["42501"],RLS,"st_tmp and st_ctrl","case when not st_tmp then 'nao foi possivel criar o bucket temporario (' || st_tmp_err || ')' else " + CTR + " end"))
o.append(rows0("STORAGE: sem UPDATE em objetos (0 linhas ou negado)","update storage.objects set name = ub::text || '/x.pdf' where bucket_id = 'pdfs' and name = pa",True,SK,SKR))
o.append(rows0("STORAGE: sem DELETE em objetos proprios/de B (0 linhas ou negado)","delete from storage.objects where bucket_id = 'pdfs' and name in (pa, pb)",True,SK,SKR))
# --- B
o.append(B)
o.append(cnt("B nao ve o livro de A (simetria)","select count(*) into n from public.books where id = ba",0))
o.append(cnt("B ve o proprio livro (controle positivo)","select count(*) into n from public.books where id = bb",1))
# --- anon
o.append(ANON)
o.append(err("ANON: sem acesso a books (permission denied)","perform 1 from public.books limit 1",["42501"],"permission denied"))
o.append(err("ANON: sem insert em marks (permission denied)","insert into public.marks (user_id, id, book_id, page) values (ua, gen_random_uuid(), ba, 1)",["42501"],"permission denied"))
o.append(cnt("STORAGE: anon nao ve objetos do bucket pdfs (0 linhas ou acesso negado)","select count(*) into n from storage.objects where bucket_id = 'pdfs'",0,SK,SKR,allow_denied=True))
# --- como postgres: config e integridade final
o.append(PG)
o.append(okchk("bucket pdfs: privado, 50 MiB, MIME exato {application/pdf,image/jpeg}",None,"select public is false and file_size_limit = 52428800 and allowed_mime_types @> array['application/pdf','image/jpeg'] and allowed_mime_types <@ array['application/pdf','image/jpeg'] from storage.buckets where id = 'pdfs'"))
o.append(okchk("INTEGRIDADE: dados de B intactos apos todas as tentativas de A (livro, marcador)",None,"select (select title = 'Livro do B' and page = 3 and deleted_at is null and progress_rev = 1 and meta_rev = 1 and delete_rev = 1 and file_path is not null from public.books where id = bb) and (select deleted_at is null and rev = 1 from public.marks where id = mb)"))
o.append(cnt("INTEGRIDADE: objetos semeados continuam existindo (nada apagado/renomeado)","select count(*) into n from storage.objects where bucket_id = 'pdfs' and name in (pa, pb)",2,SK,SKR))
o.append("""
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
""")
sql="".join(o)
open(os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","sql","04_testes_seguranca.sql"),"w").write(sql)
print("testes gerados:",tid[0],"| linhas:",sql.count("\n"))
