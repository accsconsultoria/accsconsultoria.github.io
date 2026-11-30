# Catálogo de publicações para concursos públicos

Site estático publicado pelo GitHub Pages. O endereço técnico do site é o nome do repositório.

## Estrutura

- `index.html`: página inicial (apresentação editorial, publicações recentes e informações sobre as publicações).
- `catalogo/index.html`: catálogo com busca, áreas profissionais e ordenação; páginas individuais em `catalogo/#/produto/<slug>` e prévias em `catalogo/#/previa/<slug>`.
- `assets/editorial.css` e `assets/editorial.js`: identidade visual e funções compartilhadas pelas duas páginas.
- `data/publicacoes.json`: **catálogo único** da loja (fonte): textos, capa, categoria, situação (`ativo`), preço em centavos (`precoCentavos`) e PDFs de entrega no R2 (`arquivos`). A última publicação do arquivo aparece como o lançamento mais recente. Veja `CATALOGO.md`.
- `data/vitrine.json` e `worker/src/catalogo-gerado.js`: catálogos **gerados** a partir da fonte (vitrine do site e catálogo de venda do Worker). Nunca edite à mão.
- `tools/catalogo.mjs` e `tools/verificar-repositorio.mjs`: validação e geração do catálogo, e trava contra PDFs de venda e credenciais no Git.
- `assets/capas/`: capas das publicações (JPG, 1200 × 1600 px, proporção 3:4, até 300 KB).
- `previews/`: PDFs de prévia autorizados. Nunca coloque aqui o material completo: tudo o que está no repositório fica público.
- `produtos/<slug>/`: páginas de compartilhamento, com título, descrição e capa de cada publicação.
- `legado/` e `campanhas/`: arquivos antigos, fora da navegação do site.

## Cadastrar uma publicação

O procedimento completo (inclusive preço, situação e PDFs, e a administração por conversa com o Claude) está em `CATALOGO.md`. Em resumo:

1. Coloque a capa em `assets/capas/` e, se houver, a prévia autorizada em `previews/`. **PDFs de venda nunca entram no repositório**: ficam no R2 privado.
2. Acrescente ou edite o objeto em `publicacoes` de `data/publicacoes.json`, com os campos descritos no próprio arquivo. As áreas disponíveis são `saude`, `administracao-publica`, `direito` e `outras`.
3. Rode `node tools/catalogo.mjs gerar`, `node tools/catalogo.mjs verificar` e `python3 tools/gerar_paginas_produto.py`.
4. Rode os testes (`cd worker && npm test`) e revise o diff antes de publicar.

## Contato exibido no site

O e-mail e o número de WhatsApp ficam em `assets/editorial.js` (`CONFIG`) e nos rodapés de `index.html` e `catalogo/index.html`.

## Visualizador de prévia

Usa PDF.js 3.11.174, carregado do cdnjs somente quando uma prévia é aberta. Se a biblioteca não carregar, a página oferece o botão "Abrir em nova aba".

## Checkout online

Compra por cartão de crédito e Pix com entrega automática por e-mail (Mercado Pago Checkout Pro + Cloudflare Workers).
Veja `CHECKOUT.md` e a pasta `worker/`. Sem configuração, o site segue apenas com a consulta pelo WhatsApp.
