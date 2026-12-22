import type { FastifyInstance } from 'fastify';
import type { Transaction } from 'kysely';
import type { Sesion } from '../../auth/sesiones.js';
import type { BD } from '../../db/tipos.js';
import { ruta, type ApartadoRuta } from '../../http/ruta.js';
import { can } from '../../politicas/can.js';
import {
  consultaSustancias,
  cuerpoAnio,
  cuerpoCambioSustancia,
  cuerpoConfirmarPcg,
  cuerpoSustancia,
  paramsSustancia,
  respuestaAnio,
  respuestaListaAnios,
  respuestaListaSustancias,
  respuestaSustancia,
} from './esquemas.js';
import { bloquearParaConfirmarPcg, cambiarSustancia, confirmarPcg, crearAnio, crearSustancia, listarAnios, listarSustancias } from './servicio.js';

const apartadoValido = (v: unknown): ApartadoRuta | null => (v === '1' || v === '2' || v === '3' ? v : null);
const APARTADO_DE_ADMIN: Record<string, ApartadoRuta | undefined> = { admin1: '1', admin2: '2', admin3: '3' };

export function registrarRutasCatalogo(app: FastifyInstance): void {
  const actor = (s: Sesion): { usuarioId: string; empresaId: string | null } => ({ usuarioId: s.usuarioId, empresaId: s.empresaId });

  // El catálogo es común: cualquier sesión completa lo lee.
  ruta(app, {
    metodo: 'GET',
    url: '/sustancias',
    capacidad: 'sesion',
    consulta: consultaSustancias,
    respuesta: respuestaListaSustancias,
    manejar: (req, trx) => listarSustancias(trx as Transaction<BD>, req.query),
  });

  ruta(app, {
    metodo: 'POST',
    url: '/sustancias',
    capacidad: 'editCatalog',
    // Cada admin solo agrega en su apartado; un apartado inválido da null y el servicio responde su mensaje (jefe).
    apartado: (req) => apartadoValido((req.body as { apartado?: unknown } | undefined)?.apartado),
    cuerpo: cuerpoSustancia,
    respuesta: respuestaSustancia,
    manejar: async (req, trx, reply) => {
      const sesion = req.sesion as Sesion;
      // Solo quien confirma el PCG con "Confirmar PCG" (el jefe) lo deja confirmado al capturarlo.
      const s = await crearSustancia(trx as Transaction<BD>, actor(sesion), req.body, can({ rol: sesion.rol }, 'decide'), req.id);
      reply.code(201);
      return s;
    },
  });

  ruta(app, {
    metodo: 'PATCH',
    url: '/sustancias/:id',
    capacidad: 'editCatalog',
    // def.apartado corre sin la base: aquí solo va el apartado nuevo del cuerpo y, si no cambia, el
    // propio del admin (el jefe no depende de él). El apartado ACTUAL de la fila se revisa en
    // manejar, tras el select … for update, con la misma can().
    apartado: (req) => {
      const nuevo = apartadoValido((req.body as { apartado?: unknown } | undefined)?.apartado);
      return nuevo ?? APARTADO_DE_ADMIN[(req.sesion as Sesion).rol] ?? null;
    },
    params: paramsSustancia,
    cuerpo: cuerpoCambioSustancia,
    respuesta: respuestaSustancia,
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      const puede = (apartado: ApartadoRuta): boolean => can({ rol: s.rol }, 'editCatalog', apartado);
      return cambiarSustancia(trx as Transaction<BD>, actor(s), req.params.id, req.body, puede, can({ rol: s.rol }, 'decide'), req.id);
    },
  });

  // Confirmar el PCG que ya tiene una sustancia, sin cambiar el valor: solo el jefe (decide) y con
  // el segundo factor, como las demás acciones que firma el jefe.
  ruta(app, {
    metodo: 'POST',
    url: '/sustancias/:id/confirmar-pcg',
    capacidad: 'decide',
    apartado: () => null,
    confirmacionTotp: true,
    params: paramsSustancia,
    cuerpo: cuerpoConfirmarPcg,
    // Bloquea y revisa la fila antes de gastar el código: inexistente (404), sin PCG o ya
    // confirmada (409) nunca queman un código.
    bloquear: async (req, trx) => {
      await bloquearParaConfirmarPcg(trx, req.params.id);
    },
    respuesta: respuestaSustancia,
    manejar: (req, trx) => confirmarPcg(trx as Transaction<BD>, actor(req.sesion as Sesion), req.params.id, req.id),
  });

  ruta(app, {
    metodo: 'GET',
    url: '/anios',
    capacidad: 'sesion',
    respuesta: respuestaListaAnios,
    manejar: (_req, trx) => listarAnios(trx as Transaction<BD>),
  });

  ruta(app, {
    metodo: 'POST',
    url: '/anios',
    capacidad: 'editYears',
    cuerpo: cuerpoAnio,
    respuesta: respuestaAnio,
    manejar: async (req, trx, reply) => {
      const a = await crearAnio(trx as Transaction<BD>, actor(req.sesion as Sesion), req.body.anio, req.id);
      reply.code(201);
      return a;
    },
  });
}
