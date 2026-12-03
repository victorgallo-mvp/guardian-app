/**
 * Cliente do Feeling Hub (cadastro oficial de clientes da agência).
 *
 * O Guardião se identifica no hub como o sistema `guardiao-wpp` e usa o JID
 * do grupo de WhatsApp como id externo do cliente (o "de-para" do hub).
 * Grupo sem vínculo no hub é simplesmente ignorado.
 *
 * A integração é opcional: sem FEELING_HUB_URL e FEELING_HUB_API_KEY ela fica
 * desligada e nenhuma chamada é feita.
 */
import config from "../config/index.js";

export const SISTEMA_HUB = "guardiao-wpp";

const TIMEOUT_MS = 10_000;
const VALIDADE_SEM_VINCULO_MS = 10 * 60 * 1000;

/** JID do grupo → { idCliente (null = sem vínculo), expiraEm } */
const cacheVinculos = new Map();

export function hubHabilitado() {
  return Boolean(config.feelingHub.url && config.feelingHub.apiKey);
}

export async function chamarHub(metodo, caminho, corpo) {
  const resposta = await fetch(`${config.feelingHub.url}/api/v1${caminho}`, {
    method: metodo,
    headers: {
      Authorization: `Bearer ${config.feelingHub.apiKey}`,
      "Content-Type": "application/json"
    },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });

  const dados = await resposta.json().catch(() => null);
  if (!resposta.ok) {
    const erro = new Error(`Feeling Hub respondeu ${resposta.status}: ${dados?.error ?? "sem detalhe"}`);
    erro.status = resposta.status;
    throw erro;
  }
  return dados;
}

/**
 * Id do cliente do hub ligado a um grupo, ou null se não houver vínculo.
 * Vínculo encontrado fica em cache enquanto o processo viver; a ausência de
 * vínculo é reconsultada depois de alguns minutos (alguém pode ligar no hub).
 */
export async function buscarIdClienteDoGrupo(jidGrupo) {
  const emCache = cacheVinculos.get(jidGrupo);
  if (emCache && (emCache.idCliente !== null || emCache.expiraEm > Date.now())) {
    return emCache.idCliente;
  }

  let idCliente = null;
  try {
    const cliente = await chamarHub("GET", `/clients/by-ref/${SISTEMA_HUB}/${encodeURIComponent(jidGrupo)}`);
    idCliente = cliente?.id ?? null;
  } catch (erro) {
    if (erro.status !== 404) throw erro;
  }

  cacheVinculos.set(jidGrupo, { idCliente, expiraEm: Date.now() + VALIDADE_SEM_VINCULO_MS });
  return idCliente;
}

/** Publica uma atividade na linha do tempo do cliente no hub. */
export function publicarAtividade(idCliente, atividade) {
  return chamarHub("POST", `/clients/${idCliente}/activities`, atividade);
}

/** Só para testes. */
export function limparCacheVinculos() {
  cacheVinculos.clear();
}
