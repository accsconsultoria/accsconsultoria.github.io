/* =========================================================
   IDENTIDADE EDITORIAL — funções compartilhadas
   Página inicial e catálogo usam estas funções para ler o
   cadastro (data/vitrine.json, gerada do catálogo único), montar os cartões e os
   links de contato por e-mail. Para cadastrar uma nova publicação basta
   editar o JSON; nada aqui precisa mudar.
   ========================================================= */
(function (global) {
  "use strict";

  const CONFIG = {
    /* Endereço do backend de checkout (Cloudflare Worker), sem barra no final.
       Enquanto estiver vazio, o botão de compra online não aparece e o site funciona
       somente com o contato por e-mail. Veja CHECKOUT.md. */
    // Backend de checkout (Worker de produção). window.CHECKOUT_API, quando definido, substitui (testes/homologação;
    // "" desliga a compra online). A compra só aparece para produto ativo com preço e PDF no catálogo do Worker.
    checkoutApi: typeof window.CHECKOUT_API === "string" ? window.CHECKOUT_API : "https://checkout.alan-silva58.workers.dev",
    email: "consultoria.accs@gmail.com",
    local: "Brasília — Distrito Federal, Brasil",
    areas: [
      { id: "saude", nome: "Saúde" },
      { id: "administracao-publica", nome: "Administração Pública" },
      { id: "direito", nome: "Direito" },
      { id: "outras", nome: "Outras áreas" }
    ]
  };

  const MENSAGEM_GERAL =
    "Olá! Tenho interesse nas publicações do catálogo. Gostaria de conhecer os valores e as condições de aquisição.";

  const esc = (texto = "") =>
    String(texto)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");

  const semAcento = (texto = "") =>
    String(texto).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  const areaValida = (id) => (CONFIG.areas.some((a) => a.id === id) ? id : "outras");
  const areaNome = (id) => CONFIG.areas.find((a) => a.id === areaValida(id)).nome;

  const numero = (valor) => {
    const n = Number(valor);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const texto = (valor) => String(valor ?? "").trim();
  const lista = (valor) => (Array.isArray(valor) ? valor.map(texto).filter(Boolean) : []);

  /* raiz: caminho até a raiz do site ("" na página inicial, "../" no catálogo) */
  const prefixar = (raiz, caminho) =>
    caminho && !/^(https?:|\/)/.test(caminho) ? `${raiz}${caminho}` : caminho;

  const normalizar = (item, raiz, ordem) => {
    const previa = texto(item.previa);
    return {
      ordem,
      slug: texto(item.slug),
      slugsAnteriores: lista(item.slugsAnteriores),
      nome: texto(item.nome),
      area: areaValida(texto(item.area)),
      tipo: texto(item.tipo),
      concurso: texto(item.concurso),
      cargo: texto(item.cargo),
      banca: texto(item.banca),
      volumes: numero(item.volumes),
      areasConhecimento: numero(item.areasConhecimento),
      modalidade: texto(item.modalidade),
      capitulos: numero(item.capitulos),
      questoes: numero(item.questoes),
      paginas: numero(item.paginas),
      figuras: numero(item.figuras),
      autor: texto(item.autor),
      preco: texto(item.preco),
      descricaoCurta: texto(item.descricaoCurta),
      descricaoCompleta: texto(item.descricaoCompleta),
      apresentacao: lista(item.apresentacao),
      conteudo: lista(item.conteudo),
      sumarioTitulo: texto(item.sumarioTitulo),
      sumario: Array.isArray(item.sumario)
        ? item.sumario
            .map((s) => (typeof s === "string" ? { titulo: texto(s), itens: null } : { titulo: texto(s && s.titulo), itens: numero(s && s.itens) }))
            .filter((s) => s.titulo)
        : [],
      formato: texto(item.formato),
      capa: prefixar(raiz, texto(item.capa)),
      previa: /^previews\/[\w.-]+\.pdf$/i.test(previa) ? `${raiz}${previa}` : ""
    };
  };

  /* Lê o cadastro. Retorna as publicações na ordem do arquivo
     (a última cadastrada é considerada o lançamento mais recente). */
  const carregar = async (raiz) => {
    try {
      // Vitrine GERADA a partir do catálogo único (data/publicacoes.json) por tools/catalogo.mjs:
      // só produtos ativos, só campos públicos e preço formatado a partir de precoCentavos.
      const resposta = await fetch(`${raiz}data/vitrine.json`, { cache: "no-cache" });
      if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
      const dados = await resposta.json();
      if (!Array.isArray(dados && dados.publicacoes)) throw new Error("Estrutura inválida");
      const vistos = new Set();
      const publicacoes = dados.publicacoes
        .filter((item) => item && typeof item === "object")
        .map((item, i) => normalizar(item, raiz, i))
        .filter((p) => p.slug && p.nome && !vistos.has(p.slug) && vistos.add(p.slug));
      return { publicacoes, erro: false };
    } catch (erro) {
      console.warn("Não foi possível carregar as publicações:", erro);
      return { publicacoes: [], erro: true };
    }
  };

  const maisRecentes = (publicacoes) => publicacoes.slice().sort((a, b) => b.ordem - a.ordem);

  const formatoCurto = (p) => (/pdf/i.test(p.formato) ? "Digital · PDF" : "Digital");

  const metadados = (p) =>
    [
      // Na apresentação comercial a unidade é sempre o capítulo.
      p.capitulos || p.volumes ? `${p.capitulos || p.volumes} capítulos` : "",
      p.questoes ? `${p.questoes} questões` : "",
      formatoCurto(p)
    ].filter(Boolean);

  /* Contato por e-mail (o site não usa mais WhatsApp): abre o programa de e-mail com assunto e mensagem prontos. */
  const linkContato = (mensagem = MENSAGEM_GERAL, assunto = "Publicações para concursos públicos") =>
    `mailto:${CONFIG.email}?subject=${encodeURIComponent(assunto)}&body=${encodeURIComponent(mensagem)}`;

  const mensagemPublicacao = (p) =>
    `Olá! Tenho interesse no produto ${p.nome}. Gostaria de conhecer os valores e as condições de aquisição.`;

  const capaHTML = (p, classe = "") =>
    p.capa
      ? `<img src="${esc(p.capa)}" alt="Capa da publicação ${esc(p.nome)}" loading="lazy" ${classe ? `class="${classe}"` : ""}>`
      : `<div class="sem-capa" role="img" aria-label="Capa não cadastrada">Capa em preparação</div>`;

  /* No cartão: concurso na forma curta (antes do travessão) e descrição sem repetir o título */
  const concursoCurto = (p) => String(p.concurso || "").split(" — ")[0];
  const descricaoCartao = (p) => {
    const prefixo = `${p.nome}:`;
    if (!p.descricaoCurta.startsWith(prefixo)) return p.descricaoCurta;
    const resto = p.descricaoCurta.slice(prefixo.length).trim();
    return resto.charAt(0).toUpperCase() + resto.slice(1);
  };

  /* Endereço que abre a página da publicação já no painel de compra (Mercado Pago ou, sem compra
     online, contato por e-mail). linkBase: prefixo da página individual ("catalogo/#/produto/" ou "#/produto/"). */
  const linkCompra = (p, linkBase) => `${linkBase}${encodeURIComponent(p.slug)}?comprar=1`;
  const rotuloCompra = (p) => (p.preco ? "Comprar" : "Consultar");
  /* Selo de parcelamento no botão de compra: só para livro com preço (vendido online pelo Mercado Pago).
     Condição confirmada pelo proprietário: até 12x sem juros na conta Mercado Pago de produção. */
  const parcelamento = (p, raiz = "") =>
    p && p.preco
      ? `<span class="mp-parcelas"><img class="mp-logo" src="${raiz}assets/marcas/mercado-pago-emblema-claro.png" alt="" width="64" height="42" aria-hidden="true"><span>em até 12x sem juros <span class="mp-nome">· Mercado Pago</span></span></span>`
      : "";

  /* Selos de confiança perto da compra. Só fatos do checkout atual: pagamento no Mercado Pago (Checkout Pro),
     Pix ou cartão de crédito em até 12x sem juros, link do PDF por e-mail (vale 7 dias, até 5 downloads) e atendimento por e-mail. */
  const ICONES = {
    cadeado: '<path d="M7 11V8a5 5 0 0 1 10 0v3"/><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M12 15v2"/>',
    cartao: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h3"/>',
    email: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
    conversa: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/>'
  };
  const icone = (n) => `<svg class="selo-icone" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONES[n]}</svg>`;
  const selosConfianca = (raiz = "", variante = "painel") => {
    const itens = [
      ["cadeado", "Pagamento seguro", "Processado pelo Mercado Pago. Os dados do cartão não passam pelo site."],
      ["cartao", "Pix ou cartão", "Cartão de crédito em até 12x sem juros."],
      ["email", "PDF no seu e-mail", "Link enviado após a confirmação. Vale 7 dias, até 5 downloads."],
      ["conversa", "Atendimento", "Dúvidas antes ou depois da compra por e-mail."]
    ];
    if (variante === "linha") {
      return `<ul class="selos selos-linha" aria-label="Garantias da compra">${itens.slice(0, 3).map(([i, t]) => `<li>${icone(i)}<span>${t}</span></li>`).join("")}</ul>`;
    }
    return `<div class="selos-bloco">
      <ul class="selos selos-painel" aria-label="Garantias da compra">${itens.map(([i, t, d]) => `<li>${icone(i)}<span><strong>${t}</strong><small>${d}</small></span></li>`).join("")}</ul>
      <p class="selos-mp"><img src="${raiz}assets/marcas/mercado-pago-claro.png" alt="Mercado Pago" width="46" height="40"><span>Pagamentos processados pelo <strong>Mercado Pago</strong> · Pix e cartão de crédito</span></p>
    </div>`;
  };

  /* Cartão: o título é o link da página (estendido ao cartão inteiro por CSS) e o botão
     de compra é um link separado, para não aninhar links. */
  const cartao = (p, linkBase) => `
    <article class="cartao" data-area="${esc(p.area)}">
      <div class="cartao-capa">${capaHTML(p)}</div>
      <div class="cartao-corpo">
        <span class="cartao-area">${esc(areaNome(p.area))}</span>
        <h3 class="cartao-titulo"><a class="cartao-alvo" href="${esc(linkBase)}${encodeURIComponent(p.slug)}">${esc(p.nome)}</a></h3>
        ${p.concurso || p.cargo ? `<p class="cartao-concurso">${esc([concursoCurto(p), p.cargo].filter(Boolean).join(" · "))}</p>` : ""}
        ${p.banca ? `<p class="cartao-banca">Banca: ${esc(p.banca)}</p>` : ""}
        ${p.descricaoCurta ? `<p class="cartao-descricao">${esc(descricaoCartao(p))}</p>` : ""}
        <div class="cartao-meta">${metadados(p).map((m) => `<span>${esc(m)}</span>`).join("")}</div>
        <div class="cartao-rodape">
          <span class="cartao-preco">${p.preco ? esc(p.preco) : "Consulte o valor"}</span>
          <a class="cartao-cta" href="${esc(linkCompra(p, linkBase))}" aria-label="${esc(`${rotuloCompra(p)}: ${p.nome}`)}">${rotuloCompra(p)}</a>
        </div>
      </div>
    </article>`;

  /* Menu do celular e ano do rodapé */
  const iniciarCabecalho = () => {
    const botao = document.getElementById("menuBotao");
    const nav = document.getElementById("navegacao");
    if (botao && nav) {
      botao.addEventListener("click", () => {
        const aberto = nav.classList.toggle("aberta");
        botao.setAttribute("aria-expanded", String(aberto));
      });
      nav.addEventListener("click", (e) => {
        if (e.target.closest("a")) {
          nav.classList.remove("aberta");
          botao.setAttribute("aria-expanded", "false");
        }
      });
    }
    const ano = document.getElementById("anoAtual");
    if (ano) ano.textContent = String(new Date().getFullYear());
  };

  /* ---------- Compra online (Mercado Pago, via backend de checkout) ---------- */
  let cacheCompra = null;

  /* Tempo limite das chamadas ao backend: sem resposta, a página mostra erro e reativa o botão. */
  const comTempoLimite = (ms) => (typeof AbortSignal !== "undefined" && AbortSignal.timeout ? { signal: AbortSignal.timeout(ms) } : {});

  /* Produtos vendáveis online: só os que têm preço e arquivo cadastrados no backend. */
  const catalogoCompra = async () => {
    if (!CONFIG.checkoutApi) return new Map();
    if (cacheCompra) return cacheCompra;
    try {
      const resposta = await fetch(`${CONFIG.checkoutApi}/api/catalogo`, comTempoLimite(10000));
      if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
      const dados = await resposta.json();
      cacheCompra = new Map((dados.produtos || []).map((p) => [p.slug, p]));
    } catch (erro) {
      console.warn("Compra online indisponível:", erro);
      cacheCompra = new Map();
    }
    return cacheCompra;
  };

  /* Cria o pedido no backend (que define o preço) e leva ao Checkout Pro. */
  const iniciarCompra = async (slug, email) => {
    const resposta = await fetch(`${CONFIG.checkoutApi}/api/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, email }),
      ...comTempoLimite(20000)
    });
    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok || !dados.url) {
      const erro = new Error(dados.erro || `HTTP ${resposta.status}`);
      erro.codigo = dados.erro;
      throw erro;
    }
    return dados.url;
  };

  global.Editorial = {
    CONFIG,
    concursoCurto,
    catalogoCompra,
    iniciarCompra,
    esc,
    semAcento,
    areaNome,
    carregar,
    maisRecentes,
    metadados,
    formatoCurto,
    linkContato,
    mensagemPublicacao,
    capaHTML,
    cartao,
    linkCompra,
    rotuloCompra,
    parcelamento,
    selosConfianca,
    iniciarCabecalho
  };
})(window);
