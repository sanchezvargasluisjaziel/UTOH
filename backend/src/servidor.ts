import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cargarConfigApi } from './config/index.js';
import { crearCifrador } from './cripto/cifrado.js';
import { crearDb } from './db/conexion.js';
import { crearFirmadorLocal } from './firma/local.js';
import { crearServidor } from './http/servidor.js';
import { programarVencimientos } from './modulos/registro/vencimientos.js';
import { crearRedis } from './redis.js';

async function main(): Promise<void> {
  // Falla cerrado: si falta o es inválida una variable, lanza con sus nombres (nunca valores).
  const config = cargarConfigApi(process.env);
  /* eslint-disable security/detect-non-literal-fs-filename -- rutas que vienen de la configuración validada, no de peticiones */
  const llaveDatos = await readFile(resolve(config.llaveDatosArchivo));
  const pemFirma = await readFile(resolve(config.llaveFirmaArchivo), 'utf8');
  /* eslint-enable security/detect-non-literal-fs-filename */

  const db = crearDb(config.db.urlApp, { alError: () => console.error('Se perdió una conexión con la base de datos; se abrirá otra.') });
  const redis = crearRedis(config.redisUrl);
  const app = await crearServidor({
    config,
    db,
    redis,
    cifrador: crearCifrador(llaveDatos),
    firmador: crearFirmadorLocal(pemFirma),
  });

  // Vence las solicitudes de registro con el plazo cumplido (cada 60 s, sin mantener vivo el proceso).
  const detenerVencimientos = programarVencimientos(db, () => console.error('No se pudieron vencer las solicitudes de registro.'));

  const cerrar = async (): Promise<void> => {
    detenerVencimientos();
    await app.close();
    await db.destroy();
    redis.disconnect();
  };
  process.once('SIGINT', () => void cerrar());
  process.once('SIGTERM', () => void cerrar());

  await app.listen({ host: process.env['HOST'] ?? '127.0.0.1', port: Number(process.env['PUERTO'] ?? 3000) });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    // Solo el mensaje: ErrorConfig nombra variables y nunca imprime valores.
    console.error(error instanceof Error ? error.message : 'No se pudo iniciar el servidor.');
    process.exitCode = 1;
  });
}
