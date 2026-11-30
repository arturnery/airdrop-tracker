/**
 * Prepara o banco descartável dos testes de ponta a ponta: aplica as
 * migrações e cria as duas contas que os testes usam.
 *
 *   NEON_PROXY_LOCAL=http://db.localtest.me:4444/sql \
 *   DATABASE_URL=postgres://postgres:postgres@db.localtest.me:5432/main \
 *   npx tsx e2e/preparar.ts
 *
 * **Recusa qualquer banco que não seja local.** As senhas daqui são públicas
 * (estão neste arquivo), e o script não lê `.env.local` de propósito: um
 * engano de variável não pode criar conta de senha conhecida no banco de
 * desenvolvimento, muito menos em produção.
 */
import { neon } from "@neondatabase/serverless";
import bcrypt from "bcryptjs";
import { drizzle } from "drizzle-orm/neon-http";
import { migrate } from "drizzle-orm/neon-http/migrator";

import * as schema from "../db/schema";
import { apontarNeonParaProxyLocal } from "../lib/neon-local";
import { CONTAS } from "./contas";

const HOSTS_LOCAIS = new Set(["localhost", "127.0.0.1", "db.localtest.me"]);

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  const host = url.match(/@([^:/]+)/)?.[1] ?? "";
  if (!HOSTS_LOCAIS.has(host) || !process.env.NEON_PROXY_LOCAL) {
    console.error(`Recusado: o banco dos testes precisa ser local (host "${host || "?"}") e com NEON_PROXY_LOCAL.`);
    process.exit(1);
  }
  apontarNeonParaProxyLocal();
  const db = drizzle(neon(url), { schema });

  await migrate(db, { migrationsFolder: "drizzle" });
  console.log("migrações aplicadas");

  for (const conta of Object.values(CONTAS)) {
    await db
      .insert(schema.users)
      .values({
        email: conta.email,
        name: conta.nome,
        passwordHash: await bcrypt.hash(conta.senha, 10),
        role: conta.papel,
        status: "aprovado",
        mustChangePassword: false,
        reviewedAt: new Date(),
      })
      .onConflictDoNothing({ target: schema.users.email });
    console.log(`conta: ${conta.email}`);
  }
}

main().catch((erro) => {
  console.error(erro);
  process.exit(1);
});
