import { randomInt } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codigoEn, pasoActual } from '../src/auth/totp.js';
import { obtenerRutas } from '../src/http/ruta.js';
import { conFormulario, COOKIE, hex, montarEntorno, ORIGEN, PASS, type Entorno, type Usuario } from './ayuda-importaciones.js';

// Toda ruta que escribe deja rastro en la bitácora con el id de la petición (x-request-id). Si se
// agrega una ruta POST o PATCH, esta prueba falla hasta que se le ponga un caso o se explique aquí
// por qué no escribe en la bitácora.

let env: Entorno;

// Años que ninguna otra prueba usa: 2058 lo crea POST /anios (y se borra al final); 2059 lleva cuotas.
const ANIO_NUEVO = 2058;
const ANIO_CUOTAS = 2059;

beforeAll(async () => {
  env = await montarEntorno();
  await env.consulta(sql`delete from utoh.anios_fiscales where anio = ${ANIO_NUEVO} and not exists (select 1 from utoh.cuotas where anio = ${ANIO_NUEVO})`);
  await env.consulta(sql`insert into utoh.anios_fiscales (anio) values (${ANIO_CUOTAS}) on conflict do nothing`);
});

afterAll(async () => {
  await env.consulta(sql`delete from utoh.anios_fiscales where anio = ${ANIO_NUEVO} and not exists (select 1 from utoh.cuotas where anio = ${ANIO_NUEVO})`);
  await env.cerrar();
});

type Respuesta = LightMyRequestResponse;

const EXCEPCIONES = new Map<string, string>([
  ['POST /auth/totp/inscribir', 'solo deja el secreto nuevo, cifrado, pendiente en la sesión; el alta del segundo factor y su fila son de /auth/totp/activar'],
  ['POST /auth/confirmar', 'solo abre en la sesión la ventana de 5 minutos; cada acción que se firma con ella deja su propia fila'],
  ['POST /herramientas/cadenas/verificar', 'solo lee las tres cadenas: no cambia nada'],
]);

const tokenDe = (r: Respuesta): string => r.cookies.find((c) => c.name === COOKIE)?.value ?? '';
const codigoDe = (secreto: string): string => codigoEn(secreto, pasoActual(new Date()));

const patch = (url: string, cuerpo: unknown, token: string): Promise<Respuesta> =>
  env.app.inject({
    method: 'PATCH',
    url: `/api/v1${url}`,
    headers: { origin: ORIGEN, cookie: `${COOKIE}=${token}` },
    payload: cuerpo as object,
    remoteAddress: `10.${randomInt(0, 250)}.${randomInt(0, 250)}.${randomInt(1, 250)}`,
  });

/** Corre fn con un usuario del personal (por omisión, un jefe) recién entrado y un código vigente para firmar. */
async function comoJefe(fn: (token: string, codigo: string) => Promise<Respuesta>, rol: 'jefe' | 'admin2' = 'jefe'): Promise<Respuesta> {
  const jefe = await env.crearUsuario(rol);
  const token = await env.entrar(jefe);
  return env.conReloj(() => fn(token, env.codigo(jefe)));
}

async function personal(rol: 'jefe' | 'admin1' | 'ing'): Promise<string> {
  return env.entrar(await env.crearUsuario(rol));
}

const nombreNuevo = (): string => `Bit t20 ${hex(6)}`;

async function importacionPendiente(): Promise<{ id: string; token: string }> {
  const e = await env.empresaActiva('2');
  const sus = await env.sustancia('2');
  const token = await env.entrar(e);
  const r = await env.post('/importaciones', conFormulario({ apartado: '2', sustanciaId: sus.id, cantidad: 1.5, fechaOrden: '2098-06-15' }), token);
  expect(r.statusCode, r.body).toBe(201);
  return { id: r.json<{ id: string }>().id, token };
}

async function solicitudApartado(): Promise<{ id: string; token: string }> {
  const e = await env.empresaActiva('1');
  const token = await env.entrar(e);
  const r = await env.post('/registro/apartados', { apartado: '2' }, token);
  expect(r.statusCode, r.body).toBe(201);
  return { id: r.json<{ id: string }>().id, token };
}

async function sustanciaSinConfirmar(): Promise<string> {
  const [f] = await env.consulta<{ id: string }>(sql`insert into utoh.sustancias (apartado, fraccion, nombre, pcg, pcg_confirmado)
    values ('1', '2903.39.10.00', ${nombreNuevo()}, 1430, false) returning id`);
  return f!.id;
}

const empresaYToken = async (): Promise<{ e: Usuario; token: string }> => {
  const e = await env.empresaActiva();
  return { e, token: await env.entrar(e) };
};

const CASOS = new Map<string, () => Promise<Respuesta>>([
  // Sin segundo factor la entrada queda completa y deja "Inició sesión"; con segundo factor la fila
  // la deja /auth/totp, cuando se completa.
  ['POST /auth/entrar', async () => {
    const e = await env.empresaActiva();
    return env.post('/auth/entrar', { usuario: e.usuario, contrasena: PASS });
  }],
  ['POST /auth/totp', async () => {
    const u = await env.crearUsuario('admin1');
    const r = await env.post('/auth/entrar', { usuario: u.usuario, contrasena: PASS });
    return env.post('/auth/totp', { codigoTotp: codigoDe(u.secreto!) }, tokenDe(r));
  }],
  ['POST /auth/totp/activar', async () => {
    const { token } = await empresaYToken();
    const ins = await env.post('/auth/totp/inscribir', {}, token);
    expect(ins.statusCode, ins.body).toBe(200);
    return env.post('/auth/totp/activar', { codigoTotp: codigoDe(ins.json<{ secreto: string }>().secreto) }, tokenDe(ins));
  }],
  ['POST /auth/contrasena', async () => {
    const { token } = await empresaYToken();
    return env.post('/auth/contrasena', { contrasenaActual: PASS, contrasenaNueva: 'jirafa morada tormenta lenta' }, token);
  }],
  ['POST /auth/salir', async () => env.post('/auth/salir', {}, (await empresaYToken()).token)],
  ['POST /sustancias', async () => env.post('/sustancias', { nombre: nombreNuevo(), fraccion: '2903.39.10.00', apartado: '1' }, await personal('admin1'))],
  ['PATCH /sustancias/:id', async () => patch(`/sustancias/${(await env.sustancia('1')).id}`, { nombre: nombreNuevo() }, await personal('admin1'))],
  ['POST /sustancias/:id/confirmar-pcg', async () => {
    const id = await sustanciaSinConfirmar();
    return comoJefe((t, codigoTotp) => env.post(`/sustancias/${id}/confirmar-pcg`, { codigoTotp }, t));
  }],
  ['POST /anios', async () => env.post('/anios', { anio: ANIO_NUEVO }, await personal('jefe'))],
  ['POST /cuotas', async () => {
    const e = await env.empresaActiva('1');
    const sus = await env.sustancia('1');
    return env.post('/cuotas', { empresaId: e.empresaId, sustanciaId: sus.id, anio: ANIO_CUOTAS, limiteTm: 10 }, await personal('admin1'));
  }],
  ['PATCH /cuotas/:id', async () => {
    const e = await env.empresaActiva('1');
    const sus = await env.sustancia('1');
    const id = await env.cuota(e.empresaId, sus.id, ANIO_CUOTAS, 10);
    return patch(`/cuotas/${id}`, { limiteTm: 20 }, await personal('admin1'));
  }],
  ['POST /asignaciones', async () => {
    const e = await env.empresaActiva('2');
    const sus = await env.sustancia('2');
    return env.post('/asignaciones', { empresaId: e.empresaId, apartado: '2', sustanciaId: sus.id }, await personal('jefe'));
  }],
  ['PATCH /empresas/:id', async () => patch(`/empresas/${(await env.empresaActiva()).empresaId}`, { telefono: '9999-1111' }, await personal('jefe'))],
  ['POST /herramientas/usuarios/:id/restablecer-contrasena', async () => {
    const objetivo = await env.crearUsuario('admin2');
    return comoJefe((t, codigoTotp) => env.post(`/herramientas/usuarios/${objetivo.id}/restablecer-contrasena`, { codigoTotp }, t));
  }],
  ['POST /herramientas/usuarios/:id/restablecer-totp', async () => {
    const objetivo = await env.crearUsuario('admin2');
    return comoJefe((t, codigoTotp) => env.post(`/herramientas/usuarios/${objetivo.id}/restablecer-totp`, { codigoTotp }, t));
  }],
  ['POST /importaciones', async () => {
    const e = await env.empresaActiva('2');
    const sus = await env.sustancia('2');
    return env.post('/importaciones', conFormulario({ apartado: '2', sustanciaId: sus.id, cantidad: 1.5, fechaOrden: '2098-06-15' }), await env.entrar(e));
  }],
  ['POST /importaciones/:id/cancelar', async () => {
    const i = await importacionPendiente();
    return env.post(`/importaciones/${i.id}/cancelar`, {}, i.token);
  }],
  ['POST /importaciones/:id/revisar', async () => {
    const i = await importacionPendiente();
    return comoJefe((t, codigoTotp) => env.post(`/importaciones/${i.id}/revisar`, { dictamen: 'recomendada', codigoTotp }, t), 'admin2');
  }],
  ['POST /importaciones/:id/resolver', async () => {
    const i = await importacionPendiente();
    return comoJefe((t, codigoTotp) => env.post(`/importaciones/${i.id}/resolver`, { decision: 'aprobada', motivo: 'Cumple', codigoTotp }, t));
  }],
  ['POST /importaciones/:id/anular', async () => {
    const i = await importacionPendiente();
    const ap = await comoJefe((t, codigoTotp) => env.post(`/importaciones/${i.id}/resolver`, { decision: 'aprobada', motivo: 'Cumple', codigoTotp }, t));
    expect(ap.statusCode, ap.body).toBe(200);
    return comoJefe((t, codigoTotp) => env.post(`/importaciones/${i.id}/anular`, { motivo: 'Error de captura', codigoTotp }, t));
  }],
  ['POST /importaciones/:id/adjuntos', async () => {
    const i = await importacionPendiente();
    return env.subir(i.id, {}, i.token);
  }],
  ['POST /registro', async () => env.post('/registro', {
    nombre: `Empresa t20 ${hex(6)}`,
    rtn: `0801-2094-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`,
    correo: `t20.${hex(6)}@ejemplo.hn`,
    representante: 'Ana Pérez',
    telefono: '9999-0000',
    direccion: 'Col. Palmira, Tegucigalpa',
    contrasena: 'caballo correcto con registro',
    apartados: ['1'],
  })],
  ['POST /registro/apartados', async () => env.post('/registro/apartados', { apartado: '2' }, (await empresaYToken()).token)],
  ['POST /registro/solicitudes/:id/cancelar', async () => {
    const s = await solicitudApartado();
    return env.post(`/registro/solicitudes/${s.id}/cancelar`, {}, s.token);
  }],
  ['POST /registro/solicitudes/:id/revisar', async () => {
    const s = await solicitudApartado();
    return comoJefe((t, codigoTotp) => env.post(`/registro/solicitudes/${s.id}/revisar`, { dictamen: 'recomendada', codigoTotp }, t), 'admin2');
  }],
  ['POST /registro/solicitudes/:id/resolver', async () => {
    const s = await solicitudApartado();
    return comoJefe((t, codigoTotp) => env.post(`/registro/solicitudes/${s.id}/resolver`, { decision: 'aprobada', motivo: 'Cumple', codigoTotp }, t));
  }],
  ['POST /bajas', async () => env.post('/bajas', { tipo: 'sustancia', id: (await env.sustancia('1')).id, motivo: 'Ya no se importa' }, await personal('admin1'))],
  ['POST /reactivaciones', async () => {
    const sus = await env.sustancia('1');
    const token = await personal('admin1');
    const baja = await env.post('/bajas', { tipo: 'sustancia', id: sus.id, motivo: 'Ya no se importa' }, token);
    expect(baja.statusCode, baja.body).toBe(200);
    return env.post('/reactivaciones', { tipo: 'sustancia', id: sus.id, motivo: 'Se volvió a importar' }, token);
  }],
]);

describe('cada ruta que escribe deja rastro en la bitácora', () => {
  it('toda ruta POST o PATCH tiene un caso aquí o una excepción explicada', () => {
    const escrituras = obtenerRutas(env.app).filter((r) => r.metodo !== 'GET').map((r) => `${r.metodo} ${r.url}`).sort();
    const cubiertas = [...CASOS.keys(), ...EXCEPCIONES.keys()].sort();
    expect(escrituras).toEqual(cubiertas);
  });

  for (const [ruta, caso] of CASOS) {
    it(ruta, async () => {
      const r = await caso();
      expect(r.statusCode, r.body).toBeGreaterThanOrEqual(200);
      expect(r.statusCode, r.body).toBeLessThan(300);
      const idPeticion = r.headers['x-request-id'];
      expect(typeof idPeticion).toBe('string');
      const filas = await env.consulta<{ tipo: string }>(sql`select tipo from utoh.bitacora where id_peticion = ${String(idPeticion)}`);
      expect(filas.length, `${ruta} no dejó fila con su id de petición`).toBeGreaterThan(0);
    });
  }
});
