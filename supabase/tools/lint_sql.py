#!/usr/bin/env python3
"""Validação ESTÁTICA dos SQL da Etapa 2A (não executa PostgreSQL). Uso: python3 tools/lint_sql.py"""
import os, re, sys
D = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "sql")
R = []
def ok(n, c, x=""): R.append((n, bool(c))); print(("PASS " if c else "FAIL ") + n + (f"  [{x}]" if not c and x else ""))
def tokens(sql):
    out = []; i = 0; n = len(sql)
    while i < n:
        c = sql[i]
        if sql.startswith("--", i):
            j = sql.find("\n", i); i = n if j < 0 else j; continue
        if c == "'":
            j = i + 1
            while j < n:
                if sql[j] == "'":
                    if j + 1 < n and sql[j + 1] == "'": j += 2; continue
                    break
                j += 1
            out.append("''"); i = j + 1; continue
        out.append(c); i += 1
    return "".join(out)
def nocomments(sql):
    out = []; i = 0; n = len(sql)
    while i < n:
        c = sql[i]
        if sql.startswith("--", i):
            j = sql.find("\n", i); i = n if j < 0 else j; continue
        if c == "'":
            j = i + 1
            while j < n:
                if sql[j] == "'":
                    if j + 1 < n and sql[j + 1] == "'": j += 2; continue
                    break
                j += 1
            out.append(sql[i:j + 1]); i = j + 1; continue
        out.append(c); i += 1
    return "".join(out)
def stack_ok(body):
    st = []
    for m in re.finditer(r"\bend\s+(if|case|loop)\b|\b(begin|if|elsif|case|end)\b", body.lower()):
        if m.group(1):
            if not st or st.pop() != m.group(1): return False
            continue
        w = m.group(2)
        if w in ("begin", "if", "case"): st.append(w)
        elif w == "end":
            if not st or st.pop() not in ("begin", "case"): return False
    return not st
def raise_format_ok(src):
    bad = []
    for m in re.finditer(r"raise\s+exception\s+'((?:[^']|'')*)'\s*(?:,([^;]*?))?\s*(using[^;]*)?;", src, flags=re.S | re.I):
        ph = len(re.findall(r"(?<!%)%(?!%)", m.group(1)))
        args = 0
        if m.group(2):
            d = 0; args = 1; s = m.group(2); q = False
            for ch in s:
                if ch == "'": q = not q
                elif not q:
                    if ch == "(": d += 1
                    elif ch == ")": d -= 1
                    elif ch == "," and d == 0: args += 1
        if ph != args: bad.append((m.group(1)[:50], ph, args))
    return bad
S = {f: open(os.path.join(D, f)).read() for f in sorted(os.listdir(D)) if f.endswith(".sql")}
C = {f: tokens(t) for f, t in S.items()}
N = {f: nocomments(t) for f, t in S.items()}
for f in S:
    c = C[f]; bodies = [m.group(2) for m in re.finditer(r"\$(\w*)\$(.*?)\$\1\$", c, flags=re.S)]
    ok(f"{f}: parênteses balanceados", c.count("(") == c.count(")"))
    ok(f"{f}: aspas fechadas", c.count("'") == c.count("''") * 2)
    ok(f"{f}: delimitadores $$ pareados", len(re.findall(r"\$\w*\$", c)) % 2 == 0)
    ok(f"{f}: blocos PL/pgSQL (begin/if/case/end) consistentes ({len(bodies)} corpo(s))", all(stack_ok(b) for b in bodies))
    ok(f"{f}: RAISE com nº de % = nº de argumentos", not raise_format_ok(S[f]), str(raise_format_ok(S[f])))
for f in ("01_schema.sql", "02_rls.sql", "03_storage.sql"):
    c = C[f].lower()
    ok(f"{f}: não destrutivo (sem drop table/schema/column/function, truncate, delete from, update de dados)", not re.search(r"drop\s+(table|schema|column|function|bucket)|truncate|delete\s+from|\bupdate\s+(public|storage|auth)\.", c))
    ok(f"{f}: begin;/commit; pareados", c.count("begin;") == c.count("commit;") == 1)
    ok(f"{f}: sem credenciais", not re.search(r"service_role\s*key|sb_secret_|eyJ[A-Za-z0-9_-]{20,}", S[f]))
c1 = C["01_schema.sql"].lower()
ok("01: sem SECURITY DEFINER; search_path vazio nas 2 funções", "security definer" not in c1 and c1.count("set search_path = ''") == 2)
ok("01: colunas de versão em CREATE TABLE e ALTER ... IF NOT EXISTS (reexecução)", all(x in c1 for x in ("progress_rev", "meta_rev", "delete_rev", "base_revs", "add column if not exists progress_rev", "add column if not exists base_rev ", "add column if not exists rev ")))
ok("01: PKs compostas + FK composta + unique sha por usuário", "primary key (user_id, id)" in c1 and "foreign key (user_id, book_id) references public.books (user_id, id)" in c1 and "unique (user_id, sha256)" in c1)
ok("01: erros de concorrência PT409/PT428 nos 4 grupos", all(c1.count(x) >= 1 for x in ("conflict:progress", "conflict:meta", "conflict:delete", "conflict:mark")) or all(x in S["01_schema.sql"] for x in ("CONFLICT:progress", "CONFLICT:meta", "CONFLICT:delete", "CONFLICT:mark")))
ok("01: nenhuma decisão por relógio do aparelho (sem 'new.progress_at < old' / 'client_updated_at < old')", not re.search(r"new\.(progress_at|client_updated_at)\s*<\s*old\.", c1))
ok("01: campos controlados pelo servidor são sobrescritos (revs, server_updated_at, base_* zerados)", all(x in c1 for x in ("new.progress_rev := old.progress_rev", "new.server_updated_at := clock_timestamp()", "new.base_revs := null", "new.base_rev := null")))
ok("01: marks.created_at imutável", "new.created_at is distinct from old.created_at" in c1)
ok("01: todos os write-once cobertos (name,size_bytes,sha256,file_path,cover_path,pages)", all(re.search(rf"old\.{f}\s+is not null and new\.{f}\s+is distinct from old\.{f}", c1) for f in ("name", "size_bytes", "sha256", "file_path", "cover_path")) and "old.pages <> 0" in c1)
c2 = C["02_rls.sql"].lower()
for t in ("books", "marks"):
    ok(f"02: RLS habilitado em {t}", f"alter table public.{t} enable row level security" in c2)
    for op in ("select", "insert", "update"):
        m = re.search(rf"create policy {t}_{op}_own on public\.{t} for {op} to authenticated(.*?);", c2, re.S)
        ok(f"02: {t}: política {op} (to authenticated, (select auth.uid()) = user_id)", bool(m) and m.group(1).count("(select auth.uid()) = user_id") == (2 if op == "update" else 1))
ok("02: sem política de DELETE e sem grants para anon", "for delete" not in c2 and not re.search(r"grant[^;]*\banon\b", c2) and "revoke all on table public.books, public.marks from public, anon, authenticated" in c2)
ok("02: grant mínimo (select, insert, update) só a authenticated", "grant select, insert, update on table public.books, public.marks to authenticated" in c2 and "grant all" not in c2)
ok("02: trava contra políticas extras em books/marks", "politicas extras em books/marks" in c2.replace("í", "i") or "Politicas extras em books/marks" in S["02_rls.sql"])
c3 = N["03_storage.sql"].lower(); s3 = S["03_storage.sql"]
ok("03: sem 'on conflict' (nenhum bucket preexistente é aceito silenciosamente)", "on conflict" not in c3)
ok("03: cria bucket só se NÃO existir (if not exists) e sem UPDATE em storage.buckets", "if not exists (select 1 from storage.buckets where id = 'pdfs')" in c3 and "update storage.buckets" not in c3)
ok("03: valida public, file_size_limit=52428800, MIME exato, name e RLS de storage.objects", all(x in c3 for x in ("b.public is distinct from false", "file_size_limit is distinct from 52428800", "@> array['application/pdf', 'image/jpeg']", "<@ array['application/pdf', 'image/jpeg']", "b.name is distinct from 'pdfs'", "relrowsecurity")))
ok("03: incompatibilidade => RAISE EXCEPTION (reverte a transação)", s3.count("raise exception") >= 4)
ok("03: apenas policies SELECT e INSERT (sem UPDATE/DELETE) e ambas com bucket_id = 'pdfs'", "for update" not in c3 and "for delete" not in c3 and len(re.findall(r"create policy leitor_pdfs_(select|insert)_own on storage.objects", c3)) == 2 and c3.count("bucket_id = 'pdfs'") >= 2)
# ---------- regra de políticas do Storage (allowlist + papéis expandidos por associação) ----------
norm = lambda x: re.sub(r"\s+", " ", x).strip()
BLK = re.compile(r"do \$\$\s*declare extra text;.*?end \$\$;", re.S)
b03 = BLK.findall(S["03_storage.sql"]); s06 = S["06_teste_detecta_politica_extra.sql"]; b06 = BLK.findall(s06); n05 = norm(S["05_verificacao.sql"]); n03 = norm(S["03_storage.sql"]); n06 = norm(s06)
EXP = re.compile(r"p\.roles && \(select array_agg\(x\.rolname\) from \(select 'public'::name as rolname union select r\.rolname from pg_roles r, pg_roles c where c\.rolname in \(([^)]*)\) and pg_has_role\(c\.rolname, r\.oid, '(\w+)'\)\) x\)")
ok("03: exatamente 1 bloco de verificação de políticas não autorizadas", len(b03) == 1)
ok("03: o bloco é executado ANTES de qualquer 'create policy' (nada é criado se houver incompatibilidade)", len(b03) == 1 and S["03_storage.sql"].index(b03[0]) < S["03_storage.sql"].lower().index("create policy"))
ok("06: executa a trava REAL do 03 duas vezes (sem extras / com extras) e o bloco é IDÊNTICO ao do 03", len(b03) == 1 and len(b06) == 2 and all(norm(x) == norm(b03[0]) for x in b06))
RULE = re.search(r"from pg_policies p where p\.schemaname = 'storage' and p\.tablename = 'objects' and p\.permissive = '(\w+)' and (p\.roles && .*? x\)) and p\.policyname not in \((.*?)\)", norm(b03[0] if b03 else ""))
EX = EXP.search(RULE.group(2)) if RULE else None
CLIENTS = set(re.findall(r"'(\w+)'", EX.group(1))) if EX else set(); PRIV = EX.group(2) if EX else ""
ok("03: regra = permissivas aplicáveis a PUBLIC ou a papéis dos quais anon/authenticated são MEMBROS (pg_has_role 'MEMBER'), exceto as 2 nominalmente autorizadas", bool(RULE) and RULE.group(1) == "PERMISSIVE" and CLIENTS == {"anon", "authenticated"} and PRIV == "MEMBER" and "'public'::name as rolname" in RULE.group(2) and set(re.findall(r"'(\w+)'", RULE.group(3))) == {"leitor_pdfs_select_own", "leitor_pdfs_insert_own"})
occ = [m.group(0) for n in (n03, n05, n06) for m in EXP.finditer(n)]
ok(f"03/05/06: a expansão de papéis é EXATAMENTE a mesma em todas as {len(occ)} ocorrências (03: {len(EXP.findall(n03))}, 05: {len(EXP.findall(n05))}, 06: {len(EXP.findall(n06))})", len(set(occ)) == 1 and len(EXP.findall(n03)) >= 1 and len(EXP.findall(n05)) >= 2 and len(EXP.findall(n06)) >= 4)
ok("03/05/06: não resta comparação direta de nomes de papéis (sem 'roles && array[...]')", not re.search(r"roles\s*&&\s*array\[", (N["03_storage.sql"] + N["05_verificacao.sql"] + N["06_teste_detecta_politica_extra.sql"]).lower()))
ok("03/05: sem heurística de texto ('ilike %pdfs%', 'qual is null', \"qual = 'true'\", 'with_check is null')", not re.search(r"ilike\s+'%pdfs%'|qual is null|qual = 'true'|with_check is null|with_check = 'true'", (N["03_storage.sql"] + N["05_verificacao.sql"]).lower()))
ok("03/05: NUNCA concedem/revogam/criam/alteram/removem papéis ou associações", not re.search(r"\b(grant|revoke|create role|alter role|drop role|reassign)\b", (C["03_storage.sql"] + C["05_verificacao.sql"]).lower().replace("on conflict", "")))
ok("03: aborta listando (nome, comando, papéis) e sem apagar políticas (só 'drop policy' das 2 do leitor)", "'; ' order by p.policyname" in S["03_storage.sql"] and sorted(re.findall(r"drop policy if exists (\w+) on", C["03_storage.sql"].lower())) == ["leitor_pdfs_insert_own", "leitor_pdfs_select_own"])
ok("03: confirma depois que as 2 autorizadas existem (PERMISSIVE, to authenticated, SELECT/INSERT)", "ok_count <> 2" in S["03_storage.sql"] and "roles = array['authenticated']::name[]" in S["03_storage.sql"])
ok("05: (6b) extras com a MESMA regra expandida do 03 e (6d) diagnóstico com 'autorizada'/'aplicavel_a_clientes'; (6c) lista os papéis alcançados", len(EXP.findall(n05)) >= 2 and "as autorizada" in n05 and "as aplicavel_a_clientes" in n05 and "p.permissive = 'PERMISSIVE' and p.roles && (select array_agg" in n05 and "(6c)" in S["05_verificacao.sql"])
c6 = N["06_teste_detecta_politica_extra.sql"].lower()
ok("06: variantes genéricas (bucket_id <> 'avatars', to public/anon, outro bucket, mista); restritiva e service_role ignoradas", all(x in c6 for x in ("bucket_id <> 'avatars'", "for all to public", "for insert to anon", "bucket_id = 'avatars'", "to authenticated, service_role", "as restrictive", "to service_role")))
ok("06: PAPEL PERSONALIZADO: membro direto de authenticated, membro indireto de anon (anon -> c -> b), papel sem relação e direção inversa", all(x in c6 for x in ("create role leitor_t_papel_a nologin", "grant leitor_t_papel_a to authenticated", "grant leitor_t_papel_b to leitor_t_papel_c", "grant leitor_t_papel_c to anon", "create role leitor_t_papel_x nologin", "grant authenticated to leitor_t_papel_y", "create policy leitor_t8_papel_membro", "create policy leitor_t9_papel_indireto", "create policy leitor_t10_papel_sem_relacao", "create policy leitor_t11_papel_filho")))
ok("06: falha ao criar papéis/associações vira SKIP (nunca aprovado) e o relatório cobre APROVADO / COM RESSALVAS / REPROVADO", "skips := skips + 3" in s06 and "skips := skips + 1" in s06 and all(x in s06 for x in ("APROVADO COM RESSALVAS", "REPROVADO", "'APROVADO: ")))
gr = re.findall(r"\bgrant\s+(\w+)\s+to\s+(\w+)", c6)
ok("06: só concede papéis CRIADOS pelo teste (leitor_t_papel_*) ou 'authenticated' ao papel de teste; sem revoke/alter role/drop; sem commit; transação sempre revertida", s06.count("raise exception '%'") == 3 and "commit" not in c6 and not re.search(r"\b(revoke|alter role|drop|delete\s+from)\b", c6) and gr and all(g.startswith("leitor_t_papel_") or (g == "authenticated" and t_ == "leitor_t_papel_y") for g, t_ in gr))
ok("06: mensagens de falha dizem se a política foi detectada indevidamente ou não detectada", "foi DETECTADA indevidamente" in s06 and "NAO foi detectada" in s06 and "resultado oposto" not in s06)
# ---------- TESTE MODELADO (Python, não PostgreSQL): grafo de papéis + regra extraída do 03 ----------
def P(name, cmd, roles, qual=None, wc=None, perm="PERMISSIVE"): return dict(name=name, cmd=cmd, roles=roles, qual=qual, with_check=wc, permissive=perm)
if RULE and EX:
    R_ALLOWED = set(re.findall(r"'(\w+)'", RULE.group(3))); R_PERM = RULE.group(1)
    # grafo (membro -> papéis concedidos) e flag INHERIT do papel membro (anon/authenticated são NOINHERIT no Supabase)
    G = {"authenticated": ["leitor_a"], "leitor_c": ["leitor_b"], "anon": ["leitor_c"], "leitor_y": ["authenticated"]}
    INHERIT = {"anon": False, "authenticated": False, "leitor_c": True, "leitor_y": True}
    def closure(r, inherit_only=False):
        seen = {r}; st = [r]
        while st:
            x = st.pop()
            if inherit_only and not INHERIT.get(x, True): continue
            for g in G.get(x, []):
                if g not in seen: seen.add(g); st.append(g)
        return seen
    def alcancados(priv): return {"public"} | set().union(*[closure(c, inherit_only=(priv == "USAGE")) for c in CLIENTS])
    def regra(p, priv="MEMBER"): return p["permissive"] == R_PERM and bool(set(p["roles"]) & alcancados(priv)) and p["name"] not in R_ALLOWED
    def regra_nomes(p): return p["permissive"] == R_PERM and bool(set(p["roles"]) & ({"public"} | CLIENTS)) and p["name"] not in R_ALLOWED   # regra ANTERIOR (2A.2)
    def antiga(p):  # heurística de texto (2A.1)
        q = (p["qual"] or "").lower(); w = (p["with_check"] or "").lower()
        return ("pdfs" in q or "pdfs" in w or (p["cmd"] in ("SELECT", "DELETE", "UPDATE", "ALL") and (p["qual"] is None or p["qual"] == "true")) or (p["cmd"] == "INSERT" and (p["with_check"] is None or p["with_check"] == "true")))
    AUT = [P("leitor_pdfs_select_own", "SELECT", ["authenticated"], "((bucket_id = 'pdfs'::text) AND ((storage.foldername(name))[1] = ((SELECT auth.uid() AS uid))::text))"), P("leitor_pdfs_insert_own", "INSERT", ["authenticated"], None, "((bucket_id = 'pdfs'::text) AND (name ~ 'x'::text))")]
    gen = "(bucket_id <> 'avatars'::text)"
    ok("MODELADO: as 2 políticas autorizadas do leitor NÃO são sinalizadas", not any(regra(p) for p in AUT))
    ok("MODELADO: papéis alcançados por anon/authenticated (MEMBER) = {public, anon, authenticated, leitor_a, leitor_b, leitor_c}", alcancados("MEMBER") == {"public", "anon", "authenticated", "leitor_a", "leitor_b", "leitor_c"})
    pa, pb, pc, px, py = (P("p_" + n, "SELECT", [n], gen) for n in ("leitor_a", "leitor_b", "leitor_c", "leitor_x", "leitor_y"))
    ok("MODELADO: política TO papel do qual authenticated é membro DIRETO é detectada", regra(pa))
    ok("MODELADO: política TO papel do qual anon é membro INDIRETO (anon -> c -> b) é detectada", regra(pb) and regra(pc))
    ok("MODELADO: política TO papel SEM relação com os clientes é ignorada", not regra(px))
    ok("MODELADO: política TO papel que é MEMBRO de authenticated (direção inversa) é ignorada", not regra(py))
    ok("MODELADO: REGRESSÃO — a regra anterior (comparação de nomes) NÃO detectava as políticas de papéis personalizados (falso negativo)", not regra_nomes(pa) and not regra_nomes(pb) and not regra_nomes(pc))
    ok("MODELADO: checar só HERANÇA (USAGE) também deixaria passar, pois anon/authenticated são NOINHERIT; por isso a regra usa MEMBER", not regra(pa, "USAGE") and not regra(pb, "USAGE") and regra(pa, "MEMBER"))
    ok("MODELADO: REGRESSÃO — a heurística de texto antiga (2A.1) não detectava USING (bucket_id <> 'avatars')", not antiga(P("g", "SELECT", ["authenticated"], gen)) and regra(P("g", "SELECT", ["authenticated"], gen)))
    casos = {"FOR ALL to public using(true)": P("x1", "ALL", ["public"], "true", "true"), "INSERT to anon": P("x2", "INSERT", ["anon"], None, gen), "outro bucket": P("x3", "SELECT", ["authenticated"], "(bucket_id = 'avatars'::text)"), "authenticated + service_role": P("x4", "SELECT", ["authenticated", "service_role"], gen), "UPDATE sem qual": P("x5", "UPDATE", ["public"]), "condição complexa": P("x6", "DELETE", ["authenticated"], "((owner = auth.uid()) OR (bucket_id <> 'secret'::text))")}
    for d, p in casos.items(): ok(f"MODELADO: detecta {d}", regra(p))
    ok("MODELADO: ignora política RESTRITIVA e política só de service_role", not regra(P("r", "SELECT", ["authenticated"], gen, perm="RESTRICTIVE")) and not regra(P("s", "SELECT", ["service_role"], "true")))
t4 = S["04_testes_seguranca.sql"]; c4 = N["04_testes_seguranca.sql"].lower()
ids = re.findall(r"-- (T\d\d) ", t4)
ok(f"04: {len(ids)} testes com IDs únicos", len(ids) == len(set(ids)) and len(ids) >= 60)
ok("04: relatório com Executados/Passaram/Falharam/Ignorados e SKIP com motivo", all(x in t4 for x in ("Executados:", "Passaram:", "Falharam:", "Ignorados:", "-- IGNORADO: ")))
ok("04: todos os ramos finais terminam em RAISE (rollback garantido); sem COMMIT", t4.count("raise exception '%'") == 3 and "commit" not in c4)
ok("04: nenhum teste engole erro (sem 'when others then null')", not re.search(r"when others then\s*null", c4))
ok("04: controles positivos C0/C1 abortam execução inválida", "controle c0 falhou" in c4 and "controle c1 falhou" in c4)
ok("04: T21 usa bucket TEMPORÁRIO criado na transação, exige 'row-level security' e só aceita 42501 (FK não passa)", "zz-teste-temp" in t4 and bool(re.search(r"values \('zz-teste-temp'.*?array\['42501'\]\) and sqlerrm ilike '%row-level security%'", t4, re.S)))
ok("04: testes de RLS de INSERT exigem mensagem 'row-level security' (não aceitam qualquer 42501)", t4.count("sqlerrm ilike '%row-level security%'") >= 6)
ok("04: testes de Storage dependentes de semente/controle positivo são IGNORADOS (não aprovados) quando indisponíveis", t4.count("if st_seeded then") >= 5 and t4.count("if st_ctrl then") >= 3)
ok("04: cobre revisões (PT409/PT428) em progresso, metadados, exclusão e marcadores", all(t4.count(x) >= 3 for x in ("PT409", "PT428")) and all(x in t4 for x in ("CONFLICT:progress", "CONFLICT:meta", "CONFLICT:delete", "CONFLICT:mark")))
# ---------- 00: verificação de prontidão da Etapa 3 (SOMENTE LEITURA) ----------
s00 = S["00_prontidao_etapa3.sql"]; c00 = C["00_prontidao_etapa3.sql"].lower(); n00 = norm(s00)
ok("00: é UM ÚNICO SELECT (começa em WITH, 1 ';') e SOMENTE LEITURA (sem insert/update/delete/create/drop/alter/grant/revoke/truncate/do/call/set/execute)", re.match(r"\s*with\b", c00) is not None and c00.count(";") == 1 and not re.search(r"\b(insert|update|delete|create|drop|alter|grant|revoke|truncate|call|execute|copy|vacuum|reindex|set)\b", c00.replace("select", " ")))
ok("00: usa a MESMA expansão de papéis do 03 na verificação de políticas do Storage", len(EXP.findall(n00)) == 1 and EXP.findall(n00)[0] == EXP.findall(n03)[0] if EXP.findall(n00) else False)
ok("00: cobre as verificações essenciais (colunas de revisão, RLS, 6 políticas, grants, triggers, versão do trigger, chaves, bucket, políticas do Storage) e termina com RESUMO", all(x in s00 for x in ("progress_rev", "base_revs", "relrowsecurity", "has_table_privilege", "leitor_books_guard", "CONFLICT:progress", "books_sha_per_user_uq", "marks_live_page_uq", "storage.buckets", "RESUMO")))
ok("00: linhas de verificação numeradas 1..22 (+ RESUMO 999) sem repetição", sorted(int(x) for x in re.findall(r"(?:select|union all select) (\d+), '", s00)) == list(range(1, 23)) + [999])
f = [n for n, c in R if not c]
print(f"\nESTÁTICO: {len(R) - len(f)}/{len(R)} OK" + (" | FALHAS: " + "; ".join(f) if f else ""))
sys.exit(1 if f else 0)
