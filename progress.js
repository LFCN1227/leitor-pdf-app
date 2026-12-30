// progress.js — progresso e marcadores, independentes do formato (usa só número e total de páginas).
export const pctOf = (page, total) => Math.round((page / total) * 100);
export function createProgress({ tx, mut, put, uid }) {
  const byBook = (id) => tx('marks', 'readonly', (t) => t.objectStore('marks').index('bookId').getAll(id));
  return {
    /* 'last' (último acesso local) sempre; progressAt/updatedAt/syncPending só se a página mudou de verdade */
    async save(id, page, total) {
      const n = Date.now(), pct = pctOf(page, total);
      await mut('books', id, (b) => { b.last = n; if (b.page !== page) { b.page = page; b.pct = pct; b.progressAt = n; b.updatedAt = n; b.syncPending = 1; } });
      return { page, pct };
    },
    async openMarks(bookId) {
      let marks = (await byBook(bookId)).filter((m) => !m.deletedAt);
      return {
        has: (page) => marks.some((m) => m.page === page),
        async toggle(page) {
          const m = marks.find((x) => x.page === page), n = Date.now();
          if (m) { marks = marks.filter((x) => x !== m); await mut('marks', m.id, (v) => { v.deletedAt = n; v.updatedAt = n; v.syncPending = 1; }); return; }
          const old = (await byBook(bookId)).find((v) => v.page === page); let x;
          if (old) await mut('marks', old.id, (v) => { v.deletedAt = null; v.updatedAt = n; v.syncPending = 1; x = v; });
          else { x = { id: uid(), bookId, page, created: n, updatedAt: n, deletedAt: null, syncPending: 1 }; await put('marks', x); }
          marks.push(x);
        },
      };
    },
  };
}
