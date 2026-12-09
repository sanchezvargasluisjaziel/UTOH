import { expect, test } from '@playwright/test';
import { entrarComo, erroresCsp, erroresDeConsola } from './ayuda.js';

const USUARIOS = ['jefe', 'admin.cuota', 'admin.sincuota', 'admin.equipos', 'ing.sistemas', 'friomax.sa'];

for (const usuario of USUARIOS) {
  test(`sin violaciones de CSP ni errores de consola: ${usuario}`, async ({ page }) => {
    test.setTimeout(4 * 60_000);
    const csp = erroresCsp(page);
    const consola = erroresDeConsola(page);
    // Las violaciones también llegan como evento del documento, además del mensaje de consola.
    await page.addInitScript(() => {
      const w = window as unknown as { __violaciones: string[] };
      w.__violaciones = [];
      document.addEventListener('securitypolicyviolation', (e) => w.__violaciones.push(`${e.violatedDirective} ${e.blockedURI}`));
    });

    await entrarComo(page, usuario);
    // En modo API no hay selector de usuario de demostración.
    await expect(page.locator('#demo-user-switch')).toHaveCount(0);

    // Cada pestaña visible de la barra lateral.
    const pestanas = await page.locator('button[id^="tab-"][data-accion="switchTab"]:visible').evaluateAll((els) => els.map((e) => e.id));
    expect(pestanas.length).toBeGreaterThan(0);
    for (const id of pestanas) {
      await page.locator(`#${id}`).click();
      await expect(page.locator('#main-content')).not.toBeEmpty();
      await page.waitForTimeout(300);
    }

    // Modal principal de la empresa: solicitar importación (si tiene un apartado aprobado).
    const solicitar = page.locator('[data-accion="openModuleImportModal"]').first();
    if (await solicitar.count()) {
      await page.locator('#tab-portal').click();
      await page.locator('[data-accion="openModuleImportModal"]').first().click();
      await expect(page.locator('#import-modal')).toBeVisible();
      await page.locator('#import-modal [data-accion="closeModal"]').first().click();
    }

    expect(await page.evaluate(() => [Object.keys(localStorage), Object.keys(sessionStorage)])).toEqual([[], []]);
    expect(await page.evaluate(() => (window as unknown as { __violaciones: string[] }).__violaciones)).toEqual([]);
    expect(csp).toEqual([]);
    expect(consola).toEqual([]);
  });
}
