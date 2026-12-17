# Leitor PDF (PWA)

Biblioteca + leitor de PDFs para Android. 100% local: PDF.js incluído em `vendor/`, dados em IndexedDB, funciona offline. Sem servidor, sem API, sem conta.

## Publicar no GitHub Pages
1. Extraia o zip. Em github.com → **New repository** → nome (ex.: `leitor-pdf`) → **Public** → Create.
2. Na página do repositório: **uploading an existing file** → arraste **o conteúdo da pasta extraída** (`index.html`, `app.js`, `sw.js`, `vendor/`, `icons/`…, não o zip) → **Commit changes**.
3. **Settings → Pages** → Source: *Deploy from a branch* → Branch `main`, pasta `/ (root)` → **Save**.
4. Em ~1 minuto o app estará em `https://SEU-USUARIO.github.io/leitor-pdf/`.

## Instalar no celular
Chrome → ⋮ → **Instalar app** / **Adicionar à tela inicial**. Abra uma vez com internet; depois funciona offline.

## Uso
- **＋** importa PDFs (vários de uma vez). Última página salva automaticamente; ao tocar no livro, abre onde parou.
- Leitor: deslizar ou tocar nas bordas troca de página; barra para navegar; **+/−** zoom; **☆** marcador; toque em "n/total" para ir a uma página.
- **⋮ → Exportar backup**: "OK" = completo (com PDFs), "Cancelar" = só progresso/marcadores. **Restaurar backup** importa o arquivo `.json`. Faça backup de vez em quando: limpar os dados do navegador/app apaga a biblioteca.
- ⋯ no card: renomear ou excluir (digite `EXCLUIR`).

## Atualizar uma versão publicada
Altere `const V=PREFIX+'v4'` em `sw.js` (v2, v3…) a cada mudança de arquivos, senão o cache antigo continua sendo servido.


## Atualizar uma versão já instalada
Depois de enviar os arquivos ao GitHub, aguarde ~1 min, abra o app com internet e **feche e abra de novo uma vez** (a nova versão assume na segunda abertura). Seus livros, progresso e marcadores são preservados; o banco local é migrado automaticamente (sem apagar nada).

## Limites
PDFs com senha não são suportados. Backup completo é um JSON único em memória: bibliotecas acima de ~500 MB devem usar o backup leve.


## Sincronização (Etapa 3)
Veja `docs/SINCRONIZACAO.md`. Sincroniza só metadados (biblioteca, progresso, marcadores); PDFs continuam locais. Testes: `python3 tests/sync/run_all.py`. SQL do Supabase em `supabase/`.

## Envio de PDFs (Etapa 4)
Veja `docs/UPLOAD_PDFS.md`. PDFs vão para o bucket privado `pdfs` (`<user_id>/<book_id>.pdf`); o original continua no aparelho. Testes: `python3 tests/sync/run_all.py`.
