import { sql, type Kysely, type Transaction } from 'kysely';
import { z } from 'zod';
import type { BD } from './tipos.js';

// 'sistema' solo lo usan los scripts de línea de comandos y las semillas. La base solo lo reconoce
// si la conexión es utoh_sistema o utoh_dueno (utoh.ctx_rol en 0004): con la conexión de la API
// (utoh_app) equivale a no tener rol y no ve ni escribe nada.
const esquemaContexto = z.object({
  usuarioId: z.uuid().nullable(),
  rol: z.enum(['jefe', 'admin1', 'admin2', 'admin3', 'ing', 'empresa', 'sistema']),
  empresaId: z.uuid().nullable(),
  apartado: z.enum(['1', '2', '3']).nullable(),
});

export type Contexto = z.infer<typeof esquemaContexto>;

/**
 * Ejecuta fn dentro de una transacción con el contexto fijado de forma local
 * (set_config con is_local = true): muere con la transacción y no se arrastra
 * a la siguiente petición que reutilice la conexión del pool.
 */
export async function conContexto<T>(
  db: Kysely<BD>,
  ctx: Contexto,
  fn: (trx: Transaction<BD>) => Promise<T>,
): Promise<T> {
  const c = esquemaContexto.parse(ctx);
  return db.transaction().execute(async (trx) => {
    await sql`select
      set_config('utoh.usuario_id', ${c.usuarioId ?? ''}, true),
      set_config('utoh.rol', ${c.rol}, true),
      set_config('utoh.empresa_id', ${c.empresaId ?? ''}, true),
      set_config('utoh.apartado', ${c.apartado ?? ''}, true)`.execute(trx);
    return fn(trx);
  });
}
