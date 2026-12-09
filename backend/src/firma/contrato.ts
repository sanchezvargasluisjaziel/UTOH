/**
 * Contratos de firma de una resolución. Lo que se firma es el UTF-8 de canonico(contenido), y
 * codigo_corto = codigoCorto(sha256(esos bytes)). La fila guarda con cuál se firmó (contrato_firma).
 *
 * Contrato 1 (filas anteriores a la migración 0011): { folio, objeto, decision, motivo, usuario, fecha,
 * hash_anterior }. usuario es usuarios.usuario tal como estaba al firmar y la fila no lo guardó: se lee
 * del usuario de hoy.
 *
 * Contrato 2: lo anterior más { v: 2, tipo_objeto, empresa_id, apartado, id_llave }, de modo que la firma
 * cubre también a qué objeto, empresa y apartado se refiere y con qué llave se firmó. usuario es el
 * nombre guardado en usuario_nombre.
 *
 * En ambos, fecha es creada_en truncada a milisegundos en UTC (toISOString) y hash_anterior el de la
 * fila en hex minúsculas. El frontend (verificación del QR) repite estas formas: los dos contratos no
 * se modifican; un cambio de forma es un contrato nuevo.
 */

export interface ContenidoV1 {
  folio: string | null;
  objeto: string;
  decision: string;
  motivo: string;
  usuario: string;
  fecha: string;
  hash_anterior: string;
}

export type ContenidoV2 = ContenidoV1 & {
  v: 2;
  tipo_objeto: string;
  empresa_id: string | null;
  apartado: string | null;
  id_llave: string;
};

export function contenidoFirmadoV1(f: ContenidoV1): ContenidoV1 {
  return {
    folio: f.folio,
    objeto: f.objeto,
    decision: f.decision,
    motivo: f.motivo,
    usuario: f.usuario,
    fecha: f.fecha,
    hash_anterior: f.hash_anterior,
  };
}

export function contenidoFirmadoV2(f: ContenidoV1 & { tipo_objeto: string; empresa_id: string | null; apartado: string | null; id_llave: string }): ContenidoV2 {
  return {
    v: 2,
    ...contenidoFirmadoV1(f),
    tipo_objeto: f.tipo_objeto,
    empresa_id: f.empresa_id,
    apartado: f.apartado,
    id_llave: f.id_llave,
  };
}

/** Las columnas de resoluciones que entran a la firma, con el nombre de quien firmó ya resuelto. */
export interface FilaFirmada {
  contrato_firma: number;
  folio: string | null;
  objeto_id: string;
  tipo_objeto: string;
  decision: string;
  motivo: string;
  usuario: string;
  empresa_id: string | null;
  apartado: string | null;
  id_llave: string | null;
  creada_en: Date;
  hash_anterior: Buffer;
}

/** Reconstruye el objeto firmado de una fila guardada, según su contrato. */
export function contenidoFirmado(fila: FilaFirmada): ContenidoV1 | ContenidoV2 {
  const base: ContenidoV1 = {
    folio: fila.folio,
    objeto: fila.objeto_id,
    decision: fila.decision,
    motivo: fila.motivo,
    usuario: fila.usuario,
    fecha: fila.creada_en.toISOString(),
    hash_anterior: fila.hash_anterior.toString('hex'),
  };
  if (fila.contrato_firma === 1) return contenidoFirmadoV1(base);
  if (fila.contrato_firma === 2 && fila.id_llave !== null) {
    return contenidoFirmadoV2({ ...base, tipo_objeto: fila.tipo_objeto, empresa_id: fila.empresa_id, apartado: fila.apartado, id_llave: fila.id_llave });
  }
  throw new Error(`Contrato de firma no reconocido: ${fila.contrato_firma}`);
}
