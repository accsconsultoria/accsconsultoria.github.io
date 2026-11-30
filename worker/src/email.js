import { ErroConfiguracao, brl, escHtml, intVar, origemDownload, sha256Hex, sinalTempo } from "./util.js";

const MOTIVOS = {
  pedido_desconhecido: "pedido não encontrado",
  sem_referencia: "pagamento sem referência de pedido",
  valor_divergente: "valor ou moeda diferentes do pedido"
};

/* Envia os links individuais pelo Resend (https://resend.com).
   - Os links usam DOWNLOAD_ORIGIN (origem neutra, sem a sigla da marca anterior).
   - A chave de idempotência é fixa por pedido: se o envio for repetido após uma falha
     parcial, o provedor não entrega um segundo e-mail. */
export const enviarEntrega = async (env, { pedido, produto, token }) => {
  const origem = origemDownload(env);
  if (!origem) throw new ErroConfiguracao("DOWNLOAD_ORIGIN ausente ou inválido");

  const horas = intVar(env.LINK_TTL_HOURS, 168);
  const maximo = intVar(env.MAX_DOWNLOADS, 5);
  const base = `${origem}/d/${token}`;

  const links = produto.files.map((arquivo, i) => ({
    nome: arquivo.name || `Arquivo ${i + 1}`,
    url: `${base}/${i}`
  }));

  const html = `<!doctype html><html lang="pt-BR"><body style="font-family:Arial,sans-serif;color:#1d2330;line-height:1.55">
<h2 style="margin:0 0 12px">Pagamento confirmado</h2>
<p>Obrigado pela compra de <strong>${escHtml(produto.title)}</strong>. Seus arquivos estão disponíveis nos links abaixo:</p>
<ul>${links.map((l) => `<li><a href="${escHtml(l.url)}">${escHtml(l.nome)}</a></li>`).join("")}</ul>
<p>Os links são individuais e pessoais: não os compartilhe. Eles valem por ${Math.round(horas / 24)} dias e permitem até ${maximo} downloads cada.</p>
<p>Em caso de dúvida, responda este e-mail ou escreva para ${escHtml(env.SUPPORT_EMAIL || "")}.</p>
</body></html>`;

  const texto = [
    "Pagamento confirmado",
    "",
    `Obrigado pela compra de ${produto.title}. Seus arquivos:`,
    ...links.map((l) => `- ${l.nome}: ${l.url}`),
    "",
    `Os links são individuais e pessoais. Valem por ${Math.round(horas / 24)} dias e permitem até ${maximo} downloads cada.`,
    `Dúvidas: ${env.SUPPORT_EMAIL || ""}`
  ].join("\n");

  const resposta = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `entrega-${pedido.id}`
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [pedido.email],
      reply_to: env.SUPPORT_EMAIL,
      subject: `Sua compra: ${produto.title}`,
      html,
      text: texto
    }),
    signal: sinalTempo(env)
  });
  if (!resposta.ok) throw new Error(`Falha no envio de e-mail (HTTP ${resposta.status})`);
};

/* Aviso ao responsável sobre ocorrências financeiras abertas (resumo de até 20 linhas).
   Não contém dados pessoais do comprador nem links de download. A chave de idempotência depende do
   conjunto de ocorrências e do número de avisos já enviados: repetir a mesma tentativa não duplica o e-mail. */
export const enviarAlerta = async (env, { destino, incidentes }) => {
  const linhas = incidentes.map((i) => {
    const valor = Number.isInteger(i.amount_cents) ? brl(i.amount_cents) : "?";
    const esperado = Number.isInteger(i.expected_cents) ? ` (esperado ${brl(i.expected_cents)})` : "";
    return `Pagamento ${i.payment_id} — ${MOTIVOS[i.reason] || i.reason} — ${valor}${esperado} — status ${i.status}` +
      ` — referência ${i.external_reference || "(nenhuma)"} — data ${i.payment_date || "n/d"}`;
  });
  const chave = (await sha256Hex(incidentes.map((i) => `${i.payment_id}:${i.alert_count}`).join("|"))).slice(0, 32);
  const assunto = `Atenção: ${incidentes.length} ocorrência(s) financeira(s) no checkout`;
  const orientacao =
    "Nenhum produto foi entregue por causa dessas ocorrências. Consulte o Mercado Pago e decida (veja a seção " +
    "'Ocorrências financeiras' do CHECKOUT.md). O aviso se repete enquanto a ocorrência estiver aberta.";

  const resposta = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `alerta-${chave}`
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [destino],
      subject: assunto,
      html: `<p>${escHtml(orientacao)}</p><ul>${linhas.map((l) => `<li>${escHtml(l)}</li>`).join("")}</ul>`,
      text: [orientacao, "", ...linhas].join("\n")
    }),
    signal: sinalTempo(env)
  });
  if (!resposta.ok) throw new Error(`Falha no envio do alerta (HTTP ${resposta.status})`);
};

/* Aviso de venda ao responsável (modo de entrega pela página, sem e-mail ao comprador).
   Sem dados pessoais do comprador e sem links de download. Idempotente por pedido. */
export const enviarAvisoVenda = async (env, { pedido, produto }) => {
  const destino = env.ALERT_EMAIL || env.SUPPORT_EMAIL;
  if (!destino) return false;
  const texto = [
    `Venda aprovada: ${produto.title} — ${brl(pedido.amount_cents)}.`,
    `Pedido ${pedido.id}.`,
    "O comprador baixa o arquivo pela página do pedido. Detalhes no D1 (tabela orders)."
  ].join("\n");
  const resposta = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `venda-${pedido.id}`
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [destino],
      subject: `Venda aprovada: ${produto.title}`,
      html: `<p>${texto.split("\n").map(escHtml).join("<br>")}</p>`,
      text: texto
    }),
    signal: sinalTempo(env)
  });
  if (!resposta.ok) throw new Error(`Falha no aviso de venda (HTTP ${resposta.status})`);
  return true;
};
