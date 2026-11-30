import catalogoGerado from "./catalogo-gerado.js";

/* Catálogo de venda. A fonte única é data/publicacoes.json (versionada no GitHub); tools/catalogo.mjs
   gera catalogo-gerado.js, embutido no deploy, só com produtos ativos que têm preço e PDF.
   CATALOG_JSON serve SOMENTE aos testes: não é definido no wrangler.toml e, ausente, vale o catálogo gerado.
   Nada é vendável sem preço e arquivo cadastrados. O cliente nunca envia preço: só o identificador (slug). */

export const carregarCatalogo = (env, padrao = catalogoGerado) => {
  let itens;
  if (env.CATALOG_JSON === undefined) {
    itens = padrao;
  } else {
    try {
      itens = JSON.parse(env.CATALOG_JSON || "[]");
    } catch {
      return new Map();
    }
  }
  if (!Array.isArray(itens)) return new Map();
  const mapa = new Map();
  for (const item of itens) {
    const slug = String(item?.slug || "").trim();
    const title = String(item?.title || "").trim();
    const priceCents = Number(item?.priceCents);
    const files = Array.isArray(item?.files)
      ? item.files
          .map((f) => ({ key: String(f?.key || "").trim(), name: String(f?.name || "").trim() }))
          .filter((f) => f.key)
      : [];
    const vendavel = slug && title && Number.isInteger(priceCents) && priceCents >= 100 && files.length > 0;
    if (vendavel) mapa.set(slug, { slug, title, priceCents, files });
  }
  return mapa;
};
