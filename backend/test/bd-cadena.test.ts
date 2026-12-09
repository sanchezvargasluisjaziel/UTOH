import { createHash, randomBytes } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { crearDb } from '../src/db/conexion.js';
import { conContexto, type Contexto } from '../src/db/contexto.js';
import type { BD } from '../src/db/tipos.js';
import { enTx, falla, usuario } from './ayuda-bd.js';
import { cerrarTodas, dbComo, urlPruebas } from './ayuda.js';

afterAll(cerrarTodas);

// El contexto sistema solo vale con utoh_sistema o el dueño. Con utoh_lectura y con el superusuario
// se usa un contexto jefe sin usuario, que basta para ver y verificar toda la cadena.
const SISTEMA: Contexto = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null };
const JEFE: Contexto = { rol: 'jefe', usuarioId: null, empresaId: null, apartado: null };
const CEROS = Buffer.alloc(32);
const REVERTIR = new Error('revertir');

type Tabla = 'bitacora' | 'resoluciones' | 'bajas';

interface Fila {
  id: string;
  n: string;
  hash: Buffer;
  hash_anterior: Buffer;
  creada_en: Date;
}

interface Opciones {
  hashAnterior?: Buffer;
  hash?: Buffer;
  creadaEn?: string;
}

interface Problema {
  n: string | null;
  id: string | null;
  problema: string;
}

interface Caso {
  tabla: Tabla;
  insertar: (trx: Transaction<BD>, o?: Opciones) => Promise<Fila>;
  alterar: (trx: Transaction<BD>, id: string) => Promise<void>;
  // Columnas que entran al contenido canónico vigente (además de la llave 'v').
  canonicas: string[];
  // Versión canónica que fija el disparador hoy: resoluciones pasó a la 2 con la migración 0011.
  version: number;
}

// Columnas de la cadena que no entran al contenido: se calculan a partir de él o lo versionan.
const DE_LA_CADENA = ['n', 'hash_anterior', 'hash', 'version_canonica'];

function codigoCorto(): string {
  const hex = randomBytes(8).toString('hex').toUpperCase();
  return `FD-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

const casos: Caso[] = [
  {
    tabla: 'bitacora',
    insertar: async (trx, o = {}) => {
      const { rows } = await sql<Fila>`insert into utoh.bitacora (tipo, accion, detalle, creada_en, hash_anterior, hash)
        values ('general', 'prueba', ${JSON.stringify({ clave: randomBytes(4).toString('hex'), texto: 'ñandú' })}::jsonb,
          ${o.creadaEn ?? null}, ${o.hashAnterior ?? null}, ${o.hash ?? null})
        returning id, n, hash, hash_anterior, creada_en`.execute(trx);
      return rows[0] as Fila;
    },
    alterar: async (trx, id) => {
      await sql`update utoh.bitacora set detalle = '{"alterado": true}' where id = ${id}`.execute(trx);
    },
    canonicas: ['id', 'creada_en', 'usuario_id', 'usuario_etiqueta', 'empresa_id', 'apartado', 'tipo', 'accion',
      'detalle', 'id_peticion', 'ip_hmac'],
    version: 1,
  },
  {
    tabla: 'resoluciones',
    insertar: async (trx, o = {}) => {
      const u = await usuario(trx, 'admin1');
      const { rows } = await sql<Fila>`insert into utoh.resoluciones
        (tipo_objeto, objeto_id, folio, decision, motivo, usuario_id, firma, id_llave, codigo_corto, confirmado_mfa_en, creada_en, hash_anterior, hash)
        values ('importacion', gen_random_uuid(), 'SOL-IMP-2026-M1-000001', 'aprobada', 'Cumple los requisitos', ${u},
          ${randomBytes(64)}, 'llave-2026', ${codigoCorto()}, now(), ${o.creadaEn ?? null}, ${o.hashAnterior ?? null}, ${o.hash ?? null})
        returning id, n, hash, hash_anterior, creada_en`.execute(trx);
      return rows[0] as Fila;
    },
    alterar: async (trx, id) => {
      await sql`update utoh.resoluciones set motivo = 'alterado' where id = ${id}`.execute(trx);
    },
    canonicas: ['id', 'tipo_objeto', 'objeto_id', 'folio', 'decision', 'motivo', 'usuario_id', 'empresa_id', 'apartado',
      'creada_en', 'firma', 'id_llave', 'codigo_corto', 'confirmado_mfa_en', 'usuario_nombre', 'contrato_firma', 'importada', 'fecha_original'],
    version: 2,
  },
  {
    tabla: 'bajas',
    insertar: async (trx, o = {}) => {
      const u = await usuario(trx, 'admin1');
      const { rows } = await sql<Fila>`insert into utoh.bajas (tipo_objeto, objeto_id, accion, motivo, usuario_id, creada_en, hash_anterior, hash)
        values ('empresa', gen_random_uuid(), 'baja', 'Cierre de operaciones', ${u}, ${o.creadaEn ?? null}, ${o.hashAnterior ?? null}, ${o.hash ?? null})
        returning id, n, hash, hash_anterior, creada_en`.execute(trx);
      return rows[0] as Fila;
    },
    alterar: async (trx, id) => {
      await sql`update utoh.bajas set motivo = 'alterado' where id = ${id}`.execute(trx);
    },
    canonicas: ['id', 'tipo_objeto', 'objeto_id', 'accion', 'motivo', 'usuario_id', 'empresa_id', 'apartado', 'creada_en'],
    version: 1,
  },
];

// Corre fn en una transacción del rol dado que siempre se revierte.
async function enTxComo(db: Kysely<BD>, fn: (trx: Transaction<BD>) => Promise<void>, ctx: Contexto = SISTEMA): Promise<void> {
  try {
    await conContexto(db, ctx, async (trx) => {
      await fn(trx);
      throw REVERTIR;
    });
  } catch (e) {
    if (e !== REVERTIR) throw e;
  }
}

// Superusuario: la RLS no le aplica y el contexto sistema no le vale (no es utoh_sistema).
async function enTxSuper(fn: (trx: Transaction<BD>) => Promise<void>): Promise<void> {
  await enTxComo(dbComo('super'), fn, JEFE);
}

async function verificar(trx: Transaction<BD> | Kysely<BD>, tabla: Tabla): Promise<Problema[]> {
  const { rows } = await sql<Problema>`select * from utoh.verificar_cadena(${tabla})`.execute(trx);
  return rows;
}

async function ultimoHash(trx: Transaction<BD>, tabla: Tabla): Promise<Buffer> {
  const { rows } = await sql<{ h: Buffer }>`select utoh.ultimo_hash(${tabla}) as h`.execute(trx);
  return rows[0]?.h as Buffer;
}

describe.each(casos)('$tabla', ({ tabla, insertar, alterar, canonicas, version }) => {
  const t = sql.table(`utoh.${tabla}`);

  describe('solo se agrega', () => {
    it('UPDATE, DELETE y TRUNCATE rechazados como utoh_app por falta de permiso', async () => {
      const app = dbComo('app');
      await expect(sql`update ${t} set creada_en = now() where false`.execute(app)).rejects.toMatchObject({ code: '42501' });
      await expect(sql`delete from ${t} where false`.execute(app)).rejects.toMatchObject({ code: '42501' });
      await expect(sql`truncate ${t}`.execute(app)).rejects.toMatchObject({ code: '42501' });
    });

    it('UPDATE rechazado como utoh_dueno', async () => {
      await enTx(async (trx) => {
        const fila = await insertar(trx);
        await falla(trx, '23514', sql`update ${t} set creada_en = now() - interval '1 day' where id = ${fila.id}`, undefined, `solo se permite agregar a ${tabla}`);
      });
    });

    it('DELETE rechazado como dueño', async () => {
      await enTx(async (trx) => {
        const fila = await insertar(trx);
        await falla(trx, '23514', sql`delete from ${t} where id = ${fila.id}`, undefined, `solo se permite agregar a ${tabla}`);
      });
    });

    it('TRUNCATE rechazado como dueño', async () => {
      await enTx(async (trx) => {
        await insertar(trx);
        await falla(trx, '23514', sql`truncate ${t}`, undefined, `solo se permite agregar a ${tabla}`);
      });
    });

    it('utoh_sistema (con los permisos de utoh_app) agrega y lee, aunque no tiene permisos sobre la cabeza de la cadena', async () => {
      const app = dbComo('sistema');
      await enTxComo(app, async (trx) => {
        const antes = await ultimoHash(trx, tabla);
        const fila = await insertar(trx);
        expect(fila.hash_anterior.equals(antes)).toBe(true);
        expect((await ultimoHash(trx, tabla)).equals(fila.hash)).toBe(true);
        const { rows } = await sql<{ id: string }>`select id from ${t} where id = ${fila.id}`.execute(trx);
        expect(rows).toHaveLength(1);
        await falla(trx, '42501', sql`select * from utoh.cadena_cabeza`);
        await falla(trx, '42501', sql`update utoh.cadena_cabeza set n = 0`);
      });
    });
  });

  describe('la base calcula la cadena', () => {
    it('el hash lo calcula la base', async () => {
      await enTx(async (trx) => {
        const inventado = randomBytes(32);
        const fila = await insertar(trx, { hash: inventado });
        expect(fila.hash.equals(inventado)).toBe(false);
        // hash = sha256(hash_anterior || contenido canónico en UTF-8), recalculado fuera de la base.
        const { rows } = await sql<{ c: string }>`select utoh.contenido_canonico(${tabla}, x)::text as c from ${t} x where id = ${fila.id}`.execute(trx);
        const contenido = rows[0]?.c as string;
        const esperado = createHash('sha256').update(Buffer.concat([fila.hash_anterior, Buffer.from(contenido, 'utf8')])).digest();
        expect(fila.hash.equals(esperado)).toBe(true);
        // El contenido es la lista explícita de columnas con su versión, y la hora va en UTC.
        const json = JSON.parse(contenido) as Record<string, unknown>;
        expect(Object.keys(json).sort()).toEqual(['v', ...canonicas].sort());
        expect(json.v).toBe(version);
        expect(json.id).toBe(fila.id);
        expect(String(json.creada_en)).toMatch(/\+00:00$/);
      });
    });

    it('hash_anterior enviado que no coincide con el último se rechaza', async () => {
      await enTx(async (trx) => {
        await insertar(trx);
        await sql`savepoint antes`.execute(trx);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- los comparadores asimétricos de vitest devuelven any
        await expect(insertar(trx, { hashAnterior: randomBytes(32) })).rejects.toMatchObject({ code: '23514', message: expect.stringContaining('hash_anterior') });
        await sql`rollback to savepoint antes`.execute(trx);
        // El que coincide con la cabeza se acepta.
        const cabeza = await ultimoHash(trx, tabla);
        const fila = await insertar(trx, { hashAnterior: cabeza });
        expect(fila.hash_anterior.equals(cabeza)).toBe(true);
      });
    });

    it('el servidor fija n y creada_en: no se puede adelantar la posición ni fechar hacia atrás', async () => {
      await enTx(async (trx) => {
        const previa = await insertar(trx);
        const fila = await insertar(trx, { creadaEn: '2000-01-01T00:00:00Z' });
        const { rows } = await sql<{ ahora: Date }>`select now() as ahora`.execute(trx);
        expect(fila.creada_en.getTime()).toBe(rows[0]?.ahora.getTime());
        expect(BigInt(fila.n)).toBe(BigInt(previa.n) + 1n);
        // generated always: no se acepta un n enviado.
        await falla(trx, '428C9', sql`insert into ${t} (n) values (999999)`);
      });
    });

    it('tres inserciones encadenan', async () => {
      await enTx(async (trx) => {
        const cabeza = await ultimoHash(trx, tabla);
        const f1 = await insertar(trx);
        const f2 = await insertar(trx);
        const f3 = await insertar(trx);
        expect(f1.hash_anterior.equals(cabeza)).toBe(true);
        expect(f2.hash_anterior.equals(f1.hash)).toBe(true);
        expect(f3.hash_anterior.equals(f2.hash)).toBe(true);
        expect([BigInt(f2.n) - BigInt(f1.n), BigInt(f3.n) - BigInt(f2.n)]).toEqual([1n, 1n]);
        for (const f of [f1, f2, f3]) expect(f.hash).toHaveLength(32);
      });
    });

    it('la versión canónica la fija el servidor', async () => {
      await enTx(async (trx) => {
        const fila = await insertar(trx);
        const { rows } = await sql<{ v: number }>`select version_canonica as v from ${t} where id = ${fila.id}`.execute(trx);
        expect(rows[0]?.v).toBe(version);
        await falla(trx, '23514', sql`update ${t} set version_canonica = ${version + 1} where id = ${fila.id}`, undefined, 'solo se permite agregar');
      });
    });

    it('las columnas de la tabla son exactamente las canónicas más las de la cadena', async () => {
      // Si alguien agrega una columna, esta prueba lo obliga a decidir: o entra a una versión
      // canónica nueva (contenido_canonico) o se agrega aquí a sabiendas de que no se protege.
      await enTx(async (trx) => {
        const { rows } = await sql<{ column_name: string }>`select column_name from information_schema.columns
          where table_schema = 'utoh' and table_name = ${tabla}`.execute(trx);
        expect(rows.map((r) => r.column_name).sort()).toEqual([...canonicas, ...DE_LA_CADENA].sort());
      });
    });

    it('agregar una columna a la tabla no invalida la cadena', async () => {
      await enTx(async (trx) => {
        await insertar(trx);
        await insertar(trx);
        await sql`alter table ${t} add column extra text default 'x'`.execute(trx);
        expect(await verificar(trx, tabla)).toEqual([]);
        await insertar(trx);
        expect(await verificar(trx, tabla)).toEqual([]);
      });
    });

    it('verificar_cadena no toma candados: una verificación abierta no frena las inserciones', async () => {
      // verificar_cadena exige contexto jefe, ing o sistema (Task 8).
      await conContexto(dbComo('lectura'), JEFE, async (lectura) => {
        expect(await verificar(lectura, tabla)).toEqual([]);
        // Mientras la transacción de lectura sigue abierta, otra conexión agrega a la cadena.
        await enTxComo(dbComo('sistema'), async (trx) => {
          await sql`set local lock_timeout = '2s'`.execute(trx);
          await sql`set local statement_timeout = '5s'`.execute(trx);
          await insertar(trx);
        });
        expect(await verificar(lectura, tabla)).toEqual([]);
      });
    });

    it('verificar_cadena vacío en cadena íntegra', async () => {
      await enTx(async (trx) => {
        await insertar(trx);
        await insertar(trx);
        expect(await verificar(trx, tabla)).toEqual([]);
      });
    });

    it('la cadena no depende de la zona horaria ni del formato bytea de la sesión', async () => {
      await enTx(async (trx) => {
        await sql`set local timezone = 'America/Tegucigalpa'`.execute(trx);
        await sql`set local bytea_output = 'escape'`.execute(trx);
        await insertar(trx);
        await sql`set local timezone = 'Asia/Tokyo'`.execute(trx);
        await sql`set local bytea_output = 'hex'`.execute(trx);
        await insertar(trx);
        expect(await verificar(trx, tabla)).toEqual([]);
      });
    });

    it('verificar_cadena rechaza tablas que no son cadenas', async () => {
      await enTx(async (trx) => {
        await falla(trx, '22023', sql`select * from utoh.verificar_cadena('empresas')`);
        await falla(trx, '22023', sql`select * from utoh.verificar_cadena('bitacora; drop table utoh.empresas')`);
        await falla(trx, '22023', sql`select utoh.ultimo_hash('usuarios')`);
      });
    });
  });

  describe('alteraciones como superusuario', () => {
    it('alterar una fila como superusuario se detecta en esa posición', async () => {
      await enTxSuper(async (trx) => {
        await insertar(trx);
        const f2 = await insertar(trx);
        await insertar(trx);
        expect(await verificar(trx, tabla)).toEqual([]);
        await sql`set local session_replication_role = replica`.execute(trx);
        await alterar(trx, f2.id);
        await sql`set local session_replication_role = origin`.execute(trx);
        expect(await verificar(trx, tabla)).toEqual([{ n: f2.n, id: f2.id, problema: 'contenido' }]);
      });
    });

    it('cambiar el hash_anterior de una fila se detecta como hash_anterior', async () => {
      await enTxSuper(async (trx) => {
        await insertar(trx);
        const f2 = await insertar(trx);
        await sql`set local session_replication_role = replica`.execute(trx);
        await sql`update ${t} set hash_anterior = ${randomBytes(32)} where id = ${f2.id}`.execute(trx);
        const problemas = await verificar(trx, tabla);
        expect(problemas).toContainEqual({ n: f2.n, id: f2.id, problema: 'hash_anterior' });
      });
    });

    it('cambiar la versión canónica de una fila se detecta como contenido', async () => {
      await enTxSuper(async (trx) => {
        const f1 = await insertar(trx);
        await insertar(trx);
        await sql`set local session_replication_role = replica`.execute(trx);
        await sql`update ${t} set version_canonica = ${version + 1} where id = ${f1.id}`.execute(trx);
        expect(await verificar(trx, tabla)).toEqual([{ n: f1.n, id: f1.id, problema: 'contenido' }]);
      });
    });

    it('una fila agregada sin el disparador, más allá de la cabeza, se detecta', async () => {
      await enTxSuper(async (trx) => {
        const f1 = await insertar(trx);
        const { rows } = await sql<{ id: string; n: string }>`select gen_random_uuid() as id, (${f1.n}::bigint + 1)::text as n`.execute(trx);
        const falsa = rows[0] as { id: string; n: string };
        await sql`set local session_replication_role = replica`.execute(trx);
        // Copia de la fila 1 con otro id y la siguiente posición, sin pasar por el disparador.
        const unicos = JSON.stringify(tabla === 'resoluciones' ? { codigo_corto: codigoCorto() } : {});
        await sql`insert into ${t} overriding system value
          select (jsonb_populate_record(null::${t}, to_jsonb(x) || jsonb_build_object('id', ${falsa.id}::uuid, 'n', ${falsa.n}::bigint, 'hash_anterior', x.hash) || ${unicos}::jsonb)).*
          from ${t} x where x.id = ${f1.id}`.execute(trx);
        expect(await verificar(trx, tabla)).toContainEqual({ n: falsa.n, id: falsa.id, problema: 'cabeza' });
      });
    });

    it('borrar la última fila como superusuario se detecta en la cabeza', async () => {
      await enTxSuper(async (trx) => {
        await insertar(trx);
        const f2 = await insertar(trx);
        const f3 = await insertar(trx);
        await sql`set local session_replication_role = replica`.execute(trx);
        await sql`delete from ${t} where id = ${f3.id}`.execute(trx);
        expect(await verificar(trx, tabla)).toEqual([{ n: f2.n, id: f2.id, problema: 'cabeza' }]);
      });
    });
  });

  describe('concurrencia', () => {
    it('inserciones concurrentes quedan en una sola cadena', async () => {
      const app = crearDb(urlPruebas('sistema'), { max: 10 });
      try {
        await Promise.all(
          Array.from({ length: 10 }, () => conContexto(app, SISTEMA, async (trx) => {
            await insertar(trx);
          })),
        );
        // Con la seguridad por fila (Task 8) se lee con contexto sistema para ver la cadena completa.
        await conContexto(app, SISTEMA, async (trx) => {
          expect(await verificar(trx, tabla)).toEqual([]);
          const { rows } = await sql<{ total: string; maximo: string }>`select count(*) as total, max(n) as maximo from ${t}`.execute(trx);
          expect(Number(rows[0]?.total)).toBeGreaterThanOrEqual(10);
          // Posiciones densas: 1..N sin huecos.
          expect(rows[0]?.maximo).toBe(rows[0]?.total);
        });
      } finally {
        await app.destroy();
      }
    });
  });
});

describe('permisos de las funciones de la cadena', () => {
  it('utoh_lectura verifica pero no toma la cabeza; utoh_app hace ambas', async () => {
    const lectura = dbComo('lectura');
    await expect(conContexto(lectura, JEFE, (trx) => verificar(trx, 'bitacora'))).resolves.toEqual([]);
    await expect(sql`select utoh.ultimo_hash('bitacora')`.execute(lectura)).rejects.toMatchObject({ code: '42501' });
    await expect(sql`insert into utoh.bitacora (tipo, accion) values ('general', 'x')`.execute(lectura)).rejects.toMatchObject({ code: '42501' });
    const app = dbComo('app');
    await enTxComo(app, async (trx) => {
      expect(await ultimoHash(trx, 'bajas')).toHaveLength(32);
      expect(await verificar(trx, 'resoluciones')).toEqual([]);
      await falla(trx, '42501', sql`select utoh.contenido_canonico('bitacora', 1)`);
    }, JEFE);
  });

  it('hay una cabeza por cadena y coincide con la última fila (32 bytes en cero si no hay filas)', async () => {
    await enTx(async (trx) => {
      const { rows } = await sql<{ tabla: string; n: string; hash: Buffer }>`select tabla, n, hash from utoh.cadena_cabeza order by tabla`.execute(trx);
      expect(rows.map((r) => r.tabla)).toEqual(['bajas', 'bitacora', 'resoluciones']);
      // La cabeza siempre coincide con la última fila (o con ceros si no hay filas).
      for (const r of rows) {
        const { rows: ult } = await sql<{ hash: Buffer | null }>`select hash from ${sql.table(`utoh.${r.tabla}`)} order by n desc limit 1`.execute(trx);
        expect(r.hash.equals(ult[0]?.hash ?? CEROS)).toBe(true);
      }
    });
  });
});

describe('nadie de fuera puede frenar la cadena', () => {
  it('utoh_lectura con el candado consultivo de la bitácora tomado no frena una inserción', async () => {
    // El candado consultivo es público (cualquier rol ejecuta pg_advisory_lock): la cadena no
    // debe depender de él. Una conexión aparte de utoh_lectura lo toma a nivel de sesión.
    const lectura = crearDb(urlPruebas('lectura'), { max: 1 });
    try {
      await lectura.connection().execute(async (con) => {
        await sql`select pg_advisory_lock(hashtext('utoh.cadena.bitacora'))`.execute(con);
        await sql`select pg_advisory_lock(hashtext('utoh.cadena.resoluciones'))`.execute(con);
        try {
          await enTxComo(dbComo('sistema'), async (trx) => {
            await sql`set local statement_timeout = '2s'`.execute(trx);
            await casos[0]?.insertar(trx);
            expect(await ultimoHash(trx, 'resoluciones')).toHaveLength(32);
          });
        } finally {
          await sql`select pg_advisory_unlock_all()`.execute(con);
        }
      });
    } finally {
      await lectura.destroy();
    }
  });
});
