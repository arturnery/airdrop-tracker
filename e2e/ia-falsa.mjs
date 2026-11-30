/**
 * IA falsa no formato da API da OpenAI, para os testes de ponta a ponta não
 * dependerem de chave, de cota nem do humor de um modelo gratuito.
 *
 * Responde ao "Aviso com IA": monta um aviso a partir do link e do nome do
 * projeto que estiverem no anúncio, e, num pedido de ajuste, devolve o aviso
 * atual com o resumo encurtado. O que interessa testar é o caminho da tela ao
 * banco, não a qualidade do texto.
 *
 *   node e2e/ia-falsa.mjs   (porta 4010, ou IA_FALSA_PORTA)
 */
import { createServer } from "node:http";

const porta = Number(process.env.IA_FALSA_PORTA ?? 4010);

function responderAviso(mensagens) {
  const ultima = String(mensagens.at(-1)?.content ?? "");
  if (ultima.includes("Pedido de ajuste:")) {
    const atual = JSON.parse(ultima.match(/Aviso atual:\n(\{.*\})\n/)?.[1] ?? "{}");
    return { ...atual, resumo: "Resumo encurtado pela IA." };
  }
  const link = ultima.match(/https?:\/\/[^\s"]+/)?.[0] ?? null;
  return {
    titulo: "Projeto Teste abre o claim do token",
    resumo: "O Projeto Teste abriu o claim para quem participou. Vale para carteiras elegíveis.",
    destaques: ["10% do supply para a comunidade", "Claim aberto agora"],
    acao: "Conferir a elegibilidade\nFazer o claim",
    prazo: null,
    link,
    projeto: "Projeto Teste",
    perfil_x: null,
    ticker: null,
    alerta: "O claim é só pelo site oficial, então cuidado com golpes",
    post_oficial_x: null,
    chamada_x: null,
  };
}

createServer((req, res) => {
  if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
    res.writeHead(404).end();
    return;
  }
  let corpo = "";
  req.on("data", (parte) => (corpo += parte));
  req.on("end", () => {
    const { messages = [] } = JSON.parse(corpo || "{}");
    const sistema = String(messages[0]?.content ?? "");
    const conteudo = sistema.includes("prepara um aviso") ? responderAviso(messages) : {};
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify(conteudo) } }] }));
  });
}).listen(porta, () => console.log(`IA falsa na porta ${porta}`));
