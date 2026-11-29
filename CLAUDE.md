# Instruções para o Claude neste repositório

Site estático (GitHub Pages) de livros digitais para concursos, com checkout no Cloudflare Worker (`worker/`).
O proprietário administra a loja **por conversa**. Siga `CATALOGO.md` (catálogo e administração) e `CHECKOUT.md` (pagamento e entrega).

## Regras que não podem ser quebradas

- **Nunca** faça commit, push, merge na `main` ou deploy sem autorização expressa do proprietário na conversa.
- **Nunca** coloque PDFs de venda ou credenciais no Git (o repositório inteiro é público no GitHub Pages). PDFs de venda ficam só no R2 privado.
- **Nunca** invente preço, texto de produto, capa, PDF, depoimento, telefone ou resultado de teste.
- **Nunca** use credenciais de produção nem faça pagamento real.
- O catálogo tem uma única fonte: `data/publicacoes.json`. **Nunca edite à mão** `data/vitrine.json` nem `worker/src/catalogo-gerado.js`.
- Preço sempre em **centavos inteiros** (`precoCentavos`), nunca em texto ou com casas decimais.
- Não exponha a sigla da marca anterior em endereços apresentados ao comprador (veja `CHECKOUT.md`).
- Integração Mercado Pago: não migre para Orders nem descarte Preferências sem documentação oficial (veja `CHECKOUT.md`).

## Ao alterar o catálogo (cadastro, preço, situação, capa, PDF)

1. Identifique o produto (`node tools/catalogo.mjs listar`) e confira se já existe.
2. Para PDF: registre chave `<slug>/<nome>.pdf`, nome, `bytes` e `sha256` (`node tools/catalogo.mjs pdf <arquivo>`).
3. Edite `data/publicacoes.json` (reais → centavos com `node tools/catalogo.mjs centavos "89,90"`).
4. Rode `node tools/catalogo.mjs gerar`, `node tools/catalogo.mjs verificar`, `python3 tools/gerar_paginas_produto.py`,
   `node tools/verificar-repositorio.mjs` e `cd worker && npm test`.
5. Mostre o diff e o resumo (`listar`) e **peça autorização** antes de commit, merge ou deploy.
