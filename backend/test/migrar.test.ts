import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { migrarHastaUltima } from '../src/db/migrar.js';
import { cerrarTodas, dbComo } from './ayuda.js';

afterAll(cerrarTodas);

describe('migrador', () => {
  it('aplicar dos veces no hace nada la segunda', async () => {
    const db = dbComo('dueno');
    expect(await migrarHastaUltima(db)).toEqual([]);
  });

  it('utoh_app no es dueño de ningún objeto de utoh', async () => {
    const db = dbComo('dueno');
    const { rows } = await sql<{ nombre: string }>`
      select c.relname as nombre from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'utoh' and c.relowner = (select oid from pg_roles where rolname = 'utoh_app')
      union all
      select p.proname from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'utoh' and p.proowner = (select oid from pg_roles where rolname = 'utoh_app')`.execute(db);
    expect(rows).toHaveLength(0);
  });

  it('utoh_dueno es dueño del esquema y de las tablas de control, y utoh_app no puede crear en utoh', async () => {
    const db = dbComo('dueno');
    const { rows: esquema } = await sql<{ dueno: string }>`
      select nspowner::regrole::text as dueno from pg_namespace where nspname = 'utoh'`.execute(db);
    expect(esquema).toEqual([{ dueno: 'utoh_dueno' }]);
    const { rows: tablas } = await sql<{ nombre: string; dueno: string }>`
      select c.relname as nombre, c.relowner::regrole::text as dueno from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'utoh' and c.relname in ('kysely_migration', 'kysely_migration_lock') order by 1`.execute(db);
    expect(tablas).toEqual([
      { nombre: 'kysely_migration', dueno: 'utoh_dueno' },
      { nombre: 'kysely_migration_lock', dueno: 'utoh_dueno' },
    ]);
    const { rows: permiso } = await sql<{ crear: boolean }>`
      select has_schema_privilege('utoh_app', 'utoh', 'CREATE') as crear`.execute(db);
    expect(permiso[0]?.crear).toBe(false);
  });

  it('utoh_sistema no es superusuario ni dueño, no borra y tiene los permisos de utoh_app', async () => {
    const db = dbComo('dueno');
    const { rows: rol } = await sql<{ rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean }>`
      select rolsuper, rolbypassrls, rolcreaterole from pg_roles where rolname = 'utoh_sistema'`.execute(db);
    expect(rol).toEqual([{ rolsuper: false, rolbypassrls: false, rolcreaterole: false }]);
    const { rows: propios } = await sql`select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'utoh' and c.relowner = (select oid from pg_roles where rolname = 'utoh_sistema')`.execute(db);
    expect(propios).toEqual([]);
    const { rows: permisos } = await sql<{ tabla: string; borra: boolean; igual: boolean }>`
      select c.relname as tabla,
             has_table_privilege('utoh_sistema', c.oid, 'DELETE') as borra,
             (has_table_privilege('utoh_sistema', c.oid, 'SELECT') = has_table_privilege('utoh_app', c.oid, 'SELECT')
              and has_table_privilege('utoh_sistema', c.oid, 'INSERT') = has_table_privilege('utoh_app', c.oid, 'INSERT')
              and has_table_privilege('utoh_sistema', c.oid, 'UPDATE') = has_table_privilege('utoh_app', c.oid, 'UPDATE')) as igual
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'utoh' and c.relkind = 'r'`.execute(db);
    expect(permisos.length).toBeGreaterThan(10);
    expect(permisos.filter((p) => p.borra || !p.igual)).toEqual([]);
    // No puede hacerse pasar por utoh_app con SET ROLE (membresía con SET FALSE).
    await expect(sql`set role utoh_app`.execute(dbComo('sistema'))).rejects.toMatchObject({ code: '42501' });
  });

  it('utoh_app no tiene permisos sobre las tablas de control del migrador', async () => {
    const db = dbComo('app');
    await expect(sql`select * from utoh.kysely_migration`.execute(db)).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select * from utoh.kysely_migration_lock`.execute(db)).rejects.toMatchObject({ code: '42501' });
  });
});
