import { z } from 'zod';

const sinNulo = (texto: string): boolean => !texto.includes('\0');

// Los códigos se escriben a veces con espacio ("123 456"): se quitan antes de verificarlos.
const codigoTotp = z
  .string()
  .max(32)
  .transform((texto) => texto.replace(/\s+/g, ''));

const contrasena = z.string().min(1).max(256);

export const cuerpoEntrar = z.strictObject({
  usuario: z.string().min(1).max(100).refine(sinNulo),
  contrasena,
});

export const cuerpoCodigo = z.strictObject({ codigoTotp });
export const cuerpoCodigoOpcional = z.strictObject({ codigoTotp: codigoTotp.optional() });

export const cuerpoContrasena = z.strictObject({
  contrasenaActual: contrasena,
  contrasenaNueva: contrasena,
});

const estadoSesion = z.enum(['falta_totp', 'inscribir_totp', 'cambiar_contrasena', 'completa']);

const usuarioPublico = z.object({
  id: z.string(),
  usuario: z.string(),
  rol: z.string(),
  empresaId: z.string().nullable(),
});

export const respuestaSesion = z.object({ estado: estadoSesion, usuario: usuarioPublico });
export const respuestaYo = z.object({
  estado: estadoSesion,
  usuario: usuarioPublico,
  confirmadoMfaHasta: z.number().nullable(),
});
export const respuestaInscripcion = z.object({ secreto: z.string(), uri: z.string() });
export const respuestaConfirmar = z.object({ confirmadoMfaHasta: z.number() });
export const respuestaOk = z.object({ ok: z.boolean() });

export type RespuestaSesion = z.infer<typeof respuestaSesion>;
