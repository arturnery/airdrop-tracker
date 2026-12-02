import "server-only";

import { env } from "./env";

/** O endereço do site nos links que saem dele (Discord), sem barra no fim. */
export function enderecoPublico(): string | null {
  if (env.SITE_URL) return env.SITE_URL.replace(/\/$/, "");
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return host ? `https://${host}` : null;
}
