// auth-ui.js — interface de conta (entrar, criar conta, recuperar senha, sessão). Carregado de forma DINÂMICA pelo app.js:
// qualquer falha aqui NUNCA impede o leitor de abrir/ler PDFs locais (a leitura não depende de login nem de internet).
import { createAuth, AuthError, MIN_PASS } from './auth.js';
import * as cfg from './config.js';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let auth = null, st = { status: 'loading', user: null, notice: null }, view = 'in', busy = false, flash = null, prefill = '', pending = '', sig = '', fatal = '';
const LABEL = { loading: 'verificando sessão', disabled: 'não configurada', signedOut: 'desconectado', authenticated: 'conectado', unverified: 'sessão não verificada', recovery: 'definir nova senha' };

function updateBtn() {
  const b = $('#accBtn'); if (!b) return; b.dataset.state = st.status;
  const who = st.user?.email ? ' — ' + st.user.email : ''; b.setAttribute('aria-label', 'Conta: ' + (LABEL[st.status] || '') + who); b.title = b.getAttribute('aria-label');
}
const fld = (id, type, name, label, extra = '') => `<label for="${id}">${label}</label><input id="${id}" name="${name}" type="${type}" ${extra} required>`;
const showpw = '<label class="chk"><input type="checkbox" name="showpw"> Mostrar senha</label>';
const hint = `<small class="muted">Mínimo de ${MIN_PASS} caracteres.</small>`;
function bodyHtml() {
  const s = st.status, em = esc(st.user?.email || '');
  if (fatal) return `<p>${esc(fatal)}</p>`;
  if (s === 'disabled') return '<p><b>Conta indisponível.</b> O recurso de conta ainda não foi configurado neste app (<code>config.js</code>).</p><p class="muted">Nada muda para você: seus PDFs, progresso, marcadores e backup continuam funcionando normalmente neste aparelho.</p>';
  if (s === 'loading') return '<p class="muted" id="authLoading">Verificando sessão…</p>';
  if (s === 'recovery') return `<p>Defina uma nova senha para <b>${em}</b>.</p><form id="fRec" novalidate>${fld('rp1', 'password', 'password', 'Nova senha', 'autocomplete="new-password" minlength="8"')}${hint}${fld('rp2', 'password', 'password2', 'Repita a nova senha', 'autocomplete="new-password"')}${showpw}<button class="primary" type="submit">Salvar nova senha</button></form><button class="ghost" data-act="cancel-recovery" type="button">Cancelar e sair</button>`;
  if (s === 'authenticated') return `<p>Conectado como <b>${em}</b></p><p class="muted">Sessão verificada com o servidor.</p><p class="muted">Seus <b>PDFs originais continuam salvos neste aparelho</b>; uma cópia privada é enviada para a sua conta. Biblioteca, progresso e marcadores são sincronizados. Ainda não há download dos PDFs em outro aparelho.</p><div id="syncBox" class="syncbox"></div><button class="primary" data-act="logout" type="button">Sair da conta</button>`;
  if (s === 'unverified') return `<p>Conta salva neste aparelho: <b>${em}</b></p><p><b>Sessão não verificada.</b> ${navigator.onLine === false ? 'Você está sem internet.' : 'Não foi possível falar com o servidor agora.'} Você continua lendo seus PDFs normalmente.</p><div id="syncBox" class="syncbox"></div><button class="primary" data-act="retry" type="button">Tentar novamente</button><button class="ghost" data-act="logout" type="button">Sair da conta neste aparelho</button>`;
  if (view === 'confirm') return `<p><b>Confirme seu e-mail.</b> Enviamos um link para <b>${esc(pending)}</b>. Abra a mensagem (veja também o spam) e toque no link; você voltará para o app já conectado.</p><button class="ghost" data-act="view-in" type="button">Voltar para entrar</button>`;
  if (view === 'forgot') return `<p>Informe seu e-mail e enviaremos um link para criar uma nova senha.</p><form id="fForgot" novalidate>${fld('fe', 'email', 'email', 'E-mail', 'autocomplete="username" inputmode="email" autocapitalize="off" spellcheck="false"')}<button class="primary" type="submit">Enviar link de recuperação</button></form><button class="ghost" data-act="view-in" type="button">Voltar para entrar</button>`;
  const tabs = `<div class="tabs" role="tablist"><button type="button" role="tab" data-act="view-in" aria-selected="${view === 'in'}">Entrar</button><button type="button" role="tab" data-act="view-up" aria-selected="${view === 'up'}">Criar conta</button></div>`;
  const em1 = fld('ae', 'email', 'email', 'E-mail', `autocomplete="username" inputmode="email" autocapitalize="off" spellcheck="false" value="${esc(prefill)}"`);
  if (view === 'up') return `${tabs}<form id="fUp" novalidate>${em1}${fld('ap', 'password', 'password', 'Senha', 'autocomplete="new-password" minlength="8"')}${hint}${fld('ap2', 'password', 'password2', 'Repita a senha', 'autocomplete="new-password"')}${showpw}<button class="primary" type="submit">Criar conta</button></form>`;
  return `${tabs}<form id="fIn" novalidate>${em1}${fld('ap', 'password', 'password', 'Senha', 'autocomplete="current-password"')}${showpw}<button class="primary" type="submit">Entrar</button></form><button class="ghost" data-act="view-forgot" type="button">Esqueci minha senha</button><p class="muted">Não precisa de conta para ler: seus PDFs locais funcionam sem login e sem internet.</p>`;
}
function setMsg(kind, text) {
  const el = $('#authMsg'); if (!el) return; el.className = 'msg ' + (kind || ''); el.hidden = !text; el.textContent = text || '';
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
}
function render() {
  const dlg = $('#authDlg'); if (!dlg) return;
  $('#authBody').innerHTML = bodyHtml(); const m = flash || st.notice; setMsg(m?.kind, m?.text);
  sig = [st.status, view, !!m, m?.text].join('|');
  document.dispatchEvent(new Event('leitor:authrender'));
  const f = dlg.querySelector('input:not([type=checkbox])'); if (f && dlg.open && st.status !== 'loading') f.focus({ preventScroll: true });
}
function open() { const dlg = $('#authDlg'); if (!dlg.open) dlg.showModal(); render(); }
function setBusy(on, form) {
  const dlg = $('#authDlg'); dlg.querySelectorAll('button, input').forEach((e) => { if (on) { e.dataset.was = e.disabled ? '1' : ''; e.disabled = true; } else { e.disabled = e.dataset.was === '1'; } });
  const p = form?.querySelector('.primary'); if (p) { if (on) { p.dataset.t = p.textContent; p.textContent = 'Aguarde…'; } else if (p.dataset.t) p.textContent = p.dataset.t; }
}
async function run(form, fn) {
  if (busy) return; busy = true; setBusy(true, form); setMsg('', '');
  try { await fn(); } catch (e) { flash = null; setMsg('error', e instanceof AuthError ? e.message : 'Não foi possível concluir a operação.'); if (!(e instanceof AuthError)) console.warn(e); }
  finally { busy = false; setBusy(false, form); }
}
async function onSubmit(ev) {
  ev.preventDefault(); const f = ev.target, d = new FormData(f), email = (d.get('email') || '').trim(), pw = d.get('password') || '', pw2 = d.get('password2');
  if (f.id === 'fIn') return run(f, async () => { await auth.signIn(email, pw); flash = { kind: 'info', text: 'Bem-vindo(a) de volta!' }; render(); });
  if (f.id === 'fForgot') return run(f, async () => { await auth.resetPassword(email); flash = { kind: 'info', text: 'Se este e-mail estiver cadastrado, enviamos um link para criar uma nova senha. Verifique também o spam.' }; setMsg('info', flash.text); });
  if (f.id === 'fUp') return run(f, async () => {
    if (pw !== pw2) throw new AuthError('password_mismatch', 'As senhas não conferem.');
    let r; try { r = await auth.signUp(email, pw); } catch (e) { if (e.code === 'user_already_exists') r = { status: 'alreadyRegistered' }; else throw e; }
    if (r.status === 'signedIn') { flash = { kind: 'info', text: 'Conta criada! Você já está conectado.' }; render(); }
    else if (r.status === 'confirmationRequired') { pending = r.email; view = 'confirm'; flash = null; render(); }
    else { prefill = email; view = 'in'; flash = { kind: 'warn', text: 'Este e-mail já está cadastrado. Entre com sua senha ou use "Esqueci minha senha".' }; render(); }
  });
  if (f.id === 'fRec') return run(f, async () => { if (pw !== pw2) throw new AuthError('password_mismatch', 'As senhas não conferem.'); await auth.updatePassword(pw); flash = null; view = 'in'; render(); });
}
async function onClick(ev) {
  const dlg = $('#authDlg'); if (ev.target === dlg) return dlg.close();
  const t = ev.target.closest('[data-act]'); if (!t || busy) return; const a = t.dataset.act;
  if (a === 'close') dlg.close();
  else if (a.startsWith('view-')) { view = a.slice(5); flash = null; if (auth) auth.dismissNotice(); render(); }
  else if (a === 'logout') run(null, async () => { await auth.signOut(); view = 'in'; flash = { kind: 'info', text: 'Você saiu da conta neste aparelho.' }; render(); });
  else if (a === 'retry') run(null, async () => { await auth.revalidate(true); flash = null; render(); });
  else if (a === 'cancel-recovery') run(null, async () => { await auth.cancelRecovery(); view = 'in'; flash = { kind: 'info', text: 'Você saiu. Nada foi alterado.' }; render(); });
}
export async function start() {
  const dlg = $('#authDlg'), btn = $('#accBtn'); if (!dlg || !btn) return;
  btn.onclick = open; dlg.addEventListener('click', onClick); dlg.addEventListener('submit', onSubmit);
  dlg.addEventListener('change', (e) => { if (e.target.name === 'showpw') e.target.closest('form').querySelectorAll('input[name^=password]').forEach((i) => { i.type = e.target.checked ? 'text' : 'password'; }); });
  try { auth = createAuth({ url: cfg.SUPABASE_URL, key: cfg.SUPABASE_KEY }); } catch (e) { fatal = e.message; st = { status: 'disabled', user: null, notice: null }; updateBtn(); render(); return; }
  auth.subscribe((s) => { st = s; updateBtn(); if (dlg.open) { const m = flash || s.notice; if ([s.status, view, !!m, m?.text].join('|') !== sig) render(); } });
  auth.listen(window); await auth.init();
  import('./sync-ui.js').then((m) => m.start({ auth })).catch((e) => console.warn('Sincronização indisponível (o leitor continua normal):', e));
  const s = auth.getState(), n = s.notice;
  if (s.status === 'recovery') { view = 'recovery'; open(); }
  else if (n && n.open) { view = n.expiredLink ? 'forgot' : 'in'; open(); }
}
export const _test = { get state() { return st; } };
