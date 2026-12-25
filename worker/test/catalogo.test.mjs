/* Etapa 3 — catálogo único: fonte, derivados, administração, validações, trava de PDFs/credenciais e
   integração com o checkout existente (Worker real no Miniflare; Mercado Pago simulado). */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  FONTE, PRECO_MAX, PRECO_MIN, RAIZ, VITRINE, WORKER, derivadosDesatualizados, formatarPreco, gerarVitrine,
  gerarWorker, lerFonte, reaisParaCentavos, textoVitrine, textoWorker, validar, vendavel
} from "../../tools/catalogo.mjs";
import { arquivoDeCredencial, previasDoCatalogo, verificarArquivos } from "../../tools/verificar-repositorio.mjs";
import { carregarCatalogo } from "../src/catalog.js";
import catalogoGerado from "../src/catalogo-gerado.js";
import { SITE, iniciar, postJson, req } from "./helpers.mjs";

const ler = (caminho) => readFileSync(new URL(`../../${caminho}`, import.meta.url), "utf8");
const copia = (valor) => JSON.parse(JSON.stringify(valor));
const tudoExiste = () => true;
const CAPA = "assets/capas/farmaceutico-bioquimico.jpg";

/* Produto completo e vendável, como o Claude cadastraria após receber preço e PDF. */
const novoLivro = (extra = {}) => ({
  slug: "biologo-teste",
  nome: "Livro de Biólogo (teste)",
  area: "saude",
  descricaoCurta: "Descrição de teste.",
  capa: CAPA,
  ativo: true,
  precoCentavos: 7990,
  arquivos: [{ chave: "biologo-teste-vol-01.pdf", nome: "Volume 01", bytes: 1234, sha256: "a".repeat(64) }],
  ...extra
});
const fonteCom = (...itens) => ({ ...copia(lerFonte()), publicacoes: [...copia(lerFonte()).publicacoes, ...itens] });
/* Produtos reais já vendáveis (preço + PDF): entram em qualquer catálogo derivado da fonte real. */
const REAIS = gerarWorker(lerFonte());
const slugsReais = REAIS.map((p) => p.slug);
const erros = (fonte) => validar(fonte, { existe: tudoExiste }).erros;
const avisos = (fonte) => validar(fonte, { existe: tudoExiste }).avisos;

describe("Catálogo único — fonte e derivados", () => {
  test("a fonte real é válida e os derivados versionados correspondem exatamente a ela", () => {
    const fonte = lerFonte();
    assert.deepEqual(validar(fonte).erros, []);
    assert.deepEqual(derivadosDesatualizados(fonte), [], "rode: node tools/catalogo.mjs gerar");
    assert.equal(ler(VITRINE), textoVitrine(fonte));
    assert.equal(ler(WORKER), textoWorker(fonte));
  });

  test("nenhum preço ou PDF foi inventado: preços informados pelo proprietário e PDFs na raiz do bucket", () => {
    const fonte = lerFonte().publicacoes;
    // Informado pelo proprietário: teoria de profissão R$ 299,00; LODF, SUS, Língua Portuguesa e Raciocínio Lógico R$ 99,00.
    const PRECOS = {
      "especialista-ses-fonoaudiologia": 29900, "especialista-ses-farmaceutico-bioquimico-farmacia": 29900, "especialista-ses-farmaceutico-bioquimico-laboratorio": 29900,
      "especialista-ses-medico-veterinario": 29900, "especialista-ses-nutricionista": 29900,
      "especialista-ses-psicologia": 29900, "especialista-ses-assistente-social": 29900,
      "especialista-ses-fisioterapeuta": 29900, "especialista-ses-administrador": 29900,
      "lingua-portuguesa-cebraspe": 9900, "raciocinio-logico-matematico": 9900,
      "lodf-lc-840-2011": 9900, "sus-para-concursos": 9900,
      // Livros de questões: R$ 199,00; Língua Portuguesa e Raciocínio Lógico: R$ 99,00 (informado pelo proprietário).
      "especialista-ses-fonoaudiologia-questoes": 19900, "especialista-ses-farmaceutico-bioquimico-questoes": 19900,
      "especialista-ses-medico-veterinario-questoes": 19900, "especialista-ses-nutricionista-questoes": 19900,
      "especialista-ses-psicologia-questoes": 19900,
      "especialista-ses-fisioterapeuta-questoes": 19900, "especialista-ses-assistente-social-questoes": 19900, // informado pelo proprietário: 299 / 199 / 199
      "lingua-portuguesa-cebraspe-questoes": 9900,
      "raciocinio-logico-matematico-questoes": 9900, "lodf-lc-840-2011-questoes": 19900, "sus-para-concursos-questoes": 19900,
      "direitos-humanos-questoes": null, // série Ravan Leão: preço ainda não informado
      "direitos-humanos": 29900, // Série Ravan Leão: R$ 299,00 informado pelo proprietário; só vende online quando o PDF estiver no R2
      "biomedicina-para-concursos-publicos": 29900, // R$ 299,00 informado pelo proprietário; só vende online quando o PDF estiver no R2
      "conhecimentos-pedagogicos-sedf": 29900, // R$ 299,00 informado pelo proprietário; só vende online quando o PDF estiver no R2
      "magisterio-publico-df": 29900, // R$ 299,00 informado pelo proprietário; só vende online quando o PDF estiver no R2
      "primeiros-socorros": 19900, // R$ 199,00 informado pelo proprietário; PDF enviado ao R2 em 17/12
      "lodf-politicas-mulheres": 19900 // R$ 199,00 informado pelo proprietário; PDF enviado ao R2 em 17/12; substitui LODF e LC 840/2011 (desativado)
    };
    assert.deepEqual(Object.fromEntries(fonte.map((p) => [p.slug, p.precoCentavos])), PRECOS);
    const fono = fonte.find((p) => p.slug === "especialista-ses-fonoaudiologia");
    assert.deepEqual(fono.arquivos, [{
      chave: "especialista-ses-fonoaudiologia.pdf", nome: "Coleção completa",
      bytes: 2672603, sha256: "56738fc9dc25434f3262320d3f71485d0e5aff355a1096031d2c3440e2ea775d"
    }], "PDF de venda da nova edição (17/12; tamanho e SHA-256 conferidos no arquivo do R2 de produção)");
    // Os PDFs estão soltos na raiz do bucket com o nome do slug (lista de objetos do R2 informada pelo proprietário).
    for (const p of fonte.filter((x) => x.arquivos.length)) assert.deepEqual(p.arquivos.map((a) => a.chave), [`${p.slug}.pdf`], p.slug);
    assert.equal(fonte.find((p) => p.slug === "especialista-ses-administrador").arquivos.length, 1, "PDF do Administrador enviado ao R2 em 03/12");
    const farm = fonte.find((p) => p.slug === "especialista-ses-farmaceutico-bioquimico-farmacia");
    assert.deepEqual(farm.slugsAnteriores, ["farmaceutico-bioquimico", "especialista-ses-farmaceutico-bioquimico"], "links antigos do Farmacêutico continuam valendo");
    assert.deepEqual(catalogoGerado.map((p) => p.slug), Object.keys(PRECOS).filter((s) => { const p = fonte.find((x) => x.slug === s); return p.ativo && PRECOS[s] && p.arquivos.length; }), "o Worker vende só o que está ativo e tem preço e PDF");
  });

  test("vitrine: só ativos, na ordem da fonte, sem campos privados e com preço formatado dos centavos", () => {
    const fonte = fonteCom(novoLivro(), novoLivro({ slug: "oculto-teste", ativo: false, arquivos: [] }));
    const vitrine = gerarVitrine(fonte);
    assert.deepEqual(vitrine.publicacoes.map((p) => p.slug), fonte.publicacoes.filter((p) => p.ativo).map((p) => p.slug));
    for (const p of vitrine.publicacoes) {
      for (const privado of ["ativo", "precoCentavos", "arquivos"]) assert.ok(!(privado in p), `${p.slug}: ${privado} não pode ir à vitrine`);
    }
    assert.equal(vitrine.publicacoes.find((p) => p.slug === "biologo-teste").preco, "R$ 79,90");
    assert.ok(!JSON.stringify(vitrine).includes("vol-01.pdf"), "a vitrine pública não revela chaves do R2");
    assert.match(vitrine._gerado, /GERADO/);
  });

  test("Worker: só ativos com preço e PDF, no formato que o checkout existente já aceita", () => {
    const fonte = fonteCom(novoLivro(), novoLivro({ slug: "sem-pdf-teste", arquivos: [] }), novoLivro({ slug: "sem-preco-teste", precoCentavos: null, arquivos: [{ chave: "sem-preco-teste.pdf", nome: "A" }] }));
    const gerado = gerarWorker(fonte);
    assert.deepEqual(gerado, [...REAIS, { slug: "biologo-teste", title: "Livro de Biólogo (teste)", priceCents: 7990, files: [{ key: "biologo-teste-vol-01.pdf", name: "Volume 01" }] }]);
    const mapa = carregarCatalogo({ CATALOG_JSON: JSON.stringify(gerado) });
    assert.deepEqual([...mapa.keys()], [...slugsReais, "biologo-teste"], "o catalog.js aceita o derivado sem descartar nada");
  });

  test("catalog.js usa o catálogo gerado quando CATALOG_JSON não existe (produção)", () => {
    assert.deepEqual([...carregarCatalogo({}).values()], catalogoGerado);
    // Com um catálogo gerado que inclui também um produto de teste:
    const gerado = gerarWorker(fonteCom(novoLivro()));
    assert.deepEqual([...carregarCatalogo({}, gerado).keys()], [...slugsReais, "biologo-teste"], "sem CATALOG_JSON vale o catálogo gerado");
    assert.equal(carregarCatalogo({}, gerado).get("biologo-teste").priceCents, 7990);
    assert.equal(carregarCatalogo({ CATALOG_JSON: "[]" }, gerado).size, 0, "CATALOG_JSON (testes) tem precedência");
    assert.equal(carregarCatalogo({ CATALOG_JSON: "[]" }).size, 0, "CATALOG_JSON continua servindo aos testes");
    assert.ok(!/^\s*CATALOG_JSON\s*=/m.test(ler("worker/wrangler.toml")), "nenhum catálogo paralelo no wrangler.toml");
  });

  test("o site lê a vitrine gerada, nunca a fonte com campos privados", () => {
    for (const arquivo of ["assets/editorial.js", "index.html"]) {
      const texto = ler(arquivo);
      assert.match(texto, /data\/vitrine\.json/, arquivo);
      assert.ok(!/fetch\([^)]*publicacoes\.json/.test(texto), `${arquivo} não pode ler a fonte`);
    }
  });

  test("páginas de compartilhamento: geradas para TODOS os produtos (inclusive inativos), só com campos públicos", () => {
    const py = ler("tools/gerar_paginas_produto.py");
    assert.match(py, /"data\/publicacoes\.json"\)\.read_text/, "lê a fonte com todos os produtos");
    assert.ok(!/ativo/.test(py.replace(/^\s*#.*$/gm, "").replace(/"""[\s\S]*?"""/, "")), "não filtra por situação");
    assert.ok(!/precoCentavos|arquivos|chave/.test(py), "não usa campos privados");
    for (const p of lerFonte().publicacoes) assert.match(ler(`produtos/${p.slug}/index.html`), /og:title/, p.slug);
  });

  test("derivado editado à mão ou ausente é detectado", () => {
    const fonte = lerFonte();
    const original = (c) => ler(c);
    assert.deepEqual(derivadosDesatualizados(fonte, (c) => (c === VITRINE ? original(c).replace("Fonoaudiologia", "Fono") : original(c))), [VITRINE]);
    assert.deepEqual(derivadosDesatualizados(fonte, (c) => (c === WORKER ? "export default [];" : original(c))), [WORKER]);
    assert.deepEqual(derivadosDesatualizados(fonte, () => { throw new Error("ausente"); }), [VITRINE, WORKER]);
  });
});

describe("Administração por conversa — cadastro, preço e situação", () => {
  test("cadastro de produto: aparece na vitrine e só passa a vender online com preço e PDF", () => {
    const semNada = fonteCom(novoLivro({ precoCentavos: null, arquivos: [] }));
    assert.deepEqual(erros(semNada), []);
    assert.ok(gerarVitrine(semNada).publicacoes.some((p) => p.slug === "biologo-teste"), "na vitrine (solicitação por e-mail)");
    assert.deepEqual(gerarWorker(semNada).map((p) => p.slug), slugsReais, "sem preço e PDF o novo produto não é vendável (só os reais já vendáveis)");

    const completo = fonteCom(novoLivro());
    assert.deepEqual(erros(completo), []);
    assert.deepEqual(gerarWorker(completo).map((p) => p.slug), [...slugsReais, "biologo-teste"]);
  });

  test("alteração de preço: vitrine e Worker mudam juntos e nunca divergem", () => {
    for (const centavos of [100, 6990, 8990, 123456, PRECO_MAX]) {
      const fonte = fonteCom(novoLivro({ precoCentavos: centavos }));
      assert.deepEqual(erros(fonte), []);
      const vitrine = gerarVitrine(fonte).publicacoes.find((p) => p.slug === "biologo-teste");
      const worker = gerarWorker(fonte).find((p) => p.slug === "biologo-teste");
      assert.equal(worker.priceCents, centavos);
      assert.equal(vitrine.preco, formatarPreco(worker.priceCents), "o preço exibido é o mesmo que o servidor cobra");
    }
  });

  test("desativar oculta da vitrine e da venda sem apagar dados; reativar restaura tudo", () => {
    const ativo = novoLivro();
    const inativo = { ...copia(ativo), ativo: false };
    const fonte = fonteCom(inativo);
    assert.deepEqual(erros(fonte), []);
    assert.ok(!gerarVitrine(fonte).publicacoes.some((p) => p.slug === ativo.slug));
    assert.ok(!gerarWorker(fonte).some((p) => p.slug === ativo.slug));
    assert.deepEqual({ ...inativo, ativo: true }, ativo, "preço, PDFs e textos preservados na fonte");
    assert.ok(gerarWorker(fonteCom({ ...inativo, ativo: true })).some((p) => p.slug === ativo.slug), "reativado volta a vender");
  });

  test("conversão de reais para centavos e formatação", () => {
    for (const [entrada, esperado] of [["89,90", 8990], ["R$ 89,90", 8990], ["R$89,9", 8990], ["89.90", 8990], ["89", 8900], [79.9, 7990], ["1.234,56", 123456], ["0,99", 99]]) {
      assert.equal(reaisParaCentavos(entrada), esperado, String(entrada));
    }
    for (const invalido of ["1.234", "89,999", "abc", "", "-10", "89,90,1"]) assert.throws(() => reaisParaCentavos(invalido), undefined, invalido);
    assert.equal(formatarPreco(8990), "R$ 89,90");
    assert.equal(formatarPreco(100), "R$ 1,00");
    assert.equal(formatarPreco(123456), "R$ 1.234,56");
    assert.equal(formatarPreco(100000000), "R$ 1.000.000,00");
  });
});

describe("Validações do catálogo", () => {
  const casos = [
    ["código inválido", { slug: "Livro Novo" }, /slug/],
    ["preço com casas decimais", { precoCentavos: 89.9 }, /precoCentavos/],
    ["preço como texto", { precoCentavos: "8990" }, /precoCentavos/],
    ["preço abaixo do mínimo", { precoCentavos: PRECO_MIN - 1 }, /precoCentavos/],
    ["preço acima do máximo", { precoCentavos: PRECO_MAX + 1 }, /precoCentavos/],
    ["preço zero", { precoCentavos: 0 }, /precoCentavos/],
    ["campo antigo de preço em texto", { preco: "R$ 89,90" }, /"preco"/],
    ["situação ausente", { ativo: undefined }, /ativo/],
    ["situação como texto", { ativo: "sim" }, /ativo/],
    ["sem nome comercial", { nome: " " }, /nome/],
    ["categoria inválida", { area: "medicina" }, /area/],
    ["ativo sem descrição", { descricaoCurta: "" }, /descri/],
    ["arquivos não é lista", { arquivos: "volume-01.pdf" }, /lista/],
    ["PDF de outro produto", { arquivos: [{ chave: "outro-livro.pdf", nome: "V1" }] }, /chave/],
    ["PDF em pasta (formato antigo)", { arquivos: [{ chave: "biologo-teste/biologo-teste.pdf", nome: "V1" }] }, /raiz/],
    ["PDF solto com outro nome", { arquivos: [{ chave: "volume-01.pdf", nome: "V1" }] }, /chave/],
    ["volume sem dois dígitos", { arquivos: [{ chave: "biologo-teste-vol-1.pdf", nome: "V1" }] }, /vol-NN/],
    ["arquivo que não é PDF", { arquivos: [{ chave: "biologo-teste.docx", nome: "V1" }] }, /chave/],
    ["PDF sem nome", { arquivos: [{ chave: "biologo-teste.pdf", nome: "" }] }, /nome/],
    ["SHA-256 inválido", { arquivos: [{ chave: "biologo-teste.pdf", nome: "V1", bytes: 10, sha256: "XYZ" }] }, /sha256/],
    ["tamanho inválido", { arquivos: [{ chave: "biologo-teste.pdf", nome: "V1", bytes: -1, sha256: "b".repeat(64) }] }, /bytes/],
    ["mesma chave duas vezes", { arquivos: [{ chave: "biologo-teste.pdf", nome: "V1" }, { chave: "biologo-teste.pdf", nome: "V2" }] }, /já é usada/],
    ["capa fora de assets/capas", { capa: "capa.jpg" }, /capa/],
    ["prévia fora de previews", { previa: "volume-01.pdf" }, /prévia/]
  ];
  for (const [nome, alteracao, esperado] of casos) {
    test(`erro: ${nome}`, () => {
      const item = { ...novoLivro(), ...alteracao };
      for (const [k, v] of Object.entries(alteracao)) if (v === undefined) delete item[k];
      const lista = erros(fonteCom(item));
      assert.ok(lista.some((e) => esperado.test(e)), `esperava erro ${esperado} em: ${JSON.stringify(lista)}`);
    });
  }

  test("erro: código repetido e capa inexistente no repositório", () => {
    assert.ok(erros(fonteCom(novoLivro(), novoLivro({ nome: "Outro" }))).some((e) => /repetido/.test(e)));
    assert.ok(validar(fonteCom(novoLivro({ capa: "assets/capas/nao-existe.jpg" }))).erros.some((e) => /capa/.test(e)));
  });

  test("avisos: preço sem PDF, PDF sem preço, PDF sem integridade registrada, produto sem capa", () => {
    assert.ok(avisos(fonteCom(novoLivro({ arquivos: [] }))).some((a) => /nenhum PDF/.test(a)));
    assert.ok(avisos(fonteCom(novoLivro({ precoCentavos: null }))).some((a) => /não tem preço/.test(a)));
    assert.ok(avisos(fonteCom(novoLivro({ arquivos: [{ chave: "biologo-teste.pdf", nome: "V1" }] }))).some((a) => /SHA-256/.test(a)));
    assert.ok(avisos(fonteCom(novoLivro({ capa: "" }))).some((a) => /sem capa/.test(a)));
  });

  test("fonte sem a lista de publicações é recusada", () => {
    assert.ok(validar({}).erros.length > 0);
    assert.ok(validar(null).erros.length > 0);
  });
});

describe("Trava: PDFs de venda e credenciais fora do Git", () => {
  // Valores falsos montados em partes, para que nem este arquivo contenha algo com aparência de credencial.
  const tokenMp = ["APP", "USR"].join("_") + "-1234567890-123456-" + "a".repeat(32) + "-1234567";
  const chaveResend = "re" + "_" + "abcdefgh" + "_" + "x".repeat(20);
  const chavePrivada = "-----BEGIN " + "PRIVATE KEY-----\nMIIE...";
  const atribuicao = "MP_WEBHOOK_SECRET" + ' = "' + "z".repeat(24) + '"';
  const conteudo = { "a.js": `const t = "${tokenMp}";`, "b.md": `chave ${chaveResend}`, "c.txt": chavePrivada, "d.toml": atribuicao, "ok.js": "const ambiente = { MP_ACCESS_TOKEN: TOKEN_MP };" };
  const lerFalso = (c) => conteudo[c] ?? "texto comum";

  test("PDF fora de previews/ é bloqueado; prévia só passa se estiver citada no catálogo", () => {
    const problemas = verificarArquivos(["livro.pdf", "worker/volume-01.pdf", "previews/autorizada.pdf", "previews/solta.pdf"], { ler: lerFalso, previas: new Set(["previews/autorizada.pdf"]) });
    assert.equal(problemas.length, 3, JSON.stringify(problemas));
    for (const c of ["livro.pdf", "worker/volume-01.pdf"]) {
      assert.ok(problemas.some((p) => p.startsWith(`${c}:`) && /fora de previews/.test(p)), `${c}: bloqueado pelo motivo certo (PDF de venda)`);
    }
    assert.ok(problemas.some((p) => p.startsWith("previews/solta.pdf")));
    assert.ok(!problemas.some((p) => p.startsWith("previews/autorizada.pdf")));
  });

  test("arquivos de credenciais são bloqueados; modelos (.example) são aceitos", () => {
    for (const c of [".env", ".env.production", "worker/.dev.vars", ".envrc", "chave.pem", "certificado.p12", "credentials-cloudflare.json"]) assert.ok(arquivoDeCredencial(c), c);
    for (const c of [".env.example", "worker/.env.sample", "docs/env.md", "index.html"]) assert.ok(!arquivoDeCredencial(c), c);
  });

  test("conteúdo com aparência de credencial é bloqueado; nomes de variáveis sem valor passam", () => {
    const problemas = verificarArquivos(["a.js", "b.md", "c.txt", "d.toml", "ok.js", "comum.md"], { ler: lerFalso });
    assert.deepEqual(problemas.map((p) => p.split(":")[0]).sort(), ["a.js", "b.md", "c.txt", "d.toml"]);
  });

  test("prévias autorizadas vêm do campo previa do catálogo", () => {
    assert.deepEqual([...previasDoCatalogo(JSON.stringify({ publicacoes: [{ previa: "previews/a.pdf" }, { previa: "" }, {}] }))], ["previews/a.pdf"]);
    assert.equal(previasDoCatalogo("isto não é json").size, 0);
  });

  test("o repositório atual passa na trava (versionados e novos não ignorados)", () => {
    const saida = execFileSync("node", ["tools/verificar-repositorio.mjs"], { cwd: RAIZ, encoding: "utf8" });
    assert.match(saida, /^OK: \d+ arquivo/);
  });

  test(".gitignore ignora PDFs e credenciais, exceto prévias e modelos", () => {
    const ignorado = (c) => { try { execFileSync("git", ["check-ignore", "-q", "--no-index", c], { cwd: RAIZ }); return true; } catch { return false; } };
    for (const c of ["livro.pdf", "data/volume-01.pdf", "worker/entrega/v1.pdf", ".env", ".env.local", "worker/.dev.vars", "chave.pem"]) assert.ok(ignorado(c), `deveria ignorar ${c}`);
    for (const c of ["previews/autorizada.pdf", ".env.example", "data/publicacoes.json"]) assert.ok(!ignorado(c), `não deveria ignorar ${c}`);
  });

  test("pre-commit e verificação do GitHub executam as duas travas, sem segredos e sem deploy", () => {
    const hook = ler(".githooks/pre-commit");
    assert.match(hook, /verificar-repositorio\.mjs --staged/);
    assert.match(hook, /catalogo\.mjs verificar/);
    const ci = ler(".github/workflows/verificar-catalogo.yml");
    assert.match(ci, /permissions:\s*\n\s*contents: read/);
    assert.match(ci, /verificar-repositorio\.mjs/);
    assert.match(ci, /catalogo\.mjs verificar/);
    assert.ok(!/secrets\.|wrangler|deploy:|pages-build/i.test(ci.replace(/^#.*$/gm, "")), "a verificação não usa segredos nem publica");
  });
});

describe("Integração com o checkout existente (Worker real; Mercado Pago simulado)", () => {
  const comCatalogo = (fonte) => iniciar({ CATALOG_JSON: JSON.stringify(gerarWorker(fonte)) });

  test("produto cadastrado é listado e vendido pelo preço do catálogo; o preço do navegador é ignorado", async () => {
    const ctx = await comCatalogo(fonteCom(novoLivro({ precoCentavos: 8990 })));
    try {
      const lista = await (await req(ctx.mf, "/api/catalogo", { headers: { Origin: SITE } })).json();
      assert.deepEqual(lista.produtos.map((p) => [p.slug, p.priceCents]), [...REAIS.map((p) => [p.slug, p.priceCents]), ["biologo-teste", 8990]]);
      const r = await postJson(ctx.mf, "/api/checkout", { slug: "biologo-teste", email: "comprador@exemplo.com", priceCents: 1, price: 0.01 });
      assert.equal(r.status, 200);
      assert.equal(ctx.mock.preferencias.at(-1).corpo.items[0].unit_price, 89.9);
      assert.equal(ctx.mock.preferencias.at(-1).corpo.items[0].title, "Livro de Biólogo (teste)");
    } finally { await ctx.mf.dispose(); }
  });

  test("alteração de preço chega ao checkout", async () => {
    const ctx = await comCatalogo(fonteCom(novoLivro({ precoCentavos: 6990 })));
    try {
      await postJson(ctx.mf, "/api/checkout", { slug: "biologo-teste", email: "comprador@exemplo.com" });
      assert.equal(ctx.mock.preferencias.at(-1).corpo.items[0].unit_price, 69.9);
    } finally { await ctx.mf.dispose(); }
  });

  test("produto desativado ou sem PDF não pode ser comprado e não cria pedido", async () => {
    const fonte = fonteCom(novoLivro({ ativo: false }), novoLivro({ slug: "sem-pdf-teste", arquivos: [] }));
    const ctx = await comCatalogo(fonte);
    try {
      for (const slug of ["biologo-teste", "sem-pdf-teste"]) {
        const r = await postJson(ctx.mf, "/api/checkout", { slug, email: "comprador@exemplo.com" });
        assert.equal(r.status, 404, slug);
        assert.equal((await r.json()).erro, "produto_indisponivel");
      }
      assert.equal(ctx.mock.preferencias.length, 0, "nenhuma preferência criada");
      assert.equal((await ctx.db.prepare("SELECT COUNT(*) AS n FROM orders").first()).n, 0, "nenhum pedido criado");
    } finally { await ctx.mf.dispose(); }
  });
});

test("a fonte do catálogo é o arquivo documentado", () => {
  assert.equal(FONTE, "data/publicacoes.json");
  assert.match(ler(FONTE), /"_comoCadastrar"/);
});
