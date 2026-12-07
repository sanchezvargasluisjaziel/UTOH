import { z } from 'zod';
import { cuerpoCodigoOpcional } from '../../auth/esquemas.js';

// Las reglas de contenido (mensajes del frontend) las aplica el servicio; aquí solo se acota el
// tamaño y el tipo de lo que llega. Un campo de más es 400.
const texto = (max: number) => z.string().max(max).refine((t) => !t.includes('\0'));

export const cuerpoRegistro = z.strictObject({
  nombre: texto(300),
  rtn: texto(40),
  correo: texto(320),
  representante: texto(300),
  telefono: texto(100),
  direccion: texto(500),
  contrasena: z.string().max(256),
  apartados: z.array(z.string().max(10)).max(20),
});

export const respuestaRegistro = z.object({
  folios: z.array(z.string()),
  usuario: z.string(),
});

export const cuerpoApartado = z.strictObject({ apartado: texto(10) });

export const paramsSolicitud = z.object({ id: z.uuid() });

export const cuerpoResolver = z.strictObject({
  decision: texto(20),
  motivo: texto(2000),
  codigoTotp: cuerpoCodigoOpcional.shape.codigoTotp,
});

export const consultaSolicitudes = z.object({
  apartado: z.enum(['1', '2', '3']).optional(),
  estado: z.enum(['pendiente', 'aprobada', 'rechazada', 'vencida', 'cancelada']).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(100),
  desplazamiento: z.coerce.number().int().min(0).default(0),
});

export const respuestaSolicitud = z.object({
  id: z.string(),
  folio: z.string(),
  empresaId: z.string(),
  empresaNombre: z.string(),
  apartado: z.enum(['1', '2', '3']),
  estado: z.enum(['pendiente', 'aprobada', 'rechazada', 'vencida', 'cancelada']),
  creadaEn: z.string(),
  venceEn: z.string(),
  resueltaEn: z.string().nullable(),
  motivo: z.string().nullable(),
});

export const respuestaListaSolicitudes = z.array(respuestaSolicitud);

export const respuestaResolucion = respuestaSolicitud.extend({ codigoCorto: z.string() });

export type CuerpoRegistro = z.infer<typeof cuerpoRegistro>;
export type RespuestaSolicitud = z.infer<typeof respuestaSolicitud>;
