#!/usr/bin/env python3
"""Hospeda o app sob o SUBCAMINHO /leitor-pdf-app/ (como o GitHub Pages de projeto) e serve um config.js de TESTE
apontando para o Supabase simulado (o config.js real do repositório não é tocado). Só para testes."""
import argparse, os
from flask import Flask, Response, abort, send_from_directory
ap = argparse.ArgumentParser(); ap.add_argument('--port', type=int, default=8200); ap.add_argument('--root', required=True)
ap.add_argument('--prefix', default='/leitor-pdf-app'); ap.add_argument('--supabase-url', default='http://localhost:9100'); ap.add_argument('--key', default='sb_publishable_test_key_000000')
ap.add_argument('--no-config', action='store_true', help='serve o config.js REAL do repositório (vazio)'); ap.add_argument('--empty-config', action='store_true', help='config.js sem Supabase'); a = ap.parse_args()
app = Flask(__name__)
@app.after_request
def nocache(r): r.headers['Cache-Control'] = 'no-cache'; return r
@app.route(a.prefix + '/')
def index(): return send_from_directory(a.root, 'index.html')
@app.route(a.prefix + '/<path:p>')
def files(p):
    if p == 'config.js' and a.empty_config:
        return Response("export const SUPABASE_URL = '';\nexport const SUPABASE_KEY = '';\n", mimetype='text/javascript')
    if p == 'config.js' and not a.no_config:
        return Response(f"export const SUPABASE_URL = '{a.supabase_url}';\nexport const SUPABASE_KEY = '{a.key}';\n", mimetype='text/javascript')
    if p.startswith('tests/') or not os.path.isfile(os.path.join(a.root, p)): abort(404)
    return send_from_directory(a.root, p)
app.run(port=a.port, threaded=True)
