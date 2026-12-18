# Envio de PDFs para o Storage (Etapa 4)

Envia o PDF de cada livro (do IndexedDB, store `files`) para o bucket **privado** `pdfs`. **Não há download** (Etapa 5), não envia capas e **nunca apaga o PDF local**.

## Contrato usado (supabase/sql/03_storage.sql + 01_schema.sql, sem alterações)
- Objeto: `pdfs/<user_id>/<book_id>.pdf` (hex minúsculo). O cliente só pode **criar** e **ler** na própria pasta; não existe UPDATE/DELETE, então o app **nunca usa upsert** nem sobrescreve.
- Bucket: 50 MiB (52.428.800 bytes) e MIME `application/pdf`. `books.file_path` é write-once e só aceita exatamente `<user_id>/<book_id>.pdf`.

## Fluxo por livro (`upload.js`, um por vez, em segundo plano)
1. Elegível: livro não excluído, com metadados já sincronizados (`remote`), sem `cloudFile`/`upErr`/`syncHold`, e a biblioteca local pertence à conta logada (`sync:owner`).
2. Valida o arquivo local: existe, > 0 byte, ≤ 50 MiB, tamanho = `size` do livro, começa com `%PDF-`. Falhou ⇒ erro definitivo, **sem usar a rede**.
3. `GET books?id=eq.<id>` (RLS): se não existe nesta conta, não envia. Se `file_path` já está preenchido (outro aparelho enviou) ⇒ só adota. Confere sha256/tamanho com a linha da nuvem.
4. `HEAD` do objeto, com **três resultados distintos**: 200 = existe (não reenvia os bytes; tamanho diferente ⇒ erro `remote-size-mismatch`, nada é sobrescrito); **400 ou 404 = ausente** (o Storage real responde 400 para objeto inexistente; é o mesmo critério de `exists()` do `@supabase/storage-js`) e só isso autoriza enviar; qualquer outra coisa é falha e **nunca** vira "ausente": 5xx/408/425/429 ⇒ transitória (tenta depois), 403 ⇒ erro `head-forbidden` (sem enviar nem gravar), demais códigos ⇒ erro `head-<código>`.
5. `POST` (XHR, com progresso) `Content-Type: application/pdf`, `x-upsert: false`. Se responder "já existe" (409/Duplicate), **só vale se um novo HEAD confirmar o objeto (200)**: HEAD 400/404 ⇒ `file_path` NÃO é gravado (recuperável: repete até 3 vezes e então vira erro `duplicate-unverified`, sem laço infinito); HEAD 5xx/408/429 ⇒ transitório; HEAD 403 ⇒ `head-forbidden`.
6. Só depois: `PATCH books {file_path}` com `return=representation`; confere que a linha devolvida tem o caminho. Então grava `cloudFile` localmente.

## Estados (painel “PDFs na nuvem” + selo em cada cartão)
`pendente` · `enviando N%` · `na nuvem` · `erro`. Erros definitivos (`upErr`): `invalid-pdf`, `too-large`, `invalid-mime`, `forbidden`, `remote-size-mismatch`, `hash-mismatch`, `size-mismatch`, `no-local-file`… ficam até “Tentar novamente”. Falhas transitórias (sem rede, 5xx, 408/429) **não** viram erro: nova tentativa automática com espera crescente (30 s … 10 min), ao voltar a conexão, a cada rodada de sincronização e a cada 60 s.

## Segurança de conta
O caminho usa sempre o `sub` do token atual; deve coincidir com o usuário do app e com o dono da biblioteca local, checado antes do POST e antes do PATCH. Sair da conta ou trocar de conta **aborta** o envio em andamento. Biblioteca vinculada a outra conta ⇒ status “blocked”, nada é enviado. RLS do Storage é a barreira final.

## Dados locais
`books[].cloudFile = {path, at, size}` e `books[].upErr` são locais (não vão no backup; restaurar backup preserva os do livro existente). Não alteram `syncPending`, nem disparam sincronização de metadados. “Enviar PDFs automaticamente” (padrão ligado) fica em `meta`.

## Limitações
Sem detecção de Wi‑Fi (use o botão de desligar o envio automático em dados móveis); capas não são enviadas; livro excluído não remove o objeto (não há DELETE); duplicatas por sha256 só locais não sobem; o app não recalcula o SHA-256 antes do envio.
