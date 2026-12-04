import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import config from "../src/config/index.js";
import { limparCacheVinculos } from "../src/infra/feeling-hub.cliente.js";
import { construirAtividadeHub, publicarAlertaNoHub } from "../src/core/notificacao/publicador-hub.servico.js";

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
});
