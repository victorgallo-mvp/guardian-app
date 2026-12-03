#!/usr/bin/env node
/**
 * Liga os grupos monitorados aos clientes do Feeling Hub (o "de-para").
 *
 * Passo 1, só leitura: gera um CSV com a sugestão de par para cada grupo.
 *   node scripts/hub-vincular.js sugerir de-para-hub.csv
 *
 * Você revisa o CSV: a coluna `hub_id` é o que vale. Apague o id pra não
 * ligar, ou preencha com o id certo do hub.
 *
 * Passo 2, grava no hub: liga cada linha que tem `hub_id`.
 *   node scripts/hub-vincular.js aplicar de-para-hub.csv
 *
 * A ligação usa PUT /clients/{id}/refs/guardiao-wpp, que nunca cria cliente.
 * Um cliente pode ter mais de um grupo: repita o mesmo `hub_id` nas linhas.
 * Variáveis usadas: MONGO_URI, CLIENT_ID, FEELING_HUB_URL, FEELING_HUB_API_KEY.
 */
import { readFileSync, writeFileSync } from "node:fs";
import dotenv from "dotenv";
import mongoose from "mongoose";

dotenv.config();

const SISTEMA = "guardiao-wpp";
const IGNORADAS = new Set(
  "feeling mkt marketing digital x e de da do grupo atendimento meta ads google gmn agencia cliente".split(" ")
);

function exigir(nome) {
  const valor = process.env[nome];
  if (!valor) throw new Error(`Variável ${nome} não definida`);
  return valor;
}

async function hub(metodo, caminho, corpo) {
  const base = exigir("FEELING_HUB_URL").replace(/\/+$/, "");
  const resposta = await fetch(`${base}/api/v1${caminho}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${exigir("FEELING_HUB_API_KEY")}`, "Content-Type": "application/json" },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    signal: AbortSignal.timeout(30_000)
  });
  const dados = await resposta.json().catch(() => null);
  if (!resposta.ok) throw new Error(`${metodo} ${caminho} → ${resposta.status} ${dados?.error ?? ""}`);
  return dados;
}

const palavras = (texto) =>
  texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((p) => p && !IGNORADAS.has(p));

/** Sugere o cliente do hub para um grupo: "certo", "provavel" ou "sem_par". */
export function sugerirPar(nomeGrupo, clientesHub) {
  const doGrupo = palavras(nomeGrupo);
  const conjunto = new Set(doGrupo);

  // Certo: todas as palavras do nome no hub aparecem no nome do grupo, sem empate.
  const contidos = clientesHub
    .map((c) => ({ c, p: palavras(c.name) }))
    .filter(({ p }) => p.length && p.every((x) => conjunto.has(x)));
  const maior = Math.max(0, ...contidos.map(({ p }) => p.length));
  const melhores = contidos.filter(({ p }) => p.length === maior);
  if (melhores.length === 1) return { situacao: "certo", cliente: melhores[0].c };

  // Provável: a primeira palavra bate (ou uma é prefixo da outra) com um único cliente.
  const primeira = doGrupo[0];
  const parecidos = primeira
    ? clientesHub.filter((c) => {
        const p = palavras(c.name)[0];
        return p && (p.startsWith(primeira) || primeira.startsWith(p)) && Math.min(p.length, primeira.length) >= 3;
      })
    : [];
  if (parecidos.length === 1) return { situacao: "provavel", cliente: parecidos[0] };

  return { situacao: "sem_par", cliente: null };
}

const csv = (valor) => `"${String(valor ?? "").replaceAll('"', '""')}"`;

function lerCsv(caminho) {
  const [cabecalho, ...linhas] = readFileSync(caminho, "utf8").trim().split("\n");
  const colunas = cabecalho.split(",").map((c) => c.replaceAll('"', "").trim());
  return linhas.map((linha) => {
    const valores = [...linha.matchAll(/"((?:[^"]|"")*)"|([^,]+)|(?<=,)(?=,|$)/g)].map((m) =>
      (m[1] ?? m[2] ?? "").replaceAll('""', '"').trim()
    );
    return Object.fromEntries(colunas.map((c, i) => [c, valores[i] ?? ""]));
  });
}

async function sugerir(arquivo) {
  await mongoose.connect(exigir("MONGO_URI"), { serverSelectionTimeoutMS: 15_000 });
  const grupos = await mongoose.connection.db
    .collection("grupos")
    .find({ clientId: exigir("CLIENT_ID"), ativo: true, tipo: { $ne: "interno" } })
    .project({ nomeGrupo: 1, idWhatsappGrupo: 1 })
    .sort({ nomeGrupo: 1 })
    .toArray();
  await mongoose.disconnect();

  const clientes = await hub("GET", "/clients");
  const contagem = { certo: 0, provavel: 0, sem_par: 0 };
  const linhas = ["situacao,grupo,hub_id,hub_nome,hub_status,grupo_jid"];
  for (const g of grupos) {
    const { situacao, cliente } = sugerirPar(g.nomeGrupo, clientes);
    contagem[situacao]++;
    linhas.push(
      [situacao, g.nomeGrupo, cliente?.id ?? "", cliente?.name ?? "", cliente?.status ?? "", g.idWhatsappGrupo]
        .map(csv)
        .join(",")
    );
  }
  writeFileSync(arquivo, linhas.join("\n") + "\n");
  console.log(`${grupos.length} grupos, ${clientes.length} clientes no hub:`, contagem);
  console.log(`Revise ${arquivo} e depois rode: node scripts/hub-vincular.js aplicar ${arquivo}`);
}

async function aplicar(arquivo) {
  const linhas = lerCsv(arquivo).filter((l) => l.hub_id && l.grupo_jid);
  let ligados = 0;
  for (const l of linhas) {
    try {
      await hub("PUT", `/clients/${l.hub_id}/refs/${SISTEMA}`, { external_id: l.grupo_jid });
      ligados++;
    } catch (erro) {
      console.error(`  falhou: ${l.grupo} → ${l.hub_id}: ${erro.message}`);
    }
  }
  console.log(`${ligados} de ${linhas.length} grupos ligados no hub.`);
}

const [comando, arquivo] = process.argv.slice(2);
if (comando === "sugerir" && arquivo) await sugerir(arquivo);
else if (comando === "aplicar" && arquivo) await aplicar(arquivo);
else if (comando) {
  console.error("Uso: node scripts/hub-vincular.js <sugerir|aplicar> <arquivo.csv>");
  process.exitCode = 1;
}
