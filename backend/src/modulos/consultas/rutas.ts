import type { FastifyInstance } from 'fastify';
import type { Transaction } from 'kysely';
import { z } from 'zod';
import type { Sesion } from '../../auth/sesiones.js';
import type { Apartado, BD } from '../../db/tipos.js';
import { ErrorNegocio } from '../../http/errores.js';
import { ruta, type ApartadoRuta } from '../../http/ruta.js';
import { can } from '../../politicas/can.js';
import {
  consultaBitacora,
  consultaHistorial,
  paramsExportar,
  paramsHistorial,
  respuestaBitacora,
  respuestaHistorial,
  type TipoExportacion,
} from './esquemas.js';
import { construirLibro, TIPO_MIME_XLSX, type Hoja } from './excel.js';
import { hojasDeExportacion, historialEmpresa, listarMovimientos, MENSAJE_SIN_PERMISO, nombreArchivo, registrarExportacion } from './servicio.js';

const APARTADO_DE_ROL = new Map<string, Apartado>([['admin1', '1'], ['admin2', '2'], ['admin3', '3']]);

/** Apartado que exige can('export') para cada tipo; los tipos sin apartado lo resuelve tipoPermitido. */
function apartadoDeTipo(tipo: TipoExportacion): ApartadoRuta | null {
  if (tipo === 'cuotas') return '1';
  if (tipo === 'importaciones-1') return '1';
  if (tipo === 'importaciones-2') return '2';
  if (tipo === 'importaciones-3') return '3';
  return null;
}

export function registrarRutasConsultas(app: FastifyInstance): void {
  // Historial de una empresa (js/views/history.js): la propia empresa o el personal. Lo que ve cada
  // admin lo limita la seguridad por fila de la bitácora (solo su apartado).
  ruta(app, {
    metodo: 'GET',
    url: '/historial/empresas/:id',
    capacidad: 'sesion',
    params: paramsHistorial,
    consulta: consultaHistorial,
    respuesta: respuestaHistorial,
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      const permitido = s.rol === 'empresa'
        ? s.empresaId === req.params.id
        : can({ rol: s.rol }, 'viewModule', APARTADO_DE_ROL.get(s.rol) ?? null);
      if (!permitido) throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
      return historialEmpresa(trx as Transaction<BD>, req.params.id, req.query);
    },
  });

  ruta(app, {
    metodo: 'GET',
    url: '/bitacora',
    capacidad: 'viewAudit',
    apartado: (req) => (req.query as { apartado?: ApartadoRuta } | undefined)?.apartado ?? null,
    consulta: consultaBitacora,
    respuesta: respuestaBitacora,
    manejar: (req, trx) => listarMovimientos(trx as Transaction<BD>, req.query),
  });

  // Respuesta binaria (.xlsx): despues devuelve el Buffer y fija los encabezados; el esquema solo
  // comprueba que sea un Buffer y OpenAPI la documenta como archivo.
  ruta(app, {
    metodo: 'GET',
    url: '/exportar/:tipo',
    capacidad: 'export',
    apartado: (req) => apartadoDeTipo((req.params as { tipo: TipoExportacion }).tipo),
    params: paramsExportar,
    respuesta: z.instanceof(Buffer),
    binaria: TIPO_MIME_XLSX,
    // La transacción solo lee las hojas y deja su fila de bitácora; el libro se arma ya confirmada
    // (en despues) para no tener la conexión ocupada mientras exceljs comprime.
    manejar: async (req, trx) => {
      const s = req.sesion as Sesion;
      const t = trx as Transaction<BD>;
      const { tipo } = req.params;
      const hojas = await hojasDeExportacion(t, app.deps.cifrador, { rol: s.rol, empresaId: s.empresaId }, tipo, req.log);
      await registrarExportacion(t, { usuarioId: s.usuarioId, empresaId: s.empresaId }, apartadoDeTipo(tipo), tipo, req.id);
      return hojas;
    },
    despues: async (req, resultado, reply) => {
      const ahora = app.deps.reloj ? app.deps.reloj() : new Date();
      const libro = await construirLibro(resultado as Hoja[]);
      reply
        .header('content-type', TIPO_MIME_XLSX)
        // Nombre solo ASCII: no hay nada que escapar ni inyectar en el encabezado.
        .header('content-disposition', `attachment; filename="${nombreArchivo(req.params.tipo, ahora)}"`)
        .header('cache-control', 'no-store');
      return libro;
    },
  });
}
