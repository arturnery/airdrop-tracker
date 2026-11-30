import { neonConfig } from "@neondatabase/serverless";

/**
 * Aponta o driver do Neon para um Postgres local, só nos testes de ponta a
 * ponta (`e2e/`, ARCHITECTURE §28).
 *
 * O app fala com o banco pelo protocolo HTTP do Neon, que um Postgres comum
 * não entende. No CI, um tradutor (a imagem `local-neon-http-proxy`) fica na
 * frente de um Postgres descartável, e esta variável diz ao driver onde ele
 * está. Sem ela, nada muda.
 *
 * Recusa subir na Vercel com a variável definida: lá ela só poderia ser
 * engano, e mandaria o site procurar o banco num endereço local.
 */
export function apontarNeonParaProxyLocal(): void {
  const endpoint = process.env.NEON_PROXY_LOCAL?.trim();
  if (!endpoint) return;
  if (process.env.VERCEL) {
    throw new Error("NEON_PROXY_LOCAL é só para os testes de ponta a ponta e não pode existir na Vercel.");
  }
  neonConfig.fetchEndpoint = endpoint;
}
