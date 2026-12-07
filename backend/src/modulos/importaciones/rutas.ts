import type { FastifyInstance } from 'fastify';
import type { Transaction } from 'kysely';
import type { Sesion } from '../../auth/sesiones.js';
import type { BD } from '../../db/tipos.js';
import { ErrorNegocio } from '../../http/errores.js';
import { MENSAJE_SIN_PERMISO, ruta, type ApartadoRuta } from '../../http/ruta.js';
import { can } from '../../politicas/can.js';
import {
  consultaImportaciones,
  cuerpoAnular,
  cuerpoResolver,
  cuerpoSolicitud,
  paramsImportacion,
  respuestaImportacion,
  respuestaListaImportaciones,
  respuestaResolucion,
} from './esquemas.js';
import {
  anularImportacion,
  bloquearAnulacion,
  bloquearResolucion,
  cancelarImportacion,
  listarImportaciones,
  resolverImportacion,
  solicitarImportacion,
} from './servicio.js';

export function registrarRutasImportaciones(app: FastifyInstance): void {
  const { firmador } = app.deps;
  const actor = (s: Sesion): { usuarioId: string; empresaId: string | null } => ({ usuarioId: s.usuarioId, empresaId: s.empresaId });

  ruta(app, {
    metodo: 'GET',
    url: '/importaciones',
    capacidad: 'sesion',
    consulta: consultaImportaciones,
    respuesta: respuestaListaImportaciones,
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      const apartado: ApartadoRuta | null = req.query.apartado ?? null;
      // La empresa ve solo las suyas, mande lo que mande en ?empresa: el filtro se fija a su
      // empresa y la seguridad por fila lo respalda. El personal necesita viewModule o
      // viewRequests con el apartado del filtro (un admin no pide otro apartado que el suyo).
      if (s.rol !== 'empresa' && !can({ rol: s.rol }, 'viewModule', apartado) && !can({ rol: s.rol }, 'viewRequests', apartado)) {
        throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
      }
      const filtro = s.rol === 'empresa' ? { ...req.query, empresa: s.empresaId ?? undefined } : req.query;
      return listarImportaciones(trx as Transaction<BD>, filtro);
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/importaciones',
    capacidad: 'requestImport',
    apartado: (req) => (req.body as { apartado?: ApartadoRuta } | undefined)?.apartado ?? null,
    cuerpo: cuerpoSolicitud,
    respuesta: respuestaImportacion,
    manejar: async (req, trx, reply) => {
      const s = req.sesion as Sesion;
      const importacion = await solicitarImportacion(trx as Transaction<BD>, actor(s), s.rol, req.body, req.id);
      reply.code(201);
      return importacion;
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/importaciones/:id/cancelar',
    capacidad: 'sesion',
    params: paramsImportacion,
    respuesta: respuestaImportacion,
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      return cancelarImportacion(trx as Transaction<BD>, actor(s), s.rol, req.params.id, req.id);
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/importaciones/:id/resolver',
    // Solo el jefe tiene decide; el permiso no depende del apartado.
    capacidad: 'decide',
    apartado: () => null,
    confirmacionTotp: true,
    params: paramsImportacion,
    cuerpo: cuerpoResolver,
    respuesta: respuestaResolucion,
    bloquear: (req, trx) => bloquearResolucion(trx, req.params.id, req.body.decision, req.body.motivo),
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      return resolverImportacion(trx as Transaction<BD>, firmador, {
        id: req.params.id,
        decision: req.body.decision,
        motivo: req.body.motivo,
        usuarioId: s.usuarioId,
        idPeticion: req.id,
        confirmadoMfaEn: req.confirmadoMfaEn as Date,
      });
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/importaciones/:id/anular',
    // Solo el jefe tiene annul; el permiso no depende del apartado.
    capacidad: 'annul',
    apartado: () => null,
    confirmacionTotp: true,
    params: paramsImportacion,
    cuerpo: cuerpoAnular,
    respuesta: respuestaResolucion,
    bloquear: (req, trx) => bloquearAnulacion(trx, req.params.id, req.body.motivo),
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      return anularImportacion(trx as Transaction<BD>, firmador, {
        id: req.params.id,
        motivo: req.body.motivo,
        usuarioId: s.usuarioId,
        idPeticion: req.id,
        confirmadoMfaEn: req.confirmadoMfaEn as Date,
      });
    },
  });
}
