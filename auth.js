// auth.js — Cliente MÍNIMO da API REST do Supabase Auth (GoTrue). Sem dependências e sem rede ao carregar.
// Guarda a sessão no mesmo formato/chave do supabase-js v2 ("sb-<ref>-auth-token"), então a Etapa 3 pode
// trocá-lo pelo cliente oficial sem perder a sessão. NUNCA guarda senha. Estados:
//   disabled | loading | signedOut | authenticated (confirmada pelo servidor NESTA execução)
//   | unverified (há sessão guardada mas não deu para confirmar: sem rede/servidor) | recovery
export const MIN_PASS = 8;
export class AuthError extends Error {
  constructor(code, message, { status = 0, kind = 'api', detail = null } = {}) { super(message); this.name = 'AuthError'; this.code = code; this.status = status; this.kind = kind; this.detail = detail; }
}
const MSG = {
  network: 'Não foi possível conectar ao servidor. Verifique sua internet e tente de novo. Seus PDFs locais continuam disponíveis.',
  invalid_credentials: 'E-mail ou senha incorretos.',
  email_not_confirmed: 'Confirme seu e-mail antes de entrar: abra o link que enviamos para sua caixa de entrada (veja também o spam).',
  user_already_exists: 'Este e-mail já está cadastrado. Entre com sua senha ou use "Esqueci minha senha".',
  weak_password: 'Senha recusada por ser fraca. Use pelo menos 8 caracteres, misturando letras e números.',
  invalid_email: 'Informe um e-mail válido.',
  signup_disabled: 'Novos cadastros estão desativados neste projeto.',
  rate_limit: 'Muitas tentativas ou e-mails enviados em pouco tempo. Aguarde alguns minutos e tente de novo.',
  same_password: 'A nova senha precisa ser diferente da senha atual.',
  session_invalid: 'Sua sessão expirou ou foi encerrada. Entre novamente.',
  link_expired: 'O link é inválido, expirou ou já foi usado. Solicite um novo.',
  server: 'O servidor de autenticação está indisponível no momento. Tente novamente em instantes.',
  unknown: 'Não foi possível concluir a operação.',
  forbidden_key: 'Chave inválida em config.js: use apenas a chave pública (publishable/anon), nunca service_role/secret.',
  password_short: `A senha deve ter pelo menos ${MIN_PASS} caracteres.`,
  password_long: 'A senha pode ter no máximo 72 bytes.',
  password_mismatch: 'As senhas não conferem.',
  required: 'Preencha e-mail e senha.',
};
const b64json = (s) => { try { return JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/'))); } catch { return null; } };
export const isJwt = (k) => /^eyJ[\w-]+\.[\w-]+\.[\w-]*$/.test(k || '');
export function forbiddenKey(key) {
  if (/^sb_secret_/.test(key || '')) return true;
  if (isJwt(key)) { const p = b64json(key.split('.')[1]); return !!p && ['service_role', 'supabase_admin', 'postgres'].includes(p.role); }
  return false;
}
export const emailOk = (e) => typeof e === 'string' && e.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(e);
const bytes = (s) => new TextEncoder().encode(s).length;
export function passwordProblem(p) { if (typeof p !== 'string' || p.length < MIN_PASS) return 'password_short'; if (bytes(p) > 72) return 'password_long'; return null; }

function apiError(status, data) {
  const code = String((data && (data.error_code || (typeof data.code === 'string' ? data.code : ''))) || '');
  const text = String((data && (data.msg || data.message || data.error_description || data.error)) || '');
  const has = (re) => re.test(text);
  let c = 'unknown';
  if (code === 'invalid_credentials' || has(/invalid login credentials/i)) c = 'invalid_credentials';
  else if (code === 'email_not_confirmed' || has(/email not confirmed/i)) c = 'email_not_confirmed';
  else if (code === 'user_already_exists' || code === 'email_exists' || has(/already (been )?registered/i)) c = 'user_already_exists';
  else if (code === 'same_password' || has(/different from the old password/i)) c = 'same_password';
  else if (code === 'weak_password' || has(/password should be|weak password|password is too/i)) c = 'weak_password';
  else if (code === 'validation_failed' || has(/unable to validate email|invalid.*email|email.*invalid/i)) c = 'invalid_email';
  else if (code === 'signup_disabled' || has(/signups? not allowed|signup is disabled/i)) c = 'signup_disabled';
  else if (status === 429 || /over_(email_send|request|sms_send)_rate_limit/.test(code)) c = 'rate_limit';
  else if (code === 'otp_expired') c = 'link_expired';
  else if (['bad_jwt', 'session_expired', 'session_not_found', 'refresh_token_not_found', 'refresh_token_already_used', 'invalid_grant', 'user_not_found'].includes(code) || status === 401 || has(/invalid (refresh|jwt)|refresh token/i)) c = 'session_invalid';
  else if (status >= 500) c = 'server';
  return new AuthError(c, MSG[c] || MSG.unknown, { status, detail: text || code || null });
}

export function createAuth(opts = {}) {
  const url = (opts.url || '').replace(/\/+$/, ''), key = opts.key || '';
  const storage = opts.storage || globalThis.localStorage, fetchImpl = opts.fetchImpl || ((...a) => fetch(...a));
  const nowMs = opts.now || (() => Date.now()), loc = opts.loc || globalThis.location, hist = opts.hist || globalThis.history;
  const timeoutMs = opts.timeoutMs || 15000, locks = opts.locks === undefined ? globalThis.navigator?.locks : opts.locks;
  const configured = !!(url && key);
  if (configured && forbiddenKey(key)) throw new AuthError('forbidden_key', MSG.forbidden_key);
  const ref = configured ? new URL(url).hostname.split('.')[0] : 'none';
  const SKEY = `sb-${ref}-auth-token`, RKEY = `${SKEY}-recovery`;
  let state = { status: configured ? 'loading' : 'disabled', user: null, notice: null }, session = null, timer = null, refreshing = null, lastCheck = 0;
  const subs = new Set();
  const set = (p) => { state = { ...state, ...p }; for (const f of subs) { try { f(state); } catch { /* ouvinte não pode quebrar a auth */ } } };

  const readSession = () => {
    let raw = null; try { raw = storage.getItem(SKEY); } catch { return null; } if (!raw) return null;
    try { const s = JSON.parse(raw); if (typeof s.access_token === 'string' && typeof s.refresh_token === 'string' && typeof s.expires_at === 'number') return s; } catch { /* corrompida */ }
    try { storage.removeItem(SKEY); } catch { /* ignore */ } return null;   // remove SÓ a entrada de auth corrompida
  };
  const writeSession = (s) => { session = s; try { storage.setItem(SKEY, JSON.stringify(s)); } catch { /* sem armazenamento: sessão só em memória */ } };
  const clearSession = () => { session = null; clearTimeout(timer); try { storage.removeItem(SKEY); storage.removeItem(RKEY); } catch { /* ignore */ } };
  const expired = (s, margin = 60) => !s || s.expires_at - nowMs() / 1000 <= margin;
  const redirectUrl = () => { try { return loc.origin + loc.pathname; } catch { return undefined; } };

  async function http(method, path, { body, token, query } = {}) {
    const u = new URL(url + '/auth/v1' + path);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined) u.searchParams.set(k, v);
    const headers = { apikey: key, 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token; else if (isJwt(key)) headers.Authorization = 'Bearer ' + key;
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), timeoutMs); let res;
    try { res = await fetchImpl(u.toString(), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ac.signal }); }
    catch { throw new AuthError('network', MSG.network, { kind: 'network' }); } finally { clearTimeout(t); }
    let data = null; try { const tx = await res.text(); if (tx) data = JSON.parse(tx); } catch { /* corpo vazio/não JSON */ }
    if (!res.ok) throw apiError(res.status, data);
    return data;
  }
  const definitive = (e) => e.kind === 'api' && [400, 401, 403, 404, 422].includes(e.status);   // sessão realmente inválida (≠ rede/5xx/429)

  function normalize(d) {
    const exp = d.expires_at || Math.floor(nowMs() / 1000) + (d.expires_in || 3600);
    return { access_token: d.access_token, token_type: d.token_type || 'bearer', expires_in: d.expires_in || 3600, expires_at: exp, refresh_token: d.refresh_token, user: d.user || null };
  }
  function schedule() {
    clearTimeout(timer); if (!session) return;
    const ms = Math.min(Math.max((session.expires_at - nowMs() / 1000 - 60) * 1000, 5000), 6 * 3600 * 1000);
    timer = setTimeout(() => { revalidate(true); }, ms); timer.unref?.();
  }
  function adopt(d, extra = {}) {   // sessão recém-emitida pelo servidor => confirmada
    const s = normalize(d); writeSession(s); schedule();
    set({ status: 'authenticated', user: s.user, notice: null, ...extra }); return s;
  }
  const withLock = (fn) => (locks?.request ? locks.request('leitor-auth-refresh', fn) : fn());

  async function refresh(s) {
    if (refreshing) return refreshing;
    refreshing = withLock(async () => {
      const cur = readSession();
      if (cur && cur.refresh_token !== s.refresh_token && !expired(cur)) { session = cur; schedule(); set({ status: 'authenticated', user: cur.user }); return; }   // outra aba acabou de renovar (token emitido agora pelo servidor): adota, sem novo refresh
      try { const d = await http('POST', '/token', { query: { grant_type: 'refresh_token' }, body: { refresh_token: s.refresh_token } }); adopt(d); }
      catch (e) {
        if (definitive(e)) { clearSession(); set({ status: 'signedOut', user: null, notice: { kind: 'error', text: MSG.session_invalid } }); }
        else set({ status: 'unverified', user: s.user || null, notice: { kind: 'warn', text: e.message } });   // NÃO apaga a sessão por falha de rede
      }
    }).finally(() => { refreshing = null; });
    return refreshing;
  }
  async function validate(s, skipExpiry = false) {
    session = s;
    if (!skipExpiry && expired(s)) return refresh(s);
    try { const user = await http('GET', '/user', { token: s.access_token }); writeSession({ ...s, user }); schedule(); set({ status: readRecovery() ? 'recovery' : 'authenticated', user, notice: state.notice && (state.notice.kind === 'info' || state.notice.open) ? state.notice : null }); }
    catch (e) {
      if (e.kind === 'api' && (e.status === 401 || e.status === 403)) return refresh(s);
      set({ status: 'unverified', user: s.user || null, notice: { kind: 'warn', text: e.kind === 'network' ? 'Sem conexão: sessão não verificada. A leitura local continua funcionando.' : e.message } });
    }
  }
  const readRecovery = () => { try { return storage.getItem(RKEY) === '1'; } catch { return false; } };

  function takeRedirect() {   // lê e LIMPA tokens/erros da URL (não ficam no histórico)
    if (!loc) return null;
    const h = new URLSearchParams((loc.hash || '').replace(/^#/, '')), q = new URLSearchParams((loc.search || '').replace(/^\?/, ''));
    const get = (k) => h.get(k) ?? q.get(k);
    const hasTok = h.get('access_token') && h.get('refresh_token'), err = get('error') || get('error_code') || get('error_description'), code = q.get('code');
    if (!hasTok && !err && !code) return null;
    const out = hasTok ? { tokens: { access_token: h.get('access_token'), refresh_token: h.get('refresh_token'), expires_in: +h.get('expires_in') || 3600, expires_at: +h.get('expires_at') || 0, token_type: h.get('token_type') || 'bearer' }, type: h.get('type') || 'signup' }
      : err ? { error: get('error_code') || get('error') || 'error', description: get('error_description') || '' } : { pkce: true };
    for (const k of ['access_token', 'refresh_token', 'expires_in', 'expires_at', 'token_type', 'type', 'error', 'error_code', 'error_description', 'sb']) { h.delete(k); q.delete(k); }
    q.delete('code'); const qs = q.toString();
    try { hist.replaceState(null, '', loc.pathname + (qs ? '?' + qs : '')); } catch { /* ignore */ }
    return out;
  }
  async function acceptRedirect(r) {
    if (r.error) { set({ notice: { kind: 'error', text: r.error === 'otp_expired' || /expired|invalid/i.test(r.description) ? MSG.link_expired : (r.description || MSG.unknown), open: true, expiredLink: true } }); return false; }
    if (r.pkce) { set({ notice: { kind: 'error', text: 'Link em formato não suportado por esta versão do app. Solicite um novo link.', open: true } }); return false; }
    const s = normalize(r.tokens);
    try {
      const user = await http('GET', '/user', { token: s.access_token }); s.user = user; writeSession(s); schedule();
      if (r.type === 'recovery') { try { storage.setItem(RKEY, '1'); } catch { /* ignore */ } set({ status: 'recovery', user, notice: { kind: 'info', text: 'Defina sua nova senha.', open: true } }); }
      else set({ status: 'authenticated', user, notice: { kind: 'info', text: r.type === 'signup' ? 'E-mail confirmado! Você já está conectado.' : 'Acesso confirmado.', open: true } });
      return true;
    } catch (e) { set({ notice: { kind: 'error', text: e.kind === 'network' ? MSG.network : MSG.link_expired, open: true, expiredLink: e.kind !== 'network' } }); return false; }
  }

  async function init() {
    if (!configured) { set({ status: 'disabled' }); return state; }
    set({ status: 'loading' });
    const r = takeRedirect(); let done = false;
    if (r) done = await acceptRedirect(r);
    if (done) return state;
    const s = readSession();
    if (!s) { set({ status: 'signedOut', user: null }); return state; }
    if (readRecovery()) { /* mantém o formulário de nova senha após recarregar */ }
    await validate(s); return state;
  }
  async function revalidate(force = false) {   // volta da aba / internet / timer
    if (!configured || !['unverified', 'authenticated'].includes(state.status)) return;
    if (!force && nowMs() - lastCheck < 5000) return; lastCheck = nowMs();
    const s = readSession(); if (!s) { session = null; set({ status: 'signedOut', user: null }); return; }
    await validate(s);
  }
  function listen(win = globalThis) {   // eventos do navegador (opcional; a UI chama)
    const onStorage = (e) => { if (e.key === SKEY || e.key === null) { const s = readSession(); if (!s) { session = null; clearTimeout(timer); set({ status: 'signedOut', user: null, notice: { kind: 'info', text: 'Sessão encerrada em outra aba.' } }); } else revalidate(true); } };
    win.addEventListener('online', () => revalidate(true)); win.addEventListener('storage', onStorage);
    win.document?.addEventListener('visibilitychange', () => { if (!win.document.hidden) revalidate(); });
  }

  function cleanEmail(e) { return String(e || '').trim().toLowerCase(); }
  async function signUp(email, password) {
    email = cleanEmail(email); if (!emailOk(email)) throw new AuthError('invalid_email', MSG.invalid_email);
    const pp = passwordProblem(password); if (pp) throw new AuthError('weak_password', MSG[pp]);
    const d = await http('POST', '/signup', { body: { email, password }, query: { redirect_to: redirectUrl() } });
    if (d && d.access_token) { adopt(d); return { status: 'signedIn' }; }
    const user = d && (d.user || d);
    if (user && Array.isArray(user.identities) && user.identities.length === 0) return { status: 'alreadyRegistered' };   // GoTrue não revela e-mail existente: devolve usuário "vazio"
    return { status: 'confirmationRequired', email };
  }
  async function signIn(email, password) {
    email = cleanEmail(email); if (!email || !password) throw new AuthError('required', MSG.required);
    if (!emailOk(email)) throw new AuthError('invalid_email', MSG.invalid_email);
    const d = await http('POST', '/token', { query: { grant_type: 'password' }, body: { email, password } }); adopt(d); return state;
  }
  async function signOut() {   // escopo LOCAL: não derruba outros aparelhos
    const token = session?.access_token || readSession()?.access_token; clearSession();
    set({ status: 'signedOut', user: null, notice: null });
    if (!token) return { serverRevoked: false };
    try { await http('POST', '/logout', { token, query: { scope: 'local' } }); return { serverRevoked: true }; } catch { return { serverRevoked: false }; }   // falha de rede NÃO mantém o usuário logado
  }
  async function resetPassword(email) {
    email = cleanEmail(email); if (!emailOk(email)) throw new AuthError('invalid_email', MSG.invalid_email);
    await http('POST', '/recover', { body: { email }, query: { redirect_to: redirectUrl() } }); return { sent: true };
  }
  async function updatePassword(newPassword) {
    const pp = passwordProblem(newPassword); if (pp) throw new AuthError('weak_password', MSG[pp]);
    let s = session || readSession(); if (!s) throw new AuthError('session_invalid', MSG.session_invalid);
    try { const user = await http('PUT', '/user', { token: s.access_token, body: { password: newPassword } }); try { storage.removeItem(RKEY); } catch { /* ignore */ } writeSession({ ...s, user }); schedule(); set({ status: 'authenticated', user, notice: { kind: 'info', text: 'Senha alterada com sucesso.' } }); }
    catch (e) { if (e.code === 'session_invalid') { clearSession(); set({ status: 'signedOut', user: null, notice: { kind: 'error', text: MSG.link_expired, expiredLink: true } }); } throw e; }
  }
  async function cancelRecovery() { return signOut(); }
  async function getAccessToken() {   // para etapas futuras: SÓ com sessão confirmada
    if (state.status !== 'authenticated' || !session) return null;
    if (expired(session)) await refresh(session);
    return state.status === 'authenticated' && session ? session.access_token : null;
  }
  return { init, listen, signUp, signIn, signOut, resetPassword, updatePassword, cancelRecovery, revalidate, getAccessToken,
    getState: () => state, subscribe: (f) => { subs.add(f); f(state); return () => subs.delete(f); }, dismissNotice: () => set({ notice: null }),
    configured, storageKey: SKEY, destroy: () => { clearTimeout(timer); subs.clear(); } };
}
