#!/usr/bin/env python3
"""SHA-256 no Chromium com Worker REAL: casos comuns, protocolo, falhas, arquivo grande do disco e CBZs."""
import hashlib, io, os, sys, time, zipfile
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import *
from playwright.sync_api import sync_playwright
BASE = serve(8380)
def write(name, data):
    path = os.path.join(TMP, name); open(path, 'wb').write(data); return path
def cbz(method):
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w', method) as z: z.writestr(zipfile.ZipInfo('p1.jpg', (2020, 1, 1, 0, 0, 0)), b'\xff\xd8\xff' + b'A' * 5000, compress_type=method)
    return b.getvalue()
stored, packed = cbz(zipfile.ZIP_STORED), cbz(zipfile.ZIP_DEFLATED)
one_byte = stored[:100] + bytes([stored[100] ^ 1]) + stored[101:]
# arquivo no tamanho máximo aceito (500 MiB), escrito aos poucos
big = os.path.join(TMP, 'grande.cbz'); ref = hashlib.sha256(); chunk = os.urandom(1 << 20)
with open(big, 'wb') as f:
    for i in range(500): d = i.to_bytes(4, 'big') + chunk[4:]; f.write(d); ref.update(d)
SETUP = """async()=>{const H=await import('./cbz/hasher.js'),S=await import('./cbz/sha256.js');window.H=H;window.S=S;window.made=0;
  window.mk=(o={})=>H.createHasher({createWorker:()=>{window.made++;return new Worker('./cbz/worker.js',{type:'module'})},...o});
  window.ref=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
  window.bytes=(n,s)=>{const a=new Uint8Array(n);for(let i=0;i<n;i++){s=(Math.imul(s,1664525)+1013904223)>>>0;a[i]=s>>>24}return a};
  const i=document.createElement('input');i.type='file';i.id='pick';document.body.append(i);
  window.fail=async p=>{try{await p;return 'sem erro'}catch(e){return e.name+':'+(e.code??'')}}}"""
with sync_playwright() as p:
    br = p.chromium.launch(); c = br.new_context(service_workers='block'); g = c.new_page(); errs = []; g.on('pageerror', lambda e: errs.append(str(e)))
    g.route('**/tests/cbz/*.mjs', lambda r: r.fulfill(path=os.path.join(ROOT, 'tests/cbz', r.request.url.rsplit('/', 1)[1]), content_type='text/javascript'))
    g.goto(BASE); g.wait_for_selector('#list .empty'); g.evaluate(SETUP)
    for group, name, passed, detail in g.evaluate("async()=>(await import('./tests/cbz/hash-cases.mjs')).run()"):
        ok(f'[Chromium · {group}] {name}' + (f'  -> {detail}' if detail else ''), passed)
    W = '[Worker real] '
    r = g.evaluate("""async()=>{const h=mk(),a=bytes(5000000,1),seen=[];const hex=await h.hash(new Blob([a]),{blockSize:500000,onProgress:x=>seen.push(x)});window.h=h;
      return{ok:hex===await ref(a),mode:h.mode,active:h.active,made,first:seen[0],last:seen.at(-1),up:seen.every((x,i)=>!i||x.processed>seen[i-1].processed),n:seen.length}}""")
    ok(W + 'inicializa e calcula o mesmo hash do crypto.subtle', r['ok'] and r['mode'] == 'worker' and r['made'] == 1)
    ok(W + 'progresso monotônico de 0 a 100%', r['first']['percent'] == 0 and r['last']['percent'] == 100 and r['up'] and r['n'] == 11)
    r = g.evaluate("""async()=>{const out=[];for(const s of [2,3,4]){const a=bytes(100000,s);out.push(await h.hash(new Blob([a]))===await ref(a))}return{out,made,active:h.active}}""")
    ok(W + 'operações sequenciais reutilizam o mesmo Worker', all(r['out']) and r['made'] == 1 and r['active'] == 0)
    r = g.evaluate("""async()=>{const inputs=[bytes(3000000,5),bytes(1000,6),bytes(2000000,7),new Uint8Array()],progress=inputs.map(()=>[]);
      const got=await Promise.all(inputs.map((a,i)=>h.hash(new Blob([a]),{blockSize:250000,onProgress:x=>progress[i].push(x.total)})));
      const want=await Promise.all(inputs.map(ref));return{same:got.every((x,i)=>x===want[i]),mine:progress.every((l,i)=>l.length&&l.every(t=>t===inputs[i].length)),active:h.active}}""")
    ok(W + 'operações simultâneas não misturam resultados nem progresso', r['same'] and r['mine'] and r['active'] == 0)
    r = g.evaluate("""async()=>{const a=bytes(8000000,8),ac=new AbortController(),seen=[];
      const first=fail(h.hash(new Blob([a]),{blockSize:65536,signal:ac.signal,onProgress:x=>{seen.push(x.percent);if(x.percent>10)ac.abort()}}));
      const q=new AbortController(),queued=fail(h.hash(new Blob([a]),{signal:q.signal}));q.abort();const early=new AbortController();early.abort();
      const results=[await first,await queued,await fail(h.hash(new Blob([a]),{signal:early.signal}))];const after=await h.hash(new Blob(['abc']));
      return{results,max:Math.max(...seen),after,active:h.active}}""")
    ok(W + 'cancelamento no meio, na fila e antes de começar: AbortError', r['results'] == ['AbortError:20'] * 3 and r['max'] < 100)
    ok(W + 'continua funcionando depois de cancelar', r['after'].startswith('ba7816bf') and r['active'] == 0)
    r = g.evaluate("""async()=>new Promise(done=>{const w=new Worker('./cbz/worker.js',{type:'module'}),log=[];
      w.onmessage=e=>{log.push(e.data);if(e.data.type==='ready'){w.postMessage({type:'hash',id:'x',blob:new Blob([new Uint8Array(4000000)]),blockSize:65536});w.postMessage({type:'hash',id:'y',blob:{}});w.postMessage({type:'hash',id:'z',blob:new Blob(['a']),blockSize:-1})}
        if(e.data.type==='progress'&&e.data.id==='x'&&e.data.percent>5)w.postMessage({type:'cancel',id:'x'});
        if(e.data.type==='error'&&e.data.id==='z')w.postMessage({type:'status'});if(e.data.type==='status'){w.terminate();done(log)}}})""")
    by = lambda i: [m for m in r if m.get('id') == i]
    ok(W + 'protocolo: ready, cancelamento sem "done" e erros estruturados', r[0] == {'type': 'ready'} and by('x')[-1]['error']['code'] == 'aborted' and not any(m['type'] == 'done' for m in by('x')) and by('y')[-1]['error']['code'] == 'invalid' and by('z')[-1]['error']['code'] == 'invalid')
    ok(W + 'estado liberado depois de concluir, falhar ou cancelar', r[-1] == {'type': 'status', 'active': 0})
    # falha de leitura REAL: o arquivo muda no disco depois de selecionado
    path = write('muda.cbz', os.urandom(3_000_000)); g.set_input_files('#pick', path); time.sleep(1.1); open(path, 'ab').write(b'x')
    r = g.evaluate("async()=>fail(h.hash(document.querySelector('#pick').files[0]))")
    ok(W + "arquivo alterado no disco: HashError 'read', sem hash", r == 'HashError:read')
    r = g.evaluate("""async()=>{const out={},a=new Blob(['abc']);
      for(const [n,o] of [['inexistente',{createWorker:()=>new Worker('./cbz/nao-existe.js',{type:'module'})}],['throw',{createWorker:()=>{throw new Error('bloqueado')}}],
        ['mudo',{createWorker:()=>new Worker(URL.createObjectURL(new Blob([''],{type:'text/javascript'}))),readyTimeout:300}]]){const x=H.createHasher(o);out[n]=[await x.hash(a),x.mode];x.close()}return out}""")
    for n, label in (('inexistente', 'script que não carrega'), ('throw', 'Worker bloqueado'), ('mudo', 'Worker que não responde')):
        ok(W + f'plano sem Worker: {label}', r[n][0].startswith('ba7816bf') and r[n][1] == 'inline')
    r = g.evaluate("""async()=>{let n=0;const src="postMessage({type:'ready'});onmessage=()=>{throw new Error('caiu')}";
      const x=H.createHasher({createWorker:()=>++n===1?new Worker(URL.createObjectURL(new Blob([src],{type:'text/javascript'}))):new Worker('./cbz/worker.js',{type:'module'})});
      const first=await fail(x.hash(new Blob(['abc']))),second=await x.hash(new Blob(['abc']));x.close();return{first,second,n,mode:x.mode}}""")
    ok(W + 'queda no meio: erro identificável e novo Worker na próxima', r['first'] == 'HashError:worker' and r['second'].startswith('ba7816bf') and r['n'] == 2)
    r = g.evaluate("async()=>{const x=mk(),p=fail(x.hash(new Blob([new Uint8Array(20000000)]),{blockSize:65536}));await new Promise(r=>setTimeout(r,50));x.close();return[await p,await fail(x.hash(new Blob([]))),x.active]}")
    ok(W + 'close() encerra o que está em andamento', r == ['AbortError:20', 'Error:', 0])
    # identidade do arquivo
    r = []
    for name, data in (('a.cbz', stored), ('renomeado.zip', stored), ('b.cbz', one_byte), ('c.cbz', packed)):
        g.set_input_files('#pick', write(name, data)); r.append(g.evaluate("async()=>h.hash(document.querySelector('#pick').files[0])"))
    ok('[Integração] hash dos bytes originais do CBZ, igual ao hashlib', r == [hashlib.sha256(x).hexdigest() for x in (stored, stored, one_byte, packed)])
    ok('[Integração] renomear não muda; um byte muda; recompactar muda', r[0] == r[1] and len({r[0], r[2], r[3]}) == 3)
    v = g.evaluate("async()=>{const f=document.querySelector('#pick').files[0],{openCbz}=await import('./cbz/pages.js');const z=await openCbz(f);return[z.pages.length,await h.hash(f)]}")
    ok('[Integração] o mesmo File é lido pelo openCbz e pelo hash', v == [1, hashlib.sha256(packed).hexdigest()])
    # 500 MiB do disco, medindo se a interface continua respondendo
    g.set_input_files('#pick', big)
    r = g.evaluate("""async()=>{const f=document.querySelector('#pick').files[0];let last=performance.now(),gap=0,ticks=0;const t=setInterval(()=>{const n=performance.now();gap=Math.max(gap,n-last);last=n;ticks++},16);
      const t0=performance.now();const hex=await h.hash(f);const ms=performance.now()-t0;clearInterval(t);return{hex,ms:Math.round(ms),gap:Math.round(gap),ticks,mib:f.size/1048576}}""")
    print(f"     500 MiB neste computador (não é o Galaxy A15): {r['ms']} ms no Worker; maior pausa da interface {r['gap']} ms")
    ok('[Integração] arquivo de 500 MiB: hash correto e interface respondendo (pausa < 250 ms)', r['hex'] == ref.hexdigest() and r['mib'] == 500 and r['gap'] < 250 and r['ticks'] > 20)
    r = g.evaluate("async()=>{h.close();const t0=performance.now();await S.hashBlob(document.querySelector('#pick').files[0]);return Math.round(performance.now()-t0)}")
    print(f"     mesmo arquivo sem Worker: {r} ms")
    ok('nenhum erro de JavaScript inesperado', not [e for e in errs if 'caiu' not in e]); br.close()
os.remove(big)
finish('SHA-256 (Chromium)')
