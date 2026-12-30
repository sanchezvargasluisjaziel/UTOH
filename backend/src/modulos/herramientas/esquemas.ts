import { z } from 'zod';
import { cuerpoCodigoOpcional } from '../../auth/esquemas.js';

export const paramsUsuario = z.object({ id: z.uuid() });

// bigint llega como texto desde pg; en la respuesta va como número (las cadenas no pasan de 2^53).
const problema = z.object({
  n: z.number().nullable(),
  id: z.string().nullable(),
  problema: z.enum(['cabeza', 'hash_anterior', 'contenido']),
});

export const respuestaVerificacion = z.object({
  tablas: z.array(z.object({ tabla: z.enum(['bitacora', 'resoluciones', 'bajas']), problemas: z.array(problema) })),
});

export const cuerpoRestablecer = cuerpoCodigoOpcional;

export const respuestaTemporal = z.object({ temporal: z.string() });

// sesionesCerradas: false si Redis no respondió. El segundo factor ya se borró, pero las sesiones abiertas siguen.
export const respuestaOk = z.object({ ok: z.literal(true), sesionesCerradas: z.boolean() });

export const respuestaUsuarios = z.array(
  z.object({ id: z.uuid(), usuario: z.string(), rol: z.enum(['jefe', 'admin1', 'admin2', 'admin3', 'ing', 'empresa']), empresaNombre: z.string().nullable(), activo: z.boolean() }),
);
