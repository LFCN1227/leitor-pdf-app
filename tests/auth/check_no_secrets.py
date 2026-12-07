#!/usr/bin/env python3
"""Verifica se há SEGREDOS de verdade nos arquivos do site (que é público). Uso: python3 tests/auth/check_no_secrets.py [pasta]
Falha se achar: JWT com role service_role/supabase_admin/postgres, chave sb_secret_*, string de conexão com senha, ou se
config.js tiver uma chave que não seja publishable (sb_publishable_*) / anon (JWT role=anon). A mera PALAVRA "service_role"
(que auth.js usa para RECUSAR a chave) não é problema. A publishable/anon key é pública por desenho e é permitida."""
import base64, json, os, re, sys
root = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
SKIP = {'.git', 'node_modules', 'vendor'}; BIN = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.woff', '.woff2'}
JWT = re.compile(r'eyJ[A-Za-z0-9_-]{10,}\.([A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{3,}'); bad = []
def role(tok):
    try: return json.loads(base64.urlsafe_b64decode(tok + '=' * (-len(tok) % 4))).get('role')
    except Exception: return None
for d, ds, fs in os.walk(root):
    ds[:] = [x for x in ds if x not in SKIP]
    for f in fs:
        if os.path.splitext(f)[1].lower() in BIN: continue
        p = os.path.join(d, f); rel = os.path.relpath(p, root); t = open(p, encoding='utf-8', errors='ignore').read()
        for m in JWT.finditer(t):
            r = role(m.group(1))
            if r in ('service_role', 'supabase_admin', 'postgres'): bad.append((rel, 'JWT com role=' + r))
        if re.search(r'sb_secret_[A-Za-z0-9_-]{10,}', t): bad.append((rel, 'chave sb_secret_*'))
        if re.search(r'postgres(ql)?://[^\s\'"]*:[^\s\'"@]+@', t): bad.append((rel, 'string de conexão com senha'))
cfgp = os.path.join(root, 'config.js')
if os.path.isfile(cfgp):
    t = open(cfgp, encoding='utf-8').read(); k = re.search(r"SUPABASE_KEY\s*=\s*'([^']*)'", t); k = k.group(1) if k else ''
    if k and not (k.startswith('sb_publishable_') or (JWT.match(k) and role(JWT.match(k).group(1)) == 'anon')): bad.append(('config.js', 'SUPABASE_KEY não é publishable/anon'))
    print('config.js:', 'SUPABASE_KEY vazia (conta desativada)' if not k else 'SUPABASE_KEY preenchida com chave pública')
for rel, why in bad: print('ENCONTRADO:', rel, '-', why)
print('OK: nenhum segredo administrativo encontrado.' if not bad else f'{len(bad)} problema(s).'); sys.exit(1 if bad else 0)
