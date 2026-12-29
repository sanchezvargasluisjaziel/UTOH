import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { Cifrador } from '../../cripto/cifrado.js';
import type { BD } from '../../db/tipos.js';
import { ErrorNegocio } from '../../http/errores.js';
import { bitacora, type ActorBitacora } from '../comun.js';
import type { RespuestaAdjunto, TipoAdjunto } from './esquemas.js';

// Documentos de una solicitud. El estado pendiente y el tope de 10 los hace cumplir la base con la
// importación bloqueada (0018_adjuntos_importacion.sql); sus mensajes están en src/http/errores.ts.

export const MAX_BYTES_ADJUNTO = 5 * 1024 * 1024;
export const MIMES_ADJUNTO = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export const MENSAJE_FORMATO = 'El archivo debe ser PDF, JPG o PNG.';
export const MENSAJE_TAMANO = 'El archivo no puede pesar más de 5 MB.';
const MENSAJE_SIN_PERMISO = 'No tienes permiso para esta acción.';
const MENSAJE_SIN_SOLICITUD = 'No se encontró la solicitud.';
const MENSAJE_SIN_DOCUMENTO = 'No se encontró el documento.';
const MAX_NOMBRE = 150;

const FIRMAS = new Map<string, Buffer>([
  ['application/pdf', Buffer.from('%PDF-', 'latin1')],
  ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff])],
  ['image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
]);
const EXTENSIONES = new Map([['application/pdf', 'pdf'], ['image/jpeg', 'jpg'], ['image/png', 'png']]);
const ETIQUETAS_TIPO = new Map<TipoAdjunto, string>([
  ['factura', 'Factura o proforma'], ['ficha', 'Ficha de seguridad o técnica'], ['taller', 'Constancia de taller'],
  ['contrato', 'Contrato de servicios técnicos'], ['poder', 'Poder e identidad de la persona autorizada'], ['otro', 'Otro documento'],
]);

/** Los primeros bytes son los del tipo declarado. */
export function tieneFirma(contenido: Buffer, mime: string): boolean {
  const firma = FIRMAS.get(mime);
  return firma !== undefined && contenido.subarray(0, firma.length).equals(firma);
}

/**
 * Nombre sin rutas, caracteres de control ni marcas invisibles (las que invierten el texto pueden
 * disfrazar la extensión). Si es muy largo se recorta y conserva la extensión.
 */
export function limpiarNombre(nombre: string): string {
  const base = nombre.split(/[\\/]/).at(-1) ?? '';
  const limpio = base.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '').trim();
  if (/^\.*$/.test(limpio)) return 'documento';
  // Se cuenta por caracteres completos, como la base.
  const letras = [...limpio];
  if (letras.length <= MAX_NOMBRE) return limpio;
  const extension = /\.[A-Za-z0-9]{1,5}$/.exec(limpio)?.[0] ?? '';
  return `${letras.slice(0, MAX_NOMBRE - extension.length).join('')}${extension}`;
}

/** Lo que ve quien no puede ver los datos sensibles de la empresa: "poder.pdf" en lugar del nombre original. */
export const nombreReservado = (a: Pick<RespuestaAdjunto, 'tipo' | 'mime'>): string => `${a.tipo}.${EXTENSIONES.get(a.mime) ?? 'bin'}`;

/** Content-Disposition con un nombre ASCII de respaldo y el real en filename* (RFC 6266 y 8187). */
export function dispositivoAdjunto(nombre: string): string {
  const ascii = nombre.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^A-Za-z0-9 ._()-]/g, '_');
  const codificado = encodeURIComponent(nombre).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${codificado}`;
}

const contextoDe = (adjuntoId: string): string => `adjuntos.contenido.${adjuntoId}`;
const sha256 = (datos: Buffer): Buffer => createHash('sha256').update(datos).digest();

export interface DatosAdjunto {
  importacionId: string;
  tipo: TipoAdjunto;
  nombre: string;
  mime: string;
  /** Buffer si llegó un archivo; undefined si la petición no trae cuerpo. */
  contenido: unknown;
}

/** La empresa dueña agrega un documento a una solicitud pendiente. */
export async function agregarAdjunto(
  trx: Transaction<BD>,
  cifrador: Cifrador,
  actor: ActorBitacora,
  rol: string,
  d: DatosAdjunto,
  idPeticion: string,
): Promise<RespuestaAdjunto> {
  if (rol !== 'empresa') throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
  // Con la seguridad por fila, la solicitud de otra empresa no existe para quien sube.
  const { rows } = await sql<{ folio_solicitud: string; apartado: string; empresa_id: string }>`select folio_solicitud, apartado, empresa_id
    from utoh.importaciones where id = ${d.importacionId}::uuid`.execute(trx);
  const i = rows[0];
  if (!i || i.empresa_id !== actor.empresaId) throw new ErrorNegocio(MENSAJE_SIN_SOLICITUD, 404);
  if (!Buffer.isBuffer(d.contenido) || !tieneFirma(d.contenido, d.mime)) throw new ErrorNegocio(MENSAJE_FORMATO, 400);
  if (d.contenido.length > MAX_BYTES_ADJUNTO) throw new ErrorNegocio(MENSAJE_TAMANO, 413);

  const id = randomUUID();
  const nombre = limpiarNombre(d.nombre);
  const { rows: altas } = await sql<{ creado_en: Date }>`insert into utoh.adjuntos
    (id, importacion_id, tipo, nombre, mime, tamano, sha256, contenido_cifrado, subido_por)
    values (${id}::uuid, ${d.importacionId}::uuid, ${d.tipo}, ${nombre}, ${d.mime}, ${d.contenido.length}, ${sha256(d.contenido)},
      ${cifrador.cifrarBytes(d.contenido, contextoDe(id))}, ${actor.usuarioId}::uuid)
    returning creado_en`.execute(trx);
  // Sin el nombre del archivo: puede llevar datos personales.
  await bitacora(trx, actor, 'solicitud', i.empresa_id, i.apartado,
    `Agregó un documento (${ETIQUETAS_TIPO.get(d.tipo) ?? d.tipo}) a la solicitud de importación [${i.folio_solicitud}]`,
    { folio: i.folio_solicitud, apartado: i.apartado, documento: d.tipo }, idPeticion);
  return { id, tipo: d.tipo, nombre, mime: d.mime, tamano: d.contenido.length, creadoEn: (altas[0] as { creado_en: Date }).creado_en.toISOString() };
}

export interface Descarga {
  nombre: string;
  mime: string;
  /** Descifra y comprueba el SHA-256; lanza si el archivo guardado fue alterado. */
  abrir: (cifrador: Cifrador) => Buffer;
}

/** Solo devuelve filas para el jefe, la empresa dueña y el encargado del apartado; para los demás el documento no existe. */
export async function descargarAdjunto(trx: Transaction<BD>, importacionId: string, adjuntoId: string): Promise<Descarga> {
  const { rows } = await sql<{ nombre: string; mime: string; sha256: Buffer; contenido_cifrado: Buffer }>`
    select nombre, mime, sha256, contenido_cifrado from utoh.leer_adjunto(${importacionId}::uuid, ${adjuntoId}::uuid)`.execute(trx);
  const a = rows[0];
  if (!a) throw new ErrorNegocio(MENSAJE_SIN_DOCUMENTO, 404);
  return {
    nombre: a.nombre,
    mime: a.mime,
    abrir: (cifrador) => {
      const claro = cifrador.descifrarBytes(a.contenido_cifrado, contextoDe(adjuntoId));
      if (!timingSafeEqual(sha256(claro), a.sha256)) throw new Error('El documento guardado no coincide con su SHA-256.');
      return claro;
    },
  };
}
