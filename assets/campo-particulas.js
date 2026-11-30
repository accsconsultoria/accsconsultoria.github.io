/* =========================================================
   CAMPO DE PARTÍCULAS — Three.js 0.160.0
   Um único sistema de pontos calculado na GPU. Cada partícula guarda
   cinco posições (esfera orgânica, anel, onda, poeira e capa do livro);
   a rolagem define o peso de cada configuração e o shader interpola,
   com turbulência durante a troca (as estruturas se dissolvem e se formam).
   Cursor/toque: repulsão; botão pressionado/toque longo: atração.
   ========================================================= */
import * as THREE from "three";

const VERT = /* glsl */ `
  uniform float uTempo, uPixel, uForca, uAtrai, uTurb, uTamCapa;
  uniform float uP[5];
  uniform vec3 uD[5];
  uniform float uS[5];
  uniform float uAlfa[5];
  uniform vec3 uMouse, uCorA, uCorB, uCorC;
  attribute vec3 aAnel, aOnda, aPoeira, aCapa, aCor;
  attribute vec4 aRand;
  varying vec3 vCor;
  varying float vA;
  void main(){
    float t = uTempo;
    vec3 e = position;
    e *= 1.0 + 0.075*sin(e.x*3.1 + t*1.1)*cos(e.y*2.7 - t*0.9) + 0.035*sin(e.z*5.0 + t*1.7);
    float g = t*0.12;
    vec3 e2 = vec3(e.x*cos(g) - e.z*sin(g), e.y, e.x*sin(g) + e.z*cos(g));
    float a = t*(0.08 + aRand.x*0.06);
    vec3 an = vec3(aAnel.x*cos(a) - aAnel.y*sin(a), aAnel.x*sin(a) + aAnel.y*cos(a), aAnel.z);
    an = vec3(an.x, an.y*0.42 - an.z*0.9, an.y*0.9 + an.z*0.42);
    vec3 on = aOnda;
    on.y += sin(on.x*1.1 + t*0.8)*0.26 + cos(on.z*1.4 + t*0.6)*0.2;
    vec3 po = aPoeira + vec3(sin(t*0.21 + aRand.y*6.28), cos(t*0.17 + aRand.z*6.28), sin(t*0.13 + aRand.x*6.28))*0.22;
    vec3 ca = aCapa;
    ca.z += sin(t*0.7 + ca.x*1.8 + ca.y*1.3)*0.03;
    vec3 p = uP[0]*(e2*uS[0] + uD[0]) + uP[1]*(an*uS[1] + uD[1]) + uP[2]*(on*uS[2] + uD[2])
           + uP[3]*(po*uS[3] + uD[3]) + uP[4]*(ca*uS[4] + uD[4]);
    p += (aRand.xyz - 0.5)*uTurb*2.2;
    vec4 mundo = modelMatrix*vec4(p, 1.0);
    vec3 d = mundo.xyz - uMouse;
    d.z *= 0.35;
    float dist = length(d);
    float f = smoothstep(1.15, 0.0, dist)*uForca;
    mundo.xyz += normalize(d + 1e-4)*f*mix(0.6, -0.55*dist, uAtrai);
    vec4 mv = viewMatrix*mundo;
    gl_Position = projectionMatrix*mv;
    float capa = uP[4];
    gl_PointSize = mix(uPixel*(0.55 + aRand.w*1.3)*(6.0/ -mv.z), uTamCapa*(7.0/ -mv.z), capa*capa);
    vec3 base = mix(uCorA, uCorB, aRand.x);
    base = mix(base, uCorC, step(0.94, aRand.y));
    vCor = mix(base, aCor, capa);
    float alfa = uP[0]*uAlfa[0] + uP[1]*uAlfa[1] + uP[2]*uAlfa[2] + uP[3]*uAlfa[3] + uP[4]*uAlfa[4];
    vA = alfa*mix(0.3 + 0.7*aRand.w, 0.95, capa) + f*0.35;
  }`;

const FRAG = /* glsl */ `
  varying vec3 vCor;
  varying float vA;
  void main(){
    float r = length(gl_PointCoord - 0.5);
    if (r > 0.5) discard;
    gl_FragColor = vec4(vCor, vA*smoothstep(0.5, 0.12, r));
  }`;

const amortecer = (atual, alvo, taxa, dt) => atual + (alvo - atual) * (1 - Math.exp(-taxa * dt));

export async function criarCampo(canvas, { reduzir = false, secoes = [] } = {}) {
  let destruido = false;
  const ouvintes = [];                                    // [alvo, evento, função, opções]: desfeitos em destruir()
  const ouvir = (alvo, evento, fn, opcoes) => { alvo.addEventListener(evento, fn, opcoes); ouvintes.push([alvo, evento, fn, opcoes]); };
  THREE.ColorManagement.enabled = false;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: "high-performance" });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setClearColor(0x000000, 0);

  /* Orçamento de partículas e resolução conforme o aparelho */
  // Orçamento pelo tamanho físico da tela (o celular exibe o layout do desktop reduzido).
  const estreito = () => Math.min(screen.width, screen.height) < 820 || innerWidth < 768;
  const nucleos = navigator.hardwareConcurrency || 4;
  const memoria = navigator.deviceMemory || 4;
  let N = estreito() ? 4200 : innerWidth < 1200 ? 8000 : 12000;
  const telaPequena = estreito();
  if (nucleos <= 4 || memoria <= 2) N = Math.round(N * 0.6);
  let dprMax = telaPequena ? 1.5 : 1.75;
  // Na página reduzida, 1 px CSS ocupa menos que 1 px físico: o buffer acompanha a resolução real da tela.
  const fatorTela = () => (telaPequena ? Math.min(1, Math.min(screen.width, screen.height) / innerWidth) : 1);
  const aplicarDpr = () => renderer.setPixelRatio(Math.min((devicePixelRatio || 1) * fatorTela(), dprMax));
  aplicarDpr();

  const cena = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 60);
  camera.position.set(0, 0, 7);

  /* Formas */
  const esfera = new Float32Array(N * 3), anel = new Float32Array(N * 3), onda = new Float32Array(N * 3);
  const poeira = new Float32Array(N * 3), capa = new Float32Array(N * 3), cor = new Float32Array(N * 3), rand = new Float32Array(N * 4);
  const ouro = Math.PI * (3 - Math.sqrt(5));
  const lado = Math.ceil(Math.sqrt(N));
  for (let i = 0; i < N; i++) {
    const y = 1 - (i / (N - 1)) * 2, r = Math.sqrt(1 - y * y), th = i * ouro;
    const casca = 1 + (Math.random() - 0.5) * 0.06;
    esfera.set([Math.cos(th) * r * casca, y * casca, Math.sin(th) * r * casca], i * 3);
    const u = Math.random() * Math.PI * 2, v = Math.random() * Math.PI * 2, R = 2.4, tubo = 0.06 + Math.random() * 0.22;
    anel.set([(R + tubo * Math.cos(v)) * Math.cos(u), (R + tubo * Math.cos(v)) * Math.sin(u), tubo * Math.sin(v)], i * 3);
    const gx = i % lado, gz = Math.floor(i / lado);
    onda.set([(gx / lado - 0.5) * 14 + (Math.random() - 0.5) * 0.04, 0, (gz / lado - 0.5) * 7 - 1], i * 3);
    poeira.set([(Math.random() - 0.5) * 16, (Math.random() - 0.5) * 9, -4 + Math.random() * 6], i * 3);
    rand.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(esfera, 3));
  geo.setAttribute("aAnel", new THREE.BufferAttribute(anel, 3));
  geo.setAttribute("aOnda", new THREE.BufferAttribute(onda, 3));
  geo.setAttribute("aPoeira", new THREE.BufferAttribute(poeira, 3));
  const atribCapa = new THREE.BufferAttribute(capa, 3);
  const atribCor = new THREE.BufferAttribute(cor, 3);
  geo.setAttribute("aCapa", atribCapa);
  geo.setAttribute("aCor", atribCor);
  geo.setAttribute("aRand", new THREE.BufferAttribute(rand, 4));

  const v3 = () => new THREE.Vector3();
  const uniforms = {
    uTempo: { value: 0 }, uPixel: { value: 1 }, uTamCapa: { value: 2 }, uForca: { value: 0 }, uAtrai: { value: 0 }, uTurb: { value: 0 },
    uP: { value: [1, 0, 0, 0, 0] }, uD: { value: [v3(), v3(), v3(), v3(), v3()] }, uS: { value: [1, 1, 1, 1, 1] },
    uAlfa: { value: [1, 1, 1, 1, 1] }, uMouse: { value: new THREE.Vector3(99, 99, 0) },
    uCorA: { value: new THREE.Color("#F4F1EA") }, uCorB: { value: new THREE.Color("#B8C4F5") }, uCorC: { value: new THREE.Color("#7DE3F0") }
  };
  const material = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms, transparent: true, depthWrite: false, blending: THREE.NormalBlending });
  const pontos = new THREE.Points(geo, material);
  pontos.frustumCulled = false;
  cena.add(pontos);

  /* Capa como textura de partículas: amostra a imagem numa grade 3:4; o excedente forma lombada e bordas. */
  const LARG = 2.4, ALT = 3.2, ESP = 0.28;
  const cacheCapas = new Map();
  const amostrar = (src) => new Promise((ok, falha) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      const cols = Math.floor(Math.sqrt(N * 0.82 * 0.75)), linhas = Math.floor(cols * 4 / 3);
      const c = document.createElement("canvas");
      c.width = cols; c.height = linhas;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(img, 0, 0, cols, linhas);
      ok({ cols, linhas, px: g.getImageData(0, 0, cols, linhas).data });
    };
    img.onerror = falha;
    img.src = src;
  });
  const definirCapa = async (src) => {
    if (!src) return;
    let dados = cacheCapas.get(src);
    if (!dados) { try { dados = await amostrar(src); } catch { return; } cacheCapas.set(src, dados); }
    const { cols, linhas, px } = dados;
    colsCapa = cols; ajustarTamCapa();
    const n = cols * linhas;
    let mr = 0, mg = 0, mb = 0;
    for (let k = 0; k < n; k++) { mr += px[k * 4]; mg += px[k * 4 + 1]; mb += px[k * 4 + 2]; }
    mr /= n * 255; mg /= n * 255; mb /= n * 255;
    for (let i = 0; i < N; i++) {
      if (i < n) {
        const cx = i % cols, cy = Math.floor(i / cols);
        capa.set([(cx / (cols - 1) - 0.5) * LARG, (0.5 - cy / (linhas - 1)) * ALT, ESP / 2], i * 3);
        cor.set([px[i * 4] / 255, px[i * 4 + 1] / 255, px[i * 4 + 2] / 255], i * 3);
      } else {
        const q = Math.random();
        if (q < 0.45) { // lombada (lado esquerdo), na cor média escurecida
          capa.set([-LARG / 2 - 0.01, (Math.random() - 0.5) * ALT, (Math.random() - 0.5) * ESP], i * 3);
          cor.set([mr * 0.5, mg * 0.5, mb * 0.5], i * 3);
        } else { // bordas das páginas
          const topo = q < 0.7;
          capa.set(topo ? [(Math.random() - 0.5) * LARG, ALT / 2, (Math.random() - 0.5) * ESP] : [LARG / 2, (Math.random() - 0.5) * ALT, (Math.random() - 0.5) * ESP], i * 3);
          cor.set([0.9, 0.88, 0.83], i * 3);
        }
      }
    }
    atribCapa.needsUpdate = true;
    atribCor.needsUpdate = true;
    if (estadoAlvo === 4) turbulencia = Math.max(turbulencia, 0.55); // dissolve e remonta na nova capa
    pedirQuadro();
  };

  /* Tamanho do ponto da capa: igual ao espaçamento da grade, para a imagem se formar sem buracos */
  let colsCapa = Math.floor(Math.sqrt(N * 0.82 * 0.75));
  const ajustarTamCapa = () => {
    const pxPorUnidade = (innerHeight / altura) * renderer.getPixelRatio();
    uniforms.uTamCapa.value = ((LARG * uniforms.uS.value[4]) / colsCapa) * pxPorUnidade * 1.15;
  };

  /* Composição por estado, conforme a área visível no plano z = 0 */
  let largura = 1, altura = 1, referenciaPx = 450, faixaPx = 1e9, alvoFaixaY = 0;
  const compor = () => {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    altura = 2 * Math.tan((camera.fov * Math.PI) / 360) * camera.position.z;
    largura = altura * camera.aspect;
    // Telas pequenas exibem o layout do desktop reduzido: a composição do desktop é montada numa faixa
    // de proporção 16:10 no alto da tela (onde fica a seção ativa), e não no centro da janela inteira.
    const largo = camera.aspect > 1.05 || telaPequena;
    const H = camera.aspect > 1.05 ? altura : Math.min(altura, largura / 1.6);
    const refPx = Math.min(h / 2, (H / altura) * h / 2 + (telaPequena && camera.aspect <= 1.05 ? h * 0.04 : 0));
    referenciaPx = refPx;
    faixaPx = (H / altura) * h;
    const oy = 0; // deslocamento vertical da faixa aplicado em pontos.position.y (ver lerEstado)
    const D = uniforms.uD.value, S = uniforms.uS.value, A = uniforms.uAlfa.value;
    if (largo) {
      D[0].set(Math.min(largura * 0.24, 2.6), 0.35 * H / 5.1 + oy, 0); S[0] = Math.min(1.75, H * 0.34);
      D[1].set(0, -0.2 + oy, -1); S[1] = Math.min(1.25, largura / 6.2);
      D[2].set(0, -H * 0.36 + oy, 0); S[2] = 1;
      D[3].set(0, oy, 0); S[3] = 1;
      D[4].set(-largura * 0.25, -H * 0.12 + oy, 0); S[4] = Math.min(1, (H * 0.5) / ALT, (largura * 0.36) / LARG);
      A.splice(0, 5, 1, 0.7, 0.55, 0.45, 1);
    } else {
      D[0].set(0, altura * 0.2, -0.5); S[0] = Math.min(1.25, largura * 0.42);
      D[1].set(0, 0, -1.5); S[1] = Math.min(0.9, largura / 5.6);
      D[2].set(0, -altura * 0.38, 0); S[2] = 0.75;
      D[3].set(0, 0, -1); S[3] = 0.7;
      D[4].set(0, altura * 0.12, 0); S[4] = Math.min(0.62, (largura * 0.8) / LARG);
      A.splice(0, 5, 0.75, 0.55, 0.4, 0.35, 0.24);
    }
    uniforms.uPixel.value = renderer.getPixelRatio() * (largo ? 1.7 : 1.9) * (telaPequena && camera.aspect <= 1.05 ? 1.7 : 1);
    ajustarTamCapa();
    pedirQuadro();
  };

  /* Rolagem: a seção que cobre o centro da tela define a configuração */
  let estadoAlvo = 0, turbulencia = 0;
  const pesos = [1, 0, 0, 0, 0];
  const lerEstado = () => {
    const meio = referenciaPx;
    let novo = estadoAlvo, ativa = null;
    const fim = scrollY + innerHeight >= document.documentElement.scrollHeight - 4;
    for (const s of secoes) {
      const r = s.getBoundingClientRect();
      if (r.top <= meio && r.bottom > meio) { ativa = s; break; }
    }
    if (fim && secoes.length) ativa = secoes[secoes.length - 1]; // fim da página: a última seção é a ativa
    if (ativa) novo = Number(ativa.dataset.estado) || 0;
    // Página reduzida (celular): a faixa da composição acompanha a seção ativa na tela.
    alvoFaixaY = 0;
    if (faixaPx < innerHeight - 1 && ativa) {
      const r = ativa.getBoundingClientRect();
      const ref = Math.min(Math.max(r.top + faixaPx * 0.62, faixaPx / 2), innerHeight - faixaPx / 2);
      alvoFaixaY = (0.5 - ref / innerHeight) * altura;
    }
    if (novo !== estadoAlvo) { estadoAlvo = novo; turbulencia = Math.max(turbulencia, reduzir ? 0 : 0.45); }
    pedirQuadro();
  };
  ouvir(window, "scroll", lerEstado, { passive: true });

  /* Cursor e toque */
  const ndc = new THREE.Vector2(), raio = new THREE.Raycaster(), plano = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), alvoMouse = new THREE.Vector3(99, 99, 0);
  let ultimoMovimento = -10, pressionado = false, parallax = { x: 0, y: 0 };
  const mover = (x, y) => {
    ndc.set((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1);
    raio.setFromCamera(ndc, camera);
    raio.ray.intersectPlane(plano, alvoMouse);
    parallax = { x: ndc.x, y: ndc.y };
    ultimoMovimento = performance.now() / 1000;
    pedirQuadro();
  };
  if (!reduzir) {
    ouvir(window, "pointermove", (e) => mover(e.clientX, e.clientY), { passive: true });
    ouvir(window, "pointerdown", (e) => { pressionado = true; mover(e.clientX, e.clientY); }, { passive: true });
    ouvir(window, "pointerup", () => { pressionado = false; }, { passive: true });
    ouvir(window, "pointercancel", () => { pressionado = false; }, { passive: true });
  }

  /* Laço: pausa fora da aba; reduz resolução se o aparelho não acompanhar */
  const relogio = new THREE.Clock();
  let rodando = false, tempo = 0, amostras = 0, somaDt = 0, ajustado = false;
  const quadro = () => {
    const dt = Math.min(relogio.getDelta(), 0.05);
    if (!reduzir) tempo += dt;
    if (!ajustado && tempo > 0.5) {
      somaDt += dt; amostras++;
      if (amostras === 90) {
        ajustado = true;
        if (somaDt / amostras > 1 / 40) { dprMax = 1; aplicarDpr(); geo.setDrawRange(0, Math.round(N * 0.6)); compor(); }
      }
    }
    for (let k = 0; k < 5; k++) pesos[k] = reduzir ? Number(k === estadoAlvo) : amortecer(pesos[k], k === estadoAlvo ? 1 : 0, 2.2, dt);
    // Pesos elevados ao cubo: na troca as formas se misturam; fora dela, resíduos de outras formas não borram a atual.
    const nitidos = pesos.map((v) => v * v * v);
    const soma = nitidos.reduce((s, v) => s + v, 0) || 1;
    for (let k = 0; k < 5; k++) uniforms.uP.value[k] = nitidos[k] / soma;
    turbulencia = amortecer(turbulencia, 0, 1.6, dt);
    uniforms.uTurb.value = reduzir ? 0 : turbulencia;
    uniforms.uTempo.value = tempo;
    const agora = performance.now() / 1000;
    const ativo = agora - ultimoMovimento < 1.6 ? 1 : 0;
    uniforms.uForca.value = amortecer(uniforms.uForca.value, ativo, ativo ? 6 : 1.5, dt);
    uniforms.uAtrai.value = amortecer(uniforms.uAtrai.value, pressionado ? 1 : 0, 5, dt);
    uniforms.uMouse.value.lerp(alvoMouse, 1 - Math.exp(-10 * dt));
    pontos.position.y = reduzir ? alvoFaixaY : amortecer(pontos.position.y, alvoFaixaY, 4, dt);
    if (!reduzir) {
      const giro = 1 - uniforms.uP.value[4];
      pontos.rotation.y = amortecer(pontos.rotation.y, parallax.x * 0.18 * giro, 2, dt);
      pontos.rotation.x = amortecer(pontos.rotation.x, -parallax.y * 0.1 * giro, 2, dt);
    }
    renderer.render(cena, camera);
    if (reduzir) { rodando = false; renderer.setAnimationLoop(null); }
  };
  const pedirQuadro = () => {
    if (destruido || rodando || document.hidden) return;
    rodando = true;
    relogio.getDelta();
    renderer.setAnimationLoop(quadro);
  };
  ouvir(document, "visibilitychange", () => {
    if (document.hidden) { rodando = false; renderer.setAnimationLoop(null); } else pedirQuadro();
  });
  ouvir(window, "resize", () => { compor(); lerEstado(); });

  compor();
  lerEstado();
  pontos.position.y = alvoFaixaY;
  pesos.fill(0); pesos[estadoAlvo] = 1;
  pedirQuadro();
  canvas.classList.add("pronto");

  return {
    definirCapa,
    /* Para a animação, solta os ouvintes e libera o contexto WebGL (a página de produto sai de cena sem deixar rastro). */
    destruir: () => {
      if (destruido) return;
      destruido = true;
      rodando = false;
      renderer.setAnimationLoop(null);
      for (const [alvo, evento, fn, opcoes] of ouvintes) alvo.removeEventListener(evento, fn, opcoes);
      geo.dispose(); material.dispose(); renderer.dispose(); renderer.forceContextLoss();
      canvas.classList.remove("pronto");
    },
    estado: () => ({ N, desenhadas: geo.drawRange.count === Infinity ? N : geo.drawRange.count, estadoAlvo, pesos: [...uniforms.uP.value].map((v) => +v.toFixed(3)), dpr: renderer.getPixelRatio(), forca: +uniforms.uForca.value.toFixed(2), rodando })
  };
}
