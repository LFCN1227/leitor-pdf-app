#!/usr/bin/env python3
"""Restauração no Chromium: ataques, atomicidade, compatibilidade v1/v2 e ida e volta."""
import base64, json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import *
from playwright.sync_api import sync_playwright
BASE = serve(8310); PDF = make_pdf('Original.pdf', 4); B64 = 'data:application/pdf;base64,' + base64.b64encode(open(PDF, 'rb').read()).decode()
def book(i, **x): return {'id': i, 'name': i + '.pdf', 'title': i, 'pages': 4, 'page': 2, 'pct': 50, 'added': 1, 'last': 5, 'file': B64, **x}
def restore(pg, data, raw=False):
    path = os.path.join(TMP, 'r.json'); open(path, 'w').write(data if raw else json.dumps(data))
    pg.evaluate("()=>{const t=document.querySelector('#toast');if(t)t.textContent=''}"); pg.set_input_files('#restore', path)
    pg.wait_for_function("/^(Restaurado|Falha)/.test(document.querySelector('#toast')?.textContent||'')", timeout=15000); time.sleep(.6)
    return pg.inner_text('#toast')
with sync_playwright() as p:
    br = p.chromium.launch()
    def page():
        c = br.new_context(service_workers='block', accept_downloads=True); g = c.new_page(); g.reqs = []; g.errs = []
        g.on('request', lambda r: g.reqs.append(r.url)); g.on('pageerror', lambda e: g.errs.append(str(e))); g.on('dialog', lambda d: d.accept())
        g.goto(BASE); g.wait_for_selector('#list .empty'); return c, g
    c, g = page(); g.set_input_files('#file', PDF); g.wait_for_selector('.card'); time.sleep(.8); before = dump(g); own = before['books'][0]['id']
    XSS = '"><img src=x onerror="window.__inj=1">'
    mk = lambda **x: {'id': 'm1', 'bookId': 'novo', 'page': 1, 'created': 1, **x}
    attacks = {f'livro.{k}': ([book('novo', **{k: XSS})], []) for k in ('pages', 'page', 'pct', 'id', 'sha256')}
    attacks.update({f'marcador.{k}': ([book('novo')], [mk(**{k: XSS})]) for k in ('page', 'id', 'bookId')})
    attacks.update({'capa remota': ([book('novo', cover='http://127.0.0.1:9/rastreio')], []), 'PDF remoto': ([book('novo', file=BASE + 'manifest.webmanifest?rastreio')], []),
        '2º livro inválido': ([book('novo'), {'title': 'sem id'}], []), 'base64 corrompido no 2º': ([book('novo'), book('outro', file='data:application/pdf;base64,@@@@')], []),
        '2º arquivo não é PDF': ([book('novo'), book('outro', file='data:application/pdf;base64,' + base64.b64encode(b'<html>').decode())], []),
        'sha256 não confere': ([book('novo', sha256='0' * 64)], []), 'outro PDF sobre id existente': ([book('novo'), book(own, file='data:application/pdf;base64,' + base64.b64encode(b'%PDF-outro').decode())], [])})
    for name, (books, marks) in attacks.items():
        msg = restore(g, {'v': 2, 'books': books, 'marks': marks})
        ok(f'[ATAQUE] {name}: rejeitado, sem execução, sem rede e biblioteca intacta', msg.startswith('Falha') and 'Nada foi alterado' in msg and not g.evaluate('window.__inj') and dump(g) == before and not any('rastreio' in u for u in g.reqs))
    ok('[ATAQUE] arquivo truncado: rejeitado e biblioteca intacta', restore(g, '{"v":2,"books":[', True).startswith('Falha') and dump(g) == before)
    # falha durante a GRAVAÇÃO (ex.: falta de espaço no 2º livro): a transação inteira é desfeita
    g.evaluate("""()=>{window.__put=IDBObjectStore.prototype.put;let n=0;IDBObjectStore.prototype.put=function(...a){if(this.name==='files'&&++n===2)throw new DOMException('sem espaço','QuotaExceededError');return window.__put.apply(this,a)}}""")
    msg = restore(g, {'v': 2, 'books': [book('um'), book('dois')], 'marks': []})
    ok('[FALHA] erro ao gravar o 2º livro desfaz também o 1º', msg.startswith('Falha') and dump(g) == before); g.evaluate('()=>{IDBObjectStore.prototype.put=window.__put}')
    ok('[FALHA] o leitor continua funcionando depois das rejeições', (g.locator('.card').first.click(), g.wait_for_selector('#reader', state='visible'), True)[-1] and not g.errs); c.close()
    # compatibilidade v1 (formato da primeira versão)
    c, g = page(); old = '1700000000000-a1b2c3'
    v1 = {'v': 1, 'books': [{'id': old, 'name': 'v.pdf', 'size': os.path.getsize(PDF), 'title': 'Antigo', 'pages': 4, 'page': 3, 'pct': 75, 'last': 9, 'added': 2, 'cover': None, 'file': B64}], 'marks': [{'id': '1700000000001-ff', 'bookId': old, 'page': 3, 'created': 3}]}
    msg = restore(g, v1); d = dump(g)
    ok('[v1] restaura livro, PDF, progresso e marcador', msg.startswith('Restaurado: 1') and d['books'][0]['page'] == 3 and d['files'][0]['blob'] == os.path.getsize(PDF) and d['marks'][0]['page'] == 3 and len(d['books'][0]['sha256']) == 64)
    g.locator('.card').click(); g.wait_for_function("document.querySelector('#info').textContent.startsWith('3/4')"); ok('[v1] abre na página salva com marcador ★', g.inner_text('#bm') == '★'); g.evaluate('history.back()'); g.wait_for_selector('#reader', state='hidden'); time.sleep(.5)
    # progresso sem PDF no backup atualiza o livro existente
    msg = restore(g, {'v': 2, 'books': [{'id': old, 'title': 'x', 'pages': 4, 'page': 4, 'pct': 100, 'last': 99, 'added': 2, 'file': None, 'cover': None}], 'marks': []})
    d2 = dump(g); ok('[LEVE] backup só de progresso atualiza a página e preserva título, capa e PDF', '1 progresso' in msg and d2['books'][0]['page'] == 4 and d2['books'][0]['title'] == 'Antigo' and len(d2['files']) == 1)
    # ida e volta: exportar (completo) e restaurar num navegador limpo
    g.click('#menuBtn')
    with g.expect_download() as dl: g.click('#exp')
    bk = os.path.join(TMP, 'full.json'); dl.value.save_as(bk); c2, h = page(); msg = restore(h, open(bk).read(), True); d3 = dump(h)
    same = lambda a, b: [{k: x.get(k) for k in ('id', 'title', 'page', 'pct', 'pages', 'sha256', 'size', 'cover')} for x in a['books']] == [{k: x.get(k) for k in ('id', 'title', 'page', 'pct', 'pages', 'sha256', 'size', 'cover')} for x in b['books']]
    ok('[IDA E VOLTA] backup exportado pelo app é aceito e reproduz livro, PDF e marcador', msg.startswith('Restaurado: 1') and same(d2, d3) and len(d3['files']) == 1 and len(d3['marks']) == 1); c2.close()
    # dado malicioso que JÁ esteja no banco (restaurado antes da correção) não é executado
    g.evaluate("""(x)=>new Promise(ok=>{const r=indexedDB.open('leitor-pdf');r.onsuccess=()=>{const t=r.result.transaction(['books','marks'],'readwrite'),s=t.objectStore('books'),m=t.objectStore('marks');
      s.getAll().onsuccess=e=>{const b=e.target.result[0];Object.assign(b,{pages:x,page:x,pct:x,cover:x});s.put(b);m.put({id:x,bookId:b.id,page:x,created:1,deletedAt:null})};t.oncomplete=()=>{r.result.close();ok()}}})""", XSS)
    g.reload(); g.wait_for_selector('.card')
    for tab in ('lib', 'hist', 'marks'): g.click(f'[data-tab={tab}]'); time.sleep(.4)
    ok('[BANCO JÁ AFETADO] biblioteca, histórico e marcadores exibem sem executar nada', not g.evaluate('window.__inj') and g.locator('#list img[onerror]').count() == 0 and not g.errs); c.close()
finish('BACKUP (interface)')
