import { AvisosView } from "@/components/views/avisos-view";
import { listarAvisos } from "@/db/queries/avisos";
import { contarAvisosDaIA, listarReferenciasAviso, listarRegrasEstilo } from "@/db/queries/estilo-avisos";
import { exigirSessao } from "@/lib/auth";
import { env } from "@/lib/env";

/** Mural de avisos da área Airdrops. Todos leem; quem administra publica. */
export default async function AvisosPage() {
  const sessao = await exigirSessao();
  const ehAdmin = sessao.papel === "admin";
  // O guia da IA é de quem publica: membro não recebe nem a lista.
  const [avisos, guia] = await Promise.all([
    listarAvisos("airdrops"),
    ehAdmin ? Promise.all([listarRegrasEstilo(), contarAvisosDaIA(), listarReferenciasAviso()]) : null,
  ]);
  return (
    <AvisosView
      avisos={avisos}
      ehAdmin={ehAdmin}
      discordConfigurado={Boolean(env.DISCORD_WEBHOOK_AVISOS)}
      guiaDaIA={guia ? { regras: guia[0], avisosDaIA: guia[1], referencias: guia[2] } : undefined}
    />
  );
}
