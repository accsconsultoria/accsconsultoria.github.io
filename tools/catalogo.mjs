#!/usr/bin/env node
/* Catálogo único da loja.

   FONTE (única, versionada):  data/publicacoes.json
   DERIVADOS (gerados, nunca editar à mão):
     data/vitrine.json             → vitrine do site (só produtos ativos, só campos públicos, preço formatado)
     worker/src/catalogo-gerado.js → catálogo de venda do Worker (só ativos com preço e PDF), embutido no deploy

   Uso, na raiz do repositório:
     node tools/catalogo.mjs verificar          valida a fonte e confere se os derivados estão atualizados
     node tools/catalogo.mjs gerar              valida e regrava os derivados
     node tools/catalogo.mjs listar             resumo: situação, preço, PDFs e venda online de cada produto
     node tools/catalogo.mjs centavos "89,90"   converte um valor em reais para centavos inteiros
     node tools/catalogo.mjs pdf <arquivo.pdf>  tamanho e SHA-256 de um PDF local (não copia nem envia o arquivo)

   Só usa módulos nativos do Node. Veja CATALOGO.md. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const FONTE = "data/publicacoes.json";
export const VITRINE = "data/vitrine.json";
export const WORKER = "worker/src/catalogo-gerado.js";

export const AREAS = ["saude", "administracao-publica", "direito", "outras"];
export const PRECO_MIN = 100; // R$ 1,00 — o mesmo mínimo que o Worker aceita
export const PRECO_MAX = 1_000_000; // R$ 10.000,00 — trava contra erro de digitação

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/* Chave do PDF de venda no R2: arquivo solto na raiz, "<slug>.pdf" ou "<slug>-vol-NN.pdf". */
export const chaveValida = (slug, chave) => chave === `${slug}.pdf` || new RegExp(`^${slug}-vol-\\d{2}\\.pdf$`).test(chave);
const HEX64 = /^[a-f0-9]{64}$/;
/* Campos comerciais/privados: existem só na fonte e nunca vão para a vitrine pública. */
const SOMENTE_FONTE = ["ativo", "precoCentavos", "arquivos"];

/* ---------- Preço ---------- */

export const formatarPreco = (centavos) => {
  const reais = String(Math.floor(centavos / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `R$ ${reais},${String(centavos % 100).padStart(2, "0")}`;
};

/* "89,90", "R$ 89,90", "1.234,56", "89.90", "89" ou 89.9 → centavos inteiros. Valores ambíguos são recusados. */
export const reaisParaCentavos = (valor) => {
  let s = String(valor).trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$|^\d+,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else if (!/^\d+(?:\.\d{1,2})?$/.test(s)) throw new Error(`valor em reais inválido ou ambíguo: "${valor}"`);
  const [inteiro, fracao = ""] = s.split(".");
  return Number(inteiro) * 100 + Number(fracao.padEnd(2, "0"));
};

/* ---------- Validação ---------- */

const temPreco = (p) => p.precoCentavos !== undefined && p.precoCentavos !== null;

/* Vendável online = ativo + preço válido + ao menos um PDF. Mesma regra aplicada pelo Worker. */
export const vendavel = (p) =>
  p.ativo === true && Number.isInteger(p.precoCentavos) && p.precoCentavos >= PRECO_MIN &&
  p.precoCentavos <= PRECO_MAX && Array.isArray(p.arquivos) && p.arquivos.length > 0;

export const validar = (fonte, { existe = (caminho) => existsSync(join(RAIZ, caminho)) } = {}) => {
  const erros = [];
  const avisos = [];
  if (!fonte || typeof fonte !== "object" || !Array.isArray(fonte.publicacoes)) {
    return { erros: ['a fonte precisa ter a lista "publicacoes"'], avisos };
  }
  const slugs = new Set();
  const chaves = new Set();

  fonte.publicacoes.forEach((p, i) => {
    const id = p && typeof p.slug === "string" && p.slug ? p.slug : `item ${i + 1}`;
    const erro = (m) => erros.push(`${id}: ${m}`);
    const aviso = (m) => avisos.push(`${id}: ${m}`);
    if (!p || typeof p !== "object" || Array.isArray(p)) return erro("item inválido");

    if (typeof p.slug !== "string" || !SLUG.test(p.slug)) erro("código (slug) ausente ou inválido: use letras minúsculas, números e hífens");
    else if (slugs.has(p.slug)) erro("código (slug) repetido");
    else slugs.add(p.slug);

    if (p.slugsAnteriores !== undefined) {
      if (!Array.isArray(p.slugsAnteriores) || p.slugsAnteriores.some((s) => typeof s !== "string" || !SLUG.test(s) || s === p.slug)) {
        erro('"slugsAnteriores" deve ser uma lista de códigos antigos (minúsculas, números e hífens)');
      } else for (const s of p.slugsAnteriores) { if (slugs.has(s)) erro(`código anterior "${s}" repetido`); else slugs.add(s); }
    }
    if (typeof p.nome !== "string" || !p.nome.trim()) erro("nome comercial (nome) ausente");
    if (!AREAS.includes(p.area)) erro(`categoria (area) inválida: use ${AREAS.join(", ")}`);
    if (typeof p.ativo !== "boolean") erro('situação ausente: "ativo" deve ser true ou false');
    if ("preco" in p) erro('o campo "preco" (texto) não é mais usado: informe "precoCentavos" (inteiro, ex.: 8990 = R$ 89,90)');

    if (temPreco(p) && (!Number.isInteger(p.precoCentavos) || p.precoCentavos < PRECO_MIN || p.precoCentavos > PRECO_MAX)) {
      erro(`"precoCentavos" deve ser inteiro entre ${PRECO_MIN} e ${PRECO_MAX} (ex.: 8990 = R$ 89,90)`);
    }

    const arquivos = p.arquivos === undefined ? [] : p.arquivos;
    if (!Array.isArray(arquivos)) erro('"arquivos" deve ser uma lista');
    else {
      arquivos.forEach((a, j) => {
        const rotulo = `PDF ${j + 1}`;
        if (!a || typeof a !== "object" || Array.isArray(a)) return erro(`${rotulo} inválido`);
        // PDFs ficam soltos na RAIZ do bucket: "<slug>.pdf" ou, em volumes, "<slug>-vol-NN.pdf" (sem pasta).
        if (typeof a.chave !== "string" || !chaveValida(p.slug, a.chave)) {
          erro(`${rotulo}: "chave" no R2 deve ser "${p.slug}.pdf" ou "${p.slug}-vol-NN.pdf" (na raiz do bucket, sem pasta)`);
        } else if (chaves.has(a.chave)) erro(`${rotulo}: a chave "${a.chave}" já é usada por outro PDF`);
        else chaves.add(a.chave);
        if (typeof a.nome !== "string" || !a.nome.trim()) erro(`${rotulo}: "nome" (exibido no e-mail de entrega) ausente`);
        if (a.bytes !== undefined && (!Number.isInteger(a.bytes) || a.bytes <= 0)) erro(`${rotulo}: "bytes" deve ser inteiro positivo`);
        if (a.sha256 !== undefined && !(typeof a.sha256 === "string" && HEX64.test(a.sha256))) {
          erro(`${rotulo}: "sha256" deve ter 64 caracteres hexadecimais minúsculos`);
        }
        if (a.bytes === undefined || a.sha256 === undefined) aviso(`${rotulo}: tamanho e SHA-256 não registrados (integridade do arquivo no R2 não conferível)`);
      });
    }

    if (p.capa !== undefined && p.capa !== "") {
      if (typeof p.capa !== "string" || !/^assets\/capas\/[\w.-]+\.(?:jpe?g|png|webp)$/i.test(p.capa) || !existe(p.capa)) {
        erro(`capa "${p.capa}" inexistente ou fora de assets/capas/`);
      }
    }
    if (p.previa !== undefined && p.previa !== "") {
      if (typeof p.previa !== "string" || !/^previews\/[\w.-]+\.pdf$/i.test(p.previa) || !existe(p.previa)) {
        erro(`prévia "${p.previa}" inexistente ou fora de previews/`);
      }
    }

    if (p.ativo === true) {
      if (typeof p.descricaoCurta !== "string" || !p.descricaoCurta.trim()) erro("produto ativo sem descrição (descricaoCurta)");
      if (!p.capa) aviso("produto ativo sem capa");
      const nPdf = Array.isArray(arquivos) ? arquivos.length : 0;
      if (temPreco(p) && nPdf === 0) aviso("tem preço mas nenhum PDF: não será vendido online");
      if (!temPreco(p) && nPdf > 0) aviso("tem PDF mas não tem preço: não será vendido online");
      if (!existe(`produtos/${p.slug}/index.html`)) aviso("sem página de compartilhamento (rode: python3 tools/gerar_paginas_produto.py)");
    }
  });

  return { erros, avisos };
};

/* ---------- Derivados ---------- */

export const gerarVitrine = (fonte) => ({
  _gerado: `Arquivo GERADO por tools/catalogo.mjs a partir de ${FONTE}. Não edite à mão: edite a fonte e rode "node tools/catalogo.mjs gerar".`,
  publicacoes: fonte.publicacoes
    .filter((p) => p.ativo === true)
    .map((p) => ({
      ...Object.fromEntries(Object.entries(p).filter(([campo]) => !SOMENTE_FONTE.includes(campo))),
      preco: Number.isInteger(p.precoCentavos) ? formatarPreco(p.precoCentavos) : ""
    }))
});

export const gerarWorker = (fonte) =>
  fonte.publicacoes.filter(vendavel).map((p) => ({
    slug: p.slug,
    title: p.nome,
    priceCents: p.precoCentavos,
    files: p.arquivos.map((a) => ({ key: a.chave, name: a.nome }))
  }));

export const textoVitrine = (fonte) => `${JSON.stringify(gerarVitrine(fonte), null, 2)}\n`;

export const textoWorker = (fonte) =>
  "/* GERADO por tools/catalogo.mjs a partir de data/publicacoes.json. NÃO EDITE À MÃO.\n" +
  "   Só produtos ativos, com preço em centavos e ao menos um PDF no R2 privado. Embutido no deploy. */\n" +
  `export default ${JSON.stringify(gerarWorker(fonte), null, 2)};\n`;

export const lerFonte = (raiz = RAIZ) => JSON.parse(readFileSync(join(raiz, FONTE), "utf8"));

/* Derivados que não correspondem à fonte (editados à mão ou não regenerados). */
export const derivadosDesatualizados = (fonte, ler = (caminho) => readFileSync(join(RAIZ, caminho), "utf8")) => {
  const desatualizados = [];
  for (const [caminho, esperado] of [[VITRINE, textoVitrine(fonte)], [WORKER, textoWorker(fonte)]]) {
    let atual = null;
    try { atual = ler(caminho); } catch { /* ausente */ }
    if (atual !== esperado) desatualizados.push(caminho);
  }
  return desatualizados;
};

/* ---------- Linha de comando ---------- */

const resumo = (fonte) =>
  fonte.publicacoes.map((p) => {
    const preco = Number.isInteger(p.precoCentavos) ? formatarPreco(p.precoCentavos) : "sem preço";
    const pdfs = Array.isArray(p.arquivos) ? p.arquivos.length : 0;
    return `${p.slug} | ${p.nome} | ${p.ativo ? "ativo" : "inativo"} | ${preco} | ${pdfs} PDF(s) | ${vendavel(p) ? "VENDE ONLINE" : "não vende online"}`;
  });

const validarOuFalhar = (fonte) => {
  const { erros, avisos } = validar(fonte);
  for (const a of avisos) console.log(`aviso: ${a}`);
  for (const e of erros) console.error(`ERRO: ${e}`);
  return erros.length === 0;
};

export const principal = (args) => {
  const [comando, ...resto] = args;
  try {
    if (comando === "verificar") {
      const fonte = lerFonte();
      if (!validarOuFalhar(fonte)) return 1;
      const velhos = derivadosDesatualizados(fonte);
      for (const v of velhos) console.error(`ERRO: ${v} não corresponde à fonte (rode: node tools/catalogo.mjs gerar)`);
      if (velhos.length) return 1;
      console.log(`OK: ${fonte.publicacoes.length} produto(s); vitrine e catálogo do Worker atualizados.`);
      return 0;
    }
    if (comando === "gerar") {
      const fonte = lerFonte();
      if (!validarOuFalhar(fonte)) return 1;
      writeFileSync(join(RAIZ, VITRINE), textoVitrine(fonte));
      writeFileSync(join(RAIZ, WORKER), textoWorker(fonte));
      console.log(`Gerados: ${VITRINE} e ${WORKER}`);
      for (const linha of resumo(fonte)) console.log(`  ${linha}`);
      return 0;
    }
    if (comando === "listar") {
      for (const linha of resumo(lerFonte())) console.log(linha);
      return 0;
    }
    if (comando === "centavos") {
      console.log(reaisParaCentavos(resto.join(" ")));
      return 0;
    }
    if (comando === "pdf") {
      const caminho = resto[0];
      if (!caminho) throw new Error("informe o caminho do PDF");
      const dados = readFileSync(caminho);
      if (dados.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error(`${caminho} não parece um PDF (assinatura %PDF- ausente)`);
      console.log(JSON.stringify({ bytes: dados.length, sha256: createHash("sha256").update(dados).digest("hex") }));
      return 0;
    }
    console.error("comandos: verificar | gerar | listar | centavos <valor> | pdf <arquivo.pdf>");
    return 2;
  } catch (erro) {
    console.error(`ERRO: ${erro.message}`);
    return 1;
  }
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = principal(process.argv.slice(2));
}
