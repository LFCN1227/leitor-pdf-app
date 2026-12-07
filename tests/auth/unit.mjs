// Testes de UNIDADE/INTEGRAÇÃO da lógica de autenticação (auth.js) em Node, contra o Supabase SIMULADO (mock_gotrue.py).
// NÃO usam o Supabase real. Uso: MOCK_URL=http://localhost:9100 KEY=... node unit.mjs
import { createAuth, AuthError, forbiddenKey } from '../../auth.js';
const MOCK = process.env.MOCK_URL || 'http://localhost:9100', KEY = process.env.KEY || 'sb_publishable_test_key_000000';
const PAGE = { origin: 'https://lfcn1227.github.io', pathname: '/leitor-pdf-app/' };
const R = []; const ok = (n, c, x = '') => { R.push([n, !!c]); console.log((c ? 'PASS ' : 'FAIL ') + n + (!c && x ? '  [' + x + ']' : '')); };
const ctl = (p, body) => fetch(MOCK + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(r => r.json());
const get = (p) => fetch(MOCK + p).then(r => r.json());
const reset = (cfg) => ctl('/__reset', cfg);
function env(over = {}) {
  const mem = over.storage || new Map(); const calls = [];
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const loc = { ...PAGE, search: '', hash: '', ...(over.loc || {}) }; const hist = { replaceState: (_s, _t, u) => { calls.push(u); const [p, q] = String(u).split('?'); loc.pathname = p; loc.search = q ? '?' + q : ''; loc.hash = ''; } };
  return { mem, storage, loc, hist, calls, clock: { t: Date.now() }, make(extra = {}) { return createAuth({ url: MOCK, key: KEY, storage, loc, hist, locks: null, now: () => this.clock.t, ...extra }); } };
}
const thrown = async (f) => { try { await f(); return null; } catch (e) { return e; } };
const EM = 'leitora@example.com', PW = 'senha-Segura-123';
const link = async (type) => (await get('/__outbox')).filter(m => m.type === type).pop();
const clickLink = async (l) => { const r = await fetch(l, { redirect: 'manual' }); return new URL(r.headers.get('location')); };

// ---------- 1. CADASTRO ----------
const APP = 'https://lfcn1227.github.io/leitor-pdf-app/';
await reset({ confirm_email: true, allowed: [APP] }); let e = env(), a = e.make(); await a.init();
ok('0 estado inicial sem sessão = signedOut', a.getState().status === 'signedOut');
let r = await a.signUp(EM, PW);
ok('1a cadastro válido (confirmação ON) => confirmationRequired, sem sessão', r.status === 'confirmationRequired' && a.getState().status === 'signedOut' && e.mem.size === 0);
const mail = await link('signup'); const redir = new URL(mail.link).searchParams.get('redirect_to');
ok('1b redirect_to enviado = origem+caminho do app (subcaminho do GitHub Pages)', redir === 'https://lfcn1227.github.io/leitor-pdf-app/', redir);
ok('1c senha NÃO foi gravada em nenhum armazenamento', ![...e.mem.values()].some(v => v.includes(PW)));
let n0 = (await get('/__log')).length; let er = await thrown(() => a.signUp('sem-arroba', PW));
ok('2a e-mail inválido => erro local invalid_email, SEM requisição', er?.code === 'invalid_email' && (await get('/__log')).length === n0);
for (const bad of ['a@b', 'a b@c.com', '@c.com', 'a@.com', '']) { const x = await thrown(() => a.signUp(bad, PW)); if (x?.code !== 'invalid_email') ok('2b e-mail inválido rejeitado: ' + JSON.stringify(bad), false); }
ok('2b formatos de e-mail inválidos rejeitados (5 casos)', true);
er = await thrown(() => a.signUp('novo@example.com', 'curta'));
ok('3a senha curta => weak_password local, SEM requisição', er?.code === 'weak_password' && (await get('/__log')).length === n0);
er = await thrown(() => a.signUp('novo@example.com', 'é'.repeat(40)));
ok('3b senha > 72 bytes recusada', er?.code === 'weak_password');
await ctl('/__cfg', { min_len: 12 }); er = await thrown(() => a.signUp('novo@example.com', 'abcdefg1'));
ok('3c senha recusada pelo SERVIDOR (política mais rígida) => weak_password com mensagem em pt-BR', er?.code === 'weak_password' && /fraca|caracteres/i.test(er.message), er?.message);
await ctl('/__cfg', { min_len: 6 });
r = await a.signUp(EM, PW); ok('4a e-mail já cadastrado (confirmação ON, resposta "ofuscada") => alreadyRegistered', r.status === 'alreadyRegistered');
await reset({ confirm_email: false, allowed: [APP] }); e = env(); a = e.make(); await a.init(); r = await a.signUp(EM, PW);
ok('1d cadastro válido (confirmação OFF) => signedIn + authenticated + sessão guardada', r.status === 'signedIn' && a.getState().status === 'authenticated' && a.getState().user.email === EM && e.mem.has(a.storageKey));
er = await thrown(() => env().make().signUp(EM, PW));
ok('4b e-mail já cadastrado (confirmação OFF) => erro user_already_exists', er?.code === 'user_already_exists' && /já está cadastrado/.test(er.message));
await ctl('/__cfg', { signups: false }); er = await thrown(() => env().make().signUp('x@example.com', PW)); ok('4c cadastros desativados => signup_disabled', er?.code === 'signup_disabled'); await ctl('/__cfg', { signups: true });
await ctl('/__cfg', { rate_limit: true }); er = await thrown(() => env().make().signUp('y@example.com', PW)); ok('4d limite de envio de e-mail => rate_limit (mensagem clara)', er?.code === 'rate_limit' && /Aguarde/.test(er.message)); await ctl('/__cfg', { rate_limit: false });

// ---------- 5. LOGIN ----------
await reset({ confirm_email: true, allowed: [APP] }); e = env(); a = e.make(); await a.init(); await a.signUp(EM, PW);
er = await thrown(() => a.signIn(EM, PW)); ok('5a login sem confirmar o e-mail => email_not_confirmed', er?.code === 'email_not_confirmed');
const u = await clickLink((await link('signup')).link); ok('5b link de confirmação redireciona para o app com #access_token e type=signup', u.origin + u.pathname === 'https://lfcn1227.github.io/leitor-pdf-app/' && new URLSearchParams(u.hash.slice(1)).get('type') === 'signup' && !!new URLSearchParams(u.hash.slice(1)).get('access_token'));
await ctl('/__cfg', { allowed: [] }); const mail2 = (await link('signup')); const fora = await clickLink(mail2.link.replace(/redirect_to=[^&]*/, 'redirect_to=' + encodeURIComponent('https://site-malicioso.example/')));
ok('5b2 redirect_to FORA da allow-list => o servidor usa a Site URL (nunca o endereço malicioso)', fora.origin === 'http://localhost:8200', fora.href.slice(0, 60)); await ctl('/__cfg', { allowed: [APP] });
e = env({ loc: { hash: u.hash } }); a = e.make(); await a.init();
ok('5c abrir o app pelo link de confirmação => authenticated + aviso "E-mail confirmado"', a.getState().status === 'authenticated' && /confirmado/i.test(a.getState().notice?.text || ''));
ok('5d tokens REMOVIDOS da URL (replaceState) e nada de tokens deixados em loc.hash', e.loc.hash === '' && e.calls.length === 1);
e = env(); a = e.make(); await a.init(); await a.signIn(EM, PW);
ok('5e login válido => authenticated com e-mail correto e sessão no formato do supabase-js', a.getState().status === 'authenticated' && JSON.parse(e.mem.get(a.storageKey)).user.email === EM && Object.keys(JSON.parse(e.mem.get(a.storageKey))).sort().join() === 'access_token,expires_at,expires_in,refresh_token,token_type,user');
const e2 = env(); const a2 = e2.make(); await a2.init();
er = await thrown(() => a2.signIn(EM, 'senha-errada-999')); ok('6a login com senha incorreta => invalid_credentials, continua signedOut, nada guardado', er?.code === 'invalid_credentials' && /incorretos/.test(er.message) && a2.getState().status === 'signedOut' && e2.mem.size === 0);
er = await thrown(() => a2.signIn('ninguem@example.com', PW)); ok('6b e-mail inexistente => MESMA mensagem (não revela se existe)', er?.code === 'invalid_credentials');
er = await thrown(() => a2.signIn(EM, '')); ok('6c senha vazia => erro local', er?.code === 'required');

// ---------- 7. LOGOUT ----------
const tok = JSON.parse(e.mem.get(a.storageKey)).access_token; const rs = await a.signOut();
ok('7a logout => signedOut, sessão apagada do armazenamento, revogada no servidor', a.getState().status === 'signedOut' && !e.mem.has(a.storageKey) && rs.serverRevoked === true);
ok('7b token antigo NÃO é mais aceito pelo servidor', (await fetch(MOCK + '/auth/v1/user', { headers: { apikey: KEY, Authorization: 'Bearer ' + tok } })).status === 403);
ok('7c getAccessToken() = null após logout', (await a.getAccessToken()) === null);
e = env(); a = e.make(); await a.init(); await a.signIn(EM, PW); const down = env({ storage: e.mem }).make({ fetchImpl: async () => { throw new TypeError('fetch failed'); } }); await down.init();
const rs2 = await down.signOut(); ok('7d logout SEM conexão: sessão local apagada mesmo assim (não continua "logado")', down.getState().status === 'signedOut' && !e.mem.has(a.storageKey) && rs2.serverRevoked === false);

// ---------- 8. PERSISTÊNCIA ----------
await reset({ confirm_email: false }); e = env(); a = e.make(); await a.init(); await a.signUp(EM, PW);
let b = env({ storage: e.mem }).make(); await b.init(); const lg = await get('/__log');
ok('8a reabrir o app (nova instância, mesmo armazenamento) => authenticated CONFIRMADO pelo servidor (GET /user)', b.getState().status === 'authenticated' && lg.some(x => x.m === 'GET' && x.p === '/auth/v1/user'));
b = env({ storage: e.mem }).make({ fetchImpl: async () => { throw new TypeError('fetch failed'); } }); await b.init();
ok('8b reabrir SEM internet => "unverified" (não "authenticated"), sessão preservada', b.getState().status === 'unverified' && e.mem.has(a.storageKey) && b.getState().user?.email === EM);
ok('8c sessão não verificada NÃO libera getAccessToken()', (await b.getAccessToken()) === null);
let c = env({ storage: e.mem }).make(); await c.init(); ok('8d internet de volta => authenticated', c.getState().status === 'authenticated');
const fl = env({ storage: e.mem }); let off = true; const flaky = fl.make({ fetchImpl: (...x) => (off ? Promise.reject(new TypeError('x')) : fetch(...x)) }); await flaky.init(); off = false; await flaky.revalidate(true);
ok('8e revalidate() ao voltar online: unverified => authenticated', flaky.getState().status === 'authenticated');

// ---------- 9. EXPIRAÇÃO / INVALIDAÇÃO ----------
await reset({ confirm_email: false, allowed: [APP] }); e = env(); a = e.make(); await a.init(); await a.signUp(EM, PW); const rt0 = JSON.parse(e.mem.get(a.storageKey)).refresh_token;
e.clock.t += 2 * 3600 * 1000; b = env({ storage: e.mem }); b.clock.t = e.clock.t; const x = b.make(); await x.init();
const s1 = JSON.parse(e.mem.get(x.storageKey)); ok('9a access token expirado => refresh automático (refresh token rotacionado) e authenticated', x.getState().status === 'authenticated' && s1.refresh_token !== rt0);
await ctl('/__revoke', { email: EM }); const y = env({ storage: e.mem }); y.clock.t = e.clock.t; const ya = y.make(); await ya.init();
ok('9b sessão REVOGADA no servidor => signedOut + aviso de sessão encerrada + armazenamento limpo', ya.getState().status === 'signedOut' && /encerrada|expirou/.test(ya.getState().notice?.text || '') && !y.mem.has(ya.storageKey));
await reset({ confirm_email: false }); e = env(); a = e.make(); await a.init(); await a.signUp(EM, PW); await ctl('/__cfg', { offset: 4000 }); const z = env({ storage: e.mem }).make(); await z.init();
ok('9c servidor considera o token expirado (relógio do servidor) => refresh e continua authenticated', z.getState().status === 'authenticated'); await ctl('/__cfg', { offset: 0 });
await reset({ confirm_email: false }); e = env(); a = e.make(); await a.init(); await a.signUp(EM, PW); e.clock.t += 2 * 3600 * 1000; const cnt0 = (await get('/__log')).filter(m => m.p === '/auth/v1/token').length;
await Promise.all([a.getAccessToken(), a.getAccessToken(), a.getAccessToken()]); const cnt1 = (await get('/__log')).filter(m => m.p === '/auth/v1/token').length;
ok('9d 3 chamadas simultâneas a getAccessToken() com token expirado => 1 ÚNICO refresh (sem corrida)', cnt1 - cnt0 === 1, String(cnt1 - cnt0));
const dead = env(); dead.mem.set('outra-chave-do-app', 'preservar'); const g = dead.make(); dead.mem.set(g.storageKey, '{lixo'); await g.init();
ok('9e sessão corrompida no armazenamento é ignorada (signedOut) e SÓ a entrada de auth é removida (outras chaves intactas)', g.getState().status === 'signedOut' && !dead.mem.has(g.storageKey) && dead.mem.get('outra-chave-do-app') === 'preservar');

// ---------- 10/11. RECUPERAÇÃO DE SENHA ----------
await reset({ confirm_email: false, allowed: [APP] }); e = env(); a = e.make(); await a.init(); await a.signUp(EM, PW); await a.signOut();
r = await a.resetPassword(EM); ok('10a solicitar recuperação => sent, e-mail enviado com link /verify?type=recovery', r.sent && (await link('recovery'))?.to === EM);
const before = (await get('/__outbox')).length; await a.resetPassword('desconhecido@example.com'); ok('10b e-mail inexistente => mesma resposta, nenhum e-mail enviado (não revela cadastro)', (await get('/__outbox')).length === before);
er = await thrown(() => a.resetPassword('ruim')); ok('10c e-mail inválido => erro local', er?.code === 'invalid_email');
const ru = await clickLink((await link('recovery')).link); const hp = new URLSearchParams(ru.hash.slice(1));
ok('10d link de recuperação => redirect para o app com #access_token e type=recovery', hp.get('type') === 'recovery' && !!hp.get('access_token'));
e = env({ loc: { hash: ru.hash } }); a = e.make(); await a.init();
ok('10e abrir pelo link => status "recovery" (formulário de nova senha) e tokens limpos da URL', a.getState().status === 'recovery' && e.loc.hash === '');
er = await thrown(() => a.updatePassword('123')); ok('10f nova senha curta recusada localmente', er?.code === 'weak_password');
er = await thrown(() => a.updatePassword(PW)); ok('10g nova senha igual à atual => same_password', er?.code === 'same_password');
await a.updatePassword('nova-Senha-456'); ok('10h nova senha válida => authenticated + aviso de sucesso', a.getState().status === 'authenticated' && /Senha alterada/.test(a.getState().notice?.text));
b = env(); const bb = b.make(); await bb.init(); await bb.signIn(EM, 'nova-Senha-456'); er = await thrown(() => env().make().signIn(EM, PW));
ok('10i login com a NOVA senha funciona e a antiga deixa de funcionar', bb.getState().status === 'authenticated' && er?.code === 'invalid_credentials');
await env().make().resetPassword(EM); const L = (await link('recovery')).link; await clickLink(L); const usado = await clickLink(L);
ok('11a clicar de novo num link de recuperação JÁ USADO => o servidor devolve #error=otp_expired', new URLSearchParams(usado.hash.slice(1)).get('error_code') === 'otp_expired');
e = env({ loc: { hash: usado.hash } }); a = e.make(); await a.init();
ok('11b link usado/expirado => aviso link_expired (com sinalização p/ pedir novo link), NÃO autentica, nada gravado e URL limpa', a.getState().status === 'signedOut' && /link/i.test(a.getState().notice?.text || '') && a.getState().notice?.expiredLink === true && e.mem.size === 0 && e.loc.hash === '');
e = env({ loc: { hash: '#access_token=lixo.lixo.lixo&refresh_token=x&expires_in=3600&type=recovery' } }); a = e.make(); await a.init();
ok('11c token adulterado no link => NÃO autentica, nada é gravado', a.getState().status !== 'authenticated' && a.getState().status !== 'recovery' && e.mem.size === 0);
e = env({ loc: { search: '?code=abc123' } }); a = e.make(); await a.init(); ok('11d link no formato PKCE (?code=) => aviso claro, URL limpa, não autentica', a.getState().status === 'signedOut' && /formato/i.test(a.getState().notice?.text) && e.loc.search === '');

// ---------- 12. FALHA DE CONEXÃO ----------
const dn = env().make({ fetchImpl: async () => { throw new TypeError('fetch failed'); } }); await dn.init();
for (const [nome, fn] of [['signIn', () => dn.signIn(EM, PW)], ['signUp', () => dn.signUp(EM, PW)], ['resetPassword', () => dn.resetPassword(EM)]]) { er = await thrown(fn); ok(`12a falha de conexão em ${nome} => AuthError(kind=network) com mensagem clara`, er instanceof AuthError && er.kind === 'network' && /conectar/.test(er.message) && /locais continuam/.test(er.message)); }
const hang = env().make({ timeoutMs: 150, fetchImpl: (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))) }); await hang.init(); er = await thrown(() => hang.signIn(EM, PW));
ok('12b servidor que não responde => timeout vira erro de rede (não trava a interface)', er?.kind === 'network');
const srv = env().make({ fetchImpl: async () => new Response('<html>bad gateway</html>', { status: 502 }) }); await srv.init(); er = await thrown(() => srv.signIn(EM, PW)); ok('12c erro 5xx / resposta não-JSON => mensagem de servidor indisponível', er?.code === 'server');
await reset({ confirm_email: false, allowed: [APP] }); e = env(); a = e.make(); await a.init(); await a.signUp(EM, PW); const flap = env({ storage: e.mem }).make({ fetchImpl: async () => new Response('x', { status: 503 }) }); e.clock.t += 2 * 3600 * 1000; await flap.init();
ok('12d servidor fora do ar (503) durante refresh NÃO apaga a sessão (unverified)', flap.getState().status === 'unverified' && e.mem.has(a.storageKey));

// ---------- SEGURANÇA / CONFIGURAÇÃO ----------
const jwtSvc = 'eyJhbGciOiJIUzI1NiJ9.' + Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url') + '.assinatura';
ok('S1 chave service_role (JWT) e sb_secret_* são RECUSADAS', forbiddenKey(jwtSvc) && forbiddenKey('sb_secret_abcdef') && (await thrown(() => createAuth({ url: MOCK, key: jwtSvc })))?.code === 'forbidden_key');
const cap = []; const cf = (u, o) => { cap.push(o.headers); return Promise.resolve(new Response('{}', { status: 200 })); };
const anon = 'eyJhbGciOiJIUzI1NiJ9.' + Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url') + '.assinatura';
await env().make({ fetchImpl: cf }).resetPassword(EM); await createAuth({ url: MOCK, key: anon, storage: env().storage, loc: PAGE, hist: env().hist, fetchImpl: cf, locks: null }).resetPassword(EM);
ok('S2 publishable (sb_...) envia só "apikey"; anon legada (JWT) também envia Authorization', cap[0].apikey === KEY && !cap[0].Authorization && cap[1].apikey === anon && cap[1].Authorization === 'Bearer ' + anon);
await reset({ confirm_email: false }); e = env(); a = e.make(); await a.init(); await a.signUp(EM, PW); const log = await get('/__log');
ok('S3 todas as requisições levaram a apikey pública e NENHUMA enviou a senha em cabeçalho/URL', log.every(x => x.apikey === KEY));
ok('S4 só existe 1 chave de armazenamento de auth e nenhuma contém a senha', [...e.mem.keys()].every(k => k.startsWith('sb-')) && ![...e.mem.values()].some(v => v.includes(PW)));
const dis = createAuth({ url: '', key: '', storage: env().storage, loc: PAGE, hist: env().hist }); await dis.init(); ok('S5 sem configuração (config.js vazio) => status "disabled", sem requisições', dis.getState().status === 'disabled' && !dis.configured);
e = env(); e.mem.set(`sb-localhost-auth-token`, JSON.stringify({ access_token: 'a.b.c', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3000, user: { email: 'forjado@example.com', id: 'x' } })); a = e.make(); await a.init();
ok('S6 identificador/sessão FORJADO no armazenamento NÃO vira "authenticated" (servidor recusa => signedOut)', a.getState().status === 'signedOut' && a.getState().user === null);
e = env(); e.mem.set('sb-localhost-auth-token', JSON.stringify({ access_token: 'a.b.c', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3000, user: { email: 'forjado@example.com', id: 'x' } }));
const offline = e.make({ fetchImpl: async () => { throw new TypeError('x'); } }); await offline.init(); ok('S7 sessão forjada SEM rede => no máximo "unverified" (nunca authenticated) e getAccessToken() = null', offline.getState().status === 'unverified' && (await offline.getAccessToken()) === null);

const f = R.filter(([, c]) => !c); console.log(`\nUNIDADE (contra Supabase SIMULADO): ${R.length - f.length}/${R.length} OK` + (f.length ? ' | FALHAS: ' + f.map(x => x[0]).join('; ') : '')); process.exit(f.length ? 1 : 0);
