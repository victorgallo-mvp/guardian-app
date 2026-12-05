import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import config from "../src/config/index.js";
import { limparCacheVinculos } from "../src/infra/feeling-hub.cliente.js";
import Mensagem from "../src/dominio/mensagem.modelo.js";
import { construirAtividadeHub, construirDemandaHub, publicarAlertaNoHub, publicarDemandaNoHub } from "../src/core/notificacao/publicador-hub.servico.js";

const grupo = { _id: "g1", nomeGrupo: "XPTO | FEELING MARKETING", idWhatsappGrupo: "120363000000000001@g.us" };
const analise = {
  _id: "a1",
  detectado: {
    gatilho: "risco_cancelamento",
    severidade: "critico",
    confiancaScore: 0.9,
    explicacao: "Cliente mencionou que vai trocar de fornecedor.",
    citacoes: ["vou procurar outro fornecedor"]
  },
  recomendacaoAcao: "Ligar hoje."
};

const resposta = (status, corpo) => ({ ok: status < 400, status, json: async () => corpo });

describe("publicador-hub", () => {
  const original = { ...config.feelingHub };

  beforeEach(() => {
    config.feelingHub.url = "https://hub.exemplo";
    config.feelingHub.apiKey = "fh_teste";
    limparCacheVinculos();
  });

  afterEach(() => {
    Object.assign(config.feelingHub, original);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("monta a atividade com explicação e recomendação", () => {
    const atividade = construirAtividadeHub({ analise, grupo, notificacao: { _id: "n1" } });

    expect(atividade.kind).toBe("alerta");
    expect(atividade.key).toBe("analise:a1");
    expect(atividade.title).toContain("Risco de churn");
    expect(atividade.body).toContain("Cliente mencionou que vai trocar de fornecedor.");
    expect(atividade.body).toContain("Ligar hoje.");
    expect(JSON.stringify(atividade)).not.toContain("vou procurar outro fornecedor");
    expect(atividade.data).toMatchObject({ gatilho: "risco_cancelamento", severidade: "critico", analise_id: "a1" });
  });

  it("envia a mensagem do cliente que originou o alerta, nunca a da equipe", () => {
    const mensagem = { conteudo: "x".repeat(600), remetenteNome: "Carla", recebidaEm: new Date("2026-12-03T13:00:00Z"), isAgencia: false };

    const { data } = construirAtividadeHub({ analise, grupo, mensagem });
    expect(data.trecho).toHaveLength(500);
    expect(data.trecho_autor).toBe("Carla");
    expect(data.trecho_em).toBe("2026-12-03T13:00:00.000Z");

    expect(construirAtividadeHub({ analise, grupo, mensagem: { ...mensagem, isAgencia: true } }).data.trecho).toBeUndefined();
    expect(construirAtividadeHub({ analise, grupo, mensagem: { ...mensagem, conteudo: "" } }).data.trecho).toBeUndefined();
  });

  it("não chama o hub quando a integração está desligada", async () => {
    config.feelingHub.url = null;
    const fetchFalso = vi.fn();
    vi.stubGlobal("fetch", fetchFalso);

    expect(await publicarAlertaNoHub({ analise, grupo })).toBe("desligado");
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("publica a atividade no cliente ligado ao grupo", async () => {
    const fetchFalso = vi
      .fn()
      .mockResolvedValueOnce(resposta(200, { id: 22 }))
      .mockResolvedValueOnce(resposta(201, { event_id: 1 }));
    vi.stubGlobal("fetch", fetchFalso);

    expect(await publicarAlertaNoHub({ analise, grupo })).toBe("publicado");

    const [urlBusca] = fetchFalso.mock.calls[0];
    expect(urlBusca).toBe(`https://hub.exemplo/api/v1/clients/by-ref/guardiao-wpp/${encodeURIComponent(grupo.idWhatsappGrupo)}`);
    const [urlEnvio, opcoes] = fetchFalso.mock.calls[1];
    expect(urlEnvio).toBe("https://hub.exemplo/api/v1/clients/22/activities");
    expect(opcoes.headers.Authorization).toBe("Bearer fh_teste");
    expect(JSON.parse(opcoes.body).kind).toBe("alerta");
  });

  it("ignora grupo sem vínculo e não reconsulta logo em seguida", async () => {
    const fetchFalso = vi.fn().mockResolvedValue(resposta(404, { error: "Nenhum cliente ligado a esse id" }));
    vi.stubGlobal("fetch", fetchFalso);

    expect(await publicarAlertaNoHub({ analise, grupo })).toBe("sem_vinculo");
    expect(await publicarAlertaNoHub({ analise, grupo })).toBe("sem_vinculo");
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("não lança quando o hub falha", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("fora do ar")));

    expect(await publicarAlertaNoHub({ analise, grupo })).toBe("falhou");
  });

  it("monta a demanda juntando as mensagens seguidas do mesmo pedido", () => {
    const demanda = (resumo) => ({ tipo: "reuniao", resumo, chave: "demanda:m1" });
    const mensagens = [
      { conteudo: "Bom dia, conseguimos uma reunião?", remetenteNome: "Carla", recebidaEm: new Date("2026-12-07T13:00:00Z"), isAgencia: false, triagem: { demanda: demanda("Pede reunião") } },
      { conteudo: "Pode ser quinta às 10h", remetenteNome: "Carla", recebidaEm: new Date("2026-12-07T13:02:00Z"), isAgencia: false, triagem: { demanda: demanda("Pede reunião quinta às 10h") } }
    ];

    const atividade = construirDemandaHub({ mensagens, grupo });

    expect(atividade).toMatchObject({
      kind: "demanda",
      key: "demanda:m1",
      title: "Pede reunião quinta às 10h",
      body: "Bom dia, conseguimos uma reunião?\nPode ser quinta às 10h",
      occurred_at: "2026-12-07T13:00:00.000Z"
    });
    expect(atividade.data).toMatchObject({ tipo: "reuniao", mensagens: 2, demanda_em: "2026-12-07T13:00:00.000Z", trecho_autor: "Carla", grupo_jid: grupo.idWhatsappGrupo });
    expect(atividade.data.alerta_em).toBeUndefined();
  });

  it("publica a demanda reaproveitando a chave do pedido aberto pelo mesmo autor", async () => {
    const consulta = (valor) => ({ sort: () => ({ lean: async () => valor }) });
    const anterior = { _id: "m1", conteudo: "Conseguimos uma reunião?", remetenteNome: "Carla", recebidaEm: new Date("2026-12-07T13:00:00Z"), triagem: { demanda: { tipo: "reuniao", resumo: "Pede reunião", chave: "demanda:m1" } } };
    const atual = { _id: "m2", remetenteJid: "5511@s.whatsapp.net", conteudo: "Quinta às 10h", remetenteNome: "Carla", recebidaEm: new Date("2026-12-07T13:02:00Z"), triagem: { demanda: { tipo: "reuniao", resumo: "Pede reunião quinta às 10h", chave: "demanda:m1" } } };
    vi.spyOn(Mensagem, "findOne").mockReturnValue(consulta(anterior));
    const gravar = vi.spyOn(Mensagem, "updateOne").mockResolvedValue({});
    vi.spyOn(Mensagem, "find").mockReturnValue(consulta([anterior, atual]));
    const fetchFalso = vi.fn().mockResolvedValueOnce(resposta(200, { id: 22 })).mockResolvedValueOnce(resposta(201, { event_id: 2 }));
    vi.stubGlobal("fetch", fetchFalso);

    expect(await publicarDemandaNoHub({ mensagem: atual, grupo })).toBe("publicado");

    expect(gravar).toHaveBeenCalledWith({ _id: "m2" }, { $set: { "triagem.demanda.chave": "demanda:m1" } });
    const corpo = JSON.parse(fetchFalso.mock.calls[1][1].body);
    expect(corpo).toMatchObject({ kind: "demanda", key: "demanda:m1", title: "Pede reunião quinta às 10h" });
    expect(corpo.data.mensagens).toBe(2);
  });

  it("não lança quando o envio da demanda falha", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("fora do ar")));

    expect(await publicarDemandaNoHub({ mensagem: { _id: "m9", recebidaEm: new Date() }, grupo })).toBe("falhou");
  });
});
