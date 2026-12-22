import { isIP } from 'node:net';
import { z } from 'zod';

export type Entorno = 'desarrollo' | 'pruebas' | 'produccion';

/**
 * Configuración de la API. Solo lleva la URL de utoh_app: la API nunca carga la credencial del
 * dueño ni la de utoh_sistema (spec §6.3 y §6.5), ni aunque estén en el entorno.
 */
export interface ConfigApi {
  entorno: Entorno;
  db: { urlApp: string };
  redisUrl: string;
  llaveDatosArchivo: string;
  llaveFirmaArchivo: string;
  hmacIpSecreto: Buffer;
  origenesPermitidos: string[];
  /**
   * Direcciones (IP, CIDR o los nombres loopback y uniquelocal) de los proxies inversos de confianza:
   * req.ip sale de X-Forwarded-For solo a través de ellos. false sin CONFIANZA_PROXY o con no. Nunca
   * es true: con true, Fastify tomaría la entrada más a la izquierda, que la escribe el cliente.
   */
  confiarProxy: false | string[];
}

/** Configuración del migrador y de las semillas del catálogo: solo el dueño. */
export interface ConfigMigrador {
  entorno: Entorno;
  db: { urlDueno: string };
}

/** Semillas de demostración: el dueño y la llave de datos para cifrar columnas. */
export interface ConfigSemillasDemo extends ConfigMigrador {
  llaveDatosArchivo: string;
}

/** Scripts de línea de comandos con contexto sistema (crear o recuperar al jefe, lotes). */
export interface ConfigSistema {
  entorno: Entorno;
  db: { urlSistema: string };
  /** Para cerrar las sesiones abiertas de un usuario al recuperarlo. */
  redisUrl: string;
}

/** Importación de un respaldo JSON v2 por consola: lo de sistema más la llave de datos (cifra columnas). */
export type ConfigImportacion = ConfigSistema & { llaveDatosArchivo: string };

/** Error de configuración: solo lleva nombres de variables, nunca valores. */
export class ErrorConfig extends Error {
  readonly faltantes: string[];

  constructor(faltantes: string[]) {
    super(`Configuración inválida o incompleta. Revisa estas variables: ${faltantes.join(', ')}`);
    this.name = 'ErrorConfig';
    this.faltantes = faltantes;
  }
}

const MIN_BYTES_HMAC = 32;
const PARAMETROS_BD_PRODUCCION = new Set(['sslmode', 'sslrootcert', 'application_name', 'connect_timeout']);

function parsearUrl(valor: string): URL | null {
  try {
    return new URL(valor);
  } catch {
    return null;
  }
}

function tieneHostYContrasena(url: URL): boolean {
  return url.hostname !== '' && url.password !== '';
}

function decodificarHmac(valor: string): Buffer | null {
  // Solo forma canonica: base64 con relleno o base64url sin relleno, sin mezclar alfabetos.
  for (const alfabeto of ['base64', 'base64url'] as const) {
    const bytes = Buffer.from(valor, alfabeto);
    if (bytes.toString(alfabeto) === valor) return bytes.length >= MIN_BYTES_HMAC ? bytes : null;
  }
  return null;
}

// Con si se confía en un proxy en el mismo equipo o en la red privada (nginx, un balanceador interno).
const PROXY_POR_OMISION = ['loopback', 'uniquelocal'];

/** Una IP o un CIDR con prefijo válido y que no abarque todas las direcciones (/0). */
function direccionProxyValida(valor: string): boolean {
  const [ip = '', prefijo, ...resto] = valor.split('/');
  const version = isIP(ip);
  if (version === 0 || resto.length > 0) return false;
  if (prefijo === undefined) return true;
  if (!/^\d{1,3}$/.test(prefijo)) return false;
  const n = Number(prefijo);
  return n >= 1 && n <= (version === 4 ? 32 : 128);
}

function confianzaProxy(valor: string | undefined): false | string[] {
  if (valor === undefined || valor === 'no') return false;
  if (valor === 'si') return [...PROXY_POR_OMISION];
  return valor.split(',').map((d) => d.trim());
}

function origenValido(valor: string): boolean {
  const url = parsearUrl(valor);
  return url !== null && url.origin === valor;
}

// Validadores por variable. Las mismas reglas de producción (verify-full, parámetros en lista
// blanca) aplican a TODAS las URL de base de datos, sea de la API, del dueño o de sistema.
function validadores(esProduccion: boolean) {
  const texto = z.string().min(1);

  const urlBd = texto.refine((v) => {
    const url = parsearUrl(v);
    if (url === null || !['postgres:', 'postgresql:'].includes(url.protocol)) return false;
    if (!tieneHostYContrasena(url)) return false;
    if (!esProduccion) return true;
    const claves = [...url.searchParams.keys()];
    if (new Set(claves).size !== claves.length) return false;
    if (!claves.every((k) => PARAMETROS_BD_PRODUCCION.has(k))) return false;
    const modos = url.searchParams.getAll('sslmode');
    return modos.length === 1 && modos[0] === 'verify-full';
  });

  const urlRedis = texto.refine((v) => {
    const url = parsearUrl(v);
    if (url === null || !tieneHostYContrasena(url)) return false;
    return esProduccion ? url.protocol === 'rediss:' : ['redis:', 'rediss:'].includes(url.protocol);
  });

  const origenes = texto.refine((v) => {
    const lista = v.split(',').map((o) => o.trim());
    return lista.every((o) => origenValido(o) && (!esProduccion || o.startsWith('https://')));
  });

  return {
    ENTORNO: z.enum(['desarrollo', 'pruebas', 'produccion']),
    DATABASE_URL_APP: urlBd,
    DATABASE_URL_DUENO: urlBd,
    DATABASE_URL_SISTEMA: urlBd,
    REDIS_URL: urlRedis,
    LLAVE_DATOS_ARCHIVO: texto,
    LLAVE_FIRMA_ARCHIVO: texto,
    HMAC_IP_SECRETO: texto.refine((v) => decodificarHmac(v) !== null),
    ORIGENES_PERMITIDOS: origenes,
    // no, si (proxy en loopback o en la red privada) o una lista de IP o CIDR separadas por coma.
    CONFIANZA_PROXY: texto.refine((v) => v === 'si' || v === 'no' || v.split(',').every((d) => direccionProxyValida(d.trim()))).optional(),
  };
}

type Validadores = ReturnType<typeof validadores>;
type Variable = keyof Validadores;

/**
 * Valida solo las variables pedidas (las demás del entorno se ignoran y no se copian) y
 * devuelve sus valores. Falla cerrado con los nombres, nunca los valores.
 */
function validar<K extends Variable>(env: Record<string, string | undefined>, variables: readonly K[]): z.infer<z.ZodObject<Pick<Validadores, K>>> {
  const todos = validadores(env['ENTORNO'] === 'produccion');
  // eslint-disable-next-line security/detect-object-injection -- k es una llave fija de este archivo, nunca entrada externa
  const forma = Object.fromEntries(variables.map((k) => [k, todos[k]])) as Pick<Validadores, K>;
  const resultado = z.object(forma).safeParse(env);
  if (!resultado.success) {
    const nombres = new Set<string>();
    for (const issue of resultado.error.issues) nombres.add(String(issue.path[0]));
    throw new ErrorConfig([...nombres]);
  }
  return resultado.data;
}

/**
 * Configuración de la API. Es pura: no lee process.env ni archivos. Ninguna variable tiene
 * valor por defecto. No lee DATABASE_URL_DUENO ni DATABASE_URL_SISTEMA.
 */
export function cargarConfigApi(env: Record<string, string | undefined>): ConfigApi {
  const v = validar(env, ['ENTORNO', 'DATABASE_URL_APP', 'REDIS_URL', 'LLAVE_DATOS_ARCHIVO', 'LLAVE_FIRMA_ARCHIVO',
    'HMAC_IP_SECRETO', 'ORIGENES_PERMITIDOS', 'CONFIANZA_PROXY'] as const);
  return {
    entorno: v.ENTORNO,
    db: { urlApp: v.DATABASE_URL_APP },
    redisUrl: v.REDIS_URL,
    llaveDatosArchivo: v.LLAVE_DATOS_ARCHIVO,
    llaveFirmaArchivo: v.LLAVE_FIRMA_ARCHIVO,
    hmacIpSecreto: decodificarHmac(v.HMAC_IP_SECRETO) as Buffer,
    origenesPermitidos: v.ORIGENES_PERMITIDOS.split(',').map((o) => o.trim()),
    confiarProxy: confianzaProxy(v.CONFIANZA_PROXY),
  };
}

/** Configuración del migrador (y de las semillas del catálogo): ENTORNO y la URL del dueño. */
export function cargarConfigMigrador(env: Record<string, string | undefined>): ConfigMigrador {
  const v = validar(env, ['ENTORNO', 'DATABASE_URL_DUENO'] as const);
  return { entorno: v.ENTORNO, db: { urlDueno: v.DATABASE_URL_DUENO } };
}

/** Semillas de demostración: lo del migrador más la llave de datos. */
export function cargarConfigSemillasDemo(env: Record<string, string | undefined>): ConfigSemillasDemo {
  const v = validar(env, ['ENTORNO', 'DATABASE_URL_DUENO', 'LLAVE_DATOS_ARCHIVO'] as const);
  return { entorno: v.ENTORNO, db: { urlDueno: v.DATABASE_URL_DUENO }, llaveDatosArchivo: v.LLAVE_DATOS_ARCHIVO };
}

/** Scripts con contexto sistema: ENTORNO, la URL de utoh_sistema y la de Redis (sesiones). */
export function cargarConfigSistema(env: Record<string, string | undefined>): ConfigSistema {
  const v = validar(env, ['ENTORNO', 'DATABASE_URL_SISTEMA', 'REDIS_URL'] as const);
  return { entorno: v.ENTORNO, db: { urlSistema: v.DATABASE_URL_SISTEMA }, redisUrl: v.REDIS_URL };
}

/** respaldo:importar: ENTORNO, la URL de utoh_sistema, la de Redis y el archivo de la llave de datos. */
export function cargarConfigImportacion(env: Record<string, string | undefined>): ConfigImportacion {
  const v = validar(env, ['ENTORNO', 'DATABASE_URL_SISTEMA', 'REDIS_URL', 'LLAVE_DATOS_ARCHIVO'] as const);
  return { entorno: v.ENTORNO, db: { urlSistema: v.DATABASE_URL_SISTEMA }, redisUrl: v.REDIS_URL, llaveDatosArchivo: v.LLAVE_DATOS_ARCHIVO };
}
