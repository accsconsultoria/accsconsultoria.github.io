#!/usr/bin/env node
/* Trava: PDFs de venda e credenciais nunca entram no Git (o repositório é publicado inteiro no GitHub Pages).

   node tools/verificar-repositorio.mjs            confere os arquivos versionados e os novos não ignorados (working tree)
   node tools/verificar-repositorio.mjs --staged   confere só o que está preparado para o commit (uso do pre-commit)

   Regras:
   - PDF só é aceito em previews/ e somente se estiver citado como "previa" de um produto do catálogo.
     Os PDFs vendidos ficam exclusivamente no R2 privado.
   - Arquivos de credenciais (.env, .dev.vars, chaves privadas etc.) são recusados.
   - Conteúdo com aparência de token do Mercado Pago, chave do Resend, chave privada ou segredo atribuído em texto
     é recusado. Só usa módulos nativos do Node. */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = resolve(fileURLToPath(new URL("..", import.meta.url)));

export const PADROES = [
  ["token do Mercado Pago", /\b(?:APP_USR|TEST)-\d{6,}-\d{6,}-[a-f0-9]{24,}-\d+\b/],
  ["token do Mercado Pago em cabeçalho", /Bearer\s+(?:APP_USR|TEST)-\d{6,}/],
  ["chave do Resend", /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}\b/],
  ["chave privada", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["segredo atribuído em texto", /\b(?:MP_ACCESS_TOKEN|MP_WEBHOOK_SECRET|MP_CLIENT_SECRET|RESEND_API_KEY|CLOUDFLARE_API_TOKEN)\b\s*[=:]\s*["'][^"'\s]{16,}["']/]
];

const BINARIOS = /\.(?:jpe?g|png|webp|gif|ico|woff2?|ttf|otf|zip|gz)$/i;

export const arquivoDeCredencial = (caminho) => {
  const nome = caminho.split("/").pop().toLowerCase();
  if (nome === ".dev.vars" || nome === ".envrc") return true;
  if (/^\.env(?:\..+)?$/.test(nome) && !/\.(?:example|sample)$/.test(nome)) return true;
  if (/\.(?:pem|key|p12|pfx)$/.test(nome)) return true;
  return /^credentials.*\.json$/.test(nome);
};

/* caminhos: lista de arquivos; ler(caminho) devolve o conteúdo (texto) ou null; previas: prévias autorizadas. */
export const verificarArquivos = (caminhos, { ler, previas = new Set() }) => {
  const problemas = [];
  for (const caminho of caminhos) {
    if (/\.pdf$/i.test(caminho)) {
      if (!/^previews\/[\w.-]+\.pdf$/i.test(caminho)) problemas.push(`${caminho}: PDF fora de previews/ (PDFs de venda ficam só no R2 privado)`);
      else if (!previas.has(caminho)) problemas.push(`${caminho}: prévia não citada como "previa" de nenhum produto do catálogo`);
      continue;
    }
    if (arquivoDeCredencial(caminho)) {
      problemas.push(`${caminho}: arquivo de credenciais não pode ser versionado`);
      continue;
    }
    if (BINARIOS.test(caminho)) continue;
    const conteudo = ler(caminho);
    if (typeof conteudo !== "string") continue;
    for (const [rotulo, padrao] of PADROES) if (padrao.test(conteudo)) problemas.push(`${caminho}: possível ${rotulo}`);
  }
  return problemas;
};

const git = (args) => execFileSync("git", args, { cwd: RAIZ, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

export const previasDoCatalogo = (textoFonte) => {
  try {
    const fonte = JSON.parse(textoFonte);
    return new Set((fonte.publicacoes || []).map((p) => p && p.previa).filter((v) => typeof v === "string" && v));
  } catch {
    return new Set();
  }
};

export const principal = (args) => {
  const preparado = args.includes("--staged");
  const caminhos = (preparado
    ? git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"])
    : git(["ls-files", "-co", "--exclude-standard", "-z"]) // versionados + novos ainda não ignorados
  ).split("\0").filter(Boolean);

  const lerIndice = (c) => { try { return git(["show", `:${c}`]); } catch { return null; } };
  const lerDisco = (c) => {
    try { return statSync(join(RAIZ, c)).size > 5 * 1024 * 1024 ? null : readFileSync(join(RAIZ, c), "utf8"); } catch { return null; }
  };
  const ler = preparado ? lerIndice : lerDisco;
  const fonte = (preparado ? lerIndice("data/publicacoes.json") : null) ?? lerDisco("data/publicacoes.json") ?? "{}";

  const problemas = verificarArquivos(caminhos, { ler, previas: previasDoCatalogo(fonte) });
  for (const p of problemas) console.error(`BLOQUEADO: ${p}`);
  if (problemas.length) {
    console.error("Nada de PDF de venda nem credencial no Git. Veja CATALOGO.md.");
    return 1;
  }
  console.log(`OK: ${caminhos.length} arquivo(s) conferido(s), sem PDF de venda nem credencial.`);
  return 0;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = principal(process.argv.slice(2));
}
