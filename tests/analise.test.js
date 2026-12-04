import { describe, it, expect, vi, beforeEach } from "vitest";

const criar = vi.fn();
vi.mock("../src/core/ia/cliente-claude.js", () => ({ default: { messages: { create: (...a) => criar(...a) } } }));
vi.mock("../src/core/ia/construtor-prompt.js", () => ({ montarPromptAnalise: async () => "prompt" }));

const { executarAnalise } = await import("../src/core/ia/analise.servico.js");

const json = JSON.stringify({
  gatilho: "urgencia_explicita",
  severidade: "urgente",
  confiancaScore: 0.9,
  explicacao: "Cliente pede solução hoje.",
  citacoes: ["preciso disso hoje"],
  contextoDoCliente: "",
  recomendacaoAcao: "Responder agora."
});
const entrada = { mensagem: {}, contexto: {}, grupo: { tipo: "atendimento" } };

describe("analise.servico.executarAnalise", () => {
  beforeEach(() => criar.mockReset());

  it("lê o texto mesmo quando a resposta começa com um bloco de raciocínio", async () => {
    criar.mockResolvedValue({
      stop_reason: "end_turn",
      content: [{ type: "thinking", thinking: "" }, { type: "text", text: json }],
      usage: { input_tokens: 1000, output_tokens: 500 }
    });

    const r = await executarAnalise(entrada);

    expect(r.valido).toBe(true);
    expect(r.resultado.gatilho).toBe("urgencia_explicita");
    // O modelo padrão é da geração 4: a chamada vai sem nível de esforço.
    expect(criar.mock.calls[0][0].output_config).toBeUndefined();
  });

  it("trata recusa do modelo como análise inválida, sem lançar", async () => {
    criar.mockResolvedValue({ stop_reason: "refusal", stop_details: { category: "general_harms" }, content: [], usage: {} });

    const r = await executarAnalise(entrada);

    expect(r.valido).toBe(false);
    expect(r.motivo).toMatch(/recusou/);
  });
});
