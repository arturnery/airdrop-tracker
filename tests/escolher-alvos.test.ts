import { describe, expect, it } from "vitest";

import { escolherAlvos, type ConfigIA } from "@/lib/escolher-alvos";

/** A configuração de produção: o nemotron é ao mesmo tempo IA2_MODELO e modelo dos avisos. */
const producao: ConfigIA = {
  IA_API_KEY: "g",
  IA_BASE_URL: "https://gemini.exemplo",
  IA_MODELO: "gemini-principal",
  IA_MODELO_RESERVA: "gemini-reserva",
  IA2_API_KEY: "o",
  IA2_BASE_URL: "https://openrouter.exemplo",
  IA2_MODELO: "nemotron",
  IA_AVISO_MODELO: "nemotron",
  IA_AVISO_MODELO_RESERVA: "flint",
};

const modelos = (tarefa: Parameters<typeof escolherAlvos>[0], cfg: ConfigIA) =>
  escolherAlvos(tarefa, cfg).map((a) => a.modelo);

describe("escolherAlvos", () => {
  it("os modelos dos avisos não entram no Lançar com IA, mesmo sendo o IA2_MODELO", () => {
    expect(modelos("lancamento", producao)).toEqual(["gemini-principal", "gemini-reserva"]);
  });

  it("os avisos usam só os modelos deles", () => {
    expect(modelos("aviso", producao)).toEqual(["nemotron", "flint"]);
  });

  it("prints continuam só com o Gemini", () => {
    expect(modelos("print", producao)).toEqual(["gemini-principal", "gemini-reserva"]);
  });

  it("2º provedor diferente dos avisos continua no Lançar com IA", () => {
    expect(modelos("lancamento", { ...producao, IA2_MODELO: "outro" })).toEqual(["gemini-principal", "gemini-reserva", "outro"]);
  });

  it("sem IA_AVISO_*, os avisos usam o 2º provedor e ele segue também no lançamento", () => {
    const semAvisos = { ...producao, IA_AVISO_MODELO: undefined, IA_AVISO_MODELO_RESERVA: undefined };
    expect(modelos("aviso", semAvisos)).toEqual(["nemotron"]);
    expect(modelos("lancamento", semAvisos)).toEqual(["gemini-principal", "gemini-reserva", "nemotron"]);
  });
});
