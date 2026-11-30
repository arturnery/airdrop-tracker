"use client";

import { useState } from "react";
import { BookText, Loader2, Plus, X } from "lucide-react";

import { useDados } from "@/components/data-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { RegraEstilo } from "@/db/queries/estilo-avisos";

/**
 * O guia de estilo da IA dos avisos: as regras que entram em todo pedido.
 * Nascem das avaliações dos rascunhos ou são escritas aqui; apagar é o jeito
 * de corrigir uma regra que não vale mais.
 */
export function GuiaEstiloAviso({ regras, avisosDaIA }: { regras: RegraEstilo[]; avisosDaIA: number }) {
  const { acoes, salvando } = useDados();
  const [nova, setNova] = useState("");
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  /*
   * O que o servidor já confirmou e a lista ainda não mostra: a lista vem da
   * página, que só recarrega depois (`router.refresh`). Sem isto, o giro do
   * botão parava e a regra apagada continuava ali por segundos, como se o
   * clique não tivesse feito nada (achado pelo teste de ponta a ponta).
   */
  const [apagadas, setApagadas] = useState<Set<string>>(new Set());
  const [incluidas, setIncluidas] = useState<string[]>([]);
  const textos = new Set(regras.map((r) => r.texto));
  const visiveis: (RegraEstilo & { pendente?: boolean })[] = [
    ...regras.filter((r) => !apagadas.has(r.id)),
    ...incluidas.filter((t) => !textos.has(t)).map((t) => ({ id: `nova:${t}`, texto: t, pendente: true })),
  ];

  async function rodar(chave: string, acao: () => Promise<Record<string, string> | null>, aoDarCerto?: () => void) {
    setErro(null);
    setOcupado(chave);
    try {
      const erros = await acao();
      if (erros) setErro(Object.values(erros)[0] ?? "Não foi possível salvar.");
      else aoDarCerto?.();
    } catch {
      setErro("Não foi possível falar com o servidor. Tente de novo.");
    } finally {
      setOcupado(null);
    }
  }

  return (
    <Dialog onOpenChange={(aberto) => !aberto && setErro(null)}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost">
          <BookText className="size-4" aria-hidden="true" />
          Guia da IA
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Guia de estilo da IA</DialogTitle>
          <DialogDescription>
            Regras que a IA segue em todo aviso que monta. Além delas, ela usa como exemplo os últimos avisos publicados a
            partir de um rascunho seu ({avisosDaIA === 1 ? "1 até agora" : `${avisosDaIA} até agora`}) e o que você corrigiu
            neles.
          </DialogDescription>
        </DialogHeader>

        {visiveis.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            Nenhuma regra ainda. Escreva uma abaixo, ou comente ao avaliar um rascunho.
          </p>
        ) : (
          <ul className="divide-border max-h-72 divide-y overflow-y-auto rounded-md border">
            {visiveis.map((r) => (
              <li key={r.id} className="flex items-start gap-2 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 break-words">{r.texto}</span>
                {r.pendente ? (
                  <Loader2 className="text-muted-foreground mt-1.5 size-4 shrink-0 animate-spin" aria-label="Salvando" />
                ) : (
                  <button
                    type="button"
                    aria-label={`Apagar a regra: ${r.texto}`}
                    title="Apagar regra"
                    disabled={ocupado !== null}
                    onClick={() =>
                      rodar(r.id, () => acoes.excluirRegraEstilo(r.id), () => setApagadas((a) => new Set(a).add(r.id)))
                    }
                    className="text-muted-foreground hover:text-negative hover:bg-accent focus-visible:ring-ring inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50"
                  >
                    {ocupado === r.id ? (
                      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <X className="size-4" aria-hidden="true" />
                    )}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const texto = nova.trim();
            void rodar("nova", () => acoes.adicionarRegraEstilo({ texto }), () => {
              setNova("");
              setIncluidas((i) => [...i, texto]);
            });
          }}
        >
          <label className="min-w-0 flex-1">
            <span className="sr-only">Nova regra</span>
            <input
              value={nova}
              onChange={(e) => setNova(e.target.value)}
              maxLength={300}
              placeholder="Ex.: escrever o prazo sempre com o dia da semana"
              className="border-input focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full rounded-md border bg-transparent px-3 text-sm outline-none focus-visible:ring-[3px]"
            />
          </label>
          <Button type="submit" size="sm" disabled={ocupado !== null || salvando || nova.trim().length < 3}>
            {ocupado === "nova" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
            Incluir
          </Button>
        </form>

        {erro ? (
          <p role="alert" className="text-negative text-sm">
            {erro}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
