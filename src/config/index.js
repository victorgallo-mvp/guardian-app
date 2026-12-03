/**
 * Carrega, valida e expõe a configuração da aplicação.
 *
 * Lê variáveis de ambiente (via dotenv) e valida com Zod, garantindo que
 * o processo falhe rápido (fail-fast) se faltar alguma variável essencial,
 * em vez de quebrar silenciosamente em produção.
 *
 * Também carrega `cliente.yaml` como configuração de referência do cliente
 * atual (usado por scripts de cadastro e como fallback).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import dotenv from "dotenv";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const esquemaEnv = z.object({
  MONGO_URI: z.string().min(1, "MONGO_URI é obrigatório"),

  ANTHROPIC_API_KEY: z.string().min(1, "ANTHROPIC_API_KEY é obrigatório"),
  MODELO_TRIAGEM: z.string().default("claude-haiku-4-5"),
  MODELO_ANALISE: z.string().default("claude-sonnet-4-5"),

  GROQ_API_KEY: z.string().optional(),

  EVOLUTION_API_URL: z.string().url("EVOLUTION_API_URL deve ser uma URL válida"),
  EVOLUTION_API_KEY: z.string().min(1, "EVOLUTION_API_KEY é obrigatório"),
  EVOLUTION_INSTANCE_NAME: z.string().min(1, "EVOLUTION_INSTANCE_NAME é obrigatório"),
  NOTIFICACAO_GRUPO_JID: z.string().min(1, "NOTIFICACAO_GRUPO_JID é obrigatório"),

  CLIENT_ID: z.string().min(1, "CLIENT_ID é obrigatório"),

  LIMITE_CUSTO_DIARIO_USD: z.coerce.number().positive().default(5),
  ADMIN_TOKEN: z.string().min(8, "ADMIN_TOKEN deve ter pelo menos 8 caracteres"),

  JWT_SECRET: z.string().min(16).optional(),
  DASHBOARD_EMAIL: z.string().email().optional(),
  DASHBOARD_SENHA: z.string().min(6).optional(),
  CORS_ORIGIN: z.string().optional().default("*"),

  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  LOG_LEVEL: z.string().default("info"),

  WEBHOOK_URL_BASE: z.string().url("WEBHOOK_URL_BASE deve ser uma URL válida"),

  // Canal externo pra alertas operacionais (queda do WhatsApp): POST JSON
  ALERTA_WEBHOOK_URL: z.string().url("ALERTA_WEBHOOK_URL deve ser uma URL válida").optional(),

  // Feeling Hub (opcional): publica os alertas na linha do tempo do cliente
  FEELING_HUB_URL: z.string().url("FEELING_HUB_URL deve ser uma URL válida").optional(),
  FEELING_HUB_API_KEY: z.string().min(1).optional()
});

function carregarEnv() {
  const resultado = esquemaEnv.safeParse(process.env);

  if (!resultado.success) {
    const erros = resultado.error.issues
      .map((problema) => `  - ${problema.path.join(".")}: ${problema.message}`)
      .join("\n");
    throw new Error(`Configuração inválida. Verifique seu .env:\n${erros}`);
  }

  return resultado.data;
}

function carregarConfigCliente() {
  const caminho = path.join(__dirname, "cliente.yaml");
  const conteudo = readFileSync(caminho, "utf-8");
  return parseYaml(conteudo);
}

const env = carregarEnv();
const clienteYaml = carregarConfigCliente();

const config = {
  mongo: {
    uri: env.MONGO_URI
  },

  anthropic: {
    apiKey: env.ANTHROPIC_API_KEY,
    modeloTriagem: env.MODELO_TRIAGEM,
    modeloAnalise: env.MODELO_ANALISE
  },

  groq: {
    apiKey: env.GROQ_API_KEY ?? null
  },

  evolution: {
    apiUrl: env.EVOLUTION_API_URL,
    apiKey: env.EVOLUTION_API_KEY,
    instanceName: env.EVOLUTION_INSTANCE_NAME
  },

  notificacao: {
    grupoJid: env.NOTIFICACAO_GRUPO_JID
  },

  clientId: env.CLIENT_ID,
  clienteReferencia: clienteYaml,

  limites: {
    custoDiarioUsd: env.LIMITE_CUSTO_DIARIO_USD
  },

  admin: {
    token: env.ADMIN_TOKEN
  },

  dashboard: {
    jwtSecret: env.JWT_SECRET ?? env.ADMIN_TOKEN,
    email: env.DASHBOARD_EMAIL ?? "admin@guardiao.wpp",
    senha: env.DASHBOARD_SENHA ?? env.ADMIN_TOKEN,
    corsOrigin: env.CORS_ORIGIN
  },

  servidor: {
    porta: env.PORT,
    ambiente: env.NODE_ENV,
    nivelLog: env.LOG_LEVEL
  },

  webhookUrlBase: env.WEBHOOK_URL_BASE,

  alertas: {
    webhookUrl: env.ALERTA_WEBHOOK_URL ?? null
  },

  feelingHub: {
    url: env.FEELING_HUB_URL?.replace(/\/+$/, "") ?? null,
    apiKey: env.FEELING_HUB_API_KEY ?? null
  }
};

export default config;
