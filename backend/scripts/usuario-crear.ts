// Alta y recuperación de cuentas del personal por consola (spec §7). Solo la corre quien tiene
// acceso al servidor y a la base: se conecta como utoh_sistema y es el único lugar del código
// que fija el contexto 'sistema'.
//
//   npm run usuario:crear -- --rol <jefe|admin1|admin2|admin3|ing> --usuario <usuario> [--correo <correo>]
//   npm run usuario:crear -- --recuperar <usuario>
//
// Lee ENTORNO, DATABASE_URL_SISTEMA y REDIS_URL del entorno del proceso (no carga .env; en
// desarrollo: node --env-file=.env --import tsx scripts/usuario-crear.ts ...).
// La contraseña temporal se imprime una sola vez y no se guarda en ningún otro lugar.
import { randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { sql, type Transaction } from 'kysely';
import { hashContrasena } from '../src/auth/contrasenas.js';
import { cerrarSesionesConReintento } from '../src/auth/sesiones.js';
import { cargarConfigSistema } from '../src/config/index.js';
import { crearDb } from '../src/db/conexion.js';
import { conContexto } from '../src/db/contexto.js';
import type { BD, RolUsuario } from '../src/db/tipos.js';
import { crearRedis } from '../src/redis.js';

const ROLES_PERSONAL: readonly RolUsuario[] = ['jefe', 'admin1', 'admin2', 'admin3', 'ing'];
const SISTEMA = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null } as const;
const FORMA_USUARIO = /^[A-Za-z0-9._-]{3,64}$/;
const FORMA_CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Error con un mensaje apto para la consola. */
class ErrorUso extends Error {}

function analizar(argv: string[]): { rol?: string; usuario?: string; correo?: string; recuperar?: string } {
  try {
    const { values } = parseArgs({
      args: argv,
      options: { rol: { type: 'string' }, usuario: { type: 'string' }, correo: { type: 'string' }, recuperar: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    });
    return values;
  } catch {
    throw new ErrorUso('Argumentos no válidos. Uso: --rol <rol> --usuario <usuario> [--correo <correo>] | --recuperar <usuario>');
  }
}

const generarTemporal = (): string => randomBytes(12).toString('base64url');

async function bitacoraSeguridad(trx: Transaction<BD>, accion: string, detalle: Record<string, string>): Promise<void> {
  await sql`insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion, detalle, id_peticion)
    values (null, null, null, 'seguridad', ${accion}, ${JSON.stringify(detalle)}::jsonb, ${`cli-${randomUUID()}`})`.execute(trx);
}

async function crear(db: ReturnType<typeof crearDb>, rol: string, usuario: string, correo: string | undefined): Promise<string> {
  if (!ROLES_PERSONAL.includes(rol as RolUsuario)) throw new ErrorUso(`El rol debe ser uno de: ${ROLES_PERSONAL.join(', ')}.`);
  if (!FORMA_USUARIO.test(usuario)) throw new ErrorUso('El usuario debe tener de 3 a 64 caracteres: letras, números, punto, guion y guion bajo.');
  if (correo !== undefined && (correo.length > 320 || !FORMA_CORREO.test(correo))) throw new ErrorUso('El correo no es válido.');
  const temporal = generarTemporal();
  const hash = await hashContrasena(temporal);
  try {
    await conContexto(db, SISTEMA, async (trx) => {
      // El personal lleva segundo factor obligatorio y cambia la contraseña en su primer inicio.
      await sql`insert into utoh.usuarios (usuario, correo, hash_contrasena, rol, activo, requiere_mfa, debe_cambiar_contrasena)
        values (${usuario}, ${correo ?? null}, ${hash}, ${rol}, true, true, true)`.execute(trx);
      await bitacoraSeguridad(trx, `Creó la cuenta ${usuario} desde la consola`, { usuario, rol });
    });
  } catch (error) {
    const codigo = (error as { code?: string }).code;
    if (codigo === '23505') throw new ErrorUso('Ese usuario o ese correo ya existe.');
    throw error;
  }
  return temporal;
}

async function recuperar(db: ReturnType<typeof crearDb>, redisUrl: string, usuario: string): Promise<string> {
  const temporal = generarTemporal();
  const hash = await hashContrasena(temporal);
  const id = await conContexto(db, SISTEMA, async (trx) => {
    const { rows } = await sql<{ id: string; rol: string }>`select id, rol from utoh.usuarios where usuario = ${usuario} for no key update`.execute(trx);
    const fila = rows[0];
    if (!fila) throw new ErrorUso('No existe ese usuario.');
    await sql`update utoh.usuarios set hash_contrasena = ${hash}, debe_cambiar_contrasena = true where id = ${fila.id}::uuid`.execute(trx);
    await sql`select utoh.totp_restablecer(${fila.id}::uuid)`.execute(trx);
    await bitacoraSeguridad(trx, `Recuperó la cuenta ${usuario} desde la consola`, { usuario, rol: fila.rol, objetivoId: fila.id });
    return fila.id;
  });
  // Ya confirmada la base: se cierran las sesiones abiertas. Si Redis falla, el cambio de hash las
  // invalida en la siguiente petición de todos modos; solo se avisa.
  const redis = crearRedis(redisUrl, () => undefined);
  try {
    await cerrarSesionesConReintento(redis, id, () => {
      console.error('Aviso: no se pudieron cerrar las sesiones abiertas en Redis; el cambio de contraseña las invalida en su siguiente petición.');
    });
  } finally {
    redis.disconnect();
  }
  return temporal;
}

/** Ejecuta la orden y devuelve el código de salida. La salida estándar solo lleva lo útil. */
export async function ejecutar(argv: string[], env: Record<string, string | undefined>): Promise<number> {
  const args = analizar(argv);
  const esRecuperar = args.recuperar !== undefined;
  const esCrear = args.rol !== undefined || args.usuario !== undefined || args.correo !== undefined;
  if (esRecuperar === esCrear) throw new ErrorUso('Indica --rol y --usuario para crear, o --recuperar <usuario> para recuperar una cuenta.');
  if (!esRecuperar && (args.rol === undefined || args.usuario === undefined)) throw new ErrorUso('Para crear una cuenta hacen falta --rol y --usuario.');

  const config = cargarConfigSistema(env);
  const db = crearDb(config.db.urlSistema, { max: 1 });
  try {
    if (args.recuperar !== undefined) {
      const temporal = await recuperar(db, config.redisUrl, args.recuperar);
      console.log(`Cuenta recuperada: ${args.recuperar}. Se restableció el segundo factor.`);
      console.log(`Contraseña temporal: ${temporal}`);
    } else {
      const temporal = await crear(db, args.rol as string, args.usuario as string, args.correo);
      console.log(`Cuenta creada: ${args.usuario as string} (${args.rol as string}).`);
      console.log(`Contraseña temporal: ${temporal}`);
    }
    console.log('Se muestra una sola vez. En su primer inicio de sesión se pedirá cambiarla e inscribir el segundo factor.');
    return 0;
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
      // Solo el mensaje de los errores propios y los de configuración (que solo nombran variables).
      const conocido = error instanceof ErrorUso || (error instanceof Error && error.name === 'ErrorConfig');
      console.error(conocido ? (error).message : 'No se pudo completar la operación.');
      process.exitCode = 1;
    },
  );
}
