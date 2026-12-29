#!/usr/bin/env python3
"""Testes de INTERFACE (Playwright/Chromium) contra o Supabase SIMULADO (mock_gotrue.py). NÃO usam o Supabase real.
O app é servido sob o subcaminho /leitor-pdf-app/ (simula GitHub Pages de projeto; NÃO é HTTPS nem github.io).
Requer: pip install playwright flask reportlab && playwright install chromium"""
import re
import base64, json, os, shutil, subprocess, sys, tempfile, time, urllib.error, urllib.request
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
KEY = 'sb_publishable_test_key_000000'; MOCK = 'http://localhost:9100'; BASE = 'http://localhost:8200/leitor-pdf-app/'
SVC = 'eyJhbGciOiJIUzI1NiJ9.' + base64.urlsafe_b64encode(json.dumps({'role': 'service_role'}).encode()).decode().rstrip('=') + '.assinatura'
TMP = tempfile.mkdtemp(prefix='auth_e2e_'); SHOTS = os.environ.get('SHOTS', os.path.join(TMP, 'shots')); os.makedirs(SHOTS, exist_ok=True)
EM, PW, PW2 = 'leitora@example.com', 'senha-Segura-123', 'nova-Senha-456'
R, procs = [], []
def ok(n, c, x=''): R.append((n, bool(c))); print(('PASS ' if c else 'FAIL ') + n + (f'  [{x}]' if not c and x else ''))
def sp(*a):
    p = subprocess.Popen([sys.executable, *a], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); procs.append(p); return p
def wait(url, t=15):
    for _ in range(int(t / .3)):
        try: urllib.request.urlopen(url, timeout=1); return
        except Exception: time.sleep(.3)
    raise RuntimeError('servidor não subiu: ' + url)
def ctl(path, body=None):
    rq = urllib.request.Request(MOCK + path, data=json.dumps(body or {}).encode(), headers={'Content-Type': 'application/json'}, method='POST'); return json.load(urllib.request.urlopen(rq))
def get(path): return json.load(urllib.request.urlopen(MOCK + path))
def make_pdf(path, pages):
    from reportlab.pdfgen import canvas; from reportlab.lib.pagesizes import A4
    c = canvas.Canvas(path, pagesize=A4)
    for i in range(1, pages + 1): c.setFont('Helvetica-Bold', 120); c.drawString(150, 420, f'P{i}'); c.showPage()
    c.save()
PDF = os.path.join(TMP, 'Livro Teste.pdf'); make_pdf(PDF, 6)
NONBLANK = "()=>{const c=document.querySelector('#cv');const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let k=0;for(let i=0;i<d.length;i+=400)if(d[i]<100)k++;return k>20}"
errs = []
def launch(p, ud, vp=(412, 860)):
    ctx = p.chromium.launch_persistent_context(ud, viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=2, has_touch=vp[0] < 600)
    pg = ctx.pages[0] if ctx.pages else ctx.new_page(); pg.on('pageerror', lambda e: errs.append('PE ' + str(e))); pg.on('dialog', lambda d: d.accept()); return ctx, pg
def state(pg): return pg.get_attribute('#accBtn', 'data-state')
def wait_state(pg, s, t=8000): pg.wait_for_function(f"document.querySelector('#accBtn').dataset.state==='{s}'", timeout=t)
def logout(pg):
    pg.click('#authDlg [data-act=logout]'); wait_state(pg, 'signedOut'); pg.wait_for_function("document.querySelector('#authMsg').textContent.includes('saiu')")
def open_dlg(pg): pg.click('#accBtn'); pg.wait_for_selector('#authDlg[open]'); time.sleep(.2)
def msg(pg): return pg.inner_text('#authMsg') if pg.is_visible('#authMsg') else ''
def tab(pg, v): pg.click(f'#authDlg [data-act=view-{v}]'); time.sleep(.15)
def submit(pg, form): pg.click(f'#{form} .primary')
def storage(pg): return pg.evaluate('()=>({...localStorage})')
def ud(n): d = os.path.join(TMP, 'ud_' + n); shutil.rmtree(d, ignore_errors=True); return d
def logcount(path): return len([x for x in get('/__log') if x['p'] == path])
def fresh(**cfg): ctl('/__reset', {'confirm_email': True, **cfg})

sp(os.path.join(HERE, 'mock_gotrue.py'), '--port', '9100', '--key', KEY, '--site-url', BASE)
for port, extra in ((8200, []), (8201, ['--empty-config']), (8202, ['--key', SVC])):
    sp(os.path.join(HERE, 'static_site.py'), '--root', ROOT, '--port', str(port), '--key', KEY, *extra)
for u in (MOCK + '/__log', BASE, 'http://localhost:8201/leitor-pdf-app/', 'http://localhost:8202/leitor-pdf-app/'): wait(u)
ctl('/__reset')   # estado limpo (inclusive o log de requisições)

def main():
  with sync_playwright() as p:
      # ===== [T11/T12] leitor sem conta: config vazio (nada configurado) =====
      ctx, pg = launch(p, ud('semconfig')); pg.goto('http://localhost:8201/leitor-pdf-app/'); pg.wait_for_selector('#list'); wait_state(pg, 'disabled')
      ok('[T11] config.js vazio: botão de conta fica "disabled" e o leitor abre normalmente', state(pg) == 'disabled' and 'Nenhum livro' in pg.inner_text('#list'))
      open_dlg(pg); ok('[T11] diálogo explica "Conta indisponível" e que o uso local continua', 'Conta indisponível' in pg.inner_text('#authBody') and 'continuam funcionando' in pg.inner_text('#authBody')); pg.keyboard.press('Escape')
      pg.set_input_files('#file', PDF); pg.wait_for_selector('.card'); pg.locator('.card').click(); pg.wait_for_function("document.querySelector('#info').textContent.startsWith('1/6')"); time.sleep(.5)
      ok('[T11] importar e LER PDF sem conta/sem login (sem Supabase configurado)', pg.evaluate(NONBLANK)); pg.click('#next'); pg.click('#next'); pg.wait_for_function("document.querySelector('#info').textContent.startsWith('3/6')")
      ok('[T11] PDF.js, progresso e navegação intactos', True); pg.evaluate('history.back()'); pg.wait_for_selector('#reader', state='hidden'); time.sleep(.5)
      pg.evaluate("navigator.serviceWorker.ready"); time.sleep(1.2); ctx.set_offline(True); pg.reload(); pg.wait_for_selector('.card', timeout=8000); pg.locator('.card').click(); pg.wait_for_function("document.querySelector('#info').textContent.startsWith('3/6')"); time.sleep(.5)
      ok('[T11] TOTALMENTE offline e sem conta: abre o app, retoma na pág. 3 e renderiza o PDF', pg.evaluate(NONBLANK)); ctx.set_offline(False); ctx.close()
      # ===== chave service_role no config.js =====
      ctx, pg = launch(p, ud('svc')); pg.goto('http://localhost:8202/leitor-pdf-app/'); pg.wait_for_selector('#list'); wait_state(pg, 'disabled'); open_dlg(pg)
      ok('[SEG] config.js com chave service_role: conta DESATIVADA com aviso claro, NENHUMA requisição ao Supabase e o leitor segue normal', 'service_role' in pg.inner_text('#authBody') and len(get('/__log')) == 0); ctx.close()

      # ===== [T1-T6] cadastro, confirmação, login, logout (interface) =====
      fresh(); ctx, pg = launch(p, ud('main')); pg.goto(BASE); pg.wait_for_selector('#list'); wait_state(pg, 'signedOut')
      ok('[T12] app carregado no subcaminho /leitor-pdf-app/ (config.js, auth.js e auth-ui.js do próprio subcaminho); estado inicial "desconectado"', state(pg) == 'signedOut' and 'leitor-pdf-app' in pg.url)
      open_dlg(pg); pg.screenshot(path=f'{SHOTS}/1_entrar_mobile.png'); tab(pg, 'up')
      pg.fill('#ae', 'sem-arroba'); pg.fill('#ap', PW); pg.fill('#ap2', PW); submit(pg, 'fUp'); time.sleep(.3)
      ok('[T2] cadastro com e-mail inválido: mensagem clara, sem enviar à rede', 'e-mail válido' in msg(pg) and logcount('/auth/v1/signup') == 0)
      pg.fill('#ae', EM); pg.fill('#ap', 'curta'); pg.fill('#ap2', 'curta'); submit(pg, 'fUp'); time.sleep(.3)
      ok('[T3] cadastro com senha curta: mensagem clara, sem enviar à rede', 'pelo menos 8' in msg(pg) and logcount('/auth/v1/signup') == 0)
      pg.fill('#ap', PW); pg.fill('#ap2', PW + 'x'); submit(pg, 'fUp'); time.sleep(.3); ok('[T3] senhas diferentes: "As senhas não conferem."', 'não conferem' in msg(pg))
      pg.check('#authDlg input[name=showpw]'); ok('[UI] "Mostrar senha" alterna o tipo do campo', pg.get_attribute('#ap', 'type') == 'text'); pg.uncheck('#authDlg input[name=showpw]')
      pg.fill('#ap2', PW); submit(pg, 'fUp'); pg.wait_for_selector('text=Confirme seu e-mail'); pg.screenshot(path=f'{SHOTS}/2_confirmar_email.png')
      ok('[T1] cadastro válido (confirmação ON): tela "Confirme seu e-mail" com o endereço; continua desconectado', EM in pg.inner_text('#authBody') and state(pg) == 'signedOut')
      ok('[T1] o app pediu o link com redirect_to = URL do app no subcaminho', get('/__outbox')[-1]['link'].count('redirect_to=http%3A%2F%2Flocalhost%3A8200%2Fleitor-pdf-app%2F') == 1, get('/__outbox')[-1]['link'])
      tab_in = pg.click('#authDlg [data-act=view-in]'); pg.fill('#ae', EM); pg.fill('#ap', PW); submit(pg, 'fIn'); pg.wait_for_function("document.querySelector('#authMsg').textContent.includes('Confirme seu e-mail')")
      ok('[T4] login antes de confirmar o e-mail: mensagem "Confirme seu e-mail antes de entrar"', state(pg) == 'signedOut')
      pg.keyboard.press('Escape'); pg.goto(get('/__outbox')[-1]['link']); pg.wait_for_selector('#authDlg[open]'); wait_state(pg, 'authenticated')
      ok('[T1] link de confirmação do e-mail: volta ao app (subcaminho) conectado, com aviso "E-mail confirmado"', 'E-mail confirmado' in msg(pg) and EM in pg.inner_text('#authBody') and pg.url.startswith(BASE))
      ok('[SEG] tokens NÃO ficam na URL/histórico depois do redirect (#access_token removido)', 'access_token' not in pg.url and '#' not in pg.url.split('leitor-pdf-app/')[-1], pg.url)
      pg.screenshot(path=f'{SHOTS}/3_conectado_mobile.png'); ok('[T6] tela de conta conectada informa onde ficam os PDFs (no aparelho, com cópia privada na conta)', all(t in pg.inner_text('#authBody') for t in ('continuam salvos neste aparelho', 'cópia privada é enviada')))
      # --- logout ---
      key = [k for k in storage(pg) if k.startswith('sb-') and k.endswith('-auth-token')][0]; old_tok = json.loads(storage(pg)[key])['access_token']; logout(pg)
      for _ in range(20):
          if any(x['p'] == '/auth/v1/logout' for x in get('/__log')): break
          time.sleep(.2)
      st_old = urllib.request.Request(MOCK + '/auth/v1/user', headers={'apikey': KEY, 'Authorization': 'Bearer ' + old_tok})
      try: code = urllib.request.urlopen(st_old).status
      except urllib.error.HTTPError as e: code = e.code
      ok('[T6] logout: botão volta a "desconectado" e a sessão é removida do localStorage', state(pg) == 'signedOut' and key not in storage(pg))
      ok('[T6] logout: o servidor recebeu POST /logout (escopo local) e o token antigo deixou de valer (403)', any(x['p'] == '/auth/v1/logout' for x in get('/__log')) and code == 403, str(code))
      pg.reload(); wait_state(pg, 'signedOut'); ok('[T6] após recarregar continua DESCONECTADO (sessão encerrada não volta a valer)', state(pg) == 'signedOut')
      # --- login ---
      open_dlg(pg); pg.fill('#ae', EM); pg.fill('#ap', 'errada-999'); submit(pg, 'fIn'); pg.wait_for_function("document.querySelector('#authMsg').textContent.includes('incorretos')")
      ok('[T5] login com senha incorreta: "E-mail ou senha incorretos." e continua desconectado', state(pg) == 'signedOut' and pg.inner_text('#authMsg').startswith('E-mail ou senha'))
      pg.fill('#ap', PW); submit(pg, 'fIn'); wait_state(pg, 'authenticated'); ok('[T4] login válido: botão "conectado" e e-mail exibido', EM in pg.inner_text('#authBody') and 'verificada' in pg.inner_text('#authBody'))
      ok('[SEG] senha digitada NÃO aparece em localStorage/sessionStorage', PW not in json.dumps(storage(pg)) and PW not in json.dumps(pg.evaluate('()=>({...sessionStorage})'))); pg.keyboard.press('Escape')
      # --- e-mail duplicado ---
      pg.click('#authDlg [data-act=close]') if pg.is_visible('#authDlg') else None; ctx2_ud = ud('dup'); 
      ctx.close()

      # ===== [T7] persistência: reabrir o navegador =====
      ctx, pg = launch(p, ud('main_keep')) if False else (None, None)
      shutil.copytree(os.path.join(TMP, 'ud_main'), os.path.join(TMP, 'ud_main2'), dirs_exist_ok=True)
      n0 = logcount('/auth/v1/user'); ctx, pg = launch(p, os.path.join(TMP, 'ud_main2')); pg.goto(BASE); wait_state(pg, 'authenticated')
      ok('[T7] reabrir o navegador/PWA: sessão restaurada SEM novo login e confirmada pelo servidor (GET /user)', state(pg) == 'authenticated' and logcount('/auth/v1/user') > n0)
      ctx.close(); ctx, pg = launch(p, os.path.join(TMP, 'ud_main2')); ctx.route('**/auth/v1/**', lambda r: r.abort()); pg.goto(BASE); pg.wait_for_selector('#list'); wait_state(pg, 'unverified')
      ok('[T10] reabrir com o Supabase INACESSÍVEL: estado "sessão não verificada" (não "conectado") e o leitor funciona', state(pg) == 'unverified' and pg.is_visible('#fab'))
      open_dlg(pg); ok('[T10] diálogo explica a falta de conexão e oferece "Tentar novamente"', 'não verificada' in pg.inner_text('#authBody').lower() and pg.is_visible('#authDlg [data-act=retry]')); pg.screenshot(path=f'{SHOTS}/4_nao_verificada.png')
      ctx.unroute('**/auth/v1/**'); pg.click('#authDlg [data-act=retry]'); wait_state(pg, 'authenticated'); ok('[T10] "Tentar novamente" com a rede de volta: vira "conectado"', state(pg) == 'authenticated')
      pg.keyboard.press('Escape'); ctx.close()

      # ===== [T9] sessão invalidada no servidor =====
      ctx, pg = launch(p, os.path.join(TMP, 'ud_main2')); pg.goto(BASE); wait_state(pg, 'authenticated'); ctl('/__revoke', {'email': EM}); pg.reload(); wait_state(pg, 'signedOut')
      open_dlg(pg); ok('[T9] sessão revogada no servidor: ao reabrir vira "desconectado" com aviso e a sessão local é apagada', 'encerrada' in msg(pg) or 'expirou' in msg(pg), msg(pg)); ok('[T9] nenhuma chave sb-* sobra no localStorage', not [k for k in storage(pg) if k.startswith('sb-')]); ctx.close()

      # ===== [T1/T4] e-mail duplicado na interface =====
      ctx, pg = launch(p, ud('dup')); pg.goto(BASE); wait_state(pg, 'signedOut'); open_dlg(pg); tab(pg, 'up'); pg.fill('#ae', EM); pg.fill('#ap', PW); pg.fill('#ap2', PW); submit(pg, 'fUp'); pg.wait_for_function("document.querySelector('#authMsg').textContent.includes('já está cadastrado')")
      ok('[T1] cadastro com e-mail JÁ cadastrado: aviso claro e vai para "Entrar" com o e-mail preenchido', pg.input_value('#ae') == EM and pg.get_attribute('#authDlg [data-act=view-in]', 'aria-selected') == 'true'); ctx.close()

      # ===== [T8] recuperação de senha =====
      fresh(confirm_email=False); ctx, pg = launch(p, ud('rec')); pg.goto(BASE); wait_state(pg, 'signedOut'); open_dlg(pg); tab(pg, 'up'); pg.fill('#ae', EM); pg.fill('#ap', PW); pg.fill('#ap2', PW); submit(pg, 'fUp'); wait_state(pg, 'authenticated')
      ok('[T1] cadastro válido (confirmação OFF): já entra conectado', 'Conta criada' in msg(pg)); logout(pg)
      pg.click('#authDlg [data-act=view-forgot]'); pg.fill('#fe', 'ruim'); submit(pg, 'fForgot'); time.sleep(.3); ok('[T8] recuperação com e-mail inválido: mensagem clara', 'e-mail válido' in msg(pg))
      pg.fill('#fe', 'desconhecido@example.com'); submit(pg, 'fForgot'); pg.wait_for_function("document.querySelector('#authMsg').textContent.includes('Se este e-mail')"); n_out = len(get('/__outbox'))
      ok('[T8] e-mail inexistente: MESMA mensagem genérica e nenhum e-mail enviado (não revela cadastro)', n_out == 0)
      pg.fill('#fe', EM); submit(pg, 'fForgot'); pg.wait_for_function("document.querySelector('#authMsg').textContent.includes('Se este e-mail')"); rec = [m for m in get('/__outbox') if m['type'] == 'recovery'][-1]
      ok('[T8] solicitação enviada: e-mail de recuperação gerado com redirect_to do app', 'redirect_to=http%3A%2F%2Flocalhost%3A8200%2Fleitor-pdf-app%2F' in rec['link']); pg.keyboard.press('Escape')
      pg.goto(rec['link']); pg.wait_for_selector('#fRec'); wait_state(pg, 'recovery'); pg.screenshot(path=f'{SHOTS}/5_nova_senha.png')
      ok('[T8] link do e-mail abre o formulário "definir nova senha" e a URL é limpa', 'access_token' not in pg.url and pg.is_visible('#rp1'))
      pg.fill('#rp1', PW2); pg.fill('#rp2', 'diferente-111'); submit(pg, 'fRec'); time.sleep(.3); ok('[T8] nova senha: confirmação diferente => erro', 'não conferem' in msg(pg))
      pg.fill('#rp1', '123'); pg.fill('#rp2', '123'); submit(pg, 'fRec'); time.sleep(.3); ok('[T8] nova senha curta => erro', 'pelo menos 8' in msg(pg))
      pg.fill('#rp1', PW); pg.fill('#rp2', PW); submit(pg, 'fRec'); time.sleep(.5); ok('[T8] nova senha igual à atual => erro do servidor traduzido', 'diferente da senha atual' in msg(pg), msg(pg))
      pg.fill('#rp1', PW2); pg.fill('#rp2', PW2); submit(pg, 'fRec'); wait_state(pg, 'authenticated'); ok('[T8] nova senha salva: usuário conectado com aviso de sucesso', 'Senha alterada' in msg(pg))
      logout(pg); pg.fill('#ae', EM); pg.fill('#ap', PW); submit(pg, 'fIn'); pg.wait_for_function("document.querySelector('#authMsg').textContent.includes('incorretos')")
      pg.fill('#ap', PW2); submit(pg, 'fIn'); wait_state(pg, 'authenticated'); ok('[T8] depois: senha ANTIGA recusada e NOVA aceita', True)
      pg.keyboard.press('Escape'); pg.click('#accBtn'); logout(pg); pg.keyboard.press('Escape')
      pg.goto(rec['link']); pg.wait_for_selector('#authDlg[open]'); time.sleep(.5)
      ok('[T8] reabrir o MESMO link de recuperação: aviso de link inválido/expirado, abre "Esqueci a senha", não autentica', state(pg) == 'signedOut' and 'link' in msg(pg).lower() and pg.is_visible('#fForgot')); pg.screenshot(path=f'{SHOTS}/6_link_expirado.png'); ctx.close()

      # ===== [T10] falha de conexão na interface =====
      fresh(confirm_email=False); ctx, pg = launch(p, ud('net')); pg.goto(BASE); wait_state(pg, 'signedOut'); ctx.route('**/auth/v1/**', lambda r: r.abort()); open_dlg(pg); pg.fill('#ae', EM); pg.fill('#ap', PW); submit(pg, 'fIn'); pg.wait_for_function("document.querySelector('#authMsg').textContent.includes('conectar')")
      ok('[T10] login sem conexão com o Supabase: mensagem clara e botão volta a funcionar', 'locais continuam' in msg(pg) and not pg.is_disabled('#fIn .primary'))
      tab(pg, 'up'); pg.fill('#ae', EM); pg.fill('#ap', PW); pg.fill('#ap2', PW); submit(pg, 'fUp'); pg.wait_for_function("document.querySelector('#authMsg').textContent.includes('conectar')"); ok('[T10] cadastro sem conexão: mensagem clara', True)
      pg.keyboard.press('Escape'); pg.set_input_files('#file', PDF); pg.wait_for_selector('.card'); pg.locator('.card').click(); pg.wait_for_function("document.querySelector('#info').textContent.startsWith('1/6')"); time.sleep(.4)
      ok('[T11] com o Supabase fora do ar o leitor continua lendo PDFs', pg.evaluate(NONBLANK)); pg.evaluate('history.back()'); ctx.unroute('**/auth/v1/**')
      # ===== [T12] SW/subcaminho: cache próprio e módulos de auth offline =====
      pg.evaluate('navigator.serviceWorker.ready'); time.sleep(1.2); keys = pg.evaluate('caches.keys()')
      cache = 'leitor-pdf-app-' + re.search(r"PREFIX\+'(v\d+)'", open(os.path.join(ROOT, 'sw.js')).read()).group(1)   # versão lida do sw.js
      files = pg.evaluate("n=>caches.open(n).then(c=>c.keys()).then(k=>k.map(r=>new URL(r.url).pathname))", cache)
      ok(f'[T12] SW (subcaminho): cache {cache} contém config.js, auth.js, auth-ui.js e backup.js', cache in keys and all(f'/leitor-pdf-app/{n}' in files for n in ('config.js', 'auth.js', 'auth-ui.js', 'backup.js')))
      ok('[T12] SW não interceptou as chamadas ao Supabase (outra origem): nenhuma resposta de /auth/v1 no cache', not any('/auth/v1' in f for f in files))
      ctx.set_offline(True); pg.reload(); pg.wait_for_selector('#list'); wait_state(pg, 'signedOut'); open_dlg(pg); ok('[T11/T12] offline total: app e módulos de conta carregam do cache; botão de conta funciona (desconectado)', pg.is_visible('#fIn')); ctx.set_offline(False); ctx.close()
      # ===== sessão guardada + offline total =====
      fresh(confirm_email=False); ctx, pg = launch(p, ud('off')); pg.goto(BASE); wait_state(pg, 'signedOut'); open_dlg(pg); tab(pg, 'up'); pg.fill('#ae', EM); pg.fill('#ap', PW); pg.fill('#ap2', PW); submit(pg, 'fUp'); wait_state(pg, 'authenticated'); pg.keyboard.press('Escape')
      pg.set_input_files('#file', PDF); pg.wait_for_selector('.card'); pg.evaluate('navigator.serviceWorker.ready'); time.sleep(1.2); ctx.set_offline(True); pg.reload(); pg.wait_for_selector('.card', timeout=8000); wait_state(pg, 'unverified')
      pg.locator('.card').click(); pg.wait_for_function("document.querySelector('#info').textContent.startsWith('1/6')"); time.sleep(.5)
      ok('[T7/T11] conectado + SEM internet: app abre, conta aparece como "não verificada" (nunca "conectado") e o PDF local é lido', state(pg) == 'unverified' and pg.evaluate(NONBLANK)); ctx.set_offline(False); ctx.close()
        # ===== [SW] config.js: rede primeiro (reflete edição do dono do site) e cache como reserva offline =====
      for port, url in ((8210, 'http://localhost:9111'), (8210, 'http://localhost:9222')):
          q = sp(os.path.join(HERE, 'static_site.py'), '--root', ROOT, '--port', str(port), '--key', KEY, '--supabase-url', url); wait(f'http://localhost:{port}/leitor-pdf-app/')
          if url.endswith('9111'):
              ctx, pg = launch(p, ud('cfg')); pg.goto(f'http://localhost:{port}/leitor-pdf-app/'); pg.wait_for_selector('#list'); pg.evaluate('navigator.serviceWorker.ready'); time.sleep(1.2)
              ok('[SW] config.js inicial servido ao app', '9111' in pg.evaluate("fetch('config.js').then(r=>r.text())")); q.terminate(); q.wait(); time.sleep(.6)
          else:
              pg.reload(); pg.wait_for_selector('#list'); ok('[SW] config.js EDITADO no servidor chega ao app no próximo carregamento online (sem precisar mudar a versão do cache)', '9222' in pg.evaluate("fetch('config.js').then(r=>r.text())"))
              ctx.set_offline(True); pg.reload(); pg.wait_for_selector('#list'); ok('[SW] offline: config.js vem do cache (a última versão buscada) e o app abre', '9222' in pg.evaluate("fetch('config.js').then(r=>r.text())") and pg.is_visible('#accBtn')); ctx.set_offline(False); ctx.close(); q.terminate()
    # ===== desktop + acessibilidade =====
      fresh(); ctx, pg = launch(p, ud('desk'), vp=(1280, 800)); pg.goto(BASE); wait_state(pg, 'signedOut'); open_dlg(pg); tab(pg, 'up'); pg.screenshot(path=f'{SHOTS}/7_cadastro_desktop.png')
      lab = pg.evaluate("()=>[...document.querySelectorAll('#authDlg input:not([type=checkbox])')].map(i=>({id:i.id,lab:!!document.querySelector('label[for='+i.id+']'),ac:i.autocomplete,req:i.required}))")
      ok('[A11y] todo campo tem <label for>, atributo autocomplete e required', all(x['lab'] and x['ac'] and x['req'] for x in lab), str(lab)); ctx.close()

try: main()
finally:
    for q in procs: q.terminate()
for q in procs: q.terminate()
bad = [e for e in errs if 'service_role' not in e]; print('ERROS DE PÁGINA (JS):', bad or 'nenhum'); print('capturas de tela em:', SHOTS)
f = [n for n, c in R if not c]; print(f'\nINTERFACE (contra Supabase SIMULADO): {len(R) - len(f)}/{len(R)} OK' + (' | FALHAS: ' + '; '.join(f) if f else '')); sys.exit(1 if f else 0)
