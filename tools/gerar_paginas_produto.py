"""Gera o endereço próprio de cada publicação e de cada prévia, com metadados Open Graph próprios.

Robôs de compartilhamento (WhatsApp, Facebook, Telegram etc.) não executam JavaScript e não
enxergam o trecho após o '#'. Um link "catalogo/#/produto/<slug>" apareceria sempre como
"Catálogo". Por isso cada publicação tem um endereço real:

  produtos/<slug>/          página da publicação
  produtos/<slug>/previa/   prévia da publicação (só quando há prévia autorizada)

Cada uma é uma cópia do catálogo (catalogo/index.html) com <base href> apontando para
catalogo/, título, descrição e capa da própria publicação no <head> e a rota inicial já
definida. O visitante continua nesse endereço, então o link copiado da barra do navegador
mostra, ao ser compartilhado, o nome e a capa do conteúdo aberto.

Endereços anteriores (campo "slugsAnteriores") viram redirecionamentos para o endereço atual.

Uso: python3 tools/gerar_paginas_produto.py   (rodar após node tools/catalogo.mjs gerar)

Lê o catálogo único (data/publicacoes.json) e gera a página de TODOS os produtos, ativos ou
inativos, usando só campos públicos (slug, nome, descricaoCurta, capa, previa) e o preço já
formatado da vitrine (data/vitrine.json). Assim um link já compartilhado continua funcionando
mesmo com o produto desativado.
"""
import html
import json
import pathlib
import re
import shutil
import unicodedata

RAIZ = pathlib.Path(__file__).resolve().parent.parent
BASE = "https://accsconsultoria.github.io"  # endereço técnico do GitHub Pages (não exibido ao visitante)
DADOS = json.loads((RAIZ / "data/publicacoes.json").read_text(encoding="utf-8"))["publicacoes"]
PRECOS = {p["slug"]: p.get("preco", "") for p in json.loads((RAIZ / "data/vitrine.json").read_text(encoding="utf-8"))["publicacoes"]}
MODELO = (RAIZ / "catalogo/index.html").read_text(encoding="utf-8")
SAIDA = RAIZ / "produtos"

# Metadados do catálogo que são substituídos pelos da publicação.
REMOVER = re.compile(
    r'\n\s*(?:<title>.*?</title>|<meta name="description"[^>]*>|<link rel="canonical"[^>]*>|<meta property="og:[^>]*>)'
)


def esc(texto):
    return html.escape(texto, quote=True)


def cabecalho(p, previa):
    nome = p["nome"]
    preco = PRECOS.get(p["slug"], "")
    if previa:
        titulo = f"Prévia — {nome}"
        descricao = f"Folheie as primeiras páginas de {nome} antes de comprar."
    else:
        titulo = nome
        descricao = p.get("descricaoCurta") or "Publicação digital para concursos públicos."
    if preco:
        descricao = f"{descricao} {preco} · livro digital em PDF."
    url = f"{BASE}/produtos/{p['slug']}/{'previa/' if previa else ''}"
    capa = p.get("capa") or ""
    imagem = f"{BASE}/{capa}" if capa and not capa.startswith("http") else ""
    linhas = [
        f'<base href="{"../../../" if previa else "../../"}catalogo/">',
        f"<title>{esc(titulo)} — Publicações para concursos públicos</title>",
        f'<meta name="description" content="{esc(descricao)}">',
        f'<link rel="canonical" href="{esc(url)}">',
        '<meta property="og:type" content="product">',
        '<meta property="og:site_name" content="Publicações para concursos públicos">',
        '<meta property="og:locale" content="pt_BR">',
        f'<meta property="og:title" content="{esc(titulo)}">',
        f'<meta property="og:description" content="{esc(descricao)}">',
        f'<meta property="og:url" content="{esc(url)}">',
    ]
    if imagem:
        linhas += [
            f'<meta property="og:image" content="{esc(imagem)}">',
            f'<meta property="og:image:alt" content="{esc("Capa do livro " + nome)}">',
            '<meta name="twitter:card" content="summary_large_image">',
            f'<meta name="twitter:title" content="{esc(titulo)}">',
            f'<meta name="twitter:description" content="{esc(descricao)}">',
            f'<meta name="twitter:image" content="{esc(imagem)}">',
        ]
    else:
        linhas.append('<meta name="twitter:card" content="summary">')
    rota = f"#/{'previa' if previa else 'produto'}/{p['slug']}"
    # Rota inicial no próprio endereço (caminho absoluto: o <base> não interfere) e âncoras internas
    # (#app, #comprar…) rolam na página em vez de abrir o catálogo.
    linhas.append(
        "<script>"
        f'if(!location.hash)history.replaceState(null,"",location.pathname+location.search+{json.dumps(rota)});'
        'document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href^=\'#\']");'
        'if(!a)return;var h=a.getAttribute("href");if(h.charAt(1)==="/")return;var el=document.getElementById(h.slice(1));'
        'if(el){e.preventDefault();el.scrollIntoView();}},true);'
        "</script>"
    )
    return "\n  ".join(linhas)


def pagina(p, previa):
    corpo = REMOVER.sub("", MODELO)
    assert corpo.count('<meta charset="UTF-8">') == 1
    return corpo.replace('<meta charset="UTF-8">', '<meta charset="UTF-8">\n  ' + cabecalho(p, previa), 1)


def redirecionamento(destino, titulo):
    return f"""<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>{esc(titulo)}</title>
  <meta name="robots" content="noindex">
  <meta http-equiv="refresh" content="0; url={destino}">
  <script>location.replace("{destino}" + location.hash);</script>
</head>
<body>
  <p>Abrindo <a href="{destino}">{esc(titulo)}</a>…</p>
</body>
</html>
"""


def gravar(endereco, conteudo):
    pasta = SAIDA / endereco
    pasta.mkdir(parents=True, exist_ok=True)
    (pasta / "index.html").write_text(conteudo, encoding="utf-8")
    print("gerada:", f"produtos/{endereco}/index.html")


if SAIDA.exists():
    shutil.rmtree(SAIDA)

for p in DADOS:
    slug = p["slug"]
    gravar(slug, pagina(p, False))
    if p.get("previa"):
        gravar(f"{slug}/previa", pagina(p, True))
    for antigo in p.get("slugsAnteriores", []):
        gravar(antigo, redirecionamento(f"../{slug}/", p["nome"]))
        if p.get("previa"):
            gravar(f"{antigo}/previa", redirecionamento(f"../../{slug}/previa/", f"Prévia — {p['nome']}"))


# Série do autor: endereço próprio serie/<pasta>/ (carrossel dos livros + catálogo do autor), agrupada pelo campo "autor".
SERIES_SAIDA = RAIZ / "serie"


def pasta_serie(autor):
    sem_acento = unicodedata.normalize("NFD", autor).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", sem_acento).strip("-")


INICIO = (RAIZ / "index.html").read_text(encoding="utf-8")
REMOVER_INICIO = re.compile(
    r'\n\s*(?:<title>.*?</title>|<meta name="description"[^>]*>|<link rel="canonical"[^>]*>|<meta property="og:(?:title|description)"[^>]*>)'
)


def pagina_serie(autor, itens, por_concurso=False):
    """Série do autor: a própria página inicial (carrossel 3D de livros), filtrada pelo autor, com o catálogo dele embaixo."""
    pasta = pasta_serie(autor)
    titulo = f"Livros do concurso {autor}" if por_concurso else f"Série {autor}"
    descricao = (f"Todos os livros para o concurso {autor}: " if por_concurso else f"Livros do professor {autor} para concursos públicos: ") + ", ".join(p["nome"] for p in itens) + "."
    url = f"{BASE}/serie/{pasta}/"
    capa = next((p["capa"] for p in itens if p.get("capa")), "")
    linhas = [
        '<base href="../../">',
        f"<title>{esc(titulo)} — Publicações para concursos públicos</title>",
        f'<meta name="description" content="{esc(descricao)}">',
        f'<link rel="canonical" href="{esc(url)}">',
        f'<meta property="og:title" content="{esc(titulo)}">',
        f'<meta property="og:description" content="{esc(descricao)}">',
        f'<meta property="og:url" content="{esc(url)}">',
        '<meta property="og:locale" content="pt_BR">',
    ]
    if capa:
        imagem = f"{BASE}/{capa}"
        linhas += [
            f'<meta property="og:image" content="{esc(imagem)}">',
            f'<meta property="og:image:alt" content="{esc("Capa de " + itens[0]["nome"])}">',
            '<meta name="twitter:card" content="summary_large_image">',
            f'<meta name="twitter:image" content="{esc(imagem)}">',
        ]
    # Âncoras internas (#concursos, #catalogo-autor…) rolam na página em vez de abrir a página inicial (por causa do <base>).
    linhas.append(
        f"<script>window.{'SERIE_CONCURSO' if por_concurso else 'SERIE_AUTOR'}={json.dumps(autor, ensure_ascii=False)};"
        'document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href^=\'#\']");'
        'if(!a)return;var h=a.getAttribute("href");if(h.length<2)return;var el=document.getElementById(h.slice(1));'
        'if(el){e.preventDefault();el.scrollIntoView();}},true);'
        "</script>"
    )
    corpo = REMOVER_INICIO.sub("", INICIO)
    assert corpo.count('<meta charset="UTF-8">') == 1
    return corpo.replace('<meta charset="UTF-8">', '<meta charset="UTF-8">\n  ' + "\n  ".join(linhas), 1)


if SERIES_SAIDA.exists():
    shutil.rmtree(SERIES_SAIDA)
series = {}
for p in DADOS:
    if p["slug"] in PRECOS and (p.get("autor") or "").strip():  # só o que está na vitrine
        series.setdefault(p["autor"].strip(), []).append(p)
for autor, itens in series.items():
    destino = SERIES_SAIDA / pasta_serie(autor)
    destino.mkdir(parents=True, exist_ok=True)
    (destino / "index.html").write_text(pagina_serie(autor, itens), encoding="utf-8")
    print("gerada:", f"serie/{pasta_serie(autor)}/index.html")

# Série por concurso (índice de todos os livros de um concurso): serie/<sigla>/, filtrada pela sigla do campo "concurso".
SERIES_CONCURSO = ["SES-DF"]
for sigla in SERIES_CONCURSO:
    itens = [p for p in DADOS if p["slug"] in PRECOS and str(p.get("concurso") or "").split(" — ")[0].strip() == sigla]
    if not itens:
        continue
    destino = SERIES_SAIDA / pasta_serie(sigla)
    destino.mkdir(parents=True, exist_ok=True)
    (destino / "index.html").write_text(pagina_serie(sigla, itens, True), encoding="utf-8")
    print("gerada:", f"serie/{pasta_serie(sigla)}/index.html")
