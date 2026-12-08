import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';

// Las respuestas de importaciones y solicitudes traen su última resolución (aprobar o rechazar) y, si la
// hay, su anulación. `por` es el nombre guardado al firmar; en filas del contrato 1 es el usuario de hoy
// y, si la seguridad por fila no deja verlo (por ejemplo a la empresa), un texto genérico.
export const POR_GENERICO = 'Personal de la UTOH';

const resolucionBase = {
  codigoCorto: z.string(),
  motivo: z.string(),
  por: z.string(),
  creadaEn: z.string(),
  importada: z.boolean(),
};

export const esquemaResolucion = z.object({ ...resolucionBase, decision: z.enum(['aprobada', 'rechazada']) });
export const esquemaAnulacion = z.object(resolucionBase);

export type ResolucionSalida = z.infer<typeof esquemaResolucion>;
export type AnulacionSalida = z.infer<typeof esquemaAnulacion>;

/** Columnas de las uniones de unionResoluciones, para el select. */
export const COLUMNAS_RESOLUCION = sql`res.codigo_corto as res_codigo, res.decision as res_decision, res.motivo as res_motivo, res.por as res_por,
  res.creada_en as res_creada, res.importada as res_importada,
  anu.codigo_corto as anu_codigo, anu.motivo as anu_motivo, anu.por as anu_por, anu.creada_en as anu_creada, anu.importada as anu_importada`;

/** Une la última resolución y la última anulación del objeto (alias res y anu). */
export function unionResoluciones(tipoObjeto: 'importacion' | 'registro', objetoId: RawBuilder<unknown>): RawBuilder<unknown> {
  const ultima = (decisiones: RawBuilder<unknown>): RawBuilder<unknown> => sql`(select r.codigo_corto, r.decision, r.motivo,
      coalesce(r.usuario_nombre, u.usuario::text, ${POR_GENERICO}) as por, coalesce(r.fecha_original, r.creada_en) as creada_en, r.importada
    from utoh.resoluciones r left join utoh.usuarios u on u.id = r.usuario_id
    where r.tipo_objeto = ${tipoObjeto} and r.objeto_id = ${objetoId} and r.decision in (${decisiones})
    order by r.n desc limit 1)`;
  return sql`left join lateral ${ultima(sql`'aprobada', 'rechazada'`)} res on true
    left join lateral ${ultima(sql`'anulada'`)} anu on true`;
}

export interface FilaResolucion {
  res_codigo: string | null;
  res_decision: 'aprobada' | 'rechazada' | null;
  res_motivo: string | null;
  res_por: string | null;
  res_creada: Date | null;
  res_importada: boolean | null;
  anu_codigo: string | null;
  anu_motivo: string | null;
  anu_por: string | null;
  anu_creada: Date | null;
  anu_importada: boolean | null;
}

export function resolucionDe(f: FilaResolucion): ResolucionSalida | null {
  if (f.res_codigo === null) return null;
  return {
    codigoCorto: f.res_codigo,
    decision: f.res_decision as 'aprobada' | 'rechazada',
    motivo: f.res_motivo as string,
    por: f.res_por as string,
    creadaEn: (f.res_creada as Date).toISOString(),
    importada: f.res_importada as boolean,
  };
}

export function anulacionDe(f: FilaResolucion): AnulacionSalida | null {
  if (f.anu_codigo === null) return null;
  return {
    codigoCorto: f.anu_codigo,
    motivo: f.anu_motivo as string,
    por: f.anu_por as string,
    creadaEn: (f.anu_creada as Date).toISOString(),
    importada: f.anu_importada as boolean,
  };
}
