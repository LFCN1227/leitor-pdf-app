// sync-ui.js — interface mínima da sincronização (Etapa 3): estado, última sincronização, erros e conflitos.
// Carregado de forma DINÂMICA pelo auth-ui.js: qualquer falha aqui NUNCA impede o leitor (nem a conta) de funcionar.
import { createSync, idbStore, openLeitorDb } from './sync.js';
import * as cfg from './config.js';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = (t) => (t ? new Date(t).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : 'nunca');
let eng = null, auth = null, timer = null, retry = null, tries = 0, since = 0, dlgMsg = '';
const authed = () => auth && auth.getState().status === 'authenticated';
export const _test = { get engine() { return eng; } };

function request(ms = 0) {   // debounce com espera máxima de 30 s (leitura contínua não adia o envio para sempre)
  if (!eng || !authed()) return; const t = Date.now(); if (!since) since = t;
  clearTimeout(timer); timer = setTimeout(() => { since = 0; eng.run(); }, Math.min(ms, Math.max(0, 30000 - (t - since))));
}
function onState(s) {
  const b = $('#accBtn'); if (b) { if (authed()) b.dataset.sync = s.status; else delete b.dataset.sync; }
  clearTimeout(retry); if (['offline', 'error'].includes(s.status)) { tries++; retry = setTimeout(() => request(0), Math.min(600000, 30000 * 2 ** Math.min(tries, 5))); } else if (s.status === 'ok') tries = 0;
  render();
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
    (s.status === 'blocked' ? '<button class="primary" type="button" data-sync-act="relink">Vincular esta biblioteca à conta atual</button>' : '');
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
  eng = createSync({ store: idbStore(await openLeitorDb()), url: cfg.SUPABASE_URL, key: cfg.SUPABASE_KEY, getToken: () => auth.getAccessToken(), getUserId: () => auth.getState().user?.id, onUnauthorized: () => auth.revalidate(true) });
  eng.subscribe(onState); let prev = auth.getState().status;
  auth.subscribe((s) => { const was = prev; prev = s.status; const b = $('#accBtn'); if (s.status !== 'authenticated' && b) delete b.dataset.sync; if (s.status === 'authenticated' && was !== 'authenticated') request(300); render(); });
  addEventListener('online', () => request(800)); document.addEventListener('visibilitychange', () => { if (!document.hidden) request(1500); });
  document.addEventListener('leitor:changed', () => request(4000)); document.addEventListener('leitor:authrender', render); document.addEventListener('click', onClick);
  setInterval(() => { if (!document.hidden) request(0); }, 60000); eng.counts().then(render).catch(() => {}); render();
}
