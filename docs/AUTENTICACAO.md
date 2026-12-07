# Conta e autenticação (Etapa 2B)

Esta etapa adiciona **somente** cadastro, login, recuperação de senha e sessão. **Não há sincronização**: livros, PDFs, progresso e marcadores continuam salvos apenas no IndexedDB deste aparelho, e o backup JSON segue igual. Ler PDFs **não exige conta nem internet**.

## 1. O que foi implementado
- Cadastro (e-mail + senha), com tratamento de e-mail já cadastrado, senha fraca/curta, cadastros desativados, limite de envio e falha de conexão; respeita a opção "Confirm email" do projeto (com ou sem confirmação).
- Login, com mensagens para senha incorreta, e-mail não confirmado e falha de conexão.
- Recuperação de senha pelo fluxo oficial do Supabase (e-mail com link → tela "definir nova senha").
- Sessão persistente (reabrir o app/navegador), renovação automática do token, logout e detecção de sessão encerrada/revogada.
- Estados na interface (botão 👤 no cabeçalho): **desconectado**, **conectado** (confirmado pelo servidor nesta execução), **sessão não verificada** (há sessão salva, mas sem internet/servidor), **definindo nova senha**, **conta indisponível** (sem `config.js`).

### Decisão técnica que você precisa conhecer: cliente próprio, não o `supabase-js`
O ambiente de desenvolvimento não tinha rede para baixar o `supabase-js`. Por isso `auth.js` é um cliente **mínimo, sem dependências, da API REST oficial do Supabase Auth (GoTrue)**. Ele grava a sessão no **mesmo formato e com a mesma chave** do `supabase-js` v2 (`sb-<ref>-auth-token`), então a Etapa 3 pode trocá-lo pelo cliente oficial sem perder a sessão. Consequência: o comportamento contra o Supabase **real** ainda precisa ser confirmado por você (seção 6).

## 2. Configurar o Supabase Auth
Os nomes exatos dos menus podem variar um pouco no painel.
1. **Authentication → Sign In / Providers → Email**: deixe habilitado.
   - **Confirm email**: você decide. *Ligado* (recomendado): o cadastro envia um link e o usuário só entra depois de confirmar. *Desligado*: entra direto.
   - **Senha mínima**: configure **8 ou mais** (o app exige 8 no navegador; se o projeto exigir mais, o app mostra a mensagem de senha fraca).
   - Mantenha **anonymous sign-ins desligado**.
   - Uso pessoal: depois de criar sua conta, considere desativar novos cadastros.
2. **Authentication → URL Configuration** (essencial para os links de e-mail voltarem ao app):
   - **Site URL**: `https://SEU-USUARIO.github.io/leitor-pdf-app/`
   - **Redirect URLs**: adicione `https://SEU-USUARIO.github.io/leitor-pdf-app/` **e** `https://SEU-USUARIO.github.io/leitor-pdf-app/**` (o app envia exatamente origem + caminho da página). Para testar localmente, acrescente também `http://localhost:8000/**` (ou a porta que usar).
   - Se o endereço do link não estiver na lista, o Supabase redireciona para a **Site URL** (o app continua funcionando, mas o link abre na Site URL).
3. **E-mails**: os modelos padrão funcionam sem alteração. O envio padrão do Supabase tem **limite baixo de e-mails por hora** (confira o limite atual no painel); para uso real, configure um SMTP próprio em Authentication → SMTP.
4. **Project Settings → API**: copie **Project URL** e a chave **publishable** (`sb_publishable_...`) ou **anon**. **Nunca** use `service_role`/secret: o app recusa essas chaves.

## 3. Preencher `config.js`
```js
export const SUPABASE_URL = 'https://abcdefghijkl.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_...';
```
A chave publishable/anon é **pública por desenho** (quem protege os dados é o RLS); pode ir para o repositório. Se `config.js` ficar vazio, a conta fica desativada e o leitor funciona como antes. Depois de editar, basta publicar: o Service Worker busca o `config.js` primeiro na rede (e usa a cópia em cache só offline), então **não precisa trocar a versão do cache** por causa dele. Para qualquer outro arquivo alterado, aumente `const V=PREFIX+'v5'` em `sw.js`.

## 4. Publicar no GitHub Pages
Envie para o repositório os arquivos novos/alterados (lista no relatório da entrega). Aguarde ~1 min, abra o app com internet e **feche e abra de novo uma vez** (a nova versão do Service Worker assume na segunda abertura). Seus livros, progresso e marcadores são preservados (o IndexedDB não foi alterado).

## 5. Como testar manualmente (com seu projeto Supabase)
1. **Cadastro:** 👤 → *Criar conta* → e-mail + senha (8+) → *Criar conta*. Com confirmação ligada, aparece "Confirme seu e-mail"; abra o e-mail, toque no link: o app abre já **conectado** com o aviso "E-mail confirmado" e a barra de endereço sem `#access_token`.
2. **Login:** 👤 → *Entrar*. Teste também uma senha errada ("E-mail ou senha incorretos.").
3. **Persistência:** feche totalmente o navegador/PWA e reabra: o ponto ao lado do 👤 fica verde (conectado) sem novo login. Ative o modo avião e reabra: fica amarelo (**sessão não verificada**) e a leitura segue funcionando.
4. **Logout:** 👤 → *Sair da conta*. Recarregue: continua desconectado.
5. **Recuperação:** 👤 → *Esqueci minha senha* → e-mail → abra o link → defina a nova senha → entre com ela (a antiga deve falhar). Abrir o mesmo link de novo deve mostrar "link inválido/expirado".
6. **Leitura sem conta:** com o app desconectado e sem internet, importe/abra um PDF.

Significado do ponto no 👤: cinza = desconectado · **verde = sessão confirmada pelo servidor** · amarelo = sessão salva, **não verificada** · azul = definindo nova senha.

## 6. Testes: o que foi executado e o que continua pendente
**Tudo abaixo foi executado em Chromium real, mas contra um Supabase SIMULADO (`tests/auth/mock_gotrue.py`), não contra o Supabase real.** Rodar: `pip install playwright flask reportlab && playwright install chromium && python3 tests/auth/run_all.py` (precisa de Node 18+). O servidor de teste hospeda o app em `/leitor-pdf-app/` para imitar o GitHub Pages (sem HTTPS e sem `github.io`).

| Suíte | Natureza | Resultado |
|---|---|---|
| `tests/auth/unit.mjs` (lógica de `auth.js`, Node) | automatizada, **Supabase simulado** | 63/63 |
| `tests/auth/e2e.py` (interface, Chromium) | automatizada, **Supabase simulado** | 52/52 |
| Regressão do leitor sem conta (24 testes originais; 53 de migração/Etapa 1; 12 do isolamento de caches do SW) | automatizada, Chromium real, **sem Supabase** | 24/24 · 53/53 · 12/12 |
| `tests/auth/check_no_secrets.py`, `node --check` | inspeção automática | OK |

Os 12 testes pedidos:
| # | Teste | Situação |
|---|---|---|
| 1 | Cadastro válido (com e sem confirmação) | simulado ✔ · **real pendente** |
| 2 | E-mail inválido | validação local ✔ · texto de erro do servidor real pendente |
| 3 | Senha inválida/fraca | local ✔ · servidor simulado ✔ · **política real do projeto pendente** |
| 4 | Login válido | simulado ✔ · **real pendente** |
| 5 | Senha incorreta | simulado ✔ · **real pendente** |
| 6 | Logout | simulado ✔ · **real pendente** |
| 7 | Persistência após reiniciar | simulado ✔ (reinício real do navegador) · **real pendente; Android real pendente** |
| 8 | Recuperação de senha | simulado ✔ (e-mail/link simulados) · **real pendente (e-mail real)** |
| 9 | Sessão expirada/invalidada | simulado ✔ · **real pendente** |
| 10 | Falha de conexão | simulado ✔ (requisição abortada/offline) |
| 11 | Ler PDFs locais sem conta | **executado de verdade** (não depende do Supabase), inclusive 100% offline |
| 12 | GitHub Pages | subcaminho + Service Worker simulados ✔ · **HTTPS/github.io real pendente** |

## 7. Limitações e pontos de atenção
- **Não testado contra o Supabase real**: formatos exatos de resposta/erro, a resposta "ofuscada" para e-mail repetido (quando a confirmação está ligada o app avisa que o e-mail já existe), o envio da chave publishable apenas no cabeçalho `apikey`, CORS, limites de envio e o texto dos e-mails.
- **Android com PWA instalado**: o link do e-mail abre no navegador. Se a sessão criada ali não aparecer no app instalado, abra o app e entre com e-mail e senha. Não foi possível testar em aparelho real.
- Links de e-mail em formato **PKCE** (`?code=`) não são suportados; o app mostra um aviso e pede um novo link (os links gerados por este app usam o formato com `#access_token`).
- A sessão (tokens) fica no `localStorage`, como no `supabase-js`; **senhas nunca são gravadas**. O Pages não permite definir cabeçalhos de segurança (CSP).
- Logout é de **escopo local** (não derruba outros aparelhos). O token de acesso já emitido pode continuar aceito por serviços que só verificam a assinatura até expirar (até ~1 h).
- O estado "sessão não verificada" mostra o e-mail salvo, mas **não autentica nada**: a Etapa 3 deve exigir "conectado" (`getAccessToken()` só devolve token nesse caso).
- Não há "alterar senha" para quem já está logado (só recuperação).
- Fora do escopo desta etapa: sincronização, upload/download de PDFs, migração de dados, conflitos.
