/* =========================================================
   LIVRO 3D — Three.js 0.160.0
   Cada slide do carrossel da landing ganha um livro de verdade: capa real
   como textura, lombada com o título, bordas de página, espessura, luz e
   inclinação em direção ao cursor. O "quadro" clicável é desenhado NA capa
   (um plano sobre a face da frente) e acompanha a rotação do livro.
   A navegação continua sendo um <a> real sobre o livro (teclado, leitor
   de tela e toque). Sem WebGL, a página mantém o livro em CSS 3D.
   ========================================================= */
import * as THREE from "three";

const L = 1, A = 4 / 3, E = 0.1;            // largura, altura (3:4) e espessura do livro
const QW = 1240, QH = 267;                  // tela de desenho do quadro (proporção do plano)
const PLANO_Q = { w: 0.62, h: 0.1 * A };    // tamanho do plano do quadro, em unidades do livro

const suave = (t) => t * t * (3 - 2 * t);
const amortecer = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
const misturar = (a, b, t) => a + (b - a) * t;

/* Imagens compartilhadas; cada instância cria suas próprias texturas (um contexto WebGL por livro). */
const imagens = new Map();
const carregarImagem = (url) => {
  if (!imagens.has(url)) imagens.set(url, new Promise((ok, falha) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => ok(img);
    img.onerror = falha;
    img.src = url;
  }));
  return imagens.get(url);
};

const corMedia = (img) => {
  const c = document.createElement("canvas");
  c.width = 12; c.height = 16;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0, 12, 16);
  const d = g.getImageData(0, 0, 12, 16).data;
  let r = 0, v = 0, b = 0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; v += d[i + 1]; b += d[i + 2]; }
  const n = d.length / 4;
  return [r / n, v / n, b / n];
};

const texturaCanvas = (canvas) => {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
};

const paginas = (vertical) => {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  g.fillStyle = "#ece6d8"; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 90; i++) {
    g.fillStyle = `rgba(120,110,90,${0.1 + ((i * 37) % 10) / 80})`;
    const p = (i / 90) * 256;
    vertical ? g.fillRect(p, 0, 1, 256) : g.fillRect(0, p, 256, 1);
  }
  return texturaCanvas(c);
};

const lombada = (titulo, numero, [r, v, b]) => {
  const c = document.createElement("canvas");
  c.width = 96; c.height = 1280;
  const g = c.getContext("2d");
  const k = 0.55;
  const grad = g.createLinearGradient(0, 0, 96, 0);
  grad.addColorStop(0, `rgb(${r * k * 0.7 | 0},${v * k * 0.7 | 0},${b * k * 0.7 | 0})`);
  grad.addColorStop(0.5, `rgb(${r * k | 0},${v * k | 0},${b * k | 0})`);
  grad.addColorStop(1, `rgb(${r * k * 0.8 | 0},${v * k * 0.8 | 0},${b * k * 0.8 | 0})`);
  g.fillStyle = grad; g.fillRect(0, 0, 96, 1280);
  g.fillStyle = "rgba(255,255,255,.22)"; g.fillRect(0, 70, 96, 2); g.fillRect(0, 1208, 96, 2);
  g.save();
  g.translate(58, 640);
  g.rotate(-Math.PI / 2);
  g.fillStyle = "rgba(255,255,255,.94)";
  g.font = "700 40px Syne, sans-serif";
  g.textAlign = "center";
  let t = String(titulo || "").toUpperCase();
  while (g.measureText(t).width > 1280 - 280 && t.length > 4) t = t.slice(0, -2);
  g.fillText(t, 0, 0);
  g.restore();
  if (numero !== null && numero !== undefined) {
    g.fillStyle = "rgba(255,255,255,.78)";
    g.font = "500 26px 'JetBrains Mono', monospace";
    g.textAlign = "center";
    g.fillText(String(numero), 48, 1160);
  }
  return texturaCanvas(c);
};

/* Quadro clicável: moldura no canto inferior direito da capa. p = 0 mostra só a seta; p = 1 abre o rótulo. */
const desenharQuadro = (g, p) => {
  g.clearRect(0, 0, QW, QH);
  const lado = QH - 8;
  const w = lado + (QW - 8 - lado) * p;
  const x = QW - 4 - w, y = 4, r = 18;
  const claro = [244, 241, 234], escuro = [5, 5, 5];
  const fundo = `rgba(${misturar(escuro[0], claro[0], p) | 0},${misturar(escuro[1], claro[1], p) | 0},${misturar(escuro[2], claro[2], p) | 0},${misturar(0.78, 1, p)})`;
  const tinta = `rgb(${misturar(claro[0], 11, p) | 0},${misturar(claro[1], 11, p) | 0},${misturar(claro[2], 15, p) | 0})`;
  g.beginPath();
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + lado - r); g.quadraticCurveTo(x + w, y + lado, x + w - r, y + lado);
  g.lineTo(x + r, y + lado); g.quadraticCurveTo(x, y + lado, x, y + lado - r);
  g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y);
  g.closePath();
  g.fillStyle = fundo; g.fill();
  g.lineWidth = 6; g.strokeStyle = `rgba(244,241,234,${misturar(0.92, 1, p)})`; g.stroke();
  // seta ↗ desenhada em traços (independe de fonte)
  const cx = QW - 4 - lado / 2, cy = y + lado / 2, s = lado * 0.22;
  g.strokeStyle = tinta; g.lineWidth = 11; g.lineCap = "round"; g.lineJoin = "round";
  g.beginPath(); g.moveTo(cx - s, cy + s); g.lineTo(cx + s, cy - s); g.stroke();
  g.beginPath(); g.moveTo(cx - s * 0.05, cy - s); g.lineTo(cx + s, cy - s); g.lineTo(cx + s, cy + s * 0.05); g.stroke();
  // rótulo
  if (p > 0.05) {
    g.save();
    g.beginPath(); g.rect(x + 8, y, w - lado - 8, lado); g.clip();
    g.globalAlpha = Math.min(1, Math.max(0, (p - 0.35) / 0.65));
    g.fillStyle = tinta;
    g.font = "500 58px 'JetBrains Mono', monospace";
    g.textBaseline = "middle";
    g.textAlign = "left";
    if ("letterSpacing" in g) g.letterSpacing = "6px";
    g.fillText("VER PUBLICAÇÃO", x + 52, y + lado / 2 + 3);
    g.restore();
  }
};

/* Brilho que desliza pela capa conforme a inclinação (reflexo de luz). */
const texturaBrilho = () => {
  const c = document.createElement("canvas");
  c.width = 256; c.height = 256;
  const g = c.getContext("2d");
  // faixa estreita de luz (o resto é transparente, para não lavar a capa)
  const grad = g.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0, "rgba(255,255,255,0)");
  grad.addColorStop(0.40, "rgba(255,255,255,0)");
  grad.addColorStop(0.50, "rgba(255,255,255,.85)");
  grad.addColorStop(0.60, "rgba(255,255,255,0)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad; g.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.ClampToEdgeWrapping;
  return t;
};

export async function criarLivros3D({ reduzir = false } = {}) {
  const instancias = new Map();     // palco -> instância
  const criando = new Set();        // palcos em criação
  const estados = new Map();        // palco -> { ativa, dentro } (pode chegar antes de a instância existir)
  const nucleos = navigator.hardwareConcurrency || 4;

  const ratio = () => {
    const pequena = Math.min(screen.width, screen.height) < 820;
    const fator = pequena ? Math.min(1, Math.min(screen.width, screen.height) / innerWidth) : 1;
    return Math.min(Math.max((devicePixelRatio || 1) * fator, 0.9), nucleos <= 4 ? 1.75 : 2);
  };

  try { await Promise.all([document.fonts.load("700 40px Syne"), document.fonts.load("500 58px 'JetBrains Mono'")]); } catch { /* usa a fonte padrão */ }

  /* ---- laço único: renderiza só os livros visíveis e em movimento ---- */
  let raf = 0, ultimo = 0;
  const alguemPrecisa = () => [...instancias.values()].some((i) => i.pronta && i.visivel && !document.hidden);
  const laco = (agora) => {
    raf = 0;
    const dt = Math.min((agora - ultimo) / 1000 || 0.016, 0.05);
    ultimo = agora;
    let continua = false;
    for (const i of instancias.values()) if (i.pronta && i.visivel) continua = i.quadro(dt, agora / 1000) || continua;
    if (continua && !document.hidden && !raf) raf = requestAnimationFrame(laco);
  };
  const acordar = () => { if (!raf && alguemPrecisa()) { ultimo = performance.now(); raf = requestAnimationFrame(laco); } };
  document.addEventListener("visibilitychange", acordar);

  /* opcoes.semLink: livro só de exibição (página do próprio livro): sem <a> sobre a capa e sem quadro clicável. */
  const montar = async (palco, obterDados, opcoes = {}) => {
    const semLink = Boolean(opcoes.semLink);
    if (instancias.has(palco) || criando.has(palco)) return;
    criando.add(palco);
    try {
      const d = obterDados();
      const img = await carregarImagem(d.capa);
      if (!palco.isConnected) return;

      const container = document.createElement("div");
      container.className = "livro3d";
      const canvas = document.createElement("canvas");
      canvas.className = "livro3d-canvas";
      canvas.setAttribute("aria-hidden", "true");
      const link = document.createElement(semLink ? "div" : "a");
      link.className = "livro-link";
      if (!semLink) {
        link.href = d.href;
        link.draggable = false;
        link.setAttribute("aria-label", d.rotulo);
      } else {
        link.setAttribute("aria-hidden", "true");
      }
      container.append(canvas, link);
      palco.append(container);

      let renderer;
      try {
        renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" });
      } catch (erro) {
        console.warn("WebGL indisponível para o livro 3D; mantendo o livro em CSS.", erro);
        container.remove();
        return;
      }
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setClearColor(0x000000, 0);
      renderer.setPixelRatio(ratio());

      const cena = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(25, 1, 0.1, 30);
      camera.position.set(0, 0, 1.55 / 2 / Math.tan((25 * Math.PI) / 360));

      cena.add(new THREE.AmbientLight(0xffffff, 1.5));
      const chave = new THREE.DirectionalLight(0xffffff, 2.2);
      chave.position.set(-2.5, 2.5, 4);
      cena.add(chave);
      const luz = new THREE.PointLight(0x9aa7ff, 3, 8, 2);
      luz.position.set(3, 0.5, -1.5);
      cena.add(luz);

      const cor = corMedia(img);
      const mapa = new THREE.Texture(img);
      mapa.colorSpace = THREE.SRGBColorSpace;
      mapa.anisotropy = renderer.capabilities.getMaxAnisotropy();
      mapa.needsUpdate = true;
      const versoCanvas = document.createElement("canvas");
      versoCanvas.width = versoCanvas.height = 8;
      const gv = versoCanvas.getContext("2d");
      gv.fillStyle = `rgb(${cor[0] * 0.35 | 0},${cor[1] * 0.35 | 0},${cor[2] * 0.35 | 0})`; gv.fillRect(0, 0, 8, 8);

      const texLado = paginas(true), texTopo = paginas(false), texLombada = lombada(d.titulo, d.numero, cor), texVerso = texturaCanvas(versoCanvas);
      const materiais = [
        new THREE.MeshStandardMaterial({ map: texLado, roughness: 0.9 }),                 // +x: bordas das páginas
        new THREE.MeshStandardMaterial({ map: texLombada, roughness: 0.55 }),             // -x: lombada
        new THREE.MeshStandardMaterial({ map: texTopo, roughness: 0.9 }),                 // +y
        new THREE.MeshStandardMaterial({ map: texTopo, roughness: 0.9 }),                 // -y
        new THREE.MeshBasicMaterial({ map: mapa }),                                       // +z: capa (cor fiel, sem tonalização)
        new THREE.MeshStandardMaterial({ map: texVerso, roughness: 0.6 })                 // -z: verso
      ];
      const geo = new THREE.BoxGeometry(L, A, E);
      const livro = new THREE.Group();
      const corpo = new THREE.Mesh(geo, materiais);
      livro.add(corpo);
      const contorno = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.12 }));
      livro.add(contorno);

      // brilho (reflexo) sobre a capa
      const texBrilho = texturaBrilho();
      const brilho = new THREE.Mesh(new THREE.PlaneGeometry(L, A), new THREE.MeshBasicMaterial({ map: texBrilho, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
      brilho.position.z = E / 2 + 0.001;
      livro.add(brilho);

      // quadro clicável, dentro da capa (canto inferior direito)
      const cq = document.createElement("canvas");
      cq.width = QW; cq.height = QH;
      const gq = cq.getContext("2d");
      const texQuadro = new THREE.CanvasTexture(cq);
      texQuadro.colorSpace = THREE.SRGBColorSpace;
      texQuadro.anisotropy = 4;
      const quadroMalha = new THREE.Mesh(new THREE.PlaneGeometry(PLANO_Q.w, PLANO_Q.h), new THREE.MeshBasicMaterial({ map: texQuadro, transparent: true, depthWrite: false }));
      const xDir = L / 2 - 0.06 * L;
      quadroMalha.position.set(xDir - PLANO_Q.w / 2, -A / 2 + 0.032 * A + PLANO_Q.h / 2, E / 2 + 0.002);
      quadroMalha.visible = !semLink;
      livro.add(quadroMalha);
      cena.add(livro);

      // estado animado
      const alvo = { hover: false, px: 0, py: 0 };
      const est = estados.get(palco) || { ativa: false, dentro: false };
      const s = { entrada: reduzir ? (est.ativa && est.dentro ? 1 : 0) : 0, hover: 0, tx: 0, ty: 0, quadroP: -1, visivel: true, renderizados: 0 };

      const medir = () => {
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h) return;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        pedir();
      };

      const quadro = (dt, t) => {
        const est2 = estados.get(palco) || { ativa: false, dentro: false };
        const alvoEntrada = est2.ativa && est2.dentro ? 1 : 0;
        s.entrada = reduzir ? alvoEntrada : amortecer(s.entrada, alvoEntrada, 2.6, dt);
        if (Math.abs(s.entrada - alvoEntrada) < 0.002) s.entrada = alvoEntrada;
        s.hover = amortecer(s.hover, alvo.hover ? 1 : 0, reduzir ? 60 : 9, dt);
        if (Math.abs(s.hover - (alvo.hover ? 1 : 0)) < 0.004) s.hover = alvo.hover ? 1 : 0;
        s.tx = amortecer(s.tx, reduzir ? 0 : alvo.px, 6, dt);
        s.ty = amortecer(s.ty, reduzir ? 0 : alvo.py, 6, dt);
        const e = suave(Math.min(1, s.entrada));
        livro.rotation.y = misturar(-1.0, -0.38 + s.tx * 0.38, e);
        livro.rotation.x = 0.07 - s.ty * 0.17;
        livro.rotation.z = reduzir ? 0 : Math.sin(t * 0.7) * 0.006;
        livro.position.y = reduzir ? 0 : Math.sin(t * 0.9) * 0.012;
        livro.position.z = s.hover * 0.08;
        livro.scale.setScalar(0.94 + 0.06 * e + 0.015 * s.hover);
        brilho.material.opacity = e * (0.12 + 0.3 * s.hover);
        texBrilho.offset.x = -s.tx * 0.9;          // a faixa de luz desliza conforme a inclinação
        if (Math.abs(s.hover - s.quadroP) > 0.004) { desenharQuadro(gq, s.hover); texQuadro.needsUpdate = true; s.quadroP = s.hover; }
        if (s.entrada > 0.001 || alvoEntrada) { renderer.render(cena, camera); s.renderizados++; }
        // continua animando enquanto há movimento: entrada, hover, inclinação ou flutuação
        return !reduzir ? (alvoEntrada === 1 || s.entrada > 0.001) : (Math.abs(s.entrada - alvoEntrada) > 0.001 || Math.abs(s.hover - (alvo.hover ? 1 : 0)) > 0.001);
      };
      let pedido = 0;
      const pedir = () => {
        if (!reduzir) { acordar(); return; }
        if (pedido) return;
        pedido = requestAnimationFrame(() => { pedido = 0; quadro(0.016, 0); if (inst.visivel) laco2(); });
      };
      const laco2 = () => { if (Math.abs(s.entrada - (est.ativa && est.dentro ? 1 : 0)) > 0.001 || Math.abs(s.hover - (alvo.hover ? 1 : 0)) > 0.001) pedir(); };

      // ponteiro: inclinação e quadro aberto; o <a> sobre o livro é o alvo real do clique
      link.addEventListener("pointerenter", (ev) => { if (ev.pointerType === "mouse") { alvo.hover = true; pedir(); } });
      link.addEventListener("pointerleave", () => { alvo.hover = false; alvo.px = alvo.py = 0; pedir(); });
      link.addEventListener("pointermove", (ev) => {
        if (ev.pointerType !== "mouse") return;
        const r = link.getBoundingClientRect();
        alvo.px = Math.max(-0.5, Math.min(0.5, (ev.clientX - r.left) / r.width - 0.5));
        alvo.py = Math.max(-0.5, Math.min(0.5, (ev.clientY - r.top) / r.height - 0.5));
        pedir();
      });
      link.addEventListener("focus", () => { if (link.matches(":focus-visible")) { alvo.hover = true; pedir(); } });
      link.addEventListener("blur", () => { alvo.hover = false; pedir(); });

      const ro = new ResizeObserver(medir);
      ro.observe(canvas);
      const io = new IntersectionObserver((es) => { inst.visivel = es.some((x) => x.isIntersecting); if (inst.visivel) pedir(); }, { rootMargin: "80px" });
      io.observe(container);

      const v = new THREE.Vector3();
      const projetar = (x, y, z) => {
        v.set(x, y, z).applyMatrix4(livro.matrixWorld).project(camera);
        const r = canvas.getBoundingClientRect();
        return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
      };
      const caixa = (pts) => {
        const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
        return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      };

      const inst = {
        palco, container, link, pronta: false, visivel: true, quadro,
        definirHover: (b) => { alvo.hover = b; pedir(); },
        estado: () => {
          livro.updateMatrixWorld(true);
          const larg = PLANO_Q.h + (PLANO_Q.w - PLANO_Q.h) * s.hover;   // largura visível do quadro
          const yb = -A / 2 + 0.032 * A, yt = yb + PLANO_Q.h, xr = xDir, xl = xDir - larg, z = E / 2 + 0.002;
          return {
            slug: palco.closest(".obra")?.dataset.slug, hover: +s.hover.toFixed(3), entrada: +s.entrada.toFixed(3), renderizados: s.renderizados, visivel: inst.visivel,
            capa: caixa([[-L / 2, -A / 2], [L / 2, -A / 2], [L / 2, A / 2], [-L / 2, A / 2]].map(([x, y]) => projetar(x, y, E / 2))),
            quadro: caixa([[xl, yb], [xr, yb], [xr, yt], [xl, yt]].map(([x, y]) => projetar(x, y, z)))
          };
        },
        destruir: () => {
          ro.disconnect(); io.disconnect();
          cancelAnimationFrame(pedido);
          [geo, brilho.geometry, quadroMalha.geometry, contorno.geometry].forEach((g) => g.dispose());
          [...materiais, brilho.material, quadroMalha.material, contorno.material].forEach((m) => m.dispose());
          [texLado, texTopo, texLombada, texVerso, texBrilho, texQuadro, mapa].forEach((t) => t.dispose());
          renderer.dispose();
          renderer.forceContextLoss();
          container.remove();
          palco.classList.remove("webgl");
          instancias.delete(palco);
        }
      };
      instancias.set(palco, inst);
      medir();
      desenharQuadro(gq, 0); texQuadro.needsUpdate = true; s.quadroP = 0;
      inst.pronta = true;
      palco.classList.add("webgl");          // esconde o livro em CSS
      pedir();
    } catch (erro) {
      console.warn("Livro 3D indisponível; mantendo o livro em CSS.", erro);
    } finally {
      criando.delete(palco);
    }
  };

  return {
    montar,
    desmontar: (palco) => { const i = instancias.get(palco); if (i) i.destruir(); estados.delete(palco); },
    definirEstado: (palco, est) => { estados.set(palco, est); const i = instancias.get(palco); if (i) { i.pronta && acordar(); } },
    limparOrfas: () => { for (const [palco, i] of [...instancias]) if (!palco.isConnected) i.destruir(); },
    acordar,
    estado: () => [...instancias.values()].filter((i) => i.pronta).map((i) => i.estado())
  };
}
