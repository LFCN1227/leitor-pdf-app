#!/usr/bin/env python3
"""Roda os testes da sincronização: (1) motor em Node contra o servidor SIMULADO, (2) interface em Chromium. Nenhum usa o Supabase real."""
import os, subprocess, sys, time
HERE = os.path.dirname(os.path.abspath(__file__)); fails = 0
srv = subprocess.Popen([sys.executable, os.path.join(HERE, 'mock_supabase.py'), '--port', '9150'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(3)
try:
    for t in ('engine.mjs', 'upload.mjs'): fails += subprocess.call(['node', os.path.join(HERE, t)], env={**os.environ, 'MOCK_URL': 'http://localhost:9150'}) != 0
finally: srv.terminate()
fails += subprocess.call([sys.executable, os.path.join(HERE, 'e2e.py')]) != 0
sys.exit(1 if fails else 0)
