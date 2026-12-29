# Correção da restauração de backup

## Falha original (reproduzida no commit 6541a55)
`render()` montava HTML com `id`, `pages`, `page`, `pct`, `bookId` e `id` de marcador sem escapar, e a restauração
gravava o JSON importado sem validar. Um backup adulterado executava JavaScript e lia o `localStorage`
(onde fica a sessão da conta; o teste usou um valor fictício). Além disso:
- `cover`/`file` aceitavam qualquer endereço, e o app fazia a requisição;
- um erro no meio da lista deixava a restauração pela metade.

## Correção
- `backup.js`: lista fechada de propriedades, tipos e limites; capa e PDF só como `data:` em base64; PDF precisa ter
  assinatura `%PDF-` e conferir com o `sha256`; tudo é validado e decodificado antes de gravar, numa única transação.
- `app.js`: todo valor salvo é escapado ou convertido em número na tela (protege bancos já afetados).
- `sw.js`: cache `v10` com `backup.js`.

## Mudanças de comportamento
- Um único item inválido rejeita o arquivo inteiro (antes, restaurava até o erro).
- Se o PDF já existe no aparelho, os bytes são comparados com os do backup antes da gravação. Diferentes: tudo é
  recusado. Iguais: o arquivo, `name`, `size`, `pages` e `sha256` salvos são mantidos; um `sha256` ausente é calculado
  do arquivo local.
- Sem `crypto.subtle`, a comparação continua (é byte a byte) e o `sha256` declarado no backup não é gravado.
- O formato exportado não mudou; v1 e v2 são aceitos.

## Importação e reativação (correção complementar)
Antes, nome e tamanho bastavam quando faltava o `sha256`: um PDF diferente podia reativar um livro excluído (gravando
nele o hash do arquivo novo) ou ser recusado como duplicata de um livro ativo.
Agora nome e tamanho só selecionam candidatos e, havendo arquivo guardado, os bytes são comparados (inclusive quando o
hash coincide). Diferente ou impossível de verificar: novo registro, com novo ID, e o antigo fica como estava.
Sem arquivo guardado, só o `sha256` igual identifica (comportamento anterior para livro ativo).
Registros com hash incorreto por causa do defeito antigo não são reparados; como a sincronização trata `sha256` igual
como duplicata, um livro novo com esse mesmo hash pode ficar retido sem subir.

## Backup sem PDFs
Antes, um livro sem arquivo no backup era ignorado quando ainda não existia no aparelho, junto com os marcadores.
Agora o registro é sempre restaurado (título, capa, progresso, marcadores). Não há campo novo no banco: um livro está
disponível se existe o arquivo em `files`, regra que serve também para CBZ.
- Biblioteca e histórico mostram "PDF não está neste aparelho"; o leitor não abre.
- Importar o PDF com o mesmo `sha256` anexa o arquivo ao registro. Um backup completo também anexa.
- Se a mesma obra (mesmo `sha256`) já está no aparelho com outro ID, progresso mais novo, capa e marcadores vão para
  ela, sem duplicar.
- Backups antigos sem `sha256` (v1) restauram o registro, mas importar o PDF cria um livro novo: nome e tamanho não
  comprovam nada. Para ligar o arquivo, restaure um backup completo.
- Envio para a nuvem: registro sem arquivo é pulado, sem marcar erro. Os dados dele são sincronizados normalmente.
  Marcadores que existam só na nuvem, de um livro antes ausente neste aparelho, podem não ser baixados (limitação
  anterior da sincronização).

## Limites
- Um registro que já esteja com `sha256` incorreto não é reparado automaticamente.
- Na conferência dentro da transação só é possível verificar presença e tamanho do arquivo (o app não sobrescreve PDFs).
- Um backup bem formado ainda pode alterar título (em livro com PDF no backup) e progresso: restaurar é isso.
  Restaure apenas arquivos seus.
- Testado só no Chromium, com arquivos pequenos. Falta testar no seu Android com um backup grande.
- Não há Content-Security-Policy; pode ser uma etapa futura de reforço.

## Testes
`python3 tests/run_all.py` (tudo simulado; não valida o Supabase real).
- Novos: `tests/backup/unit.mjs`, `tests/backup/e2e.py`, `tests/backup/integridade.py`, `tests/backup/sem_pdf.py`, `tests/reader/e2e.py`, `tests/reader/reimport.py`.
- Corrigidos: `config.js` vazio agora é gerado pelo servidor de teste; versão do cache lida do `sw.js`;
  texto da tela de conta; simulador libera `x-upsert` e `cache-control` no CORS.
- `supabase/tools/check-secrets.py` continua acusando menções a `service_role` (não foi alterado).
