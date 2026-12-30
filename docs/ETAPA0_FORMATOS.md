# Etapa 0 — formatos (implementada; cache `v11`)

Referência: `ARQUITETURA_HQS_CBZ.md`. **Não há importação, extração de ZIP nem leitor de CBZ.**

- `formats.js`: sem `format` = PDF. Só PDF abre no PDF.js, sincroniza e sobe. Formato desconhecido fica bloqueado.
- `progress.js`: progresso e marcadores, extraídos de `app.js` sem mudar o comportamento.
- Backup: `v: 2` com apenas PDFs; `v: 3` quando há HQ (com `format` e `pageOrder`, sempre `file: null`).
- IndexedDB continua na versão 2.

## Regras acrescentadas além do documento de arquitetura
- Restaurar dados de um formato sobre registro de outro (mesmo ID) rejeita o backup inteiro.
- A junção por `sha256` só acontece entre registros do mesmo formato.
- Registro de formato desconhecido fica fora do backup, com aviso.

## Voltar de versão
Depois que existirem HQs no aparelho, não instalar versão anterior a esta.

## Testes
`python3 tests/run_all.py` (inclui `tests/formats/`). Supabase sempre simulado.
