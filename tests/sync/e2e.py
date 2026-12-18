#!/usr/bin/env python3
"""Testes de INTERFACE da sincronização (Playwright/Chromium, 2 "aparelhos" = 2 perfis) contra o servidor SIMULADO
(mock_supabase.py). NÃO usam o Supabase real. O app é servido sob /leitor-pdf-app/ com um config.js de TESTE."""
import json, os, shutil, subprocess, sys, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
KEY = 'sb_publishable_test_key_000000'; MOCK = 'http://localhost:9100'; BASE = 'http://localhost:8200/leitor-pdf-app/'
TMP = tempfile.mkdtemp(prefix='sync_e2e_'); SHOTS = os.environ.get('SHOTS', os.path.join(TMP, 'shots')); os.makedirs(SHOTS, exist_ok=True)
EM, PW = 'leitora@example.com', 'senha-Segura-123'
R, procs, errs = [], [], []
def ok(n, c, x=''): R.append((n, bool(c))); print(('PASS ' if c else 'FAIL ') + n + (f'  [{x}]' if not c and x else ''))
def sp(*a): p = subprocess.Popen([sys.executable, *a], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); procs.append(p); return p
def wait(url, t=15):
    for _ in range(int(t / .3)):
        try: urllib.request.urlopen(url, timeout=1); return
        except Exception: time.sleep(.3)
    raise RuntimeError(url)
def post(path, body=None): return json.load(urllib.request.urlopen(urllib.request.Request(MOCK + path, data=json.dumps(body or {}).encode(), headers={'Content-Type': 'application/json'}, method='POST')))
def srv(): return json.load(urllib.request.urlopen(MOCK + '/__rest/state'))
def until(cond, t=25):
    for _ in range(int(t / .4)):
        try:
            if cond(): return True
        except Exception: pass
        time.sleep(.4)
    return False
def make_pdf(path, pages):
    from reportlab.pdfgen import canvas; from reportlab.lib.pagesizes import A4
    c = canvas.Canvas(path, pagesize=A4)
    for i in range(1, pages + 1): c.setFont('Helvetica-Bold', 120); c.drawString(150, 420, f'P{i}'); c.showPage()
    c.save()
PDF = os.path.join(TMP, 'Livro Teste.pdf'); make_pdf(PDF, 8)
PDF2 = os.path.join(TMP, 'Segundo Livro.pdf'); make_pdf(PDF2, 3)
def launch(p, name, vp=(412, 860)):
    d = os.path.join(TMP, 'ud_' + name); shutil.rmtree(d, ignore_errors=True)
    ctx = p.chromium.launch_persistent_context(d, viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=2, accept_downloads=True)
    pg = ctx.pages[0] if ctx.pages else ctx.new_page(); pg.on('pageerror', lambda e: errs.append('PE ' + str(e))); pg.on('dialog', lambda d: d.accept()); return ctx, pg
def state(pg): return pg.get_attribute('#accBtn', 'data-state')
def sync_state(pg): return pg.get_attribute('#accBtn', 'data-sync')
def wait_state(pg, s, t=10000): pg.wait_for_function(f"document.querySelector('#accBtn').dataset.state==='{s}'", timeout=t)
def open_dlg(pg): pg.click('#accBtn'); pg.wait_for_selector('#authDlg[open]'); time.sleep(.3)
def close_dlg(pg): pg.keyboard.press('Escape'); time.sleep(.2)
def signup(pg, em, opened=False):
    if not opened: open_dlg(pg)
    pg.click('#authDlg [data-act=view-up]'); pg.fill('#ae', em); pg.fill('#ap', PW); pg.fill('#ap2', PW); pg.click('#fUp .primary'); wait_state(pg, 'authenticated'); close_dlg(pg)
def login(pg, em):
    open_dlg(pg); pg.fill('#ae', em); pg.fill('#ap', PW); pg.click('#fIn .primary'); wait_state(pg, 'authenticated'); close_dlg(pg)
def idb(pg):
    return pg.evaluate("""()=>new Promise(ok=>{const r=indexedDB.open('leitor-pdf');r.onsuccess=()=>{const d=r.result,o={};let n=0;for(const s of ['books','marks','files']){d.transaction(s).objectStore(s).getAll().onsuccess=e=>{o[s]=e.target.result.map(x=>({...x,blob:undefined,cover:undefined,file:undefined}));if(++n===3){d.close();ok(o)}}}}})""")
def read_to(pg, n):   # abre o 1º livro e vai até a página n (sem esperar a rede)
    pg.locator('.card').first.click(); pg.wait_for_selector('#reader', state='visible'); time.sleep(.8)
    cur = int(pg.inner_text('#info').split('/')[0])
    for _ in range(abs(n - cur)): pg.click('#next' if n > cur else '#prev'); time.sleep(.15)
    pg.wait_for_function(f"document.querySelector('#info').textContent.startsWith('{n}/')"); time.sleep(.6)
def back(pg): pg.evaluate('history.back()'); pg.wait_for_selector('#reader', state='hidden'); time.sleep(.5)
def box(pg): open_dlg(pg); t = pg.inner_text('#syncBox'); return t
def main():
    with sync_playwright() as p:
        post('/__reset', {'confirm_email': False}); post('/__rest/reset')
        # ===== aparelho A =====
        ctxA, A = launch(p, 'A'); A.goto(BASE); A.wait_for_selector('#list'); wait_state(A, 'signedOut')
        signup(A, EM)
        A.set_input_files('#file', PDF); A.wait_for_selector('.card')
        ok('[UI] sincronização inicial: o livro importado sobe sozinho (sem apertar nada) com título, nome, páginas e sha256', until(lambda: len(srv()['books']) == 1) and (lambda b: b['title'] == 'Livro Teste' and b['pages'] == 8 and len(b['sha256'] or '') == 64)(srv()['books'][0]))
        ok('[UI-ENVIO] o PDF é enviado sozinho ao Storage e file_path só é gravado depois (1 objeto, linha com file_path)', until(lambda: len(srv()['objects']) == 1 and srv()['books'][0]['file_path'] is not None))
        o, bk0 = srv()['objects'][0], srv()['books'][0]
        ok('[UI-ENVIO] caminho = <user_id>/<book_id>.pdf, mesmo tamanho do arquivo importado, application/pdf', o['name'] == f"{bk0['user_id']}/{bk0['id']}.pdf" and bk0['file_path'] == o['name'] and o['size'] == os.path.getsize(PDF) and o['ctype'] == 'application/pdf')
        ok('[UI-ENVIO] selo "na nuvem" no cartão e PDF local preservado no IndexedDB', until(lambda: 'na nuvem' in A.inner_text('.card .cloudtag')) and len(idb(A)['files']) == 1 and idb(A)['books'][0].get('cloudFile'))
        read_to(A, 3); A.click('#bm'); time.sleep(.5); back(A)
        ok('[UI] leitura até a pág. 3 e marcador criado chegam ao servidor (debounce) com revisões', until(lambda: srv()['books'][0]['page'] == 3 and len(srv()['marks']) == 1 and srv()['books'][0]['progress_rev'] >= 2))
        ok('[UI] botão de conta indica "ok"', until(lambda: sync_state(A) == 'ok'))
        t = box(A); A.screenshot(path=f'{SHOTS}/1_sync_ok_mobile.png')
        ok('[UI] painel mostra "Tudo sincronizado" e a data da última sincronização (não "nunca")', 'Tudo sincronizado' in t and 'nunca' not in t and A.is_visible('#syncBox [data-sync-act=now]'))
        ok('[UI-ENVIO] painel "PDFs na nuvem": 1 enviado(s), 0 pendente(s), aviso de que o original fica no aparelho e opção automática ligada', 'PDFs na nuvem' in t and '1 enviado(s)' in t and '0 pendente(s)' in t and 'continua neste aparelho' in t and A.is_checked('#upAuto'))
        ok('[UI] painel informa que os PDFs originais continuam no aparelho', 'continuam salvos neste aparelho' in A.inner_text('#authBody')); close_dlg(A)
        # ----- offline -----
        ctxA.set_offline(True); read_to(A, 5); back(A)
        ok('[OFFLINE] progresso (pág. 5) salvo no IndexedDB mesmo sem conexão, pendente de envio', until(lambda: any(b['page'] == 5 and b['syncPending'] == 1 for b in idb(A)['books']), 8))
        ok('[OFFLINE] status "offline" no botão e servidor ainda na pág. 3', until(lambda: sync_state(A) == 'offline', 20) and srv()['books'][0]['page'] == 3)
        t = box(A); A.screenshot(path=f'{SHOTS}/2_sync_offline_mobile.png'); ok('[OFFLINE] painel explica que as alterações estão salvas e serão enviadas', 'Sem conexão' in t and 'salvas neste aparelho' in t); close_dlg(A)
        ctxA.set_offline(False); A.evaluate("dispatchEvent(new Event('online'))")
        ok('[OFFLINE] conexão de volta: a pág. 5 sobe sozinha e o status volta a "ok"', until(lambda: srv()['books'][0]['page'] == 5 and sync_state(A) == 'ok', 30))
        # ===== aparelho B (mesmos ids via backup completo) =====
        A.click('#menuBtn'); 
        with A.expect_download() as dl: A.click('#exp')
        bk = os.path.join(TMP, 'backup.json'); dl.value.save_as(bk); (A.click('#close') if A.is_visible('#menu[open]') else None)
        ctxB, B = launch(p, 'B', (1100, 800)); B.goto(BASE); B.wait_for_selector('#list'); wait_state(B, 'signedOut'); login(B, EM)
        B.click('#menuBtn'); B.set_input_files('#restore', bk); B.wait_for_selector('.card', timeout=15000)
        if B.is_visible('#menu[open]'): B.click('#close')
        ok('[2 APARELHOS] B restaurou o backup (mesmo id) e sincronizou SEM duplicar o livro nem criar conflito', until(lambda: sync_state(B) == 'ok', 30) and len(srv()['books']) == 1 and len(srv()['marks']) == 1)
        ok('[2 APARELHOS-ENVIO] B adota o file_path que já existe: continua 1 objeto e 1 único POST de upload no total; PDF local de B preservado', until(lambda: idb(B)['books'][0].get('cloudFile')) and len(srv()['objects']) == 1 and len([l for l in srv()['log'] if l['t'] == 'storage' and l['m'] == 'POST']) == 1 and len(idb(B)['files']) == 1)
        bb = idb(B); ok('[2 APARELHOS] B guarda o vínculo com a nuvem (revisões) e o marcador veio junto', bb['books'][0].get('remote') and bb['books'][0]['page'] == 5 and len([m for m in bb['marks'] if not m.get('deletedAt')]) == 1)
        ok('[BACKUP] o arquivo de backup NÃO contém o estado de sincronização (remote/syncHold)', '"remote"' not in open(bk, encoding='utf-8').read() and 'syncHold' not in open(bk, encoding='utf-8').read())
        # ----- conflito de revisão (B offline lê pág. 2; A lê pág. 7) -----
        ctxB.set_offline(True); read_to(B, 2); back(B)
        read_to(A, 7); back(A); ok('[CONFLITO] A envia pág. 7', until(lambda: srv()['books'][0]['page'] == 7))
        ctxB.set_offline(False); B.evaluate("dispatchEvent(new Event('online'))")
        ok('[CONFLITO] B volta online: detecta conflito, NÃO sobrescreve o servidor (continua pág. 7) e mantém a pág. 2 local', until(lambda: sync_state(B) == 'conflict', 30) and srv()['books'][0]['page'] == 7 and any(b['page'] == 2 for b in idb(B)['books']))
        t = box(B); B.screenshot(path=f'{SHOTS}/3_conflito_painel.png'); ok('[CONFLITO] painel mostra "Resolver conflitos (1)"', 'conflito' in t and B.is_visible('#syncBox [data-sync-act=conflicts]'))
        B.click('#syncBox [data-sync-act=conflicts]'); B.wait_for_selector('#syncDlg[open]'); time.sleep(.3); B.screenshot(path=f'{SHOTS}/4_conflito_dialogo.png')
        dt = B.inner_text('#syncDlg'); ok('[CONFLITO] diálogo mostra as duas versões (pág. 2 deste aparelho × pág. 7 do outro)', 'pág. 2' in dt and 'pág. 7' in dt and 'Livro Teste' in dt)
        B.click('#syncDlg [data-sync-resolve=remote]'); ok('[CONFLITO] "Usar o outro aparelho": B vai para a pág. 7 e o conflito some', until(lambda: any(b['page'] == 7 for b in idb(B)['books']) and 'Nenhum conflito' in B.inner_text('#syncDlg')))
        B.evaluate("document.querySelectorAll('dialog[open]').forEach(d=>d.close())"); time.sleep(.3)
        # ----- troca de conta no mesmo aparelho -----
        open_dlg(B); B.click('#authDlg [data-act=logout]'); wait_state(B, 'signedOut'); close_dlg(B)
        B.set_input_files('#file', PDF2); B.wait_for_function("document.querySelectorAll('.card').length===2", timeout=15000)   # 2º PDF importado SEM sessão: fica só local
        signup(B, 'outra@example.com'); n0 = len(srv()['books']); no0 = len(srv()['objects'])
        ok('[CONTAS] entrar com OUTRA conta no mesmo aparelho: sincronização bloqueada, nada enviado e biblioteca local intacta', until(lambda: sync_state(B) == 'blocked', 25) and len(srv()['books']) == n0 and len(idb(B)['books']) == 2 and len(idb(B)['files']) == 2)
        time.sleep(3); bB = idb(B)['books']
        ok('[CONTAS-ENVIO] com a conta errada nenhum PDF é enviado (1 objeto só, o 2º livro continua sem cloudFile) e o selo não afirma "na nuvem" para ele', len(srv()['objects']) == no0 == 1 and not [x for x in bB if x['name'].startswith('Segundo') and x.get('cloudFile')] and all(f['id'] for f in idb(B)['files']))
        t = box(B); B.screenshot(path=f'{SHOTS}/5_conta_diferente.png'); ok('[CONTAS] painel explica e oferece vincular de forma explícita', 'OUTRA conta' in t and B.is_visible('#syncBox [data-sync-act=relink]')); close_dlg(B)
        ok('[GERAL] nenhum erro de JavaScript na página nos 2 aparelhos', not errs, str(errs[:3]))
        ctxA.close(); ctxB.close()
if __name__ == '__main__':
    sp(os.path.join(HERE, 'mock_supabase.py'), '--port', '9100', '--key', KEY, '--head-missing', os.environ.get('HEAD_MISSING', '404'))
    sp(os.path.join(ROOT, 'tests', 'auth', 'static_site.py'), '--root', ROOT, '--port', '8200', '--key', KEY)
    try: wait(MOCK + '/__rest/state'); wait(BASE); main()
    finally:
        for q in procs: q.terminate()
    bad = [n for n, c in R if not c]; print(f'\nINTERFACE (servidor SIMULADO, HEAD ausente={os.environ.get('HEAD_MISSING', '404')}): {len(R) - len(bad)}/{len(R)} OK; capturas em {SHOTS}'); sys.exit(1 if bad else 0)
