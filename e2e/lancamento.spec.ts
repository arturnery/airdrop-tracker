import { expect, test } from "@playwright/test";

import { entrar, unico } from "./ajuda";

/*
 * O caminho de quem começa: cadastrar a conta, o projeto, vincular uma ao
 * outro e lançar o primeiro depósito, que precisa aparecer no capital.
 */
test("conta, projeto, vínculo e depósito chegam ao capital do projeto", async ({ page }) => {
  const id = unico();
  const conta = `Carteira ${id}`;
  const projeto = `Projeto ${id}`;
  await entrar(page, "membro");

  await page.goto("/contas");
  await page.getByRole("button", { name: /Nova conta|Cadastrar conta/ }).first().click();
  await page.getByRole("dialog").locator('input[name="label"]').fill(conta);
  await page.getByRole("dialog").getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText(conta).first()).toBeVisible();

  await page.goto("/projetos");
  await page.getByRole("button", { name: /Novo projeto/ }).first().click();
  await page.getByRole("dialog").locator('input[name="name"]').fill(projeto);
  await page.getByRole("dialog").getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  await page.goto(`/projetos/${projeto.toLowerCase().replace(/\s+/g, "-")}`);
  await expect(page.getByRole("heading", { name: projeto })).toBeVisible();

  await page.getByRole("button", { name: "Vincular conta" }).first().click();
  await page.getByRole("dialog").locator('select[name="accountId"]').selectOption({ label: conta });
  await page.getByRole("dialog").getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  await page.getByRole("button", { name: "Lançamento" }).first().click();
  const lancamento = page.getByRole("dialog");
  await lancamento.locator('select[name="type"]').selectOption({ label: "Depósito" });
  await lancamento.locator('input[name="amount"]').fill("150");
  await lancamento.getByRole("button", { name: "Salvar" }).click();
  await expect(lancamento).toBeHidden();

  const capital = page.getByText("Capital depositado", { exact: false }).first().locator("xpath=..");
  await expect(capital).toContainText("$150.00");
});
