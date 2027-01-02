// cbz/hasher.js — lado chamador do Worker, com a mesma API com ou sem Worker.
//   const hasher = createHasher(); const hex = await hasher.hash(file, { signal, onProgress }); hasher.close();
import { hashBlob, abortError, checkBlob, blockOptions, HashError } from './sha256.js';

const defaultWorker = () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });

export function createHasher({ useWorker = true, createWorker = defaultWorker, readyTimeout = 10000 } = {}) {
  let worker = null, ready = null, closed = false, tail = Promise.resolve(), inline = !useWorker || (createWorker === defaultWorker && typeof Worker === 'undefined'), next = 0;
  const pending = new Map();   // id -> { resolve, reject, onProgress }

  const settle = (id, error, value) => { const p = pending.get(id); if (!p) return; pending.delete(id); p.cleanup(); if (error) p.reject(error); else p.resolve(value); };
  const drop = () => { worker?.terminate(); worker = null; ready = null; };

  function onMessage({ data }) {
    const p = pending.get(data?.id);
    if (!p) return;   // operação já encerrada ou de outro dono: ignorada
    if (data.type === 'progress') {
      try { p.onProgress?.({ processed: data.processed, total: data.total, percent: data.percent }); } catch (e) { worker?.postMessage({ type: 'cancel', id: data.id }); settle(data.id, e); }
    } else if (data.type === 'done') settle(data.id, null, data.hash);
    else if (data.type === 'error') settle(data.id, data.error.code === 'aborted' ? abortError() : data.error.code === 'invalid' ? new TypeError(data.error.message) : new HashError(data.error.code, data.error.message));
  }

  /* Resolve true quando o Worker avisa que carregou; false (modo sem Worker) se não puder ser criado ou não responder. */
  function start() {
    return (ready ||= new Promise((resolve) => {
      let timer, up = false;
      const giveUp = () => { clearTimeout(timer); inline = true; drop(); resolve(false); };
      try { worker = createWorker(); } catch { return giveUp(); }
      timer = setTimeout(giveUp, readyTimeout);
      worker.onmessage = (e) => { if (!up && e.data?.type === 'ready') { up = true; clearTimeout(timer); worker.onmessage = onMessage; resolve(true); } };
      worker.onerror = worker.onmessageerror = (e) => {
        e?.preventDefault?.();
        if (!up) return giveUp();
        drop();   // caiu no meio (ex.: falta de memória): falha as operações; a próxima cria outro Worker
        for (const id of [...pending.keys()]) settle(id, new HashError('worker', 'O cálculo foi interrompido.'));
      };
    }));
  }

  async function hash(blob, { blockSize, maxBlockSize, signal, onProgress } = {}) {
    if (closed) throw new Error('hasher encerrado');
    checkBlob(blob); blockOptions({ blockSize, maxBlockSize });
    if (signal?.aborted) throw abortError();
    const id = ++next;
    return new Promise((resolve, reject) => {
      const local = new AbortController();
      const onAbort = () => { local.abort(); worker?.postMessage({ type: 'cancel', id }); settle(id, abortError()); };
      pending.set(id, { resolve, reject, onProgress, cleanup: () => signal?.removeEventListener('abort', onAbort), abort: onAbort });
      signal?.addEventListener('abort', onAbort, { once: true });
      (inline ? Promise.resolve(false) : start()).then(async (viaWorker) => {
        if (!pending.has(id)) return;
        if (viaWorker) return worker.postMessage({ type: 'hash', id, blob, blockSize, maxBlockSize });
        // sem Worker também é um arquivo por vez, para manter um único bloco na memória
        const run = tail.then(() => (pending.has(id) ? hashBlob(blob, { blockSize, maxBlockSize, signal: local.signal, onProgress: (p) => pending.has(id) && onProgress?.(p) }) : null));
        tail = run.catch(() => {});
        settle(id, null, await run);
      }).catch((e) => settle(id, e));
    });
  }

  return Object.freeze({
    hash,
    get mode() { return inline ? 'inline' : 'worker'; },
    get active() { return pending.size; },
    close() { closed = true; for (const p of [...pending.values()]) p.abort(); drop(); },
  });
}
