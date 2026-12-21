import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { PDF_PRUEBA, entrarComo, llenarFormulario } from './ayuda.js';

test('equipos: si falla un documento la solicitud se conserva y el documento se agrega después', async ({ page }) => {
  await entrarComo(page, 'climacorp.equipos.sa');
  await page.locator('[data-accion="openModuleImportModal"][data-id="3"]').click();
  await expect(page.locator('#modal_envases_bloque')).toBeHidden();
  await expect(page.locator('#modal_doc_taller_wrap')).toBeVisible();
  await llenarFormulario(page, null);
  await page.locator('#modal_product_desc').fill('Minisplit de prueba 12,000 BTU');
  await page.locator('#modal_brand').fill('Marca de Prueba');
  await page.locator('#modal_origin').fill('México');
  await page.locator('#modal_gas_select').selectOption('otro');
  await page.locator('#modal_gas_other').fill('Sin gas');
  await page.locator('#modal_qty').fill('3');

  // Un PDF falso no pasa de la pantalla.
  await page.locator('#modal_doc_ficha').setInputFiles({ name: 'ficha.pdf', mimeType: 'application/pdf', buffer: Buffer.from('MZ no es un PDF') });
  await page.locator('#modal_submit').click();
  await expect(page.locator('#modal_error')).toContainText('El archivo debe ser PDF, JPG o PNG.');
  await page.locator('#modal_doc_ficha').setInputFiles({ name: 'ficha.pdf', mimeType: 'application/pdf', buffer: PDF_PRUEBA });

  // La red falla solo al subir la ficha.
  await page.route('**/adjuntos?tipo=ficha**', (r) => r.abort());
  mkdirSync('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/formulario-equipos.png' });
  await page.locator('#modal_submit').click();
  const aviso = page.locator('.swal2-popup');
  await expect(aviso).toContainText('sí se envió');
  const folio = /SOL-IMP-\d{4}-M3-\d{6}/.exec((await aviso.textContent()) ?? '')?.[0] ?? '';
  expect(folio).not.toBe('');
  await aviso.locator('.swal2-confirm').click();
  await page.unroute('**/adjuntos?tipo=ficha**');

  const fila = page.locator('tr', { hasText: folio });
  await expect(fila).toHaveCount(1);
  await fila.getByRole('button', { name: 'Agregar documentos' }).click();
  await expect(page.locator('#docs_lista')).toContainText('Falta adjuntar');
  await page.locator('#docs_archivo').setInputFiles({ name: 'ficha técnica.pdf', mimeType: 'application/pdf', buffer: PDF_PRUEBA });
  await page.locator('#docs_subir').click();
  await expect(page.locator('#docs_lista')).toContainText('ficha técnica.pdf');
  await expect(page.locator('#docs_lista')).not.toContainText('Falta adjuntar');
  const [descarga] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Descargar ficha técnica.pdf' }).click()]);
  expect(descarga.suggestedFilename()).toBe('ficha técnica.pdf');
});
