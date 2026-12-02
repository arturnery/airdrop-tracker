import { defineConfig, devices } from "@playwright/test";

/**
 * Testes de ponta a ponta (ARCHITECTURE §28): o app de verdade, num navegador
 * de verdade, contra um Postgres descartável e uma IA falsa.
 *
 * O banco precisa estar de pé e preparado antes (`e2e/preparar.ts`); o CI faz
 * isso nos passos anteriores. Os servidores (IA falsa e `next start`) sobem
 * daqui, e localmente são reaproveitados se já estiverem rodando.
 *
 * Um worker só: os testes dividem o mesmo banco, e cada um cria os próprios
 * dados com nome único em vez de depender de ordem.
 */
const PORTA = 3200;

/** As variáveis do app nos testes. Nenhuma é segredo; as de serviços externos vão vazias de propósito. */
export const AMBIENTE_E2E = {
  NEON_PROXY_LOCAL: "http://db.localtest.me:4444/sql",
  DATABASE_URL: "postgres://postgres:postgres@db.localtest.me:5432/main",
  AUTH_SECRET: "e2e-secret-com-mais-de-trinta-e-dois-caracteres",
  AUTH_TRUST_HOST: "true",
  ADMIN_EMAIL: "admin@e2e.example.com",
  IA_API_KEY: "falsa",
  IA_BASE_URL: "http://localhost:4010/v1",
  IA_MODELO: "falso",
  IA_MODELO_RESERVA: "",
  IA2_API_KEY: "",
  IA2_BASE_URL: "",
  IA2_MODELO: "",
  IA_AVISO_API_KEY: "falsa",
  IA_AVISO_BASE_URL: "http://localhost:4010/v1",
  IA_AVISO_MODELO: "falso-avisos", // outro nome: o modelo dos avisos sai das outras tarefas
  IA_AVISO_MODELO_RESERVA: "",
  GMAIL_USUARIO: "",
  GMAIL_SENHA_APP: "",
  DISCORD_WEBHOOK_AVISOS: "",
  DISCORD_WEBHOOK_SINAIS: "",
};

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.spec.ts",
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  timeout: 60_000,
  // O banco de teste responde por um tradutor HTTP e é mais lento que o Neon.
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://localhost:${PORTA}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // Na máquina de desenvolvimento, o Chrome instalado; no CI, o do Playwright.
        launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
      },
    },
  ],
  webServer: [
    {
      command: "node e2e/ia-falsa.mjs",
      port: 4010,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npx next start -p ${PORTA}`,
      url: `http://localhost:${PORTA}/entrar`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: AMBIENTE_E2E,
    },
  ],
});
