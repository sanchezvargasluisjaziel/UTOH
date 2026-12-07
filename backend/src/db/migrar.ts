import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sql, type Kysely } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import { cargarConfigMigrador } from '../config/index.js';
import { crearDb } from './conexion.js';

const CARPETA = fileURLToPath(new URL('./migraciones/', import.meta.url));

/** Lee los archivos .sql de la carpeta de migraciones, ordenados por nombre. */
export class ProveedorSql implements MigrationProvider {
  constructor(private readonly carpeta: string = CARPETA) {}

  async getMigrations(): Promise<Record<string, Migration>> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const nombres = (await readdir(this.carpeta)).filter((n) => n.endsWith('.sql')).sort();
    const migraciones: Record<string, Migration> = {};
    for (const nombre of nombres) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const contenido = await readFile(resolve(this.carpeta, nombre), 'utf8');
      migraciones[nombre.replace(/\.sql$/, '')] = {
        up: async (db) => {
          await sql.raw(contenido).execute(db);
        },
        down: () => Promise.reject(new Error('Las migraciones no se revierten: no se baja de versión.')),
      };
    }
    return migraciones;
  }
}

/** Aplica las migraciones pendientes y devuelve los nombres de las aplicadas. */
export async function migrarHastaUltima(db: Kysely<any>): Promise<string[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  // El migrador crea su tabla de control en utoh antes de correr 0000.
  await sql`create schema if not exists utoh authorization current_user`.execute(db);
  const migrador = new Migrator({
    db,
    provider: new ProveedorSql(),
    migrationTableSchema: 'utoh',
  });
  const { error, results } = await migrador.migrateToLatest();
  if (error) throw error instanceof Error ? error : new Error('La migración falló', { cause: error });
  return (results ?? []).filter((r) => r.status === 'Success').map((r) => r.migrationName);
}

async function main(): Promise<void> {
  process.loadEnvFile(resolve(fileURLToPath(new URL('../../', import.meta.url)), '.env'));
  const config = cargarConfigMigrador(process.env);
  const db = crearDb(config.db.urlDueno, { max: 1 });
  try {
    const aplicadas = await migrarHastaUltima(db);
    console.log(aplicadas.length === 0 ? 'Sin migraciones pendientes.' : `Aplicadas: ${aplicadas.join(', ')}`);
  } finally {
    await db.destroy();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
