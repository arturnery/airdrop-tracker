"use server";

import { and, count, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { db } from "@/db";
import * as schema from "@/db/schema";
import { MAX_REFERENCIAS, MAX_REGRAS, memoriaDaIADeAvisos } from "@/db/queries/estilo-avisos";
import { reservarUsoDaIA } from "@/db/queries/uso-ia";
import { registrarTentativa } from "@/db/queries/saude-ia";
import { alvosDa } from "@/lib/alvos-ia";
import { montarMensagemAvisoDiscord, type AvisoParaDiscord } from "@/lib/avisos-discord";
import { env } from "@/lib/env";
import { getCurrentUserId } from "@/lib/auth";
import { dataDeHoje } from "@/lib/dates";
import {
  fonteDoAjuste,
  idDoPostX,
  interpretarAviso,
  MAX_ANUNCIO,
  MAX_PEDIDO,
  montarMensagensAjuste,
  montarMensagensAviso,
  type SugestaoAviso,
  type ValoresAviso,
} from "@/lib/interpretar-aviso";
import { enderecoDoPost, linkSozinhoDoX, textoDoPost } from "@/lib/post-x";
import { perguntar, type Motivo } from "@/lib/perguntar-ia";
import { avisoSchema } from "@/lib/validators";

import { exigirAdministrador } from "./index";
import { ErroDeRegra, executar, falha, sucesso, type ResultadoAcao } from "./_core";

/**
 * Avisos para a comunidade. Só quem administra publica; todos leem no mural
 * da área (hoje, só o de Airdrops).
 */

const ROTAS: { caminho: string; tipo: "page" | "layout" }[] = [{ caminho: "/avisos", tipo: "page" }];

/**
 * `rascunhoId`, quando o aviso veio da IA, liga o rascunho ao aviso: é o par
 * (anúncio, aviso revisado) que vira exemplo nos próximos pedidos.
 */
export async function publicarAviso(entrada: unknown, rascunhoId?: string): Promise<ResultadoAcao> {
  return executar(avisoSchema, entrada, async (dados, userId) => {
    await exigirAdministrador(userId);
    const [criado] = await db
      .insert(schema.avisos)
      .values({ ...dados, area: "airdrops", publicadoPor: userId })
      .returning({ id: schema.avisos.id, publicadoEm: schema.avisos.publicadoEm });

    /*
     * O Discord não desfaz a publicação se falhar: o aviso já está no mural,
     * que é a fonte. A falha fica registrada (sem `discordEnviadoEm`) e
     * aparece no card para quem administra, com o botão de reenviar, em vez
     * de ser presumido que saiu. Editar depois não reenvia.
     */
    if (!criado) return;

    if (rascunhoId && z.uuid().safeParse(rascunhoId).success) {
      // Só o primeiro aviso de um rascunho conta: publicar duas vezes do
      // mesmo rascunho não pode trocar o exemplo pelo segundo.
      await db
        .update(schema.rascunhosAviso)
        .set({ avisoId: criado.id })
        .where(and(eq(schema.rascunhosAviso.id, rascunhoId), isNull(schema.rascunhosAviso.avisoId)));
    }

    await avisarNoDiscord(criado.id, { ...dados, publicadoEm: criado.publicadoEm.toISOString() });
  }, ROTAS);
}

/**
 * Reenvia ao Discord um aviso que não saiu. Não passa por `executar` porque a
 * falha aqui não é de banco: a mensagem precisa dizer que foi o Discord.
 */
export async function reenviarAvisoDiscord(id: string): Promise<ResultadoAcao> {
  if (!z.uuid().safeParse(id).success) return falha("geral", "Aviso inválido.");
  if (!env.DISCORD_WEBHOOK_AVISOS) {
    return falha("geral", "O Discord não está configurado neste servidor (DISCORD_WEBHOOK_AVISOS).");
  }
  try {
    await exigirAdministrador(await getCurrentUserId());
  } catch {
    return falha("geral", "Só quem administra pode reenviar avisos.");
  }

  const [aviso] = await db.select().from(schema.avisos).where(eq(schema.avisos.id, id)).limit(1);
  if (!aviso) return falha("geral", "Esse aviso não existe mais.");

  const enviado = await avisarNoDiscord(aviso.id, { ...aviso, publicadoEm: aviso.publicadoEm.toISOString() });
  if (!enviado) {
    return falha("geral", "O Discord não confirmou o envio. Confira se o webhook do canal ainda existe e tente de novo.");
  }
  for (const rota of ROTAS) revalidatePath(rota.caminho, rota.tipo);
  return sucesso();
}

/**
 * Manda o aviso ao canal e, se o Discord confirmar, grava `discordEnviadoEm`.
 * `?wait=true` faz o Discord só responder depois de publicar a mensagem,
 * então um 200 aqui é confirmação de verdade, não "recebido".
 */
async function avisarNoDiscord(id: string, aviso: AvisoParaDiscord): Promise<boolean> {
  const webhook = env.DISCORD_WEBHOOK_AVISOS;
  if (!webhook) return false;
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  try {
    const resposta = await fetch(`${webhook}?wait=true`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(montarMensagemAvisoDiscord(aviso, host ? `https://${host}` : null)),
      signal: AbortSignal.timeout(8_000),
    });
    if (!resposta.ok) {
      console.error("[discord avisos] status", resposta.status, (await resposta.text().catch(() => "")).slice(0, 300));
      return false;
    }
    await db.update(schema.avisos).set({ discordEnviadoEm: new Date() }).where(eq(schema.avisos.id, id));
    return true;
  } catch (erro) {
    console.error("[discord avisos]", erro);
    return false;
  }
}

/**
 * Edita um aviso publicado. Cada campo é regravado inteiro (o formulário
 * manda todos), então um campo esvaziado vira `null` de verdade, e não fica
 * com o valor antigo.
 */
export async function atualizarAviso(id: string, entrada: unknown): Promise<ResultadoAcao> {
  return executar(avisoSchema, entrada, async (dados, userId) => {
    await exigirAdministrador(userId);
    if (!z.uuid().safeParse(id).success) throw new ErroDeRegra("geral", "Aviso inválido.");
    const alterados = await db
      .update(schema.avisos)
      .set({ ...dados, atualizadoEm: new Date() })
      .where(eq(schema.avisos.id, id))
      .returning({ id: schema.avisos.id });
    if (alterados.length === 0) throw new ErroDeRegra("geral", "Esse aviso não existe mais.");
  }, ROTAS);
}

export async function excluirAviso(id: string): Promise<ResultadoAcao> {
  return executar(z.object({ id: z.uuid("Aviso inválido.") }), { id }, async (dados, userId) => {
    await exigirAdministrador(userId);
    await db.delete(schema.avisos).where(eq(schema.avisos.id, dados.id));
  }, ROTAS);
}

const MENSAGEM: Record<Motivo, string> = {
  prazo: "A IA não respondeu a tempo. Tente de novo em instantes.",
  sobrecarga: "A IA gratuita está sobrecarregada agora. Tente de novo em alguns minutos, ou escreva o aviso à mão.",
  resposta: "Não consegui montar um aviso a partir desse texto. Confira se ele é o anúncio do projeto.",
  erro: "Não foi possível falar com a IA agora. Tente de novo.",
};

export type ResultadoAnuncio =
  | { ok: true; sugestao: SugestaoAviso; rascunhoId: string }
  | { ok: false; erro: string };

/**
 * Lê o anúncio colado (ou o post do X, quando a entrada é só o link dele) e
 * devolve os campos do aviso para conferência. Não publica nada. Usa a IA da
 * tarefa "aviso" (`lib/alvos-ia`), que é só texto: o Gemini fica reservado
 * aos prints de operação.
 */
export async function interpretarAnuncio(entrada: unknown): Promise<ResultadoAnuncio> {
  const bruto = z.string().trim().min(1, "Cole o texto do anúncio ou o link do post do X.").safeParse(entrada);
  if (!bruto.success) return { ok: false, erro: bruto.error.issues[0]?.message ?? "Texto inválido." };

  const preparo = await prepararIA("Só quem publica avisos pode usar a IA para montá-los.");
  if (!preparo.ok) return preparo;
  const { userId, alvos } = preparo;

  // Só o link de um post: o texto vem do X, antes de gastar a cota da IA.
  const avisosDaLeitura: string[] = [];
  let anuncio = bruto.data;
  const link = linkSozinhoDoX(anuncio);
  if (link) {
    const lido = await lerPostDoX(link);
    if (!lido.ok) return lido;
    anuncio = lido.texto;
    if (lido.cortado) {
      avisosDaLeitura.push(
        "O post é longo e o X entregou só o começo dele. Confira o aviso contra o post, ou monte de novo colando o texto inteiro.",
      );
    }
  }

  const valido = z
    .string()
    .min(40, "Cole o texto do anúncio (o post ou a página do projeto), ou só o link do post do X.")
    .max(MAX_ANUNCIO, `O texto passou de ${MAX_ANUNCIO} caracteres. Cole só a parte do anúncio.`)
    .safeParse(anuncio);
  if (!valido.success) return { ok: false, erro: valido.error.issues[0]?.message ?? "Texto inválido." };

  try {
    const recusa = await reservarUsoDaIA(userId);
    if (recusa) return { ok: false, erro: mensagemDeLimite(recusa) };

    const memoria = await memoriaDaIADeAvisos();
    const corrida = perguntarComVencedor({
      mensagens: montarMensagensAviso(valido.data, dataDeHoje(), memoria),
      interpretar: (json) => interpretarAviso(json, valido.data),
      alvos,
    });
    const desfecho = await corrida.desfecho;
    if (!desfecho.ok) return { ok: false, erro: MENSAGEM[desfecho.motivo] };

    const [rascunho] = await db
      .insert(schema.rascunhosAviso)
      .values({ anuncio: valido.data, sugestao: desfecho.resultado.valores, modelo: corrida.vencedor(), criadoPor: userId })
      .returning({ id: schema.rascunhosAviso.id });
    const sugestao = { ...desfecho.resultado, avisos: [...avisosDaLeitura, ...desfecho.resultado.avisos] };
    return { ok: true, sugestao, rascunhoId: rascunho!.id };
  } catch (erro) {
    console.error("[ia-aviso]", erro);
    return { ok: false, erro: MENSAGEM.erro };
  }
}

const ajusteSchema = z.object({
  rascunhoId: z.uuid("Rascunho inválido."),
  pedido: z
    .string()
    .trim()
    .min(3, "Escreva o que mudar no aviso.")
    .max(MAX_PEDIDO, `Escreva o pedido em até ${MAX_PEDIDO} caracteres.`),
  valores: z.record(z.string(), z.string().max(2000)),
});

/**
 * Pede à IA um ajuste no aviso que está no formulário ("encurta o resumo",
 * "o prazo é dia 30"). Devolve o aviso inteiro de novo para conferência; não
 * grava nada. O rascunho original fica como estava: a diferença entre ele e o
 * publicado é o que ensina a IA, e o ajuste faz parte dessa diferença.
 */
export async function ajustarRascunho(entrada: unknown): Promise<ResultadoAnuncio> {
  const valido = ajusteSchema.safeParse(entrada);
  if (!valido.success) return { ok: false, erro: valido.error.issues[0]?.message ?? "Pedido inválido." };
  const { rascunhoId, pedido } = valido.data;
  const atual = valido.data.valores as Partial<ValoresAviso>;

  const preparo = await prepararIA("Só quem publica avisos pode pedir ajustes à IA.");
  if (!preparo.ok) return preparo;
  const { userId, alvos } = preparo;

  try {
    const [rascunho] = await db
      .select({ anuncio: schema.rascunhosAviso.anuncio })
      .from(schema.rascunhosAviso)
      .where(eq(schema.rascunhosAviso.id, rascunhoId))
      .limit(1);
    if (!rascunho) return { ok: false, erro: "Esse rascunho não existe mais. Monte o aviso de novo." };

    const recusa = await reservarUsoDaIA(userId);
    if (recusa) return { ok: false, erro: mensagemDeLimite(recusa) };

    const { regras } = await memoriaDaIADeAvisos();
    const fonte = fonteDoAjuste(rascunho.anuncio, atual, pedido);
    const corrida = perguntarComVencedor({
      mensagens: montarMensagensAjuste(rascunho.anuncio, dataDeHoje(), atual, pedido, regras),
      interpretar: (json) => interpretarAviso(json, fonte),
      alvos,
    });
    const desfecho = await corrida.desfecho;
    if (!desfecho.ok) {
      return {
        ok: false,
        erro: desfecho.motivo === "resposta" ? "A IA não conseguiu aplicar esse ajuste. Tente escrever o pedido de outro jeito." : MENSAGEM[desfecho.motivo],
      };
    }
    // O título do post do X não passa pela IA: fica o que estava no formulário.
    const valores = { ...desfecho.resultado.valores, chamadaX: atual.chamadaX ?? "" };
    return { ok: true, sugestao: { valores, avisos: desfecho.resultado.avisos }, rascunhoId };
  } catch (erro) {
    console.error("[ia-aviso ajuste]", erro);
    return { ok: false, erro: MENSAGEM.erro };
  }
}

/** O que todo uso da IA dos avisos confere antes de gastar cota: IA configurada e quem pede é admin. */
async function prepararIA(
  semPermissao: string,
): Promise<{ ok: true; userId: string; alvos: ReturnType<typeof alvosDa> } | { ok: false; erro: string }> {
  const alvos = alvosDa("aviso");
  if (alvos.length === 0) return { ok: false, erro: "A IA dos avisos ainda não foi configurada neste servidor." };
  const userId = await getCurrentUserId();
  try {
    await exigirAdministrador(userId);
  } catch {
    return { ok: false, erro: semPermissao };
  }
  return { ok: true, userId, alvos };
}

const mensagemDeLimite = (recusa: "pessoa" | string) =>
  recusa === "pessoa"
    ? "Você atingiu o limite de uso da IA nas últimas 24 horas. O aviso pode ser escrito à mão."
    : "A IA atingiu o limite de uso do dia. O aviso pode ser escrito à mão.";

/**
 * `perguntar` com o registro de saúde e o nome do modelo que respondeu
 * primeiro (os outros da corrida são cancelados e chegam como falha).
 */
function perguntarComVencedor<T>(pedido: Omit<Parameters<typeof perguntar<T>>[0], "maxTokens" | "aoTentar">) {
  let vencedor: string | null = null;
  const desfecho = perguntar<T>({
    ...pedido,
    maxTokens: 8000,
    aoTentar: (alvo, d) => {
      if (d.ok && !vencedor) vencedor = alvo.modelo;
      registrarTentativa(alvo, d);
    },
  });
  return { desfecho, vencedor: () => vencedor };
}

/**
 * Busca o post no X. Toda falha vira pedido para colar o texto: um aviso
 * montado sobre um texto que não chegou seria pior que nenhum.
 */
async function lerPostDoX(link: string): Promise<{ ok: true; texto: string; cortado: boolean } | { ok: false; erro: string }> {
  const id = idDoPostX(link);
  if (!id) return { ok: false, erro: "Esse link não é de um post do X." };
  const colar = "Cole o texto do post no lugar do link.";
  try {
    const resposta = await fetch(enderecoDoPost(id), { signal: AbortSignal.timeout(8_000), cache: "no-store" });
    if (resposta.status === 404) return { ok: false, erro: `Não achei esse post: ele pode ter sido apagado ou ser de conta protegida. ${colar}` };
    if (!resposta.ok) {
      console.error("[post-x] status", resposta.status);
      return { ok: false, erro: `O X não entregou o post agora. ${colar}` };
    }
    const lido = textoDoPost(await resposta.json(), link);
    if (!lido.ok) {
      if (lido.motivo === "formato") console.error("[post-x] formato inesperado para", id);
      return {
        ok: false,
        erro: lido.motivo === "indisponivel" ? `Esse post não está público. ${colar}` : `Não consegui ler o texto desse post. ${colar}`,
      };
    }
    return lido;
  } catch (erro) {
    console.error("[post-x]", erro);
    return { ok: false, erro: `O X não respondeu a tempo. ${colar}` };
  }
}

const avaliacaoSchema = z.object({
  id: z.uuid("Rascunho inválido."),
  nota: z.enum(["boa", "ruim"]),
  comentario: z
    .string()
    .trim()
    .max(300, "Escreva o comentário em até 300 caracteres.")
    .transform((v) => v || null),
});

/**
 * A avaliação de um rascunho da IA. O comentário, quando há, também entra no
 * guia de estilo: é o jeito de ele valer nos próximos rascunhos, e não só
 * ficar registrado neste.
 */
export async function avaliarRascunho(entrada: unknown): Promise<ResultadoAcao> {
  return executar(avaliacaoSchema, entrada, async (dados, userId) => {
    await exigirAdministrador(userId);
    const alterados = await db
      .update(schema.rascunhosAviso)
      .set({ nota: dados.nota, comentario: dados.comentario })
      .where(eq(schema.rascunhosAviso.id, dados.id))
      .returning({ id: schema.rascunhosAviso.id });
    if (alterados.length === 0) throw new ErroDeRegra("geral", "Esse rascunho não existe mais.");
    if (dados.comentario) await inserirRegra(dados.comentario, userId);
  }, ROTAS);
}

const regraSchema = z.object({
  texto: z.string().trim().min(3, "Escreva a regra.").max(300, "Escreva a regra em até 300 caracteres."),
});

export async function adicionarRegraEstilo(entrada: unknown): Promise<ResultadoAcao> {
  return executar(regraSchema, entrada, async (dados, userId) => {
    await exigirAdministrador(userId);
    await inserirRegra(dados.texto, userId);
  }, ROTAS);
}

export async function excluirRegraEstilo(id: string): Promise<ResultadoAcao> {
  return executar(z.object({ id: z.uuid("Regra inválida.") }), { id }, async (dados, userId) => {
    await exigirAdministrador(userId);
    await db.delete(schema.regrasEstiloAviso).where(eq(schema.regrasEstiloAviso.id, dados.id));
  }, ROTAS);
}

const referenciaSchema = z.object({
  texto: z.string().trim().min(40, "Cole o aviso inteiro, não só um trecho.").max(4000, "A referência passa de 4.000 caracteres. Cole só o aviso."),
  observacao: z.string().trim().max(300, "Escreva o que agrada em até 300 caracteres.").optional().transform((v) => v || null),
});

export async function adicionarReferenciaAviso(entrada: unknown): Promise<ResultadoAcao> {
  return executar(referenciaSchema, entrada, async (dados, userId) => {
    await exigirAdministrador(userId);
    const [total] = await db.select({ n: count() }).from(schema.referenciasAviso);
    if ((total?.n ?? 0) >= MAX_REFERENCIAS) {
      throw new ErroDeRegra("geral", `Já são ${MAX_REFERENCIAS} referências guardadas. Apague as que não representam mais o que você quer.`);
    }
    await db.insert(schema.referenciasAviso).values({ texto: dados.texto, observacao: dados.observacao, criadoPor: userId });
  }, ROTAS);
}

export async function excluirReferenciaAviso(id: string): Promise<ResultadoAcao> {
  return executar(z.object({ id: z.uuid("Referência inválida.") }), { id }, async (dados, userId) => {
    await exigirAdministrador(userId);
    await db.delete(schema.referenciasAviso).where(eq(schema.referenciasAviso.id, dados.id));
  }, ROTAS);
}

/** Cada regra entra em todo pedido à IA: o guia tem teto para não estourar o contexto do modelo. */
async function inserirRegra(texto: string, userId: string) {
  const [total] = await db.select({ n: count() }).from(schema.regrasEstiloAviso);
  if ((total?.n ?? 0) >= MAX_REGRAS) {
    throw new ErroDeRegra("geral", `O guia de estilo chegou a ${MAX_REGRAS} regras. Apague as que não valem mais para incluir esta.`);
  }
  await db.insert(schema.regrasEstiloAviso).values({ texto, criadoPor: userId });
}
