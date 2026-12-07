import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import type { ZodType, z } from 'zod';
import { leerSesion, type EstadoSesion, type Sesion } from '../auth/sesiones.js';
import { conContexto } from '../db/contexto.js';
import type { BD } from '../db/tipos.js';
import { NOMBRE_COOKIE_SESION } from './cookie.js';
import { ErrorNegocio, MENSAJE_DATOS_INVALIDOS } from './errores.js';

export const PREFIJO_API = '/api/v1';

export type Metodo = 'GET' | 'POST' | 'PATCH';
export type ApartadoRuta = '1' | '2' | '3';

// 'sesion' pide una sesión completa; una lista de estados acepta solo sesiones en alguno de ellos
// (las rutas de /auth). Las capacidades de can() se agregan en la Task 7 y la confirmación TOTP
// en la Task 8.
export type CapacidadRuta = 'publica' | 'sesion' | readonly EstadoSesion[];

export const MENSAJE_SIN_SESION = 'Inicia sesión para continuar.';
export const MENSAJE_SESION_INCOMPLETA = 'Debes completar el inicio de sesión.';

type Esquema = ZodType | undefined;
type Salida<E extends Esquema> = E extends ZodType ? z.output<E> : undefined;

/** La petición ya validada: body, query y params llevan lo que devolvió su esquema. */
export type Peticion<C extends Esquema = undefined, Q extends Esquema = undefined, P extends Esquema = undefined> =
  Omit<FastifyRequest, 'body' | 'query' | 'params'> & { body: Salida<C>; query: Salida<Q>; params: Salida<P> };

export interface DefRuta<
  C extends Esquema = undefined,
  Q extends Esquema = undefined,
  P extends Esquema = undefined,
  R extends ZodType = ZodType,
> {
  metodo: Metodo;
  /** Relativa a /api/v1, por ejemplo '/salud'. */
  url: string;
  capacidad: CapacidadRuta;
  apartado?: (req: FastifyRequest) => ApartadoRuta | null;
  /** Usar z.strictObject: un campo de más es 400. */
  cuerpo?: C;
  consulta?: Q;
  params?: P;
  /** Usar z.object (no estricto): lo que no esté en el esquema se quita de la salida. */
  respuesta: R;
  // Sintaxis de método para que las definiciones concretas quepan en el registro (bivarianza).
  manejar(req: Peticion<C, Q, P>, trx: Transaction<BD> | null): Promise<unknown>;
}

/** Forma de una definición en el registro, sin sus tipos concretos. */
export type DefRutaRegistrada = DefRuta<Esquema, Esquema, Esquema, ZodType>;

declare module 'fastify' {
  interface FastifyInstance {
    /** Registro de las rutas declaradas con ruta(): lo leen openapi.ts y la matriz de roles. */
    rutasDef: DefRutaRegistrada[];
  }
  interface FastifyRequest {
    /** Sesión cargada por ruta() en las rutas que no son públicas. */
    sesion?: Sesion;
    /** Token en claro de esa sesión (para rotarla o cerrarla); nunca se registra ni se devuelve. */
    tokenSesion?: string;
  }
}

/** Todas las definiciones registradas con ruta() en esta instancia. */
export function obtenerRutas(app: FastifyInstance): readonly DefRutaRegistrada[] {
  return app.rutasDef;
}

function validar(esquema: ZodType, valor: unknown): unknown {
  const resultado = esquema.safeParse(valor);
  if (!resultado.success) throw new ErrorNegocio(MENSAJE_DATOS_INVALIDOS, 400);
  return resultado.data;
}

function estadosPermitidos(c: CapacidadRuta): readonly EstadoSesion[] {
  return c === 'sesion' ? ['completa'] : (c as readonly EstadoSesion[]);
}

/**
 * Declara una ruta: valida entrada con Zod (400 si no cumple), llama a manejar y pasa la salida
 * por su esquema, que quita todo campo no declarado. Las rutas públicas reciben trx = null; las
 * demás exigen sesión y corren dentro de conContexto con el usuario de la sesión.
 */
export function ruta<
  C extends Esquema = undefined,
  Q extends Esquema = undefined,
  P extends Esquema = undefined,
  R extends ZodType = ZodType,
>(app: FastifyInstance, def: DefRuta<C, Q, P, R>): void {
  app.rutasDef.push(def);
  app.route({
    method: def.metodo,
    url: `${PREFIJO_API}${def.url}`,
    handler: async (req) => {
      let sesion: Sesion | null = null;
      if (def.capacidad !== 'publica') {
        const token = new Map(Object.entries(req.cookies)).get(NOMBRE_COOKIE_SESION);
        const reloj = app.deps.reloj;
        sesion = token ? await leerSesion(app.deps.redis, token, reloj ? () => reloj().getTime() : Date.now) : null;
        if (!token || !sesion) throw new ErrorNegocio(MENSAJE_SIN_SESION, 401);
        if (!estadosPermitidos(def.capacidad).includes(sesion.estado)) throw new ErrorNegocio(MENSAJE_SESION_INCOMPLETA, 403);
        req.sesion = sesion;
        req.tokenSesion = token;
      }
      if (def.params) req.params = validar(def.params, req.params);
      if (def.consulta) req.query = validar(def.consulta, req.query);
      if (def.cuerpo) req.body = validar(def.cuerpo, req.body);
      const peticion = req as unknown as Peticion<C, Q, P>;
      const resultado = sesion
        ? await conContexto(
            app.deps.db,
            {
              usuarioId: sesion.usuarioId,
              rol: sesion.rol,
              empresaId: sesion.empresaId,
              apartado: sesion.rol === 'admin1' ? '1' : sesion.rol === 'admin2' ? '2' : sesion.rol === 'admin3' ? '3' : null,
            },
            (trx) => def.manejar(peticion, trx),
          )
        : await def.manejar(peticion, null);
      return def.respuesta.parse(resultado);
    },
  });
}
