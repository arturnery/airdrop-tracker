import { expect, test } from "@playwright/test";

import { entrar } from "./ajuda";
import { CONTAS } from "./contas";

test("senha errada não entra e diz o motivo", async ({ page }) => {
  await page.goto("/entrar");
  await page.locator('input[name="email"]').fill(CONTAS.membro.email);
  await page.locator('input[name="password"]').fill("senha-errada-de-proposito");
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/entrar/);
});

test("quem não entrou é mandado para o login", async ({ page }) => {
  await page.goto("/projetos");
  await expect(page).toHaveURL(/\/entrar/);
});

test("entra e sai", async ({ page }) => {
  await entrar(page, "membro");
  await page.getByRole("button", { name: "Sair" }).click();
  await expect(page).toHaveURL(/\/entrar/);
});
