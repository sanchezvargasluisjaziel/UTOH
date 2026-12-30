import { z } from 'zod';

const TIPOS_BITACORA = [
  'registro', 'solicitud', 'revision', 'resolucion', 'cancelacion', 'vencimiento', 'baja', 'reactivacion',
  'cuota', 'asignacion', 'edicion', 'sesion', 'seguridad', 'general',
] as const;

// 'AAAA-MM-DD' real: el mes y el día deben existir. El año 0000 no existe para la base.
const fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((t) => {
  const d = new Date(`${t}T00:00:00Z`);
  return !t.startsWith('0000') && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(t);
});

const filtrosComunes = {
  tipo: z.enum(TIPOS_BITACORA).optional(),
  desde: fecha.optional(),
  hasta: fecha.optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  // n de la cadena: se devuelven solo las filas con n menor (paginación por llave).
  antesDe: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
};

export const consultaBitacora = z.object({
  ...filtrosComunes,
  apartado: z.enum(['1', '2', '3']).optional(),
  empresa: z.uuid().optional(),
});

export const consultaHistorial = z.object(filtrosComunes);

export const paramsHistorial = z.object({ id: z.uuid() });

export const TIPOS_EXPORTACION = [
  'respaldo', 'empresas', 'solicitudes-registro', 'cuotas', 'importaciones-1', 'importaciones-2', 'importaciones-3', 'usuarios', 'historial',
] as const;
export const paramsExportar = z.object({ tipo: z.enum(TIPOS_EXPORTACION) });

const movimiento = z.object({
  n: z.number(),
  creadaEn: z.string(),
  usuario: z.string().nullable(),
  empresaId: z.string().nullable(),
  empresaNombre: z.string().nullable(),
  apartado: z.enum(['1', '2', '3']).nullable(),
  tipo: z.enum(TIPOS_BITACORA),
  accion: z.string(),
});

export const respuestaBitacora = z.object({
  movimientos: z.array(movimiento),
  // n de la última fila devuelta si puede haber más; úsalo como antesDe de la página siguiente.
  siguiente: z.number().nullable(),
});

const firma = z.object({
  folio: z.string().nullable(),
  tipo: z.enum(['Registro', 'Importación', 'Empresa']),
  decision: z.enum(['aprobada', 'rechazada', 'anulada', 'baja', 'reactivacion']),
  creadaEn: z.string(),
  codigoCorto: z.string(),
  motivo: z.string(),
});

export const respuestaHistorial = respuestaBitacora.extend({ firmas: z.array(firma) });

export type ConsultaBitacora = z.infer<typeof consultaBitacora>;
export type TipoExportacion = (typeof TIPOS_EXPORTACION)[number];
export type RespuestaBitacora = z.infer<typeof respuestaBitacora>;
export type RespuestaHistorial = z.infer<typeof respuestaHistorial>;
