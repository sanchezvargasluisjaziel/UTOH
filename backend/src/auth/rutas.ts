import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { BD } from '../db/tipos.js';
import { conContexto } from '../db/contexto.js';
import { borrarCookieSesion, fijarCookieSesion } from '../http/cookie.js';
import { demasiadas, ErrorNegocio } from '../http/errores.js';
import { registrarEventoSeguridad } from '../http/eventos.js';
import { hmacIp, ipParaLimite } from '../http/ip.js';
import { contextoDeSesion, MENSAJE_SIN_SESION, ruta } from '../http/ruta.js';
import { exigirCodigoTotp, MENSAJE_BLOQUEO, VENTANA_CONFIRMACION_MS } from './confirmacion.js';
import { HASH_FICTICIO, hashContrasena, validarContrasenaNueva, verificarContrasena } from './contrasenas.js';
import {
  cuerpoCodigo,
  cuerpoCodigoOpcional,
  cuerpoContrasena,
  cuerpoEntrar,
  respuestaConfirmar,
  respuestaInscripcion,
  respuestaOk,
  respuestaSesion,
  respuestaYo,
  type RespuestaSesion,
} from './esquemas.js';
import { crearLimitador, evaluarReservado, type Limitador, type Regla } from './intentos.js';
import {
  avanzarSesion,
  cerrarOtrasSesionesDeUsuario,
  cerrarSesion,
  cerrarSesionesDeUsuario,
  crearSesion,
  huellaCredencial,
  type CambiosSesion,
  type EstadoSesion,
  type Sesion,
} from './sesiones.js';
import { generarSecreto, guardarSecreto, uriOtpauth } from './totp.js';
import type { RolUsuario } from '../db/tipos.js';

const MENSAJE_LOGIN = 'Usuario o contraseña incorrectos.';
const MENSAJE_CONTRASENA_ACTUAL = 'La contraseña actual no es correcta.';
const MENSAJE_CONFIRMAR_TOTP = 'Confirma con tu código actual para cambiar el segundo factor.';
const MENSAJE_TOTP_CAMBIO = 'Tu segundo factor cambió mientras lo configurabas. Vuelve a empezar.';
const MENSAJE_SIN_INSCRIPCION = 'Primero inscribe el segundo factor.';
const MENSAJE_CONTRASENA_IGUAL = 'La contraseña nueva debe ser distinta de la actual.';

export { huellaCredencial };

/** Forma del usuario tecleado para las claves del límite: NFKC y minúsculas. */
export const normalizarUsuario = (usuario: string): string => usuario.normalize('NFKC').toLowerCase();

/**
 * Reglas del límite de /auth/entrar. La principal es por cuenta y conexión (IPv6 por su /64): quien
 * prueba contraseñas solo se bloquea a sí mismo, no al dueño de la cuenta en otra red. Además, una
 * conexión que reparte fallos entre muchas cuentas se bloquea a los 20, y una cuenta que acumula
 * 100 fallos en una hora (desde muchas conexiones) se bloquea para todos de 15 min a 1 h.
 */
const ALCANCE_BLOQUEO = new Map([['cuenta_ip', 'cuenta_y_conexion'], ['ip', 'conexion'], ['cuenta', 'cuenta']]);

function reglasEntrada(cuenta: string, ipLimite: string): Regla[] {
  return [
    { clave: `cuenta_ip:${cuenta}:${ipLimite}` },
    { clave: `ip:${ipLimite}`, max: 20 },
    { clave: `cuenta:${cuenta}`, max: 100, ventanaMs: 3600_000, baseS: 900, topeS: 3600 },
  ];
}

interface Credencial {
  hash: string;
  activo: boolean;
}

interface FilaLogin {
  id: string;
  hash_contrasena: string;
  rol: string;
  empresa_id: string | null;
  activo: boolean;
  requiere_mfa: boolean;
  debe_cambiar_contrasena: boolean;
}

type Ejecutor = Kysely<BD> | Transaction<BD>;

async function tieneTotp(ejecutor: Ejecutor, usuarioId: string): Promise<boolean> {
  const { rows } = await sql`select 1 from utoh.totp_obtener(${usuarioId}::uuid)`.execute(ejecutor);
  return rows.length > 0;
}

/** Huella del segundo factor vigente (nula si no tiene): dice si cambió desde que empezó una inscripción. */
async function huellaTotp(trx: Transaction<BD>, usuarioId: string): Promise<string | null> {
  const { rows } = await sql<{ secreto_cifrado: string }>`select secreto_cifrado from utoh.totp_obtener(${usuarioId}::uuid)`.execute(trx);
  return rows[0] ? createHash('sha256').update(rows[0].secreto_cifrado).digest('hex') : null;
}

/** Lo que la sesión guarda, cifrado, entre inscribir y activar. */
interface InscripcionPendiente {
  secreto: string;
  previo: string | null;
}

async function filaLogin(db: Kysely<BD>, usuario: string): Promise<FilaLogin | null> {
  const { rows } = await sql<FilaLogin>`select * from utoh.usuario_para_login(${usuario}::public.citext)`.execute(db);
  return rows[0] ?? null;
}

type DatosPropios = Pick<Sesion, 'usuarioId' | 'rol' | 'empresaId'>;

async function credencialPropia(db: Kysely<BD>, s: DatosPropios): Promise<Credencial | null> {
  return conContexto(db, contextoDeSesion(s), async (trx) => {
    const { rows } = await sql<{ hash_contrasena: string; activo: boolean }>`select hash_contrasena, activo from utoh.credencial_propia()`.execute(trx);
    return rows[0] ? { hash: rows[0].hash_contrasena, activo: rows[0].activo } : null;
  });
}

/** Estado que sigue cuando ya no falta cambiar la contraseña. */
async function estadoTrasContrasena(ejecutor: Ejecutor, usuarioId: string, requiereMfa: boolean): Promise<EstadoSesion> {
  if (await tieneTotp(ejecutor, usuarioId)) return 'falta_totp';
  return requiereMfa ? 'inscribir_totp' : 'completa';
}

async function registrarSesionBitacora(
  trx: Transaction<BD>,
  s: Pick<Sesion, 'usuarioId' | 'empresaId'>,
  accion: string,
  idPeticion: string,
  ipHmac: string,
): Promise<void> {
  // Sin RETURNING: un admin no ve las filas sin apartado que acaba de agregar (0004).
  await sql`insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion, id_peticion, ip_hmac)
    values (${s.usuarioId}::uuid, ${s.empresaId}::uuid, null, 'sesion', ${accion}, ${idPeticion}, ${ipHmac})`.execute(trx);
}

function respuestaDe(estado: EstadoSesion, u: { id: string; usuario: string; rol: string; empresaId: string | null }): RespuestaSesion {
  return { estado, usuario: { id: u.id, usuario: u.usuario, rol: u.rol, empresaId: u.empresaId } };
}

async function nombreDeUsuario(trx: Transaction<BD>, usuarioId: string): Promise<string> {
  const { rows } = await sql<{ usuario: string }>`select usuario::text as usuario from utoh.usuarios where id = ${usuarioId}::uuid`.execute(trx);
  const fila = rows[0];
  if (!fila) throw new ErrorNegocio(MENSAJE_SIN_SESION, 401);
  return fila.usuario;
}

export function registrarRutasAuth(app: FastifyInstance): void {
  const { db, redis, cifrador, config } = app.deps;
  const relojDate = (): Date => (app.deps.reloj ? app.deps.reloj() : new Date());
  const relojMs = (): number => relojDate().getTime();
  const limitador: Limitador = crearLimitador(redis, relojMs);
  const hmac = (texto: string): string => hmacIp(config.hmacIpSecreto, texto);

  /**
   * Comprobar después de escribir: tras crear o rotar una sesión se relee la credencial. Si ya no
   * coincide con la huella (se cambió o restableció la contraseña, o se dio de baja al usuario)
   * se borra la sesión recién escrita y se responde 401. Un cambio de contraseña escribe primero
   * la base y después purga Redis; por eso, cualquier sesión escrita antes de la purga la
   * encuentra la purga y cualquiera escrita después ve ya la credencial nueva.
   */
  async function confirmarCredencial(
    reply: FastifyReply,
    token: string,
    huella: string | null,
    leer: () => Promise<Credencial | null>,
    mensaje = MENSAJE_SIN_SESION,
  ): Promise<void> {
    const actual = await leer();
    if (actual === null || !actual.activo || huella === null || huellaCredencial(actual.hash, actual.activo) !== huella) {
      await cerrarSesion(redis, token);
      borrarCookieSesion(reply);
      throw new ErrorNegocio(mensaje, 401);
    }
  }

  /** Rota la sesión de la petición, comprueba la credencial y fija la cookie nueva. */
  async function avanzar(req: Pick<FastifyRequest, 'sesion' | 'tokenSesion'>, reply: FastifyReply, cambios: CambiosSesion): Promise<string> {
    const s = req.sesion as Sesion;
    let token: string;
    try {
      token = await avanzarSesion(redis, req.tokenSesion as string, cambios, relojMs);
    } catch {
      // El token viejo ya no existe: una purga o un cierre concurrente lo quitó.
      borrarCookieSesion(reply);
      throw new ErrorNegocio(MENSAJE_SIN_SESION, 401);
    }
    await confirmarCredencial(reply, token, cambios.huella ?? s.huella, () => credencialPropia(db, s));
    fijarCookieSesion(reply, token);
    return token;
  }

  /** Verifica un código TOTP con límite de intentos por usuario; 400 si es incorrecto. */
  const exigirCodigo = (trx: Transaction<BD>, usuarioId: string, codigo: string): Promise<void> =>
    exigirCodigoTotp({ redis, cifrador }, relojDate, trx, usuarioId, codigo);

  /**
   * Cierra las demás sesiones tras un cambio de contraseña o de segundo factor. Si Redis falla se reintenta una vez y
   * luego se intenta la purga total; el fallo se registra y la petición sigue, porque ruta()
   * compara la huella en cada petición y las sesiones viejas ya no pasan.
   */
  async function purgarOtras(req: Pick<FastifyRequest, 'sesion' | 'tokenSesion' | 'log'>, s: Sesion): Promise<void> {
    const token = req.tokenSesion as string;
    for (let intento = 0; intento < 2; intento++) {
      try {
        await cerrarOtrasSesionesDeUsuario(redis, s.usuarioId, token);
        return;
      } catch {
        // se reintenta una vez
      }
    }
    req.log.error({ evento: 'purga_fallida', usuarioId: s.usuarioId }, 'No se pudieron cerrar las demás sesiones');
    await cerrarSesionesDeUsuario(redis, s.usuarioId).catch(() => undefined);
  }

  ruta(app, {
    metodo: 'POST',
    url: '/auth/entrar',
    capacidad: 'publica',
    cuerpo: cuerpoEntrar,
    respuesta: respuestaSesion,
    manejar: async (req, _trx, reply) => {
      const { usuario, contrasena } = req.body;
      const ipHmac = hmac(req.ip);
      const normalizado = normalizarUsuario(usuario);
      const fila = await filaLogin(db, usuario);
      // Una cuenta que existe se cuenta por su id; una que no, por el HMAC del nombre normalizado,
      // para que cambiar mayúsculas o la forma Unicode no dé un contador nuevo. El límite por IP
      // agrupa una IPv6 por su /64; la bitácora y el registro llevan la IP completa.
      const reglas = reglasEntrada(fila ? `id:${fila.id}` : `nombre:${hmac(normalizado)}`, hmac(ipParaLimite(req.ip)));

      // La plaza se reserva antes de Argon2: N peticiones simultáneas no evalúan más contraseñas
      // que los fallos que caben antes del bloqueo.
      const espera = await limitador.reservar(reglas);
      if (espera > 0) {
        req.log.warn({ evento: 'login_bloqueado', ipHmac, usuarioHmac: hmac(normalizado) }, 'Entrada bloqueada por intentos');
        throw demasiadas(MENSAJE_BLOQUEO, espera);
      }
      const resultado = await evaluarReservado(limitador, reglas, async () => {
        // Sin usuario se compara contra un hash ficticio para que tarde lo mismo.
        const correcta = await verificarContrasena(fila?.hash_contrasena ?? (await HASH_FICTICIO), contrasena);
        return correcta && fila !== null && fila.activo;
      }, [reglas[0]!.clave]);
      if (!resultado.ok || !fila) {
        // Lo que se teclea como usuario puede ser una contraseña mal puesta: solo se registra el
        // nombre si la cuenta existe; si no, su HMAC.
        req.log.warn(
          {
            evento: 'login_fallido',
            motivo: !fila ? 'desconocido' : !fila.activo ? 'inactivo' : 'contrasena',
            ipHmac,
            ...(fila ? { usuario: normalizado } : { usuarioHmac: hmac(normalizado) }),
          },
          'Intento de entrada fallido',
        );
        if (!resultado.ok && resultado.bloqueos.length > 0) {
          // Solo se nombra la cuenta si existe (lo tecleado puede ser una contraseña).
          await registrarEventoSeguridad({ db, redis, log: req.log }, 'bloqueo_entrada', {
            alcance: resultado.bloqueos.map((c) => ALCANCE_BLOQUEO.get(c.split(':')[0] ?? '') ?? 'otro'),
            ...(fila ? { usuario: normalizado } : {}),
          }, req.id, ipHmac);
        }
        throw new ErrorNegocio(MENSAJE_LOGIN, 401);
      }

      const estado: EstadoSesion = fila.debe_cambiar_contrasena
        ? 'cambiar_contrasena'
        : await estadoTrasContrasena(db, fila.id, fila.requiere_mfa);
      const rol = fila.rol as RolUsuario;
      const huella = huellaCredencial(fila.hash_contrasena, fila.activo);
      const datos = { usuarioId: fila.id, rol, empresaId: fila.empresa_id, estado, huella };
      const token = await crearSesion(redis, datos, relojMs);
      let nombre: string;
      try {
        await confirmarCredencial(reply, token, huella, async () => {
          const actual = await filaLogin(db, usuario);
          return actual ? { hash: actual.hash_contrasena, activo: actual.activo } : null;
        }, MENSAJE_LOGIN);
        nombre = await conContexto(db, contextoDeSesion(datos), async (trx) => {
          if (estado === 'completa') await registrarSesionBitacora(trx, datos, 'Inició sesión', req.id, ipHmac);
          return nombreDeUsuario(trx, fila.id);
        });
      } catch (e) {
        await cerrarSesion(redis, token);
        throw e;
      }
      fijarCookieSesion(reply, token);
      return respuestaDe(estado, { id: fila.id, usuario: nombre, rol, empresaId: fila.empresa_id });
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/auth/totp',
    capacidad: ['falta_totp'],
    cuerpo: cuerpoCodigo,
    respuesta: respuestaSesion,
    manejar: async (req, trx) => {
      const s = req.sesion as Sesion;
      await exigirCodigo(trx as Transaction<BD>, s.usuarioId, req.body.codigoTotp);
      const usuario = await nombreDeUsuario(trx as Transaction<BD>, s.usuarioId);
      return { usuario };
    },
    despues: async (req, resultado, reply) => {
      const s = req.sesion as Sesion;
      await avanzar(req, reply, { estado: 'completa' });
      // La bitácora va después de rotar: un inicio rechazado por la huella no deja fila.
      await conContexto(db, contextoDeSesion(s), (trx) => registrarSesionBitacora(trx, s, 'Inició sesión', req.id, hmac(req.ip)));
      return respuestaDe('completa', { id: s.usuarioId, usuario: (resultado as { usuario: string }).usuario, rol: s.rol, empresaId: s.empresaId });
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/auth/totp/inscribir',
    capacidad: ['inscribir_totp', 'completa'],
    cuerpo: cuerpoCodigoOpcional,
    respuesta: respuestaInscripcion,
    manejar: async (req, trx) => {
      const s = req.sesion as Sesion;
      const t = trx as Transaction<BD>;
      // Reemplazar un segundo factor ya activo exige el código vigente.
      if (await tieneTotp(t, s.usuarioId)) {
        if (req.body.codigoTotp === undefined) throw new ErrorNegocio(MENSAJE_CONFIRMAR_TOTP, 400);
        await exigirCodigo(t, s.usuarioId, req.body.codigoTotp);
      }
      const secreto = generarSecreto();
      return { secreto, uri: uriOtpauth(secreto, await nombreDeUsuario(t, s.usuarioId)), previo: await huellaTotp(t, s.usuarioId) };
    },
    despues: async (req, resultado, reply) => {
      const s = req.sesion as Sesion;
      const { secreto, uri, previo } = resultado as InscripcionPendiente & { uri: string };
      // Pendiente en la sesión y cifrado: nunca queda en claro en Redis.
      const pendiente: InscripcionPendiente = { secreto, previo };
      await avanzar(req, reply, { totpPendiente: cifrador.cifrar(JSON.stringify(pendiente), `sesion.totp_pendiente.${s.usuarioId}`) });
      return { secreto, uri };
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/auth/totp/activar',
    capacidad: ['inscribir_totp', 'completa'],
    cuerpo: cuerpoCodigo,
    respuesta: respuestaSesion,
    manejar: async (req, trx) => {
      const s = req.sesion as Sesion;
      const t = trx as Transaction<BD>;
      if (s.totpPendiente === null) throw new ErrorNegocio(MENSAJE_SIN_INSCRIPCION, 400);
      const { secreto, previo } = JSON.parse(cifrador.descifrar(s.totpPendiente, `sesion.totp_pendiente.${s.usuarioId}`)) as InscripcionPendiente;
      // Quien empezó cuando la cuenta no tenía segundo factor (o tenía otro) no reemplaza el que se activó
      // después: si no, bastaría la contraseña y una sesión a medias para quitarle el suyo al dueño. El candado
      // forma las activaciones simultáneas del mismo usuario.
      await sql`select pg_advisory_xact_lock(hashtextextended(${`totp.${s.usuarioId}`}, 0))`.execute(t);
      if ((await huellaTotp(t, s.usuarioId)) !== previo) throw new ErrorNegocio(MENSAJE_TOTP_CAMBIO, 409);
      // Se guarda y se verifica en la misma transacción: con un código incorrecto todo se revierte.
      await guardarSecreto(t, cifrador, s.usuarioId, secreto);
      await exigirCodigo(t, s.usuarioId, req.body.codigoTotp);
      await registrarSesionBitacora(t, s, 'Activó el segundo factor', req.id, hmac(req.ip));
      return { usuario: await nombreDeUsuario(t, s.usuarioId) };
    },
    despues: async (req, resultado, reply) => {
      const s = req.sesion as Sesion;
      const estado: EstadoSesion = s.estado === 'inscribir_totp' ? 'completa' : s.estado;
      await purgarOtras(req, s);
      await avanzar(req, reply, { estado, totpPendiente: null });
      return respuestaDe(estado, { id: s.usuarioId, usuario: (resultado as { usuario: string }).usuario, rol: s.rol, empresaId: s.empresaId });
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/auth/contrasena',
    capacidad: ['cambiar_contrasena', 'completa'],
    cuerpo: cuerpoContrasena,
    respuesta: respuestaSesion,
    manejar: async (req, trx) => {
      const s = req.sesion as Sesion;
      const t = trx as Transaction<BD>;
      const { contrasenaActual, contrasenaNueva } = req.body;
      const { rows } = await sql<{ usuario: string; hash_contrasena: string; requiere_mfa: boolean; activo: boolean }>`
        select u.usuario::text as usuario, c.hash_contrasena, u.requiere_mfa, c.activo
          from utoh.usuarios u cross join utoh.credencial_propia() c where u.id = ${s.usuarioId}::uuid`.execute(t);
      const fila = rows[0];
      if (!fila) throw new ErrorNegocio(MENSAJE_SIN_SESION, 401);

      // Como en la entrada, la plaza se reserva antes de Argon2.
      const reglas = [{ clave: `cuenta_contrasena:${s.usuarioId}` }];
      const espera = await limitador.reservar(reglas);
      if (espera > 0) throw demasiadas(MENSAJE_BLOQUEO, espera);
      const actual = await evaluarReservado(limitador, reglas, () => verificarContrasena(fila.hash_contrasena, contrasenaActual), [reglas[0]!.clave]);
      if (!actual.ok) throw new ErrorNegocio(MENSAJE_CONTRASENA_ACTUAL, 400);
      const mensaje = validarContrasenaNueva(contrasenaNueva, fila.usuario);
      if (mensaje !== null) throw new ErrorNegocio(mensaje, 400);
      if (contrasenaNueva.normalize('NFKC') === contrasenaActual.normalize('NFKC')) throw new ErrorNegocio(MENSAJE_CONTRASENA_IGUAL, 400);

      // Primero la base (se confirma al salir de esta función), después Redis (en despues).
      const nuevoHash = await hashContrasena(contrasenaNueva);
      await sql`update utoh.usuarios set hash_contrasena = ${nuevoHash}, debe_cambiar_contrasena = false where id = ${s.usuarioId}::uuid`.execute(t);
      await registrarSesionBitacora(t, s, 'Cambió su contraseña', req.id, hmac(req.ip));
      const estado = s.estado === 'completa' ? 'completa' : await estadoTrasContrasena(t, s.usuarioId, fila.requiere_mfa);
      return { usuario: fila.usuario, estado, huella: huellaCredencial(nuevoHash, fila.activo) };
    },
    despues: async (req, resultado, reply) => {
      const s = req.sesion as Sesion;
      const r = resultado as { usuario: string; estado: EstadoSesion; huella: string };
      // La base ya tiene la contraseña nueva: se cierran las demás sesiones (la propia sigue
      // hasta rotarla) y luego se rota esta con la huella nueva.
      await purgarOtras(req, s);
      await avanzar(req, reply, { estado: r.estado, huella: r.huella });
      return respuestaDe(r.estado, { id: s.usuarioId, usuario: r.usuario, rol: s.rol, empresaId: s.empresaId });
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/auth/confirmar',
    capacidad: 'sesion',
    cuerpo: cuerpoCodigo,
    respuesta: respuestaConfirmar,
    manejar: async (req, trx) => {
      await exigirCodigo(trx as Transaction<BD>, (req.sesion as Sesion).usuarioId, req.body.codigoTotp);
      return null;
    },
    despues: async (req, _resultado, reply) => {
      const ahora = relojMs();
      const hasta = ahora + VENTANA_CONFIRMACION_MS;
      await avanzar(req, reply, { confirmadoMfaHasta: hasta, confirmadoMfaEn: ahora });
      return { confirmadoMfaHasta: hasta };
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/auth/salir',
    capacidad: ['falta_totp', 'inscribir_totp', 'cambiar_contrasena', 'completa'],
    respuesta: respuestaOk,
    manejar: () => Promise.resolve(null),
    despues: async (req, _resultado, reply) => {
      const s = req.sesion as Sesion;
      // Primero se cierra la sesión en Redis y después se deja la bitácora.
      await cerrarSesion(redis, req.tokenSesion as string);
      borrarCookieSesion(reply);
      if (s.estado === 'completa') {
        await conContexto(db, contextoDeSesion(s), (trx) => registrarSesionBitacora(trx, s, 'Cerró sesión', req.id, hmac(req.ip)));
      }
      return { ok: true };
    },
  });

  ruta(app, {
    metodo: 'GET',
    url: '/auth/yo',
    capacidad: ['falta_totp', 'inscribir_totp', 'cambiar_contrasena', 'completa'],
    respuesta: respuestaYo,
    manejar: async (req, trx) => {
      const s = req.sesion as Sesion;
      const usuario = await nombreDeUsuario(trx as Transaction<BD>, s.usuarioId);
      return { ...respuestaDe(s.estado, { id: s.usuarioId, usuario, rol: s.rol, empresaId: s.empresaId }), confirmadoMfaHasta: s.confirmadoMfaHasta };
    },
  });
}
