/* eslint-disable security/detect-object-injection -- solo pruebas: nombres de usuario que escribe la propia prueba */
import { randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { codigoEn, pasoActual } from '../src/auth/totp.js';
import { CONTRASENA_DEMO_E2E, escribirUsuarios, leerUsuarios, type EstadoUsuario } from './estado.js';

const PASO_MS = 30_000;

function estadoDe(usuario: string): EstadoUsuario {
  return leerUsuarios()[usuario] ?? { contrasena: CONTRASENA_DEMO_E2E };
}

function guardar(usuario: string, cambios: Partial<EstadoUsuario>): void {
  const todos = leerUsuarios();
  todos[usuario] = { ...estadoDe(usuario), ...cambios };
  escribirUsuarios(todos);
}

/** Recuerda la contraseña temporal que dejó una prueba, para que las siguientes puedan entrar con ese usuario. */
export function recordarContrasena(usuario: string, contrasena: string): void {
  guardar(usuario, { contrasena });
}

/** Contraseña con la que el usuario puede entrar ahora (la de semilla o la que cambió en una prueba). */
export function contrasenaDe(usuario: string): string {
  return estadoDe(usuario).contrasena;
}

/**
 * Código TOTP de un usuario que la API todavía no ha visto. La API no acepta un paso dos veces y solo
 * acepta el paso actual o el siguiente: si el último paso usado ya es el siguiente, espera al próximo corte.
 */
export async function siguienteCodigo(usuario: string): Promise<string> {
  const { secreto } = estadoDe(usuario);
  if (!secreto) throw new Error(`El usuario ${usuario} no tiene un secreto TOTP registrado en esta corrida.`);
  for (;;) {
    const actual = pasoActual(new Date());
    const ultimo = estadoDe(usuario).ultimoPaso;
    const paso = ultimo === undefined ? actual : Math.max(actual, ultimo + 1);
    if (paso <= actual + 1) {
      guardar(usuario, { ultimoPaso: paso });
      return codigoEn(secreto, paso);
    }
    await new Promise((fin) => setTimeout(fin, PASO_MS - (Date.now() % PASO_MS) + 50));
  }
}

/** Mensajes de consola que hablan de la política de seguridad de contenido (CSP). */
export function erroresCsp(page: Page): string[] {
  const mensajes: string[] = [];
  page.on('console', (m) => {
    if (m.text().includes('Content Security Policy')) mensajes.push(m.text());
  });
  return mensajes;
}

/**
 * Errores de consola y de página. Se ignora el 401 de GET /auth/yo que el navegador registra al abrir la
 * página sin sesión (es la respuesta esperada que detecta que hay que entrar).
 */
export function erroresDeConsola(page: Page): string[] {
  const mensajes: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('status of 401')) mensajes.push(m.text());
  });
  page.on('pageerror', (e) => mensajes.push(e.message));
  return mensajes;
}

type Pantalla = 'aplicacion' | 'cambiar' | 'inscribir' | 'codigo' | 'aviso' | 'otra';

/** Lee la pantalla actual de una sola vez, para no mezclar dos instantes distintos del DOM. */
async function pantallaActual(page: Page): Promise<{ pantalla: Pantalla; secreto: string }> {
  return page.evaluate(() => {
    const visible = (selector: string): boolean => {
      const e = document.querySelector(selector);
      return e !== null && (e as HTMLElement).getClientRects().length > 0;
    };
    const secreto = document.querySelector('#sesion_secreto');
    let pantalla: Pantalla = 'otra';
    if (visible('#app-shell #top-user-name')) pantalla = 'aplicacion';
    else if (visible('#sesion_actual')) pantalla = 'cambiar';
    else if (secreto !== null) pantalla = 'inscribir';
    else if (visible('#sesion_codigo')) pantalla = 'codigo';
    else if (visible('.swal2-popup')) pantalla = 'aviso';
    return { pantalla, secreto: secreto?.textContent ?? '' };
  });
}

/**
 * Entra con un usuario y atraviesa lo que la API pida: cambiar la contraseña (y la recuerda), inscribir el
 * segundo factor leyendo la clave en pantalla, o escribir el código. Termina con la aplicación a la vista.
 */
export async function entrarComo(page: Page, usuario: string, contrasena?: string): Promise<void> {
  await page.goto('/');
  // Con la cookie vigente la aplicación abre directo: no hay nada que escribir.
  await page.locator('#login_identifier, #app-shell #top-user-name').first().waitFor();
  if (await page.locator('#app-shell #top-user-name').isVisible()) return;
  await page.locator('#login_identifier').fill(usuario);
  await page.locator('#login_password').fill(contrasena ?? contrasenaDe(usuario));
  await page.locator('#login_submit').click();

  const limite = Date.now() + 90_000;
  while (Date.now() < limite) {
    const { pantalla, secreto } = await pantallaActual(page);
    if (pantalla === 'aplicacion') return;
    if (pantalla === 'cambiar') {
      const nueva = `Nueva-${randomBytes(6).toString('hex')}-2026!`;
      await page.locator('#sesion_actual').fill(contrasena ?? contrasenaDe(usuario));
      await page.locator('#sesion_nueva').fill(nueva);
      await page.locator('#sesion_repetir').fill(nueva);
      // Se recuerda antes de enviar: si el envío llega a la API, la nueva ya está guardada.
      guardar(usuario, { contrasena: nueva });
      contrasena = nueva;
      await page.locator('#sesion_enviar').click();
      await page.locator('#sesion_actual').waitFor({ state: 'detached' });
    } else if (pantalla === 'inscribir') {
      const limpio = secreto.replace(/\s+/g, '');
      if (limpio === '') {
        await page.waitForTimeout(200);
        continue;
      }
      guardar(usuario, { secreto: limpio });
      await page.locator('#sesion_codigo').fill(await siguienteCodigo(usuario));
      await page.locator('#sesion_enviar').click();
      await page.locator('#sesion_secreto').waitFor({ state: 'detached' });
    } else if (pantalla === 'codigo') {
      await page.locator('#sesion_codigo').fill(await siguienteCodigo(usuario));
      await page.locator('#sesion_enviar').click();
      await page.locator('#sesion_codigo').waitFor({ state: 'detached' });
    } else if (pantalla === 'aviso') {
      throw new Error(`No se pudo entrar como ${usuario}: ${(await page.locator('.swal2-popup').textContent()) ?? ''}`);
    } else {
      await page.waitForTimeout(200);
    }
  }
  throw new Error(`No se llegó a la aplicación como ${usuario} en 90 s.`);
}

/**
 * Si la API pide confirmar con el código del segundo factor, escribe el código en el diálogo y lo confirma.
 * Devuelve false si el diálogo no apareció (la confirmación de los últimos 5 minutos sigue vigente).
 */
export async function confirmarSiLoPide(page: Page, usuario: string, espera = 5_000): Promise<boolean> {
  const dialogo = page.locator('.swal2-popup', { hasText: 'Confirma con tu código' });
  try {
    await dialogo.waitFor({ state: 'visible', timeout: espera });
  } catch {
    return false;
  }
  await dialogo.locator('input.swal2-input').fill(await siguienteCodigo(usuario));
  await dialogo.locator('.swal2-confirm').click();
  await dialogo.waitFor({ state: 'detached' });
  return true;
}

/** Escribe el motivo en el diálogo de SweetAlert2 de motivo obligatorio y lo confirma. */
export async function responderMotivo(page: Page, motivo: string, dobleClic = false): Promise<void> {
  const dialogo = page.locator('.swal2-popup:has(textarea.swal2-textarea)');
  await dialogo.waitFor({ state: 'visible' });
  await dialogo.locator('textarea.swal2-textarea').fill(motivo);
  if (dobleClic) await dialogo.locator('.swal2-confirm').dblclick();
  else await dialogo.locator('.swal2-confirm').click();
}

/** Elige en un select la opción cuyo texto empieza con el prefijo dado. */
export async function elegirOpcion(page: Page, selector: string, prefijo: string): Promise<void> {
  const valor = await page.locator(selector).evaluate(
    (el, p) => [...(el as HTMLSelectElement).options].find((o) => (o.textContent ?? '').trim().startsWith(p))?.value ?? null,
    prefijo,
  );
  if (valor === null) throw new Error(`No hay una opción que empiece con "${prefijo}" en ${selector}.`);
  await page.locator(selector).selectOption(valor);
}

/** PDF mínimo de prueba (la API revisa sus primeros bytes). */
export const PDF_PRUEBA = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n', 'latin1');

/** Llena lo común del formulario oficial; en los apartados 1 y 2, un renglón de cilindros. */
export async function llenarFormulario(page: Page, envase: { cantidad: string; pesoKg: string } | null): Promise<void> {
  await page.locator('#modal_persona').fill('Persona Autorizada de Prueba');
  await page.locator('#modal_dni').fill('0801-1990-00000');
  if (envase !== null) {
    await page.locator('#modal_sus_tipo').selectOption('pura');
    await page.locator('#modal_nombre_quimico').fill('Tetrafluoroetano');
    await page.locator('#modal_tipo_uso').fill('Refrigeración');
    await page.locator('#modal_fabricante').fill('Fabricante de Prueba');
    await page.locator('#modal_pais_fabricacion').fill('México');
    await page.locator('#modal_env_1_tipo').selectOption('cilindro');
    await page.locator('#modal_env_1_cantidad').fill(envase.cantidad);
    await page.locator('#modal_env_1_peso').fill(envase.pesoKg);
  }
  await page.locator('#modal_pais_procedencia').fill('México');
  await page.locator('#modal_proveedor').fill('Proveedor de Prueba');
  await page.locator('#modal_proveedor_direccion').fill('Calle de Prueba 1');
  await page.locator('#modal_proveedor_correo').fill('ventas@proveedor.test');
  await page.locator('#modal_factura').fill('PF-0001');
  await page.locator('#modal_medio').selectOption('maritimo');
  await page.locator('#modal_puerto').fill('Veracruz');
  await page.locator('#modal_aduana_ingreso').fill('Puerto Cortés');
  await page.locator('#modal_aduana_aforo').fill('Puerto Cortés');
  await page.locator('#modal_agencia').fill('Agencia de Prueba');
  await page.locator('#modal_transito').selectOption('no');
  for (const tipo of ['factura', 'ficha']) {
    await page.locator(`#modal_doc_${tipo}`).setInputFiles({ name: `${tipo}.pdf`, mimeType: 'application/pdf', buffer: PDF_PRUEBA });
  }
}
