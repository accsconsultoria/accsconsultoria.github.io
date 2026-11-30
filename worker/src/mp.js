import { boolVar, hmacSha256Hex, intVar, now, sinalTempo, timingSafeEqual } from "./util.js";

const API = "https://api.mercadopago.com";

/* Tipos de pagamento do Checkout Pro que NÃO serão oferecidos.
   Ficam apenas cartão de crédito e (opcionalmente) Pix (bank_transfer). */
const tiposExcluidos = (env) => {
  const excluidos = ["ticket", "atm", "debit_card", "prepaid_card", "digital_currency", "digital_wallet"];
  if (!boolVar(env.ENABLE_PIX, true)) excluidos.push("bank_transfer");
  return excluidos.map((id) => ({ id }));
};

/* Resumo do erro devolvido pelo Mercado Pago (código e mensagem), para diagnóstico nos logs.
   O corpo de erro não contém credenciais; mesmo assim só campos curtos são usados (e log() redige tokens). */
const motivoDoErro = async (resposta) => {
  try {
    const j = await resposta.json();
    const causas = Array.isArray(j.cause) ? j.cause.map((c) => c && (c.code || c.description)).filter(Boolean).join(",") : "";
    const partes = [j.error, j.message, j.code, causas].filter((v) => v !== undefined && v !== null && String(v).trim());
    return partes.length ? `: ${partes.map((v) => String(v).slice(0, 120)).join(" | ")}` : "";
  } catch {
    return "";
  }
};

/* Data/hora ISO 8601 com deslocamento explícito (ex.: 2026-01-31T12:00:00.000+00:00), formato dos
   campos de expiração da preferência. */
const isoComDeslocamento = (segundos) => new Date(segundos * 1000).toISOString().replace("Z", "+00:00");

/* Cria a preferência de pagamento. O valor vem do catálogo do servidor.
   Parcelamento: condições padrão do Mercado Pago (nenhum número de parcelas é imposto).
   Expiração: a preferência só aceita iniciar pagamento até `pedido.expires_at` (PREFERENCE_TTL_HOURS).
   Pagamentos já criados antes disso continuam valendo e são conciliados normalmente. */
export const criarPreferencia = async (env, { pedido, produto }) => {
  const corpo = {
    items: [
      {
        id: produto.slug,
        title: produto.title,
        quantity: 1,
        currency_id: "BRL",
        unit_price: Number((pedido.amount_cents / 100).toFixed(2))
      }
    ],
    // E-mail do comprador pré-preenchido no Mercado Pago (padrão). Na homologação fica desligado
    // (MP_PREFILL_PAYER=false): o Mercado Pago recusa misturar vendedor de teste com um e-mail de conta real.
    // A entrega usa sempre o e-mail do pedido, com ou sem o pré-preenchimento.
    ...(boolVar(env.MP_PREFILL_PAYER, true) ? { payer: { email: pedido.email } } : {}),
    external_reference: pedido.id,
    notification_url: `${env.WORKER_ORIGIN}/webhook/mercadopago`,
    back_urls: {
      success: `${env.SITE_ORIGIN}/pedido/?status=success`,
      pending: `${env.SITE_ORIGIN}/pedido/?status=pending`,
      failure: `${env.SITE_ORIGIN}/pedido/?status=failure`
    },
    auto_return: "approved",
    binary_mode: false,
    expires: true,
    expiration_date_from: isoComDeslocamento(pedido.created_at),
    expiration_date_to: isoComDeslocamento(pedido.expires_at),
    payment_methods: { excluded_payment_types: tiposExcluidos(env) }
  };

  const resposta = await fetch(`${API}/checkout/preferences`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.MP_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
      "X-Idempotency-Key": pedido.id
    },
    body: JSON.stringify(corpo),
    signal: sinalTempo(env)
  });
  if (!resposta.ok) throw new Error(`Mercado Pago recusou a preferência (HTTP ${resposta.status}${await motivoDoErro(resposta)})`);
  const dados = await resposta.json();
  // A resposta também traz `sandbox_init_point`, mas esse campo está obsoleto e NÃO é usado: o redirecionamento
  // é sempre por `init_point`, tanto em teste (credenciais e usuários de teste) quanto em produção.
  const url = dados.init_point;
  if (!dados.id || !url) throw new Error("Resposta inesperada do Mercado Pago ao criar a preferência");
  return { id: String(dados.id), url };
};

/* Consulta o pagamento diretamente no Mercado Pago: nunca confiar no corpo do webhook. */
export const consultarPagamento = async (env, paymentId) => {
  const resposta = await fetch(`${API}/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: `Bearer ${env.MP_ACCESS_TOKEN}` },
    signal: sinalTempo(env)
  });
  if (resposta.status === 404) return null;
  if (!resposta.ok) throw new Error(`Falha ao consultar o pagamento (HTTP ${resposta.status})`);
  return resposta.json();
};

/* Reconciliação: busca no Mercado Pago os pagamentos de um pedido (external_reference). */
export const buscarPagamentos = async (env, orderId) => {
  const url = `${API}/v1/payments/search?external_reference=${encodeURIComponent(orderId)}&sort=date_created&criteria=asc&limit=20`;
  const resposta = await fetch(url, { headers: { Authorization: `Bearer ${env.MP_ACCESS_TOKEN}` }, signal: sinalTempo(env) });
  if (!resposta.ok) throw new Error(`Falha na busca de pagamentos (HTTP ${resposta.status})`);
  const dados = await resposta.json();
  // Resposta sem a lista `results` é FALHA da consulta, nunca "nenhum pagamento": só uma lista vazia
  // devolvida pelo Mercado Pago pode ser tratada como ausência de pagamento (a retenção depende disso).
  if (!dados || !Array.isArray(dados.results)) throw new Error("Resposta inesperada na busca de pagamentos");
  return dados.results;
};

/* Validação da assinatura do webhook (cabeçalho x-signature):
   manifesto = "id:<data.id>;request-id:<x-request-id>;ts:<ts>;" assinado com HMAC-SHA256.
   O data.id vem da URL (como documenta o Mercado Pago); se ela não o trouxer, usa o do corpo (`idDoCorpo`).
   Além do HMAC, o timestamp assinado precisa estar na janela: até WEBHOOK_TOLERANCE_SECONDS no passado
   (padrão 90000 s = 25 h, para aceitar os reenvios do Mercado Pago, que duram cerca de 24 h) e até
   WEBHOOK_FUTURE_TOLERANCE_SECONDS no futuro (padrão 900 s). Reaproveitar uma notificação dentro da janela não
   causa dano: o estado é sempre consultado no Mercado Pago e o processamento é idempotente. */
export const validarAssinatura = async (env, request, url, idDoCorpo = "") => {
  const cabecalho = request.headers.get("x-signature") || "";
  const requestId = request.headers.get("x-request-id") || "";
  const partes = Object.fromEntries(
    cabecalho.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    })
  );
  const { ts, v1 } = partes;
  if (!ts || !v1 || !env.MP_WEBHOOK_SECRET) return false;

  let dataId = url.searchParams.get("data.id") || String(idDoCorpo || "");
  if (/^[a-z0-9]+$/i.test(dataId)) dataId = dataId.toLowerCase();

  let manifesto = "";
  if (dataId) manifesto += `id:${dataId};`;
  if (requestId) manifesto += `request-id:${requestId};`;
  manifesto += `ts:${ts};`;

  const esperado = await hmacSha256Hex(env.MP_WEBHOOK_SECRET, manifesto);
  const assinaturaOk = timingSafeEqual(esperado, v1);

  // ts em segundos ou milissegundos
  const bruto = Number(ts);
  const segundos = bruto > 1e11 ? Math.floor(bruto / 1000) : bruto;
  const passado = intVar(env.WEBHOOK_TOLERANCE_SECONDS, 90000);
  const futuro = intVar(env.WEBHOOK_FUTURE_TOLERANCE_SECONDS, 900);
  const idade = now() - segundos;
  const recente = Number.isFinite(segundos) && idade <= passado && -idade <= futuro;

  return assinaturaOk && recente;
};
