import { z } from 'zod';
import { cuerpoCodigoOpcional } from '../../auth/esquemas.js';
import { esquemaAnulacion, esquemaResolucion } from '../../firma/lectura.js';
import { esquemaRevision, revisionVista } from '../revision.js';
import { MEDIOS_TRANSPORTE, TIPOS_ENVASE, TIPOS_SUSTANCIA } from './formulario.js';

// Las reglas de contenido (mensajes del frontend) las aplica el servicio; aquí solo se acota el
// tamaño y el tipo de lo que llega. Un campo de más es 400.
const texto = (max: number) => z.string().max(max).refine((t) => !t.includes('\0'));
// El frontend hace Number(...) del campo: una cadena numérica vale, otra da "Capture una cantidad numérica.".
const numero = z.union([z.number(), z.string().max(40)]);

// Formulario oficial: todo opcional y holgado para que un dato vacío o largo llegue al servicio y salga con
// su mensaje ("Falta: …", "… no es válido."). Un campo de más sigue siendo 400.
const campo = texto(1000).nullish();
const formularioSolicitud = z.strictObject({
  personaAutorizada: campo,
  dniAutorizada: campo,
  sustancia: z.strictObject({
    tipo: campo, codigoAshrae: campo, nombreQuimico: campo, nombreComercial: campo, tipoUso: campo, fabricante: campo, paisFabricacion: campo,
  }).nullish(),
  envases: z.array(z.strictObject({ tipo: campo, descripcion: campo, cantidad: numero.nullish(), pesoKg: numero.nullish() })).max(100).nullish(),
  paisProcedencia: campo,
  proveedor: z.strictObject({ nombre: campo, direccion: campo, correo: campo, factura: campo }).nullish(),
  transporte: z.strictObject({ medio: campo, puertoEmbarque: campo }).nullish(),
  ingreso: z.strictObject({
    aduanaIngreso: campo, aduanaAforo: campo, almacenFiscal: campo, agenciaAduanera: campo, transitoInterno: z.boolean().nullish(), destinoFinal: campo,
  }).nullish(),
});

export const cuerpoSolicitud = z.strictObject({
  apartado: z.enum(['1', '2', '3']),
  sustanciaId: z.uuid(),
  // Se acepta por compatibilidad con el frontend, pero se ignora: la fracción es la de la sustancia.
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
  // Obligatorio: si falta, el servicio responde con el primer dato que falta.
  formulario: formularioSolicitud.nullish(),
});

export const paramsImportacion = z.object({ id: z.uuid() });
export const paramsAdjunto = z.object({ id: z.uuid(), adjuntoId: z.uuid() });

const TIPOS_ADJUNTO = ['factura', 'ficha', 'taller', 'contrato', 'poder', 'otro'] as const;
export const consultaAdjunto = z.object({ tipo: z.enum(TIPOS_ADJUNTO), nombre: z.string().max(1000) });

export const cuerpoResolver = z.strictObject({
  decision: texto(20),
  motivo: texto(2000),
  revisionVista,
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

export const respuestaAdjunto = z.object({
  id: z.string(),
  tipo: z.enum(TIPOS_ADJUNTO),
  nombre: z.string(),
  mime: z.string(),
  tamano: z.number(),
  creadoEn: z.string(),
});

const respuestaFormulario = z.object({
  // Null para quien no ve los datos sensibles de la empresa.
  personaAutorizada: z.string().nullable(),
  dniAutorizada: z.string().nullable(),
  sustancia: z.object({
    tipo: z.enum(TIPOS_SUSTANCIA),
    codigoAshrae: z.string(),
    nombreQuimico: z.string(),
    nombreComercial: z.string(),
    tipoUso: z.string(),
    fabricante: z.string(),
    paisFabricacion: z.string(),
  }).nullable(),
  envases: z.array(z.object({ tipo: z.enum(TIPOS_ENVASE), descripcion: z.string().nullable(), cantidad: z.number(), pesoKg: z.number() })).nullable(),
  paisProcedencia: z.string(),
  proveedor: z.object({ nombre: z.string(), direccion: z.string(), correo: z.string(), factura: z.string() }),
  transporte: z.object({ medio: z.enum(MEDIOS_TRANSPORTE), puertoEmbarque: z.string() }),
  ingreso: z.object({
    aduanaIngreso: z.string(),
    aduanaAforo: z.string(),
    almacenFiscal: z.string().nullable(),
    agenciaAduanera: z.string(),
    transitoInterno: z.boolean(),
    destinoFinal: z.string().nullable(),
  }),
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
  revision: esquemaRevision.nullable(),
  // Null en las solicitudes anteriores al formulario.
  formulario: respuestaFormulario.nullable(),
  adjuntos: z.array(respuestaAdjunto),
});

export const respuestaListaImportaciones = z.array(respuestaImportacion);

export const respuestaResolucion = respuestaImportacion.extend({ codigoCorto: z.string() });

export type CuerpoSolicitud = z.infer<typeof cuerpoSolicitud>;
export type RespuestaImportacion = z.infer<typeof respuestaImportacion>;
export type RespuestaAdjunto = z.infer<typeof respuestaAdjunto>;
export type TipoAdjunto = (typeof TIPOS_ADJUNTO)[number];
