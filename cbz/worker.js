// cbz/worker.js — calcula SHA-256 fora da thread da interface (Worker do tipo "module").
// Recebe:  { type: 'hash', id, blob, blockSize?, maxBlockSize? } | { type: 'cancel', id } | { type: 'status' }
// Envia:   { type: 'ready' } | { type: 'progress', id, processed, total, percent }
//          { type: 'done', id, hash, size } | { type: 'error', id, error: { name, code, message } } | { type: 'status', active }
// Um arquivo por vez (um único bloco na memória); os demais esperam na fila.
import { hashBlob, abortError } from './sha256.js';

const describe = (e) => ({ name: e?.name || 'Error', code: e?.name === 'AbortError' ? 'aborted' : e?.code || (e instanceof TypeError || e instanceof RangeError ? 'invalid' : 'internal'), message: String(e?.message || e) });

export function createHashHandler(post) {
  const jobs = new Map(), queue = [];
  let running = false;
  const fail = (id, e) => post({ type: 'error', id, error: describe(e) });

  async function pump() {
    if (running) return;
    running = true;
    for (let job = queue.shift(); job; job = queue.shift()) {
      const { id, options, controller } = job;
      try {
        const size = job.blob.size;
        const hash = await hashBlob(job.blob, { ...options, signal: controller.signal, onProgress: (p) => post({ type: 'progress', id, ...p }) });
        jobs.delete(id); post({ type: 'done', id, hash, size });
      } catch (e) { jobs.delete(id); fail(id, e); }
      job.blob = null;
    }
    running = false;
  }

  return function handle(message) {
    const { type, id, blob, blockSize, maxBlockSize } = message || {};
    if (type === 'status') return post({ type: 'status', active: jobs.size });
    if (typeof id !== 'string' && !Number.isInteger(id)) return;   // sem identificador não há a quem responder
    if (type === 'cancel') {
      const job = jobs.get(id);
      if (!job) return;
      job.controller.abort();
      const i = queue.indexOf(job);
      if (i >= 0) { queue.splice(i, 1); jobs.delete(id); job.blob = null; fail(id, abortError()); }
    } else if (type === 'hash') {
      if (jobs.has(id)) return fail(id, Object.assign(new Error('identificador já em uso'), { code: 'duplicate-id' }));
      const job = { id, blob, options: { blockSize, maxBlockSize }, controller: new AbortController() };
      jobs.set(id, job); queue.push(job); pump();
    }
  };
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const handle = createHashHandler((m) => self.postMessage(m));
  self.onmessage = (e) => handle(e.data);
  self.postMessage({ type: 'ready' });
}
