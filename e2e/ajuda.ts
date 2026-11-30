import { expect, type Page } from "@playwright/test";

import { CONTAS } from "./contas";

/** Entra com uma das contas do banco de teste e espera sair da tela de login. */
export async function entrar(page: Page, quem: keyof typeof CONTAS) {
  const conta = CONTAS[quem];
  await page.goto("/entrar");
  await page.locator('input[name="email"]').fill(conta.email);
  await page.locator('input[name="password"]').fill(conta.senha);
  await page.locator('button[type="submit"]').click();
  await expect(page).not.toHaveURL(/\/entrar/);
}

/** Um sufixo diferente a cada execução: o banco de teste guarda o que as anteriores criaram. */
export const unico = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
