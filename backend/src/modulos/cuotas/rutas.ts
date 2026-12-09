import type { FastifyInstance } from 'fastify';
import type { Transaction } from 'kysely';
import type { Sesion } from '../../auth/sesiones.js';
import type { BD } from '../../db/tipos.js';
import { ruta, type ApartadoRuta } from '../../http/ruta.js';
import {
  consultaAsignaciones,
  consultaCuotas,
  cuerpoAsignacion,
  cuerpoCambioCuota,
  cuerpoCuota,
  paramsCuota,
  respuestaAsignacion,
  respuestaCuota,
  respuestaListaAsignaciones,
  respuestaListaCuotas,
} from './esquemas.js';
import { cambiarCuota, crearAsignacion, crearCuota, listarAsignaciones, listarCuotas } from './servicio.js';

export function registrarRutasCuotas(app: FastifyInstance): void {
  const actor = (s: Sesion): { usuarioId: string; empresaId: string | null } => ({ usuarioId: s.usuarioId, empresaId: s.empresaId });

  // Las lecturas piden solo sesión: lo que cada rol ve lo decide la seguridad por fila (admin2 y
  // admin3 reciben lista vacía de cuotas; cada admin ve las asignaciones de su apartado). La
  // empresa ve solo lo suyo, mande lo que mande en ?empresa.
  ruta(app, {
    metodo: 'GET',
    url: '/cuotas',
    capacidad: 'sesion',
    consulta: consultaCuotas,
    respuesta: respuestaListaCuotas,
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      const filtro = s.rol === 'empresa' ? { ...req.query, empresa: s.empresaId ?? undefined } : req.query;
      return listarCuotas(trx as Transaction<BD>, filtro);
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/cuotas',
    capacidad: 'editQuotas',
    apartado: () => '1',
    cuerpo: cuerpoCuota,
    respuesta: respuestaCuota,
    manejar: async (req, trx, reply) => {
      const cuota = await crearCuota(trx as Transaction<BD>, actor(req.sesion as Sesion), req.body, req.id);
      reply.code(201);
      return cuota;
    },
  });

  ruta(app, {
    metodo: 'PATCH',
    url: '/cuotas/:id',
    capacidad: 'editQuotas',
    apartado: () => '1',
    params: paramsCuota,
    cuerpo: cuerpoCambioCuota,
    respuesta: respuestaCuota,
    manejar: (req, trx) => cambiarCuota(trx as Transaction<BD>, actor(req.sesion as Sesion), req.params.id, req.body, req.id),
  });

  ruta(app, {
    metodo: 'GET',
    url: '/asignaciones',
    capacidad: 'sesion',
    consulta: consultaAsignaciones,
    respuesta: respuestaListaAsignaciones,
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      const filtro = s.rol === 'empresa' ? { ...req.query, empresa: s.empresaId ?? undefined } : req.query;
      return listarAsignaciones(trx as Transaction<BD>, filtro);
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/asignaciones',
    capacidad: 'editQuotas',
    // El apartado sale del cuerpo ya validado: cada admin solo asigna en el suyo.
    apartado: (req) => (req.body as { apartado?: ApartadoRuta } | undefined)?.apartado ?? null,
    cuerpo: cuerpoAsignacion,
    respuesta: respuestaAsignacion,
    manejar: async (req, trx, reply) => {
      const asignacion = await crearAsignacion(trx as Transaction<BD>, actor(req.sesion as Sesion), req.body, req.id);
      reply.code(201);
      return asignacion;
    },
  });
}
