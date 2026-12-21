# Catálogo da loja e administração por conversa

O catálogo tem **uma única fonte**, versionada no GitHub: `data/publicacoes.json`. Tudo o mais é gerado a partir dela.

| Arquivo | Papel | Quem edita |
|---|---|---|
| `data/publicacoes.json` | **Fonte única**: textos, capa, categoria, situação, preço e PDFs de entrega | Você ou o Claude, a pedido |
| `data/vitrine.json` | Vitrine do site: só produtos **ativos**, só campos públicos, preço formatado | Gerado (`node tools/catalogo.mjs gerar`) |
| `worker/src/catalogo-gerado.js` | Catálogo de venda do Worker: só ativos **com preço e PDF**; embutido no deploy | Gerado |
| `produtos/<slug>/index.html` | Páginas de compartilhamento (Open Graph) de **todos** os produtos, inclusive inativos (links já compartilhados continuam funcionando) | Gerado (`python3 tools/gerar_paginas_produto.py`) |

O site (página inicial e catálogo) lê **somente** `data/vitrine.json`. O Worker cobra **somente** o preço de `catalogo-gerado.js`.
Como os dois saem da mesma fonte, o preço exibido é sempre o preço cobrado. O navegador nunca envia preço.

## Campos de cada produto

| Requisito | Campo | Regra |
|---|---|---|
| Código único | `slug` | Minúsculas, números e hífens (`farmaceutico-bioquimico`). Não se repete. |
| Nome comercial | `nome` | Obrigatório. Também é o título no Mercado Pago e no e-mail. |
| Descrição | `descricaoCurta` (e `apresentacao`, `conteudo`, `sumario`…) | `descricaoCurta` obrigatória para produto ativo. |
| Preço em reais | `precoCentavos` | **Inteiro em centavos** (`8990` = R$ 89,90), entre 100 e 1.000.000. `null` = sem preço. |
| Capa | `capa` | `assets/capas/<nome>.jpg` (ou .png/.webp), proporção 3:4. O arquivo precisa existir. |
| Categoria | `area` | `saude`, `administracao-publica`, `direito` ou `outras`. |
| PDF e identificador no R2 | `arquivos` | Lista de `{ "chave": "<slug>.pdf", "nome": "Coleção completa", "bytes": 123, "sha256": "…" }`. O PDF fica **solto na raiz do bucket**, sem pasta: `<slug>.pdf` ou, em volumes, `<slug>-vol-NN.pdf` (ex.: `<slug>-vol-01.pdf`). |
| Situação | `ativo` | `true` = aparece na vitrine; `false` = oculto da vitrine e da venda, **com todos os dados preservados**. |

**Venda online** só acontece para produto **ativo + com preço + com ao menos um PDF**. Produto ativo sem preço ou sem PDF aparece na vitrine e é solicitado por e-mail (o site não usa WhatsApp).

## Administração por conversa

Você pede em português, por exemplo:

- "Cadastre o livro de Farmácia por R$ 89,90."
- "Altere o preço do livro de Fonoaudiologia para R$ 69,90."
- "Desative temporariamente o livro de Veterinária."
- "Atualize a capa do livro de Nutricionista."

O Claude segue sempre estes passos, nesta ordem:

1. **Identificar o produto** pelo nome ou código (`node tools/catalogo.mjs listar`). Se houver dúvida entre dois produtos, pergunta.
2. **Conferir se já existe cadastro.** Produto novo exige os textos (nome, descrição, categoria) **fornecidos por você**: nada é inventado.
3. **Conferir o PDF.** O PDF de venda não entra no Git. Você envia o arquivo à sessão (ou informa tamanho e SHA-256), e o Claude registra a chave no R2, o tamanho e o SHA-256 (`node tools/catalogo.mjs pdf <arquivo.pdf>`). O envio ao R2 é feito por você (painel da Cloudflare ou `wrangler r2 object put`) enquanto não houver acesso autorizado.
4. **Atualizar a fonte** `data/publicacoes.json`. Valores em reais são convertidos com `node tools/catalogo.mjs centavos "89,90"`.
5. **Gerar e verificar**: `node tools/catalogo.mjs gerar`, `node tools/catalogo.mjs verificar` e `python3 tools/gerar_paginas_produto.py`. A verificação confere a associação produto ↔ PDF (a chave precisa estar na pasta do produto), preço, situação, capa e se os derivados correspondem à fonte.
6. **Executar os testes**: `node tools/verificar-repositorio.mjs` e `cd worker && npm test`.
7. **Mostrar as alterações**: o diff da fonte, da vitrine e do catálogo do Worker, com o resumo de `listar`.
8. **Pedir sua autorização antes de publicar.** Nada é commitado, mesclado ou publicado sem o seu "sim".

Exemplos de tradução do pedido para o catálogo:

| Pedido | Alteração |
|---|---|
| Cadastrar por R$ 89,90 | Novo objeto com `ativo: true`, `precoCentavos: 8990` e os textos que você fornecer |
| Alterar preço para R$ 69,90 | `precoCentavos: 6990` |
| Desativar temporariamente | `ativo: false` (nada é apagado; sai da vitrine e da venda, e a página de compartilhamento é preservada) |
| Reativar | `ativo: true` |
| Atualizar a capa | Nova imagem em `assets/capas/` e `capa` apontando para ela (a antiga só é removida com sua autorização) |
| Novo PDF ou novo volume | Novo item em `arquivos`, com chave, nome, tamanho e SHA-256 |

## Publicar: o que exige sua autorização

Cada passo abaixo só acontece depois da sua autorização expressa:

1. **Commit e push** da alteração na branch de trabalho.
2. **Merge** na `main`: atualiza a vitrine do site (GitHub Pages).
3. **Deploy do Worker**: atualiza o catálogo de venda (preço e PDFs). Sem deploy, o servidor continua com o catálogo anterior. Por segurança, um produto que está à venda só deve ter o preço alterado com merge **e** deploy na mesma janela.

## Trava contra PDFs de venda e credenciais no Git

O repositório é publicado inteiro pelo GitHub Pages. Por isso há três camadas:

| Camada | O que faz |
|---|---|
| `.gitignore` | Ignora `*.pdf` (exceto `previews/*.pdf`), `.env*`, `.dev.vars` e chaves, evitando o `git add` acidental |
| `.githooks/pre-commit` | Antes de cada commit, roda `tools/verificar-repositorio.mjs --staged` e `tools/catalogo.mjs verificar`. Ativar uma vez por clone: `git config core.hooksPath .githooks` |
| `.github/workflows/verificar-catalogo.yml` | No GitHub, em todo push e pull request, roda as mesmas verificações. Só leitura, sem segredos e sem deploy |

`tools/verificar-repositorio.mjs` recusa: PDF fora de `previews/`; prévia não citada no campo `previa` de algum produto; arquivos `.env`, `.dev.vars`, `.pem`, `.key`, `credentials*.json`; e conteúdo com aparência de token do Mercado Pago, chave do Resend, chave privada ou segredo atribuído em texto.

## Comandos

```bash
node tools/catalogo.mjs listar            # situação, preço, PDFs e venda online de cada produto
node tools/catalogo.mjs centavos "89,90"  # 8990
node tools/catalogo.mjs pdf volume-01.pdf # {"bytes":…, "sha256":"…"} (não copia nem envia o arquivo)
node tools/catalogo.mjs gerar             # valida e regrava vitrine e catálogo do Worker
node tools/catalogo.mjs verificar         # valida e confere se os derivados estão atualizados
node tools/verificar-repositorio.mjs      # trava: nenhum PDF de venda nem credencial
python3 tools/gerar_paginas_produto.py    # páginas de compartilhamento de todos os produtos
cd worker && npm test                     # testes automatizados (inclui test/catalogo.test.mjs)
```

## Limitações atuais

- O Claude ainda **não confere a existência do PDF no R2** (não há credencial da Cloudflare na sessão). A integridade fica registrada no catálogo (tamanho e SHA-256) para ser conferida na homologação.
- Até haver preço e PDF, nenhum produto é vendido online: o catálogo do Worker está vazio de propósito.
- `worker/catalog.example.json` documenta o formato antigo de `CATALOG_JSON` (hoje só para testes); pode ser removido com sua autorização.
