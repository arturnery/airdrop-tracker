import type { Alvo } from "./perguntar-ia";

/**
 * A regra de qual IA faz o quê, sem ler o ambiente (para dar para testar).
 * `lib/alvos-ia.ts` a chama com as variáveis de verdade.
 */
export type Tarefa = "lancamento" | "print" | "aviso";

export type ConfigIA = {
  IA_API_KEY?: string;
  IA_BASE_URL: string;
  IA_MODELO: string;
  IA_MODELO_RESERVA?: string;
  IA2_API_KEY?: string;
  IA2_BASE_URL?: string;
  IA2_MODELO?: string;
  IA_AVISO_API_KEY?: string;
  IA_AVISO_BASE_URL?: string;
  IA_AVISO_MODELO?: string;
  IA_AVISO_MODELO_RESERVA?: string;
};

export function escolherAlvos(tarefa: Tarefa, env: ConfigIA): Alvo[] {
  const alvos: Alvo[] = [];
  const gemini = env.IA_API_KEY ? { baseUrl: env.IA_BASE_URL, chave: env.IA_API_KEY } : null;
  const segundo =
    env.IA2_API_KEY && env.IA2_BASE_URL && env.IA2_MODELO
      ? { baseUrl: env.IA2_BASE_URL, chave: env.IA2_API_KEY, modelo: env.IA2_MODELO }
      : null;

  /*
   * Os modelos dos avisos são exclusivos deles: quando há IA_AVISO_*, nenhum
   * desses modelos responde a outra tarefa, mesmo que seja também o
   * IA2_MODELO. Era o caso (o nemotron era 3º competidor do "Lançar com IA"),
   * e quem publica pediu a IA dos avisos só para avisos.
   */
  const dosAvisos = new Set([env.IA_AVISO_MODELO, env.IA_AVISO_MODELO_RESERVA].filter(Boolean));

  if (tarefa === "lancamento" || tarefa === "print") {
    if (gemini) {
      alvos.push({ ...gemini, modelo: env.IA_MODELO });
      if (env.IA_MODELO_RESERVA) alvos.push({ ...gemini, modelo: env.IA_MODELO_RESERVA });
    }
    if (tarefa === "lancamento" && segundo) alvos.push(segundo);
    return alvos.filter((a) => !dosAvisos.has(a.modelo));
  }

  // aviso
  if (env.IA_AVISO_MODELO) {
    const baseUrl = env.IA_AVISO_BASE_URL ?? segundo?.baseUrl;
    const chave = env.IA_AVISO_API_KEY ?? segundo?.chave;
    if (baseUrl && chave) {
      alvos.push({ baseUrl, chave, modelo: env.IA_AVISO_MODELO });
      if (env.IA_AVISO_MODELO_RESERVA) alvos.push({ baseUrl, chave, modelo: env.IA_AVISO_MODELO_RESERVA });
      return alvos;
    }
  }
  if (segundo) alvos.push(segundo);
  return alvos;
}
