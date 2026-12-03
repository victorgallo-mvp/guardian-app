/**
 * Publica no Feeling Hub o alerta que acabou de sair no WhatsApp, pra ele
 * aparecer na linha do tempo do cliente.
 *
 * Nunca lança erro: o hub é um destino secundário e uma falha nele não pode
 * atrapalhar o alerta principal.
 */
import { CATALOGO_GATILHOS } from "../gatilhos/catalogo.gatilhos.js";
import { hubHabilitado, buscarIdClienteDoGrupo, publicarAtividade } from "../../infra/feeling-hub.cliente.js";
import logger from "../../infra/logger.js";

/** Monta o corpo da atividade do hub a partir de uma análise. */
export function construirAtividadeHub({ analise, grupo, notificacao }) {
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
      notificacao_id: notificacao?._id ? String(notificacao._id) : null
    }
  };
}

/**
 * @returns {Promise<"desligado"|"sem_vinculo"|"publicado"|"falhou">}
 */
export async function publicarAlertaNoHub({ analise, grupo, notificacao }) {
  if (!hubHabilitado()) return "desligado";

  try {
    const idCliente = await buscarIdClienteDoGrupo(grupo.idWhatsappGrupo);
    if (!idCliente) return "sem_vinculo";

    await publicarAtividade(idCliente, construirAtividadeHub({ analise, grupo, notificacao }));
    return "publicado";
  } catch (erro) {
    logger.warn("Falha ao publicar alerta no Feeling Hub", { grupoId: grupo._id, erro: erro.message });
    return "falhou";
  }
}
