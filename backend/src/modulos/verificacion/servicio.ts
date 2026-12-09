import type { Redis } from 'ioredis';
import { sql, type Kysely } from 'kysely';
import type { BD } from '../../db/tipos.js';
import { contenidoFirmado } from '../../firma/contrato.js';
import { ErrorNegocio } from '../../http/errores.js';
import { SCRIPT_CONTAR } from '../registro/servicio.js';
import type { RespuestaVerificacion } from './esquemas.js';

export const MENSAJE_NO_ENCONTRADO = 'No se encontró el comprobante.';
export const MENSAJE_LIMITE_VERIFICACION = 'Demasiadas consultas. Intenta de nuevo en un minuto.';
export const MAX_VERIFICACIONES_POR_IP = 30;
const VENTANA_VERIFICACION_S = 60;

/** Cuenta una consulta de esa IP (su HMAC); 429 desde la 31 en un minuto. Cuenta también las que no encuentran nada. */
export async function contarVerificacionPorIp(redis: Redis, ipHmac: string): Promise<void> {
  const n = Number(await redis.eval(SCRIPT_CONTAR, 1, `utoh:verificar_ip:${ipHmac}`, VENTANA_VERIFICACION_S));
  if (n > MAX_VERIFICACIONES_POR_IP) throw new ErrorNegocio(MENSAJE_LIMITE_VERIFICACION, 429);
}

interface FilaVerificacion {
  codigo_corto: string;
  contrato_firma: 1 | 2;
  importada: boolean;
  tipo_objeto: string;
  objeto_id: string;
  folio: string | null;
  decision: string;
  motivo: string;
  usuario: string | null;
  empresa_id: string | null;
  apartado: string | null;
  id_llave: string | null;
  creada_en: Date;
  fecha_original: Date | null;
  hash_anterior: Buffer;
  firma: Buffer | null;
  c_folio: string | null;
  c_folio_solicitud: string | null;
  c_empresa: string | null;
  c_apartado: '1' | '2' | '3' | null;
  c_sustancia: string | null;
  c_fraccion: string | null;
  c_cantidad: number | null;
  c_tco2: number | null;
  c_fecha_orden: string | null;
  c_anio_fiscal: number | null;
  c_descripcion: string | null;
  c_estado: string | null;
}

/** Los datos públicos de una resolución por su código corto, con el objeto exacto que se firmó. */
export async function verificarComprobante(db: Kysely<BD>, codigo: string): Promise<RespuestaVerificacion> {
  const { rows } = await sql<FilaVerificacion>`select * from utoh.verificar_resolucion(${codigo})`.execute(db);
  const f = rows[0];
  if (!f) throw new ErrorNegocio(MENSAJE_NO_ENCONTRADO, 404);
  // Las filas importadas no llevan firma propia: no hay contenido firmado que mostrar.
  const firmado = f.importada || f.firma === null
    ? null
    : (contenidoFirmado({ ...f, usuario: f.usuario as string, id_llave: f.id_llave }) as unknown as Record<string, unknown>);
  const comprobante = f.c_sustancia === null
    ? null
    : {
        folio: f.c_folio,
        folioSolicitud: f.c_folio_solicitud,
        empresa: f.c_empresa,
        apartado: f.c_apartado as '1' | '2' | '3',
        sustancia: f.c_sustancia,
        fraccion: f.c_fraccion as string,
        cantidad: f.c_cantidad as number,
        tco2: f.c_tco2,
        fechaOrden: f.c_fecha_orden as string,
        anioFiscal: f.c_anio_fiscal as number,
        descripcion: f.c_descripcion,
        decision: f.decision,
        estadoActual: f.c_estado as string,
      };
  return {
    codigoCorto: f.codigo_corto,
    contrato: f.contrato_firma,
    importada: f.importada,
    firmado,
    firma: f.firma === null ? null : f.firma.toString('base64'),
    idLlave: f.importada ? null : f.id_llave,
    fechaOriginal: f.fecha_original === null ? null : f.fecha_original.toISOString(),
    comprobante,
  };
}
