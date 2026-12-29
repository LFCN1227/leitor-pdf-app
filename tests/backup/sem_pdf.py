#!/usr/bin/env python3
"""Backup SEM PDFs: o registro volta mesmo sem arquivo, e o PDF pode ser anexado depois."""
import base64, hashlib, json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import *
from playwright.sync_api import sync_playwright
BASE = serve(8350); P = make_pdf('Sem.pdf', 5); A = open(P, 'rb').read()
OTHER = os.path.join(TMP, 'dif', 'Sem.pdf'); os.makedirs(os.path.dirname(OTHER)); open(OTHER, 'wb').write(A[:-1] + b' ')
with sync_playwright() as p:
    br = p.chromium.launch(); errs = []
    def page():
        c = br.new_context(service_workers='block', accept_downloads=True); g = c.new_page(); g.on('pageerror', lambda e: errs.append(str(e)))
        g.mode = 'ok'; g.answer = None
        g.on('dialog', lambda d: d.accept(g.answer) if d.type == 'prompt' else (d.accept() if g.mode == 'ok' else d.dismiss()))
        g.goto(BASE); g.wait_for_selector('#list .empty'); return c, g
    def toast(g, pattern): g.wait_for_function("p=>new RegExp(p).test(document.querySelector('#toast')?.textContent||'')", arg=pattern, timeout=15000); time.sleep(.6); return g.inner_text('#toast')
    def clear(g): g.evaluate("()=>{const t=document.querySelector('#toast');if(t)t.textContent=''}")
    def imp(g, path): clear(g); g.set_input_files('#file', path); return toast(g, 'importado|já está|anexado|Não foi')
    def rest(g, path): clear(g); g.set_input_files('#restore', path); return toast(g, '^(Restaurado|Falha)')
    def export(g, full, name):
        g.mode = 'ok' if full else 'cancel'; clear(g); g.click('#menuBtn')
        with g.expect_download() as dl: g.click('#exp')
        out = os.path.join(TMP, name); dl.value.save_as(out); g.mode = 'ok'; return out
    def leave(g): g.evaluate('history.back()'); g.wait_for_selector('#reader', state='hidden'); time.sleep(.6)
    def info(g, prefix): g.wait_for_function("p=>document.querySelector('#info').textContent.startsWith(p)", arg=prefix, timeout=10000); return True
    # origem: importa, lê até a página 3, marca, renomeia
    c, g = page(); imp(g, P); g.locator('.card').click(); info(g, '1/5'); g.click('#next'); g.click('#next'); info(g, '3/5'); g.click('#bm'); g.wait_for_function("document.querySelector('#bm').textContent==='★'"); time.sleep(.6); leave(g)
    g.answer = 'Meu livro'; g.click('.more'); g.wait_for_function("document.querySelector('.card b').textContent==='Meu livro'")
    meta = export(g, False, 'meta.json'); full = export(g, True, 'full.json'); src = dump(g); c.close()
    j = json.load(open(meta)); ok('exportação sem PDFs: registro, capa, sha256 e marcador presentes; file nulo', j['books'][0]['file'] is None and j['books'][0]['cover'] and j['books'][0]['sha256'] == hashlib.sha256(A).hexdigest() and len(j['marks']) == 1)
    keys = ('id', 'name', 'title', 'page', 'pct', 'pages', 'size', 'sha256', 'cover', 'last', 'added')
    same = lambda d: {k: d['books'][0].get(k) for k in keys} == {k: src['books'][0].get(k) for k in keys} and [(m['id'], m['page']) for m in d['marks']] == [(m['id'], m['page']) for m in src['marks']]
    # o cenário relatado: perfil limpo + backup sem PDFs
    c, g = page(); msg = rest(g, meta); d = dump(g)
    ok('perfil limpo: restaura o registro (não ignora)', msg.startswith('Restaurado: 1') and 'sem PDF' in msg and len(d['books']) == 1 and not d['files'])
    ok('título, capa, progresso e marcador recuperados', same(d))
    g.wait_for_selector('.card'); ok('biblioteca identifica que o PDF não está no aparelho', 'não está neste aparelho' in g.inner_text('.card'))
    clear(g); g.locator('.card').click(); m = toast(g, 'aparelho'); ok('tocar no livro avisa e não abre o leitor', 'importe' in m.lower() and g.locator('#reader').is_hidden())
    g.click('[data-tab=marks]'); g.wait_for_selector('[data-delmark]'); clear(g); g.locator('.row').click(); toast(g, 'aparelho'); ok('tocar no marcador também não abre o leitor', g.locator('#reader').is_hidden())
    g.click('[data-tab=lib]'); g.reload(); g.wait_for_selector('.card'); ok('registro persiste após recarregar', same(dump(g)))
    rest(g, meta); ok('restaurar o mesmo backup de novo não duplica', len(dump(g)['books']) == 1 and len(dump(g)['marks']) == 1)
    again = export(g, True, 'again.json'); c2, h = page(); rest(h, again); ok('exportar uma biblioteca sem arquivos e restaurar mantém tudo', same(dump(h))); c2.close()
    msg = imp(g, OTHER); d = dump(g); ok('PDF diferente com o mesmo nome e tamanho vira livro novo; o registro sem PDF fica intacto', len(d['books']) == 2 and len(d['files']) == 1 and d['files'][0]['id'] != src['books'][0]['id'])
    msg = imp(g, P); d = dump(g); b = [x for x in d['books'] if x['id'] == src['books'][0]['id']][0]
    ok('importar o PDF correto anexa ao registro (mesmo id, sem duplicar)', 'anexado' in msg and len(d['books']) == 2 and len(d['files']) == 2 and b['title'] == 'Meu livro' and b['page'] == 3)
    g.wait_for_selector('.card'); g.locator(f'.card[data-id="{b["id"]}"]').click(); ok('abre na página salva, com o marcador', info(g, '3/5') and g.inner_text('#bm') == '★'); leave(g)
    ok('depois disso, importar de novo é duplicata', 'já está' in imp(g, P)); c.close()
    # backup completo por cima do registro sem arquivo
    c, g = page(); rest(g, meta); msg = rest(g, full); d = dump(g)
    ok('backup completo depois do sem PDFs: anexa o arquivo, sem duplicar', len(d['books']) == 1 and len(d['files']) == 1 and same(d)); c.close()
    # o PDF já está no aparelho (outro id) e depois se restaura o backup sem PDFs
    c, g = page(); imp(g, P); own = dump(g)['books'][0]['id']; msg = rest(g, meta); d = dump(g)
    ok('PDF já importado + backup sem PDFs: não duplica; progresso, capa e marcador vão para o livro existente', len(d['books']) == 1 and d['books'][0]['id'] == own and d['books'][0]['page'] == 3 and [(m['bookId'], m['page']) for m in d['marks']] == [(own, 3)])
    rest(g, meta); ok('repetir não duplica marcadores', len(dump(g)['marks']) == 1); c.close()
    # excluído sem arquivo e reanexado
    c, g = page(); rest(g, meta); g.answer = 'EXCLUIR'; g.click('.more'); g.wait_for_selector('#list .empty'); imp(g, P); d = dump(g)
    ok('excluir um registro sem arquivo e importar o PDF reativa o mesmo registro', len(d['books']) == 1 and d['books'][0]['deletedAt'] is None and len(d['files']) == 1); c.close()
    # backup v1, sem sha256: registro volta; não há como provar que um PDF é o mesmo
    v1 = os.path.join(TMP, 'v1.json'); open(v1, 'w').write(json.dumps({'v': 1, 'books': [{'id': '1700000000000-ab', 'name': 'Sem.pdf', 'size': len(A), 'title': 'Antigo', 'pages': 5, 'page': 4, 'pct': 80, 'last': 3, 'added': 1, 'cover': None, 'file': None}], 'marks': [{'id': 'm1', 'bookId': '1700000000000-ab', 'page': 4, 'created': 2}]}))
    c, g = page(); rest(g, v1); d = dump(g); ok('v1 sem PDF e sem sha256: registro e marcador voltam', len(d['books']) == 1 and len(d['marks']) == 1 and d['books'][0]['page'] == 4)
    imp(g, P); d = dump(g); ok('sem sha256, nome e tamanho não bastam: o PDF entra como livro novo', len(d['books']) == 2 and d['files'][0]['id'] != '1700000000000-ab')
    rest(g, full); ok('e o registro antigo permanece sem arquivo', not any(f['id'] == '1700000000000-ab' for f in dump(g)['files'])); c.close()
    ok('nenhum erro de JavaScript', not errs)
finish('BACKUP SEM PDF')
