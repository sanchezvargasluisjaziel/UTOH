import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cargarConfigApi, cargarConfigMigrador, cargarConfigSemillasDemo, cargarConfigSistema, ErrorConfig } from '../src/config/index.js';

const hmacValido = Buffer.alloc(32, 7).toString('base64');

const desarrollo: Record<string, string> = {
  ENTORNO: 'desarrollo',
  DATABASE_URL_APP: 'postgresql://utoh_app:clave@127.0.0.1:5433/utoh',
  REDIS_URL: 'redis://utoh:clave@127.0.0.1:6380',
  LLAVE_DATOS_ARCHIVO: 'secretos/llave-datos.bin',
  LLAVE_FIRMA_ARCHIVO: 'secretos/llave-firma.pem',
  HMAC_IP_SECRETO: hmacValido,
  ORIGENES_PERMITIDOS: 'http://127.0.0.1:8080',
};

const produccion: Record<string, string> = {
  ...desarrollo,
  ENTORNO: 'produccion',
  DATABASE_URL_APP: 'postgresql://utoh_app:clave@bd.utoh.gob.hn:5432/utoh?sslmode=verify-full',
  REDIS_URL: 'rediss://utoh:clave@redis.utoh.gob.hn:6380',
  ORIGENES_PERMITIDOS: 'https://utoh.gob.hn',
};

type Cargador = (env: Record<string, string | undefined>) => unknown;

function faltantesDe(env: Record<string, string | undefined>, cargar: Cargador = cargarConfigApi): string[] {
  try {
    cargar(env);
  } catch (e) {
    if (e instanceof ErrorConfig) return e.faltantes;
    throw e;
  }
  throw new Error('se esperaba ErrorConfig');
}

describe('cargarConfigApi', () => {
  it('rechaza si falta ENTORNO', () => {
    const resto: Record<string, string> = { ...desarrollo };
    delete resto['ENTORNO'];
    expect(faltantesDe(resto)).toContain('ENTORNO');
  });

  it('reporta todas las faltantes a la vez', () => {
    expect(faltantesDe({})).toHaveLength(7);
  });

  it('CONFIANZA_PROXY es opcional y apagado por omisión; confía en direcciones de proxy, nunca en todas', () => {
    expect(cargarConfigApi(desarrollo).confiarProxy).toBe(false);
    expect(cargarConfigApi({ ...desarrollo, CONFIANZA_PROXY: 'no' }).confiarProxy).toBe(false);
    // Con true, Fastify tomaría la IP más a la izquierda de X-Forwarded-For, que escribe el cliente.
    expect(cargarConfigApi({ ...desarrollo, CONFIANZA_PROXY: 'si' }).confiarProxy).toEqual(['loopback', 'uniquelocal']);
    expect(cargarConfigApi({ ...desarrollo, CONFIANZA_PROXY: '10.0.0.0/8, 192.168.1.10,fd00::/8' }).confiarProxy)
      .toEqual(['10.0.0.0/8', '192.168.1.10', 'fd00::/8']);
    // Fastify no confía en un número de saltos (no puede validar al proxy inmediato): no se acepta.
    for (const malo of ['quizá', 'true', '1', '2', '10.0.0.0/33', 'fd00::/129', '10.0.0.0/', 'localhost', '10.0.0.1,,10.0.0.2', '0.0.0.0/0', '::/0', '']) {
      expect(faltantesDe({ ...desarrollo, CONFIANZA_PROXY: malo }), malo).toEqual(['CONFIANZA_PROXY']);
    }
  });

  it('rechaza ENTORNO desconocido', () => {
    expect(faltantesDe({ ...desarrollo, ENTORNO: 'production' })).toEqual(['ENTORNO']);
  });

  it('rechaza HMAC_IP_SECRETO de menos de 32 bytes', () => {
    const corto = Buffer.alloc(31, 7).toString('base64');
    expect(faltantesDe({ ...desarrollo, HMAC_IP_SECRETO: corto })).toEqual(['HMAC_IP_SECRETO']);
  });

  it('acepta HMAC_IP_SECRETO en base64url', () => {
    const url = Buffer.alloc(32, 251).toString('base64url');
    const cfg = cargarConfigApi({ ...desarrollo, HMAC_IP_SECRETO: url });
    expect(cfg.hmacIpSecreto.length).toBe(32);
  });

  describe('en produccion exige TLS', () => {
    it('config de produccion valida carga', () => {
      expect(cargarConfigApi(produccion).entorno).toBe('produccion');
    });

    it('rechaza DATABASE_URL_APP sin sslmode=verify-full', () => {
      const url = 'postgresql://utoh_app:clave@bd.utoh.gob.hn:5432/utoh?sslmode=require';
      expect(faltantesDe({ ...produccion, DATABASE_URL_APP: url })).toEqual(['DATABASE_URL_APP']);
    });

    it.each([
      ['sslmode repetido', 'postgresql://utoh_app:clave@bd.utoh.gob.hn:5432/utoh?sslmode=verify-full&sslmode=disable'],
      ['sslmode repetido al reves', 'postgresql://utoh_app:clave@bd.utoh.gob.hn:5432/utoh?sslmode=disable&sslmode=verify-full'],
      ['host por parametro', 'postgresql://utoh_app:clave@bd.utoh.gob.hn:5432/utoh?sslmode=verify-full&host=/tmp'],
      ['ssl por parametro', 'postgresql://utoh_app:clave@bd.utoh.gob.hn:5432/utoh?sslmode=verify-full&ssl=false'],
      ['uselibpqcompat', 'postgresql://utoh_app:clave@bd.utoh.gob.hn:5432/utoh?sslmode=verify-full&uselibpqcompat=true'],
    ])('rechaza URL de BD con %s', (_nombre, url) => {
      expect(faltantesDe({ ...produccion, DATABASE_URL_APP: url })).toEqual(['DATABASE_URL_APP']);
    });

    it('acepta parametros permitidos en la URL de BD', () => {
      const url = 'postgresql://utoh_app:clave@bd.utoh.gob.hn:5432/utoh?sslmode=verify-full&sslrootcert=/etc/ca.pem&application_name=utoh&connect_timeout=5';
      expect(cargarConfigApi({ ...produccion, DATABASE_URL_APP: url }).db.urlApp).toBe(url);
    });

    it('rechaza REDIS_URL con esquema redis://', () => {
      const url = 'redis://utoh:clave@redis.utoh.gob.hn:6380';
      expect(faltantesDe({ ...produccion, REDIS_URL: url })).toEqual(['REDIS_URL']);
    });

    it('rechaza ORIGENES_PERMITIDOS con algun origen http://', () => {
      const o = 'https://utoh.gob.hn,http://otro.gob.hn';
      expect(faltantesDe({ ...produccion, ORIGENES_PERMITIDOS: o })).toEqual(['ORIGENES_PERMITIDOS']);
    });
  });

  it('origenes se separan por coma y se validan como URL de origen sin ruta', () => {
    const cfg = cargarConfigApi({
      ...desarrollo,
      ORIGENES_PERMITIDOS: ' http://127.0.0.1:8080 , https://a.gob.hn ',
    });
    expect(cfg.origenesPermitidos).toEqual(['http://127.0.0.1:8080', 'https://a.gob.hn']);
    for (const malo of ['https://a.gob.hn/x', 'https://a.gob.hn/', 'https://a.gob.hn?q=1', 'no es url', 'https://a.gob.hn,']) {
      expect(faltantesDe({ ...desarrollo, ORIGENES_PERMITIDOS: malo })).toEqual(['ORIGENES_PERMITIDOS']);
    }
  });

  it('rechaza HMAC no canonico, mezclado o la plantilla de .env.example', () => {
    const plantilla = readFileSync('.env.example', 'utf8')
      .split(String.fromCharCode(10))
      .find((l) => l.startsWith('HMAC_IP_SECRETO='))
      ?.slice('HMAC_IP_SECRETO='.length)
      .trim();
    expect(plantilla).toBeTruthy();
    const mezclado = Buffer.alloc(33, 251).toString('base64').replace('/', '_');
    for (const malo of [plantilla as string, mezclado, hmacValido + '!', hmacValido.replace(/=+$/, '') + 'AA', 'cambia-esto-por-32-bytes-aleatorios-en-base64']) {
      expect(faltantesDe({ ...desarrollo, HMAC_IP_SECRETO: malo })).toEqual(['HMAC_IP_SECRETO']);
    }
  });

  it('exige host y contrasena en las URL de BD y Redis', () => {
    expect(faltantesDe({ ...desarrollo, DATABASE_URL_APP: 'postgresql://utoh_app@127.0.0.1:5433/utoh' })).toEqual(['DATABASE_URL_APP']);
    expect(faltantesDe({ ...desarrollo, REDIS_URL: 'redis://127.0.0.1:6380' })).toEqual(['REDIS_URL']);
    expect(faltantesDe({ ...desarrollo, DATABASE_URL_APP: 'postgresql://utoh_app:clave@/utoh' })).toEqual(['DATABASE_URL_APP']);
  });

  it('el mensaje no incluye el valor de HMAC_IP_SECRETO ni de ORIGENES_PERMITIDOS', () => {
    try {
      cargarConfigApi({ ...desarrollo, HMAC_IP_SECRETO: 'secreto-hmac-xyz', ORIGENES_PERMITIDOS: 'https://o.gob.hn/ruta-privada' });
      throw new Error('se esperaba ErrorConfig');
    } catch (e) {
      const m = (e as Error).message;
      expect(e).toBeInstanceOf(ErrorConfig);
      expect(m).not.toContain('secreto-hmac-xyz');
      expect(m).not.toContain('ruta-privada');
      expect(m).toContain('HMAC_IP_SECRETO');
      expect(m).toContain('ORIGENES_PERMITIDOS');
    }
  });

  it('el mensaje de error no incluye valores', () => {
    try {
      cargarConfigApi({
        ...produccion,
        DATABASE_URL_APP: 'postgresql://utoh_app:s3cr3t0@bd.utoh.gob.hn:5432/utoh',
      });
      throw new Error('se esperaba ErrorConfig');
    } catch (e) {
      expect(e).toBeInstanceOf(ErrorConfig);
      expect((e as Error).message).not.toContain('s3cr3t0');
      expect((e as Error).message).toContain('DATABASE_URL_APP');
    }
  });

  it('config valida de desarrollo carga', () => {
    const cfg = cargarConfigApi(desarrollo);
    expect(cfg).toMatchObject({
      entorno: 'desarrollo',
      db: { urlApp: desarrollo.DATABASE_URL_APP },
      redisUrl: desarrollo.REDIS_URL,
      llaveDatosArchivo: desarrollo.LLAVE_DATOS_ARCHIVO,
      llaveFirmaArchivo: desarrollo.LLAVE_FIRMA_ARCHIVO,
      origenesPermitidos: ['http://127.0.0.1:8080'],
    });
    expect(cfg.hmacIpSecreto.equals(Buffer.alloc(32, 7))).toBe(true);
  });
});

describe('la API no carga las credenciales del dueño ni de sistema', () => {
  const dueno = 'postgresql://utoh_dueno:clave-dueno-xyz@127.0.0.1:5433/utoh';
  const sistema = 'postgresql://utoh_sistema:clave-sistema-xyz@127.0.0.1:5433/utoh';

  it('carga sin DATABASE_URL_DUENO ni DATABASE_URL_SISTEMA', () => {
    expect(cargarConfigApi(desarrollo).db).toEqual({ urlApp: desarrollo.DATABASE_URL_APP });
  });

  it('si están en el entorno las ignora: no aparecen en el objeto devuelto', () => {
    const cfg = cargarConfigApi({ ...desarrollo, DATABASE_URL_DUENO: dueno, DATABASE_URL_SISTEMA: sistema });
    expect(Object.keys(cfg.db)).toEqual(['urlApp']);
    const texto = JSON.stringify(cfg);
    expect(texto).not.toContain('clave-dueno-xyz');
    expect(texto).not.toContain('clave-sistema-xyz');
    // Ni siquiera las valida: una URL del dueño inválida no la afecta.
    expect(cargarConfigApi({ ...desarrollo, DATABASE_URL_DUENO: 'no es url' }).entorno).toBe('desarrollo');
  });
});

describe('cargarConfigMigrador, cargarConfigSemillasDemo y cargarConfigSistema', () => {
  const minimo = { ENTORNO: 'desarrollo', DATABASE_URL_DUENO: 'postgresql://utoh_dueno:clave@127.0.0.1:5433/utoh' };
  const prod = { ENTORNO: 'produccion', DATABASE_URL_DUENO: 'postgresql://utoh_dueno:clave@bd.utoh.gob.hn:5432/utoh?sslmode=verify-full' };

  it('el migrador solo pide ENTORNO y DATABASE_URL_DUENO, y solo devuelve eso', () => {
    expect(cargarConfigMigrador(minimo)).toEqual({ entorno: 'desarrollo', db: { urlDueno: minimo.DATABASE_URL_DUENO } });
    expect(cargarConfigMigrador({ ...minimo, ...desarrollo })).toEqual({ entorno: 'desarrollo', db: { urlDueno: minimo.DATABASE_URL_DUENO } });
    expect(faltantesDe({}, cargarConfigMigrador).sort()).toEqual(['DATABASE_URL_DUENO', 'ENTORNO']);
    expect(faltantesDe({ ...minimo, DATABASE_URL_DUENO: 'postgresql://utoh_dueno:@127.0.0.1:5433/utoh' }, cargarConfigMigrador)).toEqual(['DATABASE_URL_DUENO']);
  });

  it('en producción el dueño también exige verify-full y parámetros permitidos', () => {
    expect(cargarConfigMigrador(prod).entorno).toBe('produccion');
    for (const malo of ['postgresql://utoh_dueno:clave@bd.utoh.gob.hn:5432/utoh',
      'postgresql://utoh_dueno:clave@bd.utoh.gob.hn:5432/utoh?sslmode=require',
      'postgresql://utoh_dueno:clave@bd.utoh.gob.hn:5432/utoh?sslmode=verify-full&host=/tmp']) {
      expect(faltantesDe({ ...prod, DATABASE_URL_DUENO: malo }, cargarConfigMigrador)).toEqual(['DATABASE_URL_DUENO']);
    }
  });

  it('las semillas de demostración piden además la llave de datos', () => {
    expect(faltantesDe(minimo, cargarConfigSemillasDemo)).toEqual(['LLAVE_DATOS_ARCHIVO']);
    expect(cargarConfigSemillasDemo({ ...minimo, LLAVE_DATOS_ARCHIVO: 'secretos/llave-datos.bin' }).llaveDatosArchivo).toBe('secretos/llave-datos.bin');
  });

  it('sistema pide ENTORNO, DATABASE_URL_SISTEMA y REDIS_URL con las mismas reglas de producción', () => {
    const url = 'postgresql://utoh_sistema:clave@bd.utoh.gob.hn:5432/utoh?sslmode=verify-full';
    const redis = 'rediss://utoh:clave@redis.utoh.gob.hn:6380';
    expect(cargarConfigSistema({ ENTORNO: 'produccion', DATABASE_URL_SISTEMA: url, REDIS_URL: redis }))
      .toEqual({ entorno: 'produccion', db: { urlSistema: url }, redisUrl: redis });
    expect(faltantesDe({ ENTORNO: 'produccion', DATABASE_URL_SISTEMA: url.replace('verify-full', 'disable'), REDIS_URL: redis }, cargarConfigSistema)).toEqual(['DATABASE_URL_SISTEMA']);
    expect(faltantesDe({ ENTORNO: 'produccion', DATABASE_URL_SISTEMA: url, REDIS_URL: redis.replace('rediss', 'redis') }, cargarConfigSistema)).toEqual(['REDIS_URL']);
    expect(faltantesDe({ ENTORNO: 'desarrollo' }, cargarConfigSistema).sort()).toEqual(['DATABASE_URL_SISTEMA', 'REDIS_URL']);
  });
});
