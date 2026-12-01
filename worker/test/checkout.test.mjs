/* Regressão do checkout: criação do pedido, webhook, entrega e download (comportamentos originais,
   adaptados às correções finais). Cenários novos (limites, disputas, recuperação, retenção) ficam
   em robustez.test.mjs. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import {
  PDF, SCHEMA, SITE, assinar, emailsPara, iniciar, novoPedido, pagamento, pedidoNoBanco,
  linksDoPedido, postJson, req, tokenDoEmail, webhook
} from "./helpers.mjs";

describe("checkout e entrega — regressão (Mercado Pago Checkout Pro)", () => {
  let ctx;
  before(async () => { ctx = await iniciar(); });
  after(async () => { await ctx.mf.dispose(); });

  /* ===== Catálogo e criação do checkout ===== */
  test("catálogo público lista só produtos com preço e arquivo e não expõe chaves de arquivo", async () => {
    const dados = await (await req(ctx.mf, "/api/catalogo")).json();
    assert.deepEqual(dados.produtos.map((p) => p.slug), ["livro-teste"]);
    assert.equal(dados.produtos[0].priceCents, 4990);
    assert.match(dados.produtos[0].price, /49,90/);
    assert.ok(!JSON.stringify(dados).includes("vol-01.pdf"), "chave de arquivo vazou no catálogo");
  });

  test("checkout usa o preço do servidor e ignora qualquer preço enviado pelo cliente", async () => {
    const email = `adulterador@exemplo.com`;
    const r = await postJson(ctx.mf, "/api/checkout", { slug: "livro-teste", email, price: 1, priceCents: 1, unit_price: 0.01, amount: 1 });
    assert.equal(r.status, 200);
    const { corpo, cabecalhos } = ctx.mock.preferencias.at(-1);
    assert.equal(corpo.items[0].unit_price, 49.9);
    assert.equal(corpo.items[0].currency_id, "BRL");
    assert.equal(corpo.items[0].quantity, 1);
    assert.equal(corpo.payer.email, email);
    assert.equal(corpo.notification_url, "https://worker.test/webhook/mercadopago");
    assert.equal(corpo.back_urls.success, `${SITE}/pedido/?status=success`);
    assert.equal(cabecalhos["x-idempotency-key"], corpo.external_reference);
    const pedido = await pedidoNoBanco(ctx, corpo.external_reference);
    assert.equal(pedido.amount_cents, 4990);
    assert.equal(pedido.status, "created");
    // F1: o redirecionamento é SEMPRE por init_point. A resposta simulada traz também sandbox_init_point
    // (campo existente, porém obsoleto), e ele não pode ser usado, nem com MP_ENV=test.
    const { url } = await r.json();
    assert.equal(url.startsWith("https://mp.test/pagar/"), true, "redireciona por init_point");
    assert.ok(!url.includes("sandbox"), "sandbox_init_point não é usado");
  });

  test("MP_PREFILL_PAYER=false (homologação): a preferência vai sem e-mail do pagador e a entrega usa o e-mail do pedido", async () => {
    const h = await iniciar({ MP_PREFILL_PAYER: "false" });
    try {
      const r = await postJson(h.mf, "/api/checkout", { slug: "livro-teste", email: "real@exemplo.com" });
      assert.equal(r.status, 200);
      const { corpo } = h.mock.preferencias.at(-1);
      assert.ok(!("payer" in corpo), "sem pagador pré-preenchido");
      assert.equal((await pedidoNoBanco(h, corpo.external_reference)).email, "real@exemplo.com", "o pedido mantém o e-mail de entrega");
    } finally { await h.mf.dispose(); }
  });

  test("F1: init_point também em produção (MP_ENV=prod) e erro claro se a resposta não trouxer init_point", async () => {
    const prod = await iniciar({ MP_ENV: "prod" });
    try {
      const r = await postJson(prod.mf, "/api/checkout", { slug: "livro-teste", email: "prod@exemplo.com" });
      assert.equal((await r.json()).url.startsWith("https://mp.test/pagar/"), true);
    } finally { await prod.mf.dispose(); }
    const src = readFileSync(new URL("../src/mp.js", import.meta.url), "utf8");
    assert.ok(!/dados\.sandbox_init_point|response\.sandbox_init_point/.test(src), "nenhum uso do campo obsoleto no código");
  });

  test("a preferência expira (PREFERENCE_TTL_HOURS) e o mesmo limite fica gravado no pedido", async () => {
    const antes = Math.floor(Date.now() / 1000);
    const { pref, orderId } = await novoPedido(ctx);
    assert.equal(pref.expires, true);
    const de = Date.parse(pref.expiration_date_from) / 1000;
    const ate = Date.parse(pref.expiration_date_to) / 1000;
    assert.match(pref.expiration_date_to, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+00:00$/, "ISO 8601 com deslocamento explícito");
    assert.ok(de >= antes - 2 && de <= antes + 10, "início = agora");
    assert.equal(ate - de, 48 * 3600, "padrão: 48 h");
    assert.equal((await pedidoNoBanco(ctx, orderId)).preference_expires_at, ate, "o pedido guarda o limite enviado");

    const curto = await iniciar({ PREFERENCE_TTL_HOURS: "2" });
    try {
      await postJson(curto.mf, "/api/checkout", { slug: "livro-teste", email: "curto@exemplo.com" });
      const p = curto.mock.preferencias.at(-1).corpo;
      assert.equal((Date.parse(p.expiration_date_to) - Date.parse(p.expiration_date_from)) / 1000, 2 * 3600, "TTL configurável");
    } finally { await curto.mf.dispose(); }
  });

  test("somente cartão de crédito e Pix; Pix pode ser desligado; nenhum parcelamento é imposto", async () => {
    await novoPedido(ctx);
    const prefs = ctx.mock.preferencias.at(-1).corpo;
    const excl = prefs.payment_methods.excluded_payment_types.map((t) => t.id);
    for (const tipo of ["ticket", "atm", "debit_card", "prepaid_card"]) assert.ok(excl.includes(tipo), tipo);
    assert.ok(!excl.includes("credit_card") && !excl.includes("bank_transfer"), "cartão e Pix não podem ser excluídos");
    assert.ok(!("installments" in prefs.payment_methods), "nenhum número de parcelas pode ser imposto (condições padrão do Mercado Pago)");
    assert.ok(!JSON.stringify(prefs).includes("installments"), "installments não pode aparecer em lugar algum da preferência");

    const semPix = await iniciar({ ENABLE_PIX: "false" });
    await postJson(semPix.mf, "/api/checkout", { slug: "livro-teste", email: "a@exemplo.com" });
    const exclSemPix = semPix.mock.preferencias.at(-1).corpo.payment_methods.excluded_payment_types.map((t) => t.id);
    assert.ok(exclSemPix.includes("bank_transfer"), "Pix deve ser excluído quando ENABLE_PIX=false");
    assert.ok(!exclSemPix.includes("credit_card"));
    await semPix.mf.dispose();
  });

  test("checkout recusa e-mail inválido, produto desconhecido, sem arquivo ou sem preço", async () => {
    assert.equal((await postJson(ctx.mf, "/api/checkout", { slug: "livro-teste", email: "nao-e-email" })).status, 400);
    assert.equal((await postJson(ctx.mf, "/api/checkout", { slug: "livro-teste", email: "" })).status, 400);
    for (const slug of ["nao-existe", "sem-arquivo", "sem-preco", ""]) {
      assert.equal((await postJson(ctx.mf, "/api/checkout", { slug, email: "ok@exemplo.com" })).status, 404, slug);
    }
    const jsonInvalido = await req(ctx.mf, "/api/checkout", { method: "POST", headers: { "Content-Type": "application/json", Origin: SITE }, body: "isto não é json" });
    assert.equal(jsonInvalido.status, 400);
  });

  test("CORS só libera a origem do site", async () => {
    const ok = await req(ctx.mf, "/api/checkout", { method: "OPTIONS", headers: { Origin: SITE } });
    assert.equal(ok.headers.get("access-control-allow-origin"), SITE);
    const negado = await req(ctx.mf, "/api/checkout", { method: "OPTIONS", headers: { Origin: "https://malicioso.test" } });
    assert.equal(negado.headers.get("access-control-allow-origin"), null);
  });

  /* ===== Webhook: assinatura ===== */
  test("webhook rejeita assinatura ausente, errada, de outro segredo ou de outro pagamento — sem consultar nem entregar", async () => {
    const { orderId, email } = await novoPedido(ctx);
    pagamento(ctx, orderId, { id: "pagforjado" });
    const antes = ctx.mock.consultas.length;
    assert.equal((await req(ctx.mf, "/webhook/mercadopago?data.id=pagforjado&type=payment", { method: "POST", body: "{}" })).status, 401);
    assert.equal((await webhook(ctx.mf, "pagforjado", { segredo: "outro-segredo" })).status, 401);
    assert.equal((await webhook(ctx.mf, "pagforjado", { assinarComo: "outropagamento" })).status, 401);
    const adulterada = await req(ctx.mf, "/webhook/mercadopago?data.id=pagforjado&type=payment", { method: "POST", headers: { "x-signature": "ts=1,v1=abc", "x-request-id": "r" }, body: "{}" });
    assert.equal(adulterada.status, 401);
    assert.equal(ctx.mock.consultas.length, antes, "não deve consultar o Mercado Pago sem assinatura válida");
    assert.equal(emailsPara(ctx, email).length, 0);
    assert.equal((await pedidoNoBanco(ctx, orderId)).status, "created");
  });

  /* ===== Webhook: aprovação, idempotência e entrega ===== */
  test("pagamento aprovado: consulta o Mercado Pago, marca como pago e envia UM e-mail com links individuais", async () => {
    const { orderId, email } = await novoPedido(ctx);
    const p = pagamento(ctx, orderId);
    const r = await webhook(ctx.mf, p.id);
    assert.equal(r.status, 200);
    assert.ok(ctx.mock.consultas.includes(p.id), "o pagamento deve ser consultado diretamente no Mercado Pago");
    const pedido = await pedidoNoBanco(ctx, orderId);
    assert.equal(pedido.status, "paid");
    assert.equal(pedido.payment_id, p.id);
    assert.ok(pedido.delivered_at);
    const enviados = emailsPara(ctx, email);
    assert.equal(enviados.length, 1);
    assert.match(enviados[0].subject, /Livro de Teste/);
    assert.match(enviados[0].text, /https:\/\/arquivos\.exemplo\.test\/d\/[\w-]{43}\/0/);
    assert.match(enviados[0].text, /https:\/\/arquivos\.exemplo\.test\/d\/[\w-]{43}\/1/);
    assert.equal(enviados[0].reply_to, "suporte@site.test");
  });

  test("idempotência: o mesmo webhook repetido e simultâneo gera exatamente uma entrega", async () => {
    const { orderId, email } = await novoPedido(ctx);
    const p = pagamento(ctx, orderId);
    await webhook(ctx.mf, p.id);
    await webhook(ctx.mf, p.id);
    await webhook(ctx.mf, p.id);
    const novo = await novoPedido(ctx);
    const p2 = pagamento(ctx, novo.orderId);
    const respostas = await Promise.all(Array.from({ length: 6 }, () => webhook(ctx.mf, p2.id)));
    assert.ok(respostas.every((r) => [200, 503].includes(r.status)), "simultâneos respondem 200 ou 503 (entrega em andamento), nunca 5xx de erro");
    assert.ok(respostas.some((r) => r.status === 200));
    await webhook(ctx.mf, p2.id); // repetição final
    assert.equal(emailsPara(ctx, email).length, 1, "repetição sequencial");
    assert.equal(emailsPara(ctx, novo.email).length, 1, "webhooks simultâneos");
    assert.equal((await linksDoPedido(ctx, novo.orderId)).length, 1);
  });

  test("só entrega pagamento efetivamente aprovado: pendente, em análise e rejeitado não liberam nada", async () => {
    for (const status of ["pending", "in_process", "authorized", "rejected"]) {
      const { orderId, email } = await novoPedido(ctx);
      const p = pagamento(ctx, orderId, { status });
      assert.equal((await webhook(ctx.mf, p.id)).status, 200);
      assert.equal(emailsPara(ctx, email).length, 0, status);
      assert.notEqual((await pedidoNoBanco(ctx, orderId)).status, "paid", status);
    }
  });

  test("pendente e depois aprovado entrega; rejeitado e nova tentativa aprovada também entrega", async () => {
    const a = await novoPedido(ctx);
    const pa = pagamento(ctx, a.orderId, { status: "pending" });
    await webhook(ctx.mf, pa.id);
    assert.equal((await pedidoNoBanco(ctx, a.orderId)).status, "pending");
    pa.status = "approved";
    await webhook(ctx.mf, pa.id);
    assert.equal(emailsPara(ctx, a.email).length, 1);

    const b = await novoPedido(ctx);
    const rej = pagamento(ctx, b.orderId, { status: "rejected" });
    await webhook(ctx.mf, rej.id);
    const ok = pagamento(ctx, b.orderId, { status: "approved" });
    await webhook(ctx.mf, ok.id);
    assert.equal(emailsPara(ctx, b.email).length, 1);
    assert.equal((await pedidoNoBanco(ctx, b.orderId)).status, "paid");
  });

  test("valor ou moeda divergentes do pedido nunca liberam o produto", async () => {
    const a = await novoPedido(ctx);
    const barato = pagamento(ctx, a.orderId, { valor: 1 });
    assert.equal((await webhook(ctx.mf, barato.id)).status, 200);
    const b = await novoPedido(ctx);
    const dolar = pagamento(ctx, b.orderId, { moeda: "USD" });
    await webhook(ctx.mf, dolar.id);
    assert.equal(emailsPara(ctx, a.email).length + emailsPara(ctx, b.email).length, 0);
    assert.equal((await pedidoNoBanco(ctx, a.orderId)).status, "created");
    assert.equal((await pedidoNoBanco(ctx, b.orderId)).status, "created");
  });

  test("pagamento de pedido desconhecido ou inexistente no Mercado Pago é ignorado sem erro", async () => {
    const desconhecido = pagamento(ctx, "pedido-que-nao-existe");
    assert.equal((await webhook(ctx.mf, desconhecido.id)).status, 200);
    assert.equal((await webhook(ctx.mf, "pagamentoinexistente")).status, 200);
  });

  test("segundo pagamento aprovado para o mesmo pedido não gera segunda entrega e vai para análise", async () => {
    const { orderId, email } = await novoPedido(ctx);
    const p1 = pagamento(ctx, orderId);
    const p2 = pagamento(ctx, orderId);
    await webhook(ctx.mf, p1.id);
    await webhook(ctx.mf, p2.id);
    assert.equal(emailsPara(ctx, email).length, 1);
    const pedido = await pedidoNoBanco(ctx, orderId);
    assert.equal(pedido.payment_id, p1.id);
    assert.equal(pedido.review_status, "needs_review");
    assert.equal(pedido.review_reason, "pagamento_duplicado");
  });

  test("falha no envio do e-mail: webhook responde 5xx e a reentrega reaproveita o MESMO link, sem duplicar", async () => {
    const { orderId, email } = await novoPedido(ctx);
    const p = pagamento(ctx, orderId);
    ctx.mock.emailFalha = true;
    assert.equal((await webhook(ctx.mf, p.id)).status, 500);
    ctx.mock.emailFalha = false;
    const falhou = await pedidoNoBanco(ctx, orderId);
    assert.equal(falhou.status, "paid");
    assert.equal(falhou.delivered_at, null);
    const antes = await linksDoPedido(ctx, orderId);
    assert.equal((await webhook(ctx.mf, p.id)).status, 200);
    assert.equal(emailsPara(ctx, email).length, 1);
    const depois = await linksDoPedido(ctx, orderId);
    assert.equal(depois.length, 1, "um único link por pedido");
    assert.equal(depois[0].token_hash, antes[0].token_hash, "o link é o mesmo da tentativa anterior");
    assert.equal(depois[0].revoked, 0);
    assert.ok((await pedidoNoBanco(ctx, orderId)).delivered_at);
  });

  /* ===== Download protegido ===== */
  test("link de download entrega o PDF com cabeçalhos de proteção e respeita o limite de downloads", async () => {
    const { orderId, email } = await novoPedido(ctx);
    await webhook(ctx.mf, pagamento(ctx, orderId).id);
    const token = tokenDoEmail(emailsPara(ctx, email)[0]);
    const r1 = await req(ctx.mf, `/d/${token}/0`);
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get("content-type"), "application/pdf");
    assert.match(r1.headers.get("content-disposition"), /attachment; filename="Volume 1\.pdf"/);
    assert.equal(r1.headers.get("cache-control"), "private, no-store");
    assert.match(r1.headers.get("x-robots-tag"), /noindex/);
    assert.deepEqual(new Uint8Array(await r1.arrayBuffer()), PDF);
    assert.equal((await req(ctx.mf, `/d/${token}/1`)).status, 200, "segundo arquivo da coleção");
    assert.equal((await req(ctx.mf, `/d/${token}/0`)).status, 410, "limite de 2 downloads atingido");
  });

  test("link inválido, adulterado, expirado ou de arquivo inexistente não entrega nada", async () => {
    const { orderId, email } = await novoPedido(ctx);
    await webhook(ctx.mf, pagamento(ctx, orderId).id);
    const token = tokenDoEmail(emailsPara(ctx, email)[0]);
    assert.equal((await req(ctx.mf, `/d/${"x".repeat(43)}/0`)).status, 404, "token inventado");
    // O último caractere de um token de 256 bits só assume 16 valores (inclusive "A"): troca sempre por um diferente.
    const adulterado = token.slice(0, -1) + (token.endsWith("A") ? "E" : "A");
    assert.notEqual(adulterado, token);
    assert.equal((await req(ctx.mf, `/d/${adulterado}/0`)).status, 404, "token adulterado");
    assert.equal((await req(ctx.mf, `/d/${token}0/0`)).status, 404, "token com tamanho errado não casa a rota");
    assert.equal((await req(ctx.mf, `/d/${token}/9`)).status, 404, "índice de arquivo inexistente");
    await ctx.db.prepare("UPDATE download_links SET expires_at = ? WHERE order_id = ?").bind(1, orderId).run();
    assert.equal((await req(ctx.mf, `/d/${token}/0`)).status, 410, "link expirado");
  });

  test("arquivo ausente no armazenamento privado responde 503 sem consumir o download", async () => {
    const { orderId, email } = await novoPedido(ctx);
    await webhook(ctx.mf, pagamento(ctx, orderId).id);
    const token = tokenDoEmail(emailsPara(ctx, email)[0]);
    await ctx.r2.delete("livro-teste-vol-01.pdf");
    assert.equal((await req(ctx.mf, `/d/${token}/0`)).status, 503);
    const { downloads } = await ctx.db.prepare("SELECT downloads FROM download_links WHERE order_id = ?").bind(orderId).first();
    assert.equal(downloads, 0);
    await ctx.r2.put("livro-teste-vol-01.pdf", PDF);
  });

  /* PDFs na RAIZ do bucket ("<slug>.pdf" / "<slug>-vol-NN.pdf"), com fallback TEMPORÁRIO para a pasta antiga. */
  test("raiz do bucket: entrega o PDF da raiz e, só na falta dele, o do caminho antigo com pasta (fallback temporário)", async () => {
    const { orderId, email } = await novoPedido(ctx);
    await webhook(ctx.mf, pagamento(ctx, orderId).id);
    const token = tokenDoEmail(emailsPara(ctx, email)[0]);
    const corpo = async (r) => new TextDecoder().decode(await r.arrayBuffer());
    // 1) na raiz: é o que vale
    assert.equal((await req(ctx.mf, `/d/${token}/0`)).status, 200);
    // 2) só no caminho antigo: o fallback entrega o mesmo arquivo
    const ANTIGO = new TextEncoder().encode("%PDF-1.4 caminho-antigo");
    await ctx.r2.delete("livro-teste-vol-01.pdf");
    await ctx.r2.put("livro-teste/livro-teste-vol-01.pdf", ANTIGO);
    const viaAntigo = await req(ctx.mf, `/d/${token}/0`);
    assert.equal(viaAntigo.status, 200, "fallback para <slug>/<chave>");
    assert.equal(await corpo(viaAntigo), "%PDF-1.4 caminho-antigo");
    // 3) nos dois lugares: a raiz tem prioridade (zera o contador: cada link tem limite de downloads)
    await ctx.db.prepare("UPDATE download_links SET downloads = 0 WHERE order_id = ?").bind(orderId).run();
    await ctx.r2.put("livro-teste-vol-01.pdf", PDF);
    const viaRaiz = await req(ctx.mf, `/d/${token}/0`);
    assert.equal(await corpo(viaRaiz), new TextDecoder().decode(PDF), "a raiz é consultada primeiro");
    await ctx.r2.delete("livro-teste/livro-teste-vol-01.pdf");
  });

  /* ===== Reembolso total e cancelamento ===== */
  test("reembolso total revoga o acesso imediatamente e a repetição não o reabre", async () => {
    const { orderId, email } = await novoPedido(ctx);
    const p = pagamento(ctx, orderId);
    await webhook(ctx.mf, p.id);
    const token = tokenDoEmail(emailsPara(ctx, email)[0]);
    assert.equal((await req(ctx.mf, `/d/${token}/0`)).status, 200, "antes do reembolso");
    p.status = "refunded";
    assert.equal((await webhook(ctx.mf, p.id)).status, 200);
    assert.equal((await pedidoNoBanco(ctx, orderId)).status, "refunded");
    assert.equal((await req(ctx.mf, `/d/${token}/1`)).status, 410);
    await webhook(ctx.mf, p.id);
    assert.equal((await req(ctx.mf, `/d/${token}/1`)).status, 410);
  });

  test("cancelamento antes do pagamento encerra o pedido e uma aprovação tardia não reativa nem some: vai para análise", async () => {
    const { orderId, email } = await novoPedido(ctx);
    const p = pagamento(ctx, orderId, { status: "cancelled" });
    await webhook(ctx.mf, p.id);
    assert.equal((await pedidoNoBanco(ctx, orderId)).status, "cancelled");
    p.status = "approved";
    await webhook(ctx.mf, p.id);
    assert.equal(emailsPara(ctx, email).length, 0);
    const pedido = await pedidoNoBanco(ctx, orderId);
    assert.equal(pedido.status, "cancelled");
    assert.equal(pedido.review_status, "needs_review", "dinheiro aprovado em pedido encerrado precisa de análise manual");
    assert.equal(pedido.review_reason, "pagamento_aprovado_em_pedido_encerrado");
  });

  test("pedido pago e depois cancelado revoga o acesso", async () => {
    const { orderId, email } = await novoPedido(ctx);
    const p = pagamento(ctx, orderId);
    await webhook(ctx.mf, p.id);
    const token = tokenDoEmail(emailsPara(ctx, email)[0]);
    p.status = "cancelled";
    await webhook(ctx.mf, p.id);
    assert.equal((await req(ctx.mf, `/d/${token}/0`)).status, 410);
  });

  /* ===== Garantias estáticas ===== */
  test("o esquema do banco não tem nenhum campo de cartão", () => {
    const colunas = SCHEMA.replace(/^--.*$/gm, "").toLowerCase();
    for (const proibido of ["card", "cartao", "cartão", "cvv", "cvc", "pan ", "number", "expiration", "holder"]) {
      assert.ok(!colunas.includes(proibido), `campo suspeito no esquema: ${proibido}`);
    }
  });

  test("nenhum segredo ou token real aparece nos arquivos do Worker", () => {
    const arquivos = ["../wrangler.toml", "../catalog.example.json", "../src/index.js", "../src/mp.js", "../src/email.js", "../src/util.js", "../src/catalog.js", "../src/pedidos.js", "../src/manutencao.js", "../src/limite.js", "../package.json"];
    for (const a of arquivos) {
      const texto = readFileSync(new URL(a, import.meta.url), "utf8");
      assert.ok(!/APP_USR-[\w-]{10,}|TEST-[0-9a-f]{8,}-|re_[A-Za-z0-9]{20,}/.test(texto), `possível segredo em ${a}`);
    }
    const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
    assert.ok(/MP_ACCESS_TOKEN/.test(toml) && /secret put/.test(toml), "wrangler.toml deve apenas documentar os segredos");
    assert.ok(!/MP_ACCESS_TOKEN\s*=|MP_WEBHOOK_SECRET\s*=|RESEND_API_KEY\s*=/.test(toml), "segredos não podem ser variáveis");
  });
});
