import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import type { ZodType, z } from 'zod';
import type { BD } from '../db/tipos.js';
import { ErrorNegocio, MENSAJE_DATOS_INVALIDOS } from './errores.js';

export const PREFIJO_API = '/api/v1';

export type Metodo = 'GET' | 'POST' | 'PATCH';
export type ApartadoRuta = '1' | '2' | '3';

// Se amplía por etapas: la Task 5 agrega 'sesion' y los estados de sesión; la Task 7, las
// capacidades de can(); la Task 8, la confirmación TOTP.
export type CapacidadRuta = 'publica';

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

/**
 * Declara una ruta: valida entrada con Zod (400 si no cumple), llama a manejar y pasa la salida
 * por su esquema, que quita todo campo no declarado. Por ahora solo hay rutas públicas, que
 * reciben trx = null.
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
      if (def.params) req.params = validar(def.params, req.params);
      if (def.consulta) req.query = validar(def.consulta, req.query);
      if (def.cuerpo) req.body = validar(def.cuerpo, req.body);
      const resultado = await def.manejar(req as unknown as Peticion<C, Q, P>, null);
      return def.respuesta.parse(resultado);
    },
  });
}
