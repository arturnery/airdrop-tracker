"use client";

import { useState } from "react";
import { BookText, Loader2, Plus, X } from "lucide-react";

import { useDados } from "@/components/data-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import type { ReferenciaAviso, RegraEstilo } from "@/db/queries/estilo-avisos";
import { REFERENCIAS_NO_PEDIDO } from "@/lib/interpretar-aviso";

/**
 * Onde quem publica treina a IA dos avisos. Duas formas, em abas:
 *
 * - **Regras**: frases curtas que entram em todo pedido. Nascem das
 *   avaliações dos rascunhos ou são escritas aqui; apagar corrige uma regra
 *   que não vale mais.
 * - **Referências**: avisos de fora que agradam, colados inteiros, com o
 *   porquê. Ensinam pelo exemplo o que é difícil dizer numa regra.
 */
export function GuiaEstiloAviso({
  regras,
  avisosDaIA,
  referencias,
}: {
  regras: RegraEstilo[];
  avisosDaIA: number;
  referencias: ReferenciaAviso[];
}) {
  const [erro, setErro] = useState<string | null>(null);
  return (
    <Dialog onOpenChange={(aberto) => !aberto && setErro(null)}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost">
          <BookText className="size-4" aria-hidden="true" />
          Treinar a IA
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Treinar a IA dos avisos</DialogTitle>
          <DialogDescription>
            Tudo o que está aqui vai junto em cada aviso que a IA monta. Ela também aprende com os avisos publicados a
            partir de um rascunho dela ({avisosDaIA === 1 ? "1 até agora" : `${avisosDaIA} até agora`}) e com o que você
            corrigiu neles.
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="regras" onValueChange={() => setErro(null)}>
          <TabsList>
            <TabsTrigger value="regras">Regras ({regras.length})</TabsTrigger>
            <TabsTrigger value="referencias">Referências ({referencias.length})</TabsTrigger>
          </TabsList>
          <TabsContent value="regras" className="mt-3 space-y-3">
            <Regras regras={regras} setErro={setErro} />
          </TabsContent>
          <TabsContent value="referencias" className="mt-3 space-y-3">
            <Referencias referencias={referencias} setErro={setErro} />
          </TabsContent>
        </Tabs>
        {erro ? (
          <p role="alert" className="text-negative text-sm">
            {erro}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

type AoErrar = (erro: string | null) => void;

/** Roda uma ação do guia com o botão em espera e o erro no lugar de sempre. */
function useRodar(setErro: AoErrar) {
  const [ocupado, setOcupado] = useState<string | null>(null);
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
  return { ocupado, rodar };
}

const classeApagar =
  "text-muted-foreground hover:text-negative hover:bg-accent focus-visible:ring-ring inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50";
const classeCampo =
  "border-input focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full rounded-md border bg-transparent px-3 text-sm outline-none focus-visible:ring-[3px]";

function Regras({ regras, setErro }: { regras: RegraEstilo[]; setErro: AoErrar }) {
  const { acoes, salvando } = useDados();
  const [nova, setNova] = useState("");
  const { ocupado, rodar } = useRodar(setErro);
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

  return (
    <>
      <p className="text-muted-foreground text-sm">
        Frases curtas que a IA segue sempre, como &quot;título com no máximo 8 palavras&quot;.
      </p>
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
                  className={classeApagar}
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
            className={classeCampo}
          />
        </label>
        <Button type="submit" size="sm" disabled={ocupado !== null || salvando || nova.trim().length < 3}>
          {ocupado === "nova" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
          Incluir
        </Button>
      </form>
    </>
  );
}

const LIDAS_POR_PEDIDO = REFERENCIAS_NO_PEDIDO;

function Referencias({ referencias, setErro }: { referencias: ReferenciaAviso[]; setErro: AoErrar }) {
  const { acoes, salvando } = useDados();
  const [texto, setTexto] = useState("");
  const [observacao, setObservacao] = useState("");
  const { ocupado, rodar } = useRodar(setErro);
  // Mesmo motivo das regras: mostrar o que o servidor confirmou antes de a página recarregar.
  const [apagadas, setApagadas] = useState<Set<string>>(new Set());
  const [incluidas, setIncluidas] = useState<ReferenciaAviso[]>([]);
  const textos = new Set(referencias.map((r) => r.texto));
  const visiveis: (ReferenciaAviso & { pendente?: boolean })[] = [
    ...incluidas.filter((r) => !textos.has(r.texto)).map((r) => ({ ...r, pendente: true })),
    ...referencias.filter((r) => !apagadas.has(r.id)),
  ];

  return (
    <>
      <p className="text-muted-foreground text-sm">
        Cole um aviso que você gostou, de qualquer projeto ou comunidade, e diga o que agrada nele. A IA copia o jeito de
        escrever, nunca os fatos. As {LIDAS_POR_PEDIDO} mais recentes vão em cada pedido.
      </p>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          const nova = { texto: texto.trim(), observacao: observacao.trim() };
          void rodar("nova", () => acoes.adicionarReferenciaAviso(nova), () => {
            setTexto("");
            setObservacao("");
            setIncluidas((i) => [{ id: `nova:${nova.texto}`, texto: nova.texto, observacao: nova.observacao || null }, ...i]);
          });
        }}
      >
        <label className="block space-y-1">
          <span className="text-sm font-medium">Aviso de referência</span>
          <Textarea
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            maxLength={4000}
            rows={5}
            placeholder="Cole aqui o aviso inteiro"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-sm font-medium">O que agrada nele (opcional)</span>
          <input
            value={observacao}
            onChange={(e) => setObservacao(e.target.value)}
            maxLength={300}
            placeholder="Ex.: alerta curto no topo e passos numerados"
            className={classeCampo}
          />
        </label>
        <Button type="submit" size="sm" disabled={ocupado !== null || salvando || texto.trim().length < 40}>
          {ocupado === "nova" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
          Guardar referência
        </Button>
      </form>

      {visiveis.length === 0 ? (
        <p className="text-muted-foreground text-sm">Nenhuma referência ainda.</p>
      ) : (
        <ul className="divide-border max-h-64 divide-y overflow-y-auto rounded-md border">
          {visiveis.map((r, i) => (
            <li key={r.id} className="flex items-start gap-2 px-3 py-2 text-sm">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="line-clamp-3 break-words whitespace-pre-line">{r.texto}</p>
                {r.observacao ? <p className="text-muted-foreground text-xs">O que agrada: {r.observacao}</p> : null}
                {i >= LIDAS_POR_PEDIDO ? (
                  <p className="text-muted-foreground text-xs">
                    Guardada, mas fora dos pedidos: só as {LIDAS_POR_PEDIDO} mais recentes entram.
                  </p>
                ) : null}
              </div>
              {r.pendente ? (
                <Loader2 className="text-muted-foreground mt-1.5 size-4 shrink-0 animate-spin" aria-label="Salvando" />
              ) : (
                <button
                  type="button"
                  aria-label={`Apagar a referência: ${r.texto.slice(0, 60)}`}
                  title="Apagar referência"
                  disabled={ocupado !== null}
                  onClick={() =>
                    rodar(r.id, () => acoes.excluirReferenciaAviso(r.id), () => setApagadas((a) => new Set(a).add(r.id)))
                  }
                  className={classeApagar}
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
    </>
  );
}
