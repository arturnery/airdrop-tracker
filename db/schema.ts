import { relations } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Schema do banco. Ver ARCHITECTURE.md §4 para o modelo e o porquê de cada
 * decisão. Os pontos que mais importam:
 *
 *  - **Dinheiro é `numeric`, nunca float** (§5). O Drizzle devolve `numeric`
 *    como string e `lib/money.ts` converte para centavos inteiros.
 *  - **Datas de evento são `date`, sem timezone** (§5). Um depósito de 25/06 é
 *    25/06 independentemente do fuso do servidor. Só instantes de sistema
 *    (`created_at`, `completed_at`) usam `timestamptz`.
 *  - **Movimento pendura no par projeto×conta**, via FK composta (§4.3-B), e
 *    não em `projects` e `accounts` soltos.
 *  - **`user_id` em toda tabela raiz** desde a primeira migração (§9.1).
 */

// ------------------------------------------------------------------- enums

export const userRoleEnum = pgEnum("user_role", ["admin", "membro"]);

export const userStatusEnum = pgEnum("user_status", [
  "pendente",
  "aprovado",
  "recusado",
]);

export const projectStatusEnum = pgEnum("project_status", [
  "pesquisando",
  "ativo",
  "pausado",
  "tge_anunciado",
  "distribuido",
  "descartado",
]);

/** Como o projeto é farmado: define a rotina de trabalho. */
export const projectCategoryEnum = pgEnum("project_category", [
  "liquidez",
  "interacoes",
  "perps",
]);

export const projectAccountStatusEnum = pgEnum("project_account_status", [
  "ativa",
  "pausada",
  "queimada",
]);

/**
 * `volume_traded` registra atividade, não caixa: fica FORA do saldo (§5).
 * `fee_gas` sai do bolso, não da posição, então também não entra no saldo:
 * mas é descontado do resultado.
 */
export const transactionTypeEnum = pgEnum("transaction_type", [
  "deposit",
  "withdrawal",
  "trade_pnl",
  "yield",
  "fee_gas",
  "volume_traded",
  "other",
]);

export const recurrenceEnum = pgEnum("recurrence", [
  "none",
  "daily",
  "weekly",
  "monthly",
  "every_n_days",
]);

export const goalMetricEnum = pgEnum("goal_metric", [
  "volume_usd",
  "balance_usd",
  "points",
  "tx_count",
  "days_active",
]);

export const importStatusEnum = pgEnum("import_status", [
  "concluida",
  "revertida",
]);

// ------------------------------------------------------------------ usuários

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** Usado na URL do perfil compartilhado: /u/artur. */
  handle: text("handle").unique(),
  displayName: text("display_name"),
  /**
   * Hash da senha: nunca a senha. Nulo enquanto não definida: a conta semeada
   * por `npm run db:seed` existe antes de ter senha.
   */
  passwordHash: text("password_hash"),
  role: userRoleEnum("role").notNull().default("membro"),
  status: userStatusEnum("status").notNull().default("pendente"),
  /**
   * Conta de demonstração, com senha publicada no README.
   *
   * É uma coluna e não um valor de `role` porque não substitui o papel: a conta
   * demo continua sendo `membro` para todo efeito de autorização, e virar um
   * terceiro papel obrigaria a revisar cada comparação de `role` no sistema.
   *
   * O que a marca muda é pontual: nome e senha ficam travados. Sem isso, a
   * primeira pessoa a entrar poderia trocar a senha e trancar todas as
   * seguintes do lado de fora, ou renomear a conta para algo que o próximo
   * visitante veria na barra lateral.
   */
  isDemo: boolean("is_demo").notNull().default(false),
  /**
   * Senha temporária entregue por quem administra: o acesso fica restrito à
   * troca de senha até a pessoa definir a dela.
   *
   * A restrição é verificada no servidor, a cada requisição. Esconder as telas
   * não bastaria: as Server Actions continuariam alcançáveis, e é justamente
   * quem entrou com uma senha que não escolheu que não deve poder agir.
   */
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  /**
   * Última vez que as ocorrências recorrentes foram materializadas.
   *
   * O motor roda na leitura (§6), e sem esta marca ele refazia o cálculo a cada
   * navegação: cinco consultas para concluir, quase sempre, que não havia nada
   * a criar. Ler uma tela não deveria custar isso.
   *
   * Fica em `users` e não numa tabela própria porque é um dado por pessoa, lido
   * junto do resto e escrito raramente.
   */
  ocorrenciasEm: timestamp("ocorrencias_em", { withTimezone: true }),
  /**
   * Última versão do changelog que a pessoa já viu, para o sino de novidades.
   *
   * Guarda a versão (`"1.8"`), não uma data: comparar com `versaoAtual` de
   * `lib/changelog` é uma comparação de string, sem depender de quando cada
   * uma foi publicada. Nulo enquanto a pessoa nunca abriu `/novidades`, e
   * nesse estado qualquer versão já conta como não vista.
   */
  novidadesVistasVersao: text("novidades_vistas_versao"),
  /**
   * Até quando a pessoa já viu os sinais de trade: o sininho do menu conta os
   * publicados depois disso. Nulo para quem nunca abriu a página de sinais.
   */
  sinaisVistosEm: timestamp("sinais_vistos_em", { withTimezone: true }),
  /**
   * Aparece no ranking da comunidade (resultado e pontos). Começa ligado,
   * por decisão de produto: todos entram, e quem não quiser expor os números
   * sai pelo perfil. Conta de demonstração nunca entra em produção, liga ou
   * não (ver `db/queries/ranking.ts`).
   */
  aparecerNoRanking: boolean("aparecer_no_ranking").notNull().default(true),
  /** Quando o acesso foi liberado ou recusado; nulo enquanto pendente. */
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  /** Por que foi recusado. Visível só para quem administra. */
  reviewNote: text("review_note"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** O que o perfil mostra para outros membros. Ver §9.2. */
export const profileSettings = pgTable("profile_settings", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  isShared: boolean("is_shared").notNull().default(false),
  showProjects: boolean("show_projects").notNull().default(true),
  showTasks: boolean("show_tasks").notNull().default(true),
  showValues: boolean("show_values").notNull().default(false),
  showAccounts: boolean("show_accounts").notNull().default(false),
  /** Endereço 0x…: nasce desligado; ver o aviso em §9.2. */
  showWallets: boolean("show_wallets").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// -------------------------------------------------------------------- contas

/** Carteira ou perfil de navegador. Entidade global do usuário (§2.1). */
export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    walletAddress: text("wallet_address"),
    email: text("email"),
    notes: text("notes"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [unique("accounts_user_label_unq").on(t.userId, t.label)],
);

// ------------------------------------------------------------------ projetos

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    status: projectStatusEnum("status").notNull().default("ativo"),
    category: projectCategoryEnum("category"),
    /** Nome do programa de pontos ("Pontos", "XP"); nulo = não tem (§4.4). */
    pointsLabel: text("points_label"),
    chain: text("chain"),
    /**
     * Escala de 1 a 3 (baixa, média, alta). Era 1 a 5; o padrão acompanhou a
     * mudança, de 3 (meio da escala velha) para 2 (meio da nova), senão um
     * projeto criado sem escolher prioridade nasceria "alta" por acidente.
     */
    priority: smallint("priority").notNull().default(2),
    websiteUrl: text("website_url"),
    discordUrl: text("discord_url"),
    twitterUrl: text("twitter_url"),
    docsUrl: text("docs_url"),
    /** Vídeo tutorial do projeto: o ícone do YouTube ao lado do nome abre ele. */
    tutorialUrl: text("tutorial_url"),
    expectedTgeDate: date("expected_tge_date"),
    notes: text("notes"),
    /**
     * De qual entrada do catálogo da comunidade este projeto veio, quando veio
     * de lá. `null` é o caso comum: a grande maioria continua cadastrada à
     * mão. `ON DELETE SET NULL` porque apagar a entrada do catálogo não deve
     * apagar o projeto de quem já adotou (§13.3 do ARCHITECTURE): o projeto
     * adotado é da pessoa, indistinguível de um criado à mão.
     */
    adoptedFromId: uuid("adopted_from_id").references(
      (): AnyPgColumn => catalogProjects.id,
      { onDelete: "set null" },
    ),
    /**
     * Na aba "Farmando agora". Escolha da pessoa, separada do status: entra
     * só projeto ativo, e sair exige dizer o motivo, que vira o status novo
     * e fica registrado em `saidaDoFarmMotivo` (ARCHITECTURE §21).
     */
    farmando: boolean("farmando").notNull().default(false),
    saidaDoFarmMotivo: text("saida_do_farm_motivo"),
    saidaDoFarmEm: timestamp("saida_do_farm_em", { withTimezone: true }),
    /**
     * Último status do destaque (catálogo) que a pessoa já viu. Quando quem
     * administra muda o status do projeto destacado, o do catálogo muda junto
     * e fica diferente deste: é o aviso "o admin marcou como distribuído",
     * até a pessoa atualizar o dela ou decidir manter.
     */
    statusDoDestaqueVisto: projectStatusEnum("status_do_destaque_visto"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    unique("projects_user_slug_unq").on(t.userId, t.slug),
    // Necessário para o upsert do importador de planilha (§7.1).
    unique("projects_user_name_unq").on(t.userId, t.name),
    // Impede adotar a mesma entrada do catálogo duas vezes. NULL não conta
    // como duplicata para o Postgres, então quem nunca adotou nada não é
    // afetado por esta regra.
    unique("projects_user_adopted_unq").on(t.userId, t.adoptedFromId),
  ],
);

/**
 * Catálogo de projetos da comunidade (ARCHITECTURE §13).
 *
 * Entrada **independente** da linha em `projects` que a originou: ao publicar,
 * os campos editoriais são copiados para cá, e ao adotar, são copiados de cá
 * para um projeto novo. Nenhuma leitura de tela atravessa essa fronteira, e é
 * essa independência que elimina o risco de uma ação de quem administra
 * alcançar dado financeiro de outra pessoa (§13.5): a tabela não tem status,
 * aporte, tarefa nem anotação nenhuma, só o que é igual para todo mundo.
 *
 * `sourceProjectId` é o caminho de volta até o projeto de quem publicou, usado
 * só para saber se um projeto já está destacado e para recopiar os campos
 * quando a pessoa atualiza. `ON DELETE SET NULL`: apagar o projeto de origem
 * não apaga a entrada já publicada, ela só perde a lupa para os dados
 * originais e passa a valer pelo que já foi copiado.
 *
 * `publishedAt` nulo é o estado "fora do catálogo". Não existe um segundo
 * estado de rascunho como o desenho original previa: aqui a entrada nasce
 * junto do clique em "Destacar", então rascunho e publicado seriam o mesmo
 * instante.
 */
export const catalogProjects = pgTable(
  "catalog_projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    category: projectCategoryEnum("category"),
    pointsLabel: text("points_label"),
    chain: text("chain"),
    /**
     * Copiada do projeto de quem publicou, no momento de destacar. É a
     * primeira exceção à divisão editorial/pessoal do §13.2: prioridade é
     * pessoal por natureza (o quanto importa **para quem farma**), e mesmo
     * assim entra aqui porque, com um administrador só, a prioridade de
     * quem cura é o único sinal de "vale a pena" que existe para oferecer.
     * Quem adota recebe esta prioridade como ponto de partida, e pode mudar
     * o próprio valor depois sem afetar o do catálogo.
     */
    priority: smallint("priority").notNull().default(2),
    /**
     * Status do projeto de quem publicou, copiado a cada mudança dele. Segunda
     * exceção à divisão editorial/pessoal, pelo mesmo motivo da prioridade:
     * "esse projeto ainda está ativo?" é a informação que a comunidade precisa
     * do curador. Copiado, e não lido do projeto de origem, para nenhuma
     * leitura de outra pessoa atravessar até a linha pessoal de quem publicou.
     */
    status: projectStatusEnum("status").notNull().default("ativo"),
    websiteUrl: text("website_url"),
    discordUrl: text("discord_url"),
    twitterUrl: text("twitter_url"),
    docsUrl: text("docs_url"),
    expectedTgeDate: date("expected_tge_date"),
    /** Texto para a comunidade, escrito por quem publica. Distinto de `notes`,
     *  que é pessoal e nunca sai da conta de quem escreveu. */
    summary: text("summary"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sourceProjectId: uuid("source_project_id").references(
      (): AnyPgColumn => projects.id,
      { onDelete: "set null" },
    ),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Um projeto só pode estar destacado uma vez. NULL (entrada sem projeto de
    // origem) não conta como duplicata.
    unique("catalog_source_project_unq").on(t.sourceProjectId),
  ],
);

/**
 * Junção projeto × conta, com dados próprios.
 *
 * A chave composta é alvo das FKs das tabelas de movimento (§4.3-B): é ela que
 * impede registrar dinheiro numa conta nunca vinculada àquele projeto.
 */
export const projectAccounts = pgTable(
  "project_accounts",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    status: projectAccountStatusEnum("status").notNull().default("ativa"),
    startedAt: date("started_at").notNull(),
    notes: text("notes"),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.accountId] })],
);

// --------------------------------------------------------------- lançamentos

/**
 * Livro-razão. O saldo de um par projeto×conta é a soma dos lançamentos:
 * não existe registro de saldo em separado (§2.2).
 */
export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    accountId: uuid("account_id").notNull(),
    occurredAt: date("occurred_at").notNull(),
    type: transactionTypeEnum("type").notNull(),
    /** Valor em dólar na data. Negativo em perda, retirada e taxa. */
    amountUsd: numeric("amount_usd", { precision: 18, scale: 2 }).notNull(),
    /** Preenchidos quando o aporte foi em token: quantidade, para o preço de entrada. */
    tokenSymbol: text("token_symbol"),
    tokenAmount: numeric("token_amount", { precision: 36, scale: 18 }),
    description: text("description"),
    importBatchId: uuid("import_batch_id"),
    /** Idempotência da importação: reimportar o mesmo arquivo não duplica. */
    dedupeKey: text("dedupe_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.accountId],
      foreignColumns: [projectAccounts.projectId, projectAccounts.accountId],
      name: "transactions_project_account_fk",
    }).onDelete("cascade"),
    index("transactions_user_project_date_idx").on(
      t.userId,
      t.projectId,
      t.occurredAt,
    ),
    unique("transactions_user_dedupe_unq").on(t.userId, t.dedupeKey),
  ],
);

// -------------------------------------------------------------------- pontos

/**
 * Foto do acumulado de pontos. Programas exibem total, não extrato: o ganho
 * do período sai da diferença entre duas medições (§4.4).
 */
export const pointsSnapshots = pgTable(
  "points_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    accountId: uuid("account_id").notNull(),
    takenAt: date("taken_at").notNull(),
    points: numeric("points", { precision: 24, scale: 4 }).notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.accountId],
      foreignColumns: [projectAccounts.projectId, projectAccounts.accountId],
      name: "points_project_account_fk",
    }).onDelete("cascade"),
    // Uma medição por par por dia: reinformar corrige em vez de duplicar.
    unique("points_pair_day_unq").on(t.projectId, t.accountId, t.takenAt),
  ],
);

// ------------------------------------------------------------------- tarefas

export const tasks = pgTable("tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  /** Nulo = a tarefa vale para todas as contas do projeto. */
  accountId: uuid("account_id").references(() => accounts.id, {
    onDelete: "cascade",
  }),
  title: text("title").notNull(),
  description: text("description"),
  recurrence: recurrenceEnum("recurrence").notNull().default("none"),
  intervalDays: smallint("interval_days"),
  dueDate: date("due_date"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Ocorrências materializadas.
 *
 * A constraint única garante idempotência do motor de recorrência (§6): o
 * `INSERT ... ON CONFLICT DO NOTHING` pode rodar quantas vezes for.
 */
export const taskOccurrences = pgTable(
  "task_occurrences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    dueDate: date("due_date").notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    skipped: boolean("skipped").notNull().default(false),
  },
  (t) => [
    unique("occurrences_task_account_date_unq").on(
      t.taskId,
      t.accountId,
      t.dueDate,
    ),
  ],
);

// --------------------------------------------------------------------- metas

export const goals = pgTable("goals", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").references(() => accounts.id, {
    onDelete: "cascade",
  }),
  title: text("title").notNull(),
  metric: goalMetricEnum("metric").notNull(),
  targetValue: numeric("target_value", { precision: 18, scale: 2 }).notNull(),
  deadline: date("deadline"),
  achievedAt: timestamp("achieved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Progresso manual de meta.
 *
 * Só para métricas que não se derivam de outra tabela (§4.3-C). `current_value`
 * não existe como coluna: valor calculado guardado diverge quando um registro
 * antigo é editado.
 */
export const goalEntries = pgTable("goal_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  goalId: uuid("goal_id")
    .notNull()
    .references(() => goals.id, { onDelete: "cascade" }),
  occurredAt: date("occurred_at").notNull(),
  value: numeric("value", { precision: 18, scale: 2 }).notNull(),
  note: text("note"),
});

/**
 * Medição de volume operado acumulado.
 *
 * Mesma natureza dos pontos, e pelo mesmo motivo: a plataforma mostra um
 * **acumulado**, não um extrato. Quem lançava incrementos precisava calcular de
 * cabeça quanto tinha rodado desde a última vez, e um lançamento esquecido
 * sumia do total sem deixar rastro. Aqui se registra o número que está na tela
 * da corretora, e o ganho do período sai da diferença entre duas medições.
 *
 * É foto, e não fluxo: por isso tabela separada de `transactions`, que é a
 * distinção que sustenta o modelo inteiro (§2).
 *
 * Volume continua fora do saldo e do resultado. Ele mede atividade para
 * critério de elegibilidade, e somá-lo ao dinheiro inflaria o capital.
 */
export const volumeSnapshots = pgTable(
  "volume_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    accountId: uuid("account_id").notNull(),
    takenAt: date("taken_at").notNull(),
    volumeUsd: numeric("volume_usd", { precision: 18, scale: 2 }).notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.accountId],
      foreignColumns: [projectAccounts.projectId, projectAccounts.accountId],
      name: "volume_project_account_fk",
    }).onDelete("cascade"),
    // Uma medição por par por dia: reinformar corrige em vez de duplicar.
    unique("volume_pair_day_unq").on(t.projectId, t.accountId, t.takenAt),
  ],
);

// --------------------------------------------------------------- recebimentos

export const airdropClaims = pgTable(
  "airdrop_claims",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    accountId: uuid("account_id").notNull(),
    receivedAt: date("received_at").notNull(),
    tokenSymbol: text("token_symbol").notNull(),
    /*
     * Quantidade e preço são opcionais, e o valor em dólar não.
     *
     * Quem sabe quanto recebeu e a que preço informa os dois, e o valor sai da
     * multiplicação. Quem só sabe que "deu uns $75" informa o total direto. O
     * segundo caso é comum quando o token já foi vendido, ou quando o valor
     * veio de um resumo da corretora: exigir a decomposição obrigaria a
     * inventar um dos dois números, e um número inventado no banco é pior do
     * que um campo vazio.
     *
     * `value_usd` continua obrigatório porque é o que entra no resultado.
     * Nenhuma soma depende de quantidade ou preço.
     */
    tokenAmount: numeric("token_amount", { precision: 36, scale: 18 }),
    priceUsd: numeric("price_usd", { precision: 18, scale: 8 }),
    /** Congelado no registro: o preço muda depois, o histórico não. */
    valueUsd: numeric("value_usd", { precision: 18, scale: 2 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.accountId],
      foreignColumns: [projectAccounts.projectId, projectAccounts.accountId],
      name: "claims_project_account_fk",
    }).onDelete("cascade"),
  ],
);

// ---------------------------------------------------------------- importação

/** Rastro de cada importação, para desfazer o lote sem tocar no resto (§7.3). */
export const importBatches = pgTable("import_batches", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  filename: text("filename").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  rowCount: integer("row_count").notNull().default(0),
  createdProjects: integer("created_projects").notNull().default(0),
  createdAccounts: integer("created_accounts").notNull().default(0),
  status: importStatusEnum("status").notNull().default("concluida"),
});

// ------------------------------------------------------------------ relações

export const usersRelations = relations(users, ({ many, one }) => ({
  accounts: many(accounts),
  projects: many(projects),
  transactions: many(transactions),
  settings: one(profileSettings),
}));

export const projectsRelations = relations(projects, ({ one, many }) => ({
  user: one(users, { fields: [projects.userId], references: [users.id] }),
  contas: many(projectAccounts),
  transactions: many(transactions),
  tasks: many(tasks),
  goals: many(goals),
}));

export const accountsRelations = relations(accounts, ({ one, many }) => ({
  user: one(users, { fields: [accounts.userId], references: [users.id] }),
  projetos: many(projectAccounts),
}));

export const projectAccountsRelations = relations(projectAccounts, ({ one }) => ({
  project: one(projects, {
    fields: [projectAccounts.projectId],
    references: [projects.id],
  }),
  account: one(accounts, {
    fields: [projectAccounts.accountId],
    references: [accounts.id],
  }),
}));

export const tasksRelations = relations(tasks, ({ one, many }) => ({
  project: one(projects, { fields: [tasks.projectId], references: [projects.id] }),
  occurrences: many(taskOccurrences),
}));

export const taskOccurrencesRelations = relations(taskOccurrences, ({ one }) => ({
  task: one(tasks, { fields: [taskOccurrences.taskId], references: [tasks.id] }),
}));

export const goalsRelations = relations(goals, ({ one, many }) => ({
  project: one(projects, { fields: [goals.projectId], references: [projects.id] }),
  entries: many(goalEntries),
}));

// --------------------------------------------------------------------- tipos

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Account = typeof accounts.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type ProjectAccount = typeof projectAccounts.$inferSelect;
export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;
export type PointsSnapshot = typeof pointsSnapshots.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type TaskOccurrence = typeof taskOccurrences.$inferSelect;
export type Goal = typeof goals.$inferSelect;
export type AirdropClaim = typeof airdropClaims.$inferSelect;
export type ImportBatch = typeof importBatches.$inferSelect;
export type ProfileSettings = typeof profileSettings.$inferSelect;

/**
 * Pedidos de redefinição de senha.
 *
 * Não há envio automático de e-mail, e para uma comunidade fechada com
 * aprovação manual isso é infraestrutura que não se paga. O pedido vira uma
 * notificação na área de administração, e quem administra gera a senha
 * temporária.
 *
 * A linha só existe se a conta existir. A tela responde a mesma coisa nos dois
 * casos, então quem testa endereços alheios não descobre nada; a diferença fica
 * no banco, invisível para quem pediu.
 */
export const passwordResetRequests = pgTable(
  "password_reset_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    requestedAt: timestamp("requested_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Quando quem administra gerou a senha. Nulo enquanto está na fila. */
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [index("reset_requests_user_idx").on(t.userId, t.requestedAt)],
);

export const feedbackTipoEnum = pgEnum("feedback_tipo", [
  "bug",
  "duvida",
  "sugestao",
]);

/**
 * Relatos de suporte e feedback. Ver ARCHITECTURE.md §14.
 *
 * O valor está nos três campos de contexto (`rota`, `versao`, `user_id`), não
 * na mensagem: relato que chega por fora vem sem eles, e descobrir em qual tela
 * e em qual versão algo quebrou custa mais idas e voltas que o próprio conserto.
 *
 * Não há tabela de respostas: a resposta sai por e-mail, que já está no
 * cadastro. Conversa registrada exigiria thread e estado, e seria a quarta fila
 * com o mesmo desenho das outras três.
 */
export const feedback = pgTable(
  "feedback",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tipo: feedbackTipoEnum("tipo").notNull(),
    mensagem: text("mensagem").notNull(),
    /** Tela de origem, capturada no envio: metade dos relatos se resolve com ela. */
    rota: text("rota"),
    /** Versão do changelog no momento do envio, para separar defeito já corrigido. */
    versao: text("versao"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lidoEm: timestamp("lido_em", { withTimezone: true }),
    resolvidoEm: timestamp("resolvido_em", { withTimezone: true }),
  },
  (t) => [index("feedback_criado_idx").on(t.createdAt)],
);

/**
 * Tentativas de login que falharam. Ver a auditoria em ARCHITECTURE §16.3.
 *
 * Existe para limitar força bruta. Sem ela, uma senha fraca cai por tentativa
 * e erro: bcrypt com custo 12 torna cada tentativa cara (~250ms), o que atrasa
 * um ataque mas não o impede quando ele roda em paralelo por horas.
 *
 * Guarda o e-mail tentado, e não o usuário, de propósito: tentativa contra
 * conta inexistente também precisa ser contada, senão o tempo de resposta
 * passaria a distinguir e-mail cadastrado de não cadastrado, que é justamente o
 * que a recusa única evita.
 */
export const loginAttempts = pgTable(
  "login_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    tentadoEm: timestamp("tentado_em", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("login_attempts_email_idx").on(t.email, t.tentadoEm)],
);

/**
 * Cada pedido feito à IA que interpreta lançamentos (`actions/ia.ts`).
 *
 * Existe só para os limites de uso: um por pessoa e um total, porque a conta
 * de demonstração é pública e cada pedido custa dinheiro na chave do dono do
 * sistema. Não guarda o texto enviado: para contar, basta quem e quando.
 */
export const iaUsos = pgTable(
  "ia_usos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    criadoEm: timestamp("criado_em", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("ia_usos_usuario_idx").on(t.userId, t.criadoEm),
    index("ia_usos_criado_idx").on(t.criadoEm),
  ],
);

/** Uma vez só, toda semana ou a cada duas semanas, no mesmo dia e horário. */
export const recorrenciaLiveEnum = pgEnum("recorrencia_live", [
  "nenhuma",
  "semanal",
  "quinzenal",
]);

/**
 * Lives e eventos da comunidade, cadastrados por quem administra e vistos por
 * todos no calendário do mês.
 *
 * Conteúdo compartilhado, como o catálogo (§13): não tem dono no sentido de
 * isolamento, e só quem administra escreve (`exigirAdministrador`). `criadoPor`
 * fica para saber quem cadastrou, e vira nulo se a conta for apagada, em vez
 * de levar a live junto.
 *
 * `titulo` é o tema ("Visão de Mercado") e `apresentador` quem conduz
 * ("Papini + Guigo"), separados porque o calendário mostra os dois em linhas
 * diferentes. `destaque` marca o evento especial do mês.
 *
 * A recorrência repete a live a partir de `inicioEm`. As ocorrências são
 * calculadas na leitura (`lib/lives.ts`), como as tarefas: sem cron, sem
 * estado a perder.
 */
export const lives = pgTable(
  "lives",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    titulo: text("titulo").notNull(),
    apresentador: text("apresentador"),
    descricao: text("descricao"),
    link: text("link"),
    inicioEm: timestamp("inicio_em", { withTimezone: true }).notNull(),
    recorrencia: recorrenciaLiveEnum("recorrencia").notNull().default("nenhuma"),
    /** Último dia (em Brasília) em que a recorrência vale. Nulo: sem fim. */
    repetirAte: date("repetir_ate"),
    destaque: boolean("destaque").notNull().default(false),
    criadoPor: uuid("criado_por").references(() => users.id, { onDelete: "set null" }),
    criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("lives_inicio_idx").on(t.inicioEm)],
);

export const direcaoSinalEnum = pgEnum("direcao_sinal", ["compra", "venda"]);
export const statusSinalEnum = pgEnum("status_sinal", ["aberto", "encerrado", "cancelado"]);
/** Por onde o sinal saiu: num dos alvos, no stop ou num preço escolhido. */
export const saidaSinalEnum = pgEnum("saida_sinal", ["alvo1", "alvo2", "alvo3", "alvo4", "stop", "manual"]);

/**
 * Sinais de trade publicados para a comunidade: a operação montada (ativo,
 * direção, entrada, stop, alvos), não o print de onde ela foi lida.
 *
 * Conteúdo compartilhado, como as lives: só quem tem permissão publica, todos
 * leem. Os preços são `numeric` sem escala fixa, porque vão de 0,00000123 a
 * 100.000; voltam como texto e assim são mostrados, sem passar por ponto
 * flutuante. A coerência entre direção e preços é conferida em
 * `lib/sinais.ts` antes de gravar.
 *
 * Fechar o sinal grava por onde ele saiu (`saida`) e a que preço
 * (`precoSaida`); o resultado em % e em R é calculado desse preço, em
 * `lib/sinais.ts`, e não digitado. "Cancelado" é o sinal que não chegou a
 * acionar: sai da lista sem entrar no placar.
 * `discordEnviadoEm` registra se o aviso no Discord saiu: um envio que falhou
 * fica visível em vez de presumido.
 */
export const sinaisTrade = pgTable(
  "sinais_trade",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ativo: text("ativo").notNull(),
    direcao: direcaoSinalEnum("direcao").notNull(),
    entrada: numeric("entrada").notNull(),
    entradaAte: numeric("entrada_ate"),
    stop: numeric("stop").notNull(),
    alvos: numeric("alvos").array().notNull(),
    timeframe: text("timeframe"),
    observacao: text("observacao"),
    status: statusSinalEnum("status").notNull().default("aberto"),
    publicadoPor: uuid("publicado_por").references(() => users.id, { onDelete: "set null" }),
    publicadoEm: timestamp("publicado_em", { withTimezone: true }).notNull().defaultNow(),
    discordEnviadoEm: timestamp("discord_enviado_em", { withTimezone: true }),
    saida: saidaSinalEnum("saida"),
    precoSaida: numeric("preco_saida"),
    encerradoEm: timestamp("encerrado_em", { withTimezone: true }),
  },
  (t) => [index("sinais_publicado_idx").on(t.publicadoEm)],
);

/**
 * Quem entrou em qual operação, e com quanto em dólar. É o que transforma o
 * resultado da operação (em %, igual para todos) no resultado de cada um:
 * entrou com US$ 200 numa operação de +5%, ganhou US$ 10.
 *
 * Uma entrada por pessoa por operação: entrar de novo corrige o valor. Só
 * se entra (ou se sai) com a operação aberta; depois de fechada, a entrada
 * vira registro. Dado pessoal da área de trade: não alcança nada da área de
 * airdrops.
 */
export const entradasTrade = pgTable(
  "entradas_trade",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sinalId: uuid("sinal_id")
      .notNull()
      .references(() => sinaisTrade.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    valorUsd: numeric("valor_usd", { precision: 14, scale: 2 }).notNull(),
    entrouEm: timestamp("entrou_em", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("entradas_sinal_usuario_unq").on(t.sinalId, t.userId)],
);

// ------------------------------------------------------------------- avisos

/**
 * Cada aviso pertence a uma área, e cada área tem o seu mural: notícia de
 * airdrop não se mistura com a de mercado ou de trade. Por enquanto só existe
 * o mural de Airdrops; uma área nova é um valor a mais aqui e um mural a mais
 * no menu.
 */
export const areaAvisoEnum = pgEnum("area_aviso", ["airdrops"]);

/**
 * Avisos publicados para a comunidade (ARCHITECTURE §24). Quem administra
 * escreve, ou cola o anúncio do projeto e a IA prepara o texto; todos leem.
 *
 * `chamadaX` é a frase do post do X; o post inteiro (com o @ do projeto, o
 * link e o rodapé da comunidade) é montado na hora, em `lib/compartilhar-x`,
 * para o rodapé mudar num lugar só.
 */
export const avisos = pgTable(
  "avisos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    area: areaAvisoEnum("area").notNull(),
    titulo: text("titulo").notNull(),
    resumo: text("resumo").notNull(),
    acao: text("acao"),
    prazo: date("prazo"),
    link: text("link"),
    projeto: text("projeto"),
    perfilX: text("perfil_x"),
    chamadaX: text("chamada_x"),
    /** Os pontos principais do anúncio, um por linha: viram os "👉" do post e a lista do card. */
    destaques: text("destaques"),
    /** O ticker do token, sem o "$" (XTEN). Vira a hashtag do post. */
    ticker: text("ticker"),
    /** O alerta contra golpe, uma frase ("O claim ainda não abriu"). */
    alerta: text("alerta"),
    /** O post oficial do projeto no X: o post da comunidade sai citando ele. */
    postOficialX: text("post_oficial_x"),
    /** Quando o Discord confirmou o aviso no canal; nulo é "não saiu" (ou não havia canal). */
    discordEnviadoEm: timestamp("discord_enviado_em", { withTimezone: true }),
    atualizadoEm: timestamp("atualizado_em", { withTimezone: true }),
    publicadoPor: uuid("publicado_por").references(() => users.id, { onDelete: "set null" }),
    publicadoEm: timestamp("publicado_em", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("avisos_area_publicado_idx").on(t.area, t.publicadoEm)],
);

/**
 * Cada rascunho que a IA montou a partir de um anúncio (ARCHITECTURE §24).
 *
 * É a memória que faz a IA dos avisos melhorar com o uso, já que os modelos
 * gratuitos não podem ser re-treinados: o anúncio original junto do aviso que
 * saiu publicado vira exemplo nos próximos pedidos, e a diferença entre o que
 * a IA escreveu (`sugestao`) e o que foi publicado mostra o que ela erra.
 *
 * `avisoId` nulo é rascunho descartado. `nota` e `comentario` são a avaliação
 * de quem publica; o comentário também vira regra em `regras_estilo_aviso`.
 */
export const rascunhosAviso = pgTable(
  "rascunhos_aviso",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    anuncio: text("anuncio").notNull(),
    /** Os campos como a IA devolveu, já conferidos (`ValoresAviso`). */
    sugestao: jsonb("sugestao").notNull(),
    /** O modelo que respondeu primeiro: base para comparar as IAs. */
    modelo: text("modelo"),
    nota: text("nota", { enum: ["boa", "ruim"] }),
    comentario: text("comentario"),
    avisoId: uuid("aviso_id").references(() => avisos.id, { onDelete: "set null" }),
    criadoPor: uuid("criado_por").references(() => users.id, { onDelete: "set null" }),
    criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("rascunhos_aviso_aviso_idx").on(t.avisoId)],
);

/**
 * O guia de estilo da IA dos avisos: frases curtas de quem publica ("não usar
 * exclamação"), que entram em todo pedido. Valem acima do estilo dos
 * exemplos, nunca acima das regras contra inventar link, @ ou prazo.
 */
export const regrasEstiloAviso = pgTable("regras_estilo_aviso", {
  id: uuid("id").primaryKey().defaultRandom(),
  texto: text("texto").notNull(),
  criadoPor: uuid("criado_por").references(() => users.id, { onDelete: "set null" }),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Avisos de fora que quem publica gosta (de outra comunidade, de outro
 * projeto): a IA lê os mais recentes como referência de tom e estrutura.
 * `observacao` é o porquê ("gosto do alerta curto no topo"), que ensina mais
 * que o texto sozinho.
 */
export const referenciasAviso = pgTable("referencias_aviso", {
  id: uuid("id").primaryKey().defaultRandom(),
  texto: text("texto").notNull(),
  observacao: text("observacao"),
  criadoPor: uuid("criado_por").references(() => users.id, { onDelete: "set null" }),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A saúde de cada modelo de IA: quando respondeu bem pela última vez e, se
 * está falhando, desde quando e com qual erro (ARCHITECTURE §18.9).
 *
 * Existe porque a disputa entre modelos esconde falha: um modelo grátis que
 * sai do ar continua "funcionando" enquanto outro ganha a corrida, e ninguém
 * percebe. Uma linha por modelo, atualizada a cada tentativa; quem administra
 * vê o quadro na página de Suporte.
 */
export const iaSaude = pgTable("ia_saude", {
  modelo: text("modelo").primaryKey(),
  ultimoOk: timestamp("ultimo_ok", { withTimezone: true }),
  ultimaFalha: timestamp("ultima_falha", { withTimezone: true }),
  tipoFalha: text("tipo_falha"),
  detalheFalha: text("detalhe_falha"),
  /** Falhas desde o último sucesso. Zera quando o modelo volta a responder. */
  falhasSeguidas: integer("falhas_seguidas").notNull().default(0),
});

/**
 * Configurações do site que quem administra muda pela tela, uma por chave.
 * Valor em texto; cada chave é validada na ação que a grava. Nasceu para o
 * link da Lista do X do feed de projetos, que saiu (ARCHITECTURE §26); fica
 * vazia à espera da próxima configuração, em vez de uma migração só para
 * apagá-la.
 */
export const configuracoes = pgTable("configuracoes", {
  chave: text("chave").primaryKey(),
  valor: text("valor").notNull(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoPor: uuid("atualizado_por").references(() => users.id, { onDelete: "set null" }),
});
