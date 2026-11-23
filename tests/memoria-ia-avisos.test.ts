import { describe, expect, it } from "vitest";

import {
  correcoesEntre,
  interpretarAviso,
  montarMensagensAviso,
  valoresComoResposta,
  type ValoresAviso,
} from "@/lib/interpretar-aviso";

/*
 * A memória da IA dos avisos: guia de estilo, exemplos aprovados e correções
 * entram no pedido sem mexer nas regras contra inventar link, @ e prazo.
 */

const vazio: ValoresAviso = {
  titulo: "",
  resumo: "",
  acao: "",
  prazo: "",
  link: "",
  projeto: "",
  perfilX: "",
  chamadaX: "",
  destaques: "",
  ticker: "",
  alerta: "",
  postOficialX: "",
};

const publicado: ValoresAviso = {
  ...vazio,
  titulo: "Extend abre o claim do EXT",
  resumo: "O claim do token EXT está aberto para quem é elegível.",
  destaques: "10% do supply para a comunidade\nClaim até 15/11",
  alerta: "O claim é só no site oficial, então cuidado com golpes",
  link: "https://claim.extend.example/airdrop",
  prazo: "2026-11-15",
  projeto: "Extend",
  perfilX: "ExtendFi",
  ticker: "EXT",
};

describe("montarMensagensAviso com memória", () => {
  it("sem memória, continua só sistema e anúncio", () => {
    const m = montarMensagensAviso("Anúncio novo", "2026-11-23");
    expect(m.map((x) => x.role)).toEqual(["system", "user"]);
    expect(m[0]!.content).not.toContain("Guia de estilo");
  });

  it("põe as regras no sistema, depois das regras fixas, com a ressalva", () => {
    const m = montarMensagensAviso("Anúncio novo", "2026-11-23", {
      regras: ["Título sem exclamação", "  "],
      exemplos: [],
      correcoes: [],
    });
    const sistema = m[0]!.content as string;
    expect(sistema).toContain("- Título sem exclamação");
    expect(sistema).toContain("não vale acima das regras sobre link");
    expect(sistema.indexOf("Nunca complete nem invente um link")).toBeLessThan(sistema.indexOf("Guia de estilo"));
    // Regra em branco não vira item.
    expect(sistema).not.toMatch(/^- *$/m);
  });

  it("exemplos viram pares anúncio e resposta antes do anúncio novo, que fecha a conversa", () => {
    const longo = "x".repeat(5000);
    const m = montarMensagensAviso("Anúncio novo", "2026-11-23", {
      regras: [],
      exemplos: [{ anuncio: longo, publicado }],
      correcoes: [],
    });
    expect(m.map((x) => x.role)).toEqual(["system", "user", "assistant", "user"]);
    expect((m[1]!.content as string).length).toBeLessThan(1600);
    expect(m.at(-1)!.content).toContain("Anúncio novo");
    const resposta = JSON.parse(m[2]!.content as string);
    expect(resposta.destaques).toEqual(["10% do supply para a comunidade", "Claim até 15/11"]);
    expect(resposta.perfil_x).toBe("ExtendFi");
    expect(resposta.chamada_x).toBeNull();
  });

  it("lista as correções no sistema", () => {
    const m = montarMensagensAviso("Anúncio novo", "2026-11-23", {
      regras: [],
      exemplos: [],
      correcoes: [{ campo: "título", ia: "Extend lança airdrop!!!", publicado: "Extend abre o claim do EXT" }],
    });
    expect(m[0]!.content).toContain('título: a IA escreveu "Extend lança airdrop!!!"; foi publicado "Extend abre o claim do EXT"');
  });
});

describe("correcoesEntre", () => {
  it("só os campos de estilo que mudaram, ignorando espaço", () => {
    const sugestao = { ...publicado, titulo: "Extend lança airdrop!!!", resumo: ` ${publicado.resumo}\n`, link: "https://outro.example" };
    const c = correcoesEntre(sugestao, publicado);
    expect(c).toEqual([{ campo: "título", ia: "Extend lança airdrop!!!", publicado: "Extend abre o claim do EXT" }]);
  });

  it("campo apagado na revisão aparece como vazio", () => {
    const c = correcoesEntre({ ...publicado, acao: "Faça o claim" }, publicado);
    expect(c).toEqual([{ campo: "o que fazer", ia: "Faça o claim", publicado: "(vazio)" }]);
  });

  it("rascunho antigo sem algum campo não quebra", () => {
    expect(() => correcoesEntre({ titulo: "a" }, publicado)).not.toThrow();
  });
});

describe("valoresComoResposta", () => {
  it("é lida de volta pelo mesmo interpretador das respostas da IA", () => {
    const anuncio =
      "Extend: claim of EXT open until 15 November. https://claim.extend.example/airdrop @ExtendFi $EXT";
    const lido = interpretarAviso(JSON.parse(valoresComoResposta(publicado)), anuncio);
    expect(lido?.valores.titulo).toBe(publicado.titulo);
    expect(lido?.valores.destaques).toBe(publicado.destaques);
    expect(lido?.valores.link).toBe(publicado.link);
  });
});
