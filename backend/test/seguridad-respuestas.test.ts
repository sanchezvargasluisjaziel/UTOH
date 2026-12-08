import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { obtenerRutas } from '../src/http/ruta.js';
import { COOKIE, montarEntorno, PASS, type Entorno } from './ayuda-importaciones.js';

let env: Entorno;
let empresaId: string;
let tokens: { jefe: string; ing: string; empresa: string };

// Año fuera de los que usan otras pruebas.
const ANIO = 2015;

beforeAll(async () => {
  env = await montarEntorno();
  const empresa = await env.empresaActiva();
  empresaId = empresa.empresaId;
  const sust = await env.sustancia('1');
  await env.cuota(empresaId, sust.id, ANIO, 100);
  await env.sembrar({ empresaId, sustanciaId: sust.id, cantidad: 2, anio: ANIO, estado: 'aprobada' });
  await env.sembrar({ empresaId, sustanciaId: sust.id, cantidad: 1, anio: ANIO, estado: 'pendiente' });
  tokens = {
    jefe: await env.entrar(await env.crearUsuario('jefe')),
    ing: await env.entrar(await env.crearUsuario('ing')),
    empresa: await env.entrar(empresa),
  };
});

afterAll(async () => {
  await env.cerrar();
});

/** Recorre todas las claves y valores, a cualquier profundidad, y devuelve lo que no debería salir. */
function problemas(valor: unknown, ruta: string, excepciones: ReadonlySet<string>): string[] {
  const hallados: string[] = [];
  if (typeof valor === 'string') {
    if (valor.startsWith('$argon2') || valor.startsWith('v1.')) hallados.push(`${ruta}: valor con forma de hash o cifrado`);
  } else if (Array.isArray(valor)) {
    valor.forEach((v, i) => hallados.push(...problemas(v, `${ruta}[${i}]`, excepciones)));
  } else if (valor !== null && typeof valor === 'object') {
    for (const [k, v] of Object.entries(valor)) {
      const aqui = `${ruta}.${k}`;
      if (k === 'hash_contrasena' || k === 'hash' || k === 'secreto_cifrado' || k.endsWith('_cifrado')) hallados.push(`${aqui}: clave prohibida`);
      if (!excepciones.has(k)) hallados.push(...problemas(v, aqui, excepciones));
    }
  }
  return hallados;
}

describe('respuestas limpias', () => {
  it('el detector encuentra lo que busca', () => {
    expect(problemas({ a: [{ secreto_cifrado: 'x' }] }, '', new Set())).toHaveLength(1);
    expect(problemas({ a: { b: '$argon2id$v=19' } }, '', new Set())).toHaveLength(1);
    expect(problemas({ a: 'v1.abc', hash: 1, x_cifrado: 2 }, '', new Set())).toHaveLength(3);
    expect(problemas({ a: 'normal', n: 3 }, '', new Set())).toEqual([]);
  });

  const rutasGet = (): string[] =>
    obtenerRutas(env.app)
      .filter((r) => r.metodo === 'GET' && r.binaria === undefined)
      .map((r) => r.url);

  it('ninguna ruta GET (con sesión de jefe, ing y empresa) devuelve claves o valores de secretos', async () => {
    const urls = rutasGet();
    expect(urls.length).toBeGreaterThan(10);
    const hallados: string[] = [];
    let conDatos = 0;
    for (const [quien, token] of Object.entries(tokens)) {
      for (const url of urls) {
        const real = url.replace(':id', empresaId);
        // El jefe descifra los datos personales de todas las empresas; las que dejaron otras
        // pruebas con otra llave (cada archivo usa la suya) no se pueden descifrar. El ing y la
        // empresa ven esa ruta sin descifrar, y mod-empresas cubre lo que ve el jefe.
        if (quien === 'jefe' && url === '/empresas') continue;
        const r = await env.get(real, quien === 'empresa' && url === '/openapi.json' ? '' : token);
        if (r.statusCode !== 200) {
          expect([403, 404], `${quien} ${real}: ${r.body}`).toContain(r.statusCode);
          continue;
        }
        const cuerpo = r.json<unknown>();
        if (Array.isArray(cuerpo) ? cuerpo.length > 0 : url !== '/salud') conDatos += 1;
        hallados.push(...problemas(cuerpo, `${quien} ${real}`, new Set()));
      }
    }
    expect(hallados).toEqual([]);
    expect(conDatos).toBeGreaterThan(10);
  });

  it('entrar no devuelve secretos ni hashes', async () => {
    const empresa = await env.empresaActiva();
    for (const u of [await env.crearUsuario('jefe'), await env.crearUsuario('admin1'), empresa]) {
      const r = await env.post('/auth/entrar', { usuario: u.usuario, contrasena: PASS });
      expect(r.statusCode).toBe(200);
      expect(problemas(r.json<unknown>(), 'entrar', new Set())).toEqual([]);
      // La cookie de sesión va solo en set-cookie, nunca en el cuerpo.
      const cookie = r.cookies.find((c) => c.name === COOKIE)!;
      expect(r.body).not.toContain(cookie.value);
    }
  });

  it('inscribir devuelve el secreto (única excepción declarada) y nada más sensible', async () => {
    const empresa = await env.empresaActiva();
    const token = await env.entrar(empresa);
    const r = await env.post('/auth/totp/inscribir', {}, token);
    expect(r.statusCode).toBe(200);
    const cuerpo = r.json<{ secreto: string; uri: string }>();
    expect(Object.keys(cuerpo).sort()).toEqual(['secreto', 'uri']);
    expect(problemas(cuerpo, 'inscribir', new Set(['secreto', 'uri']))).toEqual([]);
    expect(r.body).not.toContain(token);
  });
});
