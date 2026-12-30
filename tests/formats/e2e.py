#!/usr/bin/env python3
"""Formatos no app: HQs semeadas no banco (ainda não há importação de CBZ) convivendo com PDFs."""
import hashlib, json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import *
from playwright.sync_api import sync_playwright
BASE = serve(8360); P = make_pdf('Fmt.pdf', 4); A = open(P, 'rb').read(); SHA = hashlib.sha256(A).hexdigest()
def seed(g, rec, data=None, mark=None):
    g.evaluate("""([rec,data,mark])=>new Promise(ok=>{const r=indexedDB.open('leitor-pdf');r.onsuccess=()=>{const t=r.result.transaction(['books','files','marks'],'readwrite');
      t.objectStore('books').put(rec);if(data)t.objectStore('files').put({id:rec.id,blob:new Blob([new Uint8Array(data)])});if(mark)t.objectStore('marks').put(mark);t.oncomplete=()=>{r.result.close();ok()}}})""", [rec, list(data) if data else None, mark])
def rec(i, **x): return {'id': i, 'name': i + '.cbz', 'title': i, 'size': 9, 'pages': 30, 'page': 7, 'pct': 23, 'last': 50, 'added': 1, 'cover': None, 'sha256': 'c' * 64, 'updatedAt': 2, 'progressAt': 2, 'deletedAt': None, 'syncPending': 1, **x}
def mk(i, book, page): return {'id': i, 'bookId': book, 'page': page, 'created': 3, 'updatedAt': 3, 'deletedAt': None, 'syncPending': 1}
with sync_playwright() as p:
    br = p.chromium.launch(); errs = []
    def page():
        c = br.new_context(service_workers='block', accept_downloads=True); g = c.new_page(); g.on('pageerror', lambda e: errs.append(str(e)))
        g.answer = None; g.full = True; g.on('dialog', lambda d: d.accept(g.answer) if d.type == 'prompt' else (d.accept() if g.full else d.dismiss()))
        g.goto(BASE); g.wait_for_selector('#list .empty'); return c, g
    def clear(g): g.evaluate("()=>{const t=document.querySelector('#toast');if(t)t.textContent=''}")
    def toast(g, pat): g.wait_for_function("p=>new RegExp(p).test(document.querySelector('#toast')?.textContent||'')", arg=pat, timeout=15000); time.sleep(.6); return g.inner_text('#toast')
    def rest(g, data):
        path = os.path.join(TMP, 'r.json'); open(path, 'w').write(data if isinstance(data, str) else json.dumps(data)); clear(g); g.set_input_files('#restore', path); return toast(g, '^(Restaurado|Falha)')
    def export(g, full):
        g.full = full; clear(g); g.click('#menuBtn')
        with g.expect_download() as dl: g.click('#exp')
        out = os.path.join(TMP, f'b{int(full)}.json'); dl.value.save_as(out); g.full = True; time.sleep(.4); return json.load(open(out)), g.inner_text('#toast')
    def card(g, i): return g.locator(f'.card[data-id="{i}"]')

    c, g = page(); g.set_input_files('#file', P); g.wait_for_selector('.card'); time.sleep(.8); pdf = dump(g)['books'][0]['id']
    pdf_only, _ = export(g, True)
    ok('biblioteca só com PDFs: backup continua v2, sem format nem pageOrder', pdf_only['v'] == 2 and not ({'format', 'pageOrder'} & set(pdf_only['books'][0])) and pdf_only['books'][0]['file'].startswith('data:application/pdf'))
    seed(g, rec('hq1', format='cbz', pageOrder=1), b'PK\x03\x04dados', mk('m1', 'hq1', 7)); seed(g, rec('outro', format='epub', sha256='e' * 64), b'x', mk('m2', 'outro', 2)); g.reload(); g.wait_for_selector('.card >> nth=2')
    ok('cartões: PDF sem rótulo novo; HQ e desconhecido identificados', 'HQ' not in card(g, pdf).inner_text() and 'só neste aparelho' in card(g, 'hq1').inner_text() and 'não suportado' in card(g, 'outro').inner_text())
    before = dump(g)
    for i, part in (('hq1', 'ainda não está disponível'), ('outro', 'não suporta')):
        clear(g); card(g, i).click(); toast(g, part); ok(f'abrir {i}: avisa e não abre o leitor de PDF', g.locator('#reader').is_hidden())
    g.click('[data-tab=marks]'); g.wait_for_selector('[data-delmark="m1"]'); clear(g); g.locator('.row[data-id="hq1"]').click(); toast(g, 'ainda não'); ok('abrir pelo marcador da HQ também é bloqueado', g.locator('#reader').is_hidden()); g.click('[data-tab=lib]')
    time.sleep(.5); ok('tentativas de abrir não mudam progresso nem marcadores', dump(g) == before)
    # exportação
    j, msg = export(g, True); by = {b['id']: b for b in j['books']}
    ok('backup completo com HQ é v3 e não embute o arquivo dela', j['v'] == 3 and by['hq1']['file'] is None and by['hq1']['format'] == 'cbz' and by['hq1']['pageOrder'] == 1 and by[pdf]['file'].startswith('data:application/pdf') and 'format' not in by[pdf] and 'HQ(s) sem o arquivo' in msg)
    ok('formato desconhecido fica fora do backup, com aviso, junto com seus marcadores', 'outro' not in by and [m['id'] for m in j['marks']] == ['m1'] and 'não suportado ficaram de fora' in msg)
    light, _ = export(g, False); ok('backup leve com HQ também é v3 e sem arquivos', light['v'] == 3 and all(b['file'] is None for b in light['books']))
    # restauração em perfil limpo
    c2, h = page(); msg = rest(h, j); d = dump(h); books = {b['id']: b for b in d['books']}
    ok('v3 em perfil limpo: HQ volta sem arquivo, com formato, progresso, total e marcador', 'HQ(s) sem o arquivo' in msg and books['hq1']['format'] == 'cbz' and books['hq1']['pageOrder'] == 1 and books['hq1']['page'] == 7 and books['hq1']['pages'] == 30 and [f['id'] for f in d['files']] == [pdf] and [m['bookId'] for m in d['marks']] == ['hq1'])
    h.wait_for_selector('.card >> nth=1'); ok('HQ restaurada aparece como sem arquivo', 'Arquivo não está neste aparelho' in card(h, 'hq1').inner_text())
    clear(h); card(h, pdf).click(); h.wait_for_function("document.querySelector('#info').textContent.startsWith('1/4')"); ok('PDF restaurado do v3 abre normalmente', True); h.evaluate('history.back()'); h.wait_for_selector('#reader', state='hidden'); time.sleep(.5)
    rest(h, j); ok('restaurar o v3 duas vezes não duplica', len(dump(h)['books']) == 2 and len(dump(h)['marks']) == 1); c2.close()
    # PDFs antigos e format explícito
    for v in (1, 2):
        c2, h = page(); rest(h, {'v': v, 'books': [{'id': 'velho', 'title': 'Velho', 'pages': 4, 'page': 3, 'pct': 75, 'file': None}], 'marks': [mk('mv', 'velho', 3) if v == 2 else {'id': 'mv', 'bookId': 'velho', 'page': 3, 'created': 1}]}); d = dump(h)
        ok(f'backup v{v} antigo, sem format, restaura como PDF com progresso e marcador', 'format' not in d['books'][0] and d['books'][0]['page'] == 3 and len(d['marks']) == 1); c2.close()
    c2, h = page(); rest(h, {'v': 2, 'books': [{'id': 'exp', 'title': 'E', 'pages': 4, 'format': 'pdf'}]}); ok('format "pdf" explícito restaura sem gravar o campo', 'format' not in dump(h)['books'][0]); c2.close()
    # rejeições não alteram nada
    before = dump(g)
    for nome, data in (('formato desconhecido', {'v': 3, 'books': [{'id': 'novo', 'title': 'n', 'pages': 1}, {'id': 'z', 'title': 'z', 'pages': 1, 'format': 'epub'}]}),
                       ('HQ sobre o id de um PDF', {'v': 3, 'books': [{'id': 'novo', 'title': 'n', 'pages': 1}, {'id': pdf, 'title': 'x', 'pages': 30, 'page': 9, 'format': 'cbz', 'pageOrder': 1}]}),
                       ('PDF sobre o id de uma HQ', {'v': 2, 'books': [{'id': 'hq1', 'title': 'x', 'pages': 4, 'page': 1}]}),
                       ('PDF com arquivo sobre o id de uma HQ', pdf_only | {'books': [pdf_only['books'][0] | {'id': 'hq1'}], 'marks': []})):
        msg = rest(g, data); ok(f'rejeita {nome}, sem alterar a biblioteca', msg.startswith('Falha') and dump(g) == before)
    # mesmo sha256 em formatos diferentes não se funde
    msg = rest(g, {'v': 3, 'books': [{'id': 'hqsha', 'title': 'H', 'pages': 9, 'page': 5, 'progressAt': 99999999999, 'format': 'cbz', 'pageOrder': 1, 'sha256': SHA}]}); d = {b['id']: b for b in dump(g)['books']}
    ok('HQ com o mesmo sha256 de um PDF não se funde com ele', 'hqsha' in d and d[pdf]['page'] == 1)
    # importar um PDF não toca em registro de HQ, mesmo com o mesmo sha256 e sem arquivo
    c2, h = page(); seed(h, rec('hqx', format='cbz', pageOrder=1, sha256=SHA, size=len(A), name='Fmt.pdf')); h.set_input_files('#file', P); h.wait_for_selector('.card >> nth=1'); time.sleep(.8); d = dump(h)
    ok('importar PDF cria um livro novo e não anexa nada à HQ', len(d['books']) == 2 and 'hqx' not in [f['id'] for f in d['files']] and [b for b in d['books'] if b['id'] == 'hqx'][0]['page'] == 7); c2.close()
    # operações genéricas continuam valendo para HQ
    g.reload(); g.wait_for_selector('.card'); g.answer = 'HQ renomeada'; card(g, 'hq1').locator('.more').click(); g.wait_for_function("document.body.textContent.includes('HQ renomeada')"); g.answer = 'EXCLUIR'; card(g, 'hq1').locator('.more').click(); card(g, 'hq1').wait_for(state='detached'); d = dump(g)
    ok('renomear e excluir funcionam em HQ sem apagar o arquivo', [b for b in d['books'] if b['id'] == 'hq1'][0]['deletedAt'] and any(f['id'] == 'hq1' for f in d['files']))
    ok('IndexedDB continua na versão 2', g.evaluate("()=>new Promise(o=>{const r=indexedDB.open('leitor-pdf');r.onsuccess=()=>{o(r.result.version);r.result.close()}})") == 2)
    ok('nenhum erro de JavaScript', not errs); c.close()
finish('FORMATOS (interface)')
