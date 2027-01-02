#!/usr/bin/env python3
"""Roda todas as suítes. Tudo local e SIMULADO: nada aqui valida o Supabase real.
Requer Node 20+, Python 3 com flask, playwright (e Chromium) e reportlab."""
import glob, os, subprocess, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); os.chdir(ROOT); fails = []
def run(name, cmd, **kw):
    print(f'\n===== {name}', flush=True)
    if subprocess.run(cmd, **kw).returncode: fails.append(name)
for f in sorted(glob.glob('*.js') + glob.glob('cbz/*.js')):
    with open(f, 'rb') as src:
        if subprocess.run(['node', '--check', '--input-type=module'], stdin=src).returncode: fails.append('sintaxe ' + f)
print('sintaxe verificada:', len(glob.glob('*.js') + glob.glob('cbz/*.js')), 'arquivos')
run('backup: validação', ['node', 'tests/backup/unit.mjs'])
run('formatos: regras', ['node', 'tests/formats/unit.mjs'])
run('cbz: ZIP e páginas', ['node', 'tests/cbz/unit.mjs'])
run('cbz: SHA-256', ['node', 'tests/cbz/hash-unit.mjs'])
for s in ('tests/backup/e2e.py', 'tests/backup/integridade.py', 'tests/backup/sem_pdf.py', 'tests/reader/e2e.py', 'tests/reader/reimport.py', 'tests/formats/e2e.py', 'tests/cbz/e2e.py', 'tests/cbz/hash-e2e.py', 'tests/auth/run_all.py', 'tests/sync/run_all.py'): run(s, [sys.executable, s])
run('supabase: lint estático do SQL', [sys.executable, 'supabase/tools/lint_sql.py'])
run('supabase: modelo dos triggers', [sys.executable, 'supabase/tools/model_triggers.py'])
run('segredos', [sys.executable, 'tests/auth/check_no_secrets.py'])
print('\nTODAS AS SUÍTES PASSARAM' if not fails else '\nFALHARAM: ' + ', '.join(fails)); sys.exit(1 if fails else 0)
