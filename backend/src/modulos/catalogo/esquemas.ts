import { z } from 'zod';
import { cuerpoCodigoOpcional } from '../../auth/esquemas.js';
import { texto } from '../../http/texto.js';

// Las reglas de contenido (mensajes del frontend) las aplica el servicio; aquí solo se acota el
// tamaño y el tipo de lo que llega. Un campo de más es 400.
// validateSubstanceData pide un número de verdad; una cadena da su mensaje de "factor", no el genérico.
const factor = z.union([z.number(), z.string().max(40)]).nullish();

export const cuerpoSustancia = z.strictObject({
  nombre: texto(1000),
  fraccion: texto(1000),
  apartado: texto(10),
  pcg: factor,
  refrigerante: texto(1000).nullish(),
});

export const cuerpoCambioSustancia = z.strictObject({
  nombre: texto(1000).optional(),
  fraccion: texto(1000).optional(),
  apartado: texto(10).optional(),
  pcg: factor,
  refrigerante: texto(1000).nullish(),
});

export const paramsSustancia = z.object({ id: z.uuid() });

// Confirmar el PCG no lleva datos: solo el código del segundo factor (opcional dentro de la ventana).
export const cuerpoConfirmarPcg = cuerpoCodigoOpcional;

export const consultaSustancias = z.object({
  apartado: z.enum(['1', '2', '3']).optional(),
  activas: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  limite: z.coerce.number().int().min(1).max(1000).default(1000),
  desplazamiento: z.coerce.number().int().min(0).default(0),
});

export const respuestaSustancia = z.object({
  id: z.string(),
  apartado: z.enum(['1', '2', '3']),
  fraccion: z.string(),
  nombre: z.string(),
  pcg: z.number().nullable(),
  pcgConfirmado: z.boolean(),
  pcgNota: z.string().nullable(),
  refrigerante: z.string().nullable(),
  tipo: z.enum(['equipo', 'parte']).nullable(),
  activo: z.boolean(),
});

export const respuestaListaSustancias = z.array(respuestaSustancia);

// El año llega como número; cualquier otra cosa recibe 'Capture un año válido.' del servicio.
export const cuerpoAnio = z.strictObject({ anio: z.unknown() });

export const respuestaAnio = z.object({ anio: z.number() });
export const respuestaListaAnios = z.array(respuestaAnio);

export type CuerpoSustancia = z.infer<typeof cuerpoSustancia>;
export type CuerpoCambioSustancia = z.infer<typeof cuerpoCambioSustancia>;
export type RespuestaSustancia = z.infer<typeof respuestaSustancia>;
