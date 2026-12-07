#!/usr/bin/env python3
"""Roda os testes de autenticação contra o Supabase SIMULADO: unitários (Node) + interface (Playwright)."""
import os, subprocess, sys, time, urllib.request
H = os.path.dirname(os.path.abspath(__file__)); rc = 0
m = subprocess.Popen([sys.executable, os.path.join(H, 'mock_gotrue.py'), '--port', '9100'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(40):
        try: urllib.request.urlopen('http://localhost:9100/__log', timeout=1); break
        except Exception: time.sleep(.25)
    rc |= subprocess.call(['node', os.path.join(H, 'unit.mjs')], env={**os.environ, 'MOCK_URL': 'http://localhost:9100'})
finally: m.terminate()
time.sleep(.5); rc |= subprocess.call([sys.executable, os.path.join(H, 'e2e.py')]); sys.exit(rc)
