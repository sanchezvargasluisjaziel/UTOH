import { expect, test } from '@playwright/test';
import { entrarComo, llenarFormulario } from './ayuda.js';

const MENSAJE_RED = 'No se pudo conectar con el servidor. Revisa tu conexión e intenta de nuevo.';

test('si la red falla al enviar una solicitud, el modal conserva lo escrito y no aparece una fila nueva', async ({ page }) => {
  await entrarComo(page, 'friomax.sa');
  await page.locator('#tab-portal').click();
  const filas = page.locator('#main-content tbody tr');
  const antes = await filas.count();

  await page.route('**/api/v1/importaciones', (r) => r.abort());
  await page.locator('[data-accion="openModuleImportModal"]').first().click();
  await expect(page.locator('#import-modal')).toBeVisible();
  await llenarFormulario(page, { cantidad: '750', pesoKg: '10' });
  await expect(page.locator('#modal_qty')).toHaveValue('7.5');
  await page.locator('#modal_submit').click();

  await expect(page.locator('.swal2-popup')).toContainText(MENSAJE_RED);
  await page.locator('.swal2-confirm').click();
  await expect(page.locator('#import-modal')).toBeVisible();
  await expect(page.locator('#modal_qty')).toHaveValue('7.5');
  await expect(page.locator('#modal_proveedor')).toHaveValue('Proveedor de Prueba');
  await expect(filas).toHaveCount(antes);
});
