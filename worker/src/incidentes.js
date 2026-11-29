import { now } from "./util.js";

/* Ocorrências financeiras: pagamentos que não podem ser ligados com segurança a um pedido.
   São gravadas no D1 (não dependem de logs), deduplicadas por payment_id, nunca apagadas e nunca
   disparam entrega nem estorno automático. O responsável é avisado por e-mail (manutencao.js). */

/* Só estes status exigem atenção imediata (dinheiro recebido, em análise ou contestado).
   Pagamentos rejeitados, cancelados ou reembolsados ficam registrados, mas não geram alerta. */
export const STATUS_ALERTAVEIS = ["approved", "authorized", "in_process", "pending", "in_mediation", "charged_back"];

const lista = STATUS_ALERTAVEIS.map((s) => `'${s}'`).join(",");

/* Registra (ou atualiza) a ocorrência. Idempotente por payment_id: uma notificação repetida só soma
   `occurrences` e atualiza o último status. Se o status muda para um estado que exige atenção, uma
   ocorrência já resolvida é reaberta e volta a ser avisada. O motivo original é preservado. */
export const registrarIncidente = (env, { pagamento, motivo, pedido = null, valorCents = null }) => {
  const agora = now();
  return env.DB.prepare(
    `INSERT INTO payment_incidents
       (payment_id, reason, external_reference, order_id, amount_cents, expected_cents, currency,
        status, status_detail, payment_date, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(payment_id) DO UPDATE SET
       status        = excluded.status,
       status_detail = excluded.status_detail,
       last_seen_at  = excluded.last_seen_at,
       occurrences   = payment_incidents.occurrences + 1,
       resolution    = CASE WHEN payment_incidents.status <> excluded.status
                             AND excluded.status IN (${lista}) THEN 'open' ELSE payment_incidents.resolution END,
       last_alert_at = CASE WHEN payment_incidents.status <> excluded.status
                             AND excluded.status IN (${lista}) THEN NULL ELSE payment_incidents.last_alert_at END`
  ).bind(
    String(pagamento.id), motivo, String(pagamento.external_reference || ""), pedido?.id ?? null,
    valorCents, pedido?.amount_cents ?? null, String(pagamento.currency_id || ""),
    String(pagamento.status), String(pagamento.status_detail || ""),
    String(pagamento.date_approved || pagamento.date_created || ""), agora, agora
  ).run();
};

/* Ocorrências abertas que precisam ser (re)avisadas ao responsável. */
export const incidentesParaAlertar = async (env, { lembreteHoras, limite = 20 }) => {
  const { results } = await env.DB.prepare(
    `SELECT payment_id, reason, external_reference, amount_cents, expected_cents, currency, status,
            payment_date, first_seen_at, alert_count
       FROM payment_incidents
      WHERE resolution = 'open' AND status IN (${lista})
        AND (last_alert_at IS NULL OR last_alert_at < ?)
      ORDER BY first_seen_at LIMIT ?`
  ).bind(now() - lembreteHoras * 3600, limite).all();
  return results;
};

export const marcarAlertados = async (env, ids) => {
  if (!ids.length) return;
  await env.DB.prepare(
    `UPDATE payment_incidents SET alert_count = alert_count + 1, last_alert_at = ?
      WHERE resolution = 'open' AND payment_id IN (${ids.map(() => "?").join(",")})`
  ).bind(now(), ...ids).run();
};
