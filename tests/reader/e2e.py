#!/usr/bin/env python3
"""Leitor PDF sem conta: importação, erros, navegação, progresso, marcadores, renomear/excluir, offline e atualização do app instalado."""
import os, re, shutil, subprocess, sys, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common
from common import *
from playwright.sync_api import sync_playwright
from reportlab.pdfgen import canvas
from reportlab.lib.pdfencrypt import StandardEncryption
BASE = serve(8320); PDF = make_pdf('Leitura.pdf', 6)
BAD = os.path.join(TMP, 'ruim.pdf'); open(BAD, 'w').write('isto não é um pdf')
LOCK = os.path.join(TMP, 'senha.pdf'); c = canvas.Canvas(LOCK, encrypt=StandardEncryption('x')); c.drawString(1, 1, 'x'); c.save()
def info(pg, prefix): pg.wait_for_function("p=>document.querySelector('#info').textContent.startsWith(p)", arg=prefix, timeout=10000); return True
def toast(pg, part): pg.wait_for_function("p=>(document.querySelector('#toast')?.textContent||'').includes(p)", arg=part, timeout=10000); return True
def leave(pg): pg.evaluate('history.back()'); pg.wait_for_selector('#reader', state='hidden'); time.sleep(.5)
with sync_playwright() as p:
    br = p.chromium.launch(); ctx = br.new_context(viewport={'width': 390, 'height': 800}); pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    answers = []; pg.on('dialog', lambda d: d.accept(answers.pop(0)) if d.type == 'prompt' else d.accept())
    pg.goto(BASE); pg.wait_for_selector('#list .empty')
    pg.set_input_files('#file', PDF); pg.wait_for_selector('.card'); ok('importa PDF e cria card com capa', pg.locator('.card img').get_attribute('src').startswith('blob:'))
    pg.set_input_files('#file', PDF); ok('duplicata é recusada', toast(pg, 'já está na biblioteca') and pg.locator('.card').count() == 1)
    pg.set_input_files('#file', BAD); ok('arquivo inválido mostra erro', toast(pg, 'Não foi possível importar') and pg.locator('.card').count() == 1)
    pg.set_input_files('#file', LOCK); ok('PDF com senha mostra erro específico', toast(pg, 'protegido por senha') and pg.locator('.card').count() == 1)
    pg.locator('.card').click(); ok('abre na página 1', info(pg, '1/6'))
    pg.click('#next'); info(pg, '2/6'); pg.click('#prev'); ok('botões próxima/anterior', info(pg, '1/6'))
    pg.keyboard.press('ArrowRight'); ok('teclado', info(pg, '2/6'))
    pg.evaluate("()=>{const s=document.querySelector('#seek');s.value=5;s.dispatchEvent(new Event('change',{bubbles:true}));s.dispatchEvent(new Event('input',{bubbles:true}))}"); ok('barra de páginas', info(pg, '5/6'))
    answers.append('3'); pg.click('#info'); ok('ir para a página', info(pg, '3/6'))
    time.sleep(.8); w = pg.evaluate("document.querySelector('#cv').getBoundingClientRect().width"); pg.click('#zi'); time.sleep(.8); ok('zoom aumenta a página', pg.evaluate("document.querySelector('#cv').getBoundingClientRect().width") > w); pg.click('#zo')
    pg.click('#bm'); pg.wait_for_function("document.querySelector('#bm').textContent==='★'", timeout=5000); ok('marca a página', True); time.sleep(.5); leave(pg)
    pg.reload(); pg.wait_for_selector('.card'); ok('progresso persiste após recarregar', 'pág. 3/6' in pg.inner_text('.card'))
    pg.click('[data-tab=hist]'); pg.wait_for_selector('.row'); ok('histórico', 'Pág. 3 de 6' in pg.inner_text('#list'))
    pg.click('[data-tab=marks]'); pg.wait_for_selector('[data-delmark]'); pg.locator('.row').click(); ok('marcador abre na página marcada', info(pg, '3/6')); leave(pg)
    pg.click('[data-delmark]'); pg.wait_for_selector('#list .empty'); ok('remove marcador', True)
    pg.click('[data-tab=lib]'); pg.wait_for_selector('.card'); answers.append('Meu <b>título</b>'); pg.click('.more'); pg.wait_for_function("document.querySelector('.card b').textContent==='Meu <b>título</b>'"); ok('renomeia e mostra o título como texto', pg.locator('.card b b').count() == 0)
    answers.append('EXCLUIR'); pg.click('.more'); pg.wait_for_selector('#list .empty'); ok('exclui o livro', True)
    pg.set_input_files('#file', PDF); pg.wait_for_selector('.card'); ok('reimportar um excluído reativa o livro', pg.locator('.card').count() == 1)
    pg.evaluate('navigator.serviceWorker.ready'); time.sleep(1.5); pg.reload(); pg.wait_for_selector('.card'); ctx.set_offline(True); pg.reload(); pg.wait_for_selector('.card'); pg.locator('.card').click(); ok('offline: abre e lê', info(pg, '3/6')); ctx.set_offline(False)
    ok('nenhum erro de JavaScript', not errs); ctx.close()
    # atualização de quem já tem a versão publicada (commit base, cache v7) para esta versão, com dados salvos
    have_git = subprocess.run(['git', '-C', common.ROOT, 'cat-file', '-e', '6541a55'], capture_output=True).returncode == 0
    if have_git:
        site = os.path.join(TMP, 'site'); shutil.copytree(common.ROOT, site, ignore=shutil.ignore_patterns('.git', '__pycache__'))
        for f in ('app.js', 'sw.js'): open(os.path.join(site, f), 'wb').write(subprocess.check_output(['git', '-C', common.ROOT, 'show', '6541a55:' + f]))
        os.remove(os.path.join(site, 'backup.js'))
        srv = subprocess.Popen([sys.executable, os.path.join(site, 'tests/auth/static_site.py'), '--root', site, '--port', '8321', '--empty-config'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1.5); url = 'http://localhost:8321/leitor-pdf-app/'
        try:
            ctx = br.new_context(); pg = ctx.new_page(); pg.goto(url); pg.wait_for_selector('#list .empty'); pg.evaluate('navigator.serviceWorker.ready'); pg.set_input_files('#file', PDF); pg.wait_for_selector('.card'); pg.locator('.card').click(); info(pg, '1/6'); pg.click('#next'); info(pg, '2/6'); time.sleep(.5); leave(pg)
            for f in ('app.js', 'sw.js', 'backup.js'): shutil.copy(os.path.join(common.ROOT, f), os.path.join(site, f))
            pg.evaluate("navigator.serviceWorker.getRegistration().then(r=>r.update())"); new = 'leitor-pdf-app-' + re.search(r"PREFIX\+'(v\d+)'", open(os.path.join(common.ROOT, 'sw.js')).read()).group(1)
            pg.wait_for_function("v=>caches.keys().then(k=>k.includes(v)&&!k.includes('leitor-pdf-app-v7'))", arg=new, timeout=20000); time.sleep(1); pg.reload(); pg.wait_for_selector('.card')
            ok('[ATUALIZAÇÃO] v7 → versão atual preserva biblioteca e progresso', 'pág. 2/6' in pg.inner_text('.card'))
            ctx.set_offline(True); pg.reload(); pg.wait_for_selector('.card'); pg.locator('.card').click(); ok('[ATUALIZAÇÃO] offline após atualizar (backup.js no cache)', info(pg, '2/6')); ctx.close()
        finally: srv.terminate()
    else: print('AVISO: teste de atualização pulado (commit base ausente)')
finish('LEITOR (interface)')
