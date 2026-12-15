#!/usr/bin/env python3
"""Procura segredos administrativos do Supabase em arquivos do site (que é público).
Uso:  python3 supabase/tools/check-secrets.py [pasta]   (padrão: pasta atual)
Sai com código 1 se achar algo. A publishable/anon key é pública por design e NÃO é sinalizada;
a service_role / secret key NUNCA pode aparecer no frontend."""
import base64, json, os, re, sys
root = sys.argv[1] if len(sys.argv) > 1 else "."
SKIP_DIRS = {".git", "node_modules", "supabase"}          # supabase/ guarda só docs/SQL
SKIP_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip", ".woff", ".woff2"}
JWT = re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.([A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}")
bad = []
for d, dirs, files in os.walk(root):
    dirs[:] = [x for x in dirs if x not in SKIP_DIRS]
    for f in files:
        if os.path.splitext(f)[1].lower() in SKIP_EXT: continue
        p = os.path.join(d, f)
        try: t = open(p, encoding="utf-8", errors="ignore").read()
        except OSError: continue
        if f.endswith(".md"): continue
        for m in JWT.finditer(t):
            try:
                pay = json.loads(base64.urlsafe_b64decode(m.group(1) + "=" * (-len(m.group(1)) % 4)))
                if pay.get("role") in ("service_role", "supabase_admin", "postgres"): bad.append((p, "JWT com role=" + pay["role"]))
            except Exception: pass
        if re.search(r"sb_secret_[A-Za-z0-9_-]{10,}", t): bad.append((p, "chave sb_secret_*"))
        if re.search(r"service_role", t): bad.append((p, "texto 'service_role' (revise)"))
        if re.search(r"postgres(ql)?://[^\s'\"]*:[^\s'\"@]+@", t): bad.append((p, "string de conexão com senha"))
for p, why in bad: print("ENCONTRADO:", p, "-", why)
print("OK: nenhum segredo administrativo encontrado." if not bad else f"{len(bad)} problema(s).")
sys.exit(1 if bad else 0)
