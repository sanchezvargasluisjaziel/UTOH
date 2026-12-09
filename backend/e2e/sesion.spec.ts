import { expect, test } from '@playwright/test';
import { entrarComo, siguienteCodigo } from './ayuda.js';

const MENSAJE_SESION_TERMINADA = 'Tu sesión terminó. Vuelve a entrar.';

test('el jefe inscribe su segundo factor, llega a su pantalla, sale y vuelve a entrar con el código', async ({ page }) => {
  await entrarComo(page, 'jefe');
  await expect(page.locator('#top-user-name')).toHaveText('jefe');
  await expect(page.locator('#top-user-role')).toHaveText('Jefe UTOH');
  await expect(page.locator('#demo-user-switch')).toHaveCount(0);

  await page.locator('[data-accion="doLogout"]').first().click();
  await expect(page.locator('#login_identifier')).toBeVisible();

  // Una segunda entrada del mismo usuario ya pide solo el código (el secreto quedó registrado).
  await entrarComo(page, 'jefe');
  await expect(page.locator('#top-user-name')).toHaveText('jefe');
  expect(await siguienteCodigo('jefe')).toMatch(/^\d{6}$/);
});

test('ing.sistemas entra y, sin cookies, exportar lleva a entrar con el aviso de sesión terminada', async ({ page, context }) => {
  await entrarComo(page, 'ing.sistemas');
  await expect(page.locator('#top-user-name')).toHaveText('ing.sistemas');
  const exportar = page.locator('#top-export-btn');
  await expect(exportar).toBeVisible();

  await context.clearCookies();
  await exportar.click();

  await expect(page.locator('#login_identifier')).toBeVisible();
  await expect(page.locator('#login_aviso')).toHaveText(MENSAJE_SESION_TERMINADA);
});
