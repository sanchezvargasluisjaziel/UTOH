/** Error con un mensaje apto para mostrarse tal cual a quien llama (español, sin detalles internos). */
export class ErrorNegocio extends Error {
  readonly estado: number;
  /** Código estable para el cliente (por ejemplo 'confirmar_firma'); sale en la respuesta junto a error. */
  readonly codigo: string | undefined;
  /** En un 429, los segundos que se piden esperar en Retry-After (por omisión 60). */
  readonly reintentarEnS: number | undefined;

  constructor(mensaje: string, estado = 400, codigo?: string, reintentarEnS?: number) {
    super(mensaje);
    this.name = 'ErrorNegocio';
    this.estado = estado;
    this.codigo = codigo;
    this.reintentarEnS = reintentarEnS;
  }
}

/** Un 429 con su Retry-After (segundos, al menos 1). */
export function demasiadas(mensaje: string, reintentarEnS: number): ErrorNegocio {
  return new ErrorNegocio(mensaje, 429, undefined, Math.max(1, Math.ceil(reintentarEnS)));
}

export const REINTENTAR_POR_OMISION_S = 60;

export const MENSAJE_INTERNO = 'Ocurrió un error. Intenta de nuevo.';
export const MENSAJE_DATOS_INVALIDOS = 'Datos inválidos.';

// Nombre de restricción (o índice único) → mensaje. Los mensajes de empresas y correo son los del
// frontend (js/core/validators.js y js/services/requests.js). Las tasks siguientes agregan entradas.
const MENSAJES_RESTRICCION = new Map<string, { mensaje: string; estado: number }>([
  ['empresas_rtn_unico', { mensaje: 'Ya existe una empresa con ese RTN.', estado: 409 }],
  ['empresas_nombre_unico', { mensaje: 'Ya existe una empresa con ese nombre.', estado: 409 }],
  ['empresas_correo_unico', { mensaje: 'Ese correo ya está registrado en otra empresa.', estado: 409 }],
  ['usuarios_usuario_unico', { mensaje: 'Ese usuario ya está registrado.', estado: 409 }],
  ['usuarios_correo_unico', { mensaje: 'Ese correo ya está registrado.', estado: 409 }],
  ['sustancias_nombre_unico', { mensaje: 'Ya existe una sustancia con ese nombre en el apartado.', estado: 409 }],
  ['cuotas_unica', { mensaje: 'Ya existe una cuota para esa empresa, sustancia y año.', estado: 409 }],
  ['asignaciones_unica', { mensaje: 'Esa sustancia ya está asignada a la empresa en ese apartado.', estado: 409 }],
  ['solicitudes_registro_activa_unica', { mensaje: 'Ya hay una solicitud de registro vigente para ese apartado.', estado: 409 }],
  // Las lanza el disparador de utoh.adjuntos (0018), ya con la importación bloqueada.
  ['adjuntos_solo_pendiente', { mensaje: 'Solo se pueden agregar documentos a una solicitud pendiente.', estado: 409 }],
  // Las de utoh.revisiones (0024): solo llegan aquí si otra petición se adelantó a la revisión previa.
  ['revisiones_unica', { mensaje: 'La solicitud ya tiene la revisión del encargado.', estado: 409 }],
  ['revisiones_solo_pendiente', { mensaje: 'La solicitud ya no está pendiente.', estado: 409 }],
  // La lanza el disparador de alta de solicitudes (0025) si la empresa se dio de baja mientras tanto.
  ['empresa_vigente', { mensaje: 'Tu empresa no está activa.', estado: 409 }],
  ['adjuntos_maximo', { mensaje: 'La solicitud ya tiene 10 documentos.', estado: 409 }],
]);

// Disparadores de la base que lanzan check_violation sin nombre de restricción y cuyo texto ya es
// el del frontend (sin datos internos, solo el nombre de una sustancia del catálogo).
const PREFIJOS_DISPARADOR = ['No se puede solicitar un equipo o parte usado con'];

export const MENSAJE_OPERACION_EN_CURSO = 'Hay otra operación en curso. Intenta de nuevo.';
const CODIGOS_CONCURRENCIA = new Set(['40P01', '40001', '55P03']);

// 23505 unicidad, 23503 llave foránea, 23514 check.
const CODIGOS_RESTRICCION = new Set(['23505', '23503', '23514']);

/**
 * Convierte una violación de restricción conocida (o un error de disparador conocido) en ErrorNegocio con su mensaje. Todo lo demás
 * (restricciones sin mensaje, otros códigos, errores que no son de Postgres) se devuelve igual:
 * sigue siendo un error interno y nunca se expone su texto.
 */
export function mapearErrorPg(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return error;
  const { code, constraint, message } = error as { code?: unknown; constraint?: unknown; message?: unknown };
  // Interbloqueo (40P01), fallo de serialización (40001) o candado que no se obtuvo a tiempo (55P03):
  // la operación no se aplicó y repetirla suele bastar.
  if (typeof code === 'string' && CODIGOS_CONCURRENCIA.has(code)) return new ErrorNegocio(MENSAJE_OPERACION_EN_CURSO, 409);
  if (code === '23514' && constraint === undefined && typeof message === 'string' && PREFIJOS_DISPARADOR.some((p) => message.startsWith(p))) {
    return new ErrorNegocio(message, 400);
  }
  if (typeof code !== 'string' || typeof constraint !== 'string' || !CODIGOS_RESTRICCION.has(code)) return error;
  const entrada = MENSAJES_RESTRICCION.get(constraint);
  return entrada === undefined ? error : new ErrorNegocio(entrada.mensaje, entrada.estado);
}
