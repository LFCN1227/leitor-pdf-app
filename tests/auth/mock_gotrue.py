#!/usr/bin/env python3
"""SERVIDOR SIMULADO da API do Supabase Auth (GoTrue) — SÓ PARA TESTES. NÃO é o Supabase real.
Reproduz o comportamento documentado: signup (com/sem confirmação de e-mail, e-mail repetido "ofuscado"),
token (senha/refresh com rotação), user (GET/PUT), logout, recover, verify (links de e-mail com redirect e
fragmento #access_token=...), allow-list de redirect_to, rate limit, revogação de sessão. Uso:
python3 mock_gotrue.py --port 9100 [--key KEY] [--site-url URL]"""
import argparse, base64, json, re, secrets, time, uuid
from urllib.parse import urlencode
from flask import Flask, jsonify, redirect, request

def b64(d): return base64.urlsafe_b64encode(d if isinstance(d, bytes) else json.dumps(d).encode()).decode().rstrip('=')
def unb64(s): return json.loads(base64.urlsafe_b64decode(s + '=' * (-len(s) % 4)))

def create_app(api_key, site_url, allowed):
    app = Flask(__name__)
    def fresh(): return dict(users={}, refresh={}, sessions=set(), otps={}, outbox=[], log=[], cfg=dict(confirm_email=True, signups=True, rate_limit=False, min_len=6, offset=0, ttl=3600))
    S = fresh(); C = lambda: S['cfg']
    now = lambda: time.time() + C()['offset']
    def err(status, code, msg, **extra): return jsonify(dict(code=status, error_code=code, msg=msg, **extra)), status
    def uobj(u, ident=True): return dict(id=u['id'], aud='authenticated', role='authenticated', email=u['email'], email_confirmed_at='2026-01-01T00:00:00Z' if u['confirmed'] else None,
        created_at='2026-01-01T00:00:00Z', app_metadata={'provider': 'email'}, user_metadata={}, identities=[{'id': u['id'], 'provider': 'email'}] if ident else [])
    def session(u, sid=None):
        sid = sid or secrets.token_hex(8); S['sessions'].add(sid); exp = int(now() + C()['ttl']); rt = secrets.token_urlsafe(16)
        S['refresh'][rt] = dict(email=u['email'], sid=sid, used=False)
        jwt = b64({'alg': 'HS256', 'typ': 'JWT'}) + '.' + b64(dict(sub=u['id'], email=u['email'], role='authenticated', aud='authenticated', exp=exp, session_id=sid)) + '.' + b64(b'sig')
        return dict(access_token=jwt, token_type='bearer', expires_in=C()['ttl'], expires_at=exp, refresh_token=rt, user=uobj(u))
    def who():
        h = request.headers.get('Authorization', '')
        if not h.startswith('Bearer ') or h[7:].startswith('sb_'): return None, err(401, 'bad_jwt', 'missing sub claim')
        try: p = unb64(h[7:].split('.')[1])
        except Exception: return None, err(401, 'bad_jwt', 'invalid JWT: unable to parse or verify signature')
        if p['exp'] <= now(): return None, err(401, 'bad_jwt', 'invalid JWT: token is expired')
        if p['session_id'] not in S['sessions']: return None, err(403, 'session_not_found', 'Session from session_id claim in JWT does not exist')
        u = next((x for x in S['users'].values() if x['id'] == p['sub']), None)
        return (u, None) if u else (None, err(403, 'user_not_found', 'User from sub claim in JWT does not exist'))
    @app.after_request
    def cors(r):
        r.headers['Access-Control-Allow-Origin'] = '*'; r.headers['Access-Control-Allow-Headers'] = 'apikey, authorization, content-type, x-client-info, prefer, accept, x-upsert, cache-control'
        r.headers['Access-Control-Allow-Methods'] = 'GET,POST,PUT,PATCH,OPTIONS'; return r
    @app.before_request
    def pre():
        if request.method == 'OPTIONS': return ('', 204)
        if request.path.startswith('/auth/v1/') and request.path != '/auth/v1/verify':
            S['log'].append(dict(m=request.method, p=request.path, apikey=request.headers.get('apikey'), auth=(request.headers.get('Authorization') or '')[:14]))
            if request.headers.get('apikey') != api_key: return err(401, 'no_authorization', 'No API key found in request')
    @app.post('/auth/v1/signup')
    def signup():
        if C()['rate_limit']: return err(429, 'over_email_send_rate_limit', 'email rate limit exceeded')
        if not C()['signups']: return err(422, 'signup_disabled', 'Signups not allowed for this instance')
        b = request.get_json(silent=True) or {}; email = (b.get('email') or '').strip().lower(); pw = b.get('password') or ''
        if not re.match(r'^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$', email): return err(422, 'validation_failed', 'Unable to validate email address: invalid format')
        if len(pw) < C()['min_len']: return err(422, 'weak_password', f"Password should be at least {C()['min_len']} characters.", weak_password={'reasons': ['length']})
        if email in S['users']:
            if C()['confirm_email']: return jsonify(uobj(S['users'][email], ident=False))   # e-mail repetido "ofuscado": identities vazio
            return err(422, 'user_already_exists', 'User already registered')
        u = S['users'][email] = dict(id=str(uuid.uuid4()), email=email, password=pw, confirmed=not C()['confirm_email'])
        if C()['confirm_email']:
            tk = secrets.token_urlsafe(12); S['otps'][tk] = dict(email=email, type='signup', exp=now() + 86400, used=False)
            S['outbox'].append(dict(to=email, type='signup', link=f"{request.host_url}auth/v1/verify?" + urlencode(dict(token=tk, type='signup', redirect_to=request.args.get('redirect_to', '')))))
            return jsonify(uobj(u))
        return jsonify(session(u))
    @app.post('/auth/v1/token')
    def token():
        if C()['rate_limit']: return err(429, 'over_request_rate_limit', 'Request rate limit reached')
        b = request.get_json(silent=True) or {}; gt = request.args.get('grant_type')
        if gt == 'password':
            u = S['users'].get((b.get('email') or '').lower())
            if not u or u['password'] != b.get('password'): return err(400, 'invalid_credentials', 'Invalid login credentials')
            if not u['confirmed']: return err(400, 'email_not_confirmed', 'Email not confirmed')
            return jsonify(session(u))
        if gt == 'refresh_token':
            r = S['refresh'].get(b.get('refresh_token'))
            if not r: return err(400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found')
            if r['used']: return err(400, 'refresh_token_already_used', 'Invalid Refresh Token: Already Used')
            if r['sid'] not in S['sessions']: return err(400, 'session_not_found', 'Invalid Refresh Token: Session Not Found')
            r['used'] = True; return jsonify(session(S['users'][r['email']], r['sid']))
        return err(400, 'validation_failed', 'unsupported_grant_type')
    @app.route('/auth/v1/user', methods=['GET', 'PUT'])
    def user():
        u, e = who()
        if e: return e
        if request.method == 'PUT':
            pw = (request.get_json(silent=True) or {}).get('password')
            if pw is not None:
                if pw == u['password']: return err(422, 'same_password', 'New password should be different from the old password.')
                if len(pw) < C()['min_len']: return err(422, 'weak_password', f"Password should be at least {C()['min_len']} characters.", weak_password={'reasons': ['length']})
                u['password'] = pw
        return jsonify(uobj(u))
    @app.post('/auth/v1/logout')
    def logout():
        u, e = who()
        if e: return e
        S['sessions'].discard(unb64(request.headers['Authorization'][7:].split('.')[1])['session_id']); return ('', 204)
    @app.post('/auth/v1/recover')
    def recover():
        if C()['rate_limit']: return err(429, 'over_email_send_rate_limit', 'email rate limit exceeded')
        email = ((request.get_json(silent=True) or {}).get('email') or '').strip().lower()
        if not re.match(r'^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$', email): return err(422, 'validation_failed', 'Unable to validate email address: invalid format')
        if email in S['users']:
            tk = secrets.token_urlsafe(12); S['otps'][tk] = dict(email=email, type='recovery', exp=now() + 3600, used=False)
            S['outbox'].append(dict(to=email, type='recovery', link=f"{request.host_url}auth/v1/verify?" + urlencode(dict(token=tk, type='recovery', redirect_to=request.args.get('redirect_to', '')))))
        return jsonify({})   # sempre 200 (não revela se o e-mail existe)
    @app.get('/auth/v1/verify')
    def verify():
        rt = request.args.get('redirect_to', ''); base = rt if (rt in allowed or rt in C().get('allowed', [])) else site_url   # fora da allow-list => Site URL (como o Supabase)
        o = S['otps'].get(request.args.get('token'))
        if not o or o['used'] or o['exp'] <= now(): return redirect(base + '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired')
        o['used'] = True; u = S['users'][o['email']]; u['confirmed'] = True; s = session(u)
        return redirect(base + '#' + urlencode(dict(access_token=s['access_token'], expires_at=s['expires_at'], expires_in=s['expires_in'], refresh_token=s['refresh_token'], token_type='bearer', type=o['type'])))
    # ---- controle de teste (não existem no Supabase real) ----
    @app.post('/__reset')
    def reset():
        nonlocal S
        S = fresh(); S['cfg'].update(request.get_json(silent=True) or {}); return jsonify(ok=True)
    @app.post('/__cfg')
    def cfg(): C().update(request.get_json(silent=True) or {}); return jsonify(C())
    @app.get('/__outbox')
    def outbox(): return jsonify(S['outbox'])
    @app.get('/__log')
    def log(): return jsonify(S['log'])
    @app.post('/__revoke')
    def revoke():
        email = (request.get_json(silent=True) or {}).get('email'); S['sessions'].clear() if not email else None
        for r in S['refresh'].values():
            if r['email'] == email: S['sessions'].discard(r['sid'])
        return jsonify(ok=True)
    return app

if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('--port', type=int, default=9100); ap.add_argument('--key', default='sb_publishable_test_key_000000')
    ap.add_argument('--site-url', default='http://localhost:8200/leitor-pdf-app/'); a = ap.parse_args()
    create_app(a.key, a.site_url, {a.site_url, a.site_url.rstrip('/') + '/'}).run(port=a.port, threaded=True)
