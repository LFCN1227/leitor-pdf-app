"""Apoio aos testes de interface: servidor estático em subcaminho (como no GitHub Pages), sem Supabase."""
import atexit, os, subprocess, sys, tempfile, time, urllib.request
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); TMP = tempfile.mkdtemp()
RESULTS = []
def ok(name, cond):
    RESULTS.append(bool(cond)); print(('PASS ' if cond else 'FAIL ') + name, flush=True)
def serve(port):
    p = subprocess.Popen([sys.executable, os.path.join(ROOT, 'tests/auth/static_site.py'), '--root', ROOT, '--port', str(port), '--empty-config'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    atexit.register(p.terminate); url = f'http://localhost:{port}/leitor-pdf-app/'
    for _ in range(40):
        try: urllib.request.urlopen(url, timeout=1); return url
        except Exception: time.sleep(.25)
    raise SystemExit('servidor de teste não subiu')
def make_pdf(name, pages):
    from reportlab.pdfgen import canvas
    path = os.path.join(TMP, name); c = canvas.Canvas(path)
    for i in range(1, pages + 1): c.setFont('Helvetica-Bold', 90); c.drawString(150, 420, f'{name[:2]}{i}'); c.showPage()
    c.save(); return path
def dump(pg):   # conteúdo do IndexedDB em forma comparável
    return pg.evaluate("""()=>new Promise(ok=>{const r=indexedDB.open('leitor-pdf');r.onsuccess=async()=>{const d=r.result,o={};for(const s of ['books','marks','files']){
      const v=await new Promise(y=>{const q=d.transaction(s).objectStore(s).getAll();q.onsuccess=()=>y(q.result)});
      o[s]=v.map(x=>({...x,blob:x.blob?x.blob.size:undefined,cover:x.cover?x.cover.size:null}))}d.close();ok(o)}})""")
def finish(label):
    print(f'\n{label}: {sum(RESULTS)}/{len(RESULTS)} OK'); sys.exit(0 if all(RESULTS) else 1)
