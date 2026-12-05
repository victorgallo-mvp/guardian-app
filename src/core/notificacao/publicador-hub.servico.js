/**
 * Publica no Feeling Hub o alerta que acabou de sair no WhatsApp, pra ele
 * aparecer na linha do tempo do cliente.
 *
 * Nunca lança erro: o hub é um destino secundário e uma falha nele não pode
 * atrapalhar o alerta principal.
 */
import { CATALOGO_GATILHOS } from "../gatilhos/catalogo.gatilhos.js";
import { hubHabilitado, buscarIdClienteDoGrupo, publicarAtividade } from "../../infra/feeling-hub.cliente.js";
import Mensagem from "../../dominio/mensagem.modelo.js";
import logger from "../../infra/logger.js";

const LIMITE_TRECHO = 500;
// Mensagens do mesmo autor com pedido, separadas por até este intervalo, formam uma demanda só.
const JANELA_MESMA_DEMANDA_MS = 30 * 60 * 1000;
// Até onde voltar pra reunir as mensagens de um pedido (limita a consulta ao índice por data).
const JANELA_BUSCA_PEDIDO_MS = 6 * 60 * 60 * 1000;

/** Mensagem do cliente que originou o alerta, pra quem lê no hub saber o que foi pedido. */
function trechoDoCliente(mensagem) {
  const texto = mensagem?.conteudo?.trim();
  if (!texto || mensagem.isAgencia === true) return {};

  return {
    trecho: texto.length > LIMITE_TRECHO ? `${texto.slice(0, LIMITE_TRECHO - 1)}…` : texto,
    trecho_autor: mensagem.remetenteNome || null,
    trecho_em: mensagem.recebidaEm ? new Date(mensagem.recebidaEm).toISOString() : null
  };
}

/** Monta o corpo da atividade do hub a partir de uma análise. */
export function construirAtividadeHub({ analise, grupo, notificacao, mensagem }) {
  const { detectado } = analise;
  const nomeGatilho = CATALOGO_GATILHOS[detectado.gatilho]?.nome ?? detectado.gatilho;

  const partes = [detectado.explicacao];
  if (analise.recomendacaoAcao) partes.push(`Recomendação: ${analise.recomendacaoAcao}`);

  return {
    kind: "alerta",
    // Identifica o alerta no hub: reenviar com a mesma chave atualiza em vez de duplicar.
    ...(analise._id ? { key: `analise:${analise._id}` } : {}),
    title: `${nomeGatilho} no grupo de WhatsApp`,
    body: partes.join("\n\n"),
    data: {
      gatilho: detectado.gatilho,
      severidade: detectado.severidade,
      confianca: detectado.confiancaScore,
      grupo: grupo.nomeGrupo,
      grupo_jid: grupo.idWhatsappGrupo,
      analise_id: analise._id ? String(analise._id) : null,
      notificacao_id: notificacao?._id ? String(notificacao._id) : null,
      ...trechoDoCliente(mensagem)
    }
  };
}

/**
 * @returns {Promise<"desligado"|"sem_vinculo"|"publicado"|"falhou">}
 */
export async function publicarAlertaNoHub({ analise, grupo, notificacao, mensagem }) {
  if (!hubHabilitado()) return "desligado";

  try {
    const idCliente = await buscarIdClienteDoGrupo(grupo.idWhatsappGrupo);
    if (!idCliente) return "sem_vinculo";

    await publicarAtividade(idCliente, construirAtividadeHub({ analise, grupo, notificacao, mensagem }));
    return "publicado";
  } catch (erro) {
    logger.warn("Falha ao publicar alerta no Feeling Hub", { grupoId: grupo._id, erro: erro.message });
    return "falhou";
  }
}

/**
 * Monta a atividade "demanda" do hub: um pedido comum do cliente (reunião,
 * material, alteração...), que não é alerta e não vai para o WhatsApp.
 *
 * @param {object[]} mensagens - mensagens do pedido, da mais antiga pra mais nova
 */
export function construirDemandaHub({ mensagens, grupo }) {
  const primeira = mensagens[0];
  const ultima = mensagens[mensagens.length - 1];
  const texto = mensagens.map((m) => m.conteudo?.trim()).filter(Boolean).join("\n");
  const ocorreuEm = new Date(primeira.recebidaEm).toISOString();

  return {
    kind: "demanda",
    // Mesma chave em todas as mensagens do pedido: o hub atualiza em vez de duplicar.
    key: primeira.triagem.demanda.chave,
    title: ultima.triagem.demanda.resumo,
    body: texto,
    occurred_at: ocorreuEm,
    data: {
      tipo: primeira.triagem.demanda.tipo,
      grupo: grupo.nomeGrupo,
      grupo_jid: grupo.idWhatsappGrupo,
      demanda_em: ocorreuEm,
      mensagens: mensagens.length,
      ...trechoDoCliente({ ...primeira, conteudo: texto })
    }
  };
}

// As demandas saem uma de cada vez: cada escrita no hub dispara webhooks do lado de lá.
let filaDemandas = Promise.resolve();

async function enviarDemanda({ mensagem, grupo }) {
  const idCliente = await buscarIdClienteDoGrupo(grupo.idWhatsappGrupo);
  if (!idCliente) return "sem_vinculo";

  const anterior = await Mensagem.findOne({
    grupoId: grupo._id,
    remetenteJid: mensagem.remetenteJid,
    _id: { $ne: mensagem._id },
    "triagem.demanda.chave": { $ne: null },
    recebidaEm: { $gte: new Date(new Date(mensagem.recebidaEm).getTime() - JANELA_MESMA_DEMANDA_MS), $lte: mensagem.recebidaEm }
  })
    .sort({ recebidaEm: -1 })
    .lean();

  const chave = anterior?.triagem.demanda.chave ?? `demanda:${mensagem._id}`;
  await Mensagem.updateOne({ _id: mensagem._id }, { $set: { "triagem.demanda.chave": chave } });

  const mensagens = await Mensagem.find({
    grupoId: grupo._id,
    recebidaEm: { $gte: new Date(new Date(mensagem.recebidaEm).getTime() - JANELA_BUSCA_PEDIDO_MS) },
    "triagem.demanda.chave": chave
  })
    .sort({ recebidaEm: 1 })
    .lean();
  await publicarAtividade(idCliente, construirDemandaHub({ mensagens, grupo }));
  return "publicado";
}

/**
 * Publica no hub o pedido identificado na triagem de uma mensagem. Nunca lança.
 * @returns {Promise<"desligado"|"sem_vinculo"|"publicado"|"falhou">}
 */
export function publicarDemandaNoHub({ mensagem, grupo }) {
  if (!hubHabilitado()) return Promise.resolve("desligado");

  const resultado = filaDemandas.then(() =>
    enviarDemanda({ mensagem, grupo }).catch((erro) => {
      logger.warn("Falha ao publicar demanda no Feeling Hub", { grupoId: grupo._id, erro: erro.message });
      return "falhou";
    })
  );
  filaDemandas = resultado;
  return resultado;
}
