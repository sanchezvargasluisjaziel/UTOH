// Importa a la base un respaldo JSON v2 del navegador (el estado que la demo guarda con
// PERSISTED_KEYS). Solo lo corre quien tiene acceso al servidor y a la base: se conecta como
// utoh_sistema con contexto 'sistema', igual que usuario:crear.
//
//   npm run respaldo:importar -- <archivo.json>              analiza e imprime lo que se importaría
//   npm run respaldo:importar -- <archivo.json> --confirmar  importa todo en una sola transacción
//
// Lee ENTORNO, DATABASE_URL_SISTEMA, REDIS_URL y LLAVE_DATOS_ARCHIVO del entorno del proceso (no carga
// .env; en desarrollo: node --env-file=.env --import tsx scripts/respaldo-importar.ts ...).
//
// Los datos del respaldo son reales: la salida solo lleva conteos, posiciones en el archivo y los
// errores del análisis. Las contraseñas temporales de los usuarios de empresa se escriben en
// secretos/importacion-<AAAA-MM-DD-HHMMSS>.csv (modo 0600) y solo se imprime la ruta del archivo.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { cargarConfigImportacion } from '../src/config/index.js';
import { crearCifrador } from '../src/cripto/cifrado.js';
import { crearDb } from '../src/db/conexion.js';
import { conContexto } from '../src/db/contexto.js';
import { ErrorImportacion, importarRespaldo, type Temporal } from '../src/respaldo/importar.js';
import { analizarRespaldo, type AnalisisRespaldo } from '../src/respaldo/validar.js';

const SISTEMA = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null } as const;
const MAX_BYTES = 10 * 1024 * 1024;
const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USO = 'Uso: npm run respaldo:importar -- <archivo.json> [--confirmar]';

/** Error con un mensaje apto para la consola. */
class ErrorUso extends Error {}

function analizarArgumentos(argv: string[]): { archivo: string; confirmar: boolean } {
  let resultado;
  try {
    resultado = parseArgs({ args: argv, options: { confirmar: { type: 'boolean' } }, strict: true, allowPositionals: true });
  } catch {
    throw new ErrorUso(`Argumentos no válidos. ${USO}`);
  }
  if (resultado.positionals.length !== 1) throw new ErrorUso(`Indica un solo archivo. ${USO}`);
  return { archivo: resultado.positionals[0] as string, confirmar: resultado.values.confirmar === true };
}

async function leerRespaldo(archivo: string): Promise<unknown> {
  const ruta = resolve(archivo);
  let tamano: number;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- el archivo lo indica quien corre el comando
    tamano = (await stat(ruta)).size;
  } catch {
    throw new ErrorUso('No se pudo leer el archivo.');
  }
  if (tamano > MAX_BYTES) throw new ErrorUso('El archivo excede el máximo de 10 MB.');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- el archivo lo indica quien corre el comando
  const contenido = await readFile(ruta, 'utf8');
  try {
    return JSON.parse(contenido) as unknown;
  } catch {
    throw new ErrorUso('El archivo no es un JSON válido.');
  }
}

const ETIQUETAS: [keyof AnalisisRespaldo['importable'], string][] = [
  ['sustancias', 'Sustancias'], ['anios', 'Años fiscales'], ['empresas', 'Empresas'], ['usuariosEmpresa', 'Usuarios de empresa'],
  ['cuotas', 'Cuotas'], ['asignaciones', 'Asignaciones'], ['solicitudes', 'Solicitudes de registro'], ['importaciones', 'Importaciones'],
  ['resolucionesHistoricas', 'Resoluciones firmadas (históricas)'], ['entradasBitacora', 'Entradas de bitácora'],
];

function imprimirAnalisis(a: AnalisisRespaldo): void {
  console.log('Contenido del respaldo:');
  // eslint-disable-next-line security/detect-object-injection -- llaves fijas de ETIQUETAS
  for (const [llave, etiqueta] of ETIQUETAS) console.log(`  ${etiqueta}: ${a.importable[llave]}`);
  if (a.omitidos.length > 0) {
    console.log('No se importan:');
    for (const o of a.omitidos) console.log(`  ${o.elemento}: ${o.motivo}`);
  }
}

const dos = (n: number): string => String(n).padStart(2, '0');
function sello(d: Date): string {
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}-${dos(d.getHours())}${dos(d.getMinutes())}${dos(d.getSeconds())}`;
}

const campoCsv = (v: string): string => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Escribe el CSV de contraseñas temporales: archivo nuevo (nunca sobrescribe) y solo para el dueño. */
function escribirCsv(temporales: Temporal[], ahora: Date): string {
  const carpeta = join(RAIZ, 'secretos');
  mkdirSync(carpeta, { recursive: true, mode: 0o700 });
  const ruta = join(carpeta, `importacion-${sello(ahora)}.csv`);
  const lineas = ['usuario,correo,contrasena_temporal', ...temporales.map((t) => [t.usuario, t.correo ?? '', t.temporal].map(campoCsv).join(','))];
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- ruta fija del proyecto
  writeFileSync(ruta, `${lineas.join('\n')}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  return ruta;
}

/** Ejecuta la orden y devuelve el código de salida. */
export async function ejecutar(argv: string[], env: Record<string, string | undefined>): Promise<number> {
  const { archivo, confirmar } = analizarArgumentos(argv);
  const config = cargarConfigImportacion(env);
  const analisis = analizarRespaldo(await leerRespaldo(archivo));
  imprimirAnalisis(analisis);
  if (analisis.errores.length > 0) {
    console.error('El respaldo tiene errores; no se importó nada:');
    for (const e of analisis.errores) console.error(`  ${e}`);
    return 1;
  }
  if (!confirmar) {
    console.log('Simulación: no se escribió nada. Para importar, agrega --confirmar.');
    return 0;
  }

  // eslint-disable-next-line security/detect-non-literal-fs-filename -- ruta de la configuración
  const cifrador = crearCifrador(await readFile(resolve(config.llaveDatosArchivo)));
  const reloj = (): Date => new Date();
  const db = crearDb(config.db.urlSistema, { max: 1 });
  // Se guarda en un objeto: la ruta se fija dentro de la transacción.
  const csv: { ruta: string | null } = { ruta: null };
  try {
    const { resumen, avisos } = await conContexto(db, SISTEMA, async (trx) => {
      const r = await importarRespaldo(trx, analisis, { cifrador, reloj });
      // El CSV se escribe antes de confirmar: si no se puede escribir, no se importa nada.
      csv.ruta = escribirCsv(r.temporales, reloj());
      return r;
    });
    console.log(`Importación terminada: ${resumen.empresas} empresas, ${resumen.usuariosEmpresa} usuarios de empresa, ${resumen.importaciones} importaciones, ${resumen.sustanciasNuevas} sustancias nuevas.`);
    if (avisos.length > 0) {
      console.log('Diferencias con el catálogo de la base:');
      for (const a of avisos) console.log(`  ${a}`);
    }
    console.log(`Contraseñas temporales: ${String(csv.ruta)}`);
    console.log('Cada usuario debe cambiarla en su primer inicio de sesión. Entrega cada una por un canal seguro y borra el archivo después.');
    return 0;
  } catch (error) {
    // Si la transacción no se confirmó, el CSV no sirve: se borra.
    if (csv.ruta !== null) rmSync(csv.ruta, { force: true });
    throw error;
  } finally {
    await db.destroy();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  ejecutar(process.argv.slice(2), process.env).then(
    (codigo) => {
      process.exitCode = codigo;
    },
    (error: unknown) => {
      // Solo los mensajes propios, los de configuración (que solo nombran variables) y los de las
      // reglas de la base (check_violation, sin datos personales); lo demás, un mensaje genérico.
      const conocido = error instanceof ErrorUso || error instanceof ErrorImportacion || (error instanceof Error && error.name === 'ErrorConfig');
      const regla = (error as { code?: string }).code === '23514';
      console.error(conocido || regla ? (error as Error).message : 'No se pudo completar la importación. No se importó nada.');
      process.exitCode = 1;
    },
  );
}
