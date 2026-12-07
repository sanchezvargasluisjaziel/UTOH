import { z } from 'zod';
import { cuerpoCodigoOpcional } from '../../auth/esquemas.js';

// Las reglas de contenido (mensajes del frontend) las aplica el servicio; aquí solo se acota el
// tamaño y el tipo de lo que llega. Un campo de más es 400.
const texto = (max: number) => z.string().max(max).refine((t) => !t.includes('\0'));

export const paramsEmpresa = z.object({ id: z.uuid() });

export const consultaEmpresas = z.object({
  estado: z.enum(['pendiente', 'activa', 'sin_registro', 'baja']).optional(),
  limite: z.coerce.number().int().min(1).max(1000).default(500),
  desplazamiento: z.coerce.number().int().min(0).default(0),
});

// Lo que no viene queda como estaba (updateCompany). Una cadena vacía se acepta aquí y la rechaza
// el servicio con el mensaje de validateCompanyData.
export const cuerpoCambioEmpresa = z.strictObject({
  nombre: texto(300).optional(),
  rtn: texto(40).optional(),
  correo: texto(320).optional(),
  representante: texto(300).optional(),
  telefono: texto(100).optional(),
  direccion: texto(500).optional(),
});

export const respuestaEmpresa = z.object({
  id: z.string(),
  nombre: z.string(),
  rtn: z.string(),
  correo: z.string().nullable(),
  estado: z.enum(['pendiente', 'activa', 'sin_registro', 'baja']),
  activo: z.boolean(),
  bajaMotivo: z.string().nullable(),
  bajaEn: z.string().nullable(),
  creadaEn: z.string(),
  // Descifrados solo para la propia empresa y el jefe; el resto recibe null.
  representante: z.string().nullable(),
  telefono: z.string().nullable(),
  direccion: z.string().nullable(),
});

export const respuestaListaEmpresas = z.array(respuestaEmpresa);

// El tipo llega como texto: uno desconocido recibe 'Tipo no válido.' del servicio.
export const cuerpoBaja = z.strictObject({
  tipo: texto(20),
  id: z.uuid(),
  motivo: texto(2000),
  codigoTotp: cuerpoCodigoOpcional.shape.codigoTotp,
});

export const respuestaBaja = z.object({
  tipo: z.enum(['empresa', 'sustancia', 'cuota', 'asignacion']),
  id: z.string(),
  accion: z.enum(['baja', 'reactivacion']),
  motivo: z.string(),
  // Solo las empresas se firman.
  codigoCorto: z.string().nullable(),
});

export type CuerpoCambioEmpresa = z.infer<typeof cuerpoCambioEmpresa>;
export type RespuestaEmpresa = z.infer<typeof respuestaEmpresa>;
export type RespuestaBaja = z.infer<typeof respuestaBaja>;
