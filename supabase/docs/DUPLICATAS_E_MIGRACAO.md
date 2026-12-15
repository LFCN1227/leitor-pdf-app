# Duplicatas de PDFs antigos e primeira sincronização (estratégia — NÃO implementada)

## O problema
O leitor local antigo só detectava duplicata por **nome + tamanho**. Pode haver livros com **nomes diferentes e conteúdo idêntico** (mesmo `sha256`). A nuvem tem `unique (user_id, sha256)`: só **um** registro por conteúdo pode existir (inclui os excluídos logicamente). Se o primeiro envio tentar subir os dois, o segundo falha com `23505`.

## Regras absolutas
Nada é excluído, fundido ou renomeado automaticamente. Nomes, progresso e marcadores de **cada** registro local permanecem intactos até existir uma consolidação validada pelo usuário.

## Estratégia (diagnóstico → quarentena → consolidação opcional)
1. **Diagnóstico somente leitura, antes de qualquer envio.** Garantir `sha256` em todos os livros (o app já calcula em segundo plano; livro sem hash ou sem arquivo ⇒ não envia, fica "bloqueado: sem hash"). Agrupar por `sha256`; grupos com mais de um livro = duplicatas. Exibir relatório: título, nome do arquivo, página/%, nº de marcadores, último acesso, tamanho de cada item.
2. **Quarentena (sem perda).** Para cada grupo, enviar no máximo **um** livro (o "principal provisório": maior `progressAt` local, desempate pelo mais antigo `added`). Os demais ficam **somente locais**, marcados `syncHold = 'duplicate-of:<id do principal>'`, com todos os seus dados e marcadores. Continuam abríveis e entram no backup JSON normalmente. Não sobem para a nuvem (evita pagar armazenamento duas vezes).
3. **Consolidação (Etapa 6, só com confirmação do usuário).** Mostrar lado a lado e oferecer: manter principal; copiar para ele marcadores que não existam (união por página, sem sobrescrever); escolher qual progresso vale. O livro secundário só é arquivado (não apagado) depois de um backup JSON exportado e de confirmação explícita; a exclusão continua lógica.
4. **Mesmo PDF importado em dois aparelhos antes de sincronizar** (ids diferentes): o segundo envio recebe `23505` em `books_sha_per_user_uq`. O cliente busca o registro remoto pelo `sha256`; **não** troca ids sozinho: marca o local como `syncHold = 'same-as-remote:<id>'` e pede consolidação (mesma regra de quarentena).
5. **Livro excluído localmente e reimportado**: o app local já reativa o mesmo registro (mesmo id). Na nuvem, o `sha256` do tombstone impede duplicar; reativar com `base_revs.delete`.

## Alternativa descartada (por ora)
Enviar duplicatas com `sha256 = NULL` (a unicidade permite vários NULL) preservaria tudo na nuvem, mas duplica arquivos (o plano gratuito tem 1 GB) e deixa a deduplicação para depois. Só considerar se o usuário preferir isso à quarentena local.

## Decisão que será necessária do usuário (Etapa 6, não agora)
Qual item é o principal em cada grupo e como unir marcadores/progresso. Até lá, nada é alterado.
