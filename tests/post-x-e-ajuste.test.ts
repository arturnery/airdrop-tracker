import { describe, expect, it } from "vitest";

import { fonteDoAjuste, interpretarAviso, montarMensagensAjuste, type ValoresAviso } from "@/lib/interpretar-aviso";
import { linkSozinhoDoX, textoDoPost, tokenDoPost } from "@/lib/post-x";

const LINK = "https://x.com/extendedapp/status/2113662104536285612";

/** O formato que o endpoint do X devolveu de verdade para esse post (30/11/2026), reduzido. */
const POST = {
  __typename: "Tweet",
  id_str: "2113662104536285612",
  created_at: "2026-10-23T14:00:00.000Z",
  text: "The ticker is $XTEN.\n\nComing November 2026. Check https://t.co/abc123\n\nThis communication is not an offer to claim XTEN. https://t.co/Ny6Af52Y8S",
  user: { screen_name: "extendedapp", name: "Extended" },
  entities: { urls: [{ url: "https://t.co/abc123", expanded_url: "https://extended.example.com/xten" }] },
  mediaDetails: [{ url: "https://t.co/Ny6Af52Y8S" }],
};

describe("linkSozinhoDoX", () => {
  it("aceita só o link de um post, com espaço em volta", () => {
    expect(linkSozinhoDoX(`  ${LINK}\n`)).toBe(LINK);
    expect(linkSozinhoDoX("https://twitter.com/a_b/status/123456")).toBe("https://twitter.com/a_b/status/123456");
  });
  it("texto com link junto continua sendo texto", () => {
    expect(linkSozinhoDoX(`Saiu o airdrop ${LINK}`)).toBeNull();
    expect(linkSozinhoDoX("https://x.com/extendedapp")).toBeNull();
    expect(linkSozinhoDoX("https://example.com/status/123456")).toBeNull();
  });
});

describe("tokenDoPost", () => {
  it("é o mesmo cálculo do embed oficial (conferido ao vivo com o post 20)", () => {
    expect(tokenDoPost("20")).toMatch(/^[a-z1-9]+$/);
    expect(tokenDoPost("2113662104536285612")).not.toBe(tokenDoPost("2113662104536285613".slice(0, 5)));
  });
});

describe("textoDoPost", () => {
  it("troca o t.co pelo link de verdade, tira o da mídia e põe o link do post no fim", () => {
    const r = textoDoPost(POST, LINK);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.texto).toContain("Post de @extendedapp (Extended) em 2026-10-23:");
    expect(r.texto).toContain("https://extended.example.com/xten");
    expect(r.texto).not.toContain("t.co");
    expect(r.texto.trim().endsWith(`Link do post: ${LINK}`)).toBe(true);
    expect(r.cortado).toBe(false);
  });

  it("o link do post vira post oficial e o link expandido passa na conferência contra invenção", () => {
    const r = textoDoPost(POST, LINK);
    if (!r.ok) throw new Error("não leu");
    const lido = interpretarAviso({ titulo: "Extended anuncia o XTEN", resumo: "x", link: "https://extended.example.com/xten" }, r.texto);
    expect(lido?.valores.link).toBe("https://extended.example.com/xten");
    expect(lido?.valores.postOficialX).toBe(LINK);
  });

  it("post longo (note) no limite sai marcado como cortado", () => {
    const r = textoDoPost({ ...POST, text: "a".repeat(275), entities: {}, mediaDetails: [], note_tweet: { id: "x" } }, LINK);
    expect(r.ok && r.cortado).toBe(true);
  });

  it("note curto não é cortado", () => {
    const r = textoDoPost({ ...POST, note_tweet: { id: "x" } }, LINK);
    expect(r.ok && r.cortado).toBe(false);
  });

  it("inclui o post citado", () => {
    const r = textoDoPost({ ...POST, quoted_tweet: { __typename: "Tweet", text: "Airdrop details inside", user: { screen_name: "outro" } } }, LINK);
    expect(r.ok && r.texto).toContain("Post citado de @outro:\nAirdrop details inside");
  });

  it("post apagado ou protegido é indisponível; resposta sem texto é formato", () => {
    expect(textoDoPost({ __typename: "TweetTombstone" }, LINK)).toEqual({ ok: false, motivo: "indisponivel" });
    expect(textoDoPost({ __typename: "Tweet" }, LINK)).toEqual({ ok: false, motivo: "formato" });
    expect(textoDoPost("html de erro", LINK)).toEqual({ ok: false, motivo: "formato" });
  });
});

describe("ajuste do rascunho", () => {
  const ANUNCIO = "Testa airdrop live. Claim at https://claim.testa.example.com until 20 December 2026.";
  const atual: Partial<ValoresAviso> = {
    titulo: "Testa abre o claim",
    resumo: "Resumo longo.",
    link: "https://manual.testa.example.com",
    prazo: "2026-12-20",
  };

  it("manda o anúncio, o aviso atual e o pedido, com a instrução de mudar só o pedido", () => {
    const m = montarMensagensAjuste(ANUNCIO, "2026-11-30", atual, "encurta o resumo", ["Sem exclamação"]);
    expect(m.map((x) => x.role)).toEqual(["system", "user"]);
    expect(m[0]!.content).toContain("mudando só o que o pedido de ajuste pede");
    expect(m[0]!.content).toContain("- Sem exclamação");
    const user = m[1]!.content as string;
    expect(user).toContain(ANUNCIO);
    expect(user).toContain('"titulo":"Testa abre o claim"');
    expect(user).toContain("encurta o resumo");
  });

  it("o link digitado à mão continua; o inventado pela IA cai", () => {
    const fonte = fonteDoAjuste(ANUNCIO, atual, "encurta o resumo");
    const mantido = interpretarAviso({ titulo: "T", resumo: "R", link: "https://manual.testa.example.com" }, fonte);
    expect(mantido?.valores.link).toBe("https://manual.testa.example.com");
    const inventado = interpretarAviso({ titulo: "T", resumo: "R", link: "https://golpe.example.com" }, fonte);
    expect(inventado?.valores.link).toBe("");
  });

  it("data dita no pedido vale como fonte do prazo", () => {
    const semData = { ...atual, prazo: "" };
    const fonte = fonteDoAjuste("Testa airdrop live, claim open now.", semData, "o prazo é dia 30 de dezembro");
    const r = interpretarAviso({ titulo: "T", resumo: "R", prazo: "2026-12-30" }, fonte);
    expect(r?.valores.prazo).toBe("2026-12-30");
    const semPedido = interpretarAviso({ titulo: "T", resumo: "R", prazo: "2026-12-30" }, fonteDoAjuste("Testa airdrop live, claim open now.", semData, "encurta"));
    expect(semPedido?.valores.prazo).toBe("");
  });
});
