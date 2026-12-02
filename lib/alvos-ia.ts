import "server-only";

import { env } from "./env";
import { escolherAlvos, type Tarefa } from "./escolher-alvos";
import type { Alvo } from "./perguntar-ia";

/**
 * Qual IA faz o quê (ARCHITECTURE §18.8). Cada tarefa tem os seus modelos, e
 * trocar um deles é mudar uma variável de ambiente, sem tocar no código.
 *
 * | Tarefa       | Modelos                                                    |
 * |--------------|------------------------------------------------------------|
 * | `lancamento` | Gemini principal e reserva (IA_*) e o 2º provedor (IA2_*), menos os modelos dos avisos |
 * | `print`      | só os Gemini (IA_*): os únicos que leem imagem             |
 * | `aviso`      | IA_AVISO_*, ou na falta deles o 2º provedor (IA2_*)        |
 *
 * Os modelos de IA_AVISO_* são exclusivos dos avisos: não entram em outra
 * tarefa, mesmo que algum seja também o IA2_MODELO. A regra mora em
 * `lib/escolher-alvos.ts`, sem ler o ambiente, para ter teste.
 *
 * Os prints de operação ficam com o Gemini só para eles: ele é o único com
 * visão, e a cota gratuita dele não é gasta com o que texto resolve.
 */
export type { Tarefa };

export function alvosDa(tarefa: Tarefa): Alvo[] {
  return escolherAlvos(tarefa, env);
}
