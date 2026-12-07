import { z } from 'zod';

// Las reglas de contenido (mensajes del frontend) las aplica el servicio; aquí solo se acota el
// tamaño y el tipo de lo que llega. Un campo de más es 400.
// El frontend recibe números ya convertidos; aquí una cadena numérica vale y otra da el mensaje de
// "Capture una cuota numérica en toneladas.".
const numero = z.union([z.number(), z.string().max(40)]);

export const cuerpoCuota = z.strictObject({
  empresaId: z.uuid(),
  sustanciaId: z.uuid(),
  anio: z.number().int().min(2000).max(2100),
  limiteTm: numero,
  limiteTco2: numero.nullish(),
});

export const cuerpoCambioCuota = z.strictObject({
  limiteTm: numero,
  limiteTco2: numero.nullish(),
});

export const paramsCuota = z.object({ id: z.uuid() });

export const consultaCuotas = z.object({
  empresa: z.uuid().optional(),
  anio: z.coerce.number().int().min(2000).max(2100).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(100),
  desplazamiento: z.coerce.number().int().min(0).default(0),
});

export const cuerpoAsignacion = z.strictObject({
  empresaId: z.uuid(),
  apartado: z.enum(['1', '2', '3']),
  sustanciaId: z.uuid(),
});

export const consultaAsignaciones = z.object({
  empresa: z.uuid().optional(),
  apartado: z.enum(['1', '2', '3']).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(100),
  desplazamiento: z.coerce.number().int().min(0).default(0),
});

export const respuestaCuota = z.object({
  id: z.string(),
  empresaId: z.string(),
  empresaNombre: z.string(),
  sustanciaId: z.string(),
  sustanciaNombre: z.string(),
  anio: z.number(),
  limiteTm: z.number(),
  limiteTco2: z.number().nullable(),
  activo: z.boolean(),
  saldo: z.object({
    usadoTm: z.number(),
    pendienteTm: z.number(),
    disponibleTm: z.number(),
    usadoTco2: z.number().nullable(),
    pendienteTco2: z.number().nullable(),
    disponibleTco2: z.number().nullable(),
  }),
});

export const respuestaListaCuotas = z.array(respuestaCuota);

export const respuestaAsignacion = z.object({
  id: z.string(),
  empresaId: z.string(),
  empresaNombre: z.string(),
  apartado: z.enum(['2', '3']),
  sustanciaId: z.string(),
  sustanciaNombre: z.string(),
  activo: z.boolean(),
});

export const respuestaListaAsignaciones = z.array(respuestaAsignacion);

export type CuerpoCuota = z.infer<typeof cuerpoCuota>;
export type CuerpoCambioCuota = z.infer<typeof cuerpoCambioCuota>;
export type CuerpoAsignacion = z.infer<typeof cuerpoAsignacion>;
export type RespuestaCuota = z.infer<typeof respuestaCuota>;
export type RespuestaAsignacion = z.infer<typeof respuestaAsignacion>;
