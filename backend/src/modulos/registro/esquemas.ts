import { z } from 'zod';
import { cuerpoCodigoOpcional } from '../../auth/esquemas.js';
import { esquemaResolucion } from '../../firma/lectura.js';
import { esquemaRevision, revisionVista } from '../revision.js';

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

// Al registrar de nuevo una empresa que ya existía no se devuelve su usuario: la respuesta lleva
// usuario null y un mensaje; la cuenta no cambia hasta que el jefe apruebe.
export const respuestaRegistro = z.object({
  folios: z.array(z.string()),
  usuario: z.string().nullable(),
  mensaje: z.string().optional(),
});

export const cuerpoApartado = z.strictObject({ apartado: texto(10) });

export const paramsSolicitud = z.object({ id: z.uuid() });

export const cuerpoResolver = z.strictObject({
  decision: texto(20),
  motivo: texto(2000),
  revisionVista,
  codigoTotp: cuerpoCodigoOpcional.shape.codigoTotp,
});

export const consultaSolicitudes = z.object({
  apartado: z.enum(['1', '2', '3']).optional(),
  estado: z.enum(['pendiente', 'aprobada', 'rechazada', 'vencida', 'cancelada']).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(100),
  desplazamiento: z.coerce.number().int().min(0).default(0),
});

// Datos de una empresa frente a lo propuesto. Representante, teléfono y dirección solo los descifra
// el jefe (como en empresas); nunca sale la contraseña propuesta.
export const bloqueEmpresaRegistro = z.object({
  nombre: z.string(),
  correo: z.string().nullable(),
  rtn: z.string(),
  representante: z.string().nullable(),
  telefono: z.string().nullable(),
  direccion: z.string().nullable(),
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
  // true si la solicitud pide registrar de nuevo una empresa que ya existía (sin_registro). Mientras
  // esté pendiente, el jefe ve lo actual (anterior) y lo propuesto; los demás ven null.
  reutiliza: z.boolean(),
  anterior: bloqueEmpresaRegistro.nullable(),
  propuesta: bloqueEmpresaRegistro.nullable(),
  // La firma de aprobar o rechazar (null mientras no se resuelva): quién firmó y con qué código.
  resolucion: esquemaResolucion.nullable(),
  revision: esquemaRevision.nullable(),
});

export const respuestaListaSolicitudes = z.array(respuestaSolicitud);

export const respuestaResolucion = respuestaSolicitud.extend({ codigoCorto: z.string() });

export type CuerpoRegistro = z.infer<typeof cuerpoRegistro>;
export type RespuestaSolicitud = z.infer<typeof respuestaSolicitud>;
