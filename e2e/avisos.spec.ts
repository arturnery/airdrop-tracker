import { expect, test } from "@playwright/test";

import { entrar, unico } from "./ajuda";

/*
 * O "Aviso com IA" de ponta a ponta, com a IA falsa (`e2e/ia-falsa.mjs`):
 * rascunho, ajuste por conversa, avaliação e publicação, e o membro vendo o
 * aviso sem as ferramentas de quem publica.
 */
test("admin monta o aviso com IA, ajusta, avalia e publica; membro lê sem as ferramentas", async ({ page, browser }) => {
  const id = unico();
  const titulo = `Aviso E2E ${id}`;
  await entrar(page, "admin");
  await page.goto("/avisos");

  await page.getByRole("button", { name: "Aviso com IA" }).click();
  await page
    .getByRole("dialog")
    .locator("textarea")
    .fill(`Projeto Teste airdrop is live! Eligible users can claim now at https://claim.teste.example.com/${id} and more details soon.`);
  await page.getByRole("button", { name: "Montar aviso" }).click();

  const form = page.getByRole("dialog");
  await expect(form.getByText("Pedir ajuste à IA")).toBeVisible();
  await expect(form.locator('[name="link"]')).toHaveValue(`https://claim.teste.example.com/${id}`);

  await form.getByPlaceholder(/duas frases/).fill("encurta o resumo");
  await form.getByRole("button", { name: "Ajustar" }).click();
  await expect(form.locator('[name="resumo"]')).toHaveValue("Resumo encurtado pela IA.");
  await expect(form.getByLabel("Ajustes já feitos")).toContainText("encurta o resumo");

  await form.getByRole("button", { name: "Ficou bom" }).click();
  await form.getByRole("button", { name: "Enviar avaliação" }).click();
  await expect(form.getByText("Avaliação guardada.")).toBeVisible();

  await form.locator('[name="titulo"]').fill(titulo);
  await form.getByRole("button", { name: "Publicar aviso" }).click();
  await expect(page.getByRole("heading", { name: titulo })).toBeVisible({ timeout: 20_000 });

  const membro = await (await browser.newContext()).newPage();
  await entrar(membro, "membro");
  await membro.goto("/avisos");
  await expect(membro.getByRole("heading", { name: titulo })).toBeVisible();
  await expect(membro.getByRole("button", { name: "Aviso com IA" })).toHaveCount(0);
  await expect(membro.getByRole("button", { name: "Treinar a IA" })).toHaveCount(0);
});

test("o guia de estilo inclui e apaga regra", async ({ page }) => {
  const regra = `Regra E2E ${unico()}`;
  await entrar(page, "admin");
  await page.goto("/avisos");
  await page.getByRole("button", { name: "Treinar a IA" }).click();
  await page.getByPlaceholder(/dia da semana/).fill(regra);
  await page.getByRole("button", { name: "Incluir" }).click();
  await expect(page.getByText(regra)).toBeVisible();
  await page.getByRole("button", { name: `Apagar a regra: ${regra}` }).click();
  await expect(page.getByText(regra)).toHaveCount(0);
});

test("treinar a IA guarda e apaga uma referência", async ({ page }) => {
  const texto = `Referência E2E ${unico()}: o projeto abriu a fase de pontos, com passos numerados e alerta curto no topo.`;
  await entrar(page, "admin");
  await page.goto("/avisos");
  await page.getByRole("button", { name: "Treinar a IA" }).click();
  await page.getByRole("tab", { name: /Referências/ }).click();
  await page.getByLabel("Aviso de referência").fill(texto);
  await page.getByLabel("O que agrada nele (opcional)").fill("passos numerados");
  await page.getByRole("button", { name: "Guardar referência" }).click();
  await expect(page.getByText(texto)).toBeVisible();
  await expect(page.getByText("O que agrada: passos numerados").first()).toBeVisible();
  await page.getByRole("button", { name: `Apagar a referência: ${texto.slice(0, 60)}` }).click();
  await expect(page.getByText(texto)).toHaveCount(0);
});
