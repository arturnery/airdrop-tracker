import { z } from "zod";

import { idDoPostX } from "./interpretar-aviso";

/**
 * Lê um post público do X pelo endereço, para o "Aviso com IA" aceitar o link
 * no lugar do texto colado (ARCHITECTURE §24).
 *
 * A fonte é o endpoint que o próprio X usa para montar o post incorporado em
 * outros sites (`cdn.syndication.twimg.com/tweet-result`): público, sem login
 * e sem chave. Não é API documentada, então pode mudar sem aviso; por isso
 * toda falha vira um pedido para colar o texto, nunca um aviso montado com
 * texto pela metade em silêncio.
 *
 * Limite conhecido: post longo (os "notes", acima de 280 caracteres) chega
 * cortado nesse endpoint. Quando dá para perceber, o resultado sai com
 * `cortado` e a tela pede o resto do texto.
 */

/** O token que o endpoint exige, derivado do id do post (o mesmo cálculo do embed oficial). */
export function tokenDoPost(id: string): string {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");
}

export function enderecoDoPost(id: string): string {
  return `https://cdn.syndication.twimg.com/tweet-result?id=${id}&token=${tokenDoPost(id)}&lang=pt`;
}

/** A entrada é só o link de um post (nada além dele): aí o texto vem do X. */
export function linkSozinhoDoX(entrada: string): string | null {
  const t = entrada.trim();
  if (/\s/.test(t)) return null;
  return idDoPostX(t) ? t : null;
}

const urlSchema = z.object({ url: z.string(), expanded_url: z.string().optional() });
const postSchema: z.ZodType<PostDoX> = z.lazy(() =>
  z.object({
    __typename: z.string().optional(),
    id_str: z.string().optional(),
    text: z.string().optional(),
    created_at: z.string().optional(),
    user: z.object({ screen_name: z.string(), name: z.string().optional() }).optional(),
    entities: z.object({ urls: z.array(urlSchema).optional() }).optional(),
    mediaDetails: z.array(z.object({ url: z.string().optional() })).optional(),
    note_tweet: z.unknown().optional(),
    article: z.object({ title: z.string().optional(), preview_text: z.string().optional() }).optional(),
    quoted_tweet: postSchema.optional(),
  }),
);

type PostDoX = {
  __typename?: string;
  id_str?: string;
  text?: string;
  created_at?: string;
  user?: { screen_name: string; name?: string };
  entities?: { urls?: { url: string; expanded_url?: string }[] };
  mediaDetails?: { url?: string }[];
  note_tweet?: unknown;
  article?: { title?: string; preview_text?: string };
  quoted_tweet?: PostDoX;
};

export type TextoDoPost =
  | { ok: true; texto: string; cortado: boolean }
  | { ok: false; motivo: "indisponivel" | "formato" };

/** O texto do post com os links encurtados (t.co) trocados pelo endereço de verdade. */
function textoLimpo(p: PostDoX): string {
  let texto = p.text ?? "";
  for (const u of p.entities?.urls ?? []) {
    if (u.expanded_url) texto = texto.split(u.url).join(u.expanded_url);
  }
  // O t.co que sobra no fim é o da foto ou do vídeo: não diz nada ao leitor.
  for (const m of p.mediaDetails ?? []) {
    if (m.url) texto = texto.split(m.url).join("");
  }
  return texto.trim();
}

/** Indício de post longo cortado: é "note" e o texto chegou no limite, ou termina em reticências. */
function pareceCortado(p: PostDoX): boolean {
  const t = textoLimpo(p);
  return Boolean(p.note_tweet) && (t.length >= 270 || /…$/.test(t));
}

/**
 * Monta o "anúncio" que vai à IA a partir da resposta do X. O link do post
 * entra no fim de propósito: é ele que a conferência contra invenção aceita
 * como post oficial, porque está no texto.
 */
export function textoDoPost(bruto: unknown, link: string): TextoDoPost {
  const analisado = postSchema.safeParse(bruto);
  if (!analisado.success) return { ok: false, motivo: "formato" };
  const p = analisado.data;
  // Post apagado, protegido ou de conta suspensa vem como "lápide".
  if (p.__typename && p.__typename !== "Tweet") return { ok: false, motivo: "indisponivel" };

  const partes: string[] = [];
  const autor = p.user ? `@${p.user.screen_name}${p.user.name ? ` (${p.user.name})` : ""}` : "o projeto";
  const data = p.created_at ? ` em ${p.created_at.slice(0, 10)}` : "";
  partes.push(`Post de ${autor}${data}:`);
  const texto = textoLimpo(p);
  if (texto) partes.push(texto);
  if (p.article?.title) {
    partes.push(`Artigo: ${p.article.title}${p.article.preview_text ? `\n${p.article.preview_text}` : ""}`);
  }
  if (p.quoted_tweet) {
    const q = p.quoted_tweet;
    const citado = textoLimpo(q);
    if (citado) partes.push(`Post citado${q.user ? ` de @${q.user.screen_name}` : ""}:\n${citado}`);
  }
  if (!texto && !p.article?.title) return { ok: false, motivo: "formato" };
  partes.push(`Link do post: ${link}`);

  const cortado = pareceCortado(p) || Boolean(p.article) || (p.quoted_tweet ? pareceCortado(p.quoted_tweet) : false);
  return { ok: true, texto: partes.join("\n\n"), cortado };
}
