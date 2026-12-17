// sync-ui.js — interface mínima da sincronização (Etapa 3): estado, última sincronização, erros e conflitos.
// Carregado de forma DINÂMICA pelo auth-ui.js: qualquer falha aqui NUNCA impede o leitor (nem a conta) de funcionar.
import { createSync, idbStore, openLeitorDb } from './sync.js';
import { createUploader } from './upload.js';
import * as cfg from './config.js';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = (t) => (t ? new Date(t).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : 'nunca');
let eng = null, up = null, auth = null, timer = null, retry = null, tries = 0, since = 0, dlgMsg = '', lastStatus = 'idle', upItems = [], upT = null, upRetry = null, upTries = 0, uid0 = null;
const authed = () => auth && auth.getState().status === 'authenticated';
export const _test = { get engine() { return eng; } };

function request(ms = 0) {   // debounce com espera máxima de 30 s (leitura contínua não adia o envio para sempre)
  if (!eng || !authed()) return; const t = Date.now(); if (!since) since = t;
  clearTimeout(timer); timer = setTimeout(() => { since = 0; eng.run(); }, Math.min(ms, Math.max(0, 30000 - (t - since))));
}
function onState(s) {
  const b = $('#accBtn'); if (b) { if (authed()) b.dataset.sync = s.status; else delete b.dataset.sync; }
  clearTimeout(retry); if (['offline', 'error'].includes(s.status)) { tries++; retry = setTimeout(() => request(0), Math.min(600000, 30000 * 2 ** Math.min(tries, 5))); } else if (s.status === 'ok') tries = 0;
  const prevS = lastStatus; lastStatus = s.status; if (prevS === 'syncing' && (s.status === 'ok' || s.status === 'conflict')) kickUpload();
  render();
}
function kickUpload() { if (up && authed()) up.getAuto().then((a) => { if (a) up.run(); }).catch(() => {}); }
function onUp(s) {
  updateBar(s); clearTimeout(upRetry);
  if (['offline', 'error'].includes(s.status)) { upTries++; upRetry = setTimeout(kickUpload, Math.min(600000, 30000 * 2 ** Math.min(upTries, 5))); } else if (s.status === 'idle' && s.counts.error + s.counts.pending >= 0) upTries = 0;
  if (!upT) upT = setTimeout(async () => { upT = null; try { upItems = await up.items(); } catch { return; } decorate(); render(); }, 350);
}
const UPST = { sent: '☁ na nuvem', sending: '☁ enviando', pending: '☁ pendente', error: '⚠ erro no envio' };
function decorate() {   // selo em cada cartão da biblioteca: pendente / enviando / enviado / erro
  const list = $('#list'); if (!list) return; const on = authed(), by = new Map(upItems.map((i) => [i.id, i]));
  for (const c of list.querySelectorAll('.card[data-id]')) {
    let tag = c.querySelector('.cloudtag'); const it = on ? by.get(c.dataset.id) : null;
    if (!it) { tag?.remove(); continue; }
    if (!tag) { tag = document.createElement('span'); tag.className = 'cloudtag'; (c.querySelector('.meta') || c).append(tag); }
    tag.dataset.st = it.state; tag.textContent = UPST[it.state] + (it.state === 'sending' ? ' ' + (it.pct || 0) + '%' : ''); tag.title = it.msg || it.note || '';
  }
}
function updateBar(s) {   // progresso ao vivo sem recriar o painel (não atrapalha cliques)
  const c = s.current, bar = $('#upBar'), cur = $('#upCur'); if (bar) { bar.hidden = !c; const i = bar.firstElementChild; if (i && c) i.style.width = c.pct + '%'; }
  if (cur) cur.textContent = c ? `Enviando «${c.title}» — ${c.pct}%` : '';
  if (c) { const t = document.querySelector(`.card[data-id="${CSS.escape(c.id)}"] .cloudtag`); if (t) { t.dataset.st = 'sending'; t.textContent = UPST.sending + ' ' + c.pct + '%'; } }
}
function upHtml() {
  if (!up) return ''; const s = up.getState(), c = s.counts, it = upItems.filter((i) => i.state === 'error' || (i.state === 'pending' && i.note)).slice(0, 6);
  const msg = s.lastError ? `<div class="msg ${s.status === 'offline' ? 'warn' : 'error'}" role="status">${esc(s.lastError)}</div>` : '';
  return `<div class="upbox" id="upBox"><b>PDFs na nuvem</b><p class="muted" id="upSum">${c.sent} enviado(s) · ${c.sending} enviando · ${c.pending} pendente(s) · ${c.error} com erro. O PDF original continua neste aparelho.</p>${msg}` +
    `<div class="bar" id="upBar" ${s.current ? '' : 'hidden'}><i style="width:${s.current ? s.current.pct : 0}%"></i></div><p class="muted" id="upCur">${s.current ? esc(`Enviando «${s.current.title}» — ${s.current.pct}%`) : ''}</p>` +
    it.map((i) => `<p class="muted upitem"><b>«${esc(i.title)}»</b>: ${esc(i.state === 'error' ? i.msg : i.note)}${i.state === 'error' ? ` <button class="link" type="button" data-up-act="retry" data-id="${esc(i.id)}">Tentar novamente</button>` : ''}</p>`).join('') +
    `<button class="ghost" type="button" data-up-act="now" ${s.status === 'running' ? 'disabled' : ''}>Enviar PDFs agora</button>` +
    `<label class="chk"><input type="checkbox" id="upAuto" ${s.auto ? 'checked' : ''}> Enviar PDFs automaticamente</label><p class="muted">Limite de 50 MB por arquivo. Ainda não há download dos PDFs em outro aparelho.</p></div>`;
}
function summary(s) {
  const a = auth.getState().status, pend = s.pending ? ` ${s.pending} alteração(ões) aguardando envio.` : '';
  if (a === 'unverified') return { cls: 'warn', t: 'Sincronização pausada: sessão não verificada (sem conexão com o servidor).' + pend };
  switch (s.status) {
    case 'syncing': return { cls: 'info', t: 'Sincronizando…' };
    case 'ok': return { cls: 'info', t: 'Tudo sincronizado.' + (s.pending ? pend : '') };
    case 'conflict': return { cls: 'warn', t: `${s.conflicts} conflito(s) precisam da sua decisão. Nada foi sobrescrito.` };
    case 'offline': return { cls: 'warn', t: 'Sem conexão. Suas alterações estão salvas neste aparelho e serão enviadas quando a internet voltar.' + pend };
    case 'blocked': return { cls: 'error', t: 'Este aparelho tem uma biblioteca já vinculada a OUTRA conta. Nada foi enviado nem apagado.' };
    case 'auth': return { cls: 'error', t: s.lastError };
    case 'error': return { cls: 'error', t: (s.lastError || 'Erro na sincronização.') + ' Seus dados locais estão intactos.' + pend };
    default: return { cls: '', t: 'Aguardando a primeira sincronização.' };
  }
}
function render() {
  const el = $('#syncBox'); if (!el || !eng) return; const s = eng.getState(), m = summary(s);
  const extra = [s.held ? `${s.held} livro(s) ficam só neste aparelho (duplicados, sem hash ou com erro) — nada foi apagado.` : '', s.cloudOnly ? `${s.cloudOnly} livro(s) existem na nuvem sem o PDF neste aparelho (o download dos PDFs é uma etapa futura).` : ''].filter(Boolean).map((x) => `<p class="muted">${esc(x)}</p>`).join('');
  el.innerHTML = `<div class="msg ${m.cls}" role="status" id="syncMsg">${esc(m.t)}</div><p class="muted">Última sincronização: <span id="syncLast">${esc(when(s.lastSyncAt))}</span></p>${extra}` +
    `<button class="ghost" type="button" data-sync-act="now" ${s.status === 'syncing' ? 'disabled' : ''}>Sincronizar agora</button>` +
    (s.conflicts ? `<button class="primary" type="button" data-sync-act="conflicts">Resolver conflitos (${s.conflicts})</button>` : '') +
    (s.status === 'error' && s.held ? '<button class="ghost" type="button" data-sync-act="retry">Tentar novamente os itens com erro</button>' : '') +
    (s.status === 'blocked' ? '<button class="primary" type="button" data-sync-act="relink">Vincular esta biblioteca à conta atual</button>' : '') + upHtml();
}
const KIND = { progress: 'Leitura', meta: 'Título', delete: 'Exclusão', mark: 'Marcador' };
function describe(c) {
  const t = `«${esc(c.title || '')}»`;
  if (c.kind === 'progress') return { q: `Leitura de ${t}`, l: `pág. ${c.local.page} (${c.local.pct}%)`, r: `pág. ${c.remote.page} (${c.remote.pct}%)` };
  if (c.kind === 'meta') return { q: `Título de ${t}`, l: `«${esc(c.local.title)}»`, r: `«${esc(c.remote.title)}»` };
  if (c.kind === 'delete') return c.local.unsent ? { q: `${t} foi excluído em outro aparelho, mas você leu neste aparelho. Restaurar o livro?`, l: 'restaurar o livro e enviar minha leitura', r: 'manter excluído (como no outro aparelho)' }
    : { q: `${t}: exclusão × restauração`, l: c.local.deleted ? 'excluído' : 'ativo', r: c.remote.deleted ? 'excluído' : 'ativo' };
  return { q: `Marcador em ${t}`, l: c.local.deleted ? 'removido' : 'ativo', r: c.remote.deleted ? 'removido' : 'ativo' };
}
async function openConflicts() {
  let d = $('#syncDlg'); if (!d) { d = document.createElement('dialog'); d.id = 'syncDlg'; d.className = 'auth'; document.body.append(d); d.addEventListener('click', (e) => { if (e.target === d) d.close(); }); }
  const list = await eng.conflicts();
  d.innerHTML = `<div class="auth-head"><h2>Conflitos</h2><button class="x" type="button" data-sync-act="close-conflicts" aria-label="Fechar">✕</button></div>` +
    (dlgMsg ? `<div class="msg error" role="alert">${esc(dlgMsg)}</div>` : '') +
    (list.length ? list.map((c) => { const x = describe(c); return `<div class="conflict" data-key="${esc(c.key)}"><p><b>${KIND[c.kind] || c.kind}</b> — ${x.q}</p><p class="muted">Este aparelho: ${x.l}<br>Outro aparelho: ${x.r}</p><div class="two"><button class="ghost" type="button" data-sync-resolve="local" data-key="${esc(c.key)}">Manter este aparelho</button><button class="ghost" type="button" data-sync-resolve="remote" data-key="${esc(c.key)}">Usar o outro aparelho</button></div></div>`; }).join('')
      : '<p>Nenhum conflito pendente.</p>') + '<p class="muted">A versão que não for escolhida fica guardada por 30 dias no registro de conflitos deste aparelho.</p>';
  if (!d.open) d.showModal();
}
async function onClick(e) {
  const u = e.target.closest('[data-up-act]');
  if (u && up) { try { if (u.dataset.upAct === 'now') up.run(); else if (u.dataset.upAct === 'retry') await up.retry(u.dataset.id); } catch (err) { console.warn('upload-ui', err); } return; }
  const t = e.target.closest('[data-sync-act],[data-sync-resolve]'); if (!t || !eng) return;
  try {
    if (t.dataset.syncResolve) { dlgMsg = ''; t.disabled = true; try { await eng.resolveConflict(t.dataset.key, t.dataset.syncResolve); } catch { dlgMsg = 'Não foi possível resolver agora (sem conexão?). Nada foi alterado.'; } await openConflicts(); request(200); return; }
    const a = t.dataset.syncAct;
    if (a === 'now') { eng.run(); }
    else if (a === 'conflicts') { dlgMsg = ''; openConflicts(); }
    else if (a === 'close-conflicts') $('#syncDlg')?.close();
    else if (a === 'retry') eng.retryHeld();
    else if (a === 'relink') { if (confirm('Vincular a biblioteca deste aparelho à conta atual?\n\nOs livros, o progresso e os marcadores locais serão ENVIADOS para esta conta. Nada local é apagado (e os PDFs não são enviados).')) eng.relink(); }
  } catch (err) { console.warn('sync-ui', err); }
}
export async function start({ auth: a }) {
  auth = a; if (!a || !a.configured) return;
  const store = idbStore(await openLeitorDb()), common = { store, url: cfg.SUPABASE_URL, key: cfg.SUPABASE_KEY, getToken: () => auth.getAccessToken(), getUserId: () => auth.getState().user?.id, onUnauthorized: () => auth.revalidate(true) };
  eng = createSync(common); up = createUploader(common); eng.subscribe(onState); up.subscribe(onUp); let prev = auth.getState().status;
  auth.subscribe((s) => { const was = prev; prev = s.status; const b = $('#accBtn'); const id = s.user?.id || null;
    if (s.status !== 'authenticated' || (uid0 && id && id !== uid0)) up.abort();   // sair da conta ou trocar de conta interrompe qualquer envio em andamento
    uid0 = s.status === 'authenticated' ? id : null; if (s.status !== 'authenticated' && b) delete b.dataset.sync;
    if (s.status === 'authenticated' && was !== 'authenticated') request(300); decorate(); render(); });
  document.addEventListener('change', (e) => { if (e.target && e.target.id === 'upAuto' && up) up.setAuto(e.target.checked).then(() => { if (e.target.checked) kickUpload(); }); });
  new MutationObserver(decorate).observe($('#list') || document.body, { childList: true });
  addEventListener('online', () => request(800)); document.addEventListener('visibilitychange', () => { if (!document.hidden) request(1500); });
  document.addEventListener('leitor:changed', () => request(4000)); document.addEventListener('leitor:authrender', render); document.addEventListener('click', onClick);
  setInterval(() => { if (!document.hidden) request(0); }, 60000); eng.counts().then(render).catch(() => {}); up.counts().then(async () => { upItems = await up.items(); decorate(); render(); }).catch(() => {}); render();
}
