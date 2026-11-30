/* =========================================================
   LEITOR DE PRÉVIA — livro aberto com virada de página
   Usa o PDF.js (já carregado pela página) para desenhar as páginas da
   prévia em canvas. No computador mostra duas páginas como um livro
   (a capa sozinha, depois pares) e vira a folha em 3D; em tela estreita
   mostra uma página por vez. Miniaturas, controle deslizante, zoom, tela
   cheia, teclado e arraste/toque. Com "reduzir movimento" não anima.
   ========================================================= */

const ZOOMS = [1, 1.5, 2, 3];
const LIMITE_CACHE = 28;

export async function criarLeitor(raiz, { pdfjs, url, reduzir = false, aoMudar = () => {} } = {}) {
  const q = (s) => raiz.querySelector(s);
  const palco = q(".leitor-palco"), livro = q(".leitor-livro");
  const pgEsq = q(".pg-esq"), pgDir = q(".pg-dir");
  const btnAnt = q(".leitor-ant"), btnProx = q(".leitor-prox");
  const slider = q(".leitor-slider"), contador = q(".leitor-contador");
  const btnMenos = q(".leitor-menos"), btnMais = q(".leitor-mais"), rotuloZoom = q(".leitor-zoom");
  const btnTela = q(".leitor-tela"), trilho = q(".leitor-miniaturas");
  const escuta = [];
  const ouvir = (alvo, ev, fn, op) => { alvo.addEventListener(ev, fn, op); escuta.push([alvo, ev, fn, op]); };
  let destruido = false;

  const doc = await pdfjs.getDocument(url).promise;
  const total = doc.numPages;
  const pagina1 = await doc.getPage(1);
  const vp1 = pagina1.getViewport({ scale: 1 });
  const proporcao = vp1.width / vp1.height;

  /* ---------- estado ---------- */
  let modo = "livro";            // "livro" (duas páginas) ou "pagina" (uma por vez)
  let spreads = [];
  let idx = 0, zoom = 1, virando = false, pw = 300, ph = 430;
  const rolagem = { x: 0, y: 0 };

  const montarSpreads = () => {
    if (modo === "pagina") return Array.from({ length: total }, (_, i) => ({ esq: null, dir: i + 1 }));
    const lista = [{ esq: null, dir: 1 }];                      // capa sozinha, à direita
    for (let n = 2; n <= total; n += 2) lista.push(n + 1 <= total ? { esq: n, dir: n + 1 } : { esq: n, dir: null });
    return lista;
  };
  const spreadDaPagina = (n) => Math.max(0, spreads.findIndex((s) => s.esq === n || s.dir === n));

  /* ---------- renderização com cache ---------- */
  const cache = new Map();       // chave -> Promise<HTMLCanvasElement>
  let fila = Promise.resolve();
  const dpr = () => {
    const pequena = Math.min(screen.width, screen.height) < 820;
    const fator = pequena ? Math.min(1, Math.min(screen.width, screen.height) / innerWidth) : 1;
    return Math.min(Math.max((devicePixelRatio || 1) * fator, 1), 2);
  };
  const renderizar = (n, larguraCss) => {
    const w = Math.max(40, Math.round(larguraCss));
    const chave = `${n}@${w}`;
    if (cache.has(chave)) { const p = cache.get(chave); cache.delete(chave); cache.set(chave, p); return p; }
    const promessa = (fila = fila.then(async () => {
      if (destruido) return null;
      const pg = await doc.getPage(n);
      const base = pg.getViewport({ scale: 1 });
      const escala = (w / base.width) * dpr();
      const vp = pg.getViewport({ scale: escala });
      const c = document.createElement("canvas");
      c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      await pg.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
      return c;
    }).catch((erro) => { console.warn("Falha ao desenhar a página", n, erro); return null; }));
    cache.set(chave, promessa);
    while (cache.size > LIMITE_CACHE) cache.delete(cache.keys().next().value);
    return promessa;
  };
  const pintar = async (slot, n, larguraCss = pw) => {
    const cv = slot.querySelector("canvas");
    if (!n) { cv.width = cv.height = 0; slot.classList.add("vazia"); slot.removeAttribute("data-pagina"); cv.removeAttribute("aria-label"); return; }
    slot.classList.remove("vazia");
    slot.dataset.pagina = String(n);
    cv.setAttribute("aria-label", `Página ${n} de ${total} da prévia`);
    const src = await renderizar(n, larguraCss);
    if (!src || destruido || slot.dataset.pagina !== String(n)) return;
    cv.width = src.width; cv.height = src.height;
    cv.getContext("2d").drawImage(src, 0, 0);
  };
  const copia = async (n, larguraCss = pw) => {
    const c = document.createElement("canvas");
    if (!n) return c;
    const src = await renderizar(n, larguraCss);
    if (src) { c.width = src.width; c.height = src.height; c.getContext("2d").drawImage(src, 0, 0); }
    return c;
  };
  const prever = (i) => {      // aquece as páginas vizinhas
    for (const j of [i + 1, i - 1, i + 2]) {
      const s = spreads[j];
      if (s) [s.esq, s.dir].forEach((n) => n && renderizar(n, pw));
    }
  };

  /* ---------- layout ---------- */
  const medir = () => {
    const larguraPalco = Math.max(280, palco.clientWidth - (modo === "livro" ? 150 : 90));
    const alturaMax = Math.min(window.innerHeight * 0.8, 860);
    const colunas = modo === "livro" ? 2 : 1;
    const base = Math.min(alturaMax, larguraPalco / colunas / proporcao);
    ph = base * zoom; pw = ph * proporcao;
    raiz.style.setProperty("--pw", `${pw}px`);
    raiz.style.setProperty("--ph", `${ph}px`);
    livro.dataset.modo = modo;
    palco.classList.toggle("com-zoom", zoom > 1);
  };

  const rotuloPaginas = (s) => {
    const ns = [s.esq, s.dir].filter(Boolean);
    const fmt = (n) => String(n).padStart(2, "0");
    if (ns.length === 1 && ns[0] === 1) return `Capa / ${fmt(total)}`;
    return `${ns.map(fmt).join("–")} / ${fmt(total)}`;
  };
  const lado = (s) => (!s.esq && s.dir ? "dir" : s.esq && !s.dir ? "esq" : "ambos");

  const atualizarInterface = () => {
    const s = spreads[idx];
    contador.textContent = rotuloPaginas(s);
    slider.max = String(spreads.length); slider.value = String(idx + 1);
    slider.style.setProperty("--p", spreads.length > 1 ? `${(idx / (spreads.length - 1)) * 100}%` : "100%");
    btnAnt.disabled = idx <= 0; btnProx.disabled = idx >= spreads.length - 1;
    livro.dataset.lado = modo === "livro" ? lado(s) : "ambos";
    rotuloZoom.textContent = `${Math.round(zoom * 100)}%`;
    btnMenos.disabled = zoom <= ZOOMS[0]; btnMais.disabled = zoom >= ZOOMS[ZOOMS.length - 1];
    trilho.querySelectorAll("button").forEach((b) => {
      const n = Number(b.dataset.n);
      const atual = n === s.esq || n === s.dir;
      b.setAttribute("aria-current", atual ? "true" : "false");
      if (atual && b.dataset.visto !== "1") {          // centraliza só a faixa de miniaturas (nunca rola a página)
        b.dataset.visto = "1";
        trilho.scrollTo({ left: b.offsetLeft - (trilho.clientWidth - b.offsetWidth) / 2, behavior: reduzir ? "auto" : "smooth" });
      }
      if (!atual) b.dataset.visto = "0";
    });
    aoMudar({ idx, total, spread: s, fim: idx >= spreads.length - 1, paginas: [s.esq, s.dir].filter(Boolean) });
  };

  const mostrarSpread = async (i, { suave = true } = {}) => {
    idx = Math.max(0, Math.min(spreads.length - 1, i));
    const s = spreads[idx];
    atualizarInterface();
    if (suave && !reduzir) { palco.classList.add("troca"); }
    await Promise.all([pintar(pgEsq, s.esq), pintar(pgDir, s.dir)]);
    palco.classList.remove("troca");
    rolagem.x = rolagem.y = 0; palco.scrollTo?.({ left: (palco.scrollWidth - palco.clientWidth) / 2, top: 0 });
    prever(idx);
  };

  /* ---------- virada de página ---------- */
  const virar = async (dir) => {
    const alvo = idx + dir;
    if (virando || destruido || alvo < 0 || alvo >= spreads.length) return;
    const atual = spreads[idx], novo = spreads[alvo];
    if (reduzir || modo === "pagina" || zoom > 1) { return mostrarSpread(alvo, { suave: true }); }
    virando = true;
    const frente = dir > 0 ? atual.dir : atual.esq;     // face que sai
    const verso = dir > 0 ? novo.esq : novo.dir;        // face que aparece
    const [cFrente, cVerso] = await Promise.all([copia(frente), copia(verso)]);
    if (destruido) return;
    // por baixo da folha: a página nova do lado de onde a folha sai
    await pintar(dir > 0 ? pgDir : pgEsq, dir > 0 ? novo.dir : novo.esq);
    const folha = document.createElement("div");
    folha.className = `folha ${dir > 0 ? "avanca" : "volta"}`;
    folha.innerHTML = '<div class="face frente"></div><div class="face verso"></div><i class="sombra-folha"></i>';
    folha.querySelector(".frente").append(cFrente); folha.querySelector(".verso").append(cVerso);
    cFrente.setAttribute("aria-hidden", "true"); cVerso.setAttribute("aria-hidden", "true");
    livro.append(folha);
    idx = alvo; atualizarInterface();                    // contador, botões e deslocamento do livro mudam já
    void folha.offsetWidth;
    folha.classList.add("virando");
    await new Promise((ok) => { let feito = false; const fim = () => { if (!feito) { feito = true; ok(); } }; folha.addEventListener("transitionend", (e) => { if (e.target === folha) fim(); }); setTimeout(fim, 1100); });
    await pintar(dir > 0 ? pgEsq : pgDir, dir > 0 ? novo.esq : novo.dir);
    folha.remove();
    virando = false;
    prever(idx);
  };

  /* ---------- miniaturas ---------- */
  const construirMiniaturas = () => {
    trilho.textContent = "";
    for (let n = 1; n <= total; n++) {
      const b = document.createElement("button");
      b.type = "button"; b.dataset.n = String(n);
      b.setAttribute("aria-label", n === 1 ? "Ir para a capa" : `Ir para a página ${n}`);
      b.innerHTML = '<canvas aria-hidden="true"></canvas><span></span>';
      b.querySelector("span").textContent = String(n);
      b.addEventListener("click", () => mostrarSpread(spreadDaPagina(n)));
      trilho.append(b);
    }
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((es) => es.forEach(async (e) => {
        if (!e.isIntersecting) return;
        io.unobserve(e.target);
        const b = e.target, n = Number(b.dataset.n);
        const src = await renderizar(n, 84);
        if (!src || destruido) return;
        const cv = b.querySelector("canvas"); cv.width = src.width; cv.height = src.height; cv.getContext("2d").drawImage(src, 0, 0);
      }), { root: trilho, rootMargin: "0px 240px" });
      trilho.querySelectorAll("button").forEach((b) => io.observe(b));
      escuta.push([{ removeEventListener: () => io.disconnect() }, "", () => {}]);
    }
  };

  /* ---------- entradas do usuário ---------- */
  btnAnt.addEventListener("click", () => virar(-1));
  btnProx.addEventListener("click", () => virar(1));
  slider.addEventListener("input", () => mostrarSpread(Number(slider.value) - 1));
  const mudarZoom = async (delta) => {
    const i = Math.max(0, Math.min(ZOOMS.length - 1, ZOOMS.indexOf(zoom) + delta));
    if (ZOOMS[i] === zoom) return;
    zoom = ZOOMS[i]; medir(); await mostrarSpread(idx, { suave: false });
  };
  btnMenos.addEventListener("click", () => mudarZoom(-1));
  btnMais.addEventListener("click", () => mudarZoom(1));
  btnTela.addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else raiz.requestFullscreen?.().catch(() => {});
  });
  if (!document.fullscreenEnabled) btnTela.hidden = true;
  ouvir(document, "fullscreenchange", () => { raiz.classList.toggle("tela-cheia", document.fullscreenElement === raiz); setTimeout(() => { medir(); mostrarSpread(idx, { suave: false }); }, 80); });

  ouvir(window, "keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target.closest?.("input,textarea,select")) return;
    const k = e.key;
    if (k === "ArrowRight" || k === "PageDown") { e.preventDefault(); virar(1); }
    else if (k === "ArrowLeft" || k === "PageUp") { e.preventDefault(); virar(-1); }
    else if (k === "Home") { e.preventDefault(); mostrarSpread(0); }
    else if (k === "End") { e.preventDefault(); mostrarSpread(spreads.length - 1); }
    else if (k === "+" || k === "=") { e.preventDefault(); mudarZoom(1); }
    else if (k === "-" || k === "_") { e.preventDefault(); mudarZoom(-1); }
    else if (k === "f" || k === "F") { e.preventDefault(); btnTela.click(); }
  });

  // clique na metade da página vira a folha; arrastar também (mouse e toque)
  let toque = null;
  ouvir(palco, "pointerdown", (e) => { if (e.target.closest("button,input,a")) return; toque = { x: e.clientX, y: e.clientY, t: performance.now(), mouse: e.pointerType === "mouse" }; });
  ouvir(window, "pointerup", (e) => {
    if (!toque) return;
    const { x, y } = toque; toque = null;
    const dx = e.clientX - x, dy = e.clientY - y;
    if (zoom > 1) return;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) { virar(dx < 0 ? 1 : -1); return; }
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
      const r = livro.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
      virar(e.clientX > r.left + r.width / 2 ? 1 : -1);
    }
  });
  ouvir(window, "pointercancel", () => { toque = null; });

  let temporizador = 0;
  const reajustar = () => {
    clearTimeout(temporizador);
    temporizador = setTimeout(async () => {
      const novoModo = palco.clientWidth < 900 ? "pagina" : "livro";
      if (novoModo !== modo) {
        const n = spreads[idx].dir || spreads[idx].esq;
        modo = novoModo; spreads = montarSpreads(); idx = spreadDaPagina(n);
      }
      medir(); await mostrarSpread(idx, { suave: false });
    }, 160);
  };
  ouvir(window, "resize", reajustar);

  /* ---------- início ---------- */
  modo = palco.clientWidth < 900 ? "pagina" : "livro";
  spreads = montarSpreads();
  construirMiniaturas();
  medir();
  await mostrarSpread(0, { suave: false });
  raiz.classList.add("pronto");

  return {
    estado: () => ({ idx, total, modo, zoom, virando, spreads: spreads.length, pw: Math.round(pw), paginas: [spreads[idx].esq, spreads[idx].dir].filter(Boolean), contador: contador.textContent }),
    virar, ir: (n) => mostrarSpread(spreadDaPagina(n)),
    destruir: () => {
      if (destruido) return;
      destruido = true;
      clearTimeout(temporizador);
      for (const [alvo, ev, fn, op] of escuta) alvo.removeEventListener(ev, fn, op);
      cache.clear();
      try { doc.destroy(); } catch { /* já destruído */ }
    }
  };
}
