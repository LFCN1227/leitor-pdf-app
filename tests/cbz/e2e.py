#!/usr/bin/env python3
"""Leitor de ZIP no Chromium: os mesmos casos do Node, ZIPs feitos por outras ferramentas e um arquivo grande."""
import base64, io, json, os, shutil, subprocess, sys, time, zipfile
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import *
from playwright.sync_api import sync_playwright
from PIL import Image
BASE = serve(8370)
def img(fmt, color): b = io.BytesIO(); Image.new('RGB', (600, 900), color).save(b, fmt); return b.getvalue()
PAGES = {'Série Ação/pág 1.jpg': img('JPEG', 'red'), 'Série Ação/pág 2.png': img('PNG', 'green'), 'Série Ação/pág 10.webp': img('WEBP', 'blue'), 'Série Ação/pág 11.gif': img('GIF', 'white')}
def make(method, **kw):
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w', method) as z:
        for n in ('Série Ação/pág 10.webp', 'Série Ação/pág 2.png', 'Série Ação/pág 11.gif', 'Série Ação/pág 1.jpg'): z.writestr(n, PAGES[n], **kw)
    return b.getvalue()
class Pipe(io.RawIOBase):   # saída sem "seek": o zipfile grava descritores de dados
    def __init__(s): s.b = bytearray()
    def writable(s): return True
    def write(s, d): s.b += d; return len(d)
pipe = Pipe()
with zipfile.ZipFile(pipe, 'w', zipfile.ZIP_DEFLATED) as z:
    for n, d in PAGES.items(): z.writestr(n, d)
z64 = io.BytesIO()
with zipfile.ZipFile(z64, 'w') as z:
    with z.open('a.jpg', 'w', force_zip64=True) as f: f.write(PAGES['Série Ação/pág 1.jpg'])
src = os.path.join(TMP, 'src'); os.makedirs(os.path.join(src, 'cap')); 
for i in (1, 2): open(os.path.join(src, 'cap', f'{i}.jpg'), 'wb').write(PAGES['Série Ação/pág 1.jpg'])
tool = {}
if shutil.which('zip'):
    for name, args in (('plain', []), ('secret', ['-P', 'x'])):
        out = os.path.join(TMP, name + '.cbz'); subprocess.run(['zip', '-qr', *args, out, 'cap'], cwd=src, check=True); tool[name] = open(out, 'rb').read()
OPEN = """async (b64)=>{const {openCbz}=await import('./cbz/pages.js');const blob=await (await fetch('data:application/zip;base64,'+b64)).blob();
  try{const z=await openCbz(blob),out=[];for(const p of z.pages){const r=await z.readPage(p.number),bm=await createImageBitmap(r.blob);
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await r.blob.arrayBuffer()))).map(x=>x.toString(16).padStart(2,'0')).join('');
    out.push([p.name,bm.width,bm.height,hash]);bm.close()}return{pages:out}}catch(e){return{code:e.code||e.message}}}"""
import hashlib
want = [[n, 600, 900, hashlib.sha256(PAGES[n]).hexdigest()] for n in ('Série Ação/pág 1.jpg', 'Série Ação/pág 2.png', 'Série Ação/pág 10.webp', 'Série Ação/pág 11.gif')]
with sync_playwright() as p:
    br = p.chromium.launch(); c = br.new_context(service_workers='block'); g = c.new_page(); errs = []; g.on('pageerror', lambda e: errs.append(str(e)))
    # o servidor de teste não publica tests/; só este teste entrega os casos ao navegador
    g.route('**/tests/cbz/*.mjs', lambda r: r.fulfill(path=os.path.join(ROOT, 'tests/cbz', r.request.url.rsplit('/', 1)[1]), content_type='text/javascript'))
    g.goto(BASE); g.wait_for_selector('#list .empty')
    for name, passed, detail in g.evaluate("async()=>(await import('./tests/cbz/cases.mjs')).run()"):
        ok('[Chromium] ' + name + (f'  -> {detail}' if detail else ''), passed)
    opened = lambda data: g.evaluate(OPEN, base64.b64encode(data).decode())
    for label, data in (('zipfile stored', make(zipfile.ZIP_STORED)), ('zipfile deflate', make(zipfile.ZIP_DEFLATED)), ('zipfile com descritor de dados', bytes(pipe.b))):
        r = opened(data); ok(f'{label}: páginas na ordem, decodificadas e idênticas ao original', r.get('pages') == want)
    ok('zipfile com ZIP64 é recusado', opened(z64.getvalue()) == {'code': 'zip64'})
    ok('zipfile BZIP2 é recusado', opened(make(zipfile.ZIP_BZIP2)) == {'code': 'method'})
    if tool:
        r = opened(tool['plain']); ok('comando zip -r (com entradas de pasta) abre', [x[0] for x in r.get('pages', [])] == ['cap/1.jpg', 'cap/2.jpg'])
        ok('comando zip com senha é recusado', opened(tool['secret']) == {'code': 'encrypted'})
    else: print('AVISO: comando zip ausente; 2 testes pulados')
    # arquivo grande: 200 páginas, ~200 MiB, montado dentro do navegador
    big = g.evaluate("""async()=>{const {openCbz}=await import('./cbz/pages.js'),{crc32}=await import('./cbz/zip.js');
      const data=new Uint8Array(1<<20);data.set([0xff,0xd8,0xff,0xc0,0,11,8,0,100,0,100,1,1,0x11,0]);const crc=crc32(data),parts=[],cd=[];let at=0;
      const le=(...f)=>{const o=[];for(const[n,v]of f)for(let i=0;i<n;i++)o.push(Math.floor(v/256**i)%256);return new Uint8Array(o)},N=200,blob=new Blob([data]);
      for(let i=0;i<N;i++){const nm=new TextEncoder().encode(i+'.jpg'),h=le([4,0x04034b50],[2,20],[2,0],[2,0],[4,0],[4,crc],[4,data.length],[4,data.length],[2,nm.length],[2,0]);
        cd.push(le([4,0x02014b50],[2,20],[2,20],[2,0],[2,0],[4,0],[4,crc],[4,data.length],[4,data.length],[2,nm.length],[2,0],[2,0],[2,0],[2,0],[4,0],[4,at]),nm);parts.push(h,nm,blob);at+=h.length+nm.length+data.length}
      const size=cd.reduce((s,x)=>s+x.length,0),file=new Blob([...parts,...cd,le([4,0x06054b50],[2,0],[2,0],[2,N],[2,N],[4,size],[4,at],[2,0])]);
      let t=performance.now();const z=await openCbz(file);const open=performance.now()-t;t=performance.now();await z.readPage(150);return{mib:Math.round(file.size/1048576),pages:z.pages.length,open:Math.round(open),one:Math.round(performance.now()-t),last:z.pages[199].name}}""")
    print('     medição neste computador (não é o Android):', big)
    ok('CBZ de 200 MiB e 200 páginas abre e entrega uma página', big['pages'] == 200 and big['mib'] >= 200 and big['last'] == '199.jpg')
    ok('nenhum erro de JavaScript', not errs); br.close()
finish('ZIP/CBZ (Chromium)')
