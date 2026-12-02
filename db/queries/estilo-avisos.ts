import "server-only";

import { asc, count, desc, eq, isNotNull } from "drizzle-orm";

import { db } from "@/db";
import * as schema from "@/db/schema";
import { correcoesEntre, REFERENCIAS_NO_PEDIDO, type MemoriaDaIA, type ValoresAviso } from "@/lib/interpretar-aviso";

/**
 * O que a IA dos avisos aprendeu com quem publica (ARCHITECTURE §24): as
 * regras do guia de estilo e os rascunhos que viraram aviso.
 */

/** Quantos avisos aprovados entram como exemplo em cada pedido. */
const EXEMPLOS = 3;
/** Quantos rascunhos recentes são lidos para achar correções. */
const RASCUNHOS_LIDOS = 6;
const MAX_CORRECOES = 8;
/** Teto do guia: cada regra entra em todo pedido, e o contexto do modelo é finito. */
export const MAX_REGRAS = 40;

/** Quantas referências (avisos de fora que agradam) cabem guardadas. */
export const MAX_REFERENCIAS = 30;

export type RegraEstilo = { id: string; texto: string };
export type ReferenciaAviso = { id: string; texto: string; observacao: string | null };

/** Mais recente primeiro: é a ordem da tela e a de quem entra no pedido. */
export async function listarReferenciasAviso(): Promise<ReferenciaAviso[]> {
  return db
    .select({
      id: schema.referenciasAviso.id,
      texto: schema.referenciasAviso.texto,
      observacao: schema.referenciasAviso.observacao,
    })
    .from(schema.referenciasAviso)
    .orderBy(desc(schema.referenciasAviso.criadoEm));
}

export async function listarRegrasEstilo(): Promise<RegraEstilo[]> {
  return db
    .select({ id: schema.regrasEstiloAviso.id, texto: schema.regrasEstiloAviso.texto })
    .from(schema.regrasEstiloAviso)
    .orderBy(asc(schema.regrasEstiloAviso.criadoEm));
}

/** Quantos avisos publicados vieram de rascunho da IA: o tanto de exemplo que ela tem. */
export async function contarAvisosDaIA(): Promise<number> {
  const [linha] = await db
    .select({ n: count() })
    .from(schema.rascunhosAviso)
    .where(isNotNull(schema.rascunhosAviso.avisoId));
  return linha?.n ?? 0;
}

const comoValores = (a: typeof schema.avisos.$inferSelect): ValoresAviso => ({
  titulo: a.titulo,
  resumo: a.resumo,
  acao: a.acao ?? "",
  prazo: a.prazo ?? "",
  link: a.link ?? "",
  projeto: a.projeto ?? "",
  perfilX: a.perfilX ?? "",
  chamadaX: a.chamadaX ?? "",
  destaques: a.destaques ?? "",
  ticker: a.ticker ?? "",
  alerta: a.alerta ?? "",
  postOficialX: a.postOficialX ?? "",
});

/**
 * As regras, os exemplos e as correções para o próximo pedido à IA.
 *
 * O exemplo é o aviso como está **agora** (com edições feitas depois de
 * publicar), não como saiu: a versão mais revisada é a que ensina. Rascunho
 * avaliado como ruim não vira exemplo, mas a correção dele conta.
 */
export async function memoriaDaIADeAvisos(): Promise<MemoriaDaIA> {
  const [regras, referencias, recentes] = await Promise.all([
    listarRegrasEstilo(),
    db
      .select({ texto: schema.referenciasAviso.texto, observacao: schema.referenciasAviso.observacao })
      .from(schema.referenciasAviso)
      .orderBy(desc(schema.referenciasAviso.criadoEm))
      .limit(REFERENCIAS_NO_PEDIDO),
    db
      .select({ rascunho: schema.rascunhosAviso, aviso: schema.avisos })
      .from(schema.rascunhosAviso)
      .innerJoin(schema.avisos, eq(schema.rascunhosAviso.avisoId, schema.avisos.id))
      .orderBy(desc(schema.avisos.publicadoEm))
      .limit(RASCUNHOS_LIDOS),
  ]);

  const exemplos = recentes
    .filter((r) => r.rascunho.nota !== "ruim")
    .slice(0, EXEMPLOS)
    .reverse()
    .map((r) => ({ anuncio: r.rascunho.anuncio, publicado: comoValores(r.aviso) }));

  const correcoes = recentes
    .flatMap((r) => correcoesEntre(r.rascunho.sugestao as Partial<ValoresAviso>, comoValores(r.aviso)))
    .slice(0, MAX_CORRECOES);

  return { regras: regras.map((r) => r.texto), exemplos, correcoes, referencias };
}
