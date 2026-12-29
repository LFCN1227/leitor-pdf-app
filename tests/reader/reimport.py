#!/usr/bin/env python3
"""Importação e reativação: só reutiliza um registro quando o conteúdo é comprovadamente o mesmo."""
import hashlib, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import *
from playwright.sync_api import sync_playwright
BASE = serve(8340); A = open(make_pdf('Base.pdf', 3), 'rb').read()
B = A[:-1] + b' '; BIG = A + b'\n% maior'   # B: mesmo tamanho, último byte diferente
assert A != B and len(A) == len(B) != len(BIG)
sha = lambda b: hashlib.sha256(b).hexdigest()
NO_SUBTLE = "Object.defineProperty(Crypto.prototype,'subtle',{get:()=>undefined})"
FAIL_READ = "()=>{const o=Blob.prototype.slice;Blob.prototype.slice=function(a,b,...r){if(a===0&&b===1048576)throw new Error('falha simulada');return o.call(this,a,b,...r)}}"
SNAP = """()=>new Promise(ok=>{const r=indexedDB.open('leitor-pdf');r.onsuccess=async()=>{const d=r.result,o={};for(const s of ['books','files','marks']){
  const v=await new Promise(y=>{const q=d.transaction(s).objectStore(s).getAll();q.onsuccess=()=>y(q.result)});
  o[s]={};for(const x of v){const c={...x};for(const k of ['blob','cover'])if(c[k])c[k]=Array.from(new Uint8Array(await c[k].arrayBuffer())).join(',');o[s][x.id]=c}}d.close();ok(o)}})"""
SEED = """([rec,bytes])=>new Promise(ok=>{const r=indexedDB.open('leitor-pdf');r.onsuccess=()=>{const t=r.result.transaction(['books','files','marks'],'readwrite');
  t.objectStore('books').put(rec);if(bytes)t.objectStore('files').put({id:rec.id,blob:new Blob([new Uint8Array(bytes)],{type:'application/pdf'})});
  t.objectStore('marks').put({id:'mk',bookId:rec.id,page:2,created:1,deletedAt:5});t.oncomplete=()=>{r.result.close();ok()}}})"""
bs = lambda b: ','.join(map(str, b))
with sync_playwright() as p:
    br = p.chromium.launch()
    def case(label, data, want, deleted=True, local_sha=None, stored=A, subtle=True, sabotage=None):
        c = br.new_context(service_workers='block'); g = c.new_page(); errs = []; g.on('pageerror', lambda e: errs.append(str(e)))
        if not subtle: g.add_init_script(NO_SUBTLE)
        g.goto(BASE); g.wait_for_selector('#list .empty')
        g.evaluate(SEED, [{'id': 'aaa', 'name': 'livro.pdf', 'size': len(A), 'title': 'Antigo', 'pages': 3, 'page': 2, 'pct': 67, 'last': 0, 'added': 1, 'cover': None, 'sha256': local_sha, 'deletedAt': 5 if deleted else None}, list(stored) if stored else None])
        if sabotage: g.evaluate(sabotage)
        before = g.evaluate(SNAP); path = os.path.join(TMP, 'livro.pdf'); open(path, 'wb').write(data)
        g.set_input_files('#file', path); g.wait_for_function("/importado|já está|Não foi possível/.test(document.querySelector('#toast')?.textContent||'')", timeout=15000); time.sleep(.8)
        s = g.evaluate(SNAP); old = s['books']['aaa']; new = [b for i, b in s['books'].items() if i != 'aaa']
        intact = old == before['books']['aaa'] and s['files'].get('aaa') == before['files'].get('aaa') and s['marks'] == before['marks']
        want_sha = sha(data) if subtle else None
        if want == 'reativa':
            good = not new and old['deletedAt'] is None and old['sha256'] == (local_sha or want_sha) and old['page'] == 2 and s['files'] == before['files']
        elif want == 'novo':
            good = intact and len(new) == 1 and new[0]['deletedAt'] is None and new[0]['sha256'] == want_sha and new[0]['id'] != 'aaa' and s['files'][new[0]['id']]['blob'] == bs(data) and len(s['files']) == len(before['files']) + 1
        elif want == 'anexa':
            good = not new and old['deletedAt'] is None and old['sha256'] == local_sha and old['page'] == 2 and old['title'] == 'Antigo' and s['files']['aaa']['blob'] == bs(data)
        else: good = intact and not new and 'já está' in g.inner_text('#toast')
        ok(label, good and not errs)
        if not good: print('    ', g.inner_text('#toast'), {i: (b['deletedAt'], str(b['sha256'])[:8]) for i, b in s['books'].items()})
        c.close()
    case('excluído sem sha256, conteúdo idêntico: reativa e grava o hash', A, 'reativa')
    case('excluído sem sha256, mesmo nome e tamanho, conteúdo diferente: cria novo e preserva o antigo', B, 'novo')
    case('excluído sem sha256, mesmo nome e tamanho diferente: cria novo', BIG, 'novo')
    case('excluído com sha256 válido, idêntico: reativa', A, 'reativa', local_sha=sha(A))
    case('excluído com sha256 válido, conteúdo diferente: cria novo', B, 'novo', local_sha=sha(A))
    case('excluído com sha256 incorreto (dano anterior): não reativa o arquivo diferente', B, 'novo', local_sha=sha(B))
    case('sem crypto.subtle, idêntico: reativa, sem hash', A, 'reativa', subtle=False)
    case('sem crypto.subtle, diferente: cria novo', B, 'novo', subtle=False)
    case('sem crypto.subtle, registro com sha256, diferente: cria novo', B, 'novo', subtle=False, local_sha=sha(A))
    case('erro ao comparar: não reutiliza o registro antigo', A, 'novo', sabotage=FAIL_READ)
    case('excluído sem sha256 e sem arquivo: não reutiliza', A, 'novo', stored=None)
    case('ativo sem sha256, idêntico: informa que já está na biblioteca', A, 'duplicado', deleted=False)
    case('ativo sem sha256, conteúdo diferente: importa como novo', B, 'novo', deleted=False)
    case('ativo com sha256 válido, idêntico: já está na biblioteca', A, 'duplicado', deleted=False, local_sha=sha(A))
    case('registro ativo sem arquivo com o mesmo sha256: anexa o PDF ao registro', A, 'anexa', deleted=False, local_sha=sha(A), stored=None)
    case('registro excluído sem arquivo com o mesmo sha256: anexa e reativa', A, 'anexa', local_sha=sha(A), stored=None)
finish('IMPORTAÇÃO E REATIVAÇÃO')
