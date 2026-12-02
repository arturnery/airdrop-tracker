# Arquitetura do airdrop-tracker

Documento de arquitetura do sistema. Escrito **antes** da implementação, para servir como
referência de decisões e como material de portfólio.

**Revisão 9**: banco, Server Actions e sessão em produção.

---

## 1. Objetivo

Substituir a planilha de controle de farming de airdrops por uma aplicação que responda,
sem esforço manual:

- **Quanto já investi**: por projeto e por conta.
- **O que preciso fazer hoje**: tarefas recorrentes, prazos e metas.
- **Qual o resultado**: P&L realizado, exposição atual, ROI quando o airdrop cai.
- **Onde focar**: status e prioridade de cada projeto.

Objetivo secundário, igualmente importante: o projeto é peça de portfólio. A stack e as
decisões arquiteturais foram escolhidas pensando também em entrevista técnica.

---

## 2. O problema do modelo atual

A planilha de hoje é um **log plano** com as colunas
`Data | Projeto | Conta/Wallet | Ação Realizada | Valor | Status`.

Três limitações estruturais:

**2.1. Conta é texto solto.** `chrome (Perfil 1)`, `brave`, `mbox` são digitados a cada
linha. Não existe a entidade "conta", então é impossível perguntar *"quanto essa carteira
tem espalhado entre todos os projetos?"*. Uma conta é usada em vários projetos: precisa
ser uma entidade própria.

**2.2. Depósito e saldo estão misturados.** A coluna `Ação Realizada` guarda tanto
`Depósito na Plataforma` (um **evento de fluxo**, somável) quanto `Saldo Atualizado`
(uma **foto do saldo**, não somável). Se você somar a coluna de valor, o número está
errado: está somando dinheiro que entrou com dinheiro que já estava lá.

> **Resolvido virando livro-razão** (revisão 6): só existe lançamento, e o saldo é a soma
> deles. Foto de saldo deixou de existir, então não há o que misturar. O custo é que toda
> variação precisa ser lançada: inclusive rendimento, que ganhou tipo próprio.

**2.3. `Status: Pendente` significa duas coisas diferentes.** Às vezes é "ainda não
executei essa ação" (uma tarefa), às vezes é "o airdrop ainda não caiu" (estado do
projeto). Tarefa e histórico são conceitos distintos e precisam de tabelas distintas.

---

## 3. Stack

| Camada | Escolha | Versão instalada | Por quê |
|---|---|---|---|
| Framework | **Next.js** (App Router) | 16.2.12 | Server Components eliminam a camada de API para leitura, que é o que este produto mais faz. Conhecimento até aqui teórico, aplicado a fundo neste projeto. |
| Linguagem | **TypeScript** (strict) | 5.x | Já dominado. |
| Banco | **PostgreSQL / Neon** (serverless) | driver 1.1 | Já dominado no LVL. Free tier, escala pra comunidade. |
| ORM | **Drizzle** | 0.45 | Já dominado. Type-safe, SQL explícito: bom pra agregações. |
| Mutações | **Server Actions** + Zod | (do Next) | Substitui Express + tRPC. Menos código, padrão moderno. |
| Validação | **Zod** | 4.4 | Schema único compartilhado cliente/servidor. |
| UI | **Tailwind + shadcn/ui (Radix)** | Tailwind 4 | Já dominado. |
| Gráficos | **Recharts** | 3.10 | Integra com shadcn, leve. |
| Testes | **Vitest** | 4.1 | Já dominado. |
| Deploy | **Vercel** | (do Next) | Caminho natural do Next; já feito antes. |
| LLM | **Gemini + OpenRouter**, API de chat no formato da OpenAI | `fetch`, sem SDK | Provedor vira configuração; dois provedores consultados juntos. Ver §18. |

Notas de versão relevantes para a implementação:

- **Next 16, não 15**: 16.2.12 é a versão atual. App Router e Server Actions são os
  mesmos; a diferença prática é Turbopack como bundler padrão do build.
- **Zod 4**: a API de validação de string mudou (`z.email()` no lugar de
  `z.string().email()`, que segue funcionando com aviso de depreciação).
- **Tailwind 4**: configuração por CSS (`@theme` em `globals.css`), sem
  `tailwind.config.js`.

**O que muda em relação ao LVL:** só a camada de servidor. Sai `Express + tRPC + Vite`,
entra `Server Components + Server Actions`. Drizzle, Neon, Zod, Tailwind, shadcn, Vitest e
Vercel permanecem: o risco de execução é baixo, e a única camada trocada é justamente a que
este projeto exercita do começo ao fim.

**Por que não manter tRPC:** tRPC resolve type-safety entre cliente e servidor separados.
No App Router, Server Components e Server Actions já são type-safe por construção: as duas
camadas se sobreporiam, e manter as duas seria pagar complexidade por uma garantia que já
existe.

---

## 4. Modelo de dados

### 4.1. Diagrama

```
                        ┌──────────┐
                        │  users   │  (multi-tenant desde o dia 1)
                        └────┬─────┘
              ┌─────────────┼─────────────┐
              ▼             ▼             ▼
       ┌───────────┐  ┌──────────┐  ┌─────────┐
       │ accounts  │  │ projects │  │  tasks  │
       │(carteiras)│  │(airdrops)│  │         │
       └─────┬─────┘  └────┬─────┘  └────┬────┘
             │             │             │
             │   ┌─────────▼────────┐    ▼
             └──►│ project_accounts │  ┌──────────────────┐
                 │   (par P×C)      │  │ task_occurrences │
                 └─────────┬────────┘  └──────────────────┘
                           │
        ┌──────────────────┼──────────────────┐
        ▼                  ▼                  ▼
┌──────────────┐  ┌─────────────────┐  ┌─────────────────┐
│ transactions │  │ points_snapshots│  │ airdrop_claims  │
│ (livro-razão)│  │ (foto de pontos)│  │  (TGE caiu)     │
└──────┬───────┘  └─────────────────┘  └─────────────────┘
       │
       ▼                     ┌────────┐      ┌──────────────┐
┌──────────────┐             │ goals  │◄─────│ goal_entries │
│import_batches│             └────────┘      └──────────────┘
│  (undo)      │
└──────────────┘
```

Todas as tabelas de movimento (`transactions`, `points_snapshots`, `airdrop_claims`)
penduram no par `project_accounts`, não em `projects` e `accounts` soltos. Ver §4.3.

Não existe `balance_snapshots`: o saldo é a soma dos lançamentos (revisão 6).

### 4.2. Tabelas

#### `users`
Existe desde o início mesmo sem tela de login.
```
id             uuid PK
email          text unique
handle         text unique   -- usado na URL do perfil: /u/artur
display_name   text          -- como aparece para os outros
name           text
password_hash  text NULL     -- hash, nunca a senha; nulo até ser definida
role           enum default 'membro'    -- admin | membro
status         enum default 'pendente'  -- pendente | aprovado | recusado
reviewed_at    timestamptz NULL
review_note    text NULL     -- por que foi recusado; só o admin vê
created_at     timestamptz
```

#### `profile_settings`: o que o perfil mostra para os outros
Um registro por usuário, criado junto com a conta. Ver §9.2.
```
user_id        uuid PK FK -> users
is_shared      boolean default false  -- perfil visível para membros logados
show_projects  boolean default true   -- projetos, status, categoria, prioridade
show_tasks     boolean default true   -- rotina: o que faz e com que frequência
show_values    boolean default false  -- valores em dólar
show_accounts  boolean default false  -- rótulos das contas ("chrome (Perfil 1)")
show_wallets   boolean default false  -- endereços 0x…: ver o aviso em §9.2
updated_at     timestamptz
```

#### `accounts`: suas carteiras / perfis
Entidade **global do usuário**, não por projeto. É o que corrige o problema 2.1.
```
id             uuid PK
user_id        uuid FK -> users
label          text          -- "chrome (Perfil 1)", "brave", "mbox"
wallet_address text NULL
email          text NULL
notes          text NULL
is_active      boolean default true
created_at     timestamptz
unique(user_id, label)
```

#### `projects`: os airdrops
```
id                uuid PK
user_id           uuid FK -> users
slug              text          -- "vertex-perp" (usado na URL)
name              text          -- "Vertex Perp"
status            enum          -- pesquisando | ativo | pausado |
                                -- tge_anunciado | distribuido | descartado
category          enum NULL     -- liquidez | interacoes | perps
                                -- como o projeto é farmado; define a rotina
chain             text NULL     -- "Arbitrum", "Solana"
priority          smallint      -- 1..5, definido por você
website_url       text NULL
discord_url       text NULL
twitter_url       text NULL
docs_url          text NULL
expected_tge_date date NULL
notes             text NULL     -- estratégia, tese, observações
created_at        timestamptz
archived_at       timestamptz NULL
unique(user_id, slug)
unique(user_id, name)           -- necessário para o upsert do importador
```

#### `project_accounts`: junção projeto × conta
Entidade central da tabela "conta por conta". Tem dados próprios, não é junção pura.
```
id           uuid PK
project_id   uuid FK -> projects
account_id   uuid FK -> accounts
status       enum          -- ativa | pausada | queimada
started_at   date
notes        text NULL
unique(project_id, account_id)   -- alvo das FKs compostas (§4.3)
```

#### `transactions`: eventos de fluxo (somáveis)
```
id                uuid PK
user_id           uuid FK -> users
project_id        uuid FK -> projects   ─┐ FK composta ->
account_id        uuid FK -> accounts   ─┘ project_accounts(project_id, account_id)
occurred_at       date NOT NULL
type              enum   -- deposit | withdrawal | trade_pnl |
                         -- fee_gas | volume_traded | other
amount_usd        numeric(18,2) NOT NULL
description       text NULL
import_batch_id   uuid FK -> import_batches NULL
dedupe_key        text NULL                    -- idempotência de importação
created_at        timestamptz
index(user_id, project_id, occurred_at)
unique(user_id, dedupe_key)   -- parcial: WHERE dedupe_key IS NOT NULL
```

`trade_pnl` negativo cobre o `Perda em Trade` da planilha. `volume_traded` registra volume
operado (não é fluxo de caixa: fica fora do P&L, alimenta metas; ver §4.3-C).

#### `balance_snapshots`: fotos de saldo (NÃO somáveis)
```
id                uuid PK
user_id           uuid FK -> users
project_id        uuid FK -> projects   ─┐ FK composta ->
account_id        uuid FK -> accounts   ─┘ project_accounts
taken_at          date NOT NULL
balance_usd       numeric(18,2) NOT NULL
note              text NULL       -- explica a variação: "rendimento do DeFi",
                                  -- "perda no trade", "migrado do capital"
import_batch_id   uuid FK -> import_batches NULL
dedupe_key        text NULL
unique(project_id, account_id, taken_at)   -- um snapshot por dia por par
index(project_id, account_id, taken_at desc)
```
Só o snapshot mais recente de cada par `(projeto, conta)` conta para exposição atual.
É o `Saldo Atualizado` da planilha, agora sem poluir o somatório.

#### `tasks`: o que precisa ser feito
Cobre recorrente e prazo fixo na mesma tabela.
```
id              uuid PK
user_id         uuid FK -> users
project_id      uuid FK -> projects
account_id      uuid FK -> accounts NULL  -- NULL = vale para todas as contas do projeto
title           text
description     text NULL
recurrence      enum   -- none | daily | weekly | monthly | every_n_days
interval_days   smallint NULL             -- usado quando every_n_days
due_date        date NULL                 -- usado quando recurrence = none
is_active       boolean default true
created_at      timestamptz
```

#### `task_occurrences`: ocorrências geradas
```
id            uuid PK
task_id       uuid FK -> tasks ON DELETE CASCADE
account_id    uuid FK -> accounts
due_date      date
completed_at  timestamptz NULL
skipped       boolean default false
unique(task_id, account_id, due_date)   -- garante idempotência (§6)
```

#### `goals`: metas de volume/valor
```
id            uuid PK
user_id       uuid FK -> users
project_id    uuid FK -> projects
account_id    uuid FK -> accounts NULL
metric        enum   -- volume_usd | balance_usd | points | tx_count | days_active
target_value  numeric(18,2)
deadline      date NULL
achieved_at   timestamptz NULL
```
`current_value` **não** é coluna: é derivado. Ver §4.3-C para a fonte de cada métrica.

#### `goal_entries`: progresso manual de meta
Só existe para métricas que não podem ser derivadas de outra tabela.
```
id            uuid PK
goal_id       uuid FK -> goals ON DELETE CASCADE
occurred_at   date
value         numeric(18,2)
note          text NULL
```

#### `airdrop_claims`: quando o token cai
```
id                uuid PK
user_id           uuid FK -> users
project_id        uuid FK -> projects   ─┐ FK composta ->
account_id        uuid FK -> accounts   ─┘ project_accounts
received_at       date
token_symbol      text
token_amount      numeric(36,18)
price_usd         numeric(18,8)   -- preço no momento do registro
value_usd         numeric(18,2)   -- token_amount * price_usd, congelado
```
Tabela própria em vez de um `type` de transação: tem campos que não cabem no modelo
de transação (símbolo, quantidade com 18 casas). O P&L soma as duas fontes.

#### `import_batches`: rastro de cada importação
```
id             uuid PK
user_id        uuid FK -> users
filename       text
imported_at    timestamptz
row_count      integer
created_projects  integer
created_accounts  integer
status         enum   -- concluida | revertida
```
Permite desfazer uma importação inteira sem tocar nos lançamentos manuais.

### 4.3. Três decisões de integridade

**A. `account_id` é NOT NULL nas tabelas de movimento.**
Na versão anterior era nullable. Consequência: linhas órfãs que aparecem no total do
projeto mas em nenhuma linha da tabela conta-por-conta: os dois números não fecham e não
existe forma de descobrir de qual conta o dinheiro saiu. Na sua planilha, toda linha já tem
conta preenchida. Tornar obrigatório elimina a classe inteira de bug.

**B. FK composta para `project_accounts`.**
Com `project_id` e `account_id` como FKs independentes, nada impede registrar uma transação
para um par que não existe: dinheiro numa conta que nunca foi vinculada àquele projeto.

```sql
FOREIGN KEY (project_id, account_id)
  REFERENCES project_accounts (project_id, account_id)
```

Mantém as duas colunas (queries por projeto continuam sem join) **e** garante que o par
existe. Efeito colateral desejável: vincular a conta ao projeto vira passo explícito, então
a tabela conta-por-conta nunca fica desatualizada.

**C. Fonte de cada métrica de meta.**
Na versão anterior `goals.metric = volume_usd` não tinha de onde sair: volume de trading
não se deriva de depósito. Furo corrigido:

A tabela abaixo é do desenho original e **já não descreve o sistema**. Fica registrada
porque enganou: ela cita `balance_snapshots`, uma tabela que foi desenhada aqui e nunca
chegou a existir, e essa citação foi lida um ano depois como se a funcionalidade estivesse
pronta (ver §14.9-B).

| métrica | fonte planejada em 2025 | virou |
|---|---|---|
| `volume_usd` | `transactions` tipo `volume_traded` | `goal_entries` (§14.10) |
| `balance_usd` | `balance_snapshots` | `goal_entries`; a tabela nunca existiu |
| `tx_count` | `transactions` | `goal_entries` (§14.10) |
| `days_active` | `transactions` | `goal_entries` (§14.10) |
| `points` | (entrou em 2026-10) | `goal_entries` |

Hoje **toda** meta soma os próprios lançamentos, qualquer que seja a métrica. O motivo está
em §14.10.

O valor é guardado do mesmo jeito em todas (centésimos), mas só `volume_usd` e `balance_usd`
são dinheiro: as outras são contagens e aparecem sem "$" (`lib/metas.ts`). Até a meta de
pontos entrar, toda meta era mostrada em dólar, inclusive "Nº de transações".

### 4.4. Programas de pontos

Muitos projetos distribuem pontos antes do token. O acompanhamento é análogo ao do saldo
em dólar: a plataforma mostra um **acumulado**, não um extrato, então o que se registra
é a foto do total e o ganho do período sai da diferença entre duas fotos.

```
projects.points_label   text NULL   -- "Pontos", "XP", "Marks"
                                    -- NULL = o projeto não tem programa
```

#### `points_snapshots`
```
id           uuid PK
user_id      uuid FK -> users
project_id   uuid FK -> projects   ─┐ FK composta ->
account_id   uuid FK -> accounts   ─┘ project_accounts
taken_at     date NOT NULL
points       numeric(24,4) NOT NULL
note         text NULL
unique(project_id, account_id, taken_at)   -- uma medição por dia por par
```

**Pontos nunca são somados entre projetos.** Mil pontos de um projeto e mil de outro são
unidades distintas; somá-los não produz informação. Só existe agregação **dentro** de um
projeto, entre suas contas. Por isso não há indicador de "total de pontos" em lugar
nenhum da interface: o que se compara entre projetos é a **variação**, não o acumulado.

**Aritmética separada** (`lib/points.ts`, não `lib/money.ts`): escala de 4 casas em vez de
2, valores muito maiores, e, o mais importante, ponto nunca entra em aporte, exposição,
P&L ou ROI. Compartilhar o tipo `Cents` abriria a porta para somar ponto com dinheiro sem
que o compilador reclamasse.

**Comparação conta a conta.** As contas nem sempre são medidas no mesmo dia. Comparar o
total de duas datas misturaria contas medidas em momentos diferentes; a variação é
calculada por conta e só depois somada.

---

---

## 5. Cálculo financeiro

Definições explícitas, para não haver ambiguidade na implementação:

```
Aportado         = SUM(transactions.amount_usd) WHERE type = 'deposit'
Retirado         = SUM(transactions.amount_usd) WHERE type = 'withdrawal'
Taxas            = SUM(transactions.amount_usd) WHERE type = 'fee_gas'
P&L de trades    = SUM(transactions.amount_usd) WHERE type = 'trade_pnl'
Airdrops         = SUM(airdrop_claims.value_usd)

Exposição atual  = SUM( último balance_snapshot de cada (project, account) )

Resultado        = (Retirado + Exposição atual + Airdrops) − Aportado − |Taxas|
ROI              = Resultado / Aportado
```

`volume_traded` **não entra em nenhuma dessas contas**: é métrica de atividade, não de
caixa. Somá-lo inflaria o capital investido.

**Aritmética decimal, nunca float.** Coluna `numeric(18,2)` no Postgres; o Drizzle
devolve `numeric` como *string*, o que é bom: evita a conversão implícita pra float.
Os cálculos acontecem em centavos (inteiros) em `lib/money.ts` e só viram string
formatada na renderização.

**Datas sem timezone.** Todo campo de "quando aconteceu" é `date`, não `timestamptz`.
Um depósito feito dia 25/06 é dia 25/06 independentemente do fuso do servidor da Vercel.
Só `created_at` e `completed_at` (instantes de sistema) usam `timestamptz`.

---

## 6. Motor de recorrência

Tarefas recorrentes precisam virar ocorrências concretas ("check-in da conta brave,
28/07"). Duas abordagens possíveis:

| | Cron job | **Materialização preguiçosa** (escolhida) |
|---|---|---|
| Como funciona | Job diário cria as ocorrências | Ao abrir o painel, calcula o que deveria existir e cria o que falta |
| Infra extra | Sim (Vercel Cron / worker) | Não |
| Falha silenciosa | Job cai, ocorrências somem | Impossível: sempre recalcula |
| Custo | Roda mesmo sem uso | Só quando você abre |

Fluxo: ao carregar `/tarefas`, para cada `task` ativa, expandir pelas contas vinculadas ao
projeto, calcular as datas devidas na janela `[hoje − 7d, hoje + 30d]` e fazer um
`INSERT ... ON CONFLICT DO NOTHING`. A constraint `unique(task_id, account_id, due_date)`
garante idempotência: o mesmo princípio que você usou no EcoBot.

Lógica isolada em `lib/recurrence.ts` como função pura → testável no Vitest sem banco.

---

## 7. Importação da planilha

### 7.1. Mapeamento

O CSV exportado do Sheets tem `Data | Projeto | Conta / Wallet | Ação Realizada | Valor | Status`.
Cada linha vira **um de dois destinos diferentes**, decidido pela ação:

| Ação Realizada | Destino | Tipo |
|---|---|---|
| `Depósito na Plataforma` | `transactions` | `deposit` |
| `Perda em Trade` | `transactions` | `trade_pnl` (valor negativo) |
| `Saldo Atualizado` | `transactions` | **diferença** para o saldo anterior |
| não reconhecida | fila de revisão | usuário decide |

O ponto não óbvio está na terceira linha. No modelo de livro-razão (revisão 6) não existe
registro de saldo, então uma linha de `Saldo Atualizado` vira o **movimento que explica a
diferença** em relação ao que já estava lançado. É o problema 2.2 sendo resolvido no
momento da importação, e não copiado para dentro do sistema.

Também é feito upsert automático:
- cada `Projeto` distinto → `projects` (por `unique(user_id, name)`)
- cada `Conta / Wallet` distinta → `accounts` (por `unique(user_id, label)`)
- cada par distinto → `project_accounts`

Parsing: data em `dd/mm/yyyy`, valor com `$` e vírgula/ponto tolerados.

### 7.2. Idempotência

Importar o mesmo arquivo duas vezes não pode duplicar nada:

```
dedupe_key = sha256(occurred_at | project | account | action | amount | linha)
```

Gravado com `ON CONFLICT (user_id, dedupe_key) DO NOTHING`. Rodar de novo é seguro por
construção: mesma escolha do EcoBot, aplicada a outro contexto.

### 7.3. Fluxo de duas etapas

O importador **nunca escreve direto**. Etapa 1 faz o parse e devolve uma prévia: o que será
criado, o que será ignorado como duplicata, quais linhas não foram reconhecidas. Etapa 2
grava, dentro de uma transação de banco, com `import_batch_id` em cada registro.

Se algo sair errado, `import_batches` permite reverter o lote inteiro sem tocar nos
lançamentos manuais.

### 7.4. Por que isso vale mais que os 15 minutos de digitação

Parsing tolerante, upsert idempotente, prévia antes de gravar e undo transacional é um
conjunto de problemas que aparece em entrevista com frequência: e o histórico entra
correto de uma vez, em vez de re-digitado com erro de dedo.

---

## 8. Estrutura de pastas

```
airdrop-tracker/
├── app/
│   ├── layout.tsx                    # shell, navegação
│   ├── page.tsx                      # Dashboard geral
│   ├── tarefas/page.tsx              # "O que fazer hoje"
│   ├── contas/page.tsx               # gestão de carteiras/perfis
│   ├── importar/page.tsx             # upload + prévia + confirmação
│   └── projetos/
│       ├── page.tsx                  # lista de projetos
│       └── [slug]/
│           ├── page.tsx              # visão geral + tabela conta por conta
│           ├── historico/page.tsx    # log de transações
│           └── airdrop/page.tsx      # registro do que foi recebido
│
├── actions/                          # "use server": mutações
│   ├── transactions.ts
│   ├── projects.ts
│   ├── accounts.ts
│   ├── tasks.ts
│   ├── claims.ts
│   └── import.ts
│
├── db/
│   ├── schema.ts                     # Drizzle
│   ├── index.ts                      # conexão Neon
│   └── queries/                      # leitura + agregação
│       ├── dashboard.ts
│       ├── projects.ts
│       ├── tasks.ts
│       └── finance.ts
│
├── lib/
│   ├── validators.ts                 # schemas Zod
│   ├── money.ts                      # aritmética decimal
│   ├── recurrence.ts                 # motor de recorrência (puro)
│   ├── csv-parser.ts                 # parse + mapeamento (puro)
│   └── auth.ts                       # getCurrentUserId()
│
├── components/
│   ├── ui/                           # shadcn
│   └── ...
└── tests/
```

### Camadas

```
React Server Components  →  lê direto de db/queries (sem API intermediária)
Client Components        →  chamam Server Actions
Server Actions           →  validam com Zod, chamam db/queries, revalidatePath()
db/queries               →  regras de negócio e agregações (Drizzle)
Drizzle                  →  SQL
Neon Postgres
```

Duas regras:

1. **Nenhum componente chama Drizzle diretamente.** Toda leitura passa por `db/queries`,
   toda escrita por `actions/`. Mantém a lógica de negócio testável e fora do React.
2. **Todo arquivo em `db/` começa com `import 'server-only'`.** No App Router não existe
   fronteira física entre cliente e servidor: um import errado num Client Component
   empacota a string de conexão do Neon no bundle do navegador. O pacote `server-only`
   transforma isso em erro de build.

**Funções puras isoladas:** `lib/recurrence.ts`, `lib/csv-parser.ts` e `lib/money.ts` não
tocam banco nem React. São onde mora a lógica que erra silenciosamente, e onde os testes do
Vitest dão mais retorno.

---

## 9. Identidade, isolamento e perfis compartilhados

### 9.1. Isolamento

Todas as tabelas raiz têm `user_id` desde a primeira migração. Enquanto não há login, a
identidade vem de variável de ambiente; com o Auth.js, da sessão. Trocar isso é trocar
uma função: nenhuma query, nenhuma tabela, nenhuma migração.

### 9.2. Perfil compartilhado

A ferramenta não é só individual: cada pessoa administra o próprio farming e pode abrir o
perfil para os outros membros **em modo leitura**. Ninguém edita o perfil de ninguém.

Isso descarta um audit log ("quem alterou o quê"): como só o dono escreve nos próprios
registros, o autor de qualquer alteração é sempre o dono. O `user_id` já responde a
pergunta; uma tabela de auditoria seria redundante.

Em compensação, introduz uma distinção que o modelo de dono único não tinha:

| | Significado |
|---|---|
| **viewer** | quem está com a sessão aberta |
| **owner** | de quem são os dados sendo exibidos |

Toda leitura passa a precisar dos dois. Hoje `db/queries` assume `viewer === owner` e
filtra por `getCurrentUserId()`; na fase 6 passa a receber `ownerId` explicitamente e a
consultar a permissão. É a mudança de maior alcance da fase, e o motivo de estar
registrada antes de começar.

**Decisões tomadas:**

- **Só membros logados.** Sem sessão, o perfil não abre: nem com o link. Evita
  indexação por buscador e mantém a lista de quem tem acesso sob controle.
- **Todos podem compartilhar**, não só o dono da comunidade. `is_shared` é do usuário.
- **Visibilidade por campo**, não um interruptor único. Cada `show_*` é uma decisão
  separada porque os riscos são muito diferentes entre si.

**Sobre `show_wallets`, que nasce desligado.** Rótulo de conta e endereço de carteira
foram separados de propósito. O rótulo (`chrome (Perfil 1)`) comunica a estratégia
multi-conta, que é o conteúdo útil para a comunidade, e não expõe nada. O endereço
(`0x…`) permite a qualquer visitante ler todo o histórico on-chain, estimar patrimônio e
 o mais grave no contexto: **correlacionar as contas entre si**. Vários projetos usam
análise de cluster para desqualificar farming multi-conta; publicar os endereços juntos
entrega esse agrupamento pronto. Continua sendo escolha do usuário, mas exige um ato
explícito.

### 9.3. Papel e fila de aprovação

O controle de acesso escolhido é **cadastro livre com aprovação manual**: qualquer pessoa
cria conta e fica em `pendente` até ser liberada. Isso introduz duas coisas que o modelo
não tinha.

**Papel.** Alguém precisa aprovar, e essa pessoa vê dados que os demais não veem: a lista
de quem pediu acesso, com e-mails. `users.role` (`admin` | `membro`) resolve, e a rota de
administração exige `admin` **no servidor**: esconder o link do menu não é controle, é
decoração.

```
users.role   enum default 'membro'   -- admin | membro
```

#### `members`: solicitações de acesso
Na fase de backend isto se funde a `users`: a solicitação vira o próprio usuário com
`status`. Enquanto não há login, existe como coleção separada para desenhar a tela.
```
id            uuid PK
name          text
email         text unique
status        enum         -- pendente | aprovado | recusado
registered_at date
reviewed_at   date NULL
note          text NULL    -- por que foi recusado; visível só para o admin
```

**Recusa não apaga o registro.** Some da fila mas fica no histórico, por dois motivos:
quem foi recusado não reaparece como cadastro novo, e a decisão pode ser revista com o
motivo à vista.

#### O primeiro administrador

A tela de aprovação exige um admin logado: então a conta que aprova não pode depender de
aprovação. Sem resolver isso, ninguém entra nunca.

| Abordagem | Problema |
|---|---|
| Primeiro cadastro vira admin | Quem descobrir a URL antes do dono assume o sistema |
| Promover por SQL na mão | Funciona, mas depende de lembrar o comando e de acesso ao banco |
| **`ADMIN_EMAIL` em variável de ambiente** | Escolhida |

```
ADMIN_EMAIL="voce@exemplo.com"
```

Quem se cadastrar com esse e-mail nasce `role: "admin"` e `status: "aprovado"`. A
variável só identifica o dono: **não guarda senha**, que continua sendo escolhida no
cadastro e gravada como hash.

Três propriedades que fizeram a escolha:

1. **Só quem controla o ambiente decide.** Variável de ambiente não é adivinhável nem
   alcançável pela aplicação.
2. **Não há janela de exposição.** A regra vale desde o primeiro deploy, diferente de
   "primeiro cadastro vira admin", que abre uma corrida contra desconhecidos.
3. **Mudar a variável não rebaixa ninguém.** O papel fica gravado no banco; a variável só
   atua no momento do cadastro. Para trocar de administrador, altera-se o papel no banco.

`npm run db:seed` cria a conta antecipadamente com `password_hash` nulo: a senha é
definida no primeiro acesso. O script não pede nem aceita senha: senha em variável de
ambiente ou em argumento de linha de comando termina no histórico do shell.

**Revogar acesso e reconsiderar recusa são a mesma operação**: devolver para `pendente`,
limpando a decisão anterior. Uma função só, dois botões.

### 9.4. Onde a autorização é aplicada

```
Rota /u/[handle]
   ↓
resolverAcesso(viewer, handle)  →  { ownerId, podeEditar, campos } | 404
   ↓
db/queries.*(ownerId, …)        →  filtra por ownerId, respeita `campos`
   ↓
Server Actions                  →  RECUSAM se viewer !== ownerId
```

Duas regras que não podem ser confundidas:

1. **Esconder botão de editar na interface não é segurança.** É conforto visual. A
   verificação que vale é a da Server Action, no servidor, comparando `viewer` com o dono
   do registro que está sendo alterado. Um perfil em modo leitura que só oculta botões
   continua editável por quem souber montar a requisição.
2. **Campo escondido não é campo filtrado.** Se `show_values` está desligado, os valores
   não podem ser enviados ao cliente e apenas ocultados por CSS: precisam não sair da
   query. Caso contrário estão no HTML, visíveis a qualquer um que abra o inspetor.

Na fase 6 entra uma suíte que, para cada rota e cada Server Action, tenta agir como outro
usuário e espera falha: incluindo o caso do visitante de perfil compartilhado tentando
escrever. Row Level Security do Postgres fica como reforço opcional: com Server
Components a query já nasce no servidor com o id da sessão, e RLS adiciona complexidade
de conexão no Neon sem substituir os testes.

---

## 10. Fases de implementação

| Fase | Entrega | Estado ao fim |
|---|---|---|
| **0** | Setup: Next 16, TS strict, Drizzle, Neon, Tailwind, shadcn, Vitest, deploy Vercel | App no ar, vazio |
| **1** ✅ | `users`, `accounts`, `projects`, `project_accounts`, `transactions`, `balance_snapshots` + CRUD + Dashboard geral | Números batendo |
| **2** | Importação da planilha: parser, prévia, gravação transacional, undo | **Histórico dentro, planilha aposentada** |
| **3** | Aba do projeto: informações, tabela conta por conta, histórico filtrável | Navegação completa |
| **4** | `tasks` + `task_occurrences` + motor de recorrência + painel "O que fazer hoje" | Deixa de ser só registro |
| **5** | `goals` + `goal_entries` + `airdrop_claims` + P&L completo e gráficos | Ciclo fechado |
| **6** ✅ | Auth.js, cadastro, isolamento por usuário + testes de vazamento | Cada um com seu perfil |
| **7** | Auth.js, fila de aprovação, papel de admin | Comunidade entra |
| **8** | Perfis compartilhados: `/u/[handle]`, `profile_settings`, modo leitura | Comunidade acompanha |
| **9** | Catálogo de projetos: `catalog_projects`, publicação, aba de descoberta e adoção por cópia (§13) | Ninguém cadastra do zero |

A importação virou fase 2 (logo após a fundação) e não uma etapa final: é o que permite
parar de manter as duas coisas em paralelo. Fases 1+2 são o MVP real.

---

## 11. Decisões registradas

1. **Fluxo separado de saldo** (`transactions` vs `balance_snapshots`): sem isso, todo
   somatório financeiro fica errado.
2. **Conta é entidade global**, não string por linha: permite visão transversal por
   carteira.
3. **`account_id` NOT NULL + FK composta para `project_accounts`**: impede movimento
   órfão e movimento em par inexistente.
4. **`user_id` desde o dia 1**: evita migração dolorosa na fase 6.
5. **Valores derivados não são armazenados** (`goals.current_value`, saldos agregados):
   evita divergência quando um registro antigo é editado.
6. **Toda métrica de meta tem fonte declarada** (§4.3-C): meta sem fonte é meta que não
   atualiza.
7. **Recorrência preguiçosa em vez de cron**: sem infra extra, idempotente por constraint.
8. **Importação idempotente com prévia e undo**: reimportar é seguro por construção.
9. **`numeric` + centavos inteiros, nunca float**: sem erro de arredondamento.
10. **`date` para eventos, `timestamptz` só para instantes de sistema**: imune a fuso do
    servidor.
11. **`server-only` em toda a camada de dados**: impede vazamento de credencial no bundle.
12. **Server Actions em vez de tRPC**: tRPC já comprovado no LVL; aqui o ganho é Next.js.
13. **Sem tabela de auditoria**: como só o dono escreve nos próprios registros, o autor
    de qualquer alteração é sempre o dono; `user_id` já responde "quem". Auditoria só
    faria sentido se várias pessoas editassem o mesmo perfil.
14. **`viewer` separado de `owner`** (§9.2): ler o perfil de outra pessoa quebra a
    premissa de dono único; as queries recebem `ownerId` em vez de assumir a sessão.
15. **Visibilidade por campo, com endereço de carteira à parte**: rótulo de conta ensina
    a estratégia sem custo; endereço permite correlacionar as contas entre si e pode
    queimar o farming. São decisões diferentes e ficam em chaves diferentes.
16. **Pontos com tipo e aritmética próprios** (§4.4): unidade por projeto, escala
    diferente e nunca somáveis entre si nem com dinheiro; o tipo separado impede a soma
    indevida em tempo de compilação.
17. **Autorização no servidor, não na interface**: esconder o botão de editar é conforto
    visual; a recusa que vale é a da Server Action. Campo não permitido não sai da query,
    em vez de sair e ser ocultado por CSS.
18. **Sem branch `dev` nem ambiente de preview hospedado**, com um desenvolvedor só (§11.1).

### 11.1. Por que não existe branch `dev`

O fluxo é `main` direto para produção. A alternativa considerada era manter uma branch
`dev` com deploy próprio na Vercel, apontando para o banco de desenvolvimento.

**Descartado enquanto o projeto tiver um desenvolvedor.** A separação por branch resolve
problemas que nascem de trabalho simultâneo: revisar o que outra pessoa escreveu antes de
ir para produção, segurar uma entrega enquanto outra é corrigida, evitar que dois trabalhos
inacabados se misturem. Nada disso existe aqui, e o ganho concreto restante seria abrir o
sistema em outro aparelho.

O que **não** foi descartado é a separação de dados: `production` e `dev` são bancos
distintos desde o começo (§ ambientes), e é isso que impede um teste de tocar dado real.
Branch é sobre organizar trabalho; banco separado é sobre proteger dado. Só o segundo é
inegociável para uma pessoa.

**Custo assumido, registrado para não ser esquecido:** o servidor local não é idêntico à
produção. Ele roda sem otimização de build, o cache do Next se comporta de outro jeito e a
latência até o banco é diferente. Alguns defeitos aparecem só no ambiente hospedado, e hoje
quem faz esse papel de verificação final é o próprio deploy de produção.

**Quando essa decisão deve ser revista:** no dia em que uma segunda pessoa escrever código,
ou quando houver usuários o bastante para que um defeito em produção custe mais que o tempo
de manter o ambiente extra.

---

## 13. Catálogo de projetos da comunidade

**Implementado no Marco 48 (DEVLOG), com um desvio do plano abaixo:** a curadoria não
tem tela própria. Quem administra publica direto do projeto que já tem, com um botão
"Destacar para a comunidade" que copia os campos ali mesmo, em vez de cadastrar a
entrada do catálogo do zero numa tela separada. O resto do desenho, cópia em vez de
vínculo, autorização por papel, entrada independente do projeto de origem, ficou como
descrito a seguir.

### 13.1. O problema

Hoje cada pessoa que entra recebe uma tela vazia e precisa cadastrar do zero cada projeto
que farma, caçando link de Discord, documentação e data prevista de TGE. Esse trabalho é
idêntico para todo mundo, e é feito uma vez por pessoa.

A proposta inverte isso: quem administra cadastra o projeto uma vez, ele aparece num
catálogo para a comunidade, e quem farma aquele projeto o adiciona aos próprios com um
clique, passando a registrar aportes, histórico e tarefas normalmente.

### 13.2. A separação que o modelo atual não tem

Os campos de `projects` hoje convivem numa tabela só porque só existia um dono. A proposta
os divide segundo a natureza de cada um:

| Editorial (igual para todos) | Pessoal (de cada um) |
|---|---|
| nome, categoria, chain | status: ativo, pausado, descartado |
| site, Discord, Twitter, docs | prioridade |
| data prevista de TGE | anotações |
| rótulo do programa de pontos | aportes, tarefas, metas, pontos, recebimentos |

O Discord do Meridian é o mesmo para qualquer pessoa; o status "pausado" é de quem pausou.
Sem essa divisão, o catálogo não teria como existir.

### 13.3. Decisão: cópia, não vínculo

Ao adotar, os campos do catálogo são **copiados** para um projeto novo da pessoa, que passa
a ser dela por inteiro. Quem administra não altera mais nada ali depois.

O vínculo foi considerado primeiro, com o argumento de que corrigir a data de TGE uma vez
alcançaria todo mundo. Foi descartado por uma razão que pesa mais: **o projeto adotado é da
pessoa**. Ela deve poder renomear, corrigir a rede, ajustar o que quiser, e o curador não
deve conseguir mexer em nada que já esteja no espaço de outro usuário. Um projeto que muda
sozinho porque alguém editou em outro lugar é um comportamento difícil de explicar para
quem está olhando os próprios números.

**Custo aceito:** corrigir um link no catálogo não alcança quem já adotou. O catálogo passa
a valer pelo que economiza no cadastro inicial, que é onde estava a dor, e não por manter
todo mundo sincronizado.

**O que isso simplifica.** Com cópia, o pior problema do desenho anterior deixa de existir:
não há mais o risco de uma ação administrativa alcançar dados financeiros de terceiros,
porque não sobra nenhuma dependência entre a entrada do catálogo e o projeto adotado.
Arquivar ou apagar do catálogo não toca em ninguém.

### 13.4. Tabelas

```
catalog_projects            entrada curada, sem dados financeiros
  id, slug, name, category, chain, points_label,
  website_url, discord_url, twitter_url, docs_url,
  expected_tge_date, summary,
  created_by      -> users.id (sempre um admin)
  published_at    null = rascunho, só o autor enxerga
  archived_at     sai do catálogo sem apagar histórico de curadoria

projects                    farming de uma pessoa (tabela atual, sem mudança
                            de comportamento)
  + adopted_from_id         referência histórica: de qual entrada veio.
                            ON DELETE SET NULL, e nada depende dela para exibir
  + unique (user_id, adopted_from_id)
```

`adopted_from_id` não é usada para ler nada: serve para não oferecer duas vezes o mesmo
projeto a quem já adotou, e para saber quantas pessoas pegaram cada entrada. Todo campo
exibido vive na linha da própria pessoa.

A unicidade impede adotar o mesmo projeto duas vezes. Múltiplas carteiras no mesmo projeto
já são resolvidas por `project_accounts`, não por projetos repetidos.

### 13.5. O que a cópia elimina

Vale registrar o que **não** precisa ser construído por causa desta escolha, porque era a
parte mais delicada do desenho com vínculo:

- Nenhuma regra impedindo excluir uma entrada adotada por outras pessoas.
- Nenhuma desnormalização defensiva de campos para o caso de a origem sumir.
- Nenhuma decisão sobre o que acontece com quem adotou quando o curador despublica.
- Nenhuma leitura com duas origens possíveis por campo.

O projeto adotado é indistinguível de um projeto criado à mão, e todo o código de leitura,
edição e exclusão que já existe continua valendo sem exceção.

### 13.6. Autorização

| Ação | Quem |
|---|---|
| Criar, editar, publicar e arquivar no catálogo | Apenas `admin` |
| Ler entradas publicadas | Qualquer membro aprovado |
| Adotar | Qualquer membro aprovado, para si mesmo |

Publicar é um ato explícito: criar um projeto continua privado por padrão. Sem isso,
qualquer teste ou projeto que ainda não se queira sinalizar apareceria para a comunidade.

A adoção cria uma linha em `projects` do próprio usuário, então todo o isolamento existente
continua valendo sem mudança: ninguém enxerga o farming de ninguém, só a entrada do
catálogo é compartilhada.

### 13.7. Fora do escopo desta proposta

- **Tarefas sugeridas junto do projeto.** Aumentaria bastante o valor para a comunidade e
  também o tamanho da entrega. Fica para depois de o catálogo existir.
- **Sincronizar correções com quem já adotou** (ver 13.3): descartado, não adiado.
- **Catálogo aberto a contribuição de membros.** Só admin publica; curadoria é o produto.


---

## 14. Suporte e feedback

### 14.1. O problema

Quando algo quebra, o relato chega por fora e sem contexto: "está dando erro ao lançar".
Descobrir o que aconteceu exige perguntar em qual tela, o que foi digitado e quando, e cada
ida e volta custa horas.

O caso do tipo "Outro" ilustra o custo. O relato foi "não está salvando", e o defeito era
outro: salvava e não movia nenhum número. Só ficou claro consultando o banco e encontrando
dois lançamentos idênticos, sinal de que a pessoa tentou duas vezes. Um formulário dentro
do sistema teria trazido a tela de origem e a versão junto, e o diagnóstico começaria do
lugar certo.

### 14.2. O que o formulário anexa sozinho

É isto que justifica construir em vez de pedir um e-mail:

| Campo | Origem | Por que importa |
|---|---|---|
| `user_id` | Sessão, nunca o formulário | Identifica sem perguntar, e permite responder |
| `rota` | Tela onde o botão foi clicado | Metade dos relatos se resolve sabendo só isso |
| `versao` | Changelog no momento do envio | Distingue defeito já corrigido de defeito atual |
| `created_at` | Servidor | Cruza com o que foi publicado naquele dia |

```
feedback
  id            uuid
  user_id       -> users.id, ON DELETE CASCADE
  tipo          bug | duvida | sugestao
  mensagem      text
  rota          text
  versao        text
  created_at    timestamptz
  lido_em       timestamptz, nulo enquanto não aberto
  resolvido_em  timestamptz, nulo enquanto em aberto
```

### 14.3. Caixa de entrada, não sistema de tickets

Responder **dentro** do sistema exigiria thread de mensagens, estado de conversa, tela de
resposta para quem administra, tela de leitura para quem enviou e um segundo contador
avisando que houve resposta. Cerca de três vezes o trabalho.

Descartado por uma razão que vale registrar: **não acrescenta nada tecnicamente**. O
projeto já tem três filas com o mesmo desenho (aprovação de membro, pedido de senha e este
feedback), e todas usam autorização por papel, estado pendente/resolvido e isolamento por
usuário. A quarta seria repetição.

A resposta sai por e-mail, que **já está no cadastro**. A tela de suporte oferece um
`mailto:` com destinatário, assunto e o relato citado no corpo: responder vira escrever e
enviar, sem procurar o endereço nem copiar o texto. O atrito de responder é o que decide se
as respostas acontecem.

### 14.4. Como quem administra fica sabendo

Contador de não lidos no menu lateral, visível apenas para admin.

É o conserto de uma lacuna que já existe: os pedidos de senha (§ recuperação) só aparecem
para quem abre a tela de membros. Uma fila que depende de alguém lembrar de olhar é uma
fila que acumula.

### 14.5. A conta pública pode enviar

A conta de demonstração está no README, então qualquer visitante pode escrever. Foi
decidido **aceitar e marcar**, em vez de bloquear: quem experimenta sem cadastro também tem
o que dizer, e é justamente quem esbarra nas arestas do primeiro uso.

O risco disso é volume. A defesa é um limite de envios por conta por dia, na mesma linha do
limite de pedidos de senha: sem ele, uma pessoa mal-intencionada enche o banco em minutos e
a caixa deixa de ser utilizável.

### 14.6. Apagar só depois de resolver

A exclusão de um relato existe, e aparece **apenas para os já resolvidos**. Não é restrição
por restrição: obriga um passo entre receber e descartar, e impede apagar algo antes de ler.

Sem volta, como toda exclusão do sistema: o texto não fica guardado em lugar nenhum. Por
isso a confirmação diz o que se perde, em vez de perguntar "tem certeza?".

### 14.7. Fora do escopo desta proposta

- **Anexar imagem.** Exige upload e armazenamento, e a maior parte dos relatos se resolve
  com texto mais o contexto automático.
- **Status visível para quem enviou.** Só faz sentido havendo resposta pelo sistema, que foi
  descartada em 14.3.
- **Categorias além das três.** Refinar depois de ver o que realmente chega, em vez de
  adivinhar agora.

---

## 14.8. Cores: a marca não substitui o significado

O produto é **Level Pro** (antes LVL Airdrops), ligado à marca do cliente, cuja identidade é azul. O sistema
usa verde como cor primária desde o começo. As duas convivem com papéis separados, e a
separação é a decisão:

| | Onde vale |
|---|---|
| **Azul (marca)** | Símbolo, ícone da aba, tela de entrada, anel de foco, estilização |
| **Verde (domínio)** | Resultado positivo, ganho, conclusão, capital |
| **Vermelho (domínio)** | Prejuízo, atraso, exclusão |

Trocar o sistema inteiro por azul seria o caminho óbvio ao adotar a marca, e quebraria a
leitura construída em cada tela: **aqui o verde não é decoração, é vocabulário.** Ele se
opõe ao vermelho num par que a pessoa lê sem pensar, e que aparece em cartão, tabela,
gráfico e badge.

**O anel de foco é azul pelo mesmo raciocínio.** Ele diz onde o teclado está, não se algo
deu certo: usar verde ali fazia a cor competir com o significado que ela tem no resto do
sistema. É um tom mais claro que o do símbolo, porque o azul da marca dá 3,5:1 sobre a
superfície do cartão e a norma exige 3:1 para indicador de foco. Passar raspando num item
de acessibilidade é o mesmo que não passar; o tom escolhido dá 5,2:1.

A regra que fica: cor com significado no domínio não é reaproveitável para identidade
visual. Se um dia a marca precisar dominar mais, o caminho é ampliar o azul em superfícies
neutras (fundos, bordas, destaques de navegação), nunca substituindo o par verde/vermelho.

---

## 14.9. Medir a cor na saída, não na fonte

O nome do perfil realçava em verde ao passar o mouse, contrariando a regra de §14.8. A
troca por azul parecia trivial e não foi, porque `--brand` não serve para texto: como cor
de superfície ele funciona, e como palavra escrita reprova por pouco no contraste.

Nasceu daí `--brand-legivel`, o mesmo azul mais claro, para texto. Ele existe separado de
`--ring` por significado, não por cor: os dois têm o mesmo valor hoje, mas respondem a
exigências diferentes (4,5:1 para texto, 3:1 para indicador de foco), e um mudar não deve
arrastar o outro.

O erro que valeu a lição foi outro. A primeira medição converteu `oklch` para sRGB à mão e
errou a conta, dizendo que o azul da marca dava 2,6:1 quando dá 4,28:1, e que o azul do
anel dava 3,73:1 quando dá 6,33:1. Confiando nela, a escolha teria sido um azul-céu quase
branco, resolvendo com folga um problema muito menor do que a conta anunciava, e trocando
a cor da marca por outra que já não a lembra.

**A regra que fica: medir sobre o CSS compilado, que é o que o navegador recebe.** A fonte
está em `oklch`, o navegador lê `lab()`, e há um hex de reserva; entre a intenção escrita e
o pixel exibido há uma conversão que não se confere de cabeça. O mesmo cálculo achou de
quebra um contraste reprovado no atalho "pular para o conteúdo", que ninguém veria porque
ele só aparece com o teclado.

| Onde | Antes | Agora |
|---|---|---|
| Nome do perfil (hover) | verde | 6,33:1 escuro, 7,94:1 claro |
| Cartão de projeto e chips (hover) | verde | azul da marca na borda |
| Links | verde | 7,15:1 escuro, 7,59:1 claro |
| Espera de aprovação e troca de senha | verde | azul: nenhuma das duas é sucesso |
| Pular para o conteúdo | verde | 7,15:1 escuro, 7,59:1 claro |

O verde ficou onde significa algo: depósito no histórico, projeto distribuído, barra de
progresso de meta. É a fronteira de §14.8 aplicada, e não uma troca de paleta.

## 14.9-B. O que é saldo, e como o dinheiro sai dele

A exposição é a soma dos lançamentos de caixa: depósito, retirada, rendimento, resultado de
trade e `other`. **Não há outra fonte.** Um depósito em token entra pelo valor em dólar
lançado, e fica nele: o sistema não revaloriza posição por preço de mercado (§14.12).

Isso precisa estar escrito porque a ausência de outra fonte já foi esquecida. Uma mudança
tirou `trade_pnl` do saldo com a justificativa de que "o saldo real é conferido na
plataforma e lançado à parte". O lançamento à parte não existe: `balance_snapshots` foi
desenhada em §4.3-C, nunca implementada, e ficou na documentação parecendo pronta. O efeito
foi imediato e grande: uma venda de token de US$ 7.380, registrada como `trade_pnl`,
desapareceu do saldo sem ter saído da conta. Revertido no mesmo dia.

A regra que vale, e que a legenda do campo agora diz em voz alta:

> Lucro soma ao saldo, prejuízo desconta, e os dois entram no resultado. Se você tirar o
> dinheiro da plataforma, isso é uma retirada.

**A simetria é o ponto**, e uma primeira redação a perdeu: ela dizia que só a retirada
tirava dinheiro da exposição. Não é verdade, e não deveria ser. Se lucro aumenta o saldo,
prejuízo tem de diminuí-lo na mesma medida, porque o dinheiro perdido operando não está mais
na plataforma. A retirada é para o dinheiro que sai **inteiro**, não para o que foi perdido.

É por isso que `direcaoDoTipo` devolve `ambos` para `trade_pnl` e o sinal digitado não é
forçado, ao contrário de depósito e retirada, que têm direção conhecida e levam o sinal
imposto por `aplicarSinalDoTipo`. Quatro testes fixam a simetria, incluindo a igualdade do
desvio para cima e para baixo.

`fee_gas` continua sendo a exceção legítima: ele sai do bolso, não da posição, e por isso
desconta do resultado sem nunca ter entrado no saldo.

## 14.9-C. Aviso de saldo que a realidade não permite

O sistema soma o que foi lançado e mostra o resultado, sem opinar. Isso é certo como regra
geral e tem um custo: **um número impossível sai na tela com a mesma cara de um número
correto.**

O caso que motivou: um projeto exibia saldo de −US$ 640, porque a perda no trade foi lançada
e o depósito que a bancou não. A conta estava certa e o número não podia existir; nada na
tela dizia isso, e a suspeita recaiu sobre o cálculo.

[`lib/consistencia.ts`](lib/consistencia.ts) detecta dois casos, em ordem de gravidade:

| caso | condição | o que costuma faltar |
|---|---|---|
| `saldo_negativo` | exposição < 0 | o depósito que bancou as perdas |
| `sem_origem` | nenhum depósito, há movimento de caixa que não é depósito, e saldo ≠ 0 | o depósito, ou o registro na aba de airdrop |

Quatro decisões dentro disso:

- **A mensagem sugere, não acusa.** O que se detecta é falta de lançamento, e quem sabe o
  que aconteceu é quem lançou. "Em geral falta o depósito" e não "você errou".
- **É derivado, nunca guardado.** O aviso some sozinho quando o lançamento aparecer, sem
  ninguém marcar nada como resolvido.
- **Âmbar, não vermelho.** Vermelho diria "você perdeu dinheiro", que é justamente o que não
  aconteceu: há um lançamento faltando. Segue §14.8.
- **Aparece antes do número, não depois.** Na aba do projeto e na visão geral o aviso vem
  acima dos indicadores, porque quem lê o total primeiro já tirou a conclusão errada.

O que **não** dispara importa tanto quanto o que dispara, e nove testes fixam os casos
limítrofes: projeto zerado por retirada (encerramento normal), só volume operado (atividade,
não dinheiro), ganho e perda que se anulam sem depósito (não há o que corrigir), taxa de gas
sozinha (não é tipo de caixa). Na base real o diagnóstico apontou 11 de 28 projetos, e
nenhum dos 17 restantes.

## 14.7-B. A visão geral deixou de repetir a lista de projetos

O painel tinha uma tabela com todos os projetos: nome, status, depositado, exposição,
resultado e contas. Ela saiu.

O motivo é duplicação. A aba Projetos mostra o mesmo dado melhor, com busca por nome
(§14.8-B), filtro por status, categoria e prioridade, e o agrupamento por status que a tabela
não reproduzia. **Duas apresentações do mesmo dado obrigam a manter as duas em dia, e a pior
envelhece primeiro:** a tabela do painel não acompanhou nenhuma das melhorias da lista.

O que o painel perde é menos do que parece. "Onde está o capital" continua ali e responde a
pergunta por projeto que a tabela respondia, com a vantagem de ordenar por quanto há em cada
um. Os quatro cartões de indicador dão o consolidado, e o aviso de saldo impossível
(§14.9-C) já nomeia os projetos que precisam de atenção, com link direto.

Ficou o convite ao primeiro projeto, exibido só quando não há nenhum. Ele era a única porta
de entrada para quem chega com a conta vazia: sem ele, o painel novo seria uma sequência de
estados vazios sem dizer o que fazer.

## 14.8-A. O card de projeto tem um número principal

Os três valores do card (depositado, exposição, resultado) respondem perguntas diferentes e
estavam com o mesmo peso, lado a lado numa linha de três. Os dois primeiros dizem quanto
entrou e quanto está lá; o terceiro diz **se valeu a pena**, que é o motivo de alguém abrir
a lista. Peso igual para perguntas de importância diferente obriga a ler as três para achar
a que interessa.

O resultado virou bloco próprio, com moldura tintada pelo sinal e seta de direção.
Depositado e exposição descem para uma linha de duas colunas.

**O bloco não é o maior destaque do card, e isso foi corrigido depois de errar.** A primeira
versão pôs o número em corpo 24 e ele passou a ser lido antes do nome do projeto, o que
inverte a ordem em que a informação é procurada: numa lista, a primeira pergunta é "qual
projeto é este". O nome subiu para corpo 18 semibold e o número recuou para o corpo do texto.
A saliência do resultado passou a vir da serif, da cor e da moldura, que bastam para achá-lo
sem disputar a leitura.

**O sinal aparece de três formas ao mesmo tempo:** cor, seta e o número com sinal explícito.
Cor sozinha não serve como indicador, e a seta some para quem não distingue verde de
vermelho. Verde e vermelho aqui são significado, não estilo, que é o uso reservado a eles em
§14.8; o azul da marca fica no avatar e no realce de foco.

Três decisões menores, cada uma com um motivo:

- **A inicial no lugar de logo.** O sistema não guarda imagem de projeto, e uma letra basta
  para o olho reencontrar a mesma linha ao rolar dezenas de cards. Tinta da marca, e não cor
  sorteada por projeto: cor aqui seria decoração.
- **Projeto sem movimento não mostra "$0,00" em destaque.** O zero num painel sugere apuração
  feita com resultado nulo, quando o que houve foi ausência de movimento. A moldura fica, com
  "sem movimento" dentro.
- **O rodapé é empurrado para a base** (`mt-auto`). A grade iguala a altura dos cards da mesma
  fileira, e sem isso o rodapé do card mais curto boiava no meio.

O redesenho encontrou um defeito anterior: o realce de foco usava `brand/60`, que dá 2,33:1
sobre o card, abaixo dos 3:1 exigidos de um indicador de foco. Passou a usar `--ring` em
opacidade cheia, com 6,33:1. O realce de mouse continua em `brand/40`, e pode: ali o ponteiro
já diz onde se está, e a exigência não se aplica.

## 14.8-B. Busca por nome na lista de projetos

Filtra ao digitar, sem botão de confirmar: com o resultado mudando a cada letra, o botão só
acrescentaria um passo. Fica acima dos chips porque responde a outra necessidade: os filtros
servem para explorar, a busca para ir direto quando já se sabe o nome.

`normalizar` (em `lib/dataset`) tira acento, caixa e espaço das pontas. Existe separada de
`slugify`, e a distinção é o que faz a busca funcionar: `slugify` produz identificador de URL
e troca espaço por hífen, então procurar "prisma dex" não acharia "Prisma DEX". Aqui só se
remove o que atrapalha a comparação; o espaço do meio fica.

O vazio da busca diz **o que foi procurado**, e não apenas que não achou: quem digitou um
nome quase certo precisa reler o que digitou para ver o engano. O botão de limpar zera busca
e chips de uma vez, porque sair de um vazio apagando campo a campo é o pior momento para
exigir precisão.

## 14.9-G. Distribuído sem recebimento registrado

Oito projetos estavam marcados como **Distribuído** e não tinham nenhum recebimento
cadastrado. São duas declarações da mesma pessoa discordando, que é a mesma natureza do
aviso de saldo impossível (§14.9-C), e por isso não precisa de heurística.

A alternativa considerada e descartada era procurar palavras como "venda" ou "token" na
descrição dos lançamentos de trade. Medida na base real, ela achava **1 caso em 30** e
dependia de como a frase tinha sido escrita naquele dia. Aviso que erra treina a pessoa a
ignorá-lo, e aí falha no dia em que estiver certo.

**Não é erro de conta**, e a diferença decide onde ele aparece. Quem lançou o valor como
resultado de trade tem o resultado correto; o que falta é o registro de token, quantidade e
preço, e a resposta para "quanto recebi de airdrop no total". Um aviso âmbar na lista, com
oito de vinte e oito projetos marcados de uma vez, competiria com o alerta que significa erro
de verdade.

A forma escolhida não é banner nenhum: é o **estado vazio da aba de airdrop dizendo a coisa
certa**. Ele dizia "O airdrop ainda não caiu" mesmo num projeto marcado como distribuído,
contradizendo o próprio status do projeto na mesma tela. Agora, quando o status diz que caiu
e não há recebimento, o texto explica o que se ganha registrando, com o botão logo acima.

Corrigir a contradição saiu mais barato que empilhar aviso, e some sozinho quando o
recebimento entrar.

## 14.4-B. Volume virou medição de acumulado

Volume era lançamento incremental: cada entrada dizia quanto tinha rodado desde a última
vez, e o total do projeto era a soma. Isso pedia à pessoa uma conta que a plataforma já faz,
e tinha um modo de falhar silencioso: um incremento esquecido some do total sem deixar
rastro, e não há como conferir contra a tela da corretora.

Agora vale o mesmo princípio dos pontos (§4.4): a plataforma mostra um **acumulado**, então o
que se registra é a foto, e o ganho do período sai da diferença entre duas fotos. É foto e
não fluxo, então tabela separada de `transactions`, que é a distinção fundadora do modelo
(§2).

`volume_snapshots` espelha `points_snapshots`, inclusive na chave única por par e por dia:
reinformar a medição do mesmo dia corrige em vez de criar uma segunda, que produziria
variação falsa entre as duas.

Três consequências:

- **`volume_traded` saiu do formulário de lançamento**, e continua na lista de rótulos. Um
  enum de banco não some porque a interface parou de oferecê-lo, e um registro antigo ainda
  precisa de nome. Que ele saiu do formulário quem garante é o compilador: o tipo de
  `TIPOS_LANCAMENTO` não contém mais o valor.
- **O formulário mostra a diferença antes de salvar.** É onde um total digitado errado
  aparece, porque um salto absurdo salta à vista ali, e não depois de gravado.
- **Total menor que o anterior é avisado, não recusado.** Acumulado não diminui, e o caso
  quase sempre é ter digitado o valor do período no lugar do total; mas recusar impediria
  corrigir uma medição anterior errada.

Os lançamentos existentes foram convertidos em medições acumuladas por
[`scripts/migrar-volume-para-medicoes.ts`](scripts/migrar-volume-para-medicoes.ts), que
confere depois de gravar que o acumulado de cada par bate com a soma dos incrementos. Em
produção: 30 lançamentos viraram 24 medições em 21 pares, com o total de cada projeto
inalterado.

## 14.7-D. O formulário espera a tela, não só o banco

`envolver`, no provider, chama a Server Action e dispara `router.refresh()` dentro de uma
transição. `router.refresh()` não devolve promessa, então a função voltava assim que o banco
respondia, e o formulário fechava ali. A tela só recebia o dado depois.

Nesse vão, o diálogo saía da frente e a tabela atrás continuava com o valor antigo. Quem
salvava via a alteração sumir junto com o formulário, e a conclusão natural é que não
gravou. Em produção o vão dura cerca de um segundo e meio; numa conexão pior, mais.

Os formulários agora esperam `salvando`, que é o pendente da transição já exposto pelo
contexto. O botão diz "Salvando…" até o dado chegar, e **quando o diálogo fecha, o que
aparece atrás já é o resultado**. A garantia deixou de ser "o banco aceitou" e passou a ser
"a tela mostra".

O fechamento é ajustado durante a renderização, e não num efeito: é o padrão que o React
documenta para reagir a uma mudança de valor, e evita o render a mais que o efeito custaria.
A condição só é verdadeira no render em que a transição termina, então não há laço.

## 14.7-C. Interrogação ao lado do número

Três números do sistema respondem perguntas parecidas e são fáceis de confundir: quanto foi
empregado, quanto está lá agora e quanto sobrou. Cada um deles já gerou dúvida legítima, e a
resposta morava só na documentação, que ninguém abre no meio de uma conferência.

`components/ajuda.tsx` põe uma interrogação ao lado do rótulo, com a conta em uma frase.
Três decisões dentro disso:

- **O gatilho é um `<button>`, não um ícone solto.** Radix abre no passar do mouse e também
  no foco por teclado, então quem navega com Tab recebe a mesma explicação. Um `<span>` com
  `title` funcionaria só no mouse, e parte dos leitores de tela não lê o `title` do navegador.
- **O rótulo do botão nomeia o número**, não diz "ajuda": quem ouve "Como Resultado é
  calculado" sabe o que vai receber antes de abrir.
- **Os textos ficam num só lugar**, e não espalhados pelas telas. O mesmo número aparece no
  painel, na lista e na aba do projeto; explicação divergente entre telas é pior que
  explicação nenhuma, porque sugere que os números também divergem.

A interrogação também resolveu um impasse de nomenclatura. O rótulo "Capital depositado"
continua, porque é como se fala do número, e a conta por trás dele é o capital no pico
(§14.9-F). Sem a explicação, o nome familiar seria impreciso; com ela, o nome familiar fica e
a precisão está a um passe de mouse.

## 14.9-F. A base do ROI é o capital no pico

"Capital depositado" era `max(0, depósitos − saques)`. O rótulo continua nas telas, porque
é como se fala do número; o que mudou foi a conta por trás dele. O motivo é que ele
zerava justamente onde as coisas davam certo: **sacar é sacar principal e lucro juntos**,
então quem pôs US$ 220 e tirou US$ 7.506 ficava com base zero, sem ROI, no projeto que mais
rendeu. Na base real, nove projetos exibiam US$ 0,00, e eram os nove que pagaram.

A alternativa óbvia, somar os depósitos, tem o defeito oposto: infla com reciclagem. Pôr
US$ 100, sacar, e recolocar os mesmos US$ 100 conta US$ 200, quando nunca houve mais de
US$ 100 empregado. Vale entre projetos também.

`capitalNoPico` responde outra pergunta, e é a certa para servir de base: **qual foi o
máximo do meu dinheiro que esteve em risco de uma vez.** Percorre depósitos e saques em
ordem cronológica, mantém o saldo de cada posição com piso em zero (§14.9-E), soma as
posições a cada passo e guarda o maior total.

| situação | soma dos depósitos | pico | qual está certo |
|---|---|---|---|
| pôs 100, sacou, recolocou 100 | 200 | 100 | pico |
| pôs 220, sacou 7.506 de lucro | 220 | 220 | os dois |
| pôs 100 e 300 ao mesmo tempo | 400 | 400 | os dois |
| pôs 100 no A, tirou, pôs 100 no B | 200 | 100 | pico |

Duas consequências que a interface precisou respeitar:

- **`MovementRow` passou a exigir `occurredAt`.** O pico depende da ordem em que as coisas
  aconteceram, e lançamento sem data não tem lugar nessa ordem.
- **Pico não soma entre recortes.** O pico da carteira não é a soma dos picos por projeto,
  porque eles acontecem em momentos diferentes; a soma é apenas o limite superior. Por isso a
  tela de contas passou a totalizar por **exposição**, que é retrato do agora e soma sem
  ressalva, e o painel exibe o pico da carteira sem tabela ao lado convidando a somar.

## 14.9-E. O corte em zero vale por posição, não sobre o total

`capitalDepositado` nunca é negativo: sacar mais do que se pôs num projeto quer dizer que
ali não sobrou capital próprio, e o ganho aparece no resultado. A regra é boa e estava sendo
aplicada no lugar errado.

O painel calculava `max(0, total depositado − total retirado)`. Um projeto onde entraram
US$ 40 e saíram US$ 7.380 carrega um excesso de US$ 7.340, e esse excesso, jogado no total,
apagava o capital comprometido em **todos os outros projetos**. O cartão exibia US$ 0 de
capital depositado enquanto a tabela logo abaixo somava US$ 3.486, com o mesmo dado.

A diferença é entre `max(0, Σ)` e `Σ max(0, …)`, e a segunda é a certa: sacar demais do
projeto A não devolve o dinheiro que está parado no projeto B.

**A posição é o par projeto×conta**, e não o projeto: é ali que existe "dinheiro meu parado".
Um projeto com duas contas tem duas posições, e o excesso de uma não desconta a outra.
`capitalDepositadoPorPosicao` agrupa por par, corta cada um em zero e só então soma. Vale
para o painel, a lista de projetos, a lista de contas e a distribuição por projeto.

O ROI muda junto, por usar esse número como base. Na base real ele passou de "sem base"
(o painel omitia o percentual, já que dividir por zero não dá) para 169,2%, com o resultado
inalterado em US$ 5.897,97.

## 14.9-D. "Onde está o capital" fala do presente

A lista de distribuição por projeto exibia depósitos menos retiradas. O título pergunta onde
o dinheiro **está**, e a resposta vinha de quanto dinheiro **entrou**: um projeto onde
entraram US$ 202 e restam US$ 20 aparecia com US$ 202, dez vezes mais do que havia. Noutro,
US$ 1.410 no lugar de US$ 100.

O comentário original justificava a escolha: usar o mesmo número dos cartões, porque bases
diferentes na mesma tela fazem duvidar das duas. O raciocínio é bom e escolheu a base errada,
porque o cartão vizinho se chama "Exposição atual" e é dele que a lista tem de falar.

Agora exibe, ordena e soma por exposição, e o rodapé diz "Exposição total". Ficam de fora os
projetos com exposição zero ou negativa: projeto encerrado não pertence a uma lista sobre onde
há dinheiro, e negativo não tem barra que o represente. Quando aparece um negativo, é
lançamento faltando, e disso cuida §14.9-C.

Efeito na base real: Lighter passou de US$ 40 exibidos para US$ 7.420, Hylo de US$ 1.410 para
US$ 100, Solstice de US$ 202 para US$ 20. A soma da lista passou a bater com o cartão de
exposição, que é a checagem que o navegador faz nos testes.

## 14.10. A meta é dona do próprio progresso

Até aqui o progresso de uma meta era derivado: `volume_usd` somava todo o
`volume_traded` do projeto, filtrado pela conta quando a meta tinha uma.
Funcionava com uma meta e ruía com duas, porque as duas somavam a mesma coisa.
Um projeto com metas de perps, ponte e spot mostrava o mesmo número nas três, que
não era o de nenhuma.

A alternativa a lançar na meta seria o lançamento dizer a que meta pertence. Dá
o mesmo trabalho de digitação e espalha a regra por duas tabelas: um lançamento
sem meta some do progresso sem aviso, e um lançamento de volume que serve a duas
metas obrigaria a escolher uma. `goal_entries` já existia no schema para isso,
escrita e nunca usada.

Três consequências que a mudança carrega:

- **O valor soma, não substitui.** A pergunta que a pessoa se faz é "quanto rodei
  agora", não "quanto tenho no total": a segunda obrigaria a refazer a conta de
  cabeça a cada lançamento.
- **Negativo é aceito**, para corrigir um lançamento a mais sem apagar e refazer.
- **`goal_entries` não tem `user_id`.** Pende de `goals`, que tem. As ações
  conferem o dono por um SELECT em `goals` antes de escrever, e o DELETE filtra
  pelas metas do usuário: sem isso, conhecer o uuid de uma meta alheia bastaria
  para escrever nela.

As metas que já existiam foram semeadas com um lançamento igual ao progresso que
exibiam ([`scripts/semear-progresso-de-metas.ts`](scripts/semear-progresso-de-metas.ts)),
para o número não sumir da tela sem nada ter acontecido. `balance_usd` ficou de
fora: vinha da exposição, que revaloriza posição em token pela cotação do dia, e
congelar isso gravaria como progresso permanente o que era uma foto.

## 14.11. Erro do banco traduzido, sem repassar o banco

O `catch` das ações devolvia sempre "Não foi possível salvar. Tente de novo.",
e a frase só ajuda quando tentar de novo funciona. Agora
[`lib/erros-do-banco.ts`](lib/erros-do-banco.ts) mapeia o nome da constraint para
uma frase escrita à mão e devolve junto o campo, para o erro aparecer embaixo
dele em vez de num aviso solto.

A chave é o nome da constraint, não o texto da mensagem: o nome está em
`db/schema.ts` e só muda por migração, enquanto o texto muda com a versão e o
idioma do Postgres. O que não está na lista continua genérico, e **nenhuma frase
repassa texto do banco**, que era a razão de o genérico existir. Um teste
percorre todas as combinações de código e constraint procurando vazamento de
nome de tabela, valor colidido ou id de usuário.

**O Drizzle embrulha o erro do driver.** Ele lança `Error("Failed query: …")` e
pendura o original em `cause`, então `erro.code` no nível de fora é `undefined`.
A tradução percorre a cadeia. Esse detalhe custou uma rodada inteira de testes
verdes sobre um módulo que não funcionava: ver o Marco 38 do DEVLOG.

## 14.12. Cotação removida: sem revalorização por preço de mercado

Existiu uma tela de cotação (`token_prices`): a pessoa informava o preço atual de um
token à mão, e a exposição revalorizava a posição em token por esse preço em vez do
valor aportado. Foi removida por decisão de produto, não por defeito.

O motivo: todo depósito em token já carrega o valor em dólar lançado (é dele que vem o
"preço de entrada" mostrado no formulário). Manter uma segunda tela só para repetir
esse preço, ou atualizá-lo depois, custava uma aba e um passo extra sem responder a uma
pergunta que o uso real fazia. A exposição de um token agora é sempre o que foi lançado,
igual a qualquer outro tipo de movimento (§14.9-B): sem ganho nem perda de preço de
mercado depois do depósito, só o que a plataforma registrou.

O que saiu junto: a tabela `token_prices`, o formulário de cotação, o aviso de "token
sem cotação" no painel e na aba do projeto, e o campo `valorAtualUsd`/`valorizacao` da
posição em token, que dependia do preço do dia. Ficou `precoMedioUsd`: é derivado do
próprio lançamento, não precisa de entrada manual separada, e continua respondendo "a
quanto eu entrei".

## 15. Consumo do banco: o que medir antes de otimizar

Medição de 12/08/2026, com um usuário real e a conta de demonstração:

| | Valor |
|---|---|
| Compute | 3,23 de 100 CU-hrs (3%) |
| Storage | 0,07 de 0,5 GB (14%) |
| Banco inteiro, por branch | 8,7 MB |
| **Só as tabelas do aplicativo** | **~750 kB** |

**O storage é dominado por estrutura, não por dados.** Cada branch Postgres nasce com uns
8 MB de catálogo do sistema, tipos e extensões, mesmo vazio; com dois branches, isso é pago
duas vezes. Os dados de verdade não chegam a 1 MB.

Consequência registrada para não ser esquecida: **limitar o histórico do usuário não
economizaria nada**. Apagar todos os lançamentos derrubaria o storage em menos de 2%, e a
restrição custaria a confiança de quem depende do histórico. A ideia foi levantada e
descartada com base nesta medição.

### 15.1. O desperdício que existe de verdade

Cada navegação dispara cerca de 17 consultas, no layout raiz, mesmo em telas que usam parte
dos dados:

| Origem | Consultas |
|---|---|
| `carregarDataset` | 10 |
| `materializarOcorrencias` | 5 |
| `carregarUsuario` | 1 |
| Contador de suporte (admin) | 1 |

Com 3% de compute isso não incomoda. Com dezenas de pessoas navegando, incomoda. Três
correções, da mais barata para a mais estrutural:

**1. Materializar no máximo uma vez por hora, por usuário.** Hoje as 5 consultas rodam a
cada clique só para concluir que não há nada a criar. Basta guardar o instante da última
materialização e sair cedo.

**2. Materializar o que a tela mostra.** A janela cria 30 dias à frente e a lista exibe
apenas a próxima ocorrência de cada tarefa (§ tarefas): as outras 29 são linhas que ninguém
vê. Materializar por contagem (as próximas N de cada tarefa) em vez de por janela de dias
resolve, e serve igual para recorrência diária e mensal, que hoje precisam de janelas
diferentes.

**3. Carregar por rota, não tudo no layout.** O `Dataset` inteiro é montado em toda
navegação porque o provider o expõe a todas as telas. É a mudança de maior alcance e a de
maior risco: mexe na fronteira que fez a troca de fixtures por Postgres custar um arquivo.
Fica para quando as duas primeiras não bastarem.

### 15.2. O que foi corrigido

As duas primeiras correções entraram, com resultado medido:

| | Antes | Depois |
|---|---|---|
| Ocorrências (produção) | 279 | 88 |
| Ocorrências (dev) | 3.237 | 176 |
| Tabela em dev | 760 kB | 64 kB |
| Consultas por navegação, caso comum | ~17 | ~13 |

**A marca de materialização** (`users.ocorrencias_em`) faz o motor recalcular no máximo de
hora em hora. Antes, cinco consultas rodavam a cada clique para concluir que nada havia
mudado, o que é o caso quase sempre: uma tarefa diária não ganha ocorrência nova entre duas
navegações.

**A contagem no lugar da janela** resolveu dois defeitos opostos que a janela de trinta dias
tinha ao mesmo tempo. Para uma tarefa diária, criava trinta linhas enquanto a tela mostra
uma. Para uma mensal, mal alcançava a ocorrência seguinte. Contar ocorrências dá três dias
na diária e três meses na mensal, que é o que "as próximas três" significa em cada caso.

`scripts/limpar-ocorrencias-futuras.ts` fez a limpeza única do que já estava no banco,
preservando atrasadas e concluídas. Depois dela, a tela de tarefas exibia exatamente os
mesmos números: as 3.061 linhas removidas eram invisíveis.

A terceira correção, **carregar por rota**, fica registrada e não foi feita. A condição para
mexer nela: quando as duas primeiras não bastarem, porque ela altera a fronteira que fez a
troca de fixtures por Postgres custar um arquivo só, e esse é o ativo arquitetural mais
valioso do projeto.

### 15.3. Recuperar o acesso de administrador

O administrador é o único sem saída pela interface, e isso é consequência direta de uma
decisão de segurança: `redefinirSenhaDeMembro` recusa gerar senha para contas admin, senão
quem administra poderia assumir a conta de outro administrador. O efeito colateral é que
**ninguém pode gerar a sua**.

Dois caminhos levam ao problema: esquecer a senha, ou restaurar um backup, que não guarda
hashes e apaga a senha de todos, inclusive a de quem vai restaurar.

`npm run admin:liberar -- --confirmar` **apaga o hash** em vez de definir uma senha nova. A
diferença importa: uma conta sem hash pode ser reivindicada pela tela de cadastro com o
mesmo e-mail, usando o fluxo que já existe e pelo qual a conta semeada virou conta de
verdade. Gerar senha no script a colocaria no histórico do terminal, que é o lugar errado
para ela.

**A janela de risco é real e assumida.** Entre apagar o hash e recadastrar, quem souber o
e-mail pode reivindicar a conta pela mesma tela. Por isso o script insiste em fazer o
recadastro imediatamente, e por isso ele exige acesso ao `DATABASE_URL`: quem já o tem,
já podia tudo.

Ordem de recuperação depois de um desastre, na sequência que funciona:

1. `npm run db:migrate` (a estrutura vem das migrações no git)
2. `npm run backup:restaurar` (os dados vêm do arquivo)
3. `npm run admin:liberar` e recadastro pela tela (o seu acesso)
4. Senhas temporárias na tela de membros (o acesso dos demais)

### 15.4. Exportar os dados, e por que não é sobre custo

Registrado como funcionalidade futura: **exportar tudo, não só o histórico**. Projetos,
contas, lançamentos, tarefas, metas, pontos e recebimentos, num formato que possa ser lido
fora daqui e reimportado.

O motivo não é economia de espaço, e isso importa para não desenhar errado: os dados de um
usuário ocupam menos de 1 MB (§15). Exportar existe por **confiança**, que é outro
requisito e leva a outro desenho:

| Se fosse por custo | Sendo por confiança |
|---|---|
| Exportar e **apagar** do sistema | Exportar e **manter** tudo no lugar |
| Só o histórico antigo | Tudo, inclusive o que está em uso |
| Formato compacto qualquer | Formato legível e reimportável |

Quem coloca dados financeiros num sistema quer poder tirá-los sem pedir nada a ninguém, e
saber que a saída existe é o que torna aceitável colocá-los ali.

Duas decisões a tomar quando for implementar: um arquivo único (JSON, que preserva a
estrutura e volta inteiro) ou vários CSVs (que abrem no Excel e no Sheets, e por isso são
mais úteis para quem só quer conferir). E se a reimportação faz parte do escopo, porque
exportação sem volta é backup, não portabilidade.

### 15.5. O que a medição ensina

O gargalo suposto era o histórico do usuário, e o real é a estrutura fixa mais a quantidade
de consultas por navegação. Nenhum dos dois apareceria sem medir por tabela e contar as
consultas.

Vale como método: **antes de otimizar, medir onde o custo está**. A intuição apontou para os
dados, que são menos de 1 MB.

---

## 16. Auditoria de segurança antes da divulgação

Feita quando o projeto deixou de ser uso próprio e passou a ser mostrado a quem não
conhece o código. Muda a pergunta: não é mais "eu consigo quebrar isso sem querer?", e sim
"o que alguém consegue fazer de propósito?".

### 16.1. O que já estava certo

Verificado contra o banco de produção, não só lido no código:

| Item | Como foi conferido | Resultado |
|---|---|---|
| Isolamento entre contas | `UPDATE`/`DELETE` com id real de outra pessoa | 0 linhas afetadas |
| `user_id` em toda tabela de dados | varredura do schema | nenhuma exceção |
| Senhas | bcrypt custo 12, inclusive na demo | sem exceção |
| Segredo no pacote do cliente | busca por `DATABASE_URL`/`AUTH_SECRET` no build | nada |
| Injeção de SQL | toda consulta por Drizzle ou `sql` parametrizado | nenhuma concatenação |
| Rotas de administração | requisição direta sem sessão e com sessão comum | 307 nas duas |
| Cookie de sessão | inspeção dos atributos | `HttpOnly`, `Secure`, `SameSite` |

O que sustenta a primeira linha está em `actions/_core.ts`: `userId` vem da sessão, e todo
`UPDATE`/`DELETE` filtra por ele além do id do registro. Como efeito colateral, id
inexistente e id alheio ficam indistinguíveis, que é o desejado.

### 16.2. Três defeitos encontrados

**1. `contarNaoLidos` era exportada de um arquivo `"use server"` sem checar papel.**
Toda função exportada desses arquivos vira endpoint acessível por requisição direta, e não
adianta a tela só chamá-la para quem administra. Ela devolvia quantos relatos de suporte
existiam por aí, para qualquer pessoa logada. Ganhou a checagem de papel dentro da própria
função. **A lição que fica:** em Server Action, a autorização mora na ação, nunca em quem
a chama.

**2. Faltavam cabeçalhos de segurança.** Sem `X-Frame-Options`/`frame-ancestors`, outro
site pode embutir o sistema num iframe invisível e capturar cliques de quem está logado.
Num app onde um clique aprova membro ou apaga projeto, era o buraco mais sério da lista.
Resolvido em `next.config.ts`, que também fecha *sniffing* de tipo, vazamento de URL pelo
`Referer` e acesso a câmera, microfone e localização.

Uma CSP completa ficou de fora, e a ausência é deliberada: sem *nonce* por requisição ela
quebra a hidratação do Next, e liberar `unsafe-inline` para não quebrar não protege quase
nada. Fica registrado como próximo passo, não como esquecimento.

**3. O "esqueci minha senha" dizia quem tinha conta.** A resposta era sempre igual, exceto
quando já havia um pedido nas últimas 24h: aí vinha "já existe um pedido em andamento".
Como só quem tem conta chega a ter pedido anterior, bastava enviar o mesmo endereço duas
vezes e ler a segunda resposta. O comentário no código chegava a justificar a diferença
("aqui a conta certamente existe, não há o que proteger"), com o raciocínio invertido: era
justamente isso que vazava. Agora o pedido repetido não cria linha e devolve a frase de
sempre.

### 16.3. Limite de tentativas de login

Não havia nenhum: seis senhas erradas seguidas eram seis tentativas processadas. Com a
senha sendo a única barreira, isso é força bruta sem custo.

Agora cinco falhas em quinze minutos bloqueiam o endereço pelo resto da janela. Quatro
decisões dentro disso:

- **A recusa por bloqueio é idêntica à recusa por senha errada.** Dizer "bloqueado"
  confirmaria que aquele endereço existe, que é a informação que a recusa única esconde.
- **A falha é contada mesmo quando o e-mail não existe.** Contar só os cadastrados faria o
  próprio limite virar o oráculo que a mensagem única evita.
- **O bloqueio é por e-mail, não por IP.** O custo é conhecido: dá para travar a conta de
  outra pessoa por quinze minutos de propósito. Aceito porque a alternativa protege menos.
  IP em *serverless* chega por cabeçalho, que o cliente influencia, e um ataque distribuído
  troca de IP a cada tentativa enquanto o e-mail alvo continua o mesmo.
- **A demonstração fica de fora.** A senha dela está publicada no README, então não há o
  que descobrir por tentativa e erro, e limitá-la só criaria um jeito barato de derrubar a
  vitrine: cinco erros de propósito e a demo passa quinze minutos recusando visitante.

A decisão vive em `lib/limite-login.ts`, pura e recebendo o instante atual; o banco só
entrega os carimbos de tempo, em `db/queries/tentativas.ts`. A separação existe para a
regra ser testável sem subir Postgres, e os sete testes cobrem as bordas que importam:
uma falha antes do limite, a falha que fecha, a janela que expira e as falhas velhas que
não podem completar a conta de uma nova.

A tabela se limpa sozinha: cada falha registrada apaga o que passou de quatro janelas.
Sem isso ela cresceria para sempre guardando tentativas que já não decidem nada.

### 16.4. Limites conhecidos, assumidos

- **O cadastro confirma se um e-mail já tem conta.** Foi decisão explícita (§14): quem
  tentava recadastrar não entendia o silêncio. Com o sistema exposto, isso permite mapear
  membros testando endereços. Continua valendo enquanto o grupo for fechado e pequeno.
- **Não há limite de cadastros novos.** Um script pode encher a fila de aprovação. Conter
  isso exigiria limite por IP, que aqui protege pouco pelo motivo de §16.3, e o caminho
  melhor é regra de *firewall* na borda: configuração de infraestrutura, não código.
- **A demo é pública e gravável.** Quem entrar pode bagunçar os dados dela, e é assim de
  propósito, porque uma demonstração só de leitura não demonstra nada. `npm run
  demo:restaurar -- --producao` devolve senha e dados originais.

## 17. Fora de escopo (registrado para depois)

- Leitura on-chain automática de saldos (Alchemy/DeBank).
- Integração com CEX via API key.
- Multi-moeda com cotação automática.
- Checklist de critérios de elegibilidade por conta.
- Notificações (Discord/e-mail) de tarefa vencendo.
- **Paginação e carregamento sob demanda.** Hoje o Dataset inteiro é carregado numa
  requisição. Adequado a dezenas de projetos e centenas de lançamentos; deixa de ser quando
  o histórico crescer. É a lacuna técnica mais relevante do projeto hoje.
- **Upload de arquivo.** Nada aqui lida com armazenamento de binário. Seria o caminho para
  anexar print a um relato de bug (§14.6).
- **Busca no histórico.** Não há como procurar um lançamento por texto, o que passa a doer
  junto com o crescimento que motiva a paginação.
- **Atualização em tempo real.** Nenhuma tela usa websocket ou polling; tudo depende de
  recarregar. Só se justifica se mais de uma pessoa passar a mexer nos mesmos dados.
- **Internacionalização.** Idioma selecionável levando junto data, separador de milhar e
  moeda. Um detalhe que decide a implementação: `<input type="date">` exibe no formato da
  preferência do navegador, não da página, e isso não é configurável por HTML. Só um
  seletor de data próprio daria controle total, ao custo de perder calendário do sistema,
  navegação por teclado e teclado numérico no celular.
- **Tempo de capital depositado.** Hoje o sistema sabe quanto está parado, não há quanto
  tempo. "$500 por um mês" e "$500 por seis meses" pesam muito diferente para decidir onde
  alocar, e nenhuma tela distingue os dois. Exigiria medir a posição ao longo do tempo, com
  depósitos e saques parciais, e não apenas o saldo atual.

## 18. Lançamento por linguagem natural (LLM)

Uma frase em português vira um ou mais registros preenchidos, cada um no formulário do seu
tipo (lançamento, pontos, volume ou recebimento de airdrop), que a pessoa confere e salva
pelo formulário de sempre. O README traz a visão de produto e os trade-offs; aqui
fica o contrato.

### 18.1. Peças

| Peça | Papel |
|---|---|
| `components/forms/lancar-com-ia.tsx` | Caixa de texto; recebe as sugestões e abre um formulário preenchido por vez ("1 de 2"): `NovoLancamento`, `RegistrarPontos`, `RegistrarVolume` ou `RegistrarRecebimento` |
| `actions/ia.ts` | Server Action: sessão, limites de uso, contexto do usuário, monta os alvos a partir do ambiente |
| `lib/interpretar-lancamento.ts` | Puro: monta as instruções e confere a resposta contra os dados reais |
| `lib/perguntar-ia.ts` | Disputa entre provedores, prazos e classificação de falha; recebe o `fetch` de fora |
| `ia_usos` | Uma linha por pedido (quem e quando), só para os limites; fora do backup |

A IA não escreve no banco. O que grava é a ação do formulário aberto (`criarLancamento`,
`registrarPontos`, `registrarVolume`, `registrarRecebimento`), a mesma do registro manual,
com o mesmo schema.

### 18.2. Contrato com o modelo

As instruções vão como mensagem de sistema; a frase, como mensagem do usuário. O contexto
enviado é só o necessário para escolher:

```
Hoje é 2026-10-13.
Projetos do usuário:      P1: Lighter        P2: Variational   ...
Contas do usuário:        C1: edge           C2: chrome        ...
Contas já usadas em cada projeto:   P1: C1, C2   ...
```

Resposta pedida em modo JSON (`response_format: json_object`, `temperature: 0`):

```json
{ "lancamentos": [
  { "projeto": "P1", "conta": "C2", "tipo": "withdrawal", "valor": 70,
    "data": "2026-10-13", "token": null, "quantidade_token": null,
    "descricao": null, "duvida": null } ] }
```

Apelidos em vez de uuid: o modelo copiando 36 caracteres erra um dígito de vez em quando, e
o provedor não precisa de identificador interno nenhum. Nada da conta além dos nomes sai do
servidor (nem carteira, nem e-mail). `max_tokens` é folgado (2000) porque, nos modelos que
raciocinam antes de responder, o raciocínio conta no mesmo teto.

### 18.3. Conferência

Nada é aceito por ter vindo do modelo. `interpretarResposta` devolve `null` só quando não
sobra nenhum lançamento legível; fora isso, campo ruim vira campo vazio com aviso.

- **Formato.** Aceita `{lancamentos: [...]}` (o pedido), a lista solta e um lançamento
  solto: os três aparecem na prática. No máximo 5 por frase.
- **Projeto e conta.** Apelido, ou nome exato sem diferenciar maiúscula. Aproximação não.
- **Conta fora do projeto.** Descartada, pela mesma regra do select
  (`contasDisponiveisNoProjeto`). Projeto com uma conta só preenche a conta sozinho.
- **Campo sem resposta.** Gera aviso: select vazio mostra a primeira opção, que pareceria
  escolha da IA.
- **Tipo.** Só os do formulário de lançamento (volume tem fluxo próprio).
- **Valor.** Duas casas sempre (o leitor de valores lê "1.234" como milhar). Sinal só onde o
  formulário deixa a pessoa decidir (trade e ajuste); nos demais o sinal vem do tipo.
- **Data.** Real (não "2026-02-30") e não futura.
- **Token.** Símbolo validado; quantidade sem notação científica.
- **Dúvida do modelo.** Vira o primeiro aviso.
- **Qual formulário.** `airdrop` abre o recebimento, `pontos` e `volume` abrem as medições,
  o resto abre o lançamento. As instruções proíbem chamar airdrop de rendimento: foi o
  engano que motivou o suporte aos quatro tipos, porque o rendimento entraria no resultado
  sem passar pelo registro de recebimento nem pelo gráfico.
- **Pontos e volume pedem o total acumulado.** O modelo diz se o número da frase é o total
  (`acumulado: true`) ou o ganho do período (`false`). No segundo caso, o sistema soma à
  última medição daquele par projeto e conta (enviada no contexto) e avisa com qual base
  somou; sem medição anterior, usa o número e pede conferência. Pontos com três casas
  decimais viram quatro, porque o leitor de pontos lê três dígitos como milhar.
- **Pontos exigem programa.** Projeto sem programa de pontos fica em branco, com aviso; e
  quem não tem nenhum projeto com programa recebe a recusa antes de o formulário abrir,
  porque ele não teria o que mostrar no select.
- **Recebimento nos dois modos.** Quantidade e preço vão para o modo "quantidade e preço";
  quantidade e total calculam o preço (com aviso); só o total vai para o modo "só o
  total".

### 18.4. Disputa entre provedores

Cada alvo é um par modelo e provedor, com endereço e chave próprios. Configuração atual:

| Alvo | Variáveis |
|---|---|
| Gemini `3.5-flash-lite` | `IA_API_KEY`, `IA_BASE_URL`, `IA_MODELO` |
| Gemini `3.1-flash-lite` | o mesmo provedor, `IA_MODELO_RESERVA` |
| OpenRouter `nemotron-3.5-super-vl` (gratuito) | `IA2_API_KEY`, `IA2_BASE_URL`, `IA2_MODELO` |

Todos são consultados ao mesmo tempo. Cada tentativa só resolve depois de passar pela
conferência, para que uma resposta inútil não vença e cancele a boa que chegaria depois. O
primeiro a resolver vence e os outros são abortados.

| Falha da tentativa | Tipo | Efeito |
|---|---|---|
| Rede, 5xx (inclui o 503 de alta demanda) | passageira | volta numa segunda rodada, após 2 s |
| 4xx (429 de cota, 401, modelo inexistente) | definitiva | não volta |
| Resposta sem JSON utilizável | resposta | não volta |

Prazo total de 45 s, compartilhado entre as rodadas. O desfecho vira uma de quatro
mensagens: prazo, sobrecarga (todas as últimas falhas passageiras), resposta (algum modelo
respondeu, nada se aproveitou) e erro (o resto, logado inteiro para quem administra).

### 18.5. Limites

30 pedidos por pessoa e 300 no total, em 24 horas móveis, contados antes da chamada. Dois
tetos porque só o individual deixaria várias contas somarem sem limite numa demonstração
pública. Os modelos gratuitos do OpenRouter têm cota diária própria; quando ela acaba, o
429 é definitivo para aquele alvo e a disputa segue com os outros.

### 18.6. Testes

`tests/interpretar-lancamento.test.ts` cobre a conferência, incluindo as respostas reais que
quebraram a primeira versão, e passa uma sugestão pelo `lancamentoSchema` de verdade.
`tests/perguntar-ia.test.ts` simula cada provedor com um `fetch` falso: sobrecarregado,
travado, lixo antes de resposta boa, segunda rodada, prazo, erro definitivo sem repetição e
endereço e chave corretos por alvo.

### 18.7. Fora do escopo, por enquanto

- Conversa de várias mensagens (a IA perguntar de volta). Hoje a dúvida vira aviso no
  formulário, e a pessoa resolve ali.
- Métrica de acerto (sugestões salvas sem edição), que seria a forma objetiva de comparar
  modelos depois da escolha inicial.

### 18.8. Qual IA faz o quê

Cada tarefa tem os seus modelos (`lib/alvos-ia.ts`), e trocar um é mudar uma variável:

| Tarefa | Modelos | Por quê |
|---|---|---|
| Lançar com IA (frase) | Gemini principal e reserva + 2º provedor | texto curto, quanto mais competidores, mais rápido |
| Ler print de operação | só os Gemini | os únicos que leem imagem |
| Montar aviso (anúncio) | `IA_AVISO_*`, ou o 2º provedor | só texto; o Gemini fica reservado aos prints |

Os modelos de `IA_AVISO_*` são **exclusivos** dos avisos (`lib/escolher-alvos.ts`): saem de
qualquer outra tarefa, mesmo quando um deles é também o `IA2_MODELO`. Era o caso: o nemotron
corria como 3º competidor do "Lançar com IA". Pedido de quem publica, para a IA dos avisos
ficar só nesse assunto. Na prática o lançamento fica com os dois Gemini; o modelo em si não
aprende entre chamadas (cada pedido leva a própria memória), então a separação é de uso e de
cota, não de treino.

Os avisos usam dois modelos grátis do OpenRouter em disputa (`nemotron-3.5-super-vl` e
`flint-v1.0`). Modelo grátis sai do ar sem aviso: o `nemotron-3-super`, que era o 2º
provedor do lançamento, passou a responder 404 e a disputa escondeu a falha, porque o Gemini
seguia vencendo. Foi descoberto ao ligar os avisos, que dependiam só dele. Os avisos pedem
até 8.000 tokens de resposta (o padrão é 2.000): o resumo e os passos são mais longos, e nos
modelos que raciocinam o raciocínio conta nesse teto.

Grok foi avaliado: a API da xAI é paga por uso (centavos por aviso), sem plano gratuito
confiável. Como é compatível com o formato da OpenAI, entra só com `IA_AVISO_*` apontando
para `https://api.x.ai/v1`, sem código novo.

### 18.9. Saúde das IAs

A disputa entre modelos esconde falha: um modelo grátis que sai do ar continua "funcionando"
enquanto outro ganha a corrida, e só aparece quando uma tarefa depende só dele (foi assim que o
`nemotron-3-super` ficou fora do ar sem ninguém notar). `perguntar()` passou a avisar o desfecho
de cada tentativa (`aoTentar`), sem contar quem perdeu a corrida, e as três ações de IA gravam
esse desfecho em `ia_saude` (uma linha por modelo: último sucesso, última falha, tipo, detalhe e
falhas seguidas), depois da resposta (`after`). O quadro "Saúde das IAs", na página de Suporte e
só para quem administra, mostra cada modelo configurado com as tarefas em que entra e o estado:
respondendo, instável, falhando ou fora do ar (falha definitiva, como 404 ou cota).

## 19. Comunidade

Até aqui o sistema era a carteira de cada um: todo dado tem dono e ninguém vê o de outro. A
área Comunidade é o oposto, como o catálogo (§13): conteúdo da Level Cripto, igual para
todos, que só quem administra escreve.

**As áreas não se comunicam.** A Visão geral e as demais telas de airdrops não mostram nada
da Comunidade, e vice-versa. O menu é dividido em grupos com título ("Airdrops",
"Comunidade", "Administração"), e cada página da Comunidade vive sob `/comunidade/...`. É o
desenho que deixa uma área nova (Trade, por exemplo) entrar como mais um grupo, sem tocar
nas outras.

### 19.1. Calendário de lives

Grade mensal, de domingo a sábado, no formato que a comunidade já usa para divulgar a
programação: em cada dia, "19h · apresentador" e o tema embaixo, e o evento especial do mês
em destaque. Quem administra monta o mês ali mesmo (o "+" de cada dia já traz a data); no
celular, onde sete colunas não cabem, a grade vira uma lista dos dias que têm live.

| Peça | Papel |
|---|---|
| `lives` | Tema, apresentador, descrição, link, `inicio_em` (com fuso), `recorrencia` (`nenhuma`, `semanal`, `quinzenal`), `repetir_ate`, `destaque`; `criado_por` vira nulo se a conta for apagada |
| `lib/lives.ts` | Puro: ocorrências num intervalo, grade do mês, conversão de dia e hora de Brasília |
| `actions/comunidade.ts` | Criar, editar e excluir, todas começando por `exigirAdministrador` |
| `db/queries/comunidade.ts` | Leitura sem filtro de usuário, fora do Dataset pessoal |
| `/comunidade/calendario?mes=aaaa-mm` | A página; `/comunidade` redireciona para ela |

- **Recorrência na leitura.** Uma live semanal ou quinzenal é uma linha só; as datas saem
  de `ocorrenciasEntre`, como as tarefas (§6). Sem cron, sem estado a perder. Quinzenal
  existe porque a grade real tinha lives a cada duas semanas (dias 2, 16 e 30).
- **Data final opcional.** A programação é montada mês a mês, e sem `repetir_ate` uma live
  que saiu da grade continuaria aparecendo nos meses seguintes. O dia final é inclusivo, em
  Brasília. Editar uma live recorrente vale para todas as datas dela, e o formulário diz isso.
- **Horário de Brasília, deslocamento fixo.** O Brasil não tem horário de verão desde
  2019, então "dia e hora digitados" vira instante somando `-03:00`, sem tabela de fuso. A
  exibição usa `America/Sao_Paulo`, para continuar certa se isso mudar. A célula de cada
  live é o dia **de Brasília**: uma live às 22h do dia 31 já é dia 1º em UTC.
- **Destaque em âmbar**, a cor de "olhe aqui" do sistema; o dia de hoje é marcado em neutro,
  porque o azul é só da marca (§14.8).
- **Fora do Dataset.** O Dataset pessoal é recarregado a cada navegação; as lives são lidas
  só pela página do calendário.
- **As ações passam pelo provider** (`acoes.criarLive` etc.), mesmo sem fazer parte do
  Dataset: é ele que segura o diálogo aberto até a tela mostrar o dado novo (§14.7-D).

### 19.2. Próximas etapas

- **Eventos macro no mesmo calendário**, vindos do EcoBot, que já busca o calendário do
  Investing.com 24/7 numa VM e contorna o bloqueio que a Vercel não contornaria. O bot envia
  os eventos a um endereço protegido por chave, e eles aparecem nos dias, com marcação
  própria, ao lado das lives.
- **Alertas do mercado** (`/comunidade/alertas`): manchetes de alguns sites lidas várias
  vezes ao dia, a IA separa só as críticas (hack, exploit, regulação, quebra) e resume, e
  quem administra aprova. Depois, publicação automática. O nome não pode ser "Novidades",
  que já é o histórico de mudanças do sistema.

## 20. Trade

Terceira área do site, separada das outras duas (ver §19): conteúdo igual para todos,
publicado por quem tem permissão. Por enquanto, quem administra; a permissão própria do
professor entra depois, no lugar de `exigirAdministrador` em `actions/trade.ts`.

### 20.1. Sinais

| Peça | Papel |
|---|---|
| `sinais_trade` | Ativo, direção, entrada (e fim da zona), stop, `alvos numeric[]`, timeframe, observação, status, `discord_enviado_em`, e no fechamento `saida`, `preco_saida`, `encerrado_em` |
| `lib/sinais.ts` | Puro: leitura de preço, coerência entre direção e preços, risco/retorno, resultado e placar, formatação |
| `lib/interpretar-sinal.ts` | Instruções ao modelo com o print e conferência da resposta |
| `lib/sinais-discord.ts` | Mensagem do webhook |
| `actions/trade.ts` | Publicar, fechar, reabrir, excluir, ler print, reenviar ao Discord, marcar como visto |

- **Coerência antes de publicar.** Numa compra, stop abaixo da entrada (da ponta mais
  desfavorável da zona) e alvos acima; numa venda, o espelho. Conferida no `sinalSchema`,
  então vale para a tela e para a Server Action.
- **Preço não é dinheiro.** Vai de 0,00000123 a 100 mil: `numeric` sem escala, lido e
  mostrado como texto. `numeric[]` volta do driver como número de ponto flutuante, então
  os alvos são lidos com `::text[]`.
- **Print por IA, sem guardar o print.** O navegador reduz a imagem (até 1600 px, JPEG,
  abaixo do 1 MB das Server Actions, que não foi aumentado para o site inteiro); os dois
  modelos Gemini, os que leem imagem, disputam a leitura como no §18. Os preços são pedidos
  como **número JSON**: num print brasileiro "64.200" é 64 mil, e lido como texto viraria
  64,2. Com todos os preços errados na mesma proporção o sinal continuaria coerente, e
  nenhuma conferência relativa pegaria.
- **Sininho.** `users.sinais_vistos_em`; o menu conta os publicados depois disso (na
  primeira vez, só a última semana) e a página de sinais zera ao abrir.
- **Discord.** Webhook com `?wait=true`, então 200 é confirmação de que a mensagem saiu;
  só aí `discord_enviado_em` é gravado. Falha não desfaz a publicação, mas aparece no card
  para quem publica, com reenvio. Menções desligadas (`allowed_mentions` vazio): a
  observação é texto livre, e um "@everyone" nela notificaria o servidor inteiro.

### 20.2. Fechamento e resultados

Sinais abertos ficam em **Sinais**; fechados (inclusive os que não acionaram) vão para
**Resultados**. O filtro é na consulta, não na página: com o limite de linhas, filtrar
depois esconderia abertos atrás de fechados mais novos.

- **O resultado sai do preço, não é digitado.** Fechar é escolher por onde saiu: um alvo, o
  stop, outro preço (digitado) ou "não acionou". Para alvo e stop, o preço vem do sinal
  gravado no servidor, então o resultado não pode ser escolhido na tela. `resultadoDoSinal`
  mede do meio da zona de entrada (como o risco/retorno) e inverte o sinal na venda.
- **R, não dinheiro.** O sistema não sabe tamanho de posição, alavancagem nem taxa. O placar
  soma R (riscos ganhos menos perdidos), que vale para qualquer tamanho, e mostra a variação
  em % como informação.
- **Placar e cards da mesma conta.** `placarDosSinais` soma o mesmo `resultadoDoSinal` que
  cada card mostra, e um teste compara o total com a soma das linhas. "Não acionou" aparece
  na lista e fica fora do placar: um sinal que não entrou não acertou nem errou.
- **Dólar só como simulação de cada um.** Quem quiser informa um valor por operação, como
  risco (resultado = R × valor) ou como posição (resultado = % × valor), e o placar e os
  cards ganham o valor em dólar. Fica no `localStorage` da pessoa, não no banco: é
  preferência de tela, e o valor é lido pelo mesmo `parseUserInput` do resto do site
  ("1.000" é mil).
- **Fechar duas vezes não sobrescreve.** O `update` exige `status = 'aberto'` no próprio
  `where`; o segundo clique (ou a segunda aba) recebe "já foi fechado".
- **Reabrir** desfaz um fechamento por engano, apagando a saída com `null` explícito em cada
  campo.

### 20.3. Nome na tela e entradas dos membros

Na tela, sinal virou **operação** (menu "Operações", em `/trade/operacoes`). No código e no
banco o nome continua `sinal` / `sinais_trade`: trocar o nome da tabela seria migração sem
ganho para quem usa.

**Entrar numa operação.** `entradas_trade` guarda quem entrou em qual operação e com quanto
em dólar, uma linha por pessoa por operação (entrar de novo corrige o valor). O resultado de
cada um é o valor de entrada vezes a variação da operação (`resultadoDaEntrada`, a mesma
conta de `resultadoDoSinal`), e "Seu resultado" em Resultados soma o mesmo número que cada
card mostra. Não acionada não dá resultado.

Só se entra, ou se sai, com a operação aberta, e isso é conferido no próprio comando: a
inserção é um `INSERT ... SELECT` que só acha a operação se ela ainda estiver aberta, e a
saída só apaga se ela estiver aberta. Entrar numa operação que fechou entre abrir a tela e
clicar seria escolher a entrada depois de saber o resultado. O valor das outras pessoas não
sai do servidor: o card mostra só quantas entraram.

### 20.4. Próximas etapas

- Permissão do professor para publicar.
- Saída parcial (metade no alvo 1, metade no alvo 2) e aviso do fechamento no Discord.
- Aviso legal fixo nos sinais.

## 21. Projetos: Todos e Farmando agora

A página de Projetos virou duas abas, sub-itens de "Projetos" no menu (com a mesma seta
que recolhe os grupos):

| Aba | Mostra |
|---|---|
| **Todos os projetos** (`/projetos`) | Destaques ativos que a pessoa ainda não tem, e os projetos dela fora do farm, por status |
| **Farmando agora** (`/projetos/farmando`) | Só os projetos em farm, por categoria, com depositado, exposição, resultado e ROI |

`farmando` é uma coluna própria de `projects`, e não um status, mas as regras amarram os
dois (`lib/farm.ts`):

- **Só entra projeto ativo** (ativo ou TGE anunciado). Pausado, distribuído e descartado
  ficam em "Todos" como registro, sem botão de farmar.
- **Entrar:** adicionar um destaque já entra no farm; cadastrar à mão um projeto ativo
  também. Um ativo fora do farm tem o botão Farmar.
- **Sair exige motivo, e o motivo é o status novo** (pausei, distribuído, desisti, voltei a
  estudar), gravado em `saida_do_farm_motivo`. Para o formulário de edição não ser o atalho
  que pula a pergunta, ele só oferece status de farm a um projeto em farm, e a Server Action
  recusa o resto com `ErroDeRegra` (mensagem escrita para a pessoa, que chega à tela como
  está).
- **Estreia:** a migração pôs em farm só o que cada pessoa já tinha escolhido, os
  destaques adotados e os projetos que o admin destacou, desde que ativos. O resto ela
  escolhe.

### 21.1. O status do destaque segue o do admin

O catálogo (§13) ganhou `status`, copiado do projeto de origem sempre que quem publicou muda
o status dele. É a segunda exceção à divisão editorial/pessoal, depois da prioridade, e pelo
mesmo motivo: "esse projeto ainda está ativo?" é o que a comunidade precisa do curador.
Copiado, e não lido do projeto de origem, para nenhuma leitura atravessar até a linha
pessoal de quem publicou.

Quem adotou guarda o último status do destaque que já viu (`status_do_destaque_visto`).
Quando o do catálogo muda e fica diferente do dela, o card mostra "O admin marcou este
projeto como Distribuído", com **Atualizar o meu** ou **Manter**. Nada muda sozinho: o
status continua sendo de cada um. Atualizar para um status que não é de farm tira o projeto
do farm, com o motivo registrado como vindo do destaque.

Os destaques oferecidos são só os ativos, e só os que a pessoa não tem: nem adotado, nem
dela (o admin vê os próprios projetos entre os dele), nem com o mesmo nome de um projeto
que ela cadastrou à mão.

## 22. Ranking da comunidade

Primeira tela que mostra números de uma pessoa para as outras. Fica na área Airdrops (é sobre
os números dela, e as áreas não se misturam), com dois rankings separados, como sub-abas:
**Resultados** (`/ranking`) e **Pontos / Volume** (`/ranking/pontos`).

**Quem aparece.** Conta aprovada com `users.aparecer_no_ranking` ligado. A coluna nasce
ligada, por decisão de produto (todos entram, quem não quer sai pelo Perfil). Conta de
demonstração fica de fora em produção, ligada ou não: os números dela são de exemplo. Em
desenvolvimento ela entra, porque as contas de teste são demonstração.

**O mesmo número, não uma segunda conta.** `db/queries/ranking.ts` lê, numa consulta por
tabela para todos os membros, só o que o ranking usa (contas, projetos, pares, lançamentos,
pontos, recebimentos), separa por dono e monta o Dataset de cada um com `montarDataset`, a
mesma conversão de `carregarDataset`. `lib/ranking.ts` passa cada Dataset pelos selectors
de sempre: o resultado é o de `selectDashboardSummary` (o "Resultado" da Visão geral) e os
pontos são o total de `selectProgramasDePontos` (o da página do projeto). Testes comparam
as duas coisas diretamente.

**O que chega ao navegador.** Só as linhas prontas (nome, posição, resultado, pontos,
último airdrop). O Dataset dos membros não sai do servidor.

**Regras de exibição** (`lib/ranking.ts`):
- Quem não tem lançamento nem airdrop fica fora do ranking de resultado: zero de quem
  acabou de chegar não é "último lugar".
- Empate divide a posição (1º, 2º, 2º, 4º).
- Pontos e volume: **os projetos são os destaques ativos**, que quem administra controla
  (`carregarDestaquesAtivos`); aparecem para todo mundo, mesmo antes de alguém medir. Projeto
  cadastrado à mão por um membro é pessoal e não entra. Cada membro tem a sua cópia do
  projeto (§13), e ela é ligada ao destaque por `adoptedFromId` (ou, para quem publicou, pelo
  projeto de origem), nunca pelo nome: dois projetos de mesmo nome não se misturam. As duas colunas são os totais da página do projeto
  (`selectProgramasDePontos` e `selectVolumeDoProjeto`); entra quem mediu pelo menos um dos
  dois. A ordem padrão é por pontos quando o projeto tem programa, senão por volume, e com os
  dois dá para escolher. Quem não mede a grandeza escolhida fica no fim, sem posição.
- Contas separadas: quem mede o mesmo projeto em mais de uma conta tem uma linha com o total
  (o que ordena) e, ao clicar no nome, uma linha por conta (`contasDoMembro`), com rótulo, data,
  pontos e volume de cada uma. Só o rótulo da conta sai do servidor, nunca o endereço da carteira.

- O feed junta os recebimentos do mesmo membro, projeto e dia numa linha.

## 23. Compartilhar no X

Na página do projeto, as abas Pontos e Volume e o topo (quando o resultado é positivo) têm um
botão que abre o X com o post pronto. Não há integração com a API do X: o botão é um link para
`https://x.com/intent/post?text=...`, e a pessoa confere e publica na própria conta. Sem chave,
sem custo, e nenhum número sai do sistema sem o clique dela.

`lib/compartilhar-x.ts` monta o texto, puro e testado:

- **O @ do projeto** sai do endereço do X cadastrado nele (`perfilDoX`), só quando é um perfil;
  um endereço de busca ou de outro site faz o post usar o nome do projeto.
- **O período** sai das duas últimas medições: "nesta semana" só quando há de 6 a 8 dias entre
  elas, senão "nos últimos N dias". Sem medição anterior, o post fala só do total.
- **Rodapé fixo** com a comunidade (@LevelCripto) e o convite "Quer fazer parte? Entra aqui:"
  com o site, que são constantes no módulo. O acesso à ferramenta é pela comunidade, então cada
  post também é a porta de entrada dela.
- **Cabe no X:** um teste monta os três posts com os maiores números e nomes possíveis e confere
  que ficam abaixo de 280, contando o link como 23 caracteres, como o X conta.
- **Sem artigo antes do projeto** ("em @Polymarket", nunca "na"): o nome pode ser de qualquer
  gênero.
- Resultado só com valor positivo: o botão não aparece em projeto no prejuízo.

**Dois passos, por causa da foto.** O link de publicação do X só leva texto; não há como
anexar imagem por ele. Por isso o botão abre antes uma janela com a prévia do post e o lembrete
de anexar o print (dos pontos, do volume ou do resultado), e só então o botão "Abrir o X".
Lembrar antes de abrir o X, e não depois, é o que faz o lembrete servir para alguma coisa.

## 24. Mural de avisos

Notícias para a comunidade, cada uma no mural da sua área: notícia de airdrop não se mistura
com a de mercado ou de trade. Hoje existe o mural de **Airdrops** (`/avisos`, no grupo
Airdrops do menu); `avisos.area` é um enum que ganha um valor a cada área nova.

**Publicação.** Só quem administra (`exigirAdministrador` em `actions/avisos.ts`). Pode
escrever à mão ou usar "Aviso com IA": cola o texto do anúncio, a IA (tarefa `aviso`, §18.8)
devolve título, resumo, o que fazer, prazo, link, projeto, @ do X e a chamada do post, e o
formulário abre para conferência. Nada é publicado sem o clique.

**Link do X como entrada** (`lib/post-x.ts`). Quando a entrada é só o link de um post, o texto
vem do endpoint que o X usa para o post incorporado em outros sites
(`cdn.syndication.twimg.com/tweet-result`, público, sem login nem chave, com um token derivado do
id). Os links encurtados (t.co) viram o endereço real, o da mídia sai, o post citado entra, e o
link do post vai no fim do texto, o que o torna aceito como post oficial pela conferência. Não é
API documentada: toda falha (post apagado, protegido, formato novo, sem resposta em 8 s) vira
pedido para colar o texto, nunca aviso montado sobre texto que não chegou. Post longo ("note")
chega cortado nesse endpoint; quando dá para perceber, a conferência avisa.

**Ajuste por conversa** (`ajustarRascunho`). Com o rascunho aberto, quem publica pede uma mudança
("encurta o resumo", "o prazo é dia 30"). A IA recebe o anúncio, o aviso como está no formulário
(com o que já foi editado à mão) e o pedido, e devolve o aviso inteiro, mudando só o pedido. A
resposta passa pela mesma conferência contra invenção, com uma fonte ampliada (`fonteDoAjuste`):
o anúncio mais o que quem publica escreveu (o pedido e os campos de fato do formulário). Um link
digitado à mão não cai no ajuste; um link inventado pela IA continua caindo. O ajuste não grava
nada: o rascunho original fica como estava, e a diferença dele para o publicado já inclui o que
os ajustes mudaram.

**Contra invenção** (`lib/interpretar-aviso.ts`). O link só fica se estiver escrito no
anúncio; o @ só se aparecer nele; o prazo só se o dia aparecer. O que não passa vira campo em
branco com um aviso na conferência. O motivo é concreto: um link plausível "completado" pela
IA mandaria a comunidade para um site falso de claim.

**Card.** O mais recente abre em destaque, na largura toda; os anteriores em duas colunas. A
ordem dentro do card é a de leitura: de quem é a notícia (inicial, projeto, ticker) e até
quando vale (prazo), o que aconteceu (título e tópicos), o alerta contra golpe, e só então o
resumo e os passos numerados. Quem administra edita o aviso pelo lápis do card
(`atualizarAviso`, que grava `atualizado_em`; o card mostra "editado").

**X, em duas partes** (`lib/compartilhar-x.ts`). A parte 1 (`postAnuncioDoAviso`) segue o
formato definido pela comunidade: "Anúncio do airdrop da @projeto 🪂" e três setas com os dados
que importam (o que será distribuído, a data prevista, e como chega com o cuidado contra golpe,
que é o alerta), e no fim o link do **post oficial** do projeto, que o X mostra como citação: o
leitor vê que a notícia veio da fonte. O título pode ser trocado no formulário. Para caber nos
280, os tópicos saem antes do alerta. A parte 2 (`postRespostaDaComunidade`) é a divulgação da Level Cripto Pro, e vai
como **resposta** ao anúncio. O link de publicação do X abre um post por vez, e a resposta
precisa do id do post respondido (`in_reply_to`); por isso a janela de compartilhar pede o link
do post recém-publicado antes de abrir a resposta. Todo membro pode compartilhar.

Campos que alimentam o post: `destaques` (um por linha), `ticker`, `alerta` e `post_oficial_x`.
A IA preenche os quatro; o ticker e o post oficial passam pela mesma conferência contra
invenção (precisam estar no texto colado), e o prompt separa prazo para agir de data de
lançamento.

**Discord.** Publicar um aviso também o manda ao canal de avisos (`DISCORD_WEBHOOK_AVISOS`,
separado do canal de operações de trade), no formato de embed (`lib/avisos-discord.ts`): título
com link para o mural, resumo, tópicos com "->", alerta, o que fazer, prazo, link e post oficial.
Mesmo desenho dos sinais: menções desligadas (um "@everyone" colado do anúncio vira texto),
`?wait=true` para o 200 ser confirmação de publicação, e `discord_enviado_em` gravado só quando
o Discord confirma. A publicação não depende do Discord; o card mostra a quem administra o aviso
que ainda não saiu, com o botão de enviar. Editar não reenvia. Avisos de antes do canal
aparecem como "ainda não saiu" e podem ser enviados pelo mesmo botão.

**Memória da IA dos avisos.** Os modelos gratuitos não podem ser re-treinados, então a IA
aprende pelo que entra no pedido (`montarMensagensAviso` com `MemoriaDaIA`, montada em
`db/queries/estilo-avisos.ts`):

- `rascunhos_aviso` guarda cada rascunho: o anúncio colado, os campos como a IA devolveu, o
  modelo que respondeu e, se publicado, o aviso que saiu dele (`publicarAviso` recebe o
  `rascunhoId`). Os três últimos pares (anúncio, aviso como está hoje) entram como conversa
  anterior, pergunta e resposta: é o sinal mais forte, porque o publicado já foi revisado.
  Rascunho avaliado como ruim não vira exemplo.
- A diferença entre o rascunho e o publicado, nos campos de estilo (título, tópicos, alerta,
  resumo, o que fazer), entra no sistema como "correções" (`correcoesEntre`). Link, prazo e @
  ficam de fora: são fatos do anúncio, não jeito de escrever.
- `regras_estilo_aviso` é o guia de estilo, com teto de 40 regras porque cada uma entra em todo
  pedido. Nasce do comentário ao avaliar um rascunho (👍/👎 no formulário de conferência) ou é
  escrita no diálogo "Treinar a IA" (aba Regras), onde também se apaga.
- `referencias_aviso` guarda avisos de fora que quem publica gosta (de outra comunidade, de
  outro projeto), colados inteiros na aba Referências do mesmo diálogo, com o porquê opcional
  ("alerta curto no topo"). As 4 mais recentes vão no sistema, cortadas em 1.200 caracteres,
  com a ordem de copiar o tom e a estrutura e **nunca** os fatos. Não entram como par de
  pergunta e resposta, como os exemplos: lá o anúncio e o aviso são do mesmo caso, aqui não há
  anúncio, e um par inventado ensinaria a IA a tirar fatos de onde não vieram. A conferência
  contra invenção pega um link que escape de uma referência, porque ele não está no anúncio.
  Teto de 30 guardadas.

As regras e as correções vão no sistema **depois** das regras fixas e com a ressalva de que não
valem acima delas: nenhuma regra de estilo autoriza inventar link. A conferência contra invenção
continua rodando na resposta, com exemplo ou sem. O `modelo` gravado no rascunho também é a base
para comparar as IAs pela nota que cada uma recebe.

## 26. Feed do X (removido)

Existiu de 23/10 a 18/11/2026: uma Lista pública do X mostrada pelo embed oficial. Saiu porque o
embed do X deixou de funcionar: o quadro de Lista quebra ao montar mesmo numa página HTML pura,
fora do site, e o login do X raramente chega ao iframe (navegadores bloqueiam cookie de
terceiros). Ler os posts no servidor pelo endpoint que o embed usa foi testado e funcionava, mas
foi descartado por decisão de produto: o site não guarda posts.

O lugar disso passou a ser o **mural de avisos** (§24): quem administra vê no X o post que
importa e publica o aviso, que sai no site, no Discord e, pelo botão, no X. A tabela
`configuracoes` (migração 0025) ficou, sem uso, para a próxima configuração do site.

## 27. Aviso de cadastro e e-mail de aprovação

**Para quem administra.** Cadastros na fila e pedidos de senha em aberto viram um número no item
Membros e no sino da barra superior, que passa a levar à tela de membros
(`contarPendenciasDeMembros`, só consultado para admin). Pedido de senha de admin não conta: a
tela não mostra admins, e o número ficaria sem ter como ser zerado. Ficou só no site, por escolha: um
e-mail a cada cadastro não foi pedido.

**Para quem foi aprovado.** Aprovar envia um e-mail ao endereço do cadastro avisando que o acesso
está liberado, com o link de entrar montado a partir do próprio pedido (vale em produção e em
teste). O envio é pela conta do Gmail com senha de app (`lib/email.ts`, nodemailer), sem serviço
de envio: não exige DNS do domínio, e o volume fica muito abaixo do limite de 500 por dia.

- O e-mail sai depois de a aprovação estar gravada, e só quando o status de fato mudou: o
  `UPDATE` exige status diferente e devolve a linha, então aprovar de novo não manda outro.
- `enviarEmail` nunca lança. Uma falha não desfaz a aprovação; o resultado (enviado, falhou com
  o motivo, ou desligado por falta das variáveis) volta para a tela, que diz a quem administra
  se precisa avisar a pessoa por outro canal. O aviso mora na página, não na linha aprovada,
  porque a linha some da fila ao aprovar (o mesmo motivo do diálogo da senha temporária).
- Conexão com o Gmail tem limite de tempo, para não segurar a resposta da aprovação.
- O texto (`lib/email-aprovacao.ts`) vai em texto e HTML simples, sem imagem, e escapa o nome que a
  pessoa digitou.
- Recusa não manda e-mail. A senha temporária continua sem ir por e-mail.

## 28. Testes de ponta a ponta

Os defeitos que mais escaparam foram de ligação, não de cálculo: clique roubado por um elemento
do gráfico, diálogo que fechava antes de a tela atualizar, botão fora de alcance. Teste unitário
não vê nada disso. `e2e/` roda o app de verdade (`next start`) num Chrome de verdade, pelo
Playwright, em cada push e pull request (job `e2e` em `.github/workflows/ci.yml`).

**Banco.** O app fala com o Neon pelo protocolo HTTP dele (`drizzle-orm/neon-http`), que um
Postgres comum não entende. No CI, um Postgres descartável recebe na frente a imagem
`local-neon-http-proxy` (fixada por digest), que responde nesse protocolo. `NEON_PROXY_LOCAL`
diz ao driver onde ela está (`lib/neon-local.ts`); sem a variável nada muda, e com ela o app
recusa subir na Vercel. O tradutor sobe como passo depois do banco, e não como serviço, porque
consulta o banco ao iniciar. `e2e/preparar.ts` aplica as migrações e cria as duas contas de
teste, e recusa qualquer banco que não seja local: as senhas estão no código.

**IA.** `e2e/ia-falsa.mjs` responde no formato da OpenAI, sem chave nem cota, com um aviso
montado do anúncio e, num ajuste, o aviso com o resumo trocado. O que se testa é o caminho da
tela ao banco; a qualidade do texto é assunto dos testes de `lib/interpretar-aviso`.

**Dados.** Um worker só, e cada teste cria o que usa com nome único, sem depender de ordem nem
de limpeza. E-mail e Discord vão desligados (variáveis vazias), para um teste nunca mandar
mensagem de verdade.

**Esperas.** O tradutor deixa o banco mais lento que o Neon, então as asserções esperam até
10 s. Um teste que só passa com espera curta vira instável no CI; quando um ficou instável (o
guia de estilo), a causa era da tela, não do teste: a regra apagada continuava visível até a
página recarregar, e a correção foi mostrar a confirmação do servidor na hora.
