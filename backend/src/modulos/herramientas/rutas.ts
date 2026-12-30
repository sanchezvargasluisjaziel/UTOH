import type { FastifyInstance } from 'fastify';
import type { Transaction } from 'kysely';
import { cerrarSesionesConReintento, type Sesion } from '../../auth/sesiones.js';
import type { BD } from '../../db/tipos.js';
import { ruta } from '../../http/ruta.js';
import { cuerpoRestablecer, paramsUsuario, respuestaOk, respuestaTemporal, respuestaUsuarios, respuestaVerificacion } from './esquemas.js';
import { listarUsuariosRestablecibles, restablecerContrasena, objetivoPermitido, restablecerTotp, verificarCadenas, type Actor } from './servicio.js';

export function registrarRutasHerramientas(app: FastifyInstance): void {
  const { redis } = app.deps;
  const actor = (s: Sesion): Actor => ({ usuarioId: s.usuarioId, empresaId: s.empresaId, rol: s.rol });

  // Solo el ing (techTools).
  ruta(app, {
    metodo: 'POST',
    url: '/herramientas/cadenas/verificar',
    capacidad: 'techTools',
    apartado: () => null,
    respuesta: respuestaVerificacion,
    manejar: (_req, trx) => verificarCadenas(trx as Transaction<BD>),
  });

  // Quién puede restablecer el actor; la matriz la aplica el servicio (403 a quien no es ing ni jefe).
  ruta(app, {
    metodo: 'GET',
    url: '/herramientas/usuarios',
    capacidad: 'sesion',
    respuesta: respuestaUsuarios,
    manejar: (req, trx) => listarUsuariosRestablecibles(trx as Transaction<BD>, actor(req.sesion as Sesion)),
  });

  // Ya confirmada la base: se cierran las sesiones del usuario. Para la contraseña, la huella ya
  // invalida las viejas aunque Redis falle; para el TOTP la huella no cambia, así que la purga se
  // reintenta y, si no se logra, queda 'purga_fallida' en el registro y la respuesta lo dice.
  const cerrarSesiones = async (req: { log: { error: (o: object, m: string) => void } }, usuarioId: string): Promise<boolean> => {
    return cerrarSesionesConReintento(redis, usuarioId, () => {
      req.log.error({ evento: 'purga_fallida', usuarioId }, 'No se pudieron cerrar las sesiones del usuario restablecido');
    });
  };

  // La matriz de §7 depende del rol del objetivo (que solo se conoce con la base): la aplica el
  // servicio, y a quien no es ing ni jefe lo rechaza antes de buscar.
  ruta(app, {
    metodo: 'POST',
    url: '/herramientas/usuarios/:id/restablecer-contrasena',
    capacidad: 'sesion',
    confirmacionTotp: true,
    cuerpo: cuerpoRestablecer,
    params: paramsUsuario,
    // La matriz y el bloqueo del objetivo van antes de gastar el código: un restablecimiento
    // prohibido o a un usuario inexistente nunca quema un código.
    bloquear: async (req, trx) => {
      await objetivoPermitido(trx, actor(req.sesion as Sesion), req.params.id);
    },
    respuesta: respuestaTemporal,
    manejar: (req, trx) => restablecerContrasena(trx as Transaction<BD>, actor(req.sesion as Sesion), req.params.id, req.id),
    despues: async (req, resultado, reply) => {
      reply.header('cache-control', 'no-store');
      const r = resultado as { temporal: string; usuarioId: string };
      await cerrarSesiones(req, r.usuarioId);
      return { temporal: r.temporal };
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/herramientas/usuarios/:id/restablecer-totp',
    capacidad: 'sesion',
    confirmacionTotp: true,
    cuerpo: cuerpoRestablecer,
    params: paramsUsuario,
    // La matriz y el bloqueo del objetivo van antes de gastar el código: un restablecimiento
    // prohibido o a un usuario inexistente nunca quema un código.
    bloquear: async (req, trx) => {
      await objetivoPermitido(trx, actor(req.sesion as Sesion), req.params.id);
    },
    respuesta: respuestaOk,
    manejar: (req, trx) => restablecerTotp(trx as Transaction<BD>, actor(req.sesion as Sesion), req.params.id, req.id),
    despues: async (req, resultado) => {
      return { ok: true, sesionesCerradas: await cerrarSesiones(req, (resultado as { usuarioId: string }).usuarioId) };
    },
  });
}
