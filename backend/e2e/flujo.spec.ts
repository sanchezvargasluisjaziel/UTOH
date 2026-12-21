/* eslint-disable security/detect-non-literal-fs-filename -- solo pruebas: ruta temporal que entrega Playwright */
import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { PDF_PRUEBA, confirmarSiLoPide, elegirOpcion, entrarComo, llenarFormulario, responderMotivo } from './ayuda.js';

const ANIO = '2026';
const SUSTANCIA = 'R-134a';
const CONTRASENA_EMPRESA = 'Registro2026!e2e';

function digitos(n: number): string {
  return Array.from({ length: n }, () => String(randomInt(0, 10))).join('');
}

async function cerrarAviso(page: Page): Promise<void> {
  const aviso = page.locator('.swal2-popup .swal2-confirm');
  await aviso.click();
  await expect(page.locator('.swal2-popup')).toHaveCount(0);
}

test('registro, cuota, solicitud, aprobación, comprobante verificable y anulación', async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  const sufijo = digitos(6);
  const nombre = `Empresa E2E ${sufijo}`;
  const correo = `e2e${sufijo}@prueba.test`;

  // --- La empresa solicita su registro en el apartado 1 (el registro admite uno solo). ---
  const ctxEmpresa = await browser.newContext();
  const empresa = await ctxEmpresa.newPage();
  await empresa.goto('/');
  await empresa.locator('[data-accion="mostrarRegistro"]').click();
  await empresa.locator('#reg_name').fill(nombre);
  await empresa.locator('#reg_rtn').fill(`0801-2005-${digitos(6)}`);
  await empresa.locator('#reg_legal_rep').fill('Representante de Prueba');
  await empresa.locator('#reg_email').fill(correo);
  await empresa.locator('#reg_phone').fill('+504 2200-0000');
  await empresa.locator('#reg_address').fill('Colonia de Prueba, Tegucigalpa');
  await empresa.locator('#reg_password').fill(CONTRASENA_EMPRESA);
  await empresa.locator('#reg_password2').fill(CONTRASENA_EMPRESA);
  await empresa.locator('input[name="reg_module"][value="1"]').check();
  await empresa.locator('#register_submit').click();
  const avisoRegistro = empresa.locator('.swal2-popup');
  await expect(avisoRegistro).toContainText('Solicitud enviada');
  const textoAviso = ((await avisoRegistro.locator('.swal2-html-container').textContent()) ?? '').trim();
  const usuarioEmpresa = /usuario es (\S+?)\.?$/.exec(textoAviso)?.[1] ?? correo;
  await cerrarAviso(empresa);

  // --- El jefe aprueba el apartado 1 con el código en el diálogo de confirmación. ---
  const ctxJefe = await browser.newContext();
  const jefe = await ctxJefe.newPage();
  await entrarComo(jefe, 'jefe');
  await jefe.locator('#tab-requests').click();
  const filaRegistro = jefe.locator('tr', { hasText: nombre }).filter({ hasText: 'sujetas a cuota' });
  await filaRegistro.getByRole('button', { name: 'Revisar' }).click();
  await jefe.locator('#request-detail-approve').click();
  await responderMotivo(jefe, 'Cumple los requisitos del Art. 8');
  await confirmarSiLoPide(jefe, 'jefe');
  await expect(jefe.locator('#request-detail-modal')).toBeHidden();

  // --- Asigna 50 TM de R-134a. ---
  await jefe.locator('#tab-quotas').click();
  await jefe.locator('#quota_company').selectOption({ label: nombre });
  await jefe.locator('#quota_module').selectOption('1');
  await elegirOpcion(jefe, '#quota_substance', SUSTANCIA);
  await jefe.locator('#quota_limit').fill('50');
  await jefe.locator('#quota_submit_btn').click();
  await confirmarSiLoPide(jefe, 'jefe', 3_000);
  await expect(jefe.locator('tr', { hasText: nombre }).filter({ hasText: SUSTANCIA }).first()).toBeVisible();

  // --- La empresa entra (cambia su contraseña si se la piden) y solicita 10 TM. ---
  await entrarComo(empresa, usuarioEmpresa, CONTRASENA_EMPRESA);
  await empresa.locator('[data-accion="openModuleImportModal"][data-id="1"]').click();
  // Fechas fijas dentro del año fiscal que siembra la demostración (2026): no dependen del reloj de la máquina.
  await empresa.locator('#modal_order_date').fill(`${ANIO}-10-15`);
  await empresa.locator('#modal_arrival_date').fill(`${ANIO}-11-15`);
  await elegirOpcion(empresa, '#modal_type_select_mod1', SUSTANCIA);
  // 1000 cilindros de 10 kg más 340.5 kg: la cantidad se calcula sola y conserva los kilos.
  await llenarFormulario(empresa, { cantidad: '1000', pesoKg: '10' });
  await empresa.locator('#modal_envase_agregar').click();
  await empresa.locator('#modal_env_2_tipo').selectOption('cilindro');
  await empresa.locator('#modal_env_2_cantidad').fill('15');
  await empresa.locator('#modal_env_2_peso').fill('22.7');
  await expect(empresa.locator('#modal_qty')).toHaveValue('10.3405');
  await empresa.locator('#modal_submit').click();
  await expect(empresa.locator('#import-modal')).toBeHidden();
  await expect(empresa.locator('tr', { hasText: SUSTANCIA }).filter({ hasText: 'Pendiente' })).toHaveCount(1);

  // --- El jefe hace doble clic en "Aprobar": queda una sola resolución. ---
  await jefe.reload();
  await entrarComo(jefe, 'jefe');
  await jefe.locator('#tab-requests').click();
  const filaImportacion = jefe.locator('tr', { hasText: nombre }).filter({ hasText: 'sujetas a cuota' }).filter({ has: jefe.locator('button', { hasText: 'Revisar' }) });
  await filaImportacion.getByRole('button', { name: 'Revisar' }).click();
  // El detalle muestra el formulario oficial y el jefe descarga la factura tal como se subió.
  await expect(jefe.locator('#request-detail-modal')).toContainText('Proveedor de Prueba');
  await expect(jefe.locator('#request-detail-modal')).toContainText('Persona Autorizada de Prueba');
  const [descarga] = await Promise.all([
    jefe.waitForEvent('download'),
    jefe.getByRole('button', { name: 'Descargar factura.pdf' }).click(),
  ]);
  expect(descarga.suggestedFilename()).toBe('factura.pdf');
  expect(readFileSync(await descarga.path()).equals(PDF_PRUEBA)).toBe(true);
  // Dos clics seguidos en el mismo instante (un clic físico sobre el fondo del diálogo lo cancelaría).
  await jefe.locator('#request-detail-approve').evaluate((b) => { (b as HTMLElement).click(); (b as HTMLElement).click(); });
  await responderMotivo(jefe, 'Cumple las reglas del Art. 26');
  await confirmarSiLoPide(jefe, 'jefe');
  await expect(jefe.locator('#request-detail-modal')).toBeHidden();

  await expect(jefe.locator('.swal2-popup')).toHaveCount(0);
  // La API devuelve una sola `resolucion` por importación; para contar las resoluciones se usa la bitácora,
  // que lleva una entrada "Aprobó la solicitud de importación [folio]" por cada firma emitida.
  const lista = await jefe.request.get('/api/v1/importaciones?limite=200');
  expect(lista.ok()).toBe(true);
  const propias = ((await lista.json()) as Array<{ folioSolicitud: string; empresaNombre: string; estado: string; resolucion: { decision: string; codigoCorto: string } | null }>)
    .filter((i) => i.empresaNombre === nombre);
  expect(propias).toHaveLength(1);
  const importacion = propias[0]!;
  expect(importacion.estado).toBe('aprobada');
  expect(importacion.resolucion?.decision).toBe('aprobada');
  const bitacora = await jefe.request.get('/api/v1/bitacora?limite=200');
  expect(bitacora.ok()).toBe(true);
  const { movimientos } = (await bitacora.json()) as { movimientos: Array<{ accion: string }> };
  const firmas = movimientos.filter((m) => m.accion.includes(`solicitud de importación [${importacion.folioSolicitud}]`) && m.accion.includes('Firma FD-'));
  expect(firmas).toHaveLength(1);

  // --- La empresa ve el comprobante con la firma FD-… y la liga del QR muestra "Firma válida". ---
  await empresa.reload();
  await entrarComo(empresa, usuarioEmpresa, CONTRASENA_EMPRESA);
  const filaEmpresa = empresa.locator('tr', { hasText: SUSTANCIA }).filter({ hasText: 'Aprobada' });
  await filaEmpresa.getByRole('button', { name: 'Ver comprobante' }).click();
  await expect(empresa.locator('#rec_resolution')).toContainText(/FD-/);
  await expect(empresa.locator('#rec_formulario')).toContainText('Proveedor de Prueba');
  await expect(empresa.locator('#receipt-modal')).not.toContainText('Persona Autorizada de Prueba');
  await expect(empresa.locator('#receipt-modal')).not.toContainText('0801-1990-00000');
  const liga = await empresa.locator('#rec_qr_link').getAttribute('href');
  expect(liga).toContain('/verificar.html?c=');
  const verificador = await ctxEmpresa.newPage();
  await verificador.goto(liga as string);
  await expect(verificador.locator('#status')).toContainText('Firma válida');
  await empresa.getByRole('button', { name: 'Cerrar Comprobante' }).click();

  // --- El jefe anula y la misma liga avisa que el estado cambió. ---
  await jefe.reload();
  await entrarComo(jefe, 'jefe');
  await jefe.locator('#tab-mod1').click();
  await jefe.locator('tr', { hasText: nombre }).getByRole('button', { name: 'Anular' }).click();
  await responderMotivo(jefe, 'Anulada en la prueba de extremo a extremo');
  await confirmarSiLoPide(jefe, 'jefe');
  await expect.poll(async () => JSON.stringify(await (await jefe.request.get('/api/v1/importaciones')).json()).includes('"anulacion":{')).toBe(true);
  await verificador.reload();
  await expect(verificador.locator('#status, #status-warning').first()).toBeVisible();
  await expect(verificador.locator('body')).toContainText('El estado cambió después de emitirse');

  await ctxJefe.close();
  await ctxEmpresa.close();
});
