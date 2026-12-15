"""MODELO em Python da lógica de leitor_books_guard()/leitor_marks_guard() (01_schema.sql).
NÃO é PostgreSQL: serve para exercitar cenários de concorrência/relógio. Divergências com o SQL são
checadas por regex no final (códigos de erro e mensagens)."""
import copy,os,re,datetime as dt
class PgErr(Exception):
    def __init__(s,state,msg,detail=""):s.state,s.msg,s.detail=state,msg,detail
NOW=[dt.datetime(2026,12,1,12,0,0)]
def tick(sec=1):NOW[0]+=dt.timedelta(seconds=sec);return NOW[0]
def new_book(**k):
    b=dict(title="L",name=None,size_bytes=None,pages=0,page=1,pct=0,sha256=None,file_path=None,cover_path=None,added_at=NOW[0],last_opened_at=None,
           progress_at=dt.datetime(1970,1,1),client_updated_at=NOW[0],deleted_at=None,progress_rev=1,meta_rev=1,delete_rev=1,base_revs=None,server_updated_at=NOW[0])
    b.update(k);b.update(progress_rev=1,meta_rev=1,delete_rev=1,base_revs=None,server_updated_at=tick());return b
def _gt(a,b):
    v=[x for x in (a,b) if x is not None];return max(v) if v else None
def books_guard(old,new):
    b=new["base_revs"];bad=""
    for f in("user_id","id","added_at"):
        if new.get(f)!=old.get(f):bad+=" "+f
    for f in("name","size_bytes","sha256","file_path","cover_path"):
        if old[f] is not None and new[f]!=old[f]:bad+=" "+f
    if old["pages"]!=0 and new["pages"]!=old["pages"]:bad+=" pages"
    if bad:raise PgErr("23514","books: campos imutaveis/write-once alterados:"+bad)
    new["progress_rev"],new["meta_rev"],new["delete_rev"]=old["progress_rev"],old["meta_rev"],old["delete_rev"]
    new["last_opened_at"]=_gt(old["last_opened_at"],new["last_opened_at"])
    chp=new["page"]!=old["page"] or new["pct"]!=old["pct"];chm=new["title"]!=old["title"];chd=new["deleted_at"]!=old["deleted_at"]
    if (chp or chm or chd) and b is not None and not isinstance(b,dict):raise PgErr("23514","books: base_revs deve ser um objeto JSON")
    def cas(g,key,cur):
        if b is None or b.get(key) is None:raise PgErr("PT428","REV_REQUIRED:"+g,f"current_rev={cur}")
        if int(b[key])!=cur:raise PgErr("PT409","CONFLICT:"+g,f"current_rev={cur}")
    if chp:cas("progress","progress",old["progress_rev"]);new["progress_rev"]=old["progress_rev"]+1
    else:new["progress_at"]=old["progress_at"]
    if chm:cas("meta","meta",old["meta_rev"]);new["meta_rev"]=old["meta_rev"]+1
    if chd:cas("delete","delete",old["delete_rev"]);new["delete_rev"]=old["delete_rev"]+1
    if not(chm or chd):new["client_updated_at"]=old["client_updated_at"]
    new["base_revs"]=None;new["server_updated_at"]=tick();return new
def marks_guard(old,new):
    bad="".join(" "+f for f in("user_id","id","book_id","page","created_at") if new[f]!=old[f])
    if bad:raise PgErr("23514","marks: campos imutaveis alterados:"+bad)
    new["rev"]=old["rev"]
    if new["deleted_at"]!=old["deleted_at"]:
        if new["base_rev"] is None:raise PgErr("PT428","REV_REQUIRED:mark")
        if new["base_rev"]!=old["rev"]:raise PgErr("PT409","CONFLICT:mark")
        new["rev"]=old["rev"]+1
    else:new["client_updated_at"]=old["client_updated_at"]
    new["base_rev"]=None;new["server_updated_at"]=tick();return new
def upd(row,guard,**changes):
    n=copy.deepcopy(row);n.update(changes);return guard(row,n)   # erro => linha antiga permanece (transação do statement aborta)
def new_mark(**k):
    m=dict(id="m",book_id="b",page=2,created_at=NOW[0],client_updated_at=NOW[0],deleted_at=None,rev=1,base_rev=None,server_updated_at=NOW[0],user_id="u");m.update(k);return m
R=[]
def t(name,cond,extra=""):R.append((name,bool(cond)));print(("PASS " if cond else "FAIL ")+name+(f" [{extra}]" if not cond else ""))
def raises(fn,state,msg):
    try:fn();return False
    except PgErr as e:return e.state==state and msg in e.msg
def run():
    base=new_book(user_id="u",id="b",name="a.pdf",size_bytes=1000,pages=12,page=5,pct=41,sha256="d"*64)
    # --- cenário 1: PC e Android (relógio +3h) leem a revisão 1 e gravam progresso
    pc=copy.deepcopy(base);r=upd(base,books_guard,page=10,pct=83,base_revs={"progress":1},progress_at=NOW[0]);t("S1 PC grava pág.10 com base 1 -> rev 2",r["page"]==10 and r["progress_rev"]==2)
    skew=NOW[0]+dt.timedelta(hours=3)
    t("S1 Android (relógio +3h, base 1 velha) recebe PT409 mesmo com progress_at 'mais novo'",raises(lambda:upd(r,books_guard,page=20,pct=100,base_revs={"progress":1},progress_at=skew),"PT409","CONFLICT:progress"))
    t("S1 linha preservada após conflito (page 10, rev 2)",r["page"]==10 and r["progress_rev"]==2)
    r2=upd(r,books_guard,page=20,pct=100,base_revs={"progress":2},progress_at=skew);t("S1 Android resolve (puxa rev 2) e regrava -> rev 3",r2["page"]==20 and r2["progress_rev"]==3)
    t("S1 relógio no futuro não altera arbitragem nem server_updated_at",r2["server_updated_at"]<=NOW[0])
    # --- cenário 2: progresso, título e exclusão independentes
    b=copy.deepcopy(base)
    d=upd(b,books_guard,deleted_at=tick(),base_revs={"delete":1});t("S2 aparelho 1 exclui (delete_rev 2)",d["delete_rev"]==2 and d["meta_rev"]==1)
    rn=upd(d,books_guard,title="Renomeado",base_revs={"meta":1});t("S2 aparelho 2 renomeia (base meta 1) sem conflito com a exclusão",rn["title"]=="Renomeado" and rn["meta_rev"]==2 and rn["deleted_at"] is not None)
    t("S2 reativar com base antiga (delete 1) -> PT409",raises(lambda:upd(rn,books_guard,deleted_at=None,base_revs={"delete":1}),"PT409","CONFLICT:delete"))
    rv=upd(rn,books_guard,deleted_at=None,base_revs={"delete":2});t("S2 reativar com base atual (delete 2) -> rev 3",rv["deleted_at"] is None and rv["delete_rev"]==3)
    # --- cenário 3: grupos e atomicidade
    t("S3 sem base -> PT428",raises(lambda:upd(base,books_guard,page=6),"PT428","REV_REQUIRED:progress"))
    t("S3 título+página com base só do título -> PT428 (atômico)",raises(lambda:upd(base,books_guard,title="x",page=6,base_revs={"meta":1}),"PT428","REV_REQUIRED:progress"))
    t("S3 base_revs não-objeto -> 23514",raises(lambda:upd(base,books_guard,page=6,base_revs=[1]),"23514","base_revs"))
    same=upd(base,books_guard,page=5,pct=41,base_revs={"progress":99});t("S3 retry idempotente (mesmo valor, base inválida) não exige base nem incrementa",same["progress_rev"]==1)
    f=upd(base,books_guard,page=6,pct=50,base_revs={"progress":1},progress_rev=99,meta_rev=99,delete_rev=99,server_updated_at=dt.datetime(2000,1,1));t("S3 cliente não forja revisões nem server_updated_at",f["progress_rev"]==2 and f["meta_rev"]==1 and f["delete_rev"]==1 and f["server_updated_at"].year==2026)
    pa=upd(base,books_guard,progress_at=NOW[0]+dt.timedelta(days=3650));t("S3 progress_at sozinho não muda (informativo)",pa["progress_at"]==base["progress_at"])
    t0=NOW[0];lo=upd(base,books_guard,last_opened_at=t0);lo2=upd(lo,books_guard,last_opened_at=t0-dt.timedelta(days=1));t("S3 last_opened_at só avança",lo["last_opened_at"]==t0 and lo2["last_opened_at"]==t0)
    # --- imutáveis / write-once
    for fld,val in(("sha256","c"*64),("name","x.pdf"),("size_bytes",1),("pages",99),("file_path","x"),("cover_path","y")):
        bb=copy.deepcopy(base);bb["file_path"]="u/b.pdf";bb["cover_path"]="u/b.jpg"
        t(f"S4 {fld} write-once/imutável",raises(lambda:upd(bb,books_guard,**{fld:val}),"23514",fld))
    t("S4 added_at imutável",raises(lambda:upd(base,books_guard,added_at=NOW[0]+dt.timedelta(days=1)),"23514","added_at"))
    e=new_book(user_id="u",id="b2");w=upd(e,books_guard,name="n.pdf",size_bytes=5,pages=3,sha256="e"*64,file_path="u/b2.pdf");t("S4 NULL/0 -> valor é permitido (write-once)",w["sha256"]=="e"*64 and w["pages"]==3)
    # --- marcadores
    m=new_mark();t("S5 created_at imutável",raises(lambda:upd(m,marks_guard,created_at=NOW[0]+dt.timedelta(days=1)),"23514","created_at"))
    t("S5 page/book_id imutáveis",raises(lambda:upd(m,marks_guard,page=3),"23514","page") and raises(lambda:upd(m,marks_guard,book_id="x"),"23514","book_id"))
    t("S5 excluir sem base -> PT428",raises(lambda:upd(m,marks_guard,deleted_at=tick()),"PT428","REV_REQUIRED:mark"))
    md=upd(m,marks_guard,deleted_at=tick(),base_rev=1);t("S5 excluir com base 1 -> rev 2",md["rev"]==2 and md["created_at"]==m["created_at"])
    t("S5 atualização ANTIGA (base 1) não reativa marcador já excluído -> PT409",raises(lambda:upd(md,marks_guard,deleted_at=None,base_rev=1),"PT409","CONFLICT:mark"))
    mr=upd(md,marks_guard,deleted_at=None,base_rev=2);t("S5 reativar com base atual -> rev 3, created_at preservado",mr["rev"]==3 and mr["deleted_at"] is None and mr["created_at"]==m["created_at"])
    t("S5 upsert de cópia antiga (vivo, rev antigo) sobre tombstone -> PT409",raises(lambda:upd(md,marks_guard,deleted_at=None,base_rev=1,client_updated_at=NOW[0]+dt.timedelta(hours=5)),"PT409","CONFLICT:mark"))
    # --- divergência modelo x SQL (códigos/mensagens)
    sql=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","sql","01_schema.sql")).read()
    for tok in("PT409","PT428","CONFLICT:progress","CONFLICT:meta","CONFLICT:delete","CONFLICT:mark","REV_REQUIRED:progress","REV_REQUIRED:meta","REV_REQUIRED:delete","REV_REQUIRED:mark"):
        t(f"modelo×SQL: '{tok}' existe no 01_schema.sql",tok in sql)
    for fld in("sha256","name","size_bytes","file_path","cover_path"):
        t(f"modelo×SQL: write-once de {fld} presente no SQL",re.search(rf"old\.{fld}\s+is not null and new\.{fld}\s+is distinct from old\.{fld}",sql) is not None)
    t("modelo×SQL: created_at imutável em marks",re.search(r"new\.created_at is distinct from old\.created_at",sql) is not None)
    t("modelo×SQL: sem decisão por relógio (nenhum 'progress_at <' / 'client_updated_at <' como condição de vitória)",not re.search(r"new\.(progress_at|client_updated_at)\s*<\s*old\.",sql))
run();f=[n for n,c in R if not c];print(f"\nMODELO: {len(R)-len(f)}/{len(R)} OK"+(" | FALHAS: "+"; ".join(f) if f else ""))
