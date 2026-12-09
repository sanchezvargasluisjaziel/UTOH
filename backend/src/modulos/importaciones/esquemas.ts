import { z } from 'zod';
import { cuerpoCodigoOpcional } from '../../auth/esquemas.js';
import { esquemaAnulacion, esquemaResolucion } from '../../firma/lectura.js';

// Las reglas de contenido (mensajes del frontend) las aplica el servicio; aquí solo se acota el
// tamaño y el tipo de lo que llega. Un campo de más es 400.
const texto = (max: number) => z.string().max(max).refine((t) => !t.includes('\0'));
// El frontend hace Number(...) del campo: una cadena numérica vale, otra da "Capture una cantidad numérica.".
const numero = z.union([z.number(), z.string().max(40)]);

export const cuerpoSolicitud = z.strictObject({
  apartado: z.enum(['1', '2', '3']),
  sustanciaId: z.uuid(),
  // Si falta se toma la fracción de la sustancia.
  fraccion: texto(40).nullish(),
  cantidad: numero,
  fechaOrden: texto(40),
  fechaLlegada: texto(40).nullish(),
  // Solo apartado 3: en los otros se ignoran.
  descripcion: texto(1000).nullish(),
  estadoEquipo: texto(40).nullish(),
  tipoArticulo: texto(40).nullish(),
  marca: texto(500).nullish(),
  origen: texto(500).nullish(),
  gasSustanciaId: z.uuid().nullish(),
  gasTexto: texto(500).nullish(),
  cargaGasKg: numero.nullish(),
});

export const paramsImportacion = z.object({ id: z.uuid() });

export const cuerpoResolver = z.strictObject({
  decision: texto(20),
  motivo: texto(2000),
  codigoTotp: cuerpoCodigoOpcional.shape.codigoTotp,
});

export const cuerpoAnular = z.strictObject({
  motivo: texto(2000),
  codigoTotp: cuerpoCodigoOpcional.shape.codigoTotp,
});

export const consultaImportaciones = z.object({
  apartado: z.enum(['1', '2', '3']).optional(),
  anio: z.coerce.number().int().min(2000).max(2100).optional(),
  estado: z.enum(['pendiente', 'aprobada', 'rechazada', 'cancelada', 'anulada']).optional(),
  empresa: z.uuid().optional(),
  limite: z.coerce.number().int().min(1).max(200).default(100),
  desplazamiento: z.coerce.number().int().min(0).default(0),
});

export const respuestaImportacion = z.object({
  id: z.string(),
  folioSolicitud: z.string(),
  folioUtoh: z.string().nullable(),
  codigoAutorizacion: z.string().nullable(),
  empresaId: z.string(),
  empresaNombre: z.string(),
  apartado: z.enum(['1', '2', '3']),
  sustanciaId: z.string(),
  sustanciaNombre: z.string(),
  fraccion: z.string(),
  cantidad: z.number(),
  fechaOrden: z.string(),
  fechaLlegada: z.string().nullable(),
  anioFiscal: z.number(),
  descripcion: z.string().nullable(),
  estadoEquipo: z.enum(['nuevo', 'usado']).nullable(),
  tipoArticulo: z.enum(['equipo', 'parte']).nullable(),
  marca: z.string().nullable(),
  origen: z.string().nullable(),
  gasSustanciaId: z.string().nullable(),
  gasTexto: z.string().nullable(),
  cargaGasKg: z.number().nullable(),
  pcgAplicado: z.number().nullable(),
  tco2: z.number().nullable(),
  vigencia: z.string().nullable(),
  estado: z.enum(['pendiente', 'aprobada', 'rechazada', 'cancelada', 'anulada']),
  creadaEn: z.string(),
  resueltaEn: z.string().nullable(),
  resueltaPor: z.string().nullable(),
  anuladaEn: z.string().nullable(),
  anuladaPor: z.string().nullable(),
  motivoAnulacion: z.string().nullable(),
  // La firma de aprobar o rechazar y la de anular (null si no hay): quién firmó y con qué código.
  resolucion: esquemaResolucion.nullable(),
  anulacion: esquemaAnulacion.nullable(),
});

export const respuestaListaImportaciones = z.array(respuestaImportacion);

export const respuestaResolucion = respuestaImportacion.extend({ codigoCorto: z.string() });

export type CuerpoSolicitud = z.infer<typeof cuerpoSolicitud>;
export type RespuestaImportacion = z.infer<typeof respuestaImportacion>;
