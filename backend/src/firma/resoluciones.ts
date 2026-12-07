import { createHash, createPublicKey } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { canonico } from '../cripto/canonico.js';
import type { Apartado, BD } from '../db/tipos.js';
import { codigoCorto, type Firmador } from './firmador.js';

export interface DatosResolucion {
  tipoObjeto: 'registro' | 'importacion' | 'empresa';
  objetoId: string;
  folio: string | null;
  decision: 'aprobada' | 'rechazada' | 'anulada' | 'baja' | 'reactivacion';
  motivo: string;
  usuarioId: string;
  usuarioNombre: string;
  empresaId: string | null;
  apartado: Apartado | null;
  confirmadoMfaEn: Date;
}

/** SHA-256 en hex, truncado a 16 caracteres, de la llave pública en DER (SPKI). */
export function idDeLlave(pemPublica: string): string {
  const der = createPublicKey(pemPublica).export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex').slice(0, 16);
}

/**
 * Contrato de verificación (para el verificador del QR): se firma el UTF-8 de
 * canonico({ folio, objeto, decision, motivo, usuario, fecha, hash_anterior }) donde
 * fecha = creada_en de la fila truncada a milisegundos, en UTC, con formato toISOString
 * (termina en Z); hash_anterior es el de la fila en hex minúsculas; usuario es usuarios.usuario
 * tal como estaba al firmar; objeto es objeto_id. codigo_corto = codigoCorto(sha256(esos bytes)).
 *
 * Firma y guarda una resolución (spec §8). Debe correr dentro de la transacción de la ruta, que
 * ya bloqueó el objeto y comprobó que sigue pendiente. ultimo_hash toma el candado de la cabeza de
 * la cadena y lo conserva hasta confirmar, así que el hash_anterior firmado es el que la base
 * vuelve a comprobar al insertar. La fecha firmada es now() de la base (la misma transacción),
 * que es también creada_en, para poder reconstruir el contenido firmado desde la fila.
 */
export async function registrarResolucion(
  trx: Transaction<BD>,
  firmador: Firmador,
  datos: DatosResolucion,
): Promise<{ codigoCorto: string; idLlave: string }> {
  const { rows: cabeza } = await sql<{ h: Buffer }>`select utoh.ultimo_hash('resoluciones') as h`.execute(trx);
  const hashAnterior = cabeza[0]?.h as Buffer;
  const { rows: reloj } = await sql<{ ahora: Date }>`select now() as ahora`.execute(trx);
  // JavaScript guarda milisegundos; la fila leída de vuelta da el mismo ISO que se firmó.
  const fecha = (reloj[0]?.ahora as Date).toISOString();

  const contenido = Buffer.from(canonico({
    folio: datos.folio,
    objeto: datos.objetoId,
    decision: datos.decision,
    motivo: datos.motivo,
    usuario: datos.usuarioNombre,
    fecha,
    hash_anterior: hashAnterior.toString('hex'),
  }));
  const firma = await firmador.firmar(contenido);
  const codigo = codigoCorto(createHash('sha256').update(contenido).digest());
  const idLlave = idDeLlave(firmador.llavePublicaPem());

  // Sin RETURNING: quien firma puede no ver la fila que acaba de agregar.
  await sql`insert into utoh.resoluciones
    (tipo_objeto, objeto_id, folio, decision, motivo, usuario_id, empresa_id, apartado, firma, id_llave, codigo_corto, confirmado_mfa_en, hash_anterior)
    values (${datos.tipoObjeto}, ${datos.objetoId}::uuid, ${datos.folio}, ${datos.decision}, ${datos.motivo}, ${datos.usuarioId}::uuid,
      ${datos.empresaId}::uuid, ${datos.apartado}, ${firma}, ${idLlave}, ${codigo}, ${datos.confirmadoMfaEn}, ${hashAnterior})`.execute(trx);

  return { codigoCorto: codigo, idLlave };
}
