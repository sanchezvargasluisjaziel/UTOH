import type { FastifyInstance } from 'fastify';
import type { Transaction } from 'kysely';
import { cerrarSesionesConReintento, type Sesion } from '../../auth/sesiones.js';
import type { BD } from '../../db/tipos.js';
import { ErrorNegocio } from '../../http/errores.js';
import { hmacIp, ipParaLimite } from '../../http/ip.js';
import { MENSAJE_SIN_PERMISO, ruta } from '../../http/ruta.js';
import { can } from '../../politicas/can.js';
import { bloquearRevision, comprobarRevisionVista, cuerpoRevisar } from '../revision.js';
import {
  consultaSolicitudes,
  cuerpoApartado,
  cuerpoRegistro,
  cuerpoResolver,
  paramsSolicitud,
  respuestaListaSolicitudes,
  respuestaRegistro,
  respuestaResolucion,
  respuestaSolicitud,
} from './esquemas.js';
import {
  bloquearResolucion,
  cancelarSolicitud,
  contarRegistroPorIp,
  listarSolicitudes,
  registrarEmpresa,
  resolverSolicitud,
  revisarSolicitud,
  solicitarApartado,
  validarRegistro,
} from './servicio.js';

export function registrarRutasRegistro(app: FastifyInstance): void {
  const { db, redis, cifrador, firmador, config } = app.deps;
  const hmac = (texto: string): string => hmacIp(config.hmacIpSecreto, texto);
  const actor = (s: Sesion): { usuarioId: string; empresaId: string | null } => ({ usuarioId: s.usuarioId, empresaId: s.empresaId });

  ruta(app, {
    metodo: 'POST',
    url: '/registro',
    capacidad: 'publica',
    cuerpo: cuerpoRegistro,
    respuesta: respuestaRegistro,
    manejar: async (req, _trx, reply) => {
      const datos = validarRegistro(req.body);
      const ipHmac = hmac(req.ip);
      // Cuenta todo intento que llega a la base (con éxito o no): los mensajes de repetido
      // confirman si un RTN o un nombre ya existen y no deben poder probarse sin límite. Una IPv6
      // cuenta por su /64.
      await contarRegistroPorIp(redis, hmac(ipParaLimite(req.ip)));
      const resultado = await registrarEmpresa({ db, cifrador }, datos, req.id, ipHmac);
      reply.code(201);
      return resultado;
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/registro/apartados',
    capacidad: 'sesion',
    cuerpo: cuerpoApartado,
    respuesta: respuestaSolicitud,
    manejar: async (req, trx, reply) => {
      const s = req.sesion as Sesion;
      const solicitud = await solicitarApartado(trx as Transaction<BD>, actor(s), s.rol, req.body.apartado, req.id);
      reply.code(201);
      return solicitud;
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/registro/solicitudes/:id/cancelar',
    capacidad: 'sesion',
    params: paramsSolicitud,
    respuesta: respuestaSolicitud,
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      return cancelarSolicitud(trx as Transaction<BD>, actor(s), s.rol, req.params.id, req.id);
    },
  });

  ruta(app, {
    metodo: 'GET',
    url: '/registro/solicitudes',
    capacidad: 'sesion',
    consulta: consultaSolicitudes,
    respuesta: respuestaListaSolicitudes,
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      // La empresa ve las suyas (la seguridad por fila lo garantiza); el personal necesita
      // viewRequests, con el apartado del filtro: un admin no pide otro apartado que el suyo.
      if (s.rol !== 'empresa' && !can({ rol: s.rol }, 'viewRequests', req.query.apartado ?? null)) {
        throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
      }
      return listarSolicitudes(trx as Transaction<BD>, req.query, { rol: s.rol, cifrador, log: req.log });
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/registro/solicitudes/:id/revisar',
    // Los administradores tienen review; que la solicitud sea de su apartado lo decide la base (404 si no).
    capacidad: 'review',
    apartado: () => null,
    confirmacionTotp: true,
    params: paramsSolicitud,
    cuerpo: cuerpoRevisar,
    respuesta: respuestaSolicitud,
    bloquear: (req, trx) => bloquearRevision(trx, 'registro', req.params.id, req.body.dictamen, req.body.motivo),
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      return revisarSolicitud(trx as Transaction<BD>, req.params.id, {
        dictamen: req.body.dictamen,
        motivo: req.body.motivo,
        usuarioId: s.usuarioId,
        idPeticion: req.id,
        confirmadoMfaEn: req.confirmadoMfaEn as Date,
      });
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/registro/solicitudes/:id/resolver',
    // Solo el jefe tiene decide; el permiso no depende del apartado.
    capacidad: 'decide',
    apartado: () => null,
    confirmacionTotp: true,
    params: paramsSolicitud,
    cuerpo: cuerpoResolver,
    respuesta: respuestaResolucion,
    bloquear: async (req, trx) => {
      await bloquearResolucion(trx, req.params.id, req.body.decision, req.body.motivo);
      await comprobarRevisionVista(trx, 'registro', req.params.id, req.body.revisionVista);
    },
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      return resolverSolicitud(trx as Transaction<BD>, firmador, {
        id: req.params.id,
        decision: req.body.decision,
        motivo: req.body.motivo,
        usuarioId: s.usuarioId,
        idPeticion: req.id,
        confirmadoMfaEn: req.confirmadoMfaEn as Date,
      });
    },
    // Ya confirmada la base: si se reemplazó la contraseña de un usuario, se cierran sus sesiones.
    // La huella ya invalida las viejas aunque Redis falle; esto solo libera las claves.
    despues: async (req, resultado) => {
      const { usuarioReemplazado, ...visible } = resultado as { usuarioReemplazado: string | null };
      if (usuarioReemplazado !== null) {
        await cerrarSesionesConReintento(redis, usuarioReemplazado, () => {
          req.log.error({ evento: 'purga_fallida', usuarioId: usuarioReemplazado }, 'No se pudieron cerrar las sesiones del usuario de la empresa');
        });
      }
      return visible;
    },
  });
}
