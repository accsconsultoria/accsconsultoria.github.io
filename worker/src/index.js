import { carregarCatalogo } from "./catalog.js";
import { chaveHash, consumir } from "./limite.js";
import { manutencao } from "./manutencao.js";
import { consultarPagamento, criarPreferencia, validarAssinatura } from "./mp.js";
import { EntregaPendente, processarPagamento } from "./pedidos.js";
import {
  ErroConfiguracao, brl, corsHeaders, emailValido, intVar, json, log, now, origemDownload, sha256Hex, tokenDeEntrega
} from "./util.js";

const MAX_CORPO = 4096;
/* F8: janela em que cliques repetidos (mesmo e-mail e produto) reaproveitam o pedido aberto. */
const REUSO_SEGUNDOS = 1800;

/* ---------- Utilidades de rota ---------- */

const lerJson = async (request) => {
  const texto = await request.text();
  if (texto.length > MAX_CORPO) return null;
  try { return JSON.parse(texto); } catch { return null; }
};

/* Só vende se for possível entregar com um link neutro: caso contrário o checkout fica desativado. */
const checkoutDisponivel = (env) => Boolean(origemDownload(env));

/* ---------- Rotas ---------- */

const rotaCatalogo = (env, cors) => {
  const produtos = checkoutDisponivel(env)
    ? [...carregarCatalogo(env).values()].map((p) => ({ slug: p.slug, priceCents: p.priceCents, price: brl(p.priceCents) }))
    : [];
  return json({ produtos }, 200, { ...cors, "Cache-Control": "public, max-age=60" });
};

const rotaCheckout = async (request, env) => {
  // 1) Somente o site: requisição de outra origem (ou sem Origin) é recusada, sem cabeçalhos CORS.
  if (request.headers.get("Origin") !== env.SITE_ORIGIN) return json({ erro: "origem_nao_permitida" }, 403);
  const cors = corsHeaders(env, request);

  // 2) Somente JSON declarado (força preflight em navegadores) e corpo pequeno.
  if (!/^application\/json\s*(;|$)/i.test(request.headers.get("Content-Type") || "")) {
    return json({ erro: "tipo_de_conteudo_invalido" }, 415, cors);
  }
  if (Number(request.headers.get("Content-Length") || 0) > MAX_CORPO) return json({ erro: "corpo_muito_grande" }, 413, cors);
  if (!checkoutDisponivel(env)) return json({ erro: "checkout_indisponivel" }, 503, cors);

  const corpo = await lerJson(request);
  const slug = String(corpo?.slug || "").trim();
  const email = String(corpo?.email || "").trim().toLowerCase();
  if (!emailValido(email)) return json({ erro: "email_invalido" }, 400, cors);

  const produto = carregarCatalogo(env).get(slug); // preço SEMPRE do servidor; qualquer valor enviado é ignorado
  if (!produto) return json({ erro: "produto_indisponivel" }, 404, cors);

  // F8: clique repetido do mesmo e-mail para o mesmo produto (e mesmo preço) reaproveita o pedido ainda aberto
  // e o mesmo endereço de pagamento: nenhum pedido ou preferência nova, nenhum consumo do limite de requisições.
  const instante = now();
  const aberto = await env.DB.prepare(
    `SELECT id, checkout_url FROM orders
      WHERE email = ? AND slug = ? AND amount_cents = ? AND status = 'created' AND checkout_url IS NOT NULL
        AND created_at > ? AND preference_expires_at > ?
      ORDER BY created_at DESC LIMIT 1`
  ).bind(email, slug, produto.priceCents, instante - REUSO_SEGUNDOS, instante + 3600).first();
  if (aberto) {
    log("pedido_reaproveitado", { pedido: aberto.id });
    return json({ url: aberto.checkout_url }, 200, cors);
  }

  // 3) Limitação de requisições, só para tentativas que criariam pedido (por IP e por e-mail).
  const ip = request.headers.get("CF-Connecting-IP") || "desconhecido";
  const porIp = await consumir(env, await chaveHash("ip", ip), intVar(env.RATE_IP_MAX, 10), intVar(env.RATE_IP_WINDOW_SECONDS, 600));
  const porEmail = porIp.permitido
    ? await consumir(env, await chaveHash("em", email), intVar(env.RATE_EMAIL_MAX, 5), intVar(env.RATE_EMAIL_WINDOW_SECONDS, 3600))
    : porIp;
  if (!porIp.permitido || !porEmail.permitido) {
    const espera = !porIp.permitido ? porIp.reiniciaEm : porEmail.reiniciaEm;
    log("limite_excedido", { alvo: !porIp.permitido ? "ip" : "email" });
    return json({ erro: "muitas_tentativas" }, 429, { ...cors, "Retry-After": String(espera) });
  }

  // O limite da preferência é gravado ANTES de chamar o Mercado Pago: mesmo que a resposta se perca,
  // o pedido sabe até quando um pagamento ainda pode surgir (usado pela retenção).
  const agora = now();
  const pedido = {
    id: crypto.randomUUID(), slug, email, amount_cents: produto.priceCents,
    created_at: agora, expires_at: agora + intVar(env.PREFERENCE_TTL_HOURS, 48) * 3600
  };
  await env.DB.prepare(
    `INSERT INTO orders (id, slug, email, amount_cents, currency, status, preference_expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'BRL', 'created', ?, ?, ?)`
  ).bind(pedido.id, slug, email, pedido.amount_cents, pedido.expires_at, agora, agora).run();

  try {
    const preferencia = await criarPreferencia(env, { pedido, produto });
    await env.DB.prepare("UPDATE orders SET preference_id = ?, checkout_url = ?, updated_at = ? WHERE id = ?")
      .bind(preferencia.id, preferencia.url, now(), pedido.id).run();
    return json({ url: preferencia.url }, 200, cors);
  } catch (erro) {
    log("preferencia_falhou", { pedido: pedido.id, erro: String(erro.message) });
    return json({ erro: "falha_no_checkout" }, 502, cors);
  }
};

const rotaWebhook = async (request, env, url) => {
  // Notificação no formato antigo (IPN: ?id=…&topic=…), que o Mercado Pago envia junto com o webhook.
  // Não tem a assinatura no formato do webhook, então NUNCA é processada: responde 200 só para não ser reenviada
  // sem fim. A confirmação vem do webhook assinado (?data.id=…&type=payment) e da conciliação de 10 min.
  if (url.searchParams.has("topic") && !url.searchParams.has("data.id")) {
    log("ipn_ignorado");
    return json({ ok: true, ignorado: "ipn" });
  }
  // F5: data.id e tipo vêm da URL; se ela não os trouxer, valem os do corpo (o mesmo id coberto pela assinatura).
  const corpo = await lerJson(request);
  const idCorpo = corpo?.data?.id;
  const idDoCorpo = idCorpo === undefined || idCorpo === null ? "" : String(idCorpo);
  if (!(await validarAssinatura(env, request, url, idDoCorpo))) {
    log("assinatura_invalida");
    return json({ erro: "assinatura_invalida" }, 401);
  }
  const tipo = url.searchParams.get("type") || url.searchParams.get("topic") || (typeof corpo?.type === "string" ? corpo.type : "");
  if (tipo && tipo !== "payment") return json({ ok: true, ignorado: tipo });

  const paymentId = url.searchParams.get("data.id") || idDoCorpo; // o mesmo valor coberto pela assinatura
  if (!paymentId) return json({ erro: "sem_pagamento" }, 400);

  try {
    const pagamento = await consultarPagamento(env, paymentId); // nunca confiar no corpo recebido
    if (!pagamento) return json({ ok: true, ignorado: "pagamento_inexistente" });
    const resultado = await processarPagamento(env, pagamento);
    return json({ ok: true, resultado });
  } catch (erro) {
    if (erro instanceof EntregaPendente) {
      log("entrega_pendente", { pagamento: paymentId });
      return json({ erro: "entrega_pendente" }, 503); // não confirma sucesso: o Mercado Pago repete
    }
    log("webhook_falhou", { pagamento: paymentId, configuracao: erro instanceof ErroConfiguracao, erro: String(erro.message) });
    return json({ erro: "tente_novamente" }, 500); // o Mercado Pago repete a notificação
  }
};

/* Situação do pedido para a página de retorno (entrega pela página). O código do pedido (UUID aleatório de 122 bits)
   funciona como chave de acesso, como o link do e-mail. Os links só aparecem com o pedido pago e entregue, sem
   suspensão e com o link válido; nunca há e-mail ou outro dado pessoal na resposta. */
const rotaPedido = async (env, id, cors) => {
  const pedido = await env.DB.prepare(
    "SELECT id, slug, status, delivered_at, delivery_suspended FROM orders WHERE id = ?"
  ).bind(id).first();
  if (!pedido) return json({ situacao: "nao_encontrado", pronto: false }, 404, cors);
  const base = { situacao: pedido.status, pronto: false };
  if (pedido.status !== "paid" || !pedido.delivered_at || pedido.delivery_suspended) return json(base, 200, cors);

  const link = await env.DB.prepare(
    "SELECT revoked, expires_at, downloads, max_downloads FROM download_links WHERE order_id = ?"
  ).bind(id).first();
  const origem = origemDownload(env);
  const produto = carregarCatalogo(env).get(pedido.slug);
  if (!link || link.revoked || link.expires_at <= now() || !origem || !produto) return json({ ...base, indisponivel: true }, 200, cors);

  const token = await tokenDeEntrega(env, id);
  return json({
    ...base,
    pronto: true,
    produto: produto.title,
    arquivos: produto.files.map((arquivo, i) => ({ nome: arquivo.name || `Arquivo ${i + 1}`, url: `${origem}/d/${token}/${i}` })),
    validoAte: link.expires_at,
    downloadsRestantes: Math.max(0, link.max_downloads - link.downloads)
  }, 200, cors);
};

const nomeSeguro = (texto) => String(texto || "arquivo").replace(/[^\w.\- ]+/g, "").trim().slice(0, 80) || "arquivo";

const rotaDownload = async (env, token, indice) => {
  const gone = () => new Response("Link indisponível ou expirado.", { status: 410, headers: { "Cache-Control": "no-store" } });
  const linha = await env.DB.prepare(
    `SELECT l.id, l.expires_at, l.revoked, o.status, o.slug
       FROM download_links l JOIN orders o ON o.id = l.order_id WHERE l.token_hash = ?`
  ).bind(await sha256Hex(token)).first();
  if (!linha) return new Response("Não encontrado.", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (linha.revoked || linha.status !== "paid" || linha.expires_at <= now()) return gone();

  const arquivo = carregarCatalogo(env).get(linha.slug)?.files[indice];
  if (!arquivo) return new Response("Não encontrado.", { status: 404 });

  const reservado = await env.DB.prepare(
    `UPDATE download_links SET downloads = downloads + 1
       WHERE id = ? AND revoked = 0 AND expires_at > ? AND downloads < max_downloads`
  ).bind(linha.id, now()).run();
  if (reservado.meta.changes !== 1) return gone();

  let objeto = await env.BUCKET.get(arquivo.key);
  // FALLBACK TEMPORÁRIO (remover depois da migração do bucket de produção): se o PDF ainda não estiver
  // na raiz ("<slug>.pdf"), tenta o caminho antigo com pasta ("<slug>/<slug>.pdf").
  if (!objeto && !arquivo.key.includes("/")) {
    objeto = await env.BUCKET.get(`${linha.slug}/${arquivo.key}`);
    if (objeto) log("arquivo_caminho_antigo", { chave: arquivo.key });
  }
  // FIM DO FALLBACK TEMPORÁRIO
  if (!objeto) {
    await env.DB.prepare("UPDATE download_links SET downloads = downloads - 1 WHERE id = ?").bind(linha.id).run();
    log("arquivo_ausente", { chave: arquivo.key });
    return new Response("Arquivo indisponível no momento.", { status: 503 });
  }
  return new Response(objeto.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${nomeSeguro(arquivo.name)}.pdf"`,
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff"
    }
  });
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(env, request);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    try {
      if (url.pathname === "/api/catalogo" && request.method === "GET") return rotaCatalogo(env, cors);
      if (url.pathname === "/api/checkout" && request.method === "POST") return await rotaCheckout(request, env);
      if (url.pathname === "/webhook/mercadopago" && request.method === "POST") return await rotaWebhook(request, env, url);
      const m = url.pathname.match(/^\/d\/([A-Za-z0-9_-]{43})(?:\/(\d{1,3}))?$/);
      if (m && request.method === "GET") return await rotaDownload(env, m[1], Number(m[2] || 0));
      const p = url.pathname.match(/^\/api\/pedido\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/);
      if (p && request.method === "GET") return await rotaPedido(env, p[1], cors);
      if (url.pathname === "/health") return json({ ok: true, checkout: checkoutDisponivel(env) });
      return json({ erro: "nao_encontrado" }, 404, cors);
    } catch (erro) {
      log("erro_interno", { erro: String(erro.message) });
      return json({ erro: "erro_interno" }, 500, cors);
    }
  },

  async scheduled(_evento, env) {
    await manutencao(env);
  }
};
