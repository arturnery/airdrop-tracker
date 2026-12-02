# Diário de desenvolvimento

Registro cronológico das decisões, dos problemas encontrados e do raciocínio por trás de
cada escolha. O [`ARCHITECTURE.md`](ARCHITECTURE.md) diz **como o sistema é**; este
documento diz **como se chegou até ele**: incluindo o que foi descartado e o que deu
errado no caminho.

---

## Marco 0: Arquitetura antes de qualquer código

**Ponto de partida:** uma planilha do Google Sheets com as colunas
`Data | Projeto | Conta/Wallet | Ação Realizada | Valor | Status`.

### Três problemas estruturais na planilha

Antes de propor solução, o diagnóstico do que estava errado no modelo atual:

1. **Conta era texto solto.** `chrome (Perfil 1)`, `brave` e `mbox` eram redigitados a
   cada linha. Sem a entidade "conta", era impossível responder *"quanto essa carteira
   tem espalhado entre todos os projetos?"*: uma pergunta central para quem farma com
   múltiplas contas.

2. **Depósito e saldo dividiam a mesma coluna.** `Depósito na Plataforma` é um evento de
   fluxo (somável); `Saldo Atualizado` é uma foto do saldo (não somável). Somar a coluna
   de valor misturava dinheiro que entrou com dinheiro que já estava lá: **o total da
   planilha estava simplesmente errado**. Esta virou a correção central do modelo:
   `transactions` e `balance_snapshots` são tabelas separadas.

3. **`Status: Pendente` significava duas coisas.** Ora "não executei essa ação" (tarefa),
   ora "o airdrop não caiu" (estado do projeto). Conceitos distintos precisam de tabelas
   distintas.

### Escolha de stack

O produto pedia renderização no servidor: as telas são cálculo pesado sobre muitos
lançamentos, e mandar o dataset inteiro para o navegador calcular seria trabalho a mais
com resultado pior. Isso já apontava para Next.js com App Router.

Pesou também um critério meu, e vale declará-lo em vez de fingir que a decisão foi
puramente técnica: meu conhecimento de Next.js era teórico, e este era o projeto certo
para aplicá-lo a fundo. O anterior para o mesmo cliente (landing page com captação de
leads) usava `Vite + Express + tRPC`, que resolve outro tipo de problema.

**Decisão:** Next.js 16 (App Router) + Drizzle + Neon + Zod + Tailwind/shadcn + Vitest.
Mantém 80% da stack que já domino: só a camada de servidor muda, de `Express + tRPC` para
`Server Components + Server Actions`. Risco de execução baixo, e a camada trocada é
exatamente a que o produto mais usa.

**Descartado:** manter tRPC dentro do Next. tRPC resolve type-safety entre cliente e
servidor separados; no App Router, Server Actions já são type-safe por construção. As
duas camadas se sobreporiam sem ganho.

### Revisão da própria arquitetura

Ao revisar o documento para aplicar duas melhorias pedidas, **quatro furos apareceram no
que eu mesmo tinha escrito**:

| Furo | Consequência se tivesse ficado |
|---|---|
| `account_id` nullable nas tabelas de movimento | Linhas órfãs somando no total do projeto sem aparecer na tabela conta-por-conta; os dois números nunca fechariam |
| FKs independentes para projeto e conta | Nada impediria registrar dinheiro numa conta jamais vinculada àquele projeto |
| Meta `volume_usd` sem fonte de dados | Métrica que nunca atualizaria: volume de trading não se deriva de depósito |
| Faltava `server-only` na camada de dados | Um import errado num Client Component empacotaria a `DATABASE_URL` no bundle do navegador |

Corrigidos com: `NOT NULL`, FK composta apontando para `project_accounts`, tipo
`volume_traded` + tabela `goal_entries`, e `import "server-only"` obrigatório em `db/`.

**Lição registrada:** revisar arquitetura escrita por si mesmo, com algum distanciamento,
encontra o que a escrita original não vê. Três revisões antes da primeira linha de código.

---

## Marco 1: Fase 0: infraestrutura

Setup do projeto: Next.js, TypeScript strict, Drizzle, Neon, Tailwind, shadcn, Vitest.

### Versões reais divergiram do planejado

O documento dizia "Next.js 15"; a versão atual era **16.2.12**. Também Zod 4 (API de
validação de string mudou) e Tailwind 4 (configuração por CSS, sem `tailwind.config.js`).
A arquitetura foi atualizada com as versões instaladas em vez de manter a ficção do
planejamento.

### A guarda `server-only` foi testada, não assumida

Documentar "isso protege contra X" sem verificar é como não ter proteção. Criei
temporariamente um Client Component importando o banco e rodei o build:

```
'server-only' cannot be imported from a Client Component module
  ./lib/env.ts → ./db/index.ts → ./app/probe/probe.tsx [Client Component Browser]
```

Falhou como devia, com o rastro completo do import. A sonda foi removida depois.

**Erro cometido no caminho:** a primeira tentativa usou a pasta `app/_probe/`. Pastas com
`_` são privadas no Next e não viram rota: a página nunca foi compilada e o build passou,
dando a falsa impressão de que a proteção não funcionava. Renomear para `app/probe/`
revelou o comportamento real.

### `money.ts`: os testes encontraram dois bugs meus

Aritmética monetária em centavos inteiros: valor em dinheiro nunca passa por float. Ao
escrever os testes, dois defeitos apareceram:

1. **`"1.2.3,4,5"` era aceito como válido.** Faltava validar agrupamento de milhar.
   Corrigido com regex de grupos exatos de 3 dígitos.

2. **`"10.005"` é genuinamente ambíguo**: dez mil e cinco (milhar brasileiro) ou dez com
   três casas decimais? Não há como desambiguar sem quebrar `"1.234"`, que precisa valer
   mil duzentos e trinta e quatro no teclado BR.

   **Decisão:** interpretar como milhar, documentar na função e travar com um teste que
   explica o porquê:

   ```ts
   it("resolve o caso ambíguo de 3 dígitos como milhar", () => {
     expect(parseUserInput("10.005")).toEqual({ ok: true, value: 1_000_500 });
   });
   ```

   Se alguém mudar a heurística, o teste quebra e força uma decisão consciente em vez de
   uma mudança acidental.

---

## Marco 2: Front completo com dados de desenvolvimento

Pedido: construir a interface antes do backend, para avaliar o produto antes de investir
no banco.

### A regra que impediu retrabalho

Dados mock atrás da **mesma interface** que as queries reais teriam:

- `db/queries` devolve os view models de `lib/types`, com assinatura `async`;
- as fixtures reproduzem o formato do Drizzle: `numeric` como **string**, data como
  `"YYYY-MM-DD"` sem timezone.

A agregação já opera sobre o formato real. Trocar fixture por SQL não muda a lógica.

### Decisão de produto: exposição estimada vs. confirmada

Um par projeto×conta pode não ter nenhum snapshot de saldo (foi aportado hoje, por
exemplo). Três opções:

| Tratamento | Problema |
|---|---|
| Contar como zero | Prejuízo fictício de 100% em todo projeto recém-aportado |
| Assumir igual ao aporte, sem avisar | Falsa precisão |
| **Estimar pelo aporte e propagar a incerteza** | Escolhido |

A função devolve `confirmed: false`, e a interface mostra *"10 de 11 contas com saldo
confirmado"* mais um alerta de que o resultado é otimista. **A honestidade sobre a
incerteza fica visível, não escondida.**

### Dados reais expuseram uma inconsistência real

Nas transcrições da planilha, `Meridian / navegador` tem dois snapshots de saldo e **nenhum
depósito registrado**. A interface mostra o saldo sem aporte em vez de corrigir ou
esconder: é informação legítima para o dono decidir o que fazer.

### Acessibilidade medida, não estimada

- Contraste de todos os tokens calculado contra as duas superfícies: pior caso **6.63:1**,
  acima do mínimo AA de 4.5:1.
- **Bug encontrado:** a navegação estava duplicada no DOM (uma cópia para mobile, outra
  para desktop), fazendo leitor de tela anunciar dois menus idênticos. Unificada em um
  único `<nav>` com classes responsivas.

### Gráfico: série única recebe cor única

O gráfico de capital por projeto usa **uma cor só**. Pintar cada projeto de um tom
diferente seria decoração: a identidade já vem do rótulo de texto. O valor aparece
escrito ao lado, então nada depende de enxergar cor ou comprimento. Construído em CSS
puro: acessível por construção e sem biblioteca no bundle.

---

## Marco 3: Formulários em modo local

Pedido: poder cadastrar dados para testar, ainda sem backend.

### Bug relatado: "nos projetos, ao clicar não entra no projeto"

**Diagnóstico:** apenas o texto do nome era link. Clicar em qualquer outro ponto do card
não fazia nada.

**Correção:** *stretched link*: o `<Link>` continua sendo um único link real (bom para
teclado e leitor de tela), mas seu `::after` cobre o card inteiro. Envolver o card no
`<Link>` aninharia os links internos, o que é HTML inválido.

### Refatoração que evitou jogar trabalho fora

Para os formulários funcionarem localmente sem descartar a arquitetura, a agregação saiu
de `db/queries` para `lib/selectors` como funções puras:

```
(Dataset, hoje) → view model
```

Nenhuma sabe se o `Dataset` veio do localStorage ou do Postgres. O mesmo código serve os
dois modos, e `db/queries/index.ts` ficou como ponto de retorno explícito.

### O linter apontou um erro real

Escrevi `setState` dentro de `useEffect` para ler o localStorage após a hidratação. A
regra `react-hooks/set-state-in-effect` do React Compiler acusou renderização em cascata.

**Silenciar seria mais rápido e pior.** Reescrito com `useSyncExternalStore`, que é o
mecanismo do React para ler sistema externo: `getServerSnapshot` entrega as fixtures que
o servidor renderizou, `getSnapshot` entrega o localStorage. Sem divergência de hidratação
e sem render extra.

---

## Marco 4: Edição e exclusão

### Bug relatado: "todos os botões verdes não estão funcionando"

**Diagnóstico:** o componente do botão primário não repassava as props recebidas.

```tsx
function BotaoNovo({ children }) {        // ← descarta as props
  return <Button size="sm">…</Button>
}
```

`DialogTrigger asChild` clona o elemento e injeta `onClick` **nas props**: que iam para
o lixo. Os botões *outline* funcionavam por usarem `<Button>` direto, o que explicava
exatamente por que só os verdes falhavam. Um `{...props}` corrigiu as cinco chamadas.

**Lição:** um componente que envolve outro e não faz spread de props quebra silenciosamente
qualquer padrão `asChild`.

### Segundo erro meu, pego na revisão

O gatilho de exclusão tinha sido escrito como `<span onClick>`: não alcançável por Tab.
Trocado por `AlertDialogTrigger asChild` sobre um `<button>` real.

### Exclusão em cascata: decisões de produto

Replicando o que as FKs fariam no banco, com duas escolhas que não são óbvias:

- **Desvincular conta de um projeto** remove só os movimentos daquele par. Tirar `chrome`
  de um projeto não mexe no `chrome` de outro.
- **Apagar uma conta** converte suas tarefas específicas em tarefas de todas as contas,
  em vez de apagá-las. A intenção de farming sobrevive à conta.

A confirmação informa o tamanho do estrago: *"isso também apaga 8 lançamentos e 2
tarefas"*: em vez de um "tem certeza?" genérico, já que não há desfazer por item.

### Segunda extração para funções puras

A lógica de cascata tinha nascido dentro do componente React: **impossível de testar**.
Movida para `lib/mutations` como `(Dataset, dados) → Dataset`. O provider caiu para uma
casca fina de delegação, e entraram 17 testes que antes não existiam: incluindo um que
garante que nenhuma mutação altera o dataset original.

São as mesmas transformações que as Server Actions vão executar contra o Postgres. O teste
que diz "apagar um projeto faz o total cair de $242 para $142" continua valendo depois da
migração.

---

## Marco 5: Histórico, categoria e filtros

### Histórico: feed derivado, não tabela de auditoria

Duas abordagens possíveis:

| | Feed derivado (escolhido) | Tabela de auditoria |
|---|---|---|
| Fonte | Os próprios registros | Gravação de cada ação |
| Alcance | Funciona sobre todo o histórico existente | Só vale a partir do dia em que existe |
| Mostra | O que foi feito | Também quem editou e apagou |
| Custo | Zero tabelas novas | Tabela + escrita em toda mutação |

Escolhido o derivado, com a limitação declarada em código e ao usuário: mostra **o que
foi feito**, não **o que foi editado**.

### Categoria de projeto

`Liquidez (farm passivo)` · `Interações semanais` · `Perps`: classificação por **tipo de
esforço**, que é o que determina a rotina de trabalho.

### Filtros: contagem vem do conjunto completo

Detalhe de usabilidade decidido de propósito: os contadores dos chips refletem o total,
não o resultado filtrado. Se viessem do filtrado, escolher "Perps" faria as outras
categorias mostrarem 0: e o usuário perderia a referência de quantos existem. Filtros que
não devolveriam nada são escondidos em vez de oferecidos.

---

## Marco 6: Modelo de perfis compartilhados

Contexto: a ferramenta será aberta para a comunidade, cada pessoa com seu perfil,
podendo **ver** o perfil dos outros mas não editar.

### Audit log descartado: com justificativa

Eu havia sugerido reservar espaço para uma tabela de auditoria. O usuário apontou que
cada pessoa só altera os próprios dados.

**Ele estava certo.** Se só o dono escreve nos próprios registros, o autor de qualquer
alteração é sempre o dono: `user_id` já responde "quem". Auditoria só faria sentido com
várias pessoas editando o mesmo perfil. Descartado.

### O que o compartilhamento realmente exige

Uma distinção que o modelo de dono único não tinha:

| | Significado |
|---|---|
| **viewer** | quem está com a sessão aberta |
| **owner** | de quem são os dados exibidos |

Hoje `db/queries` assume que coincidem. Na fase 7 passa a receber `ownerId` e consultar
permissão: a mudança de maior alcance da fase de backend, registrada antes de começar.

### Duas armadilhas registradas

1. **Esconder botão não é autorização.** Um perfil em modo leitura que só oculta botões
   continua editável por quem souber montar a requisição. A recusa que vale é a da Server
   Action.
2. **Campo escondido não é campo filtrado.** Valor que não pode ser visto não pode sair da
   query e ser ocultado por CSS: estaria no HTML, legível no inspetor.

### Rótulo de conta separado de endereço de carteira

O usuário marcou "contas e carteiras" como visível. Separei em duas chaves porque os
riscos são diferentes:

- **Rótulo** (`chrome (Perfil 1)`) comunica a estratégia multi-conta. É o conteúdo útil
  para a comunidade, sem custo.
- **Endereço** (`0x…`) permite ler todo o histórico on-chain e, o mais grave,
  **correlacionar as contas entre si**. Vários projetos usam análise de cluster para
  desqualificar farming multi-conta: publicar os endereços juntos entrega o agrupamento
  pronto. Não é só privacidade: pode custar os airdrops.

`show_wallets` nasce desligado e exige ato explícito. A decisão continua do usuário, mas
não fica embutida numa escolha única.

---

## Marco 7: Programas de pontos e descrição nos saldos

Dois pedidos: acompanhar os programas de pontos (para uma live semanal com a comunidade,
mostrando a evolução do acúmulo) e um campo de descrição ao registrar saldo.

### A armadilha resolvida antes de codar

O pedido foi *"igual tem do capital, coloque uma parte de pontos"*, o que sugeriria
espelhar a estrutura do dinheiro: inclusive um indicador de total.

**Não funciona.** Mil pontos de um projeto e mil de outro são unidades diferentes; somá-los
é como somar moedas sem câmbio. O total geral seria um número sem significado exibido com
aparência de precisão.

**Decisão:** agregação só **dentro** do projeto, entre suas contas. Entre projetos, o que
se compara é a **variação**, não o acumulado. A interface não tem, em lugar nenhum, um
indicador de "total de pontos".

### Aritmética própria em vez de reaproveitar `money.ts`

Reusar `Cents` teria sido menos código, com três problemas:

| | Dinheiro | Pontos |
|---|---|---|
| Escala | 2 casas | 4 casas, valores maiores |
| Unidade | única (USD) | uma por projeto |
| Entra em P&L | sim | **nunca** |

O terceiro item decidiu: com tipos separados, somar ponto com dinheiro é **erro de
compilação**. Compartilhando o tipo, seria um bug silencioso esperando acontecer.

### Modelo: foto, não extrato

Programas de pontos exibem um acumulado ("você tem 12.450 pontos"), não um histórico de
ganhos. Então o modelo é o mesmo dos saldos em dólar: registra-se o total do dia, e o
ganho do período é a diferença entre duas medições.

**Detalhe que exigiu cuidado:** as contas nem sempre são medidas no mesmo dia. Comparar
"total de hoje" com "total de uma semana atrás" misturaria contas medidas em momentos
diferentes. A variação é calculada **conta a conta** e só depois somada.

Também: um programa com uma única medição devolve variação `null`, não zero: exibir
"+0" na estreia sugeriria estagnação onde só falta base de comparação.

### O teste encontrou outro bug de parsing

`parsePointsInput("1.5,5")` era aceito como 15,5. O parser separava inteiro e decimal
corretamente mas não validava o **agrupamento de milhar** da parte inteira: `"1.5"` não
é agrupamento válido, porque milhar exige grupos de exatos 3 dígitos.

É exatamente o mesmo defeito que `money.ts` teve no Marco 1, cometido de novo em código
novo. Corrigido com a mesma validação de agrupamento.

**Lição:** ao escrever um segundo parser com regra parecida, revisar os casos-limite que o
primeiro já resolveu: a memória de ter corrigido não impede repetir.

### Descrição nos saldos

O campo `note` já existia no schema documentado, mas não no formulário. Ao registrar um
saldo, agora se explica **o que mudou** em relação ao anterior: "rendimento do DeFi",
"perda no trade", "migrado do capital de farm".

A nota aparece no histórico do projeto e no feed de atividade, substituindo o rótulo
genérico "Saldo atualizado" quando existe. Um saldo que caiu passa a dizer por quê.

### Correção: o risco estava no lugar errado

Projeto com status `descartado` aparecia com a **palavra "Descartado" riscada** dentro do
badge, em vez do nome do projeto. O `line-through` tinha ido parar no estilo do rótulo:
o que, além de não comunicar nada, deixava o próprio rótulo difícil de ler.

O risco pertence ao **nome**: é ele que representa a coisa abandonada. Extraído para um
helper `nomeRiscado(status)` aplicado no card, na tabela do dashboard, no cabeçalho e na
trilha do projeto, com teste travando o comportamento.

## Marco 8: Livro-razão e aportes em token

Pergunta do usuário: *"qual seria a diferença de registrar saldo para novo lançamento?"*

A dúvida em si já era o diagnóstico. Se quem construiu a rotina não sabe qual usar,
a interface não está comunicando: e essa era a distinção central do modelo.

### A decisão: um só caminho de entrada

Em vez de explicar melhor a diferença, o usuário preferiu eliminá-la: **tudo vira
lançamento**, e o saldo passa a ser a soma deles. A motivação é boa: o histórico passa a
explicar cada centavo, em vez de o saldo aparecer sem origem.

O risco foi apontado antes de executar: **variação não registrada nunca aparece**. Com
foto de saldo, bastava olhar a plataforma e corrigir; com razão puro, é preciso descobrir
o que faltou. Ofereci um tipo "Ajuste de saldo" (digita o total, o sistema grava a
diferença) como meio-termo, e o usuário optou pelo modelo puro, ciente da contrapartida.

Consequências no código:

- `balance_snapshots` desapareceu do modelo, das telas e dos testes;
- entrou o tipo `yield` (rendimento): era o caso de uso concreto: *"dia 15 olhei e rendeu
  $1, adiciono $1 de rendimento"*;
- `exposureForPair` deixou de escolher entre snapshot e estimativa: é soma direta;
- todo o aparato de "cobertura de saldo confirmado" saiu, porque não existe mais saldo
  não confirmado.

### O erro que quase passou na fórmula

Ao reescrever o resumo financeiro, escrevi:

```
resultado = exposição + airdrops − aportado − |taxas|
```

Errado. No razão, a retirada já **reduziu** a exposição por ser um movimento negativo:
mas o dinheiro sacado continua sendo do usuário. Aportar 100 e sacar 30 deixa 70 na
plataforma e 30 no bolso: resultado **zero**, e a fórmula acima diria prejuízo de 30.

```
resultado = exposição + |retirado| + airdrops − aportado − |taxas|
```

A retirada entra duas vezes de propósito. Está comentado no código e travado por teste,
porque parece erro para quem lê rápido.

### Aportes em token

Pedido: *"depositei $100 ou 1 SOL: assim podemos saber se estamos ganhando no valor do
token ou não"*.

Modelo escolhido: cada lançamento pode ter `tokenSymbol` e `tokenAmount` além do valor em
dólar. O dólar fica **congelado na data** (foi o que se aportou); a posição em token é
**revalorizada** pela cotação atual. A diferença entre os dois é exatamente o ganho de
preço.

| | |
|---|---|
| Aportado | $180 (1 SOL a $180, congelado) |
| Exposição | $195 (1 SOL × cotação atual) |
| Resultado | +$15 (+8,3%) |

**Cotação manual, sem API.** O usuário informa o preço em `/cotacoes` e atualiza quando
quiser: tipicamente antes da live semanal. Escolhido em vez de CoinGecko para não
adicionar dependência externa, chave e ponto de falha a um app que roda sem backend.

Duas decisões de honestidade:

- **Token sem cotação não é avaliado a zero nem a preço inventado**: mantém o valor
  aportado e a interface avisa quais símbolos estão pendentes. Subestimar seria tão errado
  quanto chutar.
- **A data da cotação fica visível.** Preço de duas semanas atrás avaliando a posição de
  hoje é pior que nenhum, e só dá para perceber isso se a data estiver à vista.

### O preço unitário estava implícito

Ao testar, o usuário notou: lançando $100 e 2 SOL, em lugar nenhum aparecia que a entrada
foi a $50 por SOL. O dado existia, investido ÷ quantidade, mas nunca era mostrado.

Dois lugares passaram a exibi-lo:

- **No formulário, enquanto digita.** Valor e quantidade ficam no mesmo bloco e o preço
  aparece embaixo em tempo real. Serve de conferência: quem quis lançar 0,2 SOL e digitou
  2 vê "$50 por SOL" onde esperava "$500" antes de salvar.
- **Na posição do projeto**, lado a lado com a cotação atual. "Preço de entrada $180 ·
  Cotação hoje $195" responde de imediato à pergunta que motivou o recurso.

O preço não é campo: continua derivado. Guardá-lo permitiria divergir do valor e da
quantidade se um deles fosse editado depois.

### Por que `fee_gas` saiu do saldo

Aproveitei a reescrita para separar: gas sai do bolso, não da posição na plataforma. Antes
era somado junto; agora entra no resultado como custo, mas não reduz a exposição. Um teste
fixa isso.

## Marco 9: Telas de entrada

Pedido: tela de login. Duas coisas precisaram ser separadas antes de codar.

### Autenticação não é autorização

O usuário justificou a escolha de e-mail e senha assim: *"assim consigo autorizar a
entrada apenas de pessoas que eu quiser"*. A premissa não se sustenta:

| | |
|---|---|
| **Autenticação** | provar que você é você: senha, Google, Discord |
| **Autorização** | decidir se você pode entrar |

Com "entrar com Google" ainda dá para liberar só quem se quer; com e-mail e senha,
qualquer um se cadastra se não houver trava. O que garante "só assinantes" é a trava, não
o método.

Feita a distinção, ele escolheu **cadastro livre com aprovação manual**: e e-mail e senha
seguiram valendo, agora por preferência e não por um controle que não existia.

### A tela que quase não foi feita

Aprovação manual implica um estado entre "cadastrou" e "entrou". Sem tela para ele, a
pessoa se cadastra, tenta entrar, é recusada e conclui que quebrou. `/aguardando-aprovacao`
existe para dizer o que acontece a seguir: e para evitar a mensagem de suporte que viria.

### Decisões de segurança nas telas

- **Recuperação de senha não confirma se o e-mail existe.** A mensagem é sempre "se houver
  conta com esse e-mail, o link chega". Dizer "não encontrado" transformaria a tela num
  verificador de quem tem conta.
- **Senha exige comprimento, não símbolos.** Regra complexa empurra para senha previsível
  ou anotada. O que protege de verdade é hash no servidor e limite de tentativas: ambos
  do backend.
- **`autocomplete` correto** (`email`, `current-password`, `new-password`), para que
  gerenciador de senha funcione. Sem isso, o incentivo é criar senha fácil de digitar.

### O aviso que ficou na tela

As telas validam formato de verdade, mas não verificam credencial: não há servidor. Em
vez de deixar a ambiguidade, cada tela traz uma linha: *"Demonstração: a autenticação
entra na fase de backend"*. Sai junto com a entrada do Auth.js.

Estruturalmente, as rotas foram separadas em dois grupos: `app/(app)` com barra lateral e
`app/(auth)` sem: quem ainda não entrou não tem para onde navegar, e oferecer menu daria
caminhos que terminam em erro de permissão.

### Área de administração

A tela de aprovação (`/membros`) fechou o fluxo. Três decisões de produto nela:

**Ordem por quem espera há mais tempo**, não por cadastro mais recente. Numa fila de
aprovação, o mais antigo é o mais urgente: e é justamente ele que some do topo se a
ordenação for decrescente.

**Recusar pede um motivo**, guardado só para o administrador. Meses depois, "por que
recusei essa pessoa?" é uma pergunta real, e sem a nota a resposta se perde.

**Recusa não apaga.** O registro sai da fila mas fica no histórico: quem foi recusado não
volta como cadastro novo, e dá para reconsiderar com o motivo à vista.

Revogar acesso e reconsiderar uma recusa acabaram sendo a **mesma operação**: devolver
para a fila limpando a decisão anterior. Uma função, dois botões com rótulos diferentes.

A tela também obrigou a registrar um conceito que faltava na arquitetura: **papel**.
Alguém precisa aprovar, e essa pessoa vê e-mails que os demais não veem. `users.role` e a
verificação no servidor entraram no documento (§9.3) antes de existirem no código.

### O primeiro administrador

Pergunta do usuário: *"como eu vou ser o adm, qual seria meu login e senha?"*

Resposta curta: nenhum, ainda: nada é verificado. Mas a pergunta expôs um problema que
precisava ser resolvido antes do backend, não durante.

**A tela de aprovação exige um admin logado.** Se a conta do dono também depender de
aprovação, ninguém entra nunca. É o problema do ovo e da galinha, e ele aparece no
primeiro deploy: tarde demais para improvisar.

Três saídas foram avaliadas:

| Abordagem | Por que não |
|---|---|
| Primeiro cadastro vira admin | Abre uma corrida: quem descobrir a URL antes do dono assume o sistema |
| Promover por SQL na mão | Funciona, mas depende de lembrar o comando e de ter acesso ao banco na hora |
| **`ADMIN_EMAIL` em variável de ambiente** | Escolhida |

O que decidiu: a variável **não é alcançável pela aplicação nem adivinhável**, vale desde
o primeiro deploy (sem janela de exposição) e alterá-la depois **não rebaixa ninguém**:
o papel fica gravado no banco, a variável só atua no momento do cadastro.

**A variável não guarda senha.** Ela diz qual e-mail é o dono; a senha continua sendo
escolhida no cadastro e gravada como hash. O `db:seed` cria a conta com `password_hash`
nulo e não aceita senha por parâmetro: senha em variável de ambiente ou em argumento de
linha de comando termina no histórico do shell.

Junto entraram no schema os campos que a fila de aprovação já pressupunha: `role`,
`status`, `reviewed_at`, `review_note`: e `exigirAdmin()` em `lib/auth.ts`, ainda
lançando erro, para que a guarda exista antes das rotas que vão precisar dela.

## Marco 10: Backend: banco, escrita e sessão

O pedido foi *"cada mudança nos airdrops salva de acordo com a conta logada"*.
Três etapas, cada uma verificável antes da seguinte.

### A aposta arquitetural foi cobrada

Trocar fixtures por Postgres não tocou **nenhuma tela, nenhum selector e nenhuma função de
cálculo**. O único arquivo já existente que mudou foi `app/layout.tsx`, que passou a montar
o `Dataset` a partir do banco; o resto do commit é código novo (a camada de leitura e o
seed). Medido com `git show --stat 7c3c776`: 11 linhas removidas no total.

Isso foi possível porque `carregarDataset()` devolve exatamente a forma que as fixtures
devolviam. Os números conferiram sem ajuste: $337 aportado, $348,18 de exposição, +$11,18
de resultado, porque a mesma função pura calcula os dois.

Foi o retorno da decisão tomada lá no Marco 3, de separar agregação da origem dos dados.
Se as views lessem o banco diretamente, esta etapa teria reescrito o aplicativo inteiro.

### As regras saíram do código para o banco

O que estava em `lib/mutations` migrou para onde é mais difícil burlar:

| Regra | Onde vive agora |
|---|---|
| Cascata ao apagar projeto | `ON DELETE CASCADE` |
| Uma medição de pontos por dia | `unique` + `ON CONFLICT DO UPDATE` |
| Movimento exige par projeto×conta | **FK composta** |
| Reimportar planilha não duplica | `unique(user_id, dedupe_key)` |

A FK composta foi testada de propósito: um `INSERT` de lançamento com projeto e conta
aleatórios foi **recusado pelo banco**. A proteção não depende mais de a aplicação
lembrar de verificar.

`lib/mutations` permaneceu como especificação testada dessas regras, mesmo não sendo mais
o caminho de execução.

### Duas regras em toda Server Action

1. **O `userId` vem da sessão, nunca do formulário.** Aceitá-lo do cliente permitiria
   escrever no espaço de outra pessoa alterando um campo oculto.
2. **Todo `UPDATE` e `DELETE` filtra por `userId` além do id.** Buscar só por id
   significaria que conhecer um uuid alheio basta para alterá-lo.

Um caso exigiu cuidado extra: `project_accounts` não tem `user_id`: pende das duas
pontas. Sem checagem, alguém poderia vincular a própria conta ao projeto de outro
mandando os uuids. Daí o `exigirDono()`.

### O bug que o usuário encontrou testando

Ao criar uma cotação, o campo de preço acusava *"Invalid input: expected string, received
number"*.

**Causa:** o formulário validava no cliente e enviava `resultado.data`: já transformado:
para a Server Action, que validava de novo. Como os schemas convertem string em número
("$3" → 300 centavos), a segunda validação recebia número onde esperava string e recusava
**a própria saída**.

Afetava todo formulário com valor monetário, não só o de cotação.

**Correção:** enviar o objeto bruto. A validação no cliente serve para resposta rápida; a
que vale é a do servidor, e ela precisa receber o dado como o usuário digitou.

Entraram 7 testes que fixam a razão: um schema com `transform` **não é idempotente**, e
validar duas vezes o mesmo dado é sempre erro de desenho. Sem eles, o padrão voltaria no
próximo formulário.

### Autenticação

Auth.js com credenciais, senha em bcrypt (custo 12), sessão em JWT.

Três decisões de segurança que não são óbvias:

- **A recusa de login é sempre igual.** Senha errada, e-mail inexistente e conta não
  aprovada devolvem a mesma mensagem. Distinguir transformaria a tela num verificador de
  quem tem conta.
- **Sem hash, a senha ainda é processada.** Conta criada pelo seed não tem senha; retornar
  imediatamente faria o tempo de resposta revelar quais e-mails existem.
- **Cadastro não revela e-mail já usado.** A resposta é idêntica à de um cadastro novo.

O `status` é verificado no `authorize`, não só na interface: conta pendente não abre
sessão, mesmo com a senha correta.

### Isolamento verificado, não presumido

Criei um segundo usuário aprovado e medi:

```
admin : {"projetos":6,"contas":7,"lancamentos":25}
outro : {"projetos":0,"contas":0,"lancamentos":0}

update cruzado afetou 0 linha(s): esperado 0
```

O último número é o que importa: um `UPDATE` com o id de um projeto do admin e o `user_id`
do outro afeta **zero linhas**. Conhecer o uuid não basta.

### Revertendo a decisão sobre e-mail duplicado

A escolha anterior era não confirmar que um e-mail já tinha conta, para que ninguém
mapeasse os membros testando endereços. Ao usar, o autor concluiu que o custo em confusão
era maior que a proteção: quem tentava recadastrar não entendia o que acontecia.

**Decisão revertida com a contrapartida registrada:** o cadastro agora recusa e-mail já
usado com mensagem explícita. O formulário passa a confirmar se um endereço tem conta, o
que é aceitável para uma comunidade fechada e pequena, e deve ser revisto se o cadastro
um dia ficar aberto a público amplo.

Uma exceção precisou ficar de pé: a conta semeada por `db:seed` existe **sem senha**, e é
o cadastro que a define. Recusar todo e-mail existente tornaria o primeiro acesso do
administrador impossível. A regra passou a olhar o hash, não a existência: sem senha,
completa o registro; com senha, recusa.

Junto veio uma correção de cor. O aviso estava em verde, e verde comunica acerto: ali é
bloqueio. Erro passou a vermelho e subiu para cima do formulário, onde quem foi recusado
vê antes de mexer nos campos de novo. As faixas informativas ficaram em tom neutro, para
que a cor signifique alguma coisa quando aparecer.

### Recuperação de senha sem serviço de e-mail

O usuário notou que a tela de "esqueci minha senha" prometia um link que nunca sairia:
não há serviço de envio configurado. Prometer o que não se entrega é pior que não
oferecer.

Três saídas foram avaliadas. Configurar Resend resolveria de vez, mas exige conta,
verificação de domínio e mais uma chave de API. Remover a tela deixaria quem esquece a
senha sem saída alguma.

**Escolhida: o administrador redefine pela área de membros.** Gera uma senha temporária,
mostrada uma única vez num diálogo, e entrega pelo canal em que a comunidade já conversa.
Para um grupo em que as pessoas se conhecem, isso é mais confiável que um link por e-mail
que pode cair no spam.

Dois cuidados na implementação:

- **A senha aparece só uma vez.** O banco guarda apenas o hash, então não há como
  consultá-la depois; se sumir da tela antes de ser copiada, gera-se outra. A interface
  diz isso em vez de deixar a pessoa descobrir.
- **Não redefine senha de outro administrador.** O `UPDATE` exclui `role = 'admin'`, para
  que ninguém assuma a conta de quem administra.

O alfabeto da senha exclui caracteres que se confundem ao ditar (`0`/`O`, `1`/`l`/`I`) e
usa blocos separados por hífen. Quem recebe precisa conseguir digitar.

A tela pública passou a dizer a verdade: o envio automático não está ativo, e o caminho é
pedir no grupo.

### O aviso que existia mas ninguém via

Na mesma rodada, o usuário relatou que cadastrar com e-mail existente não avisava nada.
O log mostrou que o redirecionamento acontecia e a mensagem era renderizada: ela estava
no subtítulo, em cinza pequeno, e passou despercebida.

Virou faixa destacada acima do formulário. **Informação correta em lugar que ninguém olha
equivale a não ter informação**, e a única forma de descobrir isso é ver alguém usar.

### Perfil: fechando o ciclo da senha

A redefinição pelo administrador criou um buraco: quem recebia a senha temporária não
tinha como trocá-la. O autor propôs uma aba de perfil, acessada pelo próprio nome na
barra lateral.

**Nome e senha ficaram em formulários separados.** Trocar o nome não deveria exigir
digitar senha, e salvar a senha não deveria arrastar uma alteração de nome sem querer.
Cada um confirma o que fez, isolado.

Três decisões na troca de senha:

- **Pede a senha atual, mesmo com a sessão aberta.** Sem isso, quem sentasse num
  computador destravado assumiria a conta trocando a senha, e o dono perderia o acesso
  sem entender o motivo.
- **Recusa senha nova igual à atual.** É o erro provável de quem recebeu uma temporária:
  digitar a mesma nos três campos e achar que trocou. Um teste fixa a regra.
- **A sessão continua valendo depois da troca.** Ela foi aberta por quem acabou de provar
  saber a senha atual; derrubá-la só faria a pessoa entrar de novo, sem ganho.

Os campos de senha são limpos após salvar, para não ficarem preenchidos na tela.

Na barra lateral, o peso visual se inverteu: a marca virou a linha discreta de cima e o
nome ganhou tamanho e espaço, porque é o dado da pessoa e agora é clicável. O e-mail
aparece no perfil desabilitado, com a explicação de onde trocá-lo, em vez de simplesmente
não existir na tela.

## Marco 11: Três defeitos achados em uso real

Os três vieram do mesmo lugar: usar o sistema com dados de verdade, depois de o banco
entrar. Nenhum deles aparece em teste unitário, e vale registrar por quê.

### O nome trocado que não trocava

Trocar o nome no perfil salvava no banco, mas a barra lateral seguia com o antigo até
sair e entrar de novo.

A causa é o desenho da sessão. Ela é um JWT assinado no login: os dados vão dentro do
token, não são consultados a cada requisição. Isso é o que torna a sessão barata em
serverless, e foi uma escolha deliberada. O efeito colateral é que **tudo que está no
token congela no instante do login**. `revalidatePath` re-renderizou o layout, mas o
layout lia `sessao.nome`, e a sessão continuava a mesma.

A correção separa duas coisas que estavam juntas:

| Dado | De onde vem | Por quê |
|---|---|---|
| `id`, `papel` | Token | Precisa ser confiável e não pode custar uma consulta por requisição |
| Nome, e-mail exibidos | Banco | São exibição, mudam, e ler errado é pior que ler devagar |

O que decide acesso continua no token, assinado. O que é só exibição passou a vir de
`carregarUsuario()`. Reemitir o token na troca do nome resolveria o sintoma, mas
manteria a armadilha para o próximo campo editável.

### A tarefa que nascia invisível

Criar tarefa deixando "Conta" em branco não adicionava nada. O relato mencionava um
projeto com uma conta só, o que tornava o comportamento ainda mais estranho: em branco
significa "todas as contas", e havia uma.

O banco mostrou o real:

```
contas: 1  |  projetos: 5  |  vinculos: 0  |  tarefas: 6  |  ocorrencias: 2
```

`vinculos: 0`. A tarefa resolvia o alvo consultando `project_accounts`, mas **esse
vínculo só nasce no primeiro lançamento** (`garantirVinculo` é chamada por lançamento,
pontos e recebimento, nunca na criação do projeto). Projeto recém-criado tem zero
vínculos, então "todas as contas do projeto" resolvia para lista vazia, e o `if` que
protegia contra inserir vazio pulava a criação em silêncio.

A tela lista **ocorrências**, não tarefas. Sem ocorrência, a tarefa existia no banco e
não aparecia em lugar nenhum: nem para ser apagada. Cinco delas tinham se acumulado.

Três correções, e a terceira é a que importa:

1. Sem vínculo nenhum, o alvo cai para todas as contas da pessoa. Antes de existir
   lançamento, "todas as contas do projeto" e "todas as minhas contas" são a mesma coisa.
2. Alvo vazio agora **recusa** a criação com mensagem, em vez de criar registro invisível.
   Falhar em silêncio foi o que transformou um caso de borda em cinco registros órfãos.
3. A decisão saiu da Server Action para `lib/tarefas.ts`, como função pura. Dentro da
   action ela só era testável com um banco de verdade, e por isso não tinha teste nenhum.
   São seis agora, incluindo o caso que quebrou.

Um script de reparo (`scripts/reparar-tarefas-sem-ocorrencia.ts`) criou as ocorrências
que faltavam. Ele não apaga nada: torna visível o que já existia e devolve a decisão para
quem usa.

O aviso do formulário também mudou. Havia um texto fixo, "Em branco = vale para todas as
contas do projeto", visível o tempo todo e ignorado justamente por isso. Saiu, e no lugar
entrou um aviso que só aparece quando o campo está em branco, dizendo o número real:
"a tarefa será criada na sua única conta" ou "para todas as 3 contas". Aviso que aparece
sempre vira parte do cenário.

### O check que demorava

Marcar tarefa concluída levava um tempo perceptível para pintar. Não era defeito de
lógica, era o custo real do caminho: escrever no banco, revalidar cinco rotas, recarregar
o dataset inteiro e só então re-renderizar. Todo o resto do sistema tem formulário e
diálogo que fecha, o que disfarça a espera. O check é um clique só, sem nada entre o dedo
e o resultado.

`useOptimistic` pinta na hora e deixa o servidor confirmar depois. Se a escrita falhar, o
React descarta o palpite sozinho e a tela volta ao que o banco diz.

O detalhe que vale a pena: a transformação otimista é `alternarOcorrencia` de
`lib/mutations.ts`, **escrita meses antes, quando os dados eram locais**. Por ser uma
função pura de `(Dataset, id) => Dataset`, sem saber de onde os dados vêm, serviu sem
uma linha de alteração. A mesma propriedade que fez a troca de fixtures por Postgres
custar um arquivo pagou de novo aqui.

---

### Subida em produção

Duas coisas apareceram só na hora de subir, e nenhuma delas dava sinal em desenvolvimento.

`lib/env.ts` valida as variáveis de ambiente na inicialização e **falha o processo** se
alguma faltar. A intenção é boa: melhor recusar a subir com mensagem clara do que deixar
um `undefined` viajar até a string de conexão. Só que a lista ainda exigia `SEED_USER_ID`,
que existia para fixar um dono enquanto não havia login. Com sessão real, só os scripts de
seed a usam, e eles leem `process.env` direto. A validação estava protegendo a aplicação
de uma variável que a aplicação não lê. Saiu do schema.

A lição é sobre validação de ambiente em geral: ela precisa ser revisada quando o motivo
de uma variável existir desaparece, senão vira um obstáculo herdado.

O segredo de sessão de produção foi gerado novo, diferente do de desenvolvimento. Reusar o
mesmo faria um token assinado na máquina local valer no ambiente público.


---

## Marco 12: Separação entre produção e desenvolvimento

Até aqui os dois ambientes usavam o mesmo banco. Funcionava porque só uma pessoa usava o
sistema, e deixou de funcionar pela mesma razão que sempre deixa: o ambiente onde se testa
migração e se roda script destrutivo passou a ser o ambiente que guarda dado real.

### Qual banco vira qual

A decisão foi manter o banco existente como produção e criar um novo para desenvolvimento,
e não o contrário. O motivo é onde o risco cai. A `DATABASE_URL` de produção já estava
configurada e testada na Vercel; trocá-la significaria mexer no que funciona. Criando o
ambiente novo do lado do desenvolvimento, um engano de configuração custa dado
descartável, não dado real.

### Dev não é cópia de produção

A tentação óbvia é clonar produção para ter dados realistas em desenvolvimento. Isso foi
descartado por antecipação: quando a comunidade entrar, produção vai conter e-mails e
hashes de senha de outras pessoas. Copiá-los para o ambiente onde se testa migração e se
roda script destrutivo espalha dado de terceiro para onde há menos cuidado, sem que
ninguém tenha consentido com isso.

Desenvolvimento passa a nascer de `db:seed-demo`, com projetos e valores fictícios que já
existiam. O custo é não ter dados realistas; o ganho é que nenhum dado de outra pessoa
circula fora de produção.

### Branch em vez de projeto separado

O Neon cria branches copy-on-write instantâneos, isolados entre si. Um branch traz o
schema junto, então não é preciso rodar migração no ambiente novo, e uma migração errada
em `dev` não alcança `production`. Dois projetos separados só compensariam para isolar
faturamento e limites, o que não é o caso.

### Trocar de banco não pode depender de editar arquivo

A primeira versão da separação tinha um buraco de uso: para rodar um script contra
produção seria preciso editar o `.env.local`, apontar para lá e desfazer depois. Isso
transforma a operação mais perigosa do sistema em algo que depende de lembrar de reverter
um arquivo. Basta esquecer uma vez para o próximo comando destrutivo acertar produção sem
avisar.

`scripts/_ambiente.ts` inverteu isso. O `.env.local` aponta para desenvolvimento e nunca
mais muda; produção mora em `.env.production.local` e só é alcançada com `--producao` na
linha de comando. A escolha passa a ser visível no comando digitado, o padrão é sempre o
ambiente descartável, e todo script anuncia ambiente e host antes de agir, com `!!` quando
o alvo é produção.

Um detalhe que quase passou: o `dotenv` não substitui variável já presente no ambiente. Sem
`override: true`, um `.env.local` carregado antes venceria e o `--producao` seria ignorado
em silêncio, que é o pior desfecho imaginável para uma flag como essa.

O `AUTH_SECRET` de produção ficou de fora do `.env.production.local` de propósito. Nenhum
script precisa dele, e o segredo que assina as sessões não ganha nada em existir no disco
de uma máquina de desenvolvimento.

Na mesma leva, `db:seed-demo` deixou de exigir `SEED_USER_ID`. Pedir um UUID colado à mão
obrigava a consultar o banco antes de semear; agora o dono sai de `ADMIN_EMAIL`, que já
está configurado e identifica a mesma pessoa.

### Limpeza com confirmação explícita

O banco de produção carregava sete projetos de teste (`a`, `ab`, `abc`) e zero
lançamentos: nada a preservar. `scripts/limpar-dados.ts` apaga dados e mantém `users` e
`profile_settings`, para não obrigar ninguém a recadastrar o login.

Duas proteções nele valem registro, porque um script destrutivo sem elas é um acidente
esperando o momento: sem `--confirmar` ele só relata o que faria, e imprime o host do
banco antes de agir. Rodar limpeza no banco errado é o engano que este tipo de script
precisa tornar difícil.

A limpeza rodou antes da criação do branch, de propósito: assim `dev` nasce de um `production`
já limpo, em vez de herdar o lixo e precisar de uma segunda limpeza.

---

## Marco 13: Conta pública de demonstração

O projeto é peça de portfólio, e quem avalia não vai clonar o repositório, criar conta no
Neon e rodar migração para ver se funciona. Sem uma forma de entrar, o link para a
aplicação mostra apenas uma tela de login.

A saída óbvia, publicar e-mail e senha no README, tem três buracos. Dois deles são
consequência direta de funcionalidades que já existiam:

| Risco | Origem | Resposta |
|---|---|---|
| Trocar a senha e trancar todos os visitantes seguintes | A aba de perfil, feita no marco 10 | Bloqueio no servidor |
| Renomear a conta para algo que o próximo visitante lê | O nome aparece na barra lateral | Mesmo bloqueio |
| Enxergar e-mails de terceiros | A fila de aprovação | Papel `membro`, nunca `admin` |

O primeiro é o mais interessante: a troca de senha era uma melhoria pedida pelo usuário, e
virou uma vulnerabilidade no momento em que a senha passou a ser pública. Nada mudou no
código dela; mudou o contexto em que roda.

O que **não** precisou de resposta foi o isolamento entre usuários, feito no marco 10 e
verificado na época com um `UPDATE` cruzado que afetou zero linhas. A conta pública vê
apenas os próprios dados porque essa garantia já estava no lugar.

### Coluna, não um terceiro papel

`is_demo` é uma coluna booleana e não um valor de `role`. Acrescentar "demo" ao enum
obrigaria a revisar cada comparação de papel no sistema para decidir o que aquele valor
significa ali, e a maioria das respostas seria "igual a membro". A coluna deixa a
autorização exatamente como estava e liga só o comportamento que muda.

### A trava fica na Server Action

Desabilitar o formulário no cliente não impede nada: a Server Action continua alcançável
por requisição direta, que é justamente o caminho que alguém interessado tentaria. O
bloqueio vive na ação; o formulário desabilitado existe só para a pessoa não preencher três
campos até descobrir que não pode.

### O banco criado com `push` não tinha histórico de migração

Aplicar a coluna revelou um problema anterior: `npm run db:migrate` travava tentando criar
as 14 tabelas que já existiam. A causa é que o banco nasceu de `drizzle-kit push`, que
sincroniza o schema direto e não escreve nada na tabela de controle. Para o Drizzle,
nenhuma migração havia sido aplicada.

`scripts/adotar-migracoes.ts` fecha a lacuna registrando a migração inicial como aplicada,
sem reexecutá-la. O hash é o SHA-256 do conteúdo do arquivo e `created_at` é o carimbo do
journal, porque é assim que o Drizzle identifica cada uma: gravar outra coisa faria a
próxima execução tentar aplicar tudo de novo.

Um detalhe que só apareceu por termos dois ambientes: em produção a migração inicial **já
estava registrada**, e no branch `dev` não. O branch foi criado com "schema only", que copia
a estrutura das tabelas mas não as linhas, e o histórico de migração é linha. Vale como
lembrete de que "só o schema" não inclui o que o schema sabe sobre si mesmo.

O `drizzle.config.ts` passou a escolher o ambiente por `DB_ENV=producao`, com
`npm run db:migrate:prod` já trazendo a variável, pelo mesmo princípio dos outros scripts:
o alvo aparece no comando, não num arquivo editado.

---

## Marco 14: Dois defeitos financeiros achados com dinheiro real

Os dois vieram do mesmo lugar: usar o sistema com valores de verdade, e não com os dados de
demonstração, que por acaso nunca exercitaram estes caminhos.

### O saque que aumentava o saldo

Depositar 20 e sacar 14 mostrava exposição de **34**. A retirada estava sendo somada.

A causa não era um erro de cálculo, era o contrato entre a tela e o banco. O comentário em
`schema.ts` já dizia: "negativo em perda, retirada e taxa". Ou seja, o sistema esperava que
**quem digita** aplicasse o sinal. Digitar "14" numa retirada gravava +14, e o razão somava
alegremente: o projeto ficava com mais dinheiro depois de tirar dinheiro dele, sem nenhum
aviso.

Isso é uma convenção interna do banco vazando para o formulário. Ninguém deveria precisar
saber que o razão soma tudo para conseguir registrar um saque.

`aplicarSinalDoTipo` move a decisão para onde ela pertence: o tipo do lançamento determina
a direção, e o campo pede apenas a quantia. Retirada e taxa saem sempre; depósito e
rendimento entram sempre. `trade_pnl` continua aceitando os dois sinais, porque resultado
de trade é lucro **ou** prejuízo, e forçar um lado ali obrigaria a inventar dois tipos para
a mesma coisa.

A função é idempotente de propósito (`-abs` de um número negativo continua o mesmo), então
aplicá-la no cliente e de novo no servidor dá o mesmo resultado. Isso importa por causa de
um defeito anterior deste projeto, no marco 8: schemas com transform que não eram
idempotentes quebravam quando o valor passava duas vezes pela validação.

Ela vive no schema Zod, não no componente. A Server Action revalida com o mesmo schema,
então uma requisição direta recebe o mesmo tratamento que o formulário.

### A mesma fórmula em dois lugares, com respostas diferentes

O caso relatado: depositar 20, perder 6 em trade, sacar os 14 restantes. A aba do projeto
respondia **-6**, correto. O cartão na lista respondia **-20**, como se todo o valor
aportado tivesse virado prejuízo.

`summarizeFinancials` aplicava a fórmula certa, somando de volta o que foi retirado. Mas
três outros pontos em `selectors.ts` faziam apenas `exposição − aportado`: o cartão do
projeto, a linha por conta e o cartão da conta. A regra tinha sido reescrita à mão em cada
lugar, e as cópias envelheceram sem que ninguém percebesse, porque cada tela era testada
isoladamente e todas pareciam plausíveis.

O erro é conceitual e vale escrever inteiro: **sacar não é perder**. A retirada já reduziu
a exposição, mas o dinheiro sacado continua sendo de quem sacou. Aportar 20, perder 6 e
sacar 14 zera a posição sem ser prejuízo de 20; o prejuízo é 6, que é exatamente o que se
perdeu. Um farmer que encerra a posição com lucro veria "-100%" na tela, o oposto do que
aconteceu.

A correção não foi consertar os três, foi apagar os três: `resultadoLiquido` passou a ser a
única fonte da fórmula, e os quatro pontos a chamam. Consertar cada cópia deixaria o mesmo
convite para a quinta divergir.

Oito testes fixam as duas regras, incluindo o cenário exato relatado, com os números dele.

### O que os dois têm em comum

Nenhum apareceria em teste unitário como estavam escritos, porque cada peça respondia certo
para a pergunta que lhe faziam. O que faltava era comparar as respostas entre si, e isso só
acontece usando o sistema.

Os dados de demonstração não pegariam nenhum dos dois: eles têm depósitos, rendimentos e
perdas, mas nenhuma sequência que **encerra uma posição**. O caso que quebrou é o de
alguém saindo de um projeto, que é justamente o que um farmer faz o tempo todo e o que uma
fixture escrita para parecer bonita na tela não faz.

---

## Marco 15: O mesmo defeito pela segunda vez

Os cinco botões de excluir da aba do projeto não abriam nada. Clicar não fazia efeito
nenhum: sem erro no console, sem diálogo, sem pista.

A causa é idêntica à do marco 3, quando todos os botões de criar pararam de funcionar. O
`AlertDialogTrigger` do Radix usa `asChild`: ele não renderiza um botão próprio, ele **clona
o filho** e injeta `onClick`, `aria-*` e `ref` nele. Um componente que não repassa
`...props` engole a injeção, e o resultado é um botão perfeito visualmente que não está
ligado a nada.

```tsx
// quebrado: as props injetadas pelo Radix não chegam ao <Button>
function BotaoLixeira({ rotulo }: { rotulo: string }) {
  return <Button aria-label={rotulo}>...</Button>;
}
```

O que torna o caso interessante é que a lição já estava escrita. O `BotaoNovo` tem um
comentário de quatro linhas explicando exatamente isso, no mesmo repositório. Não bastou:
`projeto-view.tsx` criou o próprio gatilho meses depois, sem passar por aquele arquivo.

**Comentário no lugar certo não é onde o erro foi cometido, é onde ele pode ser cometido de
novo.** O `BotaoLixeira` foi movido para `confirmar-exclusao.tsx`, ao lado do componente que
o clona, e as telas de projetos e cotações passaram a usá-lo em vez de repetir o mesmo
`<Button>` inline. Quem escrever a próxima tela de exclusão vai encontrar o gatilho pronto
antes de escrever um.

### Por que nenhum teste pegou

Os 167 testes são de funções puras: dinheiro, pontos, agregação, seletores, recorrência.
Eles verificam o que o sistema **calcula**, e este defeito é sobre o que o sistema **liga**.
Um gatilho que não recebe `onClick` é invisível para qualquer teste que não renderize
componente.

É a segunda vez que essa mesma classe passa, o que a torna o argumento mais concreto para o
item "testes de componente" do roadmap: não como cobertura genérica, mas para os pontos onde
`asChild` clona um elemento.

---

## Marco 16: Capital depositado no lugar do total depositado

O cartão "Aportado" mostrava a soma histórica dos depósitos. Ele continuava exibindo $500
depois de a pessoa ter sacado tudo e não ter mais nada no projeto.

O questionamento veio de quem usa: em farming de airdrop o capital é **de giro**, não é
consumido. Deposita-se $500, usa-se a plataforma por um mês, e os $500 voltam. Não houve
gasto de $500; houve um empréstimo a si mesmo. O custo real é só o que não volta: perdas e
taxas.

O cálculo já concordava com isso. Depositar 500, sacar 500 e registrar 5 de rendimento dá
resultado +5, e nunca tratou o principal como prejuízo. Onde o total depositado entrava era
só no denominador do ROI.

### O que mudou

`capitalDepositado = depositado − retirado`, e é ele que vai para a tela.

A vantagem não é só ser mais fiel: a diferença entre ele e a exposição passa a ter
significado próprio. Empregar 14 e ter 8 de exposição diz, sem mais nenhuma conta, que 6 se
perderam ali dentro.

Nunca é negativo. Sacar mais do que se depositou significa que o lucro já foi realizado, e
isso é zero capital próprio parado, não capital negativo: o ganho pertence ao resultado, que
é onde ele aparece.

### O que quase se perdeu na discussão

A proposta inicial era remover o campo por completo. O argumento contra, e que sobreviveu:
sem capital, dois projetos que renderam $200 de airdrop parecem idênticos, mesmo que um
tenha travado $5.000 por três meses e o outro $200. Com capital limitado e várias
oportunidades simultâneas, essa é exatamente a comparação que decide o próximo depósito. E
sem denominador, o ROI percentual simplesmente deixa de existir.

O acordo foi manter o dado, trocar a definição pela mais fiel e tirar do mesmo nível de
destaque. O total depositado continua no modelo, como base do ROI, e aparece só como texto
de apoio ao lado do resultado: "ROI -15% sobre $40 depositados".

### O que a conversa revelou e ainda não existe

Nenhuma tela mede **tempo**. "$500 parados por um mês" e "$500 por seis meses" aparecem
iguais, e para eficiência de capital essa é a variável que falta. Ficou registrado em
ARCHITECTURE §17, não implementado: exigiria medir a posição ao longo do tempo, com
depósitos e saques parciais, e não apenas o saldo atual.

---

## Marco 17: Verificação automática a cada push

Até aqui, `npm test`, `check`, `lint` e `build` dependiam de alguém lembrar de rodá-los
antes de commitar. Funcionou porque eram sempre rodados, mas é o tipo de disciplina que
falha exatamente no dia corrido.

O workflow roda as quatro etapas mais o build em cada push na `main` e em cada pull
request. Duas decisões valem registro.

**`npm ci`, não `npm install`.** O primeiro instala exatamente o que está no
`package-lock.json` e falha se o lock estiver dessincronizado do `package.json`. O segundo
resolveria versões novas na hora, e o CI passaria a verificar dependências diferentes das
que rodam na máquina de quem desenvolve, que é o oposto do que ele existe para fazer.

**O build usa variáveis de ambiente falsas, de propósito.** `lib/env.ts` valida na
inicialização e recusa subir sem `DATABASE_URL`, `AUTH_SECRET` e `ADMIN_EMAIL`, então o
build precisa de algo. A tentação seria colocar as credenciais reais como secrets do
repositório. Não foi feito, porque todas as rotas são dinâmicas e nada consulta o banco
durante o build: a conexão real não seria usada para nada, e daria a um processo automático
acesso a dados de produção sem motivo. Verificado antes de escrever o workflow, rodando o
build sem `.env.local` e com valores inventados.

O badge de CI no topo do README passa a ser informação verificável em vez de enfeite: ele
reflete o estado real da última execução.

---

## Marco 18: ROI sobre o capital que ainda está lá

O ROI era calculado sobre o total já depositado na história do projeto. O questionamento
veio de quem usa, e o argumento decisivo é sobre **reciclagem de capital**: usar os mesmos
$50 em dois projetos diferentes soma $100 de base e derruba o percentual pela metade, sem
que jamais tenha havido mais de $50 imobilizados. O denominador inflava com o uso, punindo
justamente quem gira o capital, que é o comportamento normal em farming.

A base passou a ser o capital depositado, isto é, depósitos menos retiradas.

### Base negativa é pior que base zero

A proposta inicial era simplesmente dividir pelo líquido. Isso tem uma armadilha que quase
passou: **depositar 50, render 10 e sacar 60 deixa o líquido em -10**, e o resultado é um
lucro de +10.

```
ROI = +10 ÷ (-10) = -100%
```

O lucro apareceria como prejuízo de 100%. O sinal do denominador inverte a leitura inteira.

Por isso o capital depositado nunca é negativo: sacar mais do que se pôs significa que o
lucro foi realizado, e isso é zero capital parado. E `percentOf` passou a devolver `null`
para qualquer base menor ou igual a zero, não só para zero.

Quando não há capital parado, a tela mostra apenas o resultado em dólar, com "posição
encerrada" no lugar do percentual. Sem capital, não existe retorno sobre capital: existe
ganho absoluto, e o valor em dólar já diz se foi bom ou ruim. Omitir é mais honesto que
inventar um número.

### O teste que corrigiu o exemplo

Ao escrever o teste do caso "deposita 50, saca 60", ele falhou: o sistema devolveu resultado
zero, não os 10 esperados. O sistema estava certo e o exemplo, errado.

Isto é um livro-razão. Sacar 60 tendo depositado 50 exige que os 10 a mais tenham vindo de
algum lugar **lançado**. Sem o registro do rendimento, não há ganho a reconhecer, e a
exposição fica negativa denunciando a inconsistência. Ficaram os dois testes: o cenário
correto, com o rendimento lançado, e o inconsistente, provando que o sistema não inventa
lucro a partir de um saque.

É a segunda vez que escrever o teste corrigiu o entendimento em vez do código.

---

## Marco 19: Cinco ajustes vindos do uso diário

Todos saíram de usar o sistema com dados reais, e dois deles são bugs com a mesma origem.

### A data da tarefa que não mudava

Editar o vencimento salvava e a tela continuava mostrando a data antiga.

A action atualizava `tasks.dueDate`. Só que a tela lista **ocorrências**, e cada ocorrência
guarda o próprio vencimento. A edição alterava um campo que ninguém exibe.

É a segunda vez que a distinção entre tarefa e ocorrência causa um defeito: a primeira foi a
tarefa que nascia sem nenhuma ocorrência e ficava invisível. O modelo está certo, uma tarefa
recorrente precisa mesmo de instâncias datadas, mas ele é fácil de esquecer justamente
porque a tela só mostra uma das duas metades.

Agora a data desce para as ocorrências **pendentes**. As concluídas não mudam: a data em que
algo venceu e foi feito é histórico, e não muda porque a tarefa foi reagendada depois.

### Metas moravam dentro da aba de tarefas

Estavam empilhadas abaixo da lista de tarefas, e não tinham edição: só criar e excluir.
Ganharam aba própria, com estado vazio, botão de criar e `EditarMeta`.

Uma restrição deliberada na edição: **o projeto da meta não muda**. O valor atual dela é
derivado dos lançamentos daquele projeto, então mover a meta faria a barra de progresso
comparar coisas diferentes. A Server Action ignora qualquer `projectId` enviado, em vez de
confiar que o formulário não vai mandar.

### Volume operado nos cartões de perps

Em projetos de perps, o que qualifica para o airdrop costuma ser volume operado, não o que
ficou parado. O número existia, mas só aparecia dentro do projeto. Agora sai no cartão da
lista, **apenas nessa categoria**: nas outras seria uma coluna vazia ocupando espaço.

### Números e datas que não se conferem com o olho

Dois problemas de leitura, e a mesma resposta para os dois.

Digitar `10000` num campo cru não diz se aquilo é dez mil ou cem: sem separador, não dá para
conferir. Pior, o parser aceita várias formas (`$20.00`, `20,00`, `1.234,56`), então a mesma
sequência de teclas tem mais de uma leitura possível.

A saída **não** foi formatar o texto enquanto se digita. Máscara em campo numérico briga com
a posição do cursor: quem edita o meio do número o vê pular para o fim. Em vez disso, o
campo aceita texto livre e o valor interpretado aparece embaixo, formatado. É o mesmo
recurso que o preço de entrada já usava.

Com datas o problema é outro e a limitação é real: `<input type="date">` guarda sempre
`aaaa-mm-dd`, mas **exibe** no formato da preferência do navegador. Com o navegador em
inglês, aparece `mm/dd/aaaa` mesmo com a página em `lang="pt-BR"`, e isso não é configurável
por HTML nem CSS. Quem decide é o navegador.

Trocar por um seletor próprio resolveria a exibição e custaria calendário do sistema,
navegação por teclado, leitor de tela e teclado numérico no celular, tudo o que o campo
nativo dá pronto. Então o campo continua nativo e a data escolhida aparece embaixo em
`dd/mm/aaaa`, com a marcação "(dia/mês/ano)".

Fica registrado como limitação assumida, não como defeito resolvido: quem usa o navegador em
inglês vai continuar vendo o campo em `mm/dd`, e agora tem embaixo a confirmação de que
07/08 é agosto.

---

## Marco 20: Motor de recorrência

A periodicidade das tarefas era guardada e nada acontecia com ela: concluir a de hoje não
criava a de amanhã. O desenho estava em ARCHITECTURE §6 desde o começo, sem implementação.

### Materialização preguiçosa, não cron

A escolha foi feita pelo **modo de falhar**. Um job diário que não roda numa noite deixa o
dia seguinte sem tarefas, e ninguém percebe: a ausência é silenciosa. Recalcular a cada
leitura não tem estado a perder, e o pior caso é uma consulta a mais.

Ao carregar o dataset, o sistema calcula as datas que deveriam existir na janela de
`[hoje − 7d, hoje + 30d]` e insere o que falta. Para trás porque quem some por alguns dias
precisa ver o que ficou atrasado, e não um painel limpo como se nada tivesse vencido.

A garantia de não duplicar é do banco: `unique(task_id, account_id, due_date)` mais
`ON CONFLICT DO NOTHING`. Verificado abrindo a tela três vezes seguidas, com os mesmos
números depois de cada uma.

Antes de inserir, a função compara com o que já existe e desiste se não falta nada. Sem
isso, ler uma tela custaria uma escrita a cada visita.

### O teste que pegou a deriva mensal

A primeira versão avançava mês a mês a partir da **última data gerada**. Uma tarefa do dia
31 caía em 28 de fevereiro, e o mês seguinte, contado a partir do 28, dava 28 de março em
vez de 31.

O erro seria permanente, porque cada ajuste vira a nova base: a série inteira escorrega
depois do primeiro mês curto. A correção foi calcular sempre a n-ésima data **a partir da
âncora**, de modo que cada mês aplique o ajuste de forma independente.

Não foi revisão que encontrou isso, foi o teste do dia 31 falhando na primeira execução.

### Uma decisão que tinha envelhecido

A data de "hoje" vinha de uma constante das fixtures (`2026-07-28`), com a justificativa de
que `new Date()` no servidor congelaria a data no momento do build. Isso valia quando havia
páginas pré-renderizadas; hoje **todas as rotas são dinâmicas**, e a função roda a cada
requisição.

A materialização não podia usar uma data de julho para decidir o que criar em agosto, então
a constante saiu. O fuso é fixo em São Paulo, não UTC: às 22h de Brasília o UTC já virou o
dia, e uma tarefa marcada para hoje apareceria como sendo de amanhã.

É o terceiro caso registrado de guarda ou justificativa que sobreviveu ao motivo que a
criou, depois de `SEED_USER_ID` e da validação de ambiente. Vale como padrão: decisão
documentada precisa ser relida quando o contexto muda, senão vira folclore.

---

## Marco 21: Recuperação de senha sem serviço de e-mail

A tela de "esqueci minha senha" existia e não fazia nada: orientava a pessoa a procurar
quem administra. Funciona para três usuários e não para trinta.

A saída convencional seria contratar um provedor de e-mail transacional, configurar domínio
e DNS. Para uma comunidade fechada em que **cada entrada já é aprovada manualmente**, isso
é infraestrutura que não se paga: a pessoa que redefine a senha é a mesma que aprovou o
cadastro e conversa com o grupo todo dia.

O fluxo escolhido usa o canal que já existe:

1. A pessoa pede a redefinição informando o e-mail.
2. Se a conta existir, o pedido entra numa fila na área de administração.
3. Quem administra gera uma senha temporária e envia.
4. Ao entrar com ela, o sistema exige que a pessoa defina a sua.

### A resposta é sempre a mesma

Existindo a conta ou não, a tela responde igual. Confirmar que o endereço está cadastrado
transformaria a página num verificador de quem tem acesso, pela mesma razão que a recusa de
login é única. A diferença fica no banco, invisível para quem pediu: sem conta, nenhuma
linha é criada.

**Uma exceção deliberada:** quando já existe pedido nas últimas 24 horas, a mensagem é
diferente e diz para aguardar. Ali a conta certamente existe, porque só quem tem conta chega
a ter um pedido anterior, então não há nada a proteger. O limite existe para um pedido
repetido não virar cem notificações.

### Bloqueio até a troca, e onde ele mora

Quem administra **viu** a senha temporária ao gerá-la. Ela não pode continuar valendo
enquanto a pessoa usa o sistema.

O bloqueio tem duas camadas, e só uma delas é a que vale:

| Camada | O que faz | Vale por si? |
|---|---|---|
| Layout de `(app)` | Substitui o conteúdo pela tela de troca | Não: é só o que se vê |
| `actions/_core.ts` | Recusa **qualquer escrita** nesse estado | Sim |

Esconder a tela não impede a requisição direta à Server Action, que é o caminho que alguém
interessado tentaria. A verificação real fica no wrapper por onde toda escrita passa, então
uma ação nova nasce protegida sem ninguém precisar lembrar.

O layout **substitui** o conteúdo em vez de redirecionar. Redirecionar exigiria saber a rota
atual, que um layout não recebe; como ele envolve toda rota autenticada, trocar o conteúdo
bloqueia todas de uma vez. Verificado abrindo as sete rotas do aplicativo com a marca ligada.

A checagem custa uma consulta por escrita. Poderia viajar no token e evitá-la, mas o token é
assinado no login e congelaria: quem trocasse a senha continuaria bloqueado até sair e
entrar de novo. É o mesmo aprendizado do nome no perfil, no marco 11.

---

## Marco 22: Página de novidades

O DEVLOG registra o **porquê** de cada decisão, com nome de função e estrutura de banco.
Para quem usa o sistema, isso não responde nada. A página de novidades responde outra
pergunta: o que mudou para mim?

A mesma correção, nos dois registros:

| DEVLOG | Novidades |
|---|---|
| "A action atualizava `tasks.dueDate`, mas a tela lista ocorrências" | "Editar a data de uma tarefa não estava salvando" |
| "`capitalDepositado = depositado − retirado`" | "O capital agora mostra o que ainda está aplicado" |

Fica no **rodapé**, não no menu. O menu é para o que se faz todo dia; histórico de mudanças
é consulta ocasional, e disputar espaço ali atrapalharia o uso. É onde produtos como Stripe
e Linear colocam o changelog.

Guardado como dado tipado em TypeScript e não em markdown: nenhuma dependência nova para
renderizar, e o compilador recusa entrada pela metade. O compromisso assumido é que a
entrada acompanha a mudança, no mesmo commit: changelog desatualizado anuncia uma versão
que não corresponde ao que está no ar, e é pior que não ter.

---

## Marco 23: Conta editável, escopo por projeto e o fim da discrepância

Três ajustes que vieram do uso, e o terceiro revelou um problema maior que o relatado.

### Trocar a conta de um lançamento

Lançar na carteira errada é o engano mais comum de quem opera com várias contas, e a
única saída era apagar e refazer, perdendo a data e a descrição.

O campo entrou na edição, e ao ligá-lo apareceu um defeito silencioso: **a Server Action
não gravava `accountId`**. Se eu tivesse apenas adicionado o campo, ele salvaria sem efeito
nenhum, exatamente como a data da tarefa no marco 19.

Duas garantias foram junto, porque agora o `accountId` chega do formulário: `exigirDono`
confirma que projeto e conta são de quem edita, e `garantirVinculo` cria o par
projeto×conta se não existir, já que a FK composta dos movimentos o exige e mover para uma
conta nunca usada naquele projeto é justamente o caso em que ele falta.

O projeto continua fixo. Trocá-lo moveria dinheiro entre dois projetos de uma vez,
alterando dois saldos; apagar e relançar deixa isso visível no histórico.

### Contas oferecidas conforme o projeto

O formulário listava todas as carteiras, mesmo num projeto que usa duas. Oferecer opções
impossíveis é convite a errar, e o erro só aparece depois, num saldo que não bate.

A regra é a mesma já usada para tarefas: as contas vinculadas ao projeto, ou todas enquanto
não houver vínculo nenhum. A exceção importa: o primeiro lançamento de um projeto novo é
justamente o que cria o vínculo, e restringir ali tornaria impossível começar.

Um teste fixa que as duas regras concordam. Se divergissem, uma tarefa poderia nascer para
uma conta em que não se pode lançar.

### A discrepância era em três lugares, não um

O relato era sobre o gráfico da visão geral, que ainda mostrava "Total aportado" enquanto os
cartões já mostravam o capital depositado. Procurando, havia mais dois: a tabela de projetos
do painel e o total da tela de contas.

Isso é pior que um número errado: **dois números diferentes para a mesma coisa na mesma
tela** fazem duvidar dos dois, sem saber qual está certo. Quem vê perde a confiança no
sistema inteiro, não só naquele campo.

A causa é a de sempre neste projeto: o cálculo novo entrou onde o pedido apontava, e as
outras telas continuaram somando o total histórico por conta própria. `CapitalPorProjeto` e
`AccountSummary` passaram a carregar `capitalDepositado`, e as três telas leem o mesmo
campo.

Os usos de `aportado` que sobraram são legítimos e foram conferidos um a um: a condição que
distingue "posição encerrada" de "nunca teve nada", e o valor de entrada de uma posição em
token, que é outro conceito.

---

## Marco 24: O tipo que aceitava valor e não fazia nada

Relato: "ao registrar um lançamento não está salvando quando escolho a opção Outro".

O banco de produção contava outra história:

| Projeto | Tipo | Valor | Descrição |
|---|---|---|---|
| Saturn | Outro | −$75,00 | Perca do valor em YT |
| Saturn | Outro | −$75,00 | Perca do valor em YT |

**Salvou as duas vezes.** O lançamento foi feito, nenhum número na tela se moveu, e a
conclusão razoável foi que a gravação falhara. Daí o segundo, idêntico.

`other` era o único tipo fora de `CASH_TYPES`, ao lado de `volume_traded` e `fee_gas`, mas
sem o motivo que justifica os outros dois: volume é métrica de atividade e taxa sai do
bolso em vez da posição. `other` simplesmente não fazia nada.

Um campo que pede um valor em dólar, aceita o sinal e ignora os dois não tem defesa. Se a
pessoa informou uma quantia, ela conta. `other` entrou em `CASH_TYPES`.

### O que o defeito revelou além dele mesmo

A tela nunca disse o que cada tipo faz. Quem escolhe "Taxa / gas" também não sabe que ela
desconta do resultado sem mexer na posição, e quem escolhe "Volume operado" não sabe que
aquilo não é dinheiro movimentado. `efeitoDoTipo` passou a explicar isso no próprio campo,
enquanto se escolhe.

O relato foi sobre um tipo. A causa era a ausência de uma frase que valia para três.

### A confirmação de data que confundia mais que ajudava

No marco 19 pus a data escolhida em `dd/mm/aaaa` logo abaixo do campo, para contornar o
navegador em inglês exibindo `mm/dd/aaaa`. Em uso real isso piorou: ver "11/08/2026"
embaixo de um campo mostrando "08/11/2026" levanta a dúvida em vez de resolvê-la, porque
são a mesma data e parecem duas.

Agora a confirmação é por extenso: "11 de agosto de 2026". Não há ordem a interpretar.

A lição vale além do caso: quando a solução para uma ambiguidade é mostrar **o mesmo dado
noutro formato**, ela costuma dobrar a ambiguidade em vez de resolver.

---

## Marco 25: A tela que o motor de recorrência entupiu

O motor do marco 20 materializa trinta dias à frente, e isso apareceu na tela como 220
linhas em "Próximas": a mesma tarefa diária repetida por dia e por conta. O que exigia
atenção hoje ficava soterrado.

Um efeito colateral que não estava no desenho. A janela é dimensionada para o **banco** ter
o que mostrar; a **tela** tem outra necessidade, e as duas foram tratadas como uma só.

### Só a próxima de cada, e por que não colapsar mais

`apenasProximaDeCada` deixa passar todas as atrasadas e as de hoje, e reduz as futuras à
primeira de cada tarefa. As três categorias respondem a perguntas diferentes: atrasada é
dívida acumulada, cada uma sua; hoje é o trabalho do dia; futura serve só para saber que
existe. Ninguém marca o check-in de daqui a duas semanas.

O par é **tarefa mais conta**, não só tarefa. A mesma tarefa em três carteiras são três
coisas a fazer, e colapsar por tarefa esconderia duas.

| | Antes | Depois |
|---|---|---|
| Atrasadas | 49 | 49 |
| Para hoje | 7 | 7 |
| Próximas | **220** | **11** |

O filtro é de exibição, não de dados: as ocorrências continuam no banco, o que mantém o
histórico e a idempotência do motor intactos.

### O campo que só valia para uma opção em cinco

"Intervalo (dias)" ficava sempre visível, com a explicação "Só para 'a cada N dias'". Ou
seja, um campo inútil em quatro das cinco repetições, mais uma frase para dizer isso.

Agora ele aparece apenas quando a repetição é "a cada N dias", e aí vira obrigatório com o
rótulo "A cada quantos dias?". A pergunta responde a si mesma e a explicação some junto com
o campo.

Vale como padrão: quando um campo precisa de uma legenda dizendo quando se aplica, o
problema costuma ser ele estar visível na hora errada, não a legenda estar mal escrita.

---

## Marco 26: A senha que sumia da tela

Gerar a senha temporária pelo bloco de pedidos abria o diálogo e ele desaparecia antes de
dar tempo de copiar. Pelo caminho antigo, a lista de aprovados, funcionava.

A diferença entre os dois caminhos explica tudo. O diálogo morava **dentro** do componente
de cada linha, e gerar a senha resolve o pedido: o membro sai da lista de pendentes, o
React desmonta aquele `<li>`, e o diálogo vai junto. Na lista de aprovados a linha continua
existindo, então nada some.

Gravidade acima do normal por causa de uma decisão anterior: **o banco guarda só o hash**,
então a senha só existe naquele retorno. Perder o diálogo significa perder a senha, sem
consulta possível. A escolha certa de não guardar senha em texto transformou um defeito de
interface em perda de dado.

O conserto separa quem dispara de quem exibe: o botão só chama a ação e entrega a senha
para cima; o diálogo vive no nível da página, que continua montada quando a linha some.
Como efeito, existe um diálogo em vez de um por membro.

**A causa não estava no componente antigo, estava na composição.** Ele funcionava
perfeitamente enquanto vivia numa lista estável; foi a seção nova de pedidos, criada no
marco 21, que introduziu uma lista onde o próprio item desaparece como consequência da ação
que ele dispara. Nada no componente sinalizava essa dependência.

Fica a regra: **interface que mostra um resultado irrecuperável não pode viver dentro do
que a ação remove.**

---

## Marco 27: Onde o volume operado aparece

Quase todo tipo de lançamento tem para onde ir: depósito, retirada, rendimento, resultado
de trade e "Outro" somam no capital, na exposição e no resultado. Sobrava um.

**Volume operado não é dinheiro movimentado.** É atividade: quanto se negociou, não quanto
se ganhou ou perdeu. Por isso fica fora de todos os cálculos, o que está certo e criava um
problema: dentro do projeto, ele não aparecia em número nenhum, só como uma linha no
histórico, perdida entre depósitos e retiradas.

E na lista de projetos ele só aparecia quando a categoria era `perps`. A regra parecia
razoável quando foi escrita, e escondia o número em projetos de interações que também
operam volume, como mercados de previsão. Quem lançava ali não via o valor em lugar algum.

Duas correções, e a segunda é sobre o critério:

- Um indicador de volume no topo do projeto, quando houver volume.
- Na lista, o critério deixou de ser a categoria e passou a ser **ter volume**. A categoria
  era um palpite sobre quando a informação interessa; a presença do dado responde isso
  diretamente.

### A aba, depois de entender o motivo

A primeira resposta ao pedido foi um filtro por tipo no histórico, com o argumento de que
uma aba por tipo daria sete. O argumento estava certo e a resposta, errada, porque eu tinha
entendido o pedido como "onde vejo esses lançamentos".

O motivo real era outro: **acompanhar o volume como se acompanha pontos**. Não é achar um
lançamento, é ver a evolução ao longo do tempo, por conta, para saber se a atividade
continua. Um filtro no histórico não responde isso; uma aba com totais, sim.

A aba de Volume espelha a de pontos de propósito: total em destaque, o quanto foi feito nos
últimos trinta dias, tabela por conta e a lista dos lançamentos. Aparece apenas quando há
volume, como a de pontos aparece só quando há programa: aba vazia é promessa não cumprida.

O filtro do histórico ficou, porque resolve outro problema e continua útil.

**Um ajuste logo depois de subir.** A linha secundária mostrava sempre "X nos últimos 30
dias", e enquanto todo o volume é recente esse número é idêntico ao total exibido logo
acima. Dois números iguais empilhados não informam nada e parecem erro de cálculo. Agora a
linha muda conforme o caso: informa o período coberto quando não há o que comparar, compara
quando há volume mais antigo, e avisa que a atividade parou quando nada aconteceu nos
últimos trinta dias.

**A lição é sobre a pergunta que não fiz.** "Quero uma aba para X" e "quero acompanhar X ao
longo do tempo" levam a soluções diferentes, e eu respondi à primeira sem confirmar qual
era. O pedido descrevia a solução; a segunda mensagem trouxe o problema.

### Uma duplicação evitada no caminho

O cálculo de volume precisou somar dias a uma data, conta que o motor de recorrência já
fazia com uma função privada. Em vez de escrever a segunda, `somarDias` e seus auxiliares
subiram para `lib/dates.ts` e os dois passaram a usar a mesma.

É o item 2 do catálogo de erros aplicado antes de virar defeito, em vez de depois.

---

## Marco 28: Suporte com contexto

Implementação do que estava modelado na §14. O desenho sobreviveu inteiro, e a construção
acrescentou duas coisas que não estavam previstas.

### Onde o formulário mora decide se ele serve

O relato precisa levar a tela de origem, e **só quem está na tela sabe qual é**. Uma rota
`/suporte` com formulário registraria sempre `/suporte`, e perguntar "em qual tela
aconteceu?" traz resposta imprecisa quando traz alguma.

Por isso o envio é um diálogo no rodapé, aberto de qualquer lugar, capturando `usePathname`
e a versão do changelog. É a diferença entre "está dando erro ao lançar" e "erro em
/projetos/saturn, versão 0.9".

A leitura é o oposto: rota própria, `/suporte`, protegida por `exigirAdmin()` no servidor,
porque a lista traz mensagens e e-mails de outras pessoas e não pode viajar no Dataset
geral. Verificado: a conta de demonstração vê o botão de envio e recebe 307 ao tentar abrir
a tela de leitura.

### Responder é o gargalo, não ler

A resposta sai por e-mail, e o botão monta um `mailto:` com destinatário, assunto e o
relato citado no corpo. Parece detalhe e não é: o custo de responder é o que decide se as
respostas acontecem. Ter que abrir outra aba, procurar o e-mail na lista de membros e
copiar o texto original transformaria cada resposta numa pequena tarefa adiável.

### O teste que pegou um NULL virando string vazia

`rota` e `versao` foram escritos como
`z.string().nullable().or(z.literal("").transform(() => null))`. Parece razoável e está
errado: a string vazia **já satisfaz** o primeiro ramo, então o segundo nunca é alcançado.
O campo iria para o banco como `""` em vez de `NULL`.

Ninguém veria isso na tela: os dois casos exibem vazio. Apareceria muito depois, numa
consulta filtrando por `rota is null` que devolveria menos linhas do que deveria.

O projeto já tinha `textoOpcional` com a forma correta, usada em cinco campos. Escrevi uma
variante nova em vez de reusar, e é exatamente o item 2 do catálogo de erros: regra que já
existe, reescrita à mão em outro lugar.

O teste que pegou verificava `toBeNull()` no campo vazio, não que o schema aceitava a
entrada. Asserção sobre a **forma do dado**, não sobre o parse ter passado.

---

## Marco 29: Duas mudanças corretas que juntas quebraram

Editar qualquer tarefa recorrente falhava com "não foi possível salvar", a mensagem
genérica do `catch`. O erro real era do banco:

```
duplicate key value violates unique constraint "occurrences_task_account_date_unq"
```

Nenhuma das duas mudanças que causaram isso estava errada sozinha:

- **Marco 19**: a edição de data passou a descer para as ocorrências, porque a tela lista
  ocorrências e alterar só `tasks.dueDate` mexia num campo que ninguém exibe.
- **Marco 20**: o motor de recorrência passou a materializar dezenas de ocorrências por
  tarefa.

Juntas, mandavam 150 ocorrências para a **mesma data**, e a unicidade `(tarefa, conta,
data)` recusava. A primeira foi escrita quando uma tarefa tinha uma ou duas ocorrências, e
a segunda mudou essa premissa sem que nada apontasse para a primeira.

**A constraint fez o trabalho dela.** Sem ela, o resultado seria 150 linhas duplicadas na
mesma data, corrupção silenciosa que apareceria semanas depois como tarefas repetidas na
tela. Falhar alto foi o melhor desfecho possível.

### O conserto é conceitual, não técnico

Para tarefa recorrente, `dueDate` **não é a data de uma ocorrência**: é a âncora da série.
Mudá-la significa reagendar dali para a frente, não achatar tudo num dia.

| Tipo | O que acontece ao mudar a data |
|---|---|
| Prazo fixo | A ocorrência é atualizada: é uma por conta, e remarcar o prazo é exatamente isso |
| Recorrente | As pendentes **futuras** são apagadas e o motor as recria pela nova âncora |

As atrasadas ficam, porque são dívida acumulada e não somem porque a tarefa foi reagendada.
As concluídas nunca são tocadas: histórico.

Verificado de ponta a ponta: 124 futuras apagadas, 26 atrasadas preservadas, 2 concluídas
intactas, e as 124 recriadas na leitura seguinte pela nova regra.

### O que fica de padrão

O catálogo de erros ganha uma entrada: **mudança que altera a cardinalidade de um
relacionamento precisa de uma revisão de quem já dependia da cardinalidade antiga.** O motor
transformou "uma tarefa tem poucas ocorrências" em "tem dezenas", e nenhum teste ou tipo
apontava para o código escrito sob a premissa anterior.

---

## Marco 30: Medir antes de otimizar

O plano gratuito do banco apareceu com quase 20% de uso, com um único usuário real. A
suspeita natural foi o histórico de lançamentos, e a proposta que veio junto era limitar
quanto cada conta pode guardar, com exportação para liberar espaço.

A medição desmontou a hipótese:

| | Valor |
|---|---|
| Banco inteiro, por branch | 8,7 MB |
| **Só as tabelas do aplicativo** | **~750 kB** |
| Compute | 3 de 100 CU-hrs |

Menos de 1 MB são dados. Os outros 8 MB são catálogo do Postgres, que todo banco tem mesmo
vazio, pago duas vezes por haver dois branches. **Apagar todos os lançamentos derrubaria o
uso em menos de 2%**, e a restrição custaria a confiança de quem depende do histórico.

O que existia de verdade era outra coisa, e ninguém teria olhado para ela: cerca de dezessete
consultas por navegação, e uma tabela cheia de linhas que a interface nunca mostrava.

### O desperdício estava entre duas decisões corretas

O motor de recorrência materializava trinta dias à frente. A tela de tarefas, desde o marco
25, mostra apenas a próxima ocorrência de cada tarefa. Cada uma estava certa isolada, e
juntas produziam vinte e nove linhas invisíveis por tarefa.

Em números: **3.237 ocorrências em dev, das quais 3.061 eram excesso**. Depois da limpeza, a
tela de tarefas exibia exatamente os mesmos 49 atrasados, 7 de hoje e 11 próximas. A tabela
foi de 760 kB para 64 kB.

### Contar ocorrências em vez de dias

A janela de trinta dias tinha dois defeitos **opostos** ao mesmo tempo, o que a torna
insalvável por ajuste de número:

- Diária: criava trinta linhas para exibir uma.
- Mensal: mal alcançava a ocorrência seguinte.

Aumentar a janela pioraria o primeiro; diminuir quebraria o segundo. Contar ocorrências
resolve os dois de uma vez, porque "as próximas três" são três dias na diária e três meses
na mensal.

### A marca que evita recalcular

`users.ocorrencias_em` faz o motor sair cedo se já rodou na última hora. Antes, cinco
consultas rodavam a cada clique para concluir que nada mudara, e é o que acontece quase
sempre: uma tarefa diária não ganha ocorrência nova entre duas navegações.

A marca é gravada **mesmo quando nada foi criado**, e esse é justamente o caso que ela
existe para evitar.

### O método, que vale mais que o resultado

A intuição apontou para os dados do usuário. A medição por tabela mostrou estrutura fixa, e
a contagem de consultas mostrou o custo real. Nenhum dos dois apareceria sem medir.

Fica registrado em ARCHITECTURE §15, com os números, para que a ideia de limitar o histórico
não volte sem que alguém reveja a medição.

---

## Marco 31: Backup, e o script que se sabotou

Nem o rollback da Vercel nem o git alcançam o banco. Apagar um projeto por engano leva
lançamentos, tarefas, metas e pontos por cascata, e não havia de onde voltar.

`npm run backup` grava todas as tabelas num JSON com data no nome, e
`npm run backup:restaurar` devolve o arquivo a um banco.

### Senhas ficam de fora

A decisão foi tomada com números. Guardar os hashes economizaria, num desastre, os poucos
minutos de gerar senhas temporárias para três contas. Em troca, criaria um arquivo sensível
que se multiplica em cópias pelo Drive e por máquinas antigas durante anos.

Bcrypt com custo 12 torna senha forte inviável de quebrar, e senha fraca não.

O efeito colateral é bom: **se o backup vazar, ele não dá acesso a nada.** Isso muda como o
arquivo é tratado, e permite guardá-lo em qualquer lugar sem pensar duas vezes.

### O erro que provou a regra do próprio backup

Escrevi "backup não testado não é backup" no comentário do arquivo, e o teste derrubou o
banco de desenvolvimento.

`restaurar.ts` importava a lista de tabelas de `backup.ts`. Importar aquele módulo
**executa um backup**, porque ele chama `main()` no nível do arquivo. Na primeira
restauração, o backup rodou no meio do processo, capturou o banco já parcialmente apagado e
gravou por cima do arquivo bom.

Resultado: dados de desenvolvimento perdidos e o backup corrompido pelo próprio restore.
Produção ficou intacta, porque o teste foi feito onde devia.

O conserto foi mover a constante para `scripts/_tabelas.ts`, um módulo que só exporta dados.
Módulo sem efeito não tem como se executar sozinho.

**A lição não é sobre o import.** É que o teste do backup encontrou um defeito que só
existia no caminho de restauração, que é justamente o caminho que ninguém percorre até
precisar. Se o primeiro uso real tivesse sido num desastre de verdade, o backup teria
falhado exatamente quando era a única saída.

### O que o teste ensinou sobre o processo

Restaurar deixa o sistema **inacessível** até alguém recriar as senhas: o login falha, o
painel redireciona. É consequência direta de não guardar hashes, e é aceitável, mas precisa
estar escrito, porque no meio de um desastre ninguém quer descobrir isso sozinho.

A ordem de recuperação ficou: migrar, restaurar, gerar senhas, conferir.

### O administrador não tinha saída

A pergunta seguinte expôs um buraco: e se a senha perdida for a de quem administra?

`redefinirSenhaDeMembro` recusa contas admin de propósito, para que um administrador não
assuma a conta de outro. A consequência não intencional é que **ninguém pode gerar a senha
do administrador**, e um backup restaurado o tranca fora do próprio sistema, com os dados
intactos do outro lado.

`npm run admin:liberar` apaga o hash em vez de definir senha. Uma conta sem hash pode ser
reivindicada pela tela de cadastro, usando o mesmo caminho pelo qual a conta semeada virou
conta de verdade. Gerar senha no script a deixaria no histórico do terminal.

Testado inteiro em desenvolvimento: a senha antiga deixa de valer na hora, o recadastro
devolve o papel de admin, e `/membros` volta a abrir.

A janela entre apagar o hash e recadastrar é risco assumido e está escrito: nela, quem
souber o e-mail pode reivindicar a conta.

---

## Marco 32: A regra que valia num formulário só

O filtro de contas por projeto foi pedido no marco 23 e implementado nos formulários de
lançamento. A regra, porém, valia para todos: **cinco outros continuaram oferecendo todas as
carteiras** em projetos que usam uma.

| Formulário | Antes |
|---|---|
| Novo e editar lançamento | Filtrado |
| Nova e editar tarefa | Todas |
| Nova e editar meta | Todas |
| Registrar pontos | Todas |
| Registrar recebimento | Todas |
| Vincular conta | Todas, e correto |

O relato veio de quem usa: "apareceu todas as contas e o projeto tinha uma vinculada". A
correção foi trivial; o que interessa é por que passou.

**A regra foi escrita como resposta a um pedido, não como propriedade do sistema.** O pedido
falava de lançamentos, então a implementação parou ali. Nada no código apontava que os
outros formulários tinham a mesma necessidade: cada um monta sua lista de contas por conta
própria, e nenhum tipo os obriga a concordar.

`VincularConta` continua com a lista completa, e agora está escrito por quê: é ele que
**cria** o vínculo, e oferecer só as vinculadas tornaria impossível vincular a primeira. Sem
esse comentário, a próxima auditoria trataria a exceção como esquecimento e a "corrigiria",
quebrando o único caminho para vincular contas.

O helper de edição também foi unificado: `EditarLancamento` tinha a lógica copiada, e agora
os três formulários de edição chamam a mesma função.

---

## Marco 33: O eco em todo campo numérico

O eco que confirma o valor digitado existia em dois campos, e o pedido foi estendê-lo a
todos. Eram cinco faltando: preço da cotação, quantidade e preço do recebimento, total de
pontos e quantidade de token do lançamento.

A parte interessante não é a repetição, é que **três grandezas diferentes passam por esses
campos**, e elas não se somam entre si:

| Grandeza | Formato | Onde |
|---|---|---|
| Dinheiro | `$10,000.00` | lançamento, meta, cotação, preço do airdrop |
| Pontos | escala própria (§4.4) | medição de pontos |
| Quantidade de token | `1,250.5` até 8 casas | aporte em token, airdrop recebido |

Usar o formatador errado exibiria um número **plausível e falso**, que é pior que não mostrar
nada: o eco existe justamente para conferir, e um eco errado dá confiança em cima de um
engano.

Por isso o componente ganhou um parâmetro de formato em vez de virar três componentes: um
campo de dinheiro e um de pontos compartilham tudo menos a função que interpreta, e separar
em três arquivos convidaria a divergirem.

A quantidade de token aceita mais casas decimais que dinheiro, porque token costuma ter mais
precisão que centavo.

### A regra do backup

Junto disso ficou registrado em `AGENTS.md` e na memória do projeto: **rodar
`npm run backup -- --producao` antes de qualquer alteração que possa afetar dados
existentes**, e avisar que foi feito.

Vale para migração, script em lote, mudança em como um valor é calculado ou gravado, e
qualquer coisa que toque produção. Não vale para interface, texto ou documentação, que é o
caso desta mudança.

---

## Marco 34: A marca entra

Até aqui o produto se chamava `airdrop-tracker`, nome de repositório usado como nome de
produto. Ele passa a ser **LVL Airdrops**, ligado à marca do cliente (Level Cripto), com o
símbolo LVL no lugar do texto.

### O que mudou, e o que deliberadamente não mudou

A tela de entrada virou um cartão centrado, com a marca no topo. O fundo ganhou um brilho
radial atrás dele, e isso faz trabalho em vez de enfeitar: numa tela escura e vazia, uma
superfície plana não indica onde olhar, e o brilho cria o ponto focal sem borda grossa nem
sombra pesada.

A referência trazida tinha botões de Google, Apple e e-mail. **Não foram copiados**, porque
o sistema não tem login social: desenhar o botão sem o que está atrás dele seria prometer
uma entrada que não existe.

### Azul da marca e verde do domínio

A identidade LVL é azul, e o sistema usa verde como cor primária. A tentação seria trocar
tudo por azul, e seria um erro: **aqui o verde não é decoração, é significado**. Ele marca
resultado positivo, ganho e conclusão, em oposição ao vermelho de prejuízo e atraso. Trocar
por azul quebraria a leitura que já está construída em cada tela.

Então as duas convivem com papéis distintos: o azul é a marca, e aparece onde a marca fala
(símbolo, ícone da aba, tela de entrada). O verde continua sendo o vocabulário do domínio.

### O azul entrou onde não disputa leitura

A primeira versão do brilho atrás do cartão usava a cor **primária**, que é verde. Contradizia
a regra escrita minutos antes: o verde carrega significado no domínio e não empresta para
identidade.

O azul foi amostrado do próprio símbolo, que tem um degradê de `#0040d0` a `#0080f8`, e virou
`--brand` no tema, com uma versão mais escura no tema claro, porque azul de tela escura some
no branco.

Ele aparece em dois lugares, ambos de superfície: o brilho radial de fundo e um fio de luz na
borda superior do cartão. O fio resolve um problema específico de tema escuro, que sombra não
resolve: **cartão escuro sobre fundo escuro se dissolve nas bordas**, e a linha marca onde ele
começa.

Contraste conferido depois: 14:1 no texto principal e 5,7:1 no secundário, contra os 4,5:1 que
a norma exige. O azul não toca texto nenhum, então não entra nessa conta.

**O anel de foco também virou azul**, e por argumento, não por estética: ele indica onde o
teclado está, não se algo deu certo. Verde ali competia com o significado que a cor tem no
resto do sistema.

Não é o mesmo azul do símbolo. Aquele dá 3,5:1 sobre a superfície do cartão, contra os 3:1
que a norma exige para indicador de foco, e **passar raspando num item de acessibilidade é o
mesmo que não passar**: qualquer ajuste futuro de fundo derrubaria abaixo do mínimo sem
ninguém notar. O tom mais claro dá 5,2:1 e mantém a família da marca.

### Ícones

`app/favicon.ico` cobre a aba do navegador pela convenção do App Router, e os demais tamanhos
entraram declarados no `metadata`. O de 180px importa mais do que parece: é o que o iOS usa
ao salvar na tela de início, e sem ele o sistema recorta o favicon pequeno e o resultado sai
borrado.

---

## Marco 35: A barra lateral ganha o rodapé e recolhe

Reorganização vinda de uma referência visual trazida por quem usa. O pedido foi explícito
sobre o escopo: **estilização, não reestruturação**. A navegação continua como estava, com os
mesmos itens na mesma ordem.

### O rodapé mudou de lugar, e ganhou sentido

Suporte e novidades viviam no rodapé do conteúdo, abaixo da área que rola. Subiram para o pé
da barra lateral, separados da navegação por uma linha.

A separação é semântica, não estética: **acima ficam os lugares do trabalho, abaixo as ações
sobre o sistema**. E resolve um problema de previsibilidade: quem procura ajuda olha o menu,
não o fim da página. O suporte continua sendo diálogo, então segue capturando a tela de
origem sem tirar ninguém de onde o problema apareceu.

Sair foi junto, e ficar ali é melhor que no meio dos links de dados: é um clique perigoso, e
misturá-lo aos cotidianos convida ao engano.

### Recolher exigiu dividir a casca

A barra recolhe para 68px, guardando só os ícones, e a preferência persiste: quem recolhe
quer trabalhar assim, não naquela página só.

Isso obrigou uma divisão que vale registrar. O layout de `(app)` era inteiramente servidor, e
recolher é estado de navegador. A saída foi separar em duas camadas:

| Camada | O que faz | Onde roda |
|---|---|---|
| `app/(app)/layout.tsx` | Sessão, permissão, dados, bloqueio de senha temporária | Servidor |
| `components/casca-app.tsx` | Estrutura visual, estado recolhido | Cliente |

**O que decide o que pode ser visto continua no servidor.** Se a verificação de sessão
tivesse descido junto com o visual, a proteção passaria a depender de algo que o navegador
controla.

O estado usa `useSyncExternalStore` e não `useState`, pelo mesmo motivo do relógio no marco 6:
o valor nasce no `localStorage`, que o servidor não conhece. Ler durante a renderização
causaria divergência de hidratação; o snapshot do servidor devolve o padrão e o navegador
corrige depois.

### O que some da tela e o que some do DOM

Recolhida, os rótulos viram `sr-only`: saem da vista e **permanecem no documento**. Leitor de
tela continua anunciando "Projetos", e a busca da página continua encontrando a palavra.
Remover o texto seria mais simples e tornaria a barra recolhida inutilizável para quem navega
por leitura de tela.

O contador de pendências vira um ponto colorido no canto do ícone: escrever "3" em 68px
empurraria o ícone, e o que importa naquele espaço é saber que **há** algo esperando, não
quanto.

---

## Marco 36: A auditoria antes de mostrar para alguém

O sistema estava prestes a sair do uso próprio: o autor ia começar a falar dele
publicamente, e gente que não conhece o código passaria a entrar. Isso muda a pergunta que
importa. Até aqui a preocupação era *"eu quebro isso sem querer?"*. Agora é *"o que alguém
consegue fazer de propósito?"*, e as duas não têm a mesma resposta.

A auditoria completa está em [`ARCHITECTURE.md` §16](ARCHITECTURE.md). O que segue é o que
ela ensinou.

### O que já estava certo, e por que valeu conferir mesmo assim

Isolamento entre contas, `user_id` em toda tabela de dados, bcrypt custo 12, nenhum
segredo no pacote do cliente, nenhuma concatenação de SQL, rotas de administração
recusando quem não é administrador, cookie de sessão com `HttpOnly` e `Secure`.

A parte que valeu foi **testar contra o banco em vez de reler o código**. `UPDATE` e
`DELETE` disparados com o id real de outro usuário, para ver quantas linhas caíam: zero.
Ler o código teria dado a mesma resposta com menos confiança, porque ler confirma o que se
espera encontrar.

### Três defeitos, e o padrão comum entre dois deles

**A Server Action sem dono.** `contarNaoLidos` estava exportada de um arquivo `"use
server"` sem nenhuma checagem de papel. A tela só a chamava para quem administra, e isso
parecia suficiente: não é. Toda função exportada de um arquivo desses vira um endereço que
qualquer pessoa logada alcança por requisição direta, sem passar pela tela. Ela devolvia
quantos relatos de suporte existiam.

A correção é de três linhas. O que fica é a regra: **em Server Action, a autorização mora
dentro da ação**, nunca em quem a chama. Quem chama é sugestão; a ação é a porta.

**Os cabeçalhos que faltavam.** Sem `X-Frame-Options`, outro site embute o sistema num
iframe invisível e captura os cliques de quem está logado. Num app onde um clique aprova
membro ou apaga projeto, era o pior item da lista, e era também o mais barato de fechar:
um arquivo `next.config.ts` que não existia.

**O "esqueci minha senha" que dizia quem tinha conta.** Esse é o mais interessante dos
três, porque o defeito estava justificado por escrito. A resposta era sempre igual, exceto
quando já havia pedido nas últimas 24h, e aí vinha "já existe um pedido em andamento". O
comentário no código explicava: *"aqui a conta certamente existe, porque só quem tem conta
chega a ter um pedido anterior, então não há nada a proteger"*.

A frase está correta e a conclusão está invertida. Sim, só quem tem conta chega a ter
pedido anterior: **é exatamente por isso que a mensagem vaza**. Bastava enviar o mesmo
endereço duas vezes e ler a segunda resposta. Todo o cuidado de manter a recusa de login
única não valia nada com essa porta aberta ao lado.

O padrão comum entre o primeiro e o terceiro: os dois eram protegidos por uma suposição
sobre **como a pessoa chega ali**. Pela tela certa, na ordem certa, uma vez só. Auditar é,
em boa parte, listar essas suposições e tirá-las.

### O limite de tentativas, e os três oráculos que ele quase criou

Não havia limite nenhum. O teste foi simples: seis senhas erradas seguidas, seis
tentativas processadas. Com senha como única barreira, é força bruta sem custo.

Escrever o limite foi fácil. O difícil foi não transformá-lo num delator, e apareceram três
chances de fazer isso:

1. **Responder "bloqueado".** Seria útil para quem esqueceu a senha e fatal para o resto:
   a mensagem confirmaria que aquele endereço existe. A recusa por bloqueio ficou idêntica
   à recusa por senha errada.
2. **Contar só os e-mails cadastrados.** Parece a coisa natural, já que não-existentes não
   têm o que proteger. Mas aí o comportamento passa a distinguir os dois casos: cinco erros
   num endereço cadastrado começam a ser recusados, num não cadastrado não. O limite viraria
   o oráculo que a mensagem única evita. Conta-se o e-mail tentado, exista ou não.
3. **Bloquear a demonstração junto.** A senha dela está no README, então não há o que
   descobrir por tentativa e erro, e limitá-la só criaria um jeito barato de derrubar a
   vitrine do projeto: cinco erros de propósito e a demo passa quinze minutos recusando
   visitante. Ela ficou de fora, e essa é a exceção que a regra ganhou.

Sobrou um custo que não dá para eliminar: o bloqueio é por e-mail, então dá para travar a
conta de alguém por quinze minutos de propósito. A alternativa seria por IP, que aqui
protege menos: IP em *serverless* chega por cabeçalho, que o cliente influencia, e um
ataque distribuído troca de IP a cada tentativa enquanto o e-mail alvo continua o mesmo.
Fica assumido, não resolvido.

### Onde a regra foi morar, e por quê

A decisão ficou em `lib/limite-login.ts`, pura, recebendo os carimbos de tempo e o instante
atual como argumento. O banco entrega os dados de `db/queries/tentativas.ts` e não decide
nada.

A separação não é preferência estética: é o que torna a regra testável. Os testes deste
projeto são todos puros, sem Postgres, e uma função que consulta o banco não caberia neles.
Com a decisão isolada, os sete testes cobrem as bordas que importam, inclusive as duas que
eu erraria numa segunda escrita: falhas velhas não podem completar a conta de uma nova, e a
janela solta *na* borda, porque um limite de quinze minutos que ainda segura no minuto
quinze é, na prática, maior do que o anunciado.

### O que ficou por fazer, dito em voz alta

Uma CSP completa exige *nonce* por requisição, senão quebra a hidratação do Next; liberar
`unsafe-inline` para não quebrar seria teatro. O cadastro continua confirmando se um e-mail
já tem conta, que foi decisão consciente do autor e agora tem um custo maior do que tinha.
E não há limite de cadastros novos, o que deixa a fila de aprovação aberta a um script.

Os três estão registrados como limites assumidos, não como pendências esquecidas. A
diferença entre as duas coisas é só uma: alguém ter escrito.

---

## Marco 37: A aba, a cor e uma conta de contraste errada

Dois ajustes pedidos depois de usar o sistema, e o segundo rendeu mais do que aparentava.

### O título da aba

Cada página declarava o próprio: "Perfil · LVL Airdrops", "Contas · LVL Airdrops". A tela
em que a pessoa está ela já enxerga, e repetir isso na aba só empurra o nome do produto
para longe do começo, que é a parte que sobrevive quando a aba encolhe. As onze
declarações saíram e o título do layout raiz passou a valer para todas.

Ficou um comentário no layout dizendo para não recriar `metadata` nas páginas, porque o
prefixo voltaria uma a uma sem ninguém perceber, e dizendo também o que se perde: com
várias abas do sistema abertas elas ficam iguais, e um favorito nasce com o nome do
produto em vez do da tela. Nenhuma das duas é como este sistema é usado.

### O verde que sobrou

O nome do perfil realçava em verde ao passar o mouse, contra a regra que já estava escrita
(§14.8): verde e vermelho carregam significado de domínio, ganho e prejuízo, e a marca não
disputa esse espaço. Passar o mouse num nome não é resultado de nada.

Aproveitei para varrer o resto e achei mais sete lugares com o mesmo problema: realce de
cartão, chip de filtro, links, o ícone da tela de espera de aprovação e o da troca
obrigatória de senha. Os dois últimos eram os piores: verde na tela de "aguardando
aprovação" diz justamente *aprovado*, que é o oposto do estado.

O verde ficou onde significa algo: depósito no histórico, projeto distribuído, barra de
progresso de meta.

### A conta de contraste que estava errada

Aqui é onde a coisa ficou interessante. Trocar verde por azul não é trocar uma palavra:
`--brand` é cor de superfície, e como texto ele não passa no contraste. Criei
`--brand-legivel` para isso.

Só que calculei a conversão de `oklch` para sRGB à mão, e a conta estava errada. Ela dizia
que o azul da marca dava 2,6:1 e que o azul do anel de foco dava 3,73:1. Os valores reais,
medidos no CSS compilado, são 4,28:1 e 6,33:1.

A diferença entre acreditar e medir foi grande. Pela conta errada, o azul do anel não
serviria para texto e eu precisaria de um azul bem mais claro. Cheguei a escolher um, em
L=0,780, e ele passava com 8,7:1: um azul-céu que resolvia com folga um problema muito
menor do que a conta anunciava, e que já não lembrava a marca. O valor final é o mesmo do
anel de foco, com 6,33:1, e mantém o azul reconhecível.

A regra que fica: **medir sobre o CSS compilado, não sobre o que está escrito na fonte.**
A fonte está em `oklch`, o navegador moderno lê `lab()`, e há um hex de reserva para os
antigos. Entre a intenção escrita e o pixel exibido há uma conversão que não se confere de
cabeça, e eu tinha acabado de escrever no `globals.css` um número que não vinha de lugar
nenhum.

A mesma medição, agora feita sobre a saída, encontrou de quebra um contraste reprovado que
nada tinha a ver com o pedido: o atalho "pular para o conteúdo" ficou com 4,17:1 quando eu
o passei para azul. É um elemento que só aparece navegando por teclado, então ninguém
reclamaria: seria um defeito de acessibilidade descoberto por acidente e corrigido só
porque a verificação passou a ser automática, e não visual.

`--brand-legivel` continua separado de `--ring` mesmo tendo hoje o mesmo valor. O motivo é
significado, não cor: um anel de foco diz onde o teclado está e responde a outra exigência
da norma (3:1, de indicador, contra 4,5:1 de texto). Se um dia um dos dois mudar, o outro
não muda junto por acidente.

---

## Marco 38: Cinco pedidos, e o teste que mentia

Cinco ajustes vindos de uso real. Três eram pequenos, dois mexeram em regra de
negócio, e um deles ensinou mais do que os outros quatro juntos.

**Cópia de segurança antes de mexer:** `backups/producao-2026-08-14.json`, 385
linhas. Duas das mudanças alteram como um valor é gravado.

### O airdrop que sumia conforme a tela

O relato: um projeto aparecia positivo dentro da própria aba e negativo na lista
geral. O palpite dele estava certo: era o airdrop recebido não sendo somado.

A causa é conhecida e já tinha mordido antes: **a mesma fórmula morando em dois
lugares**. A aba do projeto chamava `summarizeFinancials`, que soma o airdrop.
A lista de projetos e a de contas montavam `resultadoLiquido` à mão, e o
argumento `airdrops` é opcional. Esquecer um argumento opcional não dá erro de
compilação, não dá erro em teste, e não dá erro em tela: dá um número diferente
em cada lugar, e nenhum dos dois parece errado de fora.

Os testes que travam isso não conferem valor absoluto, conferem **telas contra
telas**: a lista tem de concordar com a aba, e o total do painel com a soma dos
projetos. É a forma do defeito que estava ali, e é a que voltaria.

### As três metas que mostravam o mesmo número

A Unit tem três metas de volume: perps, ponte e spot. As três mostravam o mesmo
valor, porque o progresso era **derivado**: uma meta de `volume_usd` somava todo
o `volume_traded` do projeto. Com uma meta funcionava; com três, o número não era
de nenhuma delas.

Perguntei como resolver e a escolha foi tornar toda meta manual. Ela acumula o
que for lançado nela, e o lançamento do projeto não a toca mais.

A tabela `goal_entries` já existia no schema desde o começo, com o comentário
"progresso manual de meta" e nunca usada. Foi escrita para isso e ficou parada
esperando o caso aparecer.

O detalhe que a escolha trazia junto era zerar as metas existentes. Em vez de
aceitar isso, um script de uso único
([`semear-progresso-de-metas.ts`](scripts/semear-progresso-de-metas.ts)) gravou
em cada meta um lançamento com o valor que ela exibia, marcado na nota como o que
é. Quatro metas em produção foram semeadas, três estavam em zero: **as três da
Unit**, que é exatamente a queixa original: elas nunca tiveram como receber
volume próprio.

O SQL do script repete a regra antiga em vez de importar o código dela, de
propósito: a regra antiga estava sendo apagada no mesmo commit.

`balance_usd` ficou de fora da semeadura. O saldo vinha da exposição, que
revaloriza posição em token pela cotação do dia: congelar isso num lançamento
gravaria como progresso permanente um número que era uma foto.

### O erro genérico, e o teste que confirmava a coisa errada

"Não foi possível salvar. Tente de novo." Segura, e quase inútil: quem cadastrava
projeto com nome repetido tentava de novo, dava igual, e não tinha como descobrir
que o problema era o nome. **"Tente de novo" só ajuda quando tentar de novo
funciona.**

A tradução mapeia o nome da constraint do Postgres para uma frase escrita à mão,
e devolve junto o campo, para o erro aparecer embaixo dele. O motivo da mensagem
genérica continua de pé, e um teste o defende: nenhuma frase pode conter nome de
tabela, de constraint, valor que colidiu ou id de usuário.

**E aqui vem a parte que interessa.** Escrevi o módulo, escrevi sete testes, todos
passando. Fui conferir no navegador e a tela continuava dizendo "tente de novo".

O Drizzle não repassa o erro do driver: ele lança um `Error("Failed query: …")` e
pendura o original em `cause`. Meus testes montavam o objeto do driver cru,
porque foi assim que eu tinha inspecionado o erro: com `neon()` direto, sem o
Drizzle no meio. Testei o formato que eu tinha visto, não o formato que a
aplicação recebe.

Sete testes verdes sobre um módulo que não funcionava em lugar nenhum. **Um teste
que usa o formato errado é pior do que nenhum teste, porque compra a sensação de
cobertura sem entregar nada.** A correção percorre a cadeia de `cause`, e os
testes passaram a montar o erro como a aplicação o recebe.

### O que só o navegador achou

Daí veio um roteiro de navegador de verdade para os cinco
itens: abre o diálogo, confere onde o cursor caiu, muda o modo do formulário,
envia, e lê a tela depois.

Ele reprovou cinco checagens na primeira rodada. Duas eram defeito meu no roteiro
(esperar 2,5s por uma revalidação que leva mais). As outras três eram o erro do
`cause`, invisível para os testes unitários e para o `curl`, porque as abas do
projeto são Radix e o conteúdo da aba inativa nem chega ao HTML.

Fica a divisão: teste puro para a regra, navegador para o caminho até ela.

### Os dois ajustes menores

"Registrar volume" abria o formulário em "Depósito" e com o foco no projeto: a
pessoa trocava o tipo e descia até a quantia, sendo que o botão que ela apertou
já tinha dito as duas coisas. Agora o tipo vem escolhido, o título do diálogo diz
qual é, e o cursor nasce no valor. O mesmo vale para os outros botões de seção.

A aba de projetos ganhou filtro de status, primeiro da lista por ser o eixo em
que a tela já se organiza. Status sem nenhum projeto não vira chip.

E o airdrop recebido aceita só o total em dólar. Quantidade e preço passaram a
aceitar nulo, e `value_usd` continua obrigatório: é o único número que entra no
resultado. Guardar zero diria "recebi zero token a zero dólar", que é uma
afirmação, e não a ausência dela.

---

## Marco 39: A funcionalidade que só existia na documentação

Uma ida e volta em menos de um dia. A correção é de três linhas; o que vale registrar é
como a premissa errada entrou sem ninguém notar.

### O pedido, e a premissa que entrou sem verificação

O pedido foi curto: *"os resultados de trade viram exposicao, nao quero isso, entra apenas
no resultado"*. Tirei `trade_pnl` do saldo, ajustei o resultado para receber a parcela por
fora, seis testes quebraram e foram atualizados, tudo verde, publicado.

E escrevi no comentário do código, com todas as letras, a justificativa:

> o saldo real é conferido na própria corretora e lançado à parte, então somar o resultado
> do trade fazia a conta contar o mesmo ganho duas vezes

Essa frase não veio do pedido: veio de uma inferência. E o "lançado à parte" não existe
neste sistema: nunca houve tabela de saldo conferido, a exposição sempre saiu da soma dos
lançamentos e de mais nada.

A origem da inferência é rastreável: `balance_snapshots` está no `ARCHITECTURE.md` desde o
Marco 0, numa tabela de "fonte de cada métrica". Foi desenhada e nunca implementada. Tempos
depois, a documentação do plano foi lida como documentação do sistema.

### O que aconteceu com os números

O relato seguinte veio no dia: o campo de capital estava confuso. Fui olhar os dados reais
e o Lighter contava a história inteira:

```
2026-07-08  deposit      20,00
2026-08-13  deposit      20,00
2026-08-14  trade_pnl  6.474,00  "Venda dos tokens tb"
2026-08-14  trade_pnl    906,00  "Venda dos tokens tb"
```

`trade_pnl` estava sendo usado para registrar **venda de token**, que é dinheiro que entrou
de verdade e continua na plataforma. Antes da minha mudança o saldo mostrava $7.420; depois,
$40. Sumiram $7.380 que não tinham saído de lugar nenhum.

O que eu chamei de "contar o mesmo ganho duas vezes" era, na verdade, contar uma vez só.

### A decisão

Ofereci três caminhos, com os números reais dele em cada um, e a escolha foi a primeira:
lucro de trade volta a somar no saldo, e o dinheiro sai da exposição quando a **retirada**
for lançada.

Além de reverter, a legenda do campo passou a dizer a regra na hora do lançamento. Reverter
desfaz o estrago; a frase é o que impede a dúvida de nascer de novo.

### A descrição saiu errada, e o código estava certo

A primeira redação da regra restaurada dizia *"a única forma de tirar dinheiro da exposição
é lançar uma retirada"*, e a legenda saiu no mesmo tom: *"fica no saldo; ao tirar esse
dinheiro da plataforma, lance uma retirada"*.

A correção veio na hora, e é elementar: **se lucro aumenta o saldo, prejuízo tem de
diminuir.** O dinheiro perdido operando não está mais na plataforma. A retirada é para o
dinheiro que sai inteiro, não para o que foi perdido.

Conferido no código antes de mexer: ele já estava certo. Depósito de 100 mais lucro de 40 dá
140; mais prejuízo de 40 dá 60. `direcaoDoTipo` devolve `ambos` para `trade_pnl` justamente
para não forçar sinal, ao contrário de depósito e retirada. **Só a descrição estava errada.**

A regra que fica é a mesma da seção anterior, aplicada a um caso que parece isento:
**descrever é afirmar.** Um resumo, um comentário ou um texto de legenda são afirmações
sobre o sistema e pagam a mesma conferência que a decisão de mudá-lo. Vale ainda mais para a
legenda, que é o que se lê na hora de decidir o que lançar.

A simetria virou quatro testes, incluindo o desvio para cima ser igual ao desvio para baixo.
Um deles quase passou sem valer nada: a primeira versão comparava `NaN` com `NaN`, o que o
`toBe` aceita, por faltar o `.value` do objeto de exposição. Foi salvo pelos outros asserts
do mesmo bloco, que exigiam o número exato: **é a razão de um teste ter mais de uma
âncora.**

### O que fica

**Documentação de plano e documentação de sistema precisam ser distinguíveis.** A tabela do
§4.3-C não mentia quando foi escrita: descrevia o que ia ser construído. Ela virou mentira
sem ninguém tocá-la, porque o sistema seguiu por outro caminho. Agora a tabela diz, em cada
linha, o que foi planejado e o que virou de fato.

E a lição maior, que virou item no catálogo global: **quando a razão de uma mudança é um
comportamento do sistema, esse comportamento tem de ser verificado, não lembrado.** Bastava
procurar `balance_snapshots` no schema. Levaria dez segundos e teria custado zero
publicações.

Vale anotar o que os testes não pegaram, e não tinham como: 260 testes verdes sobre uma
regra de negócio errada. Teste confere se o código faz o que se pediu, não se o que se pediu
faz sentido no domínio. Quem pega isso é olhar o dado real, que foi exatamente o que
resolveu aqui.

---

## Marco 40: O número impossível que saía calado

O relato foi *"a tabela do capital na visão geral está discrepante da exposição, o que está
errado"*. A resposta exigiu separar três coisas que pareciam uma só.

### Primeiro, o que não estava errado

Conferi cartão contra soma da tabela, nas três colunas: Depositado $3.419, Exposição $8.754,
Resultado $5.897,97, diferença zero em todas. Nenhum erro de agregação.

E as duas colunas diferirem é o desenho: uma é quanto entrou, a outra é quanto está lá agora,
e a distância entre elas é o resultado. Se batessem, o sistema não teria o que dizer.

Valia checar uma armadilha que eu suspeitava: `capitalDepositado` corta em zero por projeto,
então um projeto com retiradas maiores que depósitos apareceria como 0 na linha e negativo no
total. Medi: nenhum projeto está nessa situação, o corte não escondia nada. Suspeita
descartada por medição, não por leitura.

### O que estava errado

Olhando projeto a projeto, **11 dos 28 tinham movimento de dinheiro sem nenhum depósito
registrado**, e três exibiam saldo negativo:

```
BackPack   −640,00    0 depósitos, 2 lançamentos de trade
Theo        −67,00    0 depósitos
xStocks     −40,00    0 depósitos
```

No BackPack, a perda de US$ 640 no trade foi lançada e o depósito que a bancou não. O sistema
então afirmava que existiam −US$ 640 parados lá. Os outros oito são o espelho: Infrared $200,
OneFootball $192, Monade $134, e assim por diante, todos com saldo saído do nada porque só o
ganho foi registrado.

**A causa é falta de lançamento, e o dado é dele para preencher.** O que o sistema fez de
errado foi outra coisa: exibiu −US$ 640 como saldo sem dizer nada. Um número impossível saía
com a mesma cara de um número correto, e a suspeita recaiu sobre a conta, que estava certa.

### O aviso

`lib/consistencia.ts` detecta saldo negativo e dinheiro sem origem. É puro e testável, e a
parte que deu trabalho não foi detectar: foi **não** detectar.

Os nove testes de falso positivo valem mais que os três de detecção, porque um aviso que
aparece onde não devia treina a pessoa a ignorá-lo, e aí ele deixa de funcionar no dia em que
estiver certo. Projeto zerado por retirada é encerramento normal. Só volume operado é
atividade, não dinheiro. Ganho e perda que se anulam sem depósito não têm o que corrigir na
tela: o saldo já está onde deveria. Taxa de gas sozinha não é tipo de caixa.

Rodado contra a base real: 11 apontados, 17 limpos, exatamente os que a análise manual tinha
encontrado.

### Duas escolhas de forma

**Âmbar, não vermelho.** Vermelho diria "você perdeu dinheiro", que é justamente o que não
aconteceu. O que há é um lançamento faltando, e âmbar é a cor de "olhe isto".

**Antes do número, não depois.** Na visão geral o resumo fica acima dos indicadores, e na aba
do projeto acima dos cartões. Aviso depois do total chega tarde: quem leu o número já tirou a
conclusão no caminho.

### A pergunta que o título fazia e a lista não respondia

No dia seguinte veio o print, e com ele a parte que eu tinha deixado passar: a lista **Onde
está o capital** mostrava Solstice com US$ 1.410... não, com US$ 202, quando ali havia US$ 20.

Fui procurar o defeito e ele estava escrito, com justificativa, no topo do componente:

> Usa o mesmo número dos cartões (depósitos menos retiradas) e não o total já depositado:
> exibir bases diferentes na mesma tela faz o leitor desconfiar de ambas.

O raciocínio é bom e escolheu a base errada. O cuidado era não misturar bases; o cartão
vizinho se chama "Exposição atual", e é dele que uma lista sobre **onde o dinheiro está**
tem de falar. Depósitos menos retiradas responde outra pergunta: quanto entrou.

Na base real a diferença era grosseira. Lighter exibia US$ 40 tendo US$ 7.420. Hylo exibia
US$ 1.410 tendo US$ 100, porque US$ 1.300 de desvalorização foram lançados. Solstice, US$ 202
tendo US$ 20.

Junto veio a decisão de quem sai da lista: exposição zero é projeto encerrado, que não
pertence a uma pergunta sobre onde há dinheiro, e exposição negativa não tem barra que a
represente. O negativo já tem dono, que é o aviso de consistência do dia anterior.

O teste de navegador que fixa isso não confere um valor, confere **coerência entre duas
partes da mesma tela**: cada barra tem de bater com a coluna Exposição da tabela logo abaixo.
É a mesma forma de teste que travou o defeito do airdrop, e pelo mesmo motivo: quando o
sistema mostra o mesmo número em dois lugares, o que quebra é a concordância entre eles.

### O zero que aparecia com o capital todo comprometido

A pergunta veio no dia seguinte: *"na visão geral fica mostrando capital depositado 0, isso
está certo ou está com bug"*.

Medi antes de opinar, que é a lição das últimas rodadas. Depósitos US$ 3.636, retiradas
US$ 7.490. `max(0, 3636 − 7490)` dá zero, e o cartão estava fazendo a conta que mandaram
fazer.

**E é bug.** A soma da coluna Depositado da tabela logo abaixo dava US$ 3.486, com o mesmo
dado, na mesma tela. Um dos dois estava errado, e era o cartão.

A causa é a diferença entre `max(0, Σ)` e `Σ max(0, …)`. O corte em zero existe por posição:
sacar mais do que se pôs num projeto quer dizer que ali não sobrou capital próprio. Aplicado
ao total, o excesso de US$ 7.340 do Lighter (entraram 40, saíram 7.380 da venda dos tokens)
virava desconto no capital que está parado em Polymarket, Hylo e todos os outros. Sacar
demais do projeto A não devolve o dinheiro que está no projeto B.

A unidade certa é o par projeto×conta, e não o projeto: é ali que existe "dinheiro meu
parado". Um projeto com duas contas tem duas posições, e foi justamente isso que o primeiro
teste que escrevi errou. Eu afirmava que o painel cairia o capital do **projeto** sacado;
caiu o da **posição**, porque o Vertex das fixtures tem mais de uma conta. O código estava
certo e a asserção não, o que é a mesma lição de novo: a descrição de um comportamento se
confere como qualquer outra afirmação sobre o sistema.

O ROI muda junto, por usar esse número como base: passou de "sem base" (o painel omite o
percentual quando o capital é zero, porque dividir por zero não dá) para 169,2%, com o
resultado inalterado.

### O que fica

Este é o quinto episódio seguido em que o sistema estava aritmeticamente certo e mesmo assim
enganava. Antes foi o airdrop que não somava numa tela e somava na outra, depois o lucro de
trade que sumiu do saldo, depois o saldo negativo exibido com naturalidade, depois uma lista
respondendo pergunta diferente da que o próprio título fazia. Agora, um total que zerava
porque o corte de uma parte foi aplicado ao todo.

O padrão: **estar certo não é suficiente quando o número sozinho não diz se dá para confiar
nele.** Somar direito é o piso. O que faltava era o sistema conhecer os próprios limites e
avisar quando os cruzasse.

---

## Marco 41: Busca na lista de projetos

Pedido simples, e com três decisões que valem registro.

**Filtra ao digitar.** O pedido falava em "um botão para pesquisar", e um botão aqui só
somaria um passo: a lista é local, o resultado muda a cada letra, e não há requisição a
economizar. O botão que ficou é o de limpar, que aparece só quando há o que limpar.

**Reusa o padrão que já existia.** A tela de membros já tinha busca, com `Input` e rótulo
oculto. Inventar um segundo jeito de buscar no mesmo produto custa mais do que parece: duas
aparências, dois comportamentos, e a próxima pessoa escolhendo qual copiar.

**A normalização precisou ser função nova, e por pouco não foi.** `slugify` já removia acento
e caixa, e reusá-la era tentador. Ela também troca espaço por hífen, porque produz
identificador de URL: com ela, procurar "prisma dex" não acharia "Prisma DEX". `normalizar`
tira só o que atrapalha a comparação e deixa o espaço do meio. O teste que fixa isso compara
as duas lado a lado, para a tentação não voltar.

O vazio da busca repete o termo procurado. Quem digitou um nome quase certo precisa reler o
que digitou para achar o engano, e "nenhum resultado" sozinho esconde justamente isso.

---

## Marco 42: O card de projeto ganha um número principal, e o painel perde a tabela

Veio um print de referência: o resultado promovido a painel, avatar com a inicial, métricas
secundárias abaixo. A estrutura foi adotada; três coisas mudaram no caminho.

**O roxo do print não entrou.** Ele está na lista de cores a evitar das minhas preferências
de design, e está fora da paleta LVL. O avatar usa a tinta da marca, e a identidade de cada
card vem da letra, não da cor: cor por projeto seria decoração, e verde e vermelho estão
reservados a ganho e perda (§14.8).

**O sinal ganhou três formas ao mesmo tempo:** cor, seta e o número com sinal explícito. Cor
sozinha não é indicador, e a seta desaparece para quem não distingue verde de vermelho.

**Projeto sem movimento não mostra "$0,00" no painel de destaque.** Zero ali sugere apuração
feita e resultado nulo, quando o que houve foi ausência de movimento. A moldura continua, com
"sem movimento" dentro, para os cards da mesma fileira não ficarem de alturas diferentes.

### O destaque no lugar errado

A primeira versão pôs o resultado em corpo 24, e ele passou a ser lido antes do nome do
projeto. O retorno foi direto: *"o destaque ficou muito grande no resultado, queria que o
maior destaque seja nos nomes"*.

Está certo, e o erro é de ordem de leitura, não de tamanho. Numa **lista**, a primeira
pergunta é "qual projeto é este", e a resposta é o nome; o resultado responde a segunda. Na
aba do projeto, onde a identidade já está resolvida pelo título da página, o número pode ser
o maior, e é.

O nome subiu para corpo 18 semibold e o número desceu para o corpo do texto. O resultado não
ficou escondido: serif, cor e moldura continuam apontando para ele, e as três juntas dão
saliência sem disputar a leitura com o nome. **Peso visual não é a única forma de destacar.**

### O que o print da própria tela mostrou

Depois de montar, tirei print da lista renderizada em vez de conferir só o código. Apareceu
um defeito que não estava no plano: nos cards mais curtos o rodapé boiava no meio, com vazio
embaixo. A grade iguala a altura dos cards da fileira, e o conteúdo não enchia. `mt-auto`
resolveu.

Vale o método: ler o componente não mostraria isso, porque o defeito só existe na relação
entre dois cards vizinhos de alturas diferentes.

### A tabela de projetos saiu da visão geral

Fechado o redesenho, veio a observação de que a lista de projetos no painel não fazia mais
sentido. Faz sentido remover, e o motivo é o mesmo que vale para número repetido em duas
telas: **duas apresentações do mesmo dado obrigam a manter as duas em dia, e a pior envelhece
primeiro.** A tabela do painel não recebeu a busca, nem os filtros, nem o agrupamento por
status, nem o redesenho dos cards. Ficou sendo a versão pobre de uma tela que melhorou.

O que sobrou no painel responde melhor às perguntas que ele deve responder: os quatro
indicadores dão o consolidado, "Onde está o capital" mostra a distribuição por projeto
ordenada por quanto há em cada um, e o aviso de saldo impossível já nomeia quem precisa de
atenção, com link.

Uma coisa foi preservada de propósito: o convite ao primeiro projeto, agora exibido só quando
não existe nenhum. Ele morava dentro da tabela removida, e era a única porta de entrada para
quem chega com a conta vazia. Sem ele, o painel novo seria uma sequência de estados vazios
sem dizer o que fazer.

### O defeito anterior que o redesenho encontrou

A verificação de contraste, feita sobre o CSS compilado, reprovou o realce de foco do card:
`brand/60` dá 2,33:1 sobre o card, e a norma pede 3:1 para indicador de foco. Não era desta
mudança, estava lá antes.

Passou a usar `--ring` em opacidade cheia: 6,33:1 no escuro, 7,94:1 no claro. O realce de
mouse continua em `brand/40` e não precisa passar: ali o ponteiro já diz onde se está, e a
exigência de contraste não se aplica a ele. **A distinção entre os dois estados deixou de ser
só estética e passou a ter motivo escrito.**

Uma nota sobre o teste de acessibilidade: o primeiro que escrevi reprovou o indicador de foco
por medir o `outline` do próprio link, que é `none` de propósito, porque o indicador está na
borda do card via `focus-within`. Testar o elemento errado dá o mesmo tipo de falso resultado
que testar o formato errado.

---

## Marco 43: A base do ROI que zerava quando dava certo

O relato começou como pedido de interface, e o problema estava no modelo: *"não vejo sentido
em deixar o capital depositado... na Lighter, pelo fato de eu ter tirado mais que depositei,
o depósito fica 0, assim não vai fazer sentido nunca"*.

Ele estava certo, e a medição mostrou o tamanho. **Nove projetos exibiam "depositado
$0,00", e eram exatamente os nove que deram lucro:**

```
Huma Finance  aportou  $10   sacou    $50   →  base $0   (lucro $40)
Infrared      aportou $100   sacou   $300   →  base $0   (lucro $200)
Lighter       aportou $220   sacou $7.506   →  base $0   (lucro $7.406)
```

A causa é que **`retirada` mistura devolver o principal com sacar o lucro.** Subtrair todos
os saques dos depósitos trata lucro sacado como principal voltando, então a métrica some
quando o projeto paga. Uma medida que desaparece no sucesso está medindo a coisa errada.

### A primeira proposta estava furada, e ele viu

Ofereci como base a soma dos depósitos, e o retorno derrubou a ideia:

> imagina, coloquei $100 e tirei $100, ai depois de 1 min já voltei com os mesmos $100, aí
> fica $200 depositado porém é o mesmo capital

Exato. Uma base infla com reciclagem, a outra zera com o lucro sacado. Nenhuma das duas
serve, e as duas pareciam as únicas opções.

### O que resolve

`capitalNoPico`: **o máximo do dinheiro próprio que esteve empregado ao mesmo tempo.**
Percorre depósitos e saques em ordem cronológica, mantém o saldo de cada posição com piso em
zero, soma as posições a cada passo e guarda o maior total.

| situação | soma | pico |
|---|---|---|
| pôs 100, sacou, recolocou os mesmos 100 | 200 | **100** |
| pôs 220, sacou 7.506 de lucro | 220 | **220** |
| pôs 100 no A, tirou, pôs 100 no B | 200 | **100** |

Resolve os dois casos, incluindo o dele entre projetos diferentes, que é o mais difícil de
enxergar.

### Duas armadilhas no caminho

**A primeira versão do cálculo estava errada, e eu peguei antes de propor.** Eu aplicava o
piso em zero no total geral, e um saque de lucro grande (os 7.506 do Lighter) zerava a base
da carteira inteira mesmo com dinheiro parado em outros projetos. O piso é **por posição**, e
só depois se soma: é literalmente o item 34 do catálogo, cometido de novo três dias depois de
registrá-lo. A diferença é que desta vez a conta foi conferida antes de virar proposta.

**Pico não soma entre recortes.** O pico da carteira não é a soma dos picos por projeto,
porque acontecem em momentos diferentes; a soma é só o limite superior. Isso colide com a
regra que vinha valendo, de que cartão e tabela têm de bater. A saída não foi forçar a
igualdade, foi **não pôr os dois lado a lado**: a tela de contas passou a totalizar por
exposição, que é retrato do agora e soma sem ressalva, e o painel exibe o pico sem tabela ao
lado. Um teste registra a relação verdadeira: o pico da carteira nunca passa da soma.

### O nome de volta, e a interrogação que o justifica

"Capital no pico" era preciso e ninguém fala assim. O retorno foi para manter "capital
depositado", que é como o número é chamado, e junto veio a ideia que resolve o impasse:
**uma interrogação ao lado de cada número, dizendo a conta em uma frase.**

Sem a explicação, o nome familiar seria impreciso, e o nome preciso seria estranho. Com ela,
fica o nome familiar e a precisão a um passe de mouse. Ganharam interrogação capital
depositado, exposição, resultado e volume operado, que são justamente os quatro que já
geraram dúvida.

Três decisões na implementação:

- **O gatilho é um `<button>`.** Radix abre no mouse e também no foco por teclado, então quem
  navega com Tab recebe a mesma explicação. Um `<span>` com `title` funcionaria só no mouse,
  e parte dos leitores de tela não lê o `title` do navegador.
- **O rótulo do botão nomeia o número** ("Como Resultado é calculado"), em vez de dizer
  "ajuda": quem ouve sabe o que vai receber antes de abrir.
- **Os textos moram num arquivo só.** O mesmo número aparece em três telas, e explicação
  divergente entre elas seria pior que nenhuma, porque sugeriria que os números divergem.

Uma nota sobre a verificação: o teste de navegador acusou que a dica não fechava ao tirar o
mouse. Investiguei antes de mexer, e era artefato do teste: `mouse.move` sem passos salta
direto e não dispara os eventos de saída que o Radix escuta. Com movimento em passos, como um
mouse de verdade, fecha. **Reprovação de teste não é prova de defeito**, e o custo de
verificar antes é sempre menor que o de "consertar" o que estava certo.

### O que ficou

`MovementRow` passou a exigir `occurredAt`. O pico depende da ordem em que as coisas
aconteceram, e um lançamento sem data não tem lugar nessa ordem. As duas funções da métrica
antiga foram removidas, com os testes delas: métrica substituída não fica no código esperando
alguém chamar por engano.

---

## Marco 44: O aviso que não virou aviso

Depois de fechar os onze avisos de saldo, veio a pergunta: dá para avisar quando um airdrop
foi lançado como resultado de trade em vez de registrado na aba própria? E, junto, *"será que
compensa ou não"*.

Medi as duas formas de detectar antes de responder, e elas deram resultados opostos.

**Pela descrição do lançamento: não compensa.** Procurando "venda", "token", "airdrop" nas
descrições, apareceu **1 caso em 30** lançamentos de trade. Depende de como a frase foi
escrita naquele dia, e aviso que erra treina a pessoa a ignorá-lo, falhando no dia em que
estiver certo. É a lição dos nove testes de falso positivo do aviso de saldo.

**Pelo status do projeto: compensa, e é forte.** Oito projetos marcados como **Distribuído**
sem nenhum recebimento cadastrado. Zero heurística: são duas declarações da própria pessoa
discordando, exatamente como o aviso de saldo.

### A parte que mudou a solução

Fui implementar o banner e, ao abrir a aba, o defeito já estava lá: o estado vazio dizia
*"O airdrop ainda não caiu"* **num projeto marcado como distribuído**. A contradição estava
na tela havia tempo, entre duas informações da mesma pessoa, e ninguém tinha notado porque
só aparece na combinação.

Então não virou aviso nenhum. Virou o estado vazio dizendo a coisa certa, com o botão de
registrar logo acima. Corrigir a contradição saiu mais barato que empilhar um banner, e não
gasta atenção: some sozinho quando o recebimento entrar.

**Vale como padrão:** antes de adicionar um aviso, olhar se a tela já não está dizendo algo
errado no mesmo lugar. Muitas vezes o aviso que se ia criar é a correção de um texto que já
existe.

### Por que não foi para a lista nem para o painel

Porque não é erro de conta. Quem lançou o valor como resultado de trade tem o resultado
certo; o que falta é o histórico de token, quantidade e preço. Oito de vinte e oito projetos
marcados de âmbar de uma vez competiriam com o alerta de saldo impossível, que significa erro
de verdade, e a competição rebaixa os dois.

---

## Marco 45: "Salvei e nada aconteceu"

O relato foi que editar um lançamento não salvava, obrigando a apagar e relançar. Levei três
diagnósticos para chegar ao certo, e os dois primeiros foram erro de medição meu.

**Primeiro erro: concluí que nada atualizava.** Testei no servidor de desenvolvimento,
esperando 3,5 segundos. Lá a ação leva mais de 5, porque compila no meio. Medi em produção
depois: 1,4 segundo. O que eu tinha "descoberto" era a lentidão do meu ambiente.

Cheguei a mudar `ROTAS_DADOS` para incluir o padrão da rota dinâmica, convencido de que
`revalidatePath` não alcançava `/projetos/[slug]`. A documentação do Next de fato exige o
padrão para segmentos dinâmicos, então a mudança não é errada; só não era a causa, e a
produção já funcionava sem ela.

**Segundo erro: concluí que "a data não salva".** Testei campo a campo, e a data parecia
voltar ao valor antigo. Estava lendo **outra linha**: a tabela ordena por data, então ao
mudar a data a linha muda de lugar, e o "primeiro botão de editar" passa a ser de outro
lançamento. Refazendo o teste com a linha identificada por uma marca única, a data salvava.

**O que era, de verdade.** Perguntei o que ele tinha visto, e a resposta foi "salvei e nada
ocorreu". Isso apontou para o lugar certo: `envolver` dispara `router.refresh()` e **retorna
sem esperar**, então o formulário fechava assim que o banco respondia e a tabela só mudava
depois. Entre os dois momentos, o diálogo sai da frente e a tela atrás está igual.

A gravação sempre esteve correta. O defeito era de retorno: nenhum sinal de que estava
salvando, e o formulário saindo da frente antes de a tela mudar.

### O que fica

**Medir no ambiente errado é o mesmo que não medir.** O servidor de desenvolvimento compila
sob demanda, e qualquer conclusão de tempo tirada dali não vale para produção.

**Identificar a linha antes de comparar.** Num teste sobre lista ordenada, mexer no campo da
ordenação move a linha; "o primeiro item" depois da mudança não é o mesmo de antes. O teste
que valeu foi o que marcou a linha com um texto único e a procurou por ele.

**Perguntar o que a pessoa viu vale mais do que reproduzir por conta própria.** Duas
tentativas minhas produziram diagnósticos errados. A frase "salvei e nada ocorreu" apontou o
lugar certo em um minuto, porque descreve o sintoma sem teorizar sobre a causa.

---

## Marco 46: Volume vira medição, como os pontos

O pedido foi direto: lançar só o total de volume e o sistema mostrar a diferença para o
registro anterior. É reconhecer que volume tem a mesma natureza dos pontos, e a natureza
estava modelada errada desde o começo.

**Volume era fluxo e é foto.** A corretora mostra um acumulado que só cresce, e o sistema
pedia o incremento. Isso obriga a pessoa a subtrair de cabeça um número que a plataforma já
entrega pronto, e tem um modo de falhar que não avisa: um incremento esquecido some do total
sem deixar rastro, e não existe como conferir contra a tela de onde o dado veio.

A distinção fluxo × foto é a fundadora do projeto: foi o erro da planilha, onde depósito e
saldo dividiam a mesma coluna e o somatório saía errado. `points_snapshots` já aplicava isso
para pontos. Volume ficou de fora por três anos de decisão, e o pedido apenas apontou o que
já estava inconsistente.

### A conversão dos dados

`volume_snapshots` espelha `points_snapshots`, e os 30 lançamentos existentes viraram 24
medições em 21 pares. A conversão soma o acumulado por par em ordem de data, então o total de
cada projeto continua idêntico.

Dois detalhes que o script precisou tratar:

- **Mais de um lançamento no mesmo dia** vira uma medição só, com o acumulado do fim do dia.
  A tabela aceita uma por par por dia, e o acumulado da noite é o que a plataforma teria
  mostrado. Foi o que reduziu 30 para 24.
- **Os lançamentos convertidos são apagados.** Manter os dois gravaria o mesmo fato em duas
  tabelas, e quem lesse depois não saberia qual vale.

O script confere **depois** de gravar, e não só antes: o acumulado final de cada par tem de
bater com a soma dos incrementos que existiam. Migração que não se confere é migração cujo
erro ninguém vai notar.

### O formulário mostra a conta antes de salvar

O campo pede o total, e embaixo aparece quanto isso representa desde a medição anterior. É
onde um total digitado errado se revela, porque um salto absurdo salta à vista ali, e não
depois de gravado.

Total menor que o anterior é **avisado, não recusado**. Acumulado não diminui, e o caso quase
sempre é ter digitado o valor do período no lugar do total. Recusar, porém, impediria
corrigir uma medição anterior que estava errada, e o aviso já resolve o caso comum sem fechar
a porta do caso legítimo.

### Uma nota sobre os testes

Três asserções minhas falharam durante a verificação, e as três estavam erradas, não o
código: eu esperava variação onde a conta tinha uma única medição, esperava um número que
mudara com a migração, e escrevi um teste que o compilador já garantia. O último virou
comentário: que `volume_traded` saiu do formulário quem prova é o tipo, e uma comparação com
ele nem passa no typecheck. **Teste que duplica o que o compilador garante não protege de
nada e custa manutenção.**

---

## Marco 47: A data parada, e os lançamentos que não podiam ser corrigidos

Três pedidos numa mensagem só, e o terceiro trouxe o defeito mais grave: "ao fazer alguns
lançamentos hoje, saiu com a data errada, no caso com a data de ontem".

### A conta que confirmou o sintoma antes de qualquer palpite

A primeira coisa foi perguntar ao banco, e não ao código. Uma consulta procurando registros
gravados exatamente um dia depois da data que declaram achou oito, todos do mesmo dia:

```
volume     evento 2026-09-01  gravado 2026-09-02 17:04
transacao  evento 2026-09-01  gravado 2026-09-02 16:37
pontos     evento 2026-09-01  gravado 2026-09-02 16:36
...
```

Oito lançamentos numa tarde, todos com a data anterior, e nenhum outro caso em toda a base.
Isso já descartava fuso do servidor (que erraria sempre) e erro de digitação (que não erra
oito vezes seguidas na mesma direção).

### A causa: "durante a sessão" durava mais que um dia

`criarRelogio`, em `lib/local-store.ts`, calculava a data **uma vez** e a guardava. O
comentário dizia, com todas as letras, que o valor "fica estável durante a sessão", e a
intenção era boa: evitar recalcular a cada render.

O que ninguém pesou é quanto dura a sessão de quem usa isto todo dia. O provider vive no
layout raiz, sobrevive a toda navegação e a todo `router.refresh()`, e só é remontado num
recarregamento de página inteira. A aba fica aberta, a meia-noite passa, e o formulário
continua oferecendo ontem, **preenchido e plausível**. Nada na tela sugere conferir.

Duas mudanças:

- `getSnapshot` calcula na hora. Devolver uma string nova a cada chamada é seguro: o React
  compara por valor, e duas strings iguais são a mesma coisa para `Object.is`.
- `subscribe` avisa o React quando o dia muda, para uma tela parada se corrigir sozinha.

A conferência é por intervalo de um minuto, e **não** por um `setTimeout` até a meia-noite.
Navegador em segundo plano estrangula temporizadores longos e aparelho que dorme não os
executa: o alarme da meia-noite chegaria tarde ou nunca. `focus` e `visibilitychange` cobrem
quem volta para a aba depois de horas.

O fuso do navegador passou a ser o mesmo do servidor, São Paulo, em `dataDeHoje`. Antes eram
duas contas: o servidor formatava em São Paulo e o navegador usava o fuso do aparelho. Elas
coincidem no caso comum e divergem justamente na virada do dia, que é o único momento em que
a resposta importa.

### O teste mede a virada, e não o valor

Um relógio que acerta a data de hoje e nunca mais muda passaria em qualquer teste que só
olhasse uma leitura. Por isso os sete testes de `tests/relogio.test.ts` medem a mudança:
avisa na virada, avisa uma vez só, confere ao voltar para a aba, e desfaz o que criou ao
cancelar a inscrição.

Uma asserção minha falhou por culpa do teste, não do código: o relógio de mentira começava
às 23h59, e `advanceTimersByTime` também move o relógio, então os próprios minutos que o
teste adiantava viravam o dia. Passou a começar às 16h, que é a hora em que os oito
lançamentos aconteceram.

### Editar o que só dava para apagar

Volume, pontos, progresso de meta e recebimento só tinham criar e excluir. Em volume e
pontos isso não é um detalhe de conveniência: **apagar a medição do meio de uma série muda o
ganho do período seguinte**, que passa a ser medido contra a medição anterior a ela. Um
número que ninguém tocou muda de valor. Corrigir no lugar mantém a série.

As quatro ações seguem as regras que já valiam: `userId` da sessão, `UPDATE` filtrado por
dono, e o progresso de meta chegando ao dono por `goals`, porque `goal_entries` não tem
`user_id`.

O que a conta pode mudar e o projeto não: trocar a conta corrige o engano mais comum, e
trocar o projeto moveria dois totais de uma vez.

**A armadilha do UPDATE.** No recebimento, `undefined` num campo do `set()` do Drizzle
significa "não altere esta coluna", enquanto num `insert()` significa "use o padrão". Copiar
a linha do registro para a edição deixaria a quantidade antiga viva ao lado do total novo,
depois de trocar de modo. O `?? null` é explícito por isso, com comentário, e o teste em
`mutations` cobre as duas direções da troca.

### O backup que não cobria uma tabela

`npm run backup -- --producao` roda antes de qualquer mudança que afete dados, e desta vez o
relatório dele denunciou outra coisa: `volume_snapshots` não estava na lista. A tabela foi
criada no Marco 46 e nunca entrou em `scripts/_tabelas.ts`. O backup rodava, dizia quantas
linhas salvara, e as 26 medições de volume não estavam em nenhuma delas.

**Backup incompleto é pior que backup nenhum**, porque quem o rodou acha que está protegido.

O conserto óbvio é uma linha. O conserto que importa é `tests/backup-cobre-o-schema.test.ts`,
que compara a lista com as tabelas declaradas no schema e quebra quando falta uma. Um
comentário no arquivo da lista não teria evitado: quem cria tabela nova mexe em
`db/schema.ts` e não tem motivo para abrir os scripts. É a mesma lição do primeiro item do
catálogo de erros, prevenção que depende de alguém ler não existe.

`login_attempts` fica de fora de propósito, e o motivo está escrito em `FORA_DO_BACKUP`:
restaurá-la reimporia um bloqueio de login já vencido, que é o contrário do que se quer num
dia de desastre. A lista de exclusões existe para o teste distinguir ausência decidida de
esquecimento.

Antes de dar o teste por bom, reinstalei o defeito: tirei `volume_snapshots` da lista e
conferi que ele quebrava. Teste de guarda que nunca foi visto falhando é teste de fé.

### Dezoito zeros

`numeric(36, 18)` devolve `3078.000000000000000000`, e era assim que a quantidade de token
aparecia na tabela de recebimentos: um número certo com cara de erro. No campo de edição
ficaria pior, porque corrigir começaria por apagar dezoito zeros.

`semZerosDeSobra` corta só o que está à direita da vírgula. O atalho perigoso seria
`replace(/0+$/, "")`, que transformaria 1200 em 12: tem teste para isso.


---

## Marco 48: Catálogo de projetos da comunidade

O pedido veio de um amigo dev que viu a tabela de airdrops que o Artur mantém numa
comunidade: "dava para aparecer isso para todo mundo?". A conversa girou em torno de
uma pergunta que decidiu o desenho inteiro antes de qualquer linha de código: **quem
publica lê a linha de quem farma, ou copia dela?**

### Por que não ler direto

A primeira tentação era simples: marcar um projeto como "global" e deixar a tela da
comunidade consultar a própria linha de `projects`. Foi descartada olhando para o que
essa tabela já guarda: `notes` (anotação pessoal), `priority`, `status`. Marcar
"global" não filtra esses campos, só decide não mostrá-los agora, e "não mostrar
agora" é exatamente o tipo de regra que quebra na primeira coluna nova. O projeto já
tinha essa lição escrita, de um caso anterior: **campo escondido não é campo
filtrado**. Valor que não pode ser visto não pode sair da consulta, porque acaba no
HTML de qualquer forma.

Isso já estava modelado em ARCHITECTURE §13, desde antes deste marco, como "cópia, não
vínculo": publicar copia os campos editoriais (nome, categoria, rede, links, TGE
previsto, resumo) para uma tabela própria do catálogo, independente da linha de
origem. Nenhuma consulta da comunidade toca `projects`. Depois de copiado, editar o
projeto original não muda o card, e editar o card não muda o projeto: sincronizar foi
considerado e descartado, não adiado, porque manter as duas cópias iguais custaria uma
segunda regra de negócio só para isso.

### O botão em vez da tela de administração

O plano original prendia a curadoria numa tela própria, onde quem administra
cadastraria a entrada do catálogo do zero. Na conversa, saiu diferente: um botão no
próprio projeto que já existe. "Destacar para a comunidade" copia os campos ali mesmo,
sem digitar de novo o que já está cadastrado. Publicar de novo (ou depois de remover)
usa a mesma linha, achada por `source_project_id`: evita duas entradas para o mesmo
projeto e mantém o id estável para quem já adotou.

### Quem vê o quê

Ver o catálogo não precisa de nada além de sessão: chegar até aqui já exige conta
aprovada, porque o login recusa quem não está. Publicar é só para quem administra, e a
guarda que vale é a do servidor (`exigirAdministrador`), não o botão escondido na
tela: esconder nunca é a proteção real (§9.4).

Adotar copia os campos para um projeto novo, inteiramente de quem adotou. A partir
daí ele é indistinguível de um criado à mão. `adopted_from_id` fica gravado só para
duas coisas: não sugerir a mesma entrada de novo, e o `unique(user_id,
adopted_from_id)` do banco impedir adotar duas vezes.

Um efeito colateral do design que vale registrar: quem publica sempre vê o próprio
card como colidindo por nome, porque o projeto de origem continua na conta dele com
aquele nome. O botão de adicionar fica desabilitado com o aviso, o que é correto, só
não é intuitivo à primeira vista.

### A referência circular que o backup não resolvia sozinho

`catalog_projects.source_project_id` aponta para `projects`, e `projects.
adopted_from_id` aponta de volta para `catalog_projects`. Nenhuma ordem de inserção
numa restauração resolve os dois sentidos ao mesmo tempo: qualquer ordem deixa uma
linha referenciando outra que ainda não existe.

A prova não foi de bancada: semeei um projeto adotado de verdade em desenvolvimento,
fiz o backup, restaurei por cima do mesmo banco, e vi o restore falhar antes do
conserto. O conserto é uma segunda passada, `scripts/_restaurar-logica.ts`: a coluna
que aponta para a frente entra `null` na inserção normal e é corrigida depois que toda
tabela já existe. Extraída num módulo sem efeito nenhum, pelo mesmo motivo de
`_tabelas.ts`: importar `restaurar.ts` para testar a lógica executaria a
restauração, porque ele chama `main()` no nível do módulo.

Entra no catálogo de erros como item novo: referência circular entre duas tabelas
quebra qualquer ordem única de restauração, e só aparece no dia em que o backup
precisa ser usado de verdade.

### O que fica

`catalog_projects` é tabela nova, com `source_project_id` único (um projeto só pode
estar destacado uma vez) e `published_at` nulo como único estado de "fora do
catálogo": não existe um segundo estado de rascunho, porque aqui a entrada nasce
junto do clique em publicar.


---

## Estado atual

| | |
|---|---|
| Telas | Visão geral, tarefas, projetos (com catálogo da comunidade), aba do projeto, contas, histórico |
| Entrada | Login, cadastro, recuperação e espera por aprovação, com credencial verificada |
| Administração | Fila de aprovação, membros com acesso e histórico de recusas |
| Pontos | Programa por projeto, medições por conta e evolução entre medições |
| Saldo | Livro-razão: soma dos lançamentos, aporte em token pelo valor em dólar lançado |
| CRUD | Completo no banco: todo tipo de lançamento pode ser editado, e a exclusão desce em cascata |
| Testes | 319, cobrindo aritmética monetária e de pontos, agregação financeira, seletores, mutações, perfil, alvo de tarefas, limite de login, tradução de erro do banco, independência entre metas, detecção de saldo impossível, virada do dia no relógio da tela, cobertura do backup sobre o schema, catálogo da comunidade e restauração com referência circular |
| Verificação | `npm test`, `npm run check`, `npm run lint` e `npm run build`, rodando sozinhos no GitHub Actions a cada push |
| Backend | Postgres no Neon, 18 tabelas, escrita por Server Actions |
| Sessão | Auth.js com e-mail e senha; cada conta vê só os próprios dados |
| Segurança | Auditada antes da divulgação: limite de tentativas, cabeçalhos e sem oráculo de e-mail cadastrado no login |
| Senha | Recuperação por fila de administração, com troca obrigatória no primeiro acesso |
| Produção | Vercel, com banco Neon e segredo de sessão próprio |
| Demonstração | Conta pública com nome e senha travados, dados fictícios |

## Marco 49: Cotação sai do sistema

A conversa começou pedindo o oposto do que terminou acontecendo: deixar mais fácil
informar a cotação, com um campo dentro do próprio formulário de lançamento em vez de
uma aba separada. No meio da explicação de como isso funcionaria, veio a resposta:
"o que já tem hoje faz isso que eu queria" — o formulário de depósito já pede o valor
em dólar e, quando o aporte é em token, já mostra o preço de entrada calculado ali
mesmo. A cotação manual, separada, não estava resolvendo nada que o lançamento não
resolvesse sozinho. Pedido virou: tira a aba de cotação do sistema.

Antes de tirar, a pergunta que importava: tirar a aba, ou tirar o conceito? Cotação não
era só uma tela de entrada, era a única fonte que revalorizava a posição em token pelo
preço de mercado em vez do preço pago. Só remover o link do menu deixaria o preço
antigo congelado, sem forma de atualizar. A resposta foi tirar por completo: tabela,
formulário, e a revalorização que dependia dela.

### `exposureForPair` sempre devolvia o valor lançado, e ninguém tinha visto

A parte que só apareceu ao mexer no código: sem preço nenhum informado, a função de
exposição já caía sempre no mesmo ramo — `valorAtualToken = investedUsd` — e a conta
`emDolar + valorAtualToken` sempre voltava a ser exatamente `totalUsd`, o valor lançado.
Ou seja: tirar a cotação não troca a fórmula da exposição, **revela** que ela já era a
soma simples do livro-razão o tempo todo, só embrulhada numa revalorização que, sem
preço, nunca mudava nada. `tokenPositionsByPair` para cálculo de exposição, `priceMap`,
`PairExposure` e `semCotacao` saíram inteiros: não sobrava nenhum caminho que os
usasse. `tokenPositionsByPair` em si ficou, porque o preço médio de entrada mostrado no
card do projeto ainda depende dele.

### O teste que precisou inverter a própria afirmação

Um teste de `mutations.test.ts` corrigia o valor em dólar de um depósito em SOL e
afirmava que a exposição **não mudava** — prova, na época, de que o preço de mercado
mandava mais que o valor lançado. Depois da remoção, o mesmo cenário passou a exigir o
oposto: corrigir o valor lançado agora move a exposição na mesma medida, porque não há
mais nada revalorizando por cima. Não foi um teste quebrado por engano; foi o teste
descrevendo corretamente a regra nova, e a asserção precisou virar de cabeça para
baixo para continuar certa.

### O que ficou, e o que saiu

Ficou o preço de entrada (`precoMedioUsd`), derivado do próprio lançamento e mostrado
tanto no formulário quanto no card do projeto: não depende de entrada manual separada.
Saiu a tabela `token_prices` (migração `0011`, com backup antes de aplicar em
produção: a única linha existente, um preço de SOL, não sobreviveu), a tela e o
formulário de cotação, o aviso de "token sem cotação" no painel e na aba do projeto, e
os campos `valorAtualUsd`/`precoUsd`/`valorizacao`/`valorizacaoPercent` da posição em
token. ARCHITECTURE §14.9-B e §14.12 registram a regra atual e a decisão.

### Pendências conhecidas

- Categorias das fixtures são um palpite e precisam de conferência.
- Sem alternância entre tema claro e escuro: o tema claro está escrito e funcional, falta
  o controle.
- O vínculo projeto×conta só nasce no primeiro lançamento. Funciona, mas é implícito:
  criar o vínculo junto com o projeto tornaria a regra mais previsível.
- Falta separar o ambiente de preview da Vercel: hoje ele não tem variáveis próprias.

## Marco 50: Lançar com IA

O pedido: escrever "depositei $100 na Lighter conta X para fazer estratégia de DN" e ter
o lançamento pronto, como se tivesse sido digitado no formulário. Com um modelo de custo
quase zero, de preferência um dos chineses.

### A IA sugere, não grava

A decisão que mais pesou veio antes do código. A IA poderia gravar direto, e o
lançamento sairia com um clique a menos. Mas este é um livro-razão: um campo errado em
silêncio (conta trocada, data de outro mês) distorce o resultado, o gráfico e o ROI dali
em diante, e ninguém percebe até a conta não fechar. O mesmo mês tinha mostrado o custo
disso na prática, com uma perda lançada com data errada que ficou meses fora do gráfico.

Então a frase abre o **mesmo** `NovoLancamento` de sempre, preenchido, com o título
"Confira o lançamento". O salvar é a Server Action e o `lancamentoSchema` que já
existiam. Um formulário paralelo "da IA" teria a própria validação e envelheceria
separado do original na primeira mudança de campo.

### O provedor é configuração, não código

DeepSeek pelo custo, mas chamado pelo formato de API da OpenAI, que quase todos os
provedores aceitam. `IA_API_KEY`, `IA_BASE_URL` e `IA_MODELO` trocam DeepSeek por Qwen
ou outro sem tocar no código. Sem SDK: um `fetch` com prazo de 20 segundos, porque sem
prazo uma API lenta prende a requisição até a plataforma derrubá-la, e a pessoa fica
olhando um botão girando. A chave é opcional na validação de ambiente: sem ela o sistema
sobe normal, e só esse recurso responde que não está configurado.

### Nada que a IA devolve é aceito por ter vindo dela

`lib/interpretar-lancamento.ts` é puro: monta o pedido e confere a resposta, e por isso
é testado sem rede. A conferência existe porque cada saída plausível da IA tinha um
jeito de virar dado errado sem aviso:

- **Projetos e contas viajam como apelidos** (`P1`, `C2`), não como uuid. Modelo
  copiando 36 caracteres erra um dígito de vez em quando, e o provedor não precisa
  conhecer identificador interno nenhum. Também não recebe endereço de carteira nem
  e-mail: só os nomes que a pessoa já usa, e a tela diz isso embaixo do campo.
- **Conta fora do projeto é descartada.** O select de conta só oferece as vinculadas ao
  projeto (`contasDisponiveisNoProjeto`, a mesma regra do formulário). Uma conta que não
  está entre as opções apareceria como outra, a primeira da lista, sem ninguém notar.
- **Campo em branco avisa.** Pelo mesmo motivo: select sem valor mostra a primeira opção,
  e ela pareceria escolha da IA. Projeto, conta e tipo que ficaram sem resposta viram um
  aviso no topo do formulário ("A frase não disse a conta: escolha qual").
- **Valor com duas casas, sempre.** O leitor de valores lê "1.234" como milhar, então um
  número com três decimais viraria outro número. O sinal só fica onde o formulário pede
  que a pessoa o digite (trade e ajuste).
- **Data impossível ou no futuro fica em branco.** "2026-02-30" passa numa regex.

O teste que mais importa não é de nenhuma dessas regras isoladas: é o que pega a
sugestão e passa pelo `lancamentoSchema` real. É o elo entre a IA e o formulário, e é
onde uma divergência de formato só apareceria na hora de salvar.

### Dois limites, e não um

A conta de demonstração é pública e cada pedido custa na chave do dono. A tabela
`ia_usos` guarda só quem e quando (nunca o texto), e a Server Action recusa acima de 30
pedidos por pessoa em 24 horas **e** acima de 300 no total. Só o limite por pessoa
deixaria várias contas, cada uma abaixo do teto, somarem sem limite. O pedido é contado
antes da chamada: um erro em laço também custa. A tabela fica fora do backup, como
`login_attempts`: perdê-la só zera a contagem do dia.

### O diálogo que mudava o estado do pai durante a renderização

O `Formulario` fecha depois de salvar com um ajuste durante a renderização, que é o
padrão do React para reagir a mudança de valor. A primeira versão deixava quem criou o
diálogo controlar o aberto/fechado, e aí o ajuste passava a mudar o estado **do pai**
durante a renderização do filho, que o React recusa com aviso. A troca: o diálogo nasce
aberto (`abertoAoMontar`) e continua dono do próprio estado. Uma sugestão nova remonta o
formulário pela `key`, o que de quebra garante que os campos leem os valores novos.

### Como foi verificado

Sem gastar chave: um servidor falso no formato da OpenAI, local, respondendo a partir do
próprio pedido. O fluxo inteiro rodou num Chrome de verdade contra a conta demo: frase
completa preenchendo os seis campos e salvando, frase vaga abrindo com aviso em vez de
inventar projeto.

### No ar, e as duas primeiras frases de verdade

**O provedor mudou para o Gemini, no plano gratuito.** DeepSeek não tem plano gratuito, e a
troca foi só de configuração, que era o motivo de o provedor ser variável de ambiente.
O `gemini-2.5-flash` já não é liberado para contas novas; ficaram os `flash-lite`.

**A primeira frase real tinha dois lançamentos**: "retirei $70 da Lighter conta edge e
depositei os $70 na Variational na conta chrome". O prompt pedia um, o modelo devolveu
uma lista, e a conferência, que esperava um objeto, respondeu "não consegui entender".
A resposta estava certa; o formato é que não estava previsto. Agora o pedido é uma lista
(`{"lancamentos": [...]}`, até 5), a conferência aceita também a lista solta e o objeto
solto, e a tela abre um formulário depois do outro ("1 de 2", "2 de 2"). Fechar um,
salvando ou cancelando, abre o próximo. O aviso de que fechou sai num efeito: o
`Formulario` fecha durante a renderização, e avisar o pai ali seria o mesmo erro de
estado já corrigido antes.

Na mesma resposta, o modelo devolveu os **nomes** ("Lighter", "edge") no lugar dos
apelidos pedidos. A conferência passou a aceitar o nome exato também, sem diferenciar
maiúscula. Exato e não aproximado: aproximar seria adivinhar de novo o que a IA já
deveria ter resolvido, com cara de certeza na tela.

**O tempo de resposta do plano gratuito não existe.** Medido com a mesma frase: 2, 10,
14, 20 e 58 segundos, e um "alta demanda" (503) depois de 51. Esperar mais pelo modelo
travado quase nunca adiantou; trocar de modelo adiantou, porque o pico pega um de cada
vez. A chamada ficou com dois prazos: 20 segundos no modelo principal
(`gemini-3.5-flash-lite`, o mais rápido nas medições) e o que sobrar de 45 no reserva
(`IA_MODELO_RESERVA`). Erro de rede, prazo da tentativa e 5xx passam para o reserva;
cota (429) e chave recusada não, porque dariam o mesmo erro. A tela diz que pode levar
até meio minuto, em vez de deixar um botão girando sem explicação.

**Dois modelos em sequência não bastaram.** No dia seguinte, a frase "retirei $70 da
Lighter na conta chrome e depositei na Variational na mesma conta" recebeu 503 de alta
demanda do principal **e** do reserva, e a pessoa viu o genérico "não foi possível falar
com a IA". Medido logo depois, ao mesmo tempo: quatro de sete modelos travados ou
sobrecarregados, e um respondendo em 6 segundos. Esperar 20 segundos por um travado para
só então tentar o outro gastava o prazo no modelo errado.

A chamada virou corrida: os modelos configurados são consultados **ao mesmo tempo**, e
vence a primeira resposta **utilizável**. O "utilizável" importa: o modelo que devolve
texto solto (os Gemma devolvem o raciocínio em vez de JSON) não pode vencer e cancelar a
resposta boa que chegaria logo depois, então cada tentativa só resolve depois de passar
pela conferência. Se todos falharem por motivo passageiro, uma segunda rodada depois de 2
segundos, só com esses. Cota (429), chave recusada e modelo que não existe mais não se
repetem.

A falha também ganhou nome na tela. "A IA gratuita do Google está sobrecarregada agora"
diz o que aconteceu e o que fazer; o genérico parecia defeito do app.

A lógica saiu da Server Action para `lib/perguntar-ia.ts`, com o `fetch` recebido de
fora, para ser testada sem rede: dez cenários simulando um modelo sobrecarregado, um
travado, um que responde lixo antes do outro responder certo, duas rodadas, prazo
estourado. Com o Gemini real, a mesma frase passou de 30 segundos (ou erro) para 4 a 6.

**Um segundo provedor.** A corrida entre dois modelos do Google não protege contra o
Google inteiro sobrecarregado. Entrou o OpenRouter, também no gratuito, com endereço e
chave próprios (`IA2_*`): cada alvo da corrida agora é um par modelo e provedor. Dos 15
modelos gratuitos de lá, três acertaram a frase de duas operações; o Nemotron 3 Super, da
NVIDIA, foi o único que acertou também as outras duas frases de teste (perda com taxa de
gás na mesma frase, saque em token com valor aproximado). Verificado isolado: com a chave
do Google propositalmente inválida, o OpenRouter respondeu sozinho em 7 segundos.

### Quatro formulários, não um

A pergunta "funciona com pontos também?" foi respondida testando antes de responder. Três
frases fora do lançamento, com os modelos reais: pontos e volume abriam o formulário de
lançamento com avisos (inútil, mas honesto), e "caiu o airdrop da Solstice, 3000 SLX a
0,12" virou **rendimento de $360, sem aviso nenhum**. Esse era o perigoso: salvo, o valor
entraria no resultado sem passar pelo registro de recebimento, ficaria fora do cartão de
airdrops ganhos e fora das bolinhas do gráfico.

A sugestão virou uma união discriminada por `formulario` (lançamento, pontos, volume,
recebimento), e a fila da tela abre o componente de cada tipo, os mesmos do registro manual,
que ganharam a mesma entrada "aberto pela IA" do lançamento. Três regras novas na
conferência, todas vindas de regra que o formulário já tinha:

- **Total, não incremento.** Os formulários de pontos e volume pedem o acumulado que a
  plataforma mostra, e quem diz "fiz 20 mil hoje" deu o incremento. O modelo marca qual é
  qual, e o sistema soma à última medição daquela conta, avisando a base. A soma não é do
  modelo: ele não conhece as medições, e aritmética de modelo não é coisa em que se confie.
- **Pontos exigem programa**, como o select do formulário exige.
- **Recebimento nos dois modos do formulário**, com o preço calculado quando a frase dá
  quantidade e total.

Um detalhe do leitor de pontos reapareceu: "1500.125" seria lido como um milhão e
quinhentos mil, pela mesma regra de três dígitos do leitor de dinheiro. Pontos saem com
quatro casas quando teriam três.

## Marco 51: Comunidade, começando pelas lives

O pedido: o site deixar de ser só gerenciador de airdrops e passar a ter novidades do dia,
calendário das lives da comunidade e dados macro. Antes de desenhar, quatro perguntas, porque
cada resposta mudava a arquitetura: quem escreve as novidades, de onde vêm as datas das
lives, de onde vêm os dados macro e onde isso aparece. Ficou: lives cadastradas por quem
administra; dados macro vindos do EcoBot, que já busca o Investing.com numa VM (o Investing
bloqueia acesso comum, e o bot precisou de uma biblioteca de imitação de navegador para
passar, o que a Vercel não reproduziria); novidades selecionadas pela IA e aprovadas por
quem administra, depois publicadas sozinhas; tudo numa aba nova.

A primeira etapa é a que não depende de nada externo: a agenda de lives. Três decisões:

- **Fora do Dataset.** O Dataset é a carteira de cada um, recarregada a cada navegação.
  Lives são da comunidade e têm consulta própria, lida só onde aparecem.
- **Semanal calculada, não materializada.** Uma linha por live, e as datas saem na leitura,
  como as tarefas recorrentes.
- **Horário de Brasília com deslocamento fixo.** Sem horário de verão desde 2019. Os
  testes cobrem o caso que quebraria primeiro: 22:30 em Brasília já é o dia seguinte em
  UTC, e a ida e volta precisa devolver o dia certo para o formulário de edição.

### O teste que acusou um defeito que não existia, e o que existia

O primeiro teste no navegador disse que editar e excluir não atualizavam a lista. O banco
mostrava as duas operações feitas: o teste lia a lista 500 ms depois de fechar o diálogo, e
a ação levava dois segundos no banco de desenvolvimento. Esperando o resultado aparecer em
vez de um intervalo fixo, tudo passava.

Mas a medição mostrou o defeito real: o diálogo fechava e a lista só mudava 1,3 s depois,
o "fechou e não mudou nada" que o sistema já tinha resolvido nos outros formulários. As
ações das lives chamavam a Server Action direto, sem passar pelo provider, que é quem
segura o diálogo até a tela receber o dado. Passando por ele, criar e editar aparecem no
mesmo instante em que o diálogo fecha.

### As áreas não se misturam

A primeira versão punha um aviso da próxima live na Visão geral. A correção veio logo: a
Visão geral é da área de airdrops, e as áreas não devem se comunicar, porque o plano é
subdividir o site depois (airdrops, trade e o que vier). O aviso saiu, a Visão geral voltou
a ser idêntica à de antes, e o menu ganhou grupos com título. A página de lives foi para
`/comunidade/lives`, para que as próximas (agenda, alertas) entrem como irmãs dela, sob o
mesmo prefixo, cada uma com seu item no grupo.

### A senha de teste, e o backup que travou

A senha da conta de demonstração virou `teste@1234`, nos dois bancos e no README, a pedido
de quem mais esquecia a anterior. No caminho, o backup de produção falhou: a lista de
tabelas já tinha `lives`, que em produção ainda não existia, e o script abortava inteiro.
Era um backup inutilizado exatamente no intervalo entre o commit de uma tabela e a migração,
que é quando a regra manda fazer backup. Agora tabela ausente é pulada com aviso e
registrada no próprio arquivo (`tabelasAusentes`).

O mesmo episódio teve um erro meu: o backup estava encadeado com `| tail -3 &&` antes da
troca de senha em produção, e o `&&` olhou o código de saída do `tail`, não o do backup. A
troca de senha rodou sem backup. Era pequena e reversível, e o backup foi refeito logo em
seguida, mas a regra virou item do catálogo de erros: passo que protege outro roda sozinho.

### De agenda para calendário

A referência veio em imagem: a grade de março de outra comunidade, de domingo a sábado,
cada dia com "19h – apresentador – tema" e um evento especial destacado. A lista de
"próximas lives" virou um calendário mensal, e a imagem mostrou três coisas que o cadastro
não cobria: apresentador separado do tema, lives **quinzenais** (dias 2, 16 e 30) e o
destaque. A grade de março inteira virou caso de teste, e o calendário renderizado bateu
com a imagem dia a dia.

Renderizar outubro mostrou o que a imagem não mostrava: as recorrentes cadastradas em março
continuavam em todos os meses seguintes, porque "toda semana" não tinha fim. Como a
programação é montada mês a mês, entrou "repetir até", opcional e inclusivo.

Como a tabela ainda não tinha ido para produção, os campos novos entraram na própria
migração `0013`, refeita duas vezes no banco de desenvolvimento (tabela, tipo e o registro
da migração removidos antes de gerar de novo), em vez de empilhar migrações de correção
sobre uma tabela que nunca existiu em produção.

Dois detalhes de texto: `capitalize` do CSS sobe a inicial de cada palavra ("Março De
2026", "Segunda-Feira"), então a maiúscula passou a ser feita no código, só na primeira
letra. E o nome do apresentador, cortado com reticências na grade, passou a quebrar a linha,
como na versão impressa.

### "Registrar recebimento" virava rendimento

Relato de uso: um recebimento de airdrop lançado pela IA abria o formulário de lançamento.
Reproduzido com os modelos reais, quatro de cinco frases de recebimento funcionavam, e a que
falhava era justamente a escrita com o vocabulário do próprio app: "registrar recebimento
Solstice 75 dólares" voltava como rendimento. Para o modelo, "recebimento de 75 dólares" é
dinheiro que entrou; neste app, é o nome do registro de airdrop.

Duas camadas. As instruções passaram a dizer que "recebimento", "recebi tokens" e "claim"
são airdrop. E uma rede de segurança que não depende do modelo: a frase original vai na
conferência, e se ela fala em airdrop, recebimento ou claim, um item classificado como
rendimento ou ajuste abre como recebimento, com aviso. Só esses dois tipos são convertidos,
para que "caiu o airdrop e saquei 50" continue tendo uma retirada.

### Conta de administrador para testar

A conta de teste é membro, como deve ser numa conta com senha publicada, e por isso não dava
para testar as telas de administração sem a conta pessoal. `npm run admin:teste` cria
`admin@teste.local` com senha conhecida, e recusa produção sem opção de confirmar: lá, um
administrador com senha fácil veria o e-mail de todos os membros e decidiria quem entra.

### Vídeo tutorial no projeto

Campo novo `tutorial_url` no projeto, e um ícone do YouTube ao lado do nome que abre o
vídeo. Duas decisões pequenas. O ícone é um SVG próprio, porque a biblioteca de ícones
deixou de trazer marcas, e fica em cinza, não no vermelho do YouTube: aqui vermelho é
prejuízo, e um ícone vermelho ao lado do nome seria lido como alerta. E o campo não entra no
catálogo da comunidade nem é copiado na adoção: o tutorial é de quem cadastrou o projeto, e
levar para o catálogo é uma decisão de produto ainda não tomada.

### Links nos cards

Os links do projeto (site, vídeo, docs, X, Discord) passaram a aparecer no card da lista,
como ícones, só os preenchidos. O card já usava "link esticado" (o card inteiro leva ao
projeto sem ser um link por fora), então os ícones entram por cima dele com `z-10`, como os
botões de editar e excluir, e não há link dentro de link. Ficam em cinza até o mouse passar
pelo card: dezenas de cards com cinco ícones acesos disputariam atenção com o status e as
tarefas atrasadas.

No caminho, a regra "só `http(s)` vira link" já estava escrita em dois lugares e iria para
um terceiro. Virou `urlExterna` (`lib/links.ts`), aplicada onde os links do projeto são
montados (`linksDoProjeto`, que também estava duplicado entre a lista e a página do
projeto), de modo que nenhum endereço inseguro chega à tela por nenhum caminho.

### Projeto sem conta vinculada

Todo projeto precisa de pelo menos uma conta, e até aqui o vínculo só nascia no primeiro
lançamento: um projeto recém-cadastrado ficava sem conta, e as telas dele vazias sem dizer
por quê. Agora há um aviso em âmbar (algo faltando, não prejuízo), compacto no card, na
mesma altura do "Resultado" para não desalinhar a grade, e completo no topo da página do
projeto, com o botão de vincular ali mesmo. Sem nenhuma conta cadastrada, o botão vira
"Cadastrar uma conta", porque o formulário de vínculo não teria o que oferecer. Os dados
de exemplo ganharam um projeto sem conta (Lumen Restake), que é o caso que o aviso existe
para mostrar. Impedir o cadastro de projeto sem conta, pedindo a conta já no formulário de
criação, continua no roadmap.

## Marco 52: Área Trade

O pedido: uma área de trade em que o professor manda o print da operação e uma LLM, como a
do lançamento por frase, interpreta e publica o sinal com entrada, stop e direção, avisando
no site com um sininho e no Discord. As decisões dele, antes de qualquer código: aviso no
site e no Discord; o professor ganha permissão depois (por enquanto publica quem
administra); o print não é guardado, só a operação montada, em card, que depois vai servir
para acompanhar PnL; aviso legal fica para depois.

Junto veio a seta para recolher os grupos do menu, guardada no navegador de cada pessoa
(`useSyncExternalStore`, para não divergir na hidratação), mostrando a página atual mesmo
com o grupo recolhido.

### A conferência que o print exige

Um stop lido errado vira prejuízo de quem seguir o sinal, então a coerência entre direção
e preços é regra do schema, não só da tela: numa compra, stop abaixo da entrada e alvos
acima, e com zona de entrada o stop é comparado à ponta mais desfavorável. O formulário
mostra como cada preço foi entendido e o risco/retorno de cada alvo enquanto se digita;
um risco/retorno absurdo é o jeito mais rápido de ver um número trocado.

### "64.200"

Os prints de teste foram gerados no padrão brasileiro, e foi isso que salvou. "64.200" é 64
mil, mas o leitor de preço trata um ponto sozinho como decimal (em cripto, "0.123" é muito
mais comum que milhar com ponto). Lidos como texto, os preços do print virariam 64,2, 63,45,
65,8: todos mil vezes menores, e por isso **coerentes entre si**. Nenhuma conferência
reclamaria. A correção foi na origem: os preços são pedidos ao modelo como número JSON, que
não tem separador de milhar, e o modelo, que vê o gráfico, decide a escala. Na digitação à
mão, o campo avisa quando a forma é ambígua. Virou item do catálogo de erros: erro de escala
proporcional passa por qualquer conferência que só compara os números entre si.

### O que a disputa entre modelos precisou mudar

A disputa do §18 tinha a conferência do lançamento embutida. Ficou genérica (recebe a função
que decide se a resposta serve), e as mensagens passaram a aceitar imagem. Só os Gemini
entram na leitura de print: o modelo do OpenRouter é só texto. O limite de uso da IA, que
estava dentro da ação de lançamento, virou um só para os dois usos, porque é a mesma chave
pagando. Os dois prints de teste (long de BTC, short de ETH com zona) foram lidos certos em
4 a 6 segundos.

### Discord sem presumir

O sinal é publicado no site mesmo se o Discord falhar, mas a falha não é presumida como
sucesso: `?wait=true` faz o Discord só responder depois de publicar, e `discord_enviado_em`
só é gravado com essa confirmação. Testado com um webhook inexistente: o sinal saiu no site,
o card avisou "não enviado" e o reenvio explicou o motivo. A observação é texto livre, então
as menções vão desligadas: um "@everyone" escrito nela aparece como texto.

### Um detalhe do driver

Os alvos, em `numeric[]`, voltaram do banco como números, enquanto as colunas `numeric`
simples vinham como texto. Para preço de memecoin isso arredondaria. Lidos com `::text[]`,
e registrado no catálogo de erros.

## Marco 53: Fechar sinal e aba Resultados

O pedido: um botão para fechar o sinal registrando se deu lucro ou prejuízo, e uma aba
Resultados dentro de Trade com os fechados.

### Lucro ou prejuízo não é um campo

A forma mais direta seria um seletor "lucro / prejuízo" e um campo de porcentagem. Ficou de
fora porque o resultado já está determinado pelo preço de saída, e um número digitado pode
discordar dele. Fechar é escolher **por onde** o sinal saiu (alvo 1 a 4, stop, outro preço,
ou não acionou), e o lucro ou prejuízo é calculado e mostrado antes de confirmar. Para alvo e
stop, o servidor usa o preço gravado no sinal, não um que venha da tela.

O placar soma R em vez de dinheiro: o sistema não sabe com quanto cada pessoa entrou, nem com
que alavancagem. +2,5R diz o mesmo para quem entrou com 100 ou com 10 mil. Sinal que não
acionou fica registrado mas fora da taxa de acerto.

### O teste de guarda

O teste de venda foi conferido reinstalando o defeito: com a inversão da venda removida, dois
testes falharam (o da venda e o do placar). Outro teste compara o total do placar com a soma
dos resultados que os cards mostram, para os dois nunca divergirem.

### Um defeito antigo achado no caminho

O teste no navegador publicou quatro sinais seguidos e o segundo não saiu. O formulário de
"Novo sinal" usa campos controlados (para mostrar o risco/retorno enquanto se digita), e o
estado sobrevivia ao diálogo fechar: depois de publicar, o próximo "Novo sinal" abria com os
preços do anterior. No teste, o alvo 2 de uma compra sobrou num sinal de venda e a coerência
recusou. Na mão, o risco era pior: publicar o mesmo sinal de novo, ou um sinal com preços de
dois. Agora o formulário volta vazio depois de publicar; cancelar mantém o rascunho.

### Em dólar, se a pessoa quiser

O placar em R não diz quanto alguém ganhou, e nem tem como: cada um entra com um valor. A
solução foi deixar cada pessoa informar o seu, de um de dois jeitos: quanto arrisca por
operação (cada R vale esse valor, que é como pensa quem segue gestão de risco) ou o tamanho
da posição (a variação em % sobre ele). O valor fica no navegador dela, não no banco, e
vazio esconde tudo. O campo usa o leitor de dinheiro do site, e não o de preço: em dólar,
"1.000" é mil, enquanto num preço de cripto o ponto sozinho é decimal.

## Marco 54: Todos os projetos e Farmando agora

O pedido: dividir Projetos em duas abas, uma com tudo e outra só com o que se está farmando,
com mais números nos cards dessa segunda. No caminho, três decisões de produto mudaram o
desenho inicial:

- **Farmando é escolha, não status**, e só projeto ativo entra. A primeira proposta era um
  botão de farmar em qualquer card; ficou só nos ativos. Pausado e distribuído aparecem em
  "Todos" porque foram cadastrados assim ou porque saíram do farm.
- **Ninguém estreia com a aba cheia por suposição.** A proposta inicial punha em farm todo
  projeto ativo de cada pessoa. A resposta foi que cada um escolhe, respeitando o que já
  tinha adicionado dos destaques. A migração seguiu isso.
- **Sair do farm pede o motivo**, e o status do admin passa a avisar quem adotou o destaque.

### O motivo é o status

Pedir motivo num campo de texto livre deixaria o projeto "ativo" fora do farm, um estado
sem sentido. O motivo virou a escolha do status novo (pausei, foi distribuído, desisti,
voltei a estudar), com um detalhe opcional. O formulário de edição não oferece mais esses
status a um projeto em farm, e o servidor recusa do mesmo jeito: senão a edição seria o
atalho que pula a pergunta. Para essa recusa chegar à tela como frase, e não como "não foi
possível salvar", as Server Actions ganharam `ErroDeRegra`.

### Avisar sem mexer no dado de ninguém

O catálogo foi desenhado para nunca ler o projeto pessoal de quem publicou (§13). Para o
status do admin chegar a quem adotou sem abrir essa porta, ele é copiado para o catálogo a
cada mudança, como a prioridade já era. Cada projeto adotado guarda o último status do
destaque que a pessoa viu; a diferença é o aviso, e responder (atualizar ou manter) grava o
status atual como visto. Testado com as duas contas: o admin de teste tirou do farm como
distribuído o destaque "Astra Points", e a conta demo viu o aviso e atualizou, com o projeto
saindo do farm e o motivo "Atualizado pelo destaque".

### O destaque que já existia com outro dono

No primeiro teste, a aba de destaques da conta demo oferecia projetos que ela já tinha,
cadastrados à mão com o mesmo nome, com o botão desativado e o aviso "você já tem". Com o
projeto dela logo abaixo, o card duplicado só confundia: destaque com nome igual a um
projeto da pessoa agora não aparece.

## Marco 55: Ranking da comunidade

O pedido: um ranking com o resultado de cada membro, para todos verem, e outro igual com os
pontos por projeto. Os dois ficam na área Airdrops: a primeira versão os pôs em Comunidade, e
a correção foi que são números de airdrop, e as áreas não se misturam.

### A decisão antes do código

Até aqui, nenhuma tela mostrava o número de uma pessoa para outra; o isolamento por dono é
regra de todo SELECT. O ranking inverte isso, então três perguntas foram feitas antes de
qualquer código: quem aparece, o que conta e se o valor é exato. As respostas: todos
aparecem com opção de sair, conta o resultado completo (o mesmo da Visão geral), e o valor
é exato em dólar. Uma regra foi acrescentada sem precisar perguntar: conta de demonstração
não entra no ranking de produção, porque um "Visitante" com números de exemplo no topo
seria mentira para a comunidade.

### Não existe "conta do ranking"

O risco de um ranking é ele virar uma segunda implementação do resultado, que diverge da
Visão geral na primeira mudança de regra. Aqui ele não calcula nada: monta o Dataset de
cada membro com a mesma conversão do carregamento normal (extraída para `montarDataset`) e
passa pelos selectors de sempre. Os testes conferem que a linha de cada membro é igual ao
"Resultado" da Visão geral dele e ao total da página do projeto.

A leitura é uma consulta por tabela para todos os membros, separadas por dono depois, e não
o carregamento completo de cada um: tarefas, metas e volume não entram, e o Dataset fica no
servidor. O navegador recebe só as linhas prontas.

## Marco 56: Operações, e entrar nelas

Dois pedidos. O primeiro, trocar "Sinais" por "Operações": mudou tudo o que se lê na tela,
o endereço (`/trade/operacoes`) e a mensagem do Discord. O nome interno ficou `sinal`, porque
renomear tabela e tipos não muda nada para quem usa e encarece qualquer diff de agora em diante.

O segundo, um botão para entrar na operação com o valor em dólar, para o resultado contar.
A conta já existia: a variação da operação é a mesma para todos, e o resultado de cada um é
o valor de entrada vezes ela. O cuidado foi no momento da entrada. Se a operação fechar entre
abrir a tela e clicar, aceitar a entrada deixaria escolher o valor sabendo o resultado. A
conferência de "ainda aberta" fica dentro do próprio comando (`INSERT ... SELECT` filtrado pelo
status), e não numa leitura anterior que pode envelhecer. Testado com as duas contas: entrar,
corrigir o valor, sair, entrar de novo; o admin fechou no alvo 1 e o membro viu +US$ 5,83
sobre US$ 250,50, o 2,33% da operação.

### Pontos e volume no mesmo ranking

O ranking de pontos virou "Pontos / Volume": cada linha mostra os dois totais do membro no
projeto, e dá para ordenar por um ou pelo outro quando o projeto tem os dois. Quem só mede
volume (comum em perps, sem programa de pontos) entra do mesmo jeito. Testar isso revelou um
buraco nos dados de teste: as fixtures tinham medições de volume, mas o script que monta as
contas de teste nunca as gravava, e as duas contas nasciam sem volume nenhum. Corrigido no
`seed-demo`.

## Marco 57: Os erros de quem chega

Antes de publicar, uma conta nova (`explorador@teste.local`) foi criada pelo cadastro normal,
aprovada pelo admin de teste e usada como um membro usaria: contas, projetos, lançamentos,
pontos, volume, tarefas, metas, airdrop, IA, rankings, trade, perfil, e o celular. Oito
problemas apareceram, todos corrigidos neste marco:

1. **O site quebrava no celular.** Cada área nova somou ícones à fileira do menu, que não tinha
   limite, e a página inteira rolava para o lado. A fileira passou a rolar dentro dela mesma, e
   os botões do topo das páginas quebram linha. Restava a página de projeto e a de contas: um
   texto só para leitor de tela (`sr-only`, absoluto) no cabeçalho das tabelas escapava do
   quadro que rola, porque o quadro não era posicionado. Os quadros ganharam `relative`, e as
   16 páginas foram conferidas a 390px.
2. **O recebimento recusava vírgula.** A prévia mostrava "$1.25" para "1,25" e a validação
   recusava; a prévia do preço também arredondava a centavos. Prévia e validação passaram a
   usar a mesma leitura, e a validação devolve o número normalizado. O lançamento em token
   tinha o mesmo defeito na quantidade.
3. **Não dava para registrar o primeiro volume.** O botão morava na aba Volume, escondida
   enquanto o projeto não tinha volume. A aba agora aparece sempre.
4. **Uma retirada maior que o saldo passava sem aviso** (um zero a mais virou -US$ 98 mil). O
   primeiro clique agora avisa com o saldo de hoje; clicar de novo com o mesmo valor confirma,
   porque pode ser real (um depósito que ainda falta lançar).
5. **A tela de espera prometia um e-mail** que o sistema não envia. O texto agora diz o que
   acontece de fato.
6. **Dois títulos errados na barra superior** (Resultados de trade e Farmando agora).
7. **"lighter.xyz" era recusado** como site. Endereço sem protocolo ganha `https://`; outro
   protocolo escrito continua recusado.
8. **Meta de pontos não existia**, e toda meta aparecia em dólar, até "Nº de transações". Entrou
   a métrica Pontos, e cada meta aparece na unidade dela.

As classes dos defeitos 1, 2 e 3 entraram no catálogo de erros, porque se repetem em qualquer
tela: prévia e validação com leitores diferentes, contêiner escondido que guarda o próprio botão
de encher, e conteúdo invisível escapando de um quadro que rola.

## Marco 58: Compartilhar no X

O pedido: um botão nos pontos, no volume e no resultado de um projeto que publique no X um post
formatado, marcando o projeto, com a evolução da semana e a divulgação da comunidade Level
Cripto Pro, já que o acesso à ferramenta é pela comunidade.

A primeira decisão foi não integrar com a API do X. Publicar pela API exigiria que cada membro
autorizasse o sistema na conta dele, e o plano gratuito da API mal permite escrever. O link de
publicação (`/intent/post`) resolve o pedido inteiro: abre o X com o texto pronto, e a pessoa
publica. Isso também resolve a questão de privacidade, porque o número só vai para o post
depois de a pessoa ver o texto e clicar em publicar.

O modelo de texto é fixo, por escolha dele, e o que precisou de cuidado foi o que muda: o @ do
projeto só quando o endereço cadastrado é mesmo um perfil (os dados de teste tinham buscas do
X, que viraram "nome do projeto"), "nesta semana" só quando há mesmo uma semana entre as
medições, e nenhum artigo antes do nome ("na Lighter" ou "no Lighter"?), resolvido com "em".
Os pontos usam a escala inteira de 10⁴ do sistema, e o primeiro teste pegou o texto formatando
o valor cru; o post usa o mesmo `formatPoints` da tela.

Ficou anotado para depois: medição de volume e de pontos aceita data futura, o que o teste
expôs ao simular uma semana.

### O convite e a foto

Na revisão, dois acréscimos. O rodapé ganhou o convite para a comunidade ("Quer fazer parte?
Entra aqui:"), e o teste de limite pegou o post de pontos com rótulo longo passando de 280 por
dois caracteres: saiu a palavra "exclusiva". E a foto: o link de publicação não anexa imagem,
então o botão passou a abrir uma janela com a prévia do post e o lembrete de anexar o print
antes de abrir o X.

### O ranking de pontos é dos projetos ativos

A primeira leitura do pedido "só os projetos farmando agora" filtrou pelo farm de cada membro.
O que ele queria era outra coisa: os projetos ativos são os que ele controla (os destaques), e
esses aparecem para todo mundo; o resto é pessoal de cada um. O ranking passou a listar os
destaques ativos, mesmo os que ninguém mediu ainda, e a juntar cada membro pelo destaque que
ele adicionou (`adoptedFromId`), e não mais pelo nome do projeto. A troca também fechou um
buraco da versão por nome: dois projetos pessoais chamados "Lighter" de pessoas diferentes
apareciam como o mesmo projeto.

As contas de teste não tinham nenhum destaque adicionado com medição, e o ranking abria todo
zerado. O script do admin de teste passou a deixar duas semanas de pontos e volume no
destaque "Astra Points", no projeto de origem do admin e numa adoção pela conta demo.

## Marco 59: Mural de avisos, e cada IA com a sua tarefa

O pedido: colar o anúncio de um airdrop (o exemplo foi o da Extend) e a IA montar o texto para
a comunidade, com a opção de compartilhar no X; o mural fica dentro de Airdrops, porque cada
tipo de notícia tem a sua área. E duas perguntas: dá para escolher qual IA faz o quê, e dá
para usar o Grok?

### Qual IA faz o quê

A configuração era uma só para tudo. Virou uma por tarefa (`lib/alvos-ia.ts`): o lançamento
por frase continua com todos os modelos em disputa, o print de operação fica só com o Gemini
(o único que lê imagem), e os avisos usam modelos do OpenRouter, como pedido, para não gastar
a cota do Gemini com o que texto resolve. O Grok funciona, mas a API é paga por uso; como fala
o mesmo formato, entra só trocando variáveis.

### O modelo grátis que tinha saído do ar

Ao testar os avisos, o modelo grátis do OpenRouter respondeu 404: ele saiu do ar em algum
momento, e ninguém percebeu, porque no lançamento por frase ele disputava com o Gemini, que
seguia vencendo. A redundância escondeu a falha. Testei os modelos grátis disponíveis com o
pedido real do aviso: um respondia bem e caiu minutos depois, outro traduzia "Extend" como
"estendido". Ficaram dois em disputa nos avisos, e o teto de resposta subiu para 8.000 tokens,
porque o primeiro teste foi cortado no meio do JSON (o raciocínio do modelo conta no teto).

### Conferência contra invenção

Em airdrop, o golpe mais comum é o link falso de claim. Por isso o link sugerido pela IA só
fica se estiver escrito no anúncio, letra por letra, e o mesmo vale para o @ do projeto e o dia
do prazo. Testado com um anúncio de exemplo: link, @ e prazo conferidos, aviso publicado em 20 s,
e o membro vê o mural sem os botões de quem publica.

## Marco 61: Avisos editáveis, card redesenhado e o post do X em duas partes

Três pedidos depois de usar o mural: editar um aviso publicado, um card menos cru, e um post do
X melhor, em duas partes (o anúncio, e a divulgação como resposta), com um exemplo de referência
que citava o post oficial do projeto.

O card foi refeito pela ordem de leitura: identidade e prazo, título, os fatos em tópicos, o
alerta, e só depois o resumo e os passos. Antes era um parágrafo corrido com um quadro de passos
embaixo. O mais recente abre em destaque, e os anteriores em duas colunas.

O post da referência mostrava o formato que funciona (título, tópicos, alerta, hashtags) e a
citação do post oficial, que dá confiança. A citação sai de graça: um link de post do X no fim
do texto vira citação. A resposta foi a parte com limitação: o link de publicação abre um post
de cada vez, e responder exige o id do post. A janela de compartilhar virou um passo a passo,
publicar o anúncio, colar o link dele e abrir a resposta já ligada.

No teste com a IA, a primeira versão repetia o alerta nos tópicos e tratava a data das
tokenomics como prazo. O prompt passou a separar as duas coisas, e a conferência tira o ponto
final dos tópicos. O modelo grátis ainda escorrega no português às vezes, e o formulário de
conferência existe para isso.

O formato do post mudou mais uma vez, a pedido, para o padrão que a comunidade quer usar:
"Anúncio do airdrop da @projeto 🪂" e três setas, com o que será distribuído, a data prevista e
como o token chega junto do cuidado contra golpe. Saíram as hashtags e a linha de alerta
separada: o alerta virou a terceira seta. O prompt pede exatamente esses dois tópicos e o alerta.

### Um segundo administrador

O professor que publica as operações de trade precisou de acesso de admin. A tela de membros não
promove ninguém, de propósito (uma sessão roubada de admin não pode criar outros admins), então
entrou `scripts/promover-admin.ts`: confere a conta, só altera com `--confirmar`, e roda com
backup antes. Como o papel vai no token da sessão, vale a partir do próximo login. A permissão
só de trade ("professor"), mais estreita que admin, continua prevista.

## Marco 62: Data futura nas medições e uma varredura no celular

Duas correções feitas sem pedido novo, a partir do que os testes tinham mostrado.

**Medição com data futura.** Ao simular uma semana para o post do X, uma medição de volume com
data de amanhã foi aceita. Ela passava a ser a mais recente, e as medições reais seguintes
apareciam como antigas: variação invertida, ranking e "nesta semana" errados. Pontos e volume
agora recusam data depois de hoje (em Brasília), ao registrar e ao editar.

**Varredura das telas novas.** As 16 páginas principais foram abertas com a conta de admin e
com a de membro, no computador e a 390 px. Uma falha: o mural de Avisos, só para o admin, ficava
com 422 px no celular. Duas causas somadas: o prazo e os botões de editar e excluir espremiam o
cabeçalho do card, e um link colado nos passos ("O que fazer") não quebrava a linha. No
celular o prazo ganhou uma linha própria, e textos longos quebram onde precisar.

## Marco 63: Saúde das IAs

O catálogo de erros ganhou, no Marco 59, a regra de que redundância precisa de monitoramento:
o modelo grátis do lançamento por frase ficou fora do ar sem ninguém perceber, porque a disputa
escondia a falha. Esta é a aplicação dela. Cada tentativa num modelo agora registra o desfecho
numa tabela pequena (`ia_saude`), e o quadro em Suporte mostra, por modelo, se está respondendo
ou desde quando falha e com qual erro.

O detalhe que precisou de teste: na disputa, quem perde é cancelado quando outro responde, e
esse cancelamento não pode virar "falha", senão todo modelo mais lento apareceria como quebrado.
O teste reinstala o defeito (registrar também os cancelados) e confere que ele falha. E a
gravação roda depois da resposta (`after`), para não atrasar o pedido nem ser cortada na Vercel.

## Marco 65: Feed do X

O pedido: acompanhar pela ferramenta os posts do X dos projetos que a comunidade farma (todos,
menos os distribuídos e descartados). A API do X cobra por post lido, então o caminho foi o grátis:
uma Lista pública no X, mostrada no site pelo embed oficial.

Antes de construir, o embed foi testado num navegador sem login no X, como estaria um membro
qualquer, e o X respondeu "Rate limit exceeded": o embed só funciona para quem está logado no X.
Isso mudou o desenho. Em vez de uma página que é só o feed (e fica vazia para quem não está
logado), a página traz o feed com a explicação e o botão para abrir a Lista no X logo abaixo, e ao
lado o perfil de cada projeto. Como o iframe é de outro domínio, não dá para detectar se o feed
apareceu; a explicação fica sempre visível.

Para quem administra, a própria página guia a montagem: criar a Lista no X, "Copiar todos os @"
dos projetos ativos, colar o link. Os projetos sem X cadastrado aparecem listados, para completar.

## Marco 66: Medições no Histórico e contas separadas no ranking

Dois pedidos vindos do uso. O Histórico geral não mostrava quando pontos e volume eram
atualizados: só depósitos, retiradas, trades e airdrops. Agora `selectAtividade` também lê as
medições, uma linha por medição, com a diferença para a anterior do mesmo projeto e da mesma
conta ("+3.500 desde a anterior", ou "primeira medição"). A diferença é por conta porque é assim
que as medições existem: comparar com a medição de outra conta daria um salto que não aconteceu.
O filtro novo é Pontos; volume entra no filtro Volume que já existia.

No ranking de Pontos / Volume, quem tinha duas contas aparecia com tudo somado numa linha só. A
soma continua sendo o que ordena (é o número da página do projeto), mas o nome virou um botão
que abre uma linha por conta. Cada linha leva só o rótulo da conta: o endereço da carteira não
sai do servidor, e o teste confere isso.

O script de dados de teste passou a medir o destaque de teste em duas contas, para a tela ter o
caso que motivou a mudança.

## Marco 67: Aviso de cadastro e e-mail de aprovação

Pedido: saber quando alguém se cadastra, e avisar a pessoa por e-mail quando o acesso for
aprovado. O sistema não enviava e-mail nenhum até aqui, de propósito (ver a recuperação de
senha). Para um aviso de aprovação a conta muda: é uma mensagem por pessoa, e sem ela quem se
cadastrou fica voltando na tela de espera.

Duas escolhas de serviço foram postas na mesa: um serviço de envio (exige mexer no DNS do
domínio) ou uma conta do Gmail com senha de app (pronto em minutos, 500 por dia). Ficou o Gmail.
O aviso para quem administra ficou só no site: o número no item Membros e no sino, que até
aqui era só um lugar reservado.

O cuidado principal foi o envio não ser "dispara e esquece". A aprovação é gravada primeiro e
não depende do e-mail; o resultado do envio volta para a tela, e quem administra lê se a pessoa
foi avisada, se o Gmail recusou (com o motivo) ou se o envio nem está configurado. O aviso fica
no nível da página porque a linha aprovada sai da fila, a mesma lição da senha temporária que
sumia antes de ser copiada.

## Marco 68: A Lista do X que não aparecia

Relato: a Lista foi cadastrada e o feed não apareceu. Reproduzido no navegador, a causa estava
na rede: o widgets.js lia o link canônico de Lista (`x.com/i/lists/<id>`) como usuário "i" e
lista `<id>`, pedia ao X um endereço que não existe e recebia 429. O feed passou a ser criado
pelo número da Lista (`createTimeline` com `sourceType: "list"`), e o pedido sai certo.

Mesmo assim o quadro do X quebra ao montar para quem não está logado nele, e isso foi conferido
numa página HTML pura, fora do site: é do X. Montar o feed no servidor, lendo o mesmo endereço,
foi proposto e recusado: o site fica como vitrine e manda para o X, sem guardar posts. A página
ganhou o aviso de que é preciso estar logado no X, no topo do feed e não só no rodapé.

## Marco 69: O Feed do X sai, os avisos vão ao Discord

Mesmo com o link da Lista corrigido, o feed não apareceu para quem estava logado no X. O quadro
de Lista do X quebra ao montar até numa página em branco, e o login do X raramente chega ao
iframe. Duas saídas foram postas: ler os posts da Lista no servidor (testado: o endpoint do embed
devolve ~80 posts sem login) ou desistir do feed. A decisão foi a segunda, por produto: o site
não guarda posts, e a notícia que importa vira aviso, escolhida por quem administra.

Para o aviso chegar onde a comunidade está, publicar passou a mandá-lo também a um canal do
Discord. O desenho é o dos sinais de trade, que já tinha resolvido as perguntas difíceis:
menções desligadas, confirmação de verdade com `?wait=true`, e o envio gravado só quando o
Discord confirma, com o botão de enviar no card quando não confirmou. Testado com um webhook
falso: o aviso é publicado, o Discord recusa (404 "Unknown Webhook") e o card mostra a falha.

## Marco 70: A IA dos avisos aprende com quem publica

O pedido era uma IA que melhorasse com o uso, até o rascunho sair pronto. Os modelos que o
projeto usa são gratuitos e não aceitam re-treino, e re-treinar também não seria o caminho
certo para poucos avisos por semana. O que funciona nesse volume é dar à IA, a cada pedido, o
que quem publica já decidiu: os últimos avisos publicados como exemplo (anúncio colado e aviso
revisado, em pares de pergunta e resposta), as correções que o rascunho sofreu antes de sair, e
um guia de estilo em frases curtas.

Para isso cada rascunho passou a ser guardado, com o modelo que respondeu, e ligado ao aviso
quando publicado. A avaliação (ficou bom, precisa melhorar) fica no próprio formulário de
conferência e vale mesmo que o aviso seja descartado; o comentário vira regra do guia. O guia
tem teto, porque cada regra custa contexto em todo pedido, e as regras de estilo entram depois
das regras contra invenção, com a ressalva explícita de que não as anulam.

Testado no navegador: regra incluída pelo guia, rascunho gerado, avaliado com comentário e
publicado; no banco, rascunho ligado ao aviso, nota, comentário, modelo e as duas regras. Um
segundo rascunho, já com a memória carregada, seguiu a regra nova no alerta.

Próximos passos combinados: conversar com a IA para ajustar o rascunho, e aceitar o link do
post do X como entrada.

## Marco 71: Aviso a partir do link do X, e ajuste por conversa

O link do X tinha ficado de fora da entrada porque a API oficial é paga. O endpoint que o X usa
para mostrar um post incorporado em outro site entrega o texto sem login, e foi conferido ao vivo
com o anúncio da Extended. Ele tem dois limites, ambos tratados como falha visível e não
silenciosa: não é API documentada (qualquer falha vira "cole o texto do post") e entrega post
longo cortado (a conferência avisa quando percebe). A leitura do post acontece antes de reservar
a cota da IA, para um link quebrado não gastar uso.

O ajuste por conversa reaproveita a conferência contra invenção, com uma diferença necessária: o
que quem publica escreveu também é fonte. Sem isso, pedir "encurta o resumo" apagaria um link
digitado à mão no formulário, porque ele não estava no anúncio. O teste dessa regra foi conferido
com a regra desligada, e falha.

## Marco 72: Testes de ponta a ponta no CI

A recomendação de cobrir os fluxos no navegador estava guardada desde outubro, depois de um mês
em que os bugs foram todos de ligação. O obstáculo era o banco: o driver HTTP do Neon não fala
com um Postgres comum, e usar um branch do Neon no CI pediria segredo e daria ao CI acesso a um
banco real. A saída foi um tradutor do protocolo do Neon na frente de um Postgres descartável,
ativado por uma variável que o app recusa na Vercel. Assim o código de produção roda igual, sem
um driver só para teste.

O primeiro uso pagou o trabalho. O teste de sair não conseguia clicar no botão: na janela de
720 px de altura, a barra lateral (fixa no topo) cortava o rodapé, e "Ajuda", "Novidades" e
"Sair" ficavam fora da tela e fora de alcance, porque rolar a página não move uma barra fixa.
Quem usa notebook vivia isso. Agora o menu rola por dentro e o rodapé fica sempre visível.

Um segundo achado veio de um teste instável: a regra apagada no guia da IA continuava na lista
por segundos, até a página recarregar. Em vez de aumentar a espera do teste, a tela passou a
tirar a regra assim que o servidor confirma. A simulação do CI do zero (banco novo, servidores
subindo pela configuração) passou duas vezes seguidas, sem instabilidade.

## Marco 73: O nome passa a ser Level Pro

A pedido do cliente, a ferramenta passou a se chamar Level Pro, no lugar de "LVL Airdrops" na aba
e de "Level Cripto" no topo do menu. A troca separou duas coisas que o texto misturava: o nome
da ferramenta e o da comunidade. Mudou o que fala da ferramenta (menu, aba, tela de entrada,
remetente e texto do e-mail de aprovação, nome do bot de avisos no Discord). Ficou o que fala da
comunidade: o perfil @LevelCripto, o site levelcripto.com.br, o calendário de lives e o convite
"comunidade Level Cripto Pro" nos posts do X, porque são da marca do cliente, não da ferramenta.
As entradas antigas do changelog também ficaram como estavam: são histórico.

## Marco 74: Resposta vazia da IA não é culpa do pedido

O primeiro ajuste de aviso feito em produção deu erro. O log das duas IAs gratuitas dizia
`formato inesperado: null`, e as mesmas chamadas, refeitas daqui, funcionaram. A pista estava no
corpo cru: o OpenRouter responde 200 de imediato e manda espaços em branco enquanto o modelo pensa.
Se o provedor cai no meio, o corpo acaba só com esses espaços, e `resposta.json()` falha.

O código tratava essa falha como "o modelo respondeu fora do formato", que é definitiva: não havia
segunda rodada, e a tela pedia para escrever o pedido de outro jeito. Agora corpo vazio, cortado ou
que não é JSON é falha passageira: os modelos ganham a segunda rodada e, se ela também falhar, a
mensagem é a de IA sobrecarregada. O log passou a mostrar o começo do corpo, para a próxima falha
dizer o que chegou. Dois testes novos simulam o corpo só com espaços; com o código antigo, falham.

## Marco 75: Referências para treinar a IA, e a IA dos avisos só para avisos

Dois pedidos de quem publica. O primeiro: um lugar para "jogar conteúdos que gosto" e a IA ir
refinando. O diálogo "Guia da IA" virou "Treinar a IA", com duas abas: Regras (o que já
existia) e Referências, onde se cola um aviso de fora inteiro e, opcional, o que agrada nele.

A decisão foi onde pôr a referência no pedido. Os exemplos que já existiam entram como conversa
anterior (anúncio, aviso publicado), porque os dois são do mesmo caso. Uma referência não tem
anúncio; inventar um par ensinaria a IA a tirar fatos de um texto que não é o anúncio. Então
ela vai no sistema, cortada, com a ordem de copiar tom e estrutura e nunca fatos, e a
conferência contra invenção continua sendo a rede: um link que escape de uma referência não
está no anúncio e cai. Só as 4 mais recentes entram, porque cada uma pesa no contexto; a tela
marca as que ficaram de fora. Os nomes "aprendizado reforçado" e "treinar" são da tela: o
modelo não muda, o que muda é o que vai junto em cada pedido.

O segundo: a IA dos avisos não devia atender outros assuntos. Atendia: o `IA2_MODELO` e o
`IA_AVISO_MODELO` eram o mesmo nemotron, e ele corria no "Lançar com IA". A escolha dos modelos
saiu para `lib/escolher-alvos.ts`, sem ler o ambiente, e os modelos dos avisos passaram a ser
excluídos das outras tarefas. Com isso a regra ganhou teste; tirar o filtro faz o teste falhar.
O E2E usava o mesmo nome falso para as duas tarefas e passou a usar `falso-avisos`.

## Marco 76: Um endereço só, level-pro-app

Com o nome novo veio o endereço `level-pro-app.vercel.app`. Os antigos (`lvl-airdrop` e
`airdrop-tracker-rho`) passaram a redirecionar para ele com 308, configurado no domínio da
Vercel e não no código: o redirecionamento vale antes de o app rodar e mantém o caminho
(`/avisos` vai para `/avisos`). O `airdrop-tracker-rho` já redirecionava para o `lvl-airdrop`, e
a Vercel recusa corrente de redirecionamento, então ele foi apontado direto para o novo.

Os links que o site manda ao Discord vinham de `VERCEL_PROJECT_PRODUCTION_URL`, que é o domínio
de produção mais curto, e o mais curto é o antigo. Eles passariam a sair pelo redirecionamento.
Entrou `SITE_URL`, opcional, que tem a preferência quando existe (`lib/endereco-publico.ts`).
O e-mail de aprovação já usava o endereço do próprio pedido e não precisou mudar.
