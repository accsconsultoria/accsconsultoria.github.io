# Checkout online (Mercado Pago) e entrega digital

Compra por cartão de crédito e Pix (opcional), com confirmação automática e entrega dos PDFs por e-mail.
O site continua estático no GitHub Pages; o backend é um Cloudflare Worker (pasta `worker/`).

**Enquanto nada abaixo for configurado, o site funciona exatamente como antes**: o botão de compra online só aparece
para produtos que tenham preço e arquivo cadastrados no backend **e** quando o backend tem uma origem de download neutra configurada.

## Nomes dos recursos

| Recurso | Produção | Homologação |
|---|---|---|
| Worker | `accs-checkout` | `pub-checkout-homolog` |
| Banco D1 | `accs-checkout-db` (binding `DB`) | `pub-checkout-db-homolog` (binding `DB`) |
| Bucket R2 | `accs-checkout-files` (binding `BUCKET`) | `pub-checkout-files-homolog` (binding `BUCKET`) |

Os dois ambientes são **totalmente separados** (banco, bucket, segredos e credenciais do Mercado Pago), definidos em
`worker/wrangler.toml` como `[env.producao]` e `[env.homologacao]`. O topo do arquivo não tem bindings de propósito:
um `wrangler deploy` sem `--env` não publica nada utilizável. Use `npm run deploy:homologacao` / `npm run deploy:producao`.

A homologação usa nomes **sem a sigla** para que o endereço `workers.dev` dela possa ser usado nos links de teste.

## Regra: nenhuma URL com "ACCS" é apresentada ao comprador

- Os links de download enviados por e-mail usam `DOWNLOAD_ORIGIN`, uma origem **neutra** (https, sem caminho, sem "accs" em nenhum trecho).
- Se `DOWNLOAD_ORIGIN` estiver vazia ou inválida, o checkout **se desativa sozinho**: o catálogo de compra volta vazio, `/api/checkout` responde 503 e nenhum pagamento é aceito. Assim ninguém paga sem conseguir receber um link neutro.
- O Worker de produção se chama `accs-checkout`, então o endereço padrão dele (`accs-checkout.<subdominio>.workers.dev`) **não** pode ser usado nos links. É preciso um domínio próprio neutro apontando para o Worker (veja as pendências).
- O endereço do webhook (`WORKER_ORIGIN`) é usado só pelo Mercado Pago e pode conter a sigla.
- **Limitação conhecida:** o retorno do pagamento leva o comprador a `https://accsconsultoria.github.io/pedido/`, que é o endereço atual do site e contém a sigla. Eliminar isso exige um domínio neutro para o próprio site.

## Como funciona

1. A pessoa informa o e-mail (duas vezes) na página da publicação e clica em **Comprar agora**.
2. O site envia ao backend apenas o identificador do produto e o e-mail. **O preço nunca vem do navegador**: o backend o lê do catálogo único (`data/publicacoes.json`), embutido no Worker a cada deploy (veja `CATALOGO.md`).
3. O backend valida a origem (só o site) e o `Content-Type`, aplica a limitação de requisições, cria o pedido e a preferência do Checkout Pro (com validade, veja "Expiração da preferência") e leva a pessoa ao Mercado Pago pelo endereço `init_point`. Os dados do cartão ficam somente no Mercado Pago, com as condições de parcelamento padrão dele.
4. O Mercado Pago avisa o webhook. O backend valida a assinatura (HMAC e janela de tempo), consulta o pagamento diretamente na API, confere valor e moeda e só então libera o pedido.
5. Um e-mail com links individuais é enviado. Cada link tem validade e limite de downloads; os PDFs ficam em um armazenamento privado (R2) e nunca em URL pública.
6. Se algo for interrompido, uma rotina a cada 10 minutos retoma a entrega e reconcilia pagamentos sem desfecho. Nada é entregue em duplicidade.
7. Pagamento que não se liga com segurança a um pedido (pedido inexistente, sem referência, valor ou moeda divergentes) **nunca entrega nada**: é gravado em `payment_incidents` e o responsável é avisado por e-mail (veja "Ocorrências financeiras").

## Segurança implementada

| Tema | Como |
|---|---|
| Origem e tipo | `/api/checkout` exige `Origin` igual ao site e `Content-Type: application/json`; corpo limitado a 4 KB. |
| Limitação | Por IP (padrão 10 a cada 10 min) e por e-mail (5 por hora), em D1, com contagem atômica. Respostas 429 com `Retry-After`. Chaves são hashes. |
| Webhook | Assinatura HMAC-SHA256 com comparação em tempo constante; timestamp assinado aceito até 25 h no passado (reenvios do Mercado Pago, `WEBHOOK_TOLERANCE_SECONDS`) e 15 min no futuro (`WEBHOOK_FUTURE_TOLERANCE_SECONDS`); o `data.id` vem da URL ou, na falta dela, do corpo. Reenvio dentro da janela é inofensivo: o estado é sempre consultado no Mercado Pago. |
| Tempo limite | Toda chamada ao Mercado Pago e ao Resend tem tempo limite (`HTTP_TIMEOUT_MS`, 6 s); o site também limita a espera. Estourado, segue o caminho de erro existente (502 no checkout, 5xx no webhook para o Mercado Pago repetir). |
| Cliques repetidos | O mesmo e-mail, no mesmo produto e preço, em até 30 min, recebe o mesmo endereço de pagamento do pedido aberto: sem pedido ou preferência nova. |
| Pagamento | Consulta direta ao Mercado Pago; confere pedido, valor e moeda; só `approved` libera. |
| Pagamento sem pedido | Pedido inexistente, referência ausente ou valor/moeda divergentes viram ocorrência persistente no D1 (deduplicada por pagamento, nunca apagada), com alerta por e-mail. Se a gravação falhar, o webhook responde 5xx e o Mercado Pago repete. |
| Preferência | Redirecionamento só por `init_point` (nunca `sandbox_init_point`) e validade configurável (`PREFERENCE_TTL_HOURS`). |
| Entrega | Trava de entrega única; link determinístico por pedido (recuperável) e chave de idempotência do e-mail por pedido; 503 quando a entrega está em andamento (o Mercado Pago repete). |
| Tokens | 256 bits, derivados por HMAC; só o hash vai ao banco; nunca aparecem em logs (redação automática; registro de requisições desativado). |
| Cartão | Nenhum dado de cartão é recebido ou guardado. |

## Disputas, reembolsos e análise caso a caso

O sistema **registra** tudo e **não decide sozinho** o que depende de análise:

| Situação no Mercado Pago | O que o sistema faz |
|---|---|
| Reembolso **parcial** | Registra o valor (`refunded_cents`), marca `needs_review`. **Não revoga.** |
| Disputa aberta (`in_mediation`) | Marca `needs_review` e **suspende novas entregas**. Links já enviados continuam. |
| Estorno do cartão (`charged_back`) | Marca `needs_review` e suspende novas entregas. **Não revoga automaticamente.** |
| Reembolso **total** ou cancelamento de pedido pago | Revoga os links na hora. |
| Pagamento aprovado em pedido já encerrado, ou segundo pagamento do mesmo pedido | Marca `needs_review` (pode exigir reembolso manual no painel do Mercado Pago). |

O histórico financeiro (`payment_events` e valores dos pedidos) **nunca é apagado** pelo sistema.

### Decisão posterior (executar na pasta `worker/`)

```bash
# 1) Ver o que precisa de análise
npx wrangler d1 execute accs-checkout-db --remote --env producao --command \
  "SELECT id, slug, status, amount_cents, refunded_cents, review_reason, delivery_suspended, paid_at FROM orders WHERE review_status = 'needs_review' ORDER BY updated_at DESC"

# 2) Ver o histórico de pagamentos de um pedido
npx wrangler d1 execute accs-checkout-db --remote --env producao --command \
  "SELECT payment_id, status, refunded_cents, amount_cents, received_at FROM payment_events WHERE order_id = '<ID>' ORDER BY received_at"

# 3a) Liberar (retoma a entrega pendente na próxima rotina de 10 min)
npx wrangler d1 execute accs-checkout-db --remote --env producao --command \
  "UPDATE orders SET delivery_suspended = 0, review_status = 'resolved', review_note = 'liberado após análise' WHERE id = '<ID>'"

# 3b) Manter o acesso e encerrar a análise
npx wrangler d1 execute accs-checkout-db --remote --env producao --command \
  "UPDATE orders SET review_status = 'resolved', review_note = 'mantido após análise' WHERE id = '<ID>'"

# 3c) Revogar o acesso
npx wrangler d1 execute accs-checkout-db --remote --env producao --command \
  "UPDATE download_links SET revoked = 1 WHERE order_id = '<ID>'"
npx wrangler d1 execute accs-checkout-db --remote --env producao --command \
  "UPDATE orders SET review_status = 'resolved', review_note = 'acesso revogado após análise' WHERE id = '<ID>'"

# Entregas pagas e ainda não concluídas
npx wrangler d1 execute accs-checkout-db --remote --env producao --command \
  "SELECT id, paid_at, delivery_suspended FROM orders WHERE status = 'paid' AND delivered_at IS NULL"
```

Para a homologação, troque `accs-checkout-db` por `pub-checkout-db-homolog` e `--env producao` por `--env homologacao`.

## Ocorrências financeiras (pagamento sem pedido ou com valor divergente)

Quando o Mercado Pago informa um pagamento que **não pode ser ligado com segurança a um pedido**, o sistema não entrega nada, não estorna nada e **grava uma ocorrência** na tabela `payment_incidents` do D1 (não depende de logs):

| Motivo (`reason`) | Quando |
|---|---|
| `pedido_desconhecido` | O pagamento cita um `external_reference` que não existe (por exemplo, pedido já encerrado e apagado pela retenção). |
| `sem_referencia` | O pagamento não traz `external_reference` (por exemplo, venda de outra origem na mesma conta). |
| `valor_divergente` | O pedido existe, mas o valor ou a moeda do pagamento são diferentes. O pedido também vai para `needs_review`. |

Cada ocorrência guarda: identificador do pagamento (chave única, então notificações repetidas só somam `occurrences`), `external_reference`, `order_id` (quando existe), valor recebido e esperado, moeda, último status, data do pagamento informada pelo Mercado Pago, primeira e última vez vista, e a decisão (`resolution`, `resolution_note`, `resolved_at`). **Não guarda dados pessoais do pagador.** Nenhuma rotina apaga essa tabela.

**Alerta ao responsável:** a rotina de 10 minutos envia um e-mail (Resend) para `ALERT_EMAIL` (se vazio, `SUPPORT_EMAIL`) com as ocorrências abertas cujo status exige atenção (`approved`, `authorized`, `in_process`, `pending`, `in_mediation`, `charged_back`). O estado do aviso fica no banco: se o envio falhar, a próxima rotina tenta de novo, e o aviso se repete a cada `ALERT_REMINDER_HOURS` (24 h) enquanto a ocorrência estiver aberta. Pagamentos `rejected`, `cancelled` e `refunded` ficam registrados, mas não geram alerta. Se o status de uma ocorrência já resolvida passar a exigir atenção, ela é reaberta. Sem nenhum destinatário configurado, as ocorrências continuam pendentes e visíveis na consulta abaixo.

O sistema **não** decide nem executa estorno ou entrega: o responsável consulta o pagamento no painel do Mercado Pago, decide caso a caso (por exemplo, reembolsar pelo painel ou tratar a entrega fora do sistema) e registra a decisão:

```bash
# 1) Ocorrências abertas
npx wrangler d1 execute accs-checkout-db --remote --env producao --command \
  "SELECT payment_id, reason, external_reference, amount_cents, expected_cents, currency, status, payment_date, alert_count FROM payment_incidents WHERE resolution = 'open' ORDER BY first_seen_at"

# 2) Registrar a decisão (o registro nunca é apagado)
npx wrangler d1 execute accs-checkout-db --remote --env producao --command \
  "UPDATE payment_incidents SET resolution = 'resolved', resolution_note = '<o que foi decidido>', resolved_at = strftime('%s','now') WHERE payment_id = '<ID DO PAGAMENTO>'"
```

Para a homologação, troque o banco e o ambiente como na seção anterior.

## Expiração da preferência (decisão)

A preferência é criada com validade de `PREFERENCE_TTL_HOURS` (padrão **48 h**, configurável por ambiente em `wrangler.toml`): depois disso o link do Mercado Pago não deve aceitar o início de novos pagamentos. O limite é gravado no pedido (`preference_expires_at`) antes da chamada ao Mercado Pago.

- **Cartão:** o pagamento é criado na hora, então 48 h são mais que suficientes para a compra.
- **Pix e pendências:** um pagamento criado antes do limite continua existindo e chega ao webhook mesmo depois dele; o pedido passa a `pending`/`paid` normalmente. A validade do próprio Pix e o tempo máximo de um cartão em análise pertencem ao Mercado Pago e **precisam ser confirmados na homologação**.
- **Sem perda de registro:** um pagamento que chegue depois de o pedido ter sido encerrado e apagado vira ocorrência financeira (seção acima), com alerta. A retenção só apaga um pedido sem pagamento depois de uma consulta ao Mercado Pago **concluída após a expiração mais 1 h** que não encontrou pagamento algum, e nunca apaga pedido citado por ocorrência. **Uma consulta que falha ou devolve resposta inesperada nunca conta como "sem pagamento"**: só uma lista vazia devolvida pelo próprio Mercado Pago encerra o pedido.
- **Manter o prazo curto:** use bem menos que 7 dias (janela da reconciliação). Acima disso, os pedidos simplesmente deixam de ser apagados (falha segura).
- **Limitação:** os nomes e o formato dos campos de expiração (`expires`, `expiration_date_from`, `expiration_date_to`, data ISO 8601 com deslocamento, ex.: `2026-01-31T12:00:00.000+00:00`) **não foram confirmados na documentação ao vivo** (o domínio do Mercado Pago não é acessível a partir do ambiente de desenvolvimento). Confirmar na homologação; se o Mercado Pago recusar a preferência, o checkout responde 502 e nada é cobrado.

## API de Orders (decisão registrada, ainda não executada)

O proprietário definiu **Checkout Pro com a API de Orders** (aplicação "Checkout Pro" com Orders selecionada no Mercado Pago), com criação de Order, uso do `checkout_url` e confirmação pela consulta da Order.

Situação atual:

- O código usa **Checkout Pro pela API de Preferências** (`/checkout/preferences` e `init_point`), já testado com serviços simulados.
- A referência do plugin oficial do Mercado Pago (v4.3.3, de 22/06/2026) afirma que o Checkout Pro usa Preferências e que a Orders API não existe para Checkout Pro. Isso contradiz a configuração informada.
- A documentação oficial ao vivo e o MCP do Mercado Pago **não puderam ser acessados** a partir do ambiente de desenvolvimento.

Regra: **não migrar para Orders nem descartar Preferências sem comprovação documental oficial** (endpoint, corpo, resposta com `checkout_url`, notificações e assinatura). A integração fica isolada em `worker/src/mp.js`, então a migração, se confirmada, troca a criação da compra, a consulta do estado e o tipo de notificação, reaproveitando pedidos, entrega, e-mail e testes.

## Redirecionamento do checkout: `init_point` (decisão)

A resposta da criação da preferência traz os campos `init_point` e `sandbox_init_point`. **Só `init_point` é usado para redirecionar**, em teste e em produção. O `sandbox_init_point` continua existindo na resposta, mas está obsoleto: a referência incluída no plugin oficial do Mercado Pago o descreve como removido ("causa falha silenciosa de redirecionamento ou página de erro") e manda usar sempre `init_point`; em teste vale usar credenciais e usuários de teste. A variável `MP_ENV` passou a ser apenas um rótulo do ambiente e não altera o endereço. Fonte: referência do plugin `mercadopago` v4.3.3 (a documentação ao vivo não pôde ser acessada); confirmar na homologação (H-MP-01).

## Retenção de dados pessoais (valores iniciais)

| Dado | Regra | Variável |
|---|---|---|
| Pedido que nunca teve pagamento nem tentativa | Apagado após 30 dias **e** somente se uma consulta ao Mercado Pago concluída depois da expiração da preferência (+1 h) não achou pagamento; nunca se há ocorrência ou evento vinculado | `RETENTION_UNPAID_DAYS` |
| E-mail do comprador (pedidos sem pagamento aprovado) | Anonimizado após 30 dias, exceto enquanto o pedido ainda puder receber pagamento | `RETENTION_UNPAID_DAYS` |
| E-mail do comprador (pedidos pagos e entregues) | Anonimizado após 1825 dias (5 anos) | `RETENTION_PERSONAL_DATA_DAYS` |
| Limites de requisição (chaves em hash) | Removidos ao expirar (minutos/horas) | — |
| Valores, datas, status e eventos de pagamento | **Mantidos** (histórico financeiro) | — |
| Ocorrências financeiras (`payment_incidents`) | **Mantidas** (sem dados pessoais do pagador) | — |

Esses prazos são **valores iniciais** e precisam ser validados pelo proprietário e por orientação jurídica/contábil. Cite o tratamento
de e-mail na política de privacidade do site.

## O que depende do proprietário (pendências)

| # | Item | Observação |
|---|------|------------|
| 1 | **Preço de cada publicação** | Em centavos (`precoCentavos`) no catálogo único `data/publicacoes.json` (mínimo R$ 1,00). Não há preço padrão no código. Veja `CATALOGO.md`. |
| 2 | **PDFs de entrega** | Enviar ao bucket R2 privado e registrar chave, nome, tamanho e SHA-256 em `arquivos` no catálogo único. |
| 3 | **Conta Cloudflare** | Gratuita. Habilitar Workers, D1 e R2 (o R2 pode pedir um cartão no cadastro, sem cobrança dentro da cota gratuita). |
| 4 | **Domínio neutro para os links** | Um domínio (ou subdomínio) sem "accs" apontando para o Worker de produção, e a rota correspondente. Preencher `DOWNLOAD_ORIGIN`. Sem isso o checkout de produção fica desativado. |
| 5 | **Credenciais do Mercado Pago** | Access Token e assinatura secreta do webhook, **uma de teste e uma de produção**. |
| 6 | **E-mail de envio** | Conta gratuita no Resend e domínio verificado (SPF/DKIM) para o remetente. Sem domínio verificado, o Resend só entrega ao dono da conta. |
| 7 | **Endereço do Worker** | Após o primeiro deploy, copiar para `WORKER_ORIGIN` e para `checkoutApi` em `assets/editorial.js`. |
| 8 | **Decisão sobre o domínio do site** | O retorno do pagamento usa `accsconsultoria.github.io` (veja a limitação acima). |
| 9 | **Validação dos prazos de retenção** | Ver tabela acima. |
| 10 | **Homologação externa e autorização de produção** | Ver "Homologação externa" abaixo. |
| 11 | **Destinatário dos alertas financeiros** | Definir `ALERT_EMAIL` (se vazio, usa `SUPPORT_EMAIL`). Quem receber precisa saber decidir as ocorrências (seção "Ocorrências financeiras"). |

## Passo a passo (homologação primeiro)

Requer Node.js 20+. Execute dentro da pasta `worker/`. **Nada disto foi executado**: são os comandos para quando o proprietário autorizar.

```bash
npm install
npx wrangler login

# ----- HOMOLOGAÇÃO -----
npx wrangler d1 create pub-checkout-db-homolog      # copie o database_id para [env.homologacao] do wrangler.toml
npx wrangler d1 execute pub-checkout-db-homolog --remote --env homologacao --file=schema.sql
npx wrangler r2 bucket create pub-checkout-files-homolog
npx wrangler r2 object put pub-checkout-files-homolog/<slug>.pdf --file=./caminho/arquivo.pdf --content-type application/pdf --remote   # raiz do bucket, sem pasta (volumes: <slug>-vol-NN.pdf)
npm run deploy:homologacao                            # cria o Worker pub-checkout-homolog
npx wrangler secret put MP_ACCESS_TOKEN   --env homologacao   # token de TESTE
npx wrangler secret put MP_WEBHOOK_SECRET --env homologacao
npx wrangler secret put RESEND_API_KEY    --env homologacao

# ----- PRODUÇÃO (somente depois de aprovada a homologação) -----
npx wrangler d1 create accs-checkout-db             # copie o database_id para [env.producao]
npx wrangler d1 execute accs-checkout-db --remote --env producao --file=schema.sql
npx wrangler r2 bucket create accs-checkout-files
npx wrangler r2 object put accs-checkout-files/<slug>.pdf --file=./caminho/arquivo.pdf --content-type application/pdf --remote   # raiz do bucket, sem pasta (volumes: <slug>-vol-NN.pdf)
npm run deploy:producao                               # cria o Worker accs-checkout
npx wrangler secret put MP_ACCESS_TOKEN   --env producao      # token de PRODUÇÃO
npx wrangler secret put MP_WEBHOOK_SECRET --env producao
npx wrangler secret put RESEND_API_KEY    --env producao
```

Depois, em cada ambiente:

1. No `wrangler.toml`, preencha `WORKER_ORIGIN` (endereço que o deploy mostrou), `DOWNLOAD_ORIGIN` (origem neutra) e `EMAIL_FROM`.
   Preços e PDFs **não** vão no `wrangler.toml`: vêm do catálogo único, gerado em `src/catalogo-gerado.js` (`node tools/catalogo.mjs gerar`)
   e embutido no deploy. Rode o deploy de novo. Para a rota do domínio neutro, adicione `routes` ao ambiente.
   (`catalog.example.json` documenta o formato antigo de `CATALOG_JSON`, hoje usado só pelos testes.)
2. No painel do Mercado Pago (Suas integrações), cadastre o webhook em `https://SEU-WORKER/webhook/mercadopago`, evento **Pagamentos**,
   e use a assinatura secreta como `MP_WEBHOOK_SECRET` daquele ambiente.
3. Em `assets/editorial.js`, preencha `checkoutApi` com o endereço do Worker e publique o site.

## Homologação externa (ainda não realizada)

Os testes automatizados usam Mercado Pago, Resend e Cloudflare **simulados**. Antes de vender, é preciso validar com serviços reais:

- Mercado Pago (credenciais de teste): criação da preferência e redirecionamento por `init_point` com credenciais e usuários de teste, **aceitação dos campos de expiração e do formato da data**, comportamento depois da expiração (novo pagamento recusado, pagamento já criado continua), compatibilidade com Pix e cartão, cartões de teste, Pix, formato real do `x-signature`, frequência das repetições do webhook e se o `ts` é o original (janela de 25 h), status de disputa e de reembolso parcial, se `account_money` é oferecido.
- Ocorrências financeiras: provocar um pagamento de teste sem pedido correspondente e conferir o registro em `payment_incidents`, o e-mail de alerta e a ausência de entrega.
- Resend: domínio verificado, entrega real e respeito ao cabeçalho `Idempotency-Key`.
- Cloudflare: D1 e R2 remotos, gatilho agendado, rota do domínio neutro, CORS a partir do site publicado e download de PDF grande no celular.
- Fluxo completo no site publicado, com compra de teste, e-mail, download, reembolso e retorno do pagamento.

## Testes

```bash
cd worker && npm install && npm test      # unitários, integração (Miniflare), disputas, concorrência, recuperação, limites, retenção
npm run e2e                               # ponta a ponta com navegador (requer Playwright instalado)
```

Eles não substituem a homologação externa acima.

## Pontos de atenção

- **Abuso do endpoint de checkout:** além da limitação interna, a Cloudflare oferece regras de limite de requisições no painel, que podem ser ativadas como camada extra.
- **Registro de requisições:** o token do link vai no caminho da URL. Não habilite `observability` nem Logpush para este Worker sem mascarar `/d/*`.
- **Segredo do webhook:** ele também é a base dos tokens de download. Trocá-lo invalida a recuperação de entregas ainda pendentes (links já entregues continuam válidos, pois o banco guarda o hash).
- **Fuso e prazos:** links expiram em horas contadas no servidor (UTC).

## Pendências técnicas F3 a F8 (resolvidas)

- **F3** — Meios de pagamento: a aplicação aceita Pix, cartão de crédito e os demais meios que o Mercado Pago oferecer na conta (inclusive saldo `account_money`), conforme a configuração da conta. Boleto, lotérica, débito e pré-pago continuam excluídos (entrega imediata). O texto do site passou a dizer "Pix ou cartão… com os meios disponíveis na sua conta".
- **F4** — Tempo limite em todas as chamadas externas do Worker (`HTTP_TIMEOUT_MS`, 6 s) e nas chamadas do site ao backend.
- **F5** — O `data.id` do webhook vem da URL e, na falta dela, do corpo; o valor usado é sempre o coberto pela assinatura.
- **F6** — Janela do `x-signature` de 25 h no passado (reenvios do Mercado Pago, que duram cerca de 24 h segundo a referência oficial do plugin) e 15 min no futuro. Reenvios legítimos não são mais recusados; o comportamento real do `ts` nos reenvios ainda deve ser observado na homologação.
- **F7** — O webhook continua síncrono, por decisão: assim uma falha de entrega responde 5xx e o Mercado Pago repete (além da rotina de 10 min). O tempo de resposta fica limitado pelos tempos de F4 (pior caso ≈ 12 s nas chamadas externas). Medir na homologação.
- **F8** — Cliques repetidos (mesmo e-mail, produto e preço, em até 30 min, pedido ainda sem pagamento e preferência válida por mais de 1 h) reaproveitam o pedido e o endereço de pagamento.
- Ainda sem alerta por e-mail: pedidos em `needs_review` (disputa, reembolso parcial, pagamento duplicado), consultados por SQL.
