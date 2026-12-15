# Sincronização de metadados (Etapa 3)

Sincroniza **biblioteca (metadados), progresso e marcadores** entre o IndexedDB e o Supabase. **Não envia nem baixa PDFs/capas** (Etapa 4).
Contrato do banco: `supabase/sql/01_schema.sql` e `supabase/docs/CONFLITOS_E_VERSOES.md` (não foram alterados).

## Arquitetura
- `sync.js` — motor (sem dependências): cliente REST mínimo (`/rest/v1/books|marks`), planejamento por grupo, pull/push, conflitos.
- `sync-ui.js` — interface mínima (painel dentro de "Conta", conflitos, indicador no botão de conta) e disparo automático. Carregado de forma dinâmica: se falhar, o leitor segue normal.
- `app.js` — 3 ganchos: evento `leitor:changed` ao gravar books/marks; backup não exporta o estado de sync; restaurar backup preserva o vínculo de um livro que já existe.
- IndexedDB **continua na versão 2** (nenhuma migração): cada livro/marcador ganha o campo `remote` (último estado conhecido do servidor: revisões + valores) e, quando necessário, `syncHold`. Estado do motor fica no store `meta` (chaves `sync:*`).

## Como decide o que fazer
Por livro, três grupos independentes (como no banco): **progresso** (página/pct), **meta** (título), **delete** (exclusão lógica). Marcador: um grupo (`deleted_at`).
"Alterado localmente" = valor local ≠ valor do `remote` conhecido. "Avançou no servidor" = revisão do servidor > revisão conhecida.
| local alterou | servidor avançou | resultado |
|---|---|---|
| não | não | nada |
| não | sim | adota o servidor |
| sim | não | PATCH com `base_revs` (uma requisição por livro) |
| sim | sim, mesmo valor | só adota a revisão |
| sim | sim, valor diferente | **CONFLITO**: nada é sobrescrito; usuário escolhe |
Resposta 409 `PT409` = refaz GET, replaneja (nunca reenvia às cegas). Resposta perdida (servidor gravou, app não soube) se resolve sozinha pela regra "mesmo valor". `PT428` não ocorre (toda escrita leva base). `23505` no cadastro: mesmo id ⇒ adota; mesmo sha256 com outro id ⇒ `same-as-remote` (nada é fundido).
Primeiro contato (backup restaurado em outro aparelho): livro nunca lido localmente adota o remoto; remoto nunca alterado (rev 1) recebe o local; ambos lidos e diferentes ⇒ conflito. Exclusão remota com leitura local não enviada ⇒ pergunta "restaurar livro?". Marcador excluído remotamente vence cópia local antiga; dois marcadores ativos na mesma página ⇒ fica o de menor `created_at`.
Relógio do aparelho **não** decide vencedor.

## Offline, falhas e contas
- Escritas locais nunca esperam a rede. Falha de rede/5xx/401 interrompe a rodada **sem tocar nos dados locais**; tenta de novo (backoff, evento `online`, ao voltar à aba, a cada 60 s, 4 s após uma alteração).
- Só grava `remote` depois de resposta de sucesso do servidor.
- Cada conta só enxerga as próprias linhas (RLS). Se o IndexedDB já está vinculado a uma conta e entra outra, a sincronização **bloqueia**; "Vincular esta biblioteca à conta atual" é ação explícita e não apaga nada local.
- Livros que não sobem (ficam só locais, sem perda): `bad-id` (id não UUID), `no-hash`, `duplicate-of:<id>` (mesmo sha256 local), `same-as-remote:<id>`, `error:<código>` ("Tentar novamente").
- Livros que existem só na nuvem aparecem apenas como contagem (sem PDF não há o que abrir). Seus marcadores/progresso serão reaplicados na Etapa 4 (zerar `sync:cursor`).

## Testes
`python3 tests/sync/run_all.py` (motor em Node: 65 verificações; interface em Chromium com 2 perfis: 20). **Ambos usam um servidor SIMULADO** (`tests/sync/mock_supabase.py`) que replica as regras do `01_schema.sql`; não substituem o roteiro real abaixo.
