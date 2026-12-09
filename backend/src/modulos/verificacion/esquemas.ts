import { z } from 'zod';

// Forma de codigo_corto (también la comprueba la base): FD- y cuatro grupos de cuatro hex en mayúsculas.
export const paramsVerificacion = z.object({ codigo: z.string().regex(/^FD-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/) });

// Solo lo que muestra el comprobante público. Nada de RTN, correo, representante, teléfono, dirección ni
// identificadores de usuario; z.object (no estricto) quita cualquier campo de más.
const comprobante = z.object({
  folio: z.string().nullable(),
  /** Folio de la solicitud: el que cubre la firma (puede diferir del folio UTOH). */
  folioSolicitud: z.string().nullable(),
  empresa: z.string().nullable(),
  apartado: z.enum(['1', '2', '3']),
  sustancia: z.string(),
  fraccion: z.string(),
  cantidad: z.number(),
  tco2: z.number().nullable(),
  fechaOrden: z.string(),
  anioFiscal: z.number(),
  descripcion: z.string().nullable(),
  decision: z.string(),
  estadoActual: z.string(),
});

export const respuestaVerificacion = z.object({
  codigoCorto: z.string(),
  contrato: z.union([z.literal(1), z.literal(2)]),
  importada: z.boolean(),
  firmado: z.record(z.string(), z.unknown()).nullable(),
  firma: z.string().nullable(),
  idLlave: z.string().nullable(),
  fechaOriginal: z.string().nullable(),
  comprobante: comprobante.nullable(),
});

export const respuestaLlavePublica = z.object({ pem: z.string(), idLlave: z.string() });

export type RespuestaVerificacion = z.infer<typeof respuestaVerificacion>;
