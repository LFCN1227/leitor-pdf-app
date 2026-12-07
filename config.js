// =====================================================================
// Configuração PÚBLICA do Supabase. Preencha os 2 valores abaixo (Project Settings > API):
//   SUPABASE_URL : "Project URL", ex.: https://abcdefghijkl.supabase.co
//   SUPABASE_KEY : chave PÚBLICA ("publishable" sb_publishable_... ou "anon" legada).
// NUNCA coloque aqui a service_role / secret key: o app recusa essas chaves e a trava
// supabase/tools/check-secrets.py também as detecta. A chave publishable/anon é pública por
// desenho; quem protege os dados é o RLS do banco.
// Vazio = recurso de conta desativado; o leitor funciona 100% local normalmente.
// =====================================================================
export const SUPABASE_URL = 'https://nupefsciobwkkyrysrcw.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_mp0w--taGkgpBmu3wGNHAg_A4SEsBbY';
