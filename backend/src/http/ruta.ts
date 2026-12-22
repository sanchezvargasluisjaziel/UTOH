import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql, type Transaction } from 'kysely';
import type { ZodType, z } from 'zod';
import { avanzarSesion, cerrarSesion, huellaCredencial, leerSesion, type EstadoSesion, type Sesion } from '../auth/sesiones.js';
import { conContexto, type Contexto } from '../db/contexto.js';
import type { Apartado, BD } from '../db/tipos.js';
import { apartadosAprobados, can, type Capacidad } from '../politicas/can.js';
import { errorConfirmarFirma, exigirCodigoTotp, VENTANA_CONFIRMACION_MS } from '../auth/confirmacion.js';
import { borrarCookieSesion, fijarCookieSesion, NOMBRE_COOKIE_SESION } from './cookie.js';
import { ErrorNegocio, MENSAJE_DATOS_INVALIDOS } from './errores.js';

export const PREFIJO_API = '/api/v1';

export type Metodo = 'GET' | 'POST' | 'PATCH';
export type ApartadoRuta = '1' | '2' | '3';

// 'sesion' pide una sesión completa; una lista de estados acepta solo sesiones en alguno de ellos
// (las rutas de /auth); una Capacidad de can() pide sesión completa y además el permiso, evaluado
// con el apartado que devuelva def.apartado.
export type CapacidadRuta = 'publica' | 'sesion' | readonly EstadoSesion[] | Capacidad;

export const MENSAJE_SIN_PERMISO = 'No tienes permiso para esta acción.';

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
  /**
   * La ruta firma una resolución y pide el segundo factor (spec §8). Si el cuerpo trae codigoTotp
   * (opcional en su esquema) y es correcto, abre una ventana de 5 minutos y, ya confirmada la
   * transacción, rota la sesión con ella; sin código sirve la ventana vigente; si no, 403.
   * manejar recibe req.confirmadoMfaEn. Va después de can(): quien no tiene permiso no gasta código.
   */
  confirmacionTotp?: boolean;
  /**
   * Para una ruta cuyo cuerpo decide si firma (por ejemplo, dar de baja una empresa pero no una
   * cuota): con confirmacionTotp, la confirmación y bloquear solo corren cuando devuelve true.
   * Sin esta función, se piden siempre. Lo evalúa con el cuerpo ya validado y antes de tocar la base.
   */
  confirmarSi?(req: Peticion<C, Q, P>): boolean;
  /**
   * Obligatorio en toda ruta de resolución real con confirmacionTotp (Tasks 9, 10 y 13). Corre
   * antes de consumir el código TOTP: debe bloquear el objeto (select … for update) y lanzar 409
   * 'La solicitud ya no está pendiente.' si ya no está pendiente. Así, un doble clic con el mismo
   * código espera en la fila del objeto y recibe 409, sin gastar el código ni sumar un fallo.
   */
  bloquear?(req: Peticion<C, Q, P>, trx: Transaction<BD>): Promise<void>;
  /** Usar z.strictObject: un campo de más es 400. */
  cuerpo?: C;
  consulta?: Q;
  params?: P;
  /** Usar z.object (no estricto): lo que no esté en el esquema se quita de la salida. */
  respuesta: R;
  /**
   * La ruta responde un archivo y no JSON: tipo MIME que documenta OpenAPI. manejar devuelve el
   * Buffer y fija content-type y content-disposition; respuesta debe ser z.instanceof(Buffer).
   */
  binaria?: string;
  /**
   * El cuerpo es un archivo y no JSON: tipos MIME que documenta OpenAPI. La ruta se registra en su propio
   * contexto de Fastify, con un analizador solo para esos tipos; cuerpo no se declara.
   */
  cuerpoBinario?: readonly string[];
  // Sintaxis de método para que las definiciones concretas quepan en el registro (bivarianza).
  manejar(req: Peticion<C, Q, P>, trx: Transaction<BD> | null, reply: FastifyReply): Promise<unknown>;
  /**
   * Corre cuando la transacción de manejar ya se confirmó (en las rutas públicas, justo después
   * de manejar) y recibe lo que este devolvió. Lo que devuelve es la respuesta. Sirve para lo que
   * debe ir después de que la base ya tiene el cambio (rotar o purgar sesiones en Redis) y para
   * no pedir una segunda conexión mientras la transacción sigue abierta.
   */
  despues?(req: Peticion<C, Q, P>, resultado: unknown, reply: FastifyReply): Promise<unknown>;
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
    /** Apartados aprobados de la empresa de la sesión; solo se carga en rutas con Capacidad. */
    apartadosAprobados?: Apartado[];
    /** Momento de la confirmación con TOTP vigente; solo se fija en rutas con confirmacionTotp. */
    confirmadoMfaEn?: Date;
  }
}

/** Contexto de base de datos de una sesión: el apartado solo lo fijan los admins. */
export function contextoDeSesion(s: Pick<Sesion, 'usuarioId' | 'rol' | 'empresaId'>): Contexto {
  return {
    usuarioId: s.usuarioId,
    rol: s.rol,
    empresaId: s.empresaId,
    apartado: s.rol === 'admin1' ? '1' : s.rol === 'admin2' ? '2' : s.rol === 'admin3' ? '3' : null,
  };
}

/**
 * La huella de la sesión es la autoridad: en cada petición autenticada se relee la credencial del
 * usuario (contraseña y activo). Si ya no coincide, o el usuario no existe, la sesión se cierra
 * (en el mejor esfuerzo) y se responde 401. Así, una purga de Redis que falle tras un cambio de
 * contraseña, un restablecimiento o una baja no deja sesiones vivas.
 */
async function exigirCredencialVigente(app: FastifyInstance, trx: Transaction<BD>, s: Sesion, token: string): Promise<void> {
  // utoh_app no lee hash_contrasena (0022): la credencial del usuario del contexto sale de credencial_propia.
  const { rows } = await sql<{ hash_contrasena: string; activo: boolean }>`select hash_contrasena, activo from utoh.credencial_propia()`.execute(trx);
  const fila = rows[0];
  if (fila?.activo === true && s.huella !== null && huellaCredencial(fila.hash_contrasena, fila.activo) === s.huella) return;
  await cerrarSesion(app.deps.redis, token).catch(() => undefined);
  throw new ErrorNegocio(MENSAJE_SIN_SESION, 401);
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

function esLista(c: CapacidadRuta): c is readonly EstadoSesion[] {
  return typeof c !== 'string';
}

function estadosPermitidos(c: CapacidadRuta): readonly EstadoSesion[] {
  return esLista(c) ? c : ['completa'];
}

/** La capacidad de can() que exige la ruta, si la hay. */
function capacidadDeCan(c: CapacidadRuta): Capacidad | null {
  return esLista(c) || c === 'publica' || c === 'sesion' ? null : c;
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
  if (def.confirmacionTotp) {
    const campo = (def.cuerpo as { shape?: Record<string, ZodType | undefined> } | undefined)?.shape?.codigoTotp;
    if (!campo?.safeParse(undefined).success) {
      throw new Error(`La ruta ${def.metodo} ${def.url} usa confirmacionTotp: su cuerpo debe declarar codigoTotp como opcional.`);
    }
  }
  app.rutasDef.push(def);
  app.route({
    method: def.metodo,
    url: `${PREFIJO_API}${def.url}`,
    handler: async (req, reply) => {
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
      const relojDate = (): Date => (app.deps.reloj ? app.deps.reloj() : new Date());
      const confirmacion: { ventana: { hasta: number; en: number } | null } = { ventana: null };
      const resultado = sesion
        ? await conContexto(app.deps.db, contextoDeSesion(sesion), async (trx) => {
            await exigirCredencialVigente(app, trx, sesion, req.tokenSesion as string);
            const capacidad = capacidadDeCan(def.capacidad);
            if (capacidad !== null) {
              if (sesion.rol === 'empresa' && sesion.empresaId) req.apartadosAprobados = await apartadosAprobados(trx, sesion.empresaId);
              const apartado = def.apartado ? def.apartado(req) : null;
              if (!can({ rol: sesion.rol, apartadosAprobados: req.apartadosAprobados }, capacidad, apartado)) {
                throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
              }
            }
            if (def.confirmacionTotp && (def.confirmarSi ? def.confirmarSi(peticion) : true)) {
              // El objeto se bloquea antes de gastar el código. Si manejar falla después, el
              // rollback devuelve el código (se des-quema), lo cual es aceptable.
              if (def.bloquear) await def.bloquear(peticion, trx);
              const ahora = relojDate().getTime();
              const codigo = (req.body as { codigoTotp?: string } | undefined)?.codigoTotp;
              if (codigo !== undefined) {
                await exigirCodigoTotp(app.deps, relojDate, trx, sesion.usuarioId, codigo);
                confirmacion.ventana = { hasta: ahora + VENTANA_CONFIRMACION_MS, en: ahora };
                req.confirmadoMfaEn = new Date(ahora);
              } else if (sesion.confirmadoMfaHasta !== null && sesion.confirmadoMfaEn !== null && sesion.confirmadoMfaHasta > ahora) {
                req.confirmadoMfaEn = new Date(sesion.confirmadoMfaEn);
              } else {
                throw errorConfirmarFirma();
              }
            }
            return def.manejar(peticion, trx, reply);
          })
        : await def.manejar(peticion, null, reply);
      if (confirmacion.ventana) {
        const ventana = confirmacion.ventana;
        // Ya confirmada la transacción: la sesión estrena la ventana. Si el token viejo ya no existe
        // (cierre o purga concurrente) la acción ya está confirmada: no se responde 401; se borra
        // la cookie y se devuelve el resultado sin rotar.
        try {
          req.tokenSesion = await avanzarSesion(
            app.deps.redis,
            req.tokenSesion as string,
            { confirmadoMfaHasta: ventana.hasta, confirmadoMfaEn: ventana.en },
            () => relojDate().getTime(),
          );
          fijarCookieSesion(reply, req.tokenSesion);
        } catch {
          req.log.warn({ evento: 'rotacion_omitida', usuarioId: sesion?.usuarioId }, 'No se pudo rotar la sesión tras confirmar la firma');
          borrarCookieSesion(reply);
        }
      }
      const final = def.despues ? await def.despues(peticion, resultado, reply) : resultado;
      return def.respuesta.parse(final);
    },
  });
}
