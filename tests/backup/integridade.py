#!/usr/bin/env python3
"""Integridade: PDF já salvo com o mesmo id é comparado byte a byte antes de qualquer gravação."""
import base64, json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import *
from playwright.sync_api import sync_playwright
BASE = serve(8330); LOCAL = open(make_pdf('Local.pdf', 3), 'rb').read()
SAME_SIZE = LOCAL[:-1] + b' '; OTHER_SIZE = LOCAL + b'\n% outro'   # o 1º só muda o último byte
assert SAME_SIZE != LOCAL and len(SAME_SIZE) == len(LOCAL)
url = lambda b: 'data:application/pdf;base64,' + base64.b64encode(b).decode()
sha = lambda b: __import__('hashlib').sha256(b).hexdigest()
NO_SUBTLE = "Object.defineProperty(Crypto.prototype,'subtle',{get:()=>undefined})"
def book(i, data, **x): return {'id': i, 'name': 'backup.pdf', 'size': len(data), 'title': 'Do backup', 'pages': 9, 'page': 2, 'pct': 22, 'added': 1, 'last': 5, 'file': url(data), **x}
SNAP = """()=>new Promise(ok=>{const r=indexedDB.open('leitor-pdf');r.onsuccess=async()=>{const d=r.result,o={};for(const s of ['books','marks','files']){
  const v=await new Promise(y=>{const q=d.transaction(s).objectStore(s).getAll();q.onsuccess=()=>y(q.result)});
  o[s]=[];for(const x of v){const c={...x};for(const k of ['blob','cover'])if(c[k])c[k]=Array.from(new Uint8Array(await c[k].arrayBuffer())).join(',');o[s].push(c)}}d.close();ok(o)}})"""
SEED = """([rec,bytes])=>new Promise(ok=>{const r=indexedDB.open('leitor-pdf');r.onsuccess=()=>{const t=r.result.transaction(['books','files','marks'],'readwrite');
  t.objectStore('books').put(rec);t.objectStore('files').put({id:rec.id,blob:new Blob([new Uint8Array(bytes)],{type:'application/pdf'})});
  t.objectStore('marks').put({id:'mk',bookId:rec.id,page:1,created:1,deletedAt:null});t.oncomplete=()=>{r.result.close();ok()}}})"""
with sync_playwright() as p:
    br = p.chromium.launch()
    def page(local_sha, subtle=True):
        c = br.new_context(service_workers='block'); g = c.new_page()
        if not subtle: g.add_init_script(NO_SUBTLE)
        g.goto(BASE); g.wait_for_selector('#list .empty')
        g.evaluate(SEED, [{'id': 'aaa', 'name': 'local.pdf', 'size': len(LOCAL), 'title': 'Local', 'pages': 3, 'page': 1, 'pct': 33, 'last': 0, 'added': 1, 'cover': None, 'sha256': local_sha, 'deletedAt': None}, list(LOCAL)])
        return c, g
    def restore(g, books, marks=()):
        path = os.path.join(TMP, 'r.json'); open(path, 'w').write(json.dumps({'v': 2, 'books': books, 'marks': list(marks)}))
        g.set_input_files('#restore', path); g.wait_for_function("/^(Restaurado|Falha)/.test(document.querySelector('#toast')?.textContent||'')", timeout=15000); time.sleep(.8)
        return g.inner_text('#toast')
    def accepted(label, local_sha, subtle, want_sha, claimed=None):
        c, g = page(local_sha, subtle); msg = restore(g, [book('aaa', LOCAL, **({'sha256': claimed} if claimed else {}))]); s = g.evaluate(SNAP); b = s['books'][0]
        ok(label, msg.startswith('Restaurado: 1') and s['files'][0]['blob'] == ','.join(map(str, LOCAL)) and b['sha256'] == want_sha
           and (b['name'], b['size'], b['pages']) == ('local.pdf', len(LOCAL), 3) and b['title'] == 'Do backup'); c.close()
    def rejected(label, local_sha, data, subtle=True, sabotage=None, expect='diferente', **x):
        c, g = page(local_sha, subtle); before = g.evaluate(SNAP)
        if sabotage: g.evaluate(sabotage)
        # um livro novo válido vem ANTES: nada dele pode ficar gravado
        msg = restore(g, [book('novo', LOCAL), book('aaa', data, **x)], [{'id': 'mn', 'bookId': 'novo', 'page': 1, 'created': 2}, {'id': 'mk2', 'bookId': 'aaa', 'page': 2, 'created': 2}])
        ok(label, msg.startswith('Falha') and expect in msg and g.evaluate(SNAP) == before)
        if not (msg.startswith('Falha') and expect in msg): print('    ', msg)
        c.close()
    accepted('[1] sem sha256 local, PDF idêntico: aceita e calcula o hash do arquivo local', None, True, sha(LOCAL))
    rejected('[2] sem sha256 local, PDF diferente (mesmo tamanho): rejeita tudo', None, SAME_SIZE)
    rejected('[2] sem sha256 local, PDF diferente (outro tamanho): rejeita tudo', None, OTHER_SIZE)
    accepted('[3] sha256 local correto, PDF idêntico: aceita e preserva', sha(LOCAL), True, sha(LOCAL))
    rejected('[4] sha256 local registrado, PDF diferente: rejeita tudo', sha(LOCAL), SAME_SIZE)
    rejected('[4] PDF diferente declarando o sha256 local: rejeita tudo', sha(LOCAL), SAME_SIZE, expect='sha256', sha256=sha(LOCAL))
    rejected('[4] sha256 local errado não faz um PDF diferente passar', sha(SAME_SIZE), SAME_SIZE)
    accepted('[metadado antigo incoerente] PDF idêntico: aceita sem trocar o sha256 registrado', '0' * 64, True, '0' * 64)
    accepted('[5] sem crypto.subtle, idêntico: aceita, sem adotar o hash declarado no backup', None, False, None, claimed='f' * 64)
    rejected('[5] sem crypto.subtle, diferente: rejeita pela comparação de bytes', None, SAME_SIZE, subtle=False)
    rejected('[6] erro de leitura durante a comparação: rejeita tudo', None, LOCAL, subtle=False, expect='comparar',
             sabotage="()=>{const o=Blob.prototype.slice;Blob.prototype.slice=function(a,b,...r){if(a===0&&b===1048576)throw new Error('falha simulada');return o.call(this,a,b,...r)}}")
    # alteração concorrente: outra gravação, enfileirada antes, troca o PDF por outro de tamanho diferente
    c, g = page(None); 
    g.evaluate("""()=>{const o=IDBDatabase.prototype.transaction;IDBDatabase.prototype.transaction=function(s,m,...r){if(m==='readwrite'&&s.length===3){IDBDatabase.prototype.transaction=o;
      o.call(this,'files','readwrite').objectStore('files').put({id:'aaa',blob:new Blob(['%PDF-trocado'])})}return o.call(this,s,m,...r)}}""")
    msg = restore(g, [book('novo', LOCAL), book('aaa', LOCAL)]); s = g.evaluate(SNAP)
    ok('[corrida] PDF local trocado durante a restauração: rejeita sem gravar nada do backup', 'mudou' in msg and [b['id'] for b in s['books']] == ['aaa'] and s['books'][0]['title'] == 'Local' and s['books'][0]['sha256'] is None and len(s['files']) == 1); c.close()
    # [7] leitor segue utilizável e original íntegro após rejeição
    c, g = page(None); restore(g, [book('aaa', SAME_SIZE)]); g.reload(); g.wait_for_selector('.card'); g.locator('.card').click()
    ok('[7] depois da rejeição o PDF original abre normalmente', g.wait_for_function("document.querySelector('#info').textContent.startsWith('1/3')", timeout=10000) is not None); c.close()
    # registro com sha256 mas SEM o PDF guardado
    for label, subtle, data, accept in (('mesmo PDF: aceita', True, LOCAL, True), ('outro PDF: rejeita', True, SAME_SIZE, False), ('sem crypto.subtle: rejeita por não poder verificar', False, LOCAL, False)):
        c, g = page(sha(LOCAL), subtle)
        g.evaluate("""()=>new Promise(ok=>{const r=indexedDB.open('leitor-pdf');r.onsuccess=()=>{const t=r.result.transaction('files','readwrite');t.objectStore('files').delete('aaa');t.oncomplete=()=>{r.result.close();ok()}}})""")
        before = g.evaluate(SNAP); msg = restore(g, [book('aaa', data)]); s = g.evaluate(SNAP)
        ok('[registro sem arquivo] ' + label, (msg.startswith('Restaurado') and len(s['files']) == 1) if accept else (msg.startswith('Falha') and s == before)); c.close()
finish('BACKUP (integridade)')
