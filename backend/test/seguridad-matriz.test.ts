import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearSesion, huellaCredencial } from '../src/auth/sesiones.js';
import { obtenerRutas, MENSAJE_SESION_INCOMPLETA, MENSAJE_SIN_PERMISO, MENSAJE_SIN_SESION } from '../src/http/ruta.js';
import { COOKIE, montarEntorno, ORIGEN, type Entorno, type Usuario } from './ayuda-importaciones.js';

type Rol = 'jefe' | 'admin1' | 'admin2' | 'admin3' | 'ing' | 'empresa';
const ROLES: Rol[] = ['jefe', 'admin1', 'admin2', 'admin3', 'ing', 'empresa'];
const TODOS: Rol[] = ROLES;
const JEFE: Rol[] = ['jefe'];
const ADMINS: Rol[] = ['admin1', 'admin2', 'admin3'];
const PERSONAL: Rol[] = ['jefe', 'admin1', 'admin2', 'admin3', 'ing'];

interface Esperada {
  /** Lo que registra ruta(): la columna "Cap." del plan, con las decisiones del controlador. */
  cap: string;
  /** Roles que pasan la puerta de permisos con la petición mínima válida de `peticion`. */
  pasan: Rol[];
  /** 'publica' admite también la petición sin sesión. */
  publica?: boolean;
  peticion: () => { url: string; cuerpo?: unknown };
}

const id = (): string => randomUUID();
const codigoFalso = { codigoTotp: '000000' };

// Una entrada por ruta registrada. Divergencias respecto de la columna "Cap." del plan (decididas
// por el controlador): GET /cuotas, /asignaciones, /sustancias, /anios son 'sesion' (la RLS filtra);
// las bajas y reactivaciones, PATCH de empresa por la fila, cancelar y GET de solicitudes e
// importaciones se revisan dentro de manejar o bloquear; decide y annul son solo del jefe (confirmar
// el PCG de una sustancia usa decide).
const ESPERADAS: Record<string, Esperada> = {
  'GET /salud': { cap: '"publica"', pasan: TODOS, publica: true, peticion: () => ({ url: '/salud' }) },
  'GET /config/cliente': { cap: '"publica"', pasan: TODOS, publica: true, peticion: () => ({ url: '/config/cliente' }) },
  'GET /verificar/:codigo': { cap: '"publica"', pasan: TODOS, publica: true, peticion: () => ({ url: '/verificar/FD-0000-0000-0000-0000' }) },
  'GET /llave-publica': { cap: '"publica"', pasan: TODOS, publica: true, peticion: () => ({ url: '/llave-publica' }) },
  'GET /openapi.json': { cap: '"publica"', pasan: TODOS, publica: true, peticion: () => ({ url: '/openapi.json' }) },
  'POST /auth/entrar': { cap: '"publica"', pasan: TODOS, publica: true, peticion: () => ({ url: '/auth/entrar', cuerpo: { usuario: `x-${id()}`, contrasena: 'no-importa-nada' } }) },
  'POST /auth/totp': { cap: '["falta_totp"]', pasan: [], peticion: () => ({ url: '/auth/totp', cuerpo: codigoFalso }) },
  'POST /auth/totp/inscribir': { cap: '["inscribir_totp","completa"]', pasan: TODOS, peticion: () => ({ url: '/auth/totp/inscribir', cuerpo: {} }) },
  'POST /auth/totp/activar': { cap: '["inscribir_totp","completa"]', pasan: TODOS, peticion: () => ({ url: '/auth/totp/activar', cuerpo: codigoFalso }) },
  'POST /auth/contrasena': { cap: '["cambiar_contrasena","completa"]', pasan: TODOS, peticion: () => ({ url: '/auth/contrasena', cuerpo: { contrasenaActual: 'incorrecta-1', contrasenaNueva: 'otra contraseña larga 9' } }) },
  'POST /auth/confirmar': { cap: '"sesion"', pasan: TODOS, peticion: () => ({ url: '/auth/confirmar', cuerpo: codigoFalso }) },
  'POST /auth/salir': { cap: '["falta_totp","inscribir_totp","cambiar_contrasena","completa"]', pasan: TODOS, peticion: () => ({ url: '/auth/salir', cuerpo: {} }) },
  'GET /auth/yo': { cap: '["falta_totp","inscribir_totp","cambiar_contrasena","completa"]', pasan: TODOS, peticion: () => ({ url: '/auth/yo' }) },
  'POST /registro': { cap: '"publica"', pasan: TODOS, publica: true, peticion: () => ({ url: '/registro', cuerpo: {} }) },
  'POST /registro/apartados': { cap: '"sesion"', pasan: ['empresa'], peticion: () => ({ url: '/registro/apartados', cuerpo: { apartado: '2' } }) },
  'POST /registro/solicitudes/:id/cancelar': { cap: '"sesion"', pasan: TODOS, peticion: () => ({ url: `/registro/solicitudes/${id()}/cancelar`, cuerpo: {} }) },
  'GET /registro/solicitudes': { cap: '"sesion"', pasan: ['jefe', 'admin1', 'admin2', 'admin3', 'empresa'], peticion: () => ({ url: '/registro/solicitudes' }) },
  'POST /registro/solicitudes/:id/resolver': { cap: '"decide"', pasan: JEFE, peticion: () => ({ url: `/registro/solicitudes/${id()}/resolver`, cuerpo: { decision: 'aprobada', motivo: 'x' } }) },
  'POST /registro/solicitudes/:id/revisar': { cap: '"review"', pasan: ADMINS, peticion: () => ({ url: `/registro/solicitudes/${id()}/revisar`, cuerpo: { dictamen: 'recomendada' } }) },
  'GET /importaciones': { cap: '"sesion"', pasan: TODOS, peticion: () => ({ url: '/importaciones' }) },
  'POST /importaciones': {
    cap: '"requestImport"',
    pasan: ['empresa'],
    peticion: () => ({ url: '/importaciones', cuerpo: { apartado: '1', sustanciaId: id(), cantidad: 1, fechaOrden: '2099-01-01' } }),
  },
  'POST /importaciones/:id/cancelar': { cap: '"sesion"', pasan: TODOS, peticion: () => ({ url: `/importaciones/${id()}/cancelar`, cuerpo: {} }) },
  'POST /importaciones/:id/resolver': { cap: '"decide"', pasan: JEFE, peticion: () => ({ url: `/importaciones/${id()}/resolver`, cuerpo: { decision: 'aprobada', motivo: 'x' } }) },
  'POST /importaciones/:id/revisar': { cap: '"review"', pasan: ADMINS, peticion: () => ({ url: `/importaciones/${id()}/revisar`, cuerpo: { dictamen: 'recomendada' } }) },
  'POST /importaciones/:id/anular': { cap: '"annul"', pasan: JEFE, peticion: () => ({ url: `/importaciones/${id()}/anular`, cuerpo: { motivo: 'x' } }) },
  'POST /importaciones/:id/adjuntos': { cap: '"sesion"', pasan: ['empresa'], peticion: () => ({ url: `/importaciones/${id()}/adjuntos?tipo=factura&nombre=a.pdf` }) },
  'GET /importaciones/:id/adjuntos/:adjuntoId': { cap: '"sesion"', pasan: TODOS, peticion: () => ({ url: `/importaciones/${id()}/adjuntos/${id()}` }) },
  'GET /cuotas': { cap: '"sesion"', pasan: TODOS, peticion: () => ({ url: '/cuotas' }) },
  'POST /cuotas': {
    cap: '"editQuotas"',
    pasan: ['jefe', 'admin1'],
    peticion: () => ({ url: '/cuotas', cuerpo: { empresaId: id(), sustanciaId: id(), anio: 2099, limiteTm: 1 } }),
  },
  'PATCH /cuotas/:id': { cap: '"editQuotas"', pasan: ['jefe', 'admin1'], peticion: () => ({ url: `/cuotas/${id()}`, cuerpo: { limiteTm: 1 } }) },
  'GET /asignaciones': { cap: '"sesion"', pasan: TODOS, peticion: () => ({ url: '/asignaciones' }) },
  'POST /asignaciones': {
    cap: '"editQuotas"',
    pasan: ['jefe', 'admin2'],
    peticion: () => ({ url: '/asignaciones', cuerpo: { empresaId: id(), apartado: '2', sustanciaId: id() } }),
  },
  'GET /sustancias': { cap: '"sesion"', pasan: TODOS, peticion: () => ({ url: '/sustancias' }) },
  'POST /sustancias': {
    cap: '"editCatalog"',
    pasan: ['jefe', 'admin1'],
    peticion: () => ({ url: '/sustancias', cuerpo: { nombre: `S ${id()}`, fraccion: '2903.39.10.00', apartado: '1' } }),
  },
  'PATCH /sustancias/:id': { cap: '"editCatalog"', pasan: ['jefe', 'admin1', 'admin2', 'admin3'], peticion: () => ({ url: `/sustancias/${id()}`, cuerpo: {} }) },
  'POST /sustancias/:id/confirmar-pcg': { cap: '"decide"', pasan: JEFE, peticion: () => ({ url: `/sustancias/${id()}/confirmar-pcg`, cuerpo: {} }) },
  'GET /anios': { cap: '"sesion"', pasan: TODOS, peticion: () => ({ url: '/anios' }) },
  'POST /anios': { cap: '"editYears"', pasan: JEFE, peticion: () => ({ url: '/anios', cuerpo: { anio: 'no es un año' } }) },
  'GET /empresas': { cap: '"sesion"', pasan: TODOS, peticion: () => ({ url: '/empresas' }) },
  'PATCH /empresas/:id': { cap: '"editCompanies"', pasan: JEFE, peticion: () => ({ url: `/empresas/${id()}`, cuerpo: {} }) },
  'POST /bajas': { cap: '"sesion"', pasan: JEFE, peticion: () => ({ url: '/bajas', cuerpo: { tipo: 'empresa', id: id(), motivo: 'x' } }) },
  'POST /reactivaciones': { cap: '"sesion"', pasan: JEFE, peticion: () => ({ url: '/reactivaciones', cuerpo: { tipo: 'empresa', id: id(), motivo: 'x' } }) },
  'GET /historial/empresas/:id': { cap: '"sesion"', pasan: PERSONAL, peticion: () => ({ url: `/historial/empresas/${id()}` }) },
  'GET /bitacora': { cap: '"viewAudit"', pasan: PERSONAL, peticion: () => ({ url: '/bitacora' }) },
  'GET /exportar/:tipo': { cap: '"export"', pasan: PERSONAL, peticion: () => ({ url: '/exportar/empresas' }) },
  'POST /herramientas/cadenas/verificar': { cap: '"techTools"', pasan: ['ing'], peticion: () => ({ url: '/herramientas/cadenas/verificar', cuerpo: {} }) },
  'GET /herramientas/usuarios': { cap: '"sesion"', pasan: ['jefe', 'ing'], peticion: () => ({ url: '/herramientas/usuarios' }) },
  'POST /herramientas/usuarios/:id/restablecer-contrasena': { cap: '"sesion"', pasan: ['jefe', 'ing'], peticion: () => ({ url: `/herramientas/usuarios/${id()}/restablecer-contrasena`, cuerpo: {} }) },
  'POST /herramientas/usuarios/:id/restablecer-totp': { cap: '"sesion"', pasan: ['jefe', 'ing'], peticion: () => ({ url: `/herramientas/usuarios/${id()}/restablecer-totp`, cuerpo: {} }) },
};

let env: Entorno;
const usuarios = new Map<Rol, { u: Usuario; huella: string }>();

beforeAll(async () => {
  env = await montarEntorno();
  for (const rol of ROLES) {
    const u = rol === 'empresa' ? await env.empresaActiva() : await env.crearUsuario(rol);
    const [fila] = await env.consulta<{ hash_contrasena: string }>(sql`select hash_contrasena from utoh.usuarios where id = ${u.id}::uuid`);
    usuarios.set(rol, { u, huella: huellaCredencial(fila!.hash_contrasena, true) });
  }
});

afterAll(async () => {
  await env.cerrar();
});

async function llamar(metodo: 'GET' | 'POST' | 'PATCH', url: string, cuerpo: unknown, token: string | null) {
  const octeto = (): number => Math.floor(Math.random() * 250) + 1;
  return env.app.inject({
    method: metodo,
    url: `/api/v1${url}`,
    headers: { origin: ORIGEN, ...(token ? { cookie: `${COOKIE}=${token}` } : {}) },
    ...(cuerpo === undefined ? {} : { payload: cuerpo as object }),
    remoteAddress: `${octeto()}.${octeto()}.${octeto()}.${octeto()}`,
  });
}

// Una sesión completa nueva por celda: las rutas de /auth rotan o cierran la que reciben.
async function sesionNueva(rol: Rol): Promise<string> {
  const { u, huella } = usuarios.get(rol)!;
  return crearSesion(env.redis, { usuarioId: u.id, rol, empresaId: u.empresaId, estado: 'completa', huella });
}

const MENSAJES_DE_PUERTA = new Set([MENSAJE_SIN_PERMISO, MENSAJE_SIN_SESION, MENSAJE_SESION_INCOMPLETA]);
/** La puerta (sesión, estado o permiso) rechazó la petición. Distingue 403 de permiso del 403 de la firma por su mensaje. */
function rechazadaPorLaPuerta(r: { statusCode: number; body: string }): boolean {
  if (r.statusCode !== 401 && r.statusCode !== 403) return false;
  try {
    return MENSAJES_DE_PUERTA.has((JSON.parse(r.body) as { error?: string }).error ?? '');
  } catch {
    return false;
  }
}

const clave = (m: string, u: string): string => `${m} ${u}`;

describe('matriz rol x ruta', () => {
  it('toda ruta registrada está en la tabla esperada, con la misma capacidad, y viceversa', () => {
    const rutas = obtenerRutas(env.app);
    const registradas = rutas.map((r) => clave(r.metodo, r.url));
    expect(new Set(registradas).size).toBe(registradas.length);
    const sinTabla = rutas.filter((r) => !(clave(r.metodo, r.url) in ESPERADAS)).map((r) => clave(r.metodo, r.url));
    expect(sinTabla, 'rutas registradas que no están en la tabla').toEqual([]);
    expect(Object.keys(ESPERADAS).filter((k) => !registradas.includes(k)), 'filas de la tabla sin ruta').toEqual([]);
    for (const r of rutas) expect(JSON.stringify(r.capacidad), clave(r.metodo, r.url)).toBe(ESPERADAS[clave(r.metodo, r.url)]!.cap);
  });

  it('las rutas con confirmacionTotp son las esperadas', () => {
    const con = obtenerRutas(env.app).filter((r) => r.confirmacionTotp === true).map((r) => clave(r.metodo, r.url)).sort();
    expect(con).toEqual([
      'POST /bajas',
      'POST /herramientas/usuarios/:id/restablecer-contrasena',
      'POST /herramientas/usuarios/:id/restablecer-totp',
      'POST /importaciones/:id/anular',
      'POST /importaciones/:id/resolver',
      'POST /importaciones/:id/revisar',
      'POST /reactivaciones',
      'POST /registro/solicitudes/:id/resolver',
      'POST /registro/solicitudes/:id/revisar',
      'POST /sustancias/:id/confirmar-pcg',
    ]);
  });

  for (const [k, esperada] of Object.entries(ESPERADAS)) {
    const [metodo] = k.split(' ') as ['GET' | 'POST' | 'PATCH', string];
    describe(k, () => {
      it('sin sesión', async () => {
        const p = esperada.peticion();
        const r = await llamar(metodo, p.url, p.cuerpo, null);
        if (esperada.publica) {
          expect(rechazadaPorLaPuerta(r), r.body).toBe(false);
        } else {
          expect(r.statusCode, r.body).toBe(401);
          expect(r.json()).toEqual({ error: MENSAJE_SIN_SESION });
        }
      });

      for (const rol of ROLES) {
        const pasa = esperada.pasan.includes(rol);
        it(`${rol}: ${pasa ? 'pasa la puerta' : 'es rechazado'}`, async () => {
          const p = esperada.peticion();
          const r = await llamar(metodo, p.url, p.cuerpo, await sesionNueva(rol));
          if (pasa) {
            expect(rechazadaPorLaPuerta(r), `${r.statusCode} ${r.body}`).toBe(false);
            // Pasar la puerta nunca debe terminar en un error interno (p. ej. un dato que no se descifra).
            expect(r.statusCode, `${r.statusCode} ${r.body}`).toBeLessThan(500);
          } else if (Array.isArray(obtenerRutas(env.app).find((d) => clave(d.metodo, d.url) === k)?.capacidad)) {
            // /auth/totp pide el estado falta_totp: una sesión completa recibe 403 de estado de sesión.
            expect(r.statusCode).toBe(403);
            expect(r.json()).toEqual({ error: MENSAJE_SESION_INCOMPLETA });
          } else {
            expect(r.statusCode, r.body).toBe(403);
            expect(r.json()).toEqual({ error: MENSAJE_SIN_PERMISO });
          }
        });
      }
    });
  }

  it('en las rutas con confirmacionTotp, quien tiene permiso pide el segundo factor (403 distinto) y no el de permiso', async () => {
    for (const d of obtenerRutas(env.app).filter((r) => r.confirmacionTotp === true)) {
      const k = clave(d.metodo, d.url);
      const esperada = new Map(Object.entries(ESPERADAS)).get(k)!;
      for (const rol of esperada.pasan) {
        const p = esperada.peticion();
        const r = await llamar(d.metodo, p.url, p.cuerpo, await sesionNueva(rol));
        // El objeto no existe (404) o falta el código (403 de firma): nunca el rechazo de permiso.
        expect([400, 403, 404, 409], `${k} ${rol} ${r.body}`).toContain(r.statusCode);
        expect(r.json<{ error: string }>().error).not.toBe(MENSAJE_SIN_PERMISO);
      }
    }
  });
});
