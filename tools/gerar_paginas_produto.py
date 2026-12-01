"""Gera uma página estática por publicação, com metadados Open Graph próprios.

Robôs de compartilhamento (WhatsApp, Facebook, Telegram etc.) não executam
JavaScript e não enxergam o trecho após o '#'. Por isso cada produto ganha
uma página em produtos/<slug>/index.html, que traz nome, descrição e capa
do produto e redireciona as pessoas para a vitrine.

Uso: python3 tools/gerar_paginas_produto.py   (rodar após node tools/catalogo.mjs gerar)

Lê o catálogo único (data/publicacoes.json) e gera a página de TODOS os produtos, ativos ou
inativos, usando só campos públicos (slug, nome, descricaoCurta, capa). Assim um link já
compartilhado continua funcionando mesmo com o produto desativado.
"""
import html
import json
import pathlib
import shutil

RAIZ = pathlib.Path(__file__).resolve().parent.parent
BASE = "https://accsconsultoria.github.io"  # endereço técnico do GitHub Pages (não exibido ao visitante)
DADOS = json.loads((RAIZ / "data/publicacoes.json").read_text(encoding="utf-8"))["publicacoes"]
SAIDA = RAIZ / "produtos"

if SAIDA.exists():
    shutil.rmtree(SAIDA)

for p, endereco in [(p, s) for p in DADOS for s in [p["slug"], *p.get("slugsAnteriores", [])]]:
    slug = p["slug"]
    nome = html.escape(p["nome"])
    desc = html.escape(p.get("descricaoCurta") or "Publicação digital para concursos públicos.")
    url = f"{BASE}/produtos/{slug}/"
    destino = f"../../catalogo/#/produto/{slug}"
    capa = p.get("capa") or ""
    imagem = f"{BASE}/{capa}" if capa and not capa.startswith("http") else ""
    tags_imagem = (
        f'<meta property="og:image" content="{html.escape(imagem)}">\n'
        f'  <meta name="twitter:card" content="summary_large_image">\n'
        f'  <meta name="twitter:image" content="{html.escape(imagem)}">'
        if imagem else '<meta name="twitter:card" content="summary">'
    )
    pagina = f"""<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{nome} — Catálogo de publicações</title>
  <meta name="description" content="{desc}">
  <link rel="canonical" href="{url}">
  <meta name="robots" content="index, follow">
  <meta property="og:type" content="product">
  <meta property="og:site_name" content="Publicações para concursos públicos">
  <meta property="og:title" content="{nome}">
  <meta property="og:description" content="{desc}">
  <meta property="og:url" content="{url}">
  {tags_imagem}
  <meta http-equiv="refresh" content="0; url={destino}">
  <script>location.replace("{destino}");</script>
</head>
<body>
  <p>Abrindo <a href="{destino}">{nome}</a>…</p>
</body>
</html>
"""
    pasta = SAIDA / endereco  # slug atual ou anterior; o anterior redireciona para o atual
    pasta.mkdir(parents=True)
    (pasta / "index.html").write_text(pagina, encoding="utf-8")
    print("gerada:", f"produtos/{endereco}/index.html")
