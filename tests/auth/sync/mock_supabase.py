#!/usr/bin/env python3
"""SERVIDOR SIMULADO (NÃO é o Supabase real): Auth (mock_gotrue.py) + um subconjunto da API REST do PostgREST para
public.books / public.marks, reproduzindo a lógica de 01_schema.sql (triggers de revisão PT409/PT428, imutáveis/write-once,
unique(user_id,sha256), marcador ativo único por página, FK, RLS por user_id=sub do JWT, sem DELETE) e os códigos HTTP
documentados do PostgREST (SQLSTATE PTxyz -> HTTP xyz; 23505/23503 -> 409; 23514 -> 400; anon sem privilégio -> 401).
Controles de teste (não existem no real): /__rest/reset, /__rest/state, /__rest/fail, /__rest/revoke_token.
Uso: python3 mock_supabase.py --port 9100"""
import argparse, copy, hashlib, os, re, sys, threading, time
from datetime import datetime, timezone, timedelta
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'auth'))
from flask import jsonify, request, Response
from mock_gotrue import create_app, unb64

UTC = timezone.utc
BOOK_COLS = ['user_id', 'id', 'title', 'name', 'size_bytes', 'pages', 'page', 'pct', 'sha256', 'file_path', 'cover_path', 'added_at', 'last_opened_at',
             'progress_at', 'client_updated_at', 'deleted_at', 'progress_rev', 'meta_rev', 'delete_rev', 'base_revs', 'server_updated_at']
MARK_COLS = ['user_id', 'id', 'book_id', 'page', 'created_at', 'client_updated_at', 'deleted_at', 'rev', 'base_rev', 'server_updated_at']
TS = {'added_at', 'last_opened_at', 'progress_at', 'client_updated_at', 'deleted_at', 'server_updated_at', 'created_at'}
INT = {'size_bytes', 'pages', 'page', 'pct', 'progress_rev', 'meta_rev', 'delete_rev', 'rev', 'base_rev'}
EPOCH = datetime(1970, 1, 1, tzinfo=UTC)

class PgErr(Exception):
    def __init__(s, state, msg, detail=None, http=None): s.state, s.msg, s.detail, s.http = state, msg, detail, http

def pts(v):
    if v is None: return None
    if isinstance(v, datetime): return v
    s = str(v).replace('Z', '+00:00')
    m = re.match(r'^(.*?\.\d{6})\d*(.*)$', s)
    if m: s = m.group(1) + m.group(2)
    return datetime.fromisoformat(s).astimezone(UTC)
def fts(d): return None if d is None else d.astimezone(UTC).strftime('%Y-%m-%dT%H:%M:%S.%f') + '+00:00'

S_CFG_DEFAULT = {}
def register(app, key):
    L = threading.Lock()
    S = {}
    def fresh(): return dict(books={}, marks={}, clock=datetime(2026, 12, 1, tzinfo=UTC), fail=[], revoked=set(), log=[], offset=0, objects={}, cfg={'limit': 52428800, 'wrap400': False, 'slow': 0, **S_CFG_DEFAULT})
    S.update(fresh())
    def tick():
        real = datetime.now(UTC) + timedelta(seconds=S['offset'])
        S['clock'] = max(S['clock'] + timedelta(microseconds=1), real); return S['clock']
    def http_of(e):
        if e.http: return e.http
        if re.match(r'^PT\d{3}$', e.state): return int(e.state[2:])
        return {'23505': 409, '23503': 409, '23514': 400, '23502': 400, '42501': 401, 'PGRST204': 400, '22P02': 400}.get(e.state, 400)
    def err(e): return jsonify(dict(code=e.state, message=e.msg, details=e.detail, hint=None)), http_of(e)
    def auth_user():
        if request.headers.get('apikey') != key: raise PgErr('PGRST301', 'No API key found in request', http=401)
        h = request.headers.get('Authorization', '')
        if not h.startswith('Bearer ') or h[7:].startswith('sb_') or h[7:] == key: raise PgErr('42501', 'permission denied for table books', http=401)   # anon: sem privilégio
        try: p = unb64(h[7:].split('.')[1])
        except Exception: raise PgErr('PGRST301', 'JWT invalid', http=401)
        import time
        if p['exp'] <= time.time() + S['offset']: raise PgErr('PGRST301', 'JWT expired', http=401)
        if p.get('session_id') in S['revoked']: raise PgErr('PGRST301', 'JWT expired', http=401)
        return p['sub']
    def coerce(col, v):
        if col in TS: return pts(v)
        if col in INT: return int(v)
        return v
    def out(row, cols):
        r = {}
        for c in cols:
            v = row.get(c); r[c] = fts(v) if c in TS else v
        return r
    def book_checks(b):
        if b['title'] is None: raise PgErr('23502', 'null value in column "title" of relation "books" violates not-null constraint')
        if not (1 <= len(b['title']) <= 500): raise PgErr('23514', 'new row for relation "books" violates check constraint "books_title_check"')
        if b['name'] is not None and len(b['name']) > 500: raise PgErr('23514', 'check violation name')
        if b['size_bytes'] is not None and b['size_bytes'] < 0: raise PgErr('23514', 'check violation size_bytes')
        if b['pages'] < 0 or b['page'] < 1 or not (0 <= b['pct'] <= 100): raise PgErr('23514', 'check violation pages/page/pct')
        if b['sha256'] is not None and not re.match(r'^[0-9a-f]{64}$', b['sha256']): raise PgErr('23514', 'check violation sha256')
        if b['file_path'] is not None and b['file_path'] != f"{b['user_id']}/{b['id']}.pdf": raise PgErr('23514', 'books_file_path_chk')
    def books_guard(old, new):
        if old is None:
            new.update(progress_rev=1, meta_rev=1, delete_rev=1, base_revs=None, server_updated_at=tick()); return new
        b = new['base_revs']; bad = ''
        for f in ('user_id', 'id', 'added_at'):
            if new[f] != old[f]: bad += ' ' + f
        for f in ('name', 'size_bytes', 'sha256', 'file_path', 'cover_path'):
            if old[f] is not None and new[f] != old[f]: bad += ' ' + f
        if old['pages'] != 0 and new['pages'] != old['pages']: bad += ' pages'
        if bad: raise PgErr('23514', 'books: campos imutaveis/write-once alterados:' + bad)
        for f in ('progress_rev', 'meta_rev', 'delete_rev'): new[f] = old[f]
        vs = [x for x in (old['last_opened_at'], new['last_opened_at']) if x is not None]; new['last_opened_at'] = max(vs) if vs else None
        chp = new['page'] != old['page'] or new['pct'] != old['pct']; chm = new['title'] != old['title']; chd = new['deleted_at'] != old['deleted_at']
        if (chp or chm or chd) and b is not None and not isinstance(b, dict): raise PgErr('23514', 'books: base_revs deve ser um objeto JSON')
        def cas(g, k, cur):
            if b is None or b.get(k) is None: raise PgErr('PT428', 'REV_REQUIRED:' + g, f'current_rev={cur}')
            if int(b[k]) != cur: raise PgErr('PT409', 'CONFLICT:' + g, f'current_rev={cur}')
        if chp: cas('progress', 'progress', old['progress_rev']); new['progress_rev'] = old['progress_rev'] + 1
        else: new['progress_at'] = old['progress_at']
        if chm: cas('meta', 'meta', old['meta_rev']); new['meta_rev'] = old['meta_rev'] + 1
        if chd: cas('delete', 'delete', old['delete_rev']); new['delete_rev'] = old['delete_rev'] + 1
        if not (chm or chd): new['client_updated_at'] = old['client_updated_at']
        new['base_revs'] = None; new['server_updated_at'] = tick(); return new
    def marks_guard(old, new):
        if old is None: new.update(rev=1, base_rev=None, server_updated_at=tick()); return new
        bad = ''.join(' ' + f for f in ('user_id', 'id', 'book_id', 'page', 'created_at') if new[f] != old[f])
        if bad: raise PgErr('23514', 'marks: campos imutaveis alterados:' + bad)
        new['rev'] = old['rev']
        if new['deleted_at'] != old['deleted_at']:
            if new['base_rev'] is None: raise PgErr('PT428', 'REV_REQUIRED:mark', f"current_rev={old['rev']}")
            if new['base_rev'] != old['rev']: raise PgErr('PT409', 'CONFLICT:mark', f"current_rev={old['rev']}")
            new['rev'] = old['rev'] + 1
        else: new['client_updated_at'] = old['client_updated_at']
        new['base_rev'] = None; new['server_updated_at'] = tick(); return new
    def uniq_books(uid, row, ignore=None):
        for (u, i), r in S['books'].items():
            if u != uid or i == ignore: continue
            if row['sha256'] is not None and r['sha256'] == row['sha256']: raise PgErr('23505', 'duplicate key value violates unique constraint "books_sha_per_user_uq"')
    def uniq_marks(uid, row, ignore=None):
        if row['deleted_at'] is not None: return
        for (u, i), r in S['marks'].items():
            if u == uid and i != ignore and r['book_id'] == row['book_id'] and r['page'] == row['page'] and r['deleted_at'] is None:
                raise PgErr('23505', 'duplicate key value violates unique constraint "marks_live_page_uq"')
    def fk(uid, row):
        if (uid, row['book_id']) not in S['books']: raise PgErr('23503', 'insert or update on table "marks" violates foreign key constraint "marks_book_fk"')
    def table(name): return (S['books'], BOOK_COLS, books_guard) if name == 'books' else (S['marks'], MARK_COLS, marks_guard)
    def match(row, args):
        for k, v in args.items():
            if k in ('select', 'order', 'limit', 'offset'): continue
            if k not in row: raise PgErr('42703', f'column {k} does not exist')
            op, _, val = v.partition('.'); cur = row[k]
            if op == 'is': ok = (cur is None) if val == 'null' else (cur is not None)
            else:
                cv = coerce(k, val); ok = {'eq': cur == cv, 'neq': cur != cv, 'gt': cur is not None and cur > cv, 'gte': cur is not None and cur >= cv, 'lt': cur is not None and cur < cv}[op]
            if not ok: return False
        return True
    def fail_check(phase, target='rest'):
        if S['fail'] and S['fail'][0]['phase'] == phase and S['fail'][0].get('target', 'rest') == target and request.method == S['fail'][0].get('method', request.method):
            f = S['fail'][0]; f['n'] -= 1
            if f['n'] <= 0: S['fail'].pop(0)
            return f
        return None
    @app.route('/rest/v1/<name>', methods=['GET', 'POST', 'PATCH', 'DELETE'])
    def rest(name):
        if name not in ('books', 'marks'): return jsonify(code='PGRST205', message=f'Could not find the table public.{name}'), 404
        with L:
            S['log'].append(dict(m=request.method, t=name, q=dict(request.args), body=request.get_json(silent=True)))
            try:
                if request.method == 'DELETE': raise PgErr('42501', f'permission denied for table {name}', http=403)
                uid = auth_user()
                f = fail_check('before')
                if f: return jsonify(code='XX000', message='simulated server failure'), f.get('status', 500)
                rows, cols, guard = table(name); data = request.get_json(silent=True); prefer = request.headers.get('Prefer', '')
                if request.method == 'GET':
                    sel = [r for (u, _), r in rows.items() if u == uid and match(r, request.args)]
                    for spec in reversed((request.args.get('order') or '').split(',')):
                        if spec: c, _, d = spec.partition('.'); sel.sort(key=lambda r: (r[c] is None, r[c]), reverse=(d == 'desc'))
                    off = int(request.args.get('offset', 0)); lim = min(int(request.args.get('limit', 1000)), 1000); res = [out(r, cols) for r in sel[off:off + lim]]
                    return jsonify(res)
                if request.method == 'POST':
                    items = data if isinstance(data, list) else [data]; new_rows = []; staged = {}
                    for it in items:
                        for k in it:
                            if k not in cols: raise PgErr('PGRST204', f"Could not find the '{k}' column of '{name}' in the schema cache")
                        row = {c: None for c in cols}
                        if name == 'books': row.update(pages=0, page=1, pct=0, progress_at=EPOCH, added_at=tick(), client_updated_at=tick(), progress_rev=1, meta_rev=1, delete_rev=1)
                        else: row.update(created_at=tick(), client_updated_at=tick(), rev=1)
                        for k, v in it.items(): row[k] = coerce(k, v) if v is not None else None
                        row['user_id'] = uid
                        if (uid, row['id']) in rows or (uid, row['id']) in staged: raise PgErr('23505', f'duplicate key value violates unique constraint "{name}_pkey"')
                        if name == 'books': book_checks(row); uniq_books(uid, row)
                        else:
                            if row['page'] is None or row['page'] < 1: raise PgErr('23514', 'marks page check')
                            fk(uid, row); uniq_marks(uid, row)
                        new_rows.append(guard(None, row)); staged[(uid, row['id'])] = row
                    f = fail_check('after')
                    rows.update(staged)
                    if f: return jsonify(code='XX000', message='simulated lost response'), f.get('status', 504)
                    return (jsonify([out(r, cols) for r in new_rows]), 201) if 'return=representation' in prefer else ('', 201)
                if request.method == 'PATCH':
                    sel = [r for (u, _), r in rows.items() if u == uid and match(r, request.args)]; staged = []
                    for old in sel:
                        new = copy.deepcopy(old)
                        for k, v in (data or {}).items():
                            if k not in cols: raise PgErr('PGRST204', f"Could not find the '{k}' column of '{name}' in the schema cache")
                            new[k] = coerce(k, v) if v is not None and k != 'base_revs' else v
                        new['user_id'] = old['user_id'] if 'user_id' not in (data or {}) else new['user_id']
                        if name == 'books': book_checks(new)
                        new = guard(old, new)
                        if name == 'books': uniq_books(uid, new, ignore=old['id'])
                        else: uniq_marks(uid, new, ignore=old['id'])
                        staged.append(new)
                    f = fail_check('after')
                    for n in staged: rows[(uid, n['id'])] = n
                    if f: return jsonify(code='XX000', message='simulated lost response'), f.get('status', 504)
                    return (jsonify([out(r, cols) for r in staged]), 200) if 'return=representation' in prefer else ('', 204)
            except PgErr as e: return err(e)

    # ---------- Storage (subconjunto): POST /storage/v1/object/<bucket>/<path>, HEAD|GET /storage/v1/object/authenticated/<bucket>/<path> ----------
    UUID_PATH = r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg)'
    def serr(code, error, msg, http=None):
        h = 400 if (S['cfg']['wrap400'] and code in (403, 409, 413, 415)) else (http or code)   # o Storage real às vezes devolve o código só no corpo
        return jsonify(statusCode=str(code), error=error, message=msg), h
    @app.route('/storage/v1/object/<bucket>/<path:p>', methods=['POST', 'PUT'])
    def st_upload(bucket, p):
        if S['cfg'].get('slow'): time.sleep(S['cfg']['slow'])   # simula envio demorado (fora do lock global, para testar concorrência/aborto)
        with L:
            S['log'].append(dict(m='POST', t='storage', q={'path': p}, body={'ctype': request.headers.get('Content-Type'), 'upsert': request.headers.get('x-upsert'), 'len': request.content_length}))
            try: uid = auth_user()
            except PgErr as e: return serr(401, 'Unauthorized', e.msg)
            f = fail_check('before', 'storage')
            if f: return jsonify(statusCode=str(f.get('status', 500)), error='Internal', message='simulated storage failure'), f.get('status', 500)
            if bucket != 'pdfs' or not re.match('^' + uid + '/' + UUID_PATH + '$', p): return serr(403, 'Unauthorized', 'new row violates row-level security policy')
            if request.method == 'PUT' or request.headers.get('x-upsert', 'false').lower() == 'true': return serr(403, 'Unauthorized', 'new row violates row-level security policy')   # sem política de UPDATE
            ct = (request.headers.get('Content-Type') or '').split(';')[0].strip()
            if S['cfg'].get('reject_mime'): return serr(415, 'invalid_mime_type', f'mime type {ct} is not supported')
            if ct not in ('application/pdf', 'image/jpeg'): return serr(415, 'invalid_mime_type', f'mime type {ct} is not supported')
            data = request.get_data()
            if len(data) > S['cfg']['limit']: return serr(413, 'Payload too large', 'The object exceeded the maximum allowed size')
            if p in S['objects']: return serr(409, 'Duplicate', 'The resource already exists')
            S['objects'][p] = dict(uid=uid, size=len(data), ctype=ct, sha=hashlib.sha256(data).hexdigest())
            f = fail_check('after', 'storage')
            if f: return jsonify(statusCode=str(f.get('status', 504)), error='Gateway', message='simulated lost response'), f.get('status', 504)
            return jsonify(Id=hashlib.md5(p.encode()).hexdigest(), Key=f'{bucket}/{p}')
    @app.route('/storage/v1/object/authenticated/<bucket>/<path:p>', methods=['GET', 'HEAD'])
    def st_head(bucket, p):
        with L:
            S['log'].append(dict(m=request.method, t='storage', q={'path': p}, body=None))
            try: uid = auth_user()
            except PgErr as e: return serr(401, 'Unauthorized', e.msg)
            o = S['objects'].get(p)
            seq = S['cfg'].get('head_seq')   # teste: respostas forçadas de HEAD, uma por requisição ("real" = comportamento normal)
            if seq and request.method == 'HEAD':
                f = seq.pop(0)
                if f != 'real': return Response(b'', int(f))
            if bucket != 'pdfs' or o is None or o['uid'] != uid or not p.startswith(uid + '/'):
                ms = int(S['cfg'].get('head_missing', 404))   # o Storage real pode responder 400 (ou 404) para objeto ausente
                return Response(b'', ms) if request.method == 'HEAD' else serr(404, 'not_found', 'Object not found', http=ms)
            return Response(b'\0' * o['size'], 200, headers={'Content-Length': str(o['size']), 'Content-Type': o['ctype']})
    @app.post('/__rest/config')
    def r_config():
        S['cfg'].update(request.get_json() or {}); return jsonify(S['cfg'])
    @app.post('/__rest/reset')
    def r_reset():
        S.clear(); S.update(fresh()); return jsonify(ok=True)
    @app.get('/__rest/state')
    def r_state():
        return jsonify(books=[out(r, BOOK_COLS) for r in S['books'].values()], marks=[out(r, MARK_COLS) for r in S['marks'].values()], objects=[dict(name=k, **{x: v[x] for x in ('uid', 'size', 'ctype', 'sha')}) for k, v in S['objects'].items()], log=S['log'])
    @app.post('/__rest/fail')
    def r_fail():   # {"phase":"before"|"after","n":1,"method":"PATCH","status":500}: before = erro sem aplicar; after = aplica e PERDE a resposta
        S['fail'].append(request.get_json()); return jsonify(ok=True)
    @app.post('/__rest/revoke_token')
    def r_revoke():
        S['revoked'].add(request.get_json()['session_id']); return jsonify(ok=True)
    @app.post('/__rest/offset')
    def r_offset():
        S['offset'] = (request.get_json() or {}).get('seconds', 0); return jsonify(ok=True)

if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('--port', type=int, default=9100); ap.add_argument('--key', default='sb_publishable_test_key_000000')
    ap.add_argument('--site-url', default='http://localhost:8200/leitor-pdf-app/'); ap.add_argument('--head-missing', type=int, default=404); a = ap.parse_args()
    app = create_app(a.key, a.site_url, {a.site_url, a.site_url.rstrip('/') + '/'}); register(app, a.key); S_CFG_DEFAULT['head_missing'] = a.head_missing; app.run(port=a.port, threaded=True)
