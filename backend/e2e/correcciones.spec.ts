import { randomInt } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { confirmarSiLoPide, entrarComo, recordarContrasena } from './ayuda.js';

function digitos(n: number): string {
  return Array.from({ length: n }, () => String(randomInt(0, 10))).join('');
}

test('el registro muestra los tres apartados, deja elegir uno solo y la API rechaza dos', async ({ page }) => {
  await page.goto('/');
  await page.locator('[data-accion="mostrarRegistro"]').click();
  await expect(page.locator('legend', { hasText: '(seleccione uno)' })).toBeVisible();
  const opciones = page.locator('input[name="reg_module"]');
  await expect(opciones).toHaveCount(3);
  for (let i = 0; i < 3; i++) await expect(opciones.nth(i)).toHaveAttribute('type', 'radio');

  await opciones.nth(0).check();
  await opciones.nth(2).check();
  await expect(opciones.nth(0)).not.toBeChecked();
  await expect(opciones.nth(2)).toBeChecked();

  const sufijo = digitos(6);
  // Desde la página (mismo origen), como lo mandaría un formulario alterado.
  const cuerpo = {
    nombre: `Empresa Doble ${sufijo}`, rtn: `0801-2005-${digitos(6)}`, correo: `doble${sufijo}@prueba.test`,
    representante: 'Representante de Prueba', telefono: '+504 2200-0000', direccion: 'Colonia de Prueba',
    contrasena: 'Registro2026!e2e', apartados: ['1', '2'],
  };
  const respuesta = await page.evaluate(async (c) => {
    const r = await fetch('/api/v1/registro', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(c) });
    return { estado: r.status, texto: await r.text() };
  }, cuerpo);
  expect(respuesta.estado).toBe(400);
  expect(respuesta.texto).toContain('Solo puedes solicitar un apartado');
});

test('el jefe confirma el PCG de una sustancia con su código y la marca desaparece', async ({ page }) => {
  await entrarComo(page, 'jefe');
  await page.locator('#tab-substances').click();
  const boton = page.locator('button[data-accion="confirmarPcg"]').first();
  await expect(boton).toBeVisible();
  const pendientesAntes = await page.locator('button[data-accion="confirmarPcg"]').count();
  const id = (await boton.getAttribute('data-id'))!;
  const fila = page.locator('tr', { has: boton });
  const nombre = ((await fila.locator('td').first().textContent()) ?? '').trim().split(/\s+/)[0]!;

  await boton.click();
  await page.locator('.swal2-popup .swal2-confirm', { hasText: 'Confirmar PCG' }).click();
  await confirmarSiLoPide(page, 'jefe');
  await expect(page.locator('button[data-accion="confirmarPcg"]')).toHaveCount(pendientesAntes - 1);

  const bitacora = await page.request.get('/api/v1/bitacora?limite=50');
  expect(bitacora.ok()).toBe(true);
  const { movimientos } = (await bitacora.json()) as { movimientos: Array<{ accion: string }> };
  expect(movimientos.some((m) => m.accion.includes(nombre) && /PCG/i.test(m.accion))).toBe(true);

  // Repetirlo por la API responde 409: ya está confirmado.
  const otraVez = await page.evaluate(async (i) => {
    const r = await fetch(`/api/v1/sustancias/${encodeURIComponent(i)}/confirmar-pcg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    return r.status;
  }, id);
  expect(otraVez).toBe(409);
});

test('el jefe ve solo "Restablecer acceso" en Herramientas y restablece la contraseña de un administrador', async ({ page }) => {
  await entrarComo(page, 'jefe');
  await page.locator('#tab-tools').click();
  await expect(page.getByRole('heading', { name: 'Restablecer acceso' })).toBeVisible();
  await expect(page.locator('[data-accion="openImportDBModal"]')).toHaveCount(0);
  await expect(page.locator('[data-accion="verifySignatureChainUI"]')).toHaveCount(0);

  const fila = page.locator('tr', { hasText: 'admin.equipos' });
  await fila.getByRole('button', { name: 'Restablecer contraseña' }).click();
  await page.locator('.swal2-popup .swal2-confirm', { hasText: 'Restablecer' }).click();
  await confirmarSiLoPide(page, 'jefe');
  const aviso = page.locator('.swal2-popup', { hasText: 'Contraseña restablecida' });
  await expect(aviso).toBeVisible();
  await expect(aviso.locator('code')).toHaveText(/\S{8,}/);
  recordarContrasena('admin.equipos', ((await aviso.locator('code').textContent()) ?? '').trim());
  await aviso.locator('.swal2-cancel').click();
});
