import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leerSesion } from '../src/auth/sesiones.js';
import { hex, montarEntorno, PASS, type Entorno } from './ayuda-importaciones.js';
import { urlPruebas } from './ayuda.js';

const RAIZ = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TEMPORAL = /[A-Za-z0-9_-]{16}/;
let env: Entorno;

beforeAll(async () => {
  env = await montarEntorno();
});

afterAll(async () => {
  await env.cerrar();
});

interface Resultado {
  codigo: number | null;
  salida: string;
  error: string;
}

/** Corre scripts/usuario-crear.ts como proceso aparte, con un entorno mínimo y explícito. */
function correr(args: string[], entorno: Record<string, string | undefined> = {}): Promise<Resultado> {
  const base: Record<string, string | undefined> = {
    PATH: process.env['PATH'],
    SystemRoot: process.env['SystemRoot'],
    ENTORNO: 'pruebas',
    DATABASE_URL_SISTEMA: urlPruebas('sistema'),
    REDIS_URL: process.env['REDIS_URL'],
    ...entorno,
  };
  const limpio = Object.fromEntries(Object.entries(base).filter(([, v]) => v !== undefined)) as Record<string, string>;
  return new Promise((listo, falla) => {
    const hijo = spawn(process.execPath, ['--import', 'tsx', 'scripts/usuario-crear.ts', ...args], { cwd: RAIZ, env: limpio });
    let salida = '';
    let error = '';
    hijo.stdout.on('data', (d: Buffer) => (salida += d.toString()));
    hijo.stderr.on('data', (d: Buffer) => (error += d.toString()));
    hijo.on('error', falla);
    hijo.on('close', (codigo) => listo({ codigo, salida, error }));
  });
}

const temporalDe = (salida: string): string => {
  const linea = salida.split('\n').find((l) => l.startsWith('Contraseña temporal: '));
  expect(linea, 'la salida trae la contraseña temporal').toBeDefined();
  const t = (linea as string).slice('Contraseña temporal: '.length).trim();
  expect(t).toMatch(/^[A-Za-z0-9_-]{16}$/);
  return t;
};

const nombre = (rol: string): string => `cli-${rol}-${hex(5)}`;

interface FilaUsuario {
  id: string;
  rol: string;
  requiere_mfa: boolean;
  debe_cambiar_contrasena: boolean;
  activo: boolean;
  hash_contrasena: string;
  correo: string | null;
}
const usuarioDe = async (usuario: string): Promise<FilaUsuario | undefined> =>
  (await env.consulta<FilaUsuario>(sql`select id, rol, requiere_mfa, debe_cambiar_contrasena, activo, hash_contrasena, correo
    from utoh.usuarios where usuario = ${usuario}`))[0];
const seguridadDe = (usuario: string) =>
  env.consulta<{ accion: string; usuario_id: string | null; detalle: Record<string, string> }>(
    sql`select accion, usuario_id, detalle from utoh.bitacora where tipo = 'seguridad' and detalle ->> 'usuario' = ${usuario} order by n`,
  );

describe('npm run usuario:crear -- --rol ... --usuario ...', () => {
  it('crea un jefe con segundo factor obligatorio y cambio de contraseña pendiente, e imprime la temporal una vez', async () => {
    const usuario = nombre('jefe');
    const r = await correr(['--rol', 'jefe', '--usuario', usuario, '--correo', `${usuario}@utoh.test`]);
    expect(r.codigo, r.error).toBe(0);
    const temporal = temporalDe(r.salida);
    expect(r.salida.split(temporal)).toHaveLength(2); // aparece una sola vez
    expect(r.error).not.toContain(temporal);

    const fila = await usuarioDe(usuario);
    expect(fila).toMatchObject({ rol: 'jefe', requiere_mfa: true, debe_cambiar_contrasena: true, activo: true, correo: `${usuario}@utoh.test` });
    expect(fila!.hash_contrasena.startsWith('$argon2id$')).toBe(true);
    expect(fila!.hash_contrasena).not.toContain(temporal);

    const filas = await seguridadDe(usuario);
    expect(filas).toHaveLength(1);
    expect(filas[0]!.usuario_id).toBeNull();
    expect(JSON.stringify(filas)).not.toContain(temporal);

    const entrada = await env.post('/auth/entrar', { usuario, contrasena: temporal });
    expect(entrada.statusCode).toBe(200);
    expect(entrada.json<{ estado: string }>().estado).toBe('cambiar_contrasena');
  }, 60_000);

  it('el personal queda con requiere_mfa (ing, admin1)', async () => {
    for (const rol of ['ing', 'admin1']) {
      const usuario = nombre(rol);
      const r = await correr(['--rol', rol, '--usuario', usuario]);
      expect(r.codigo, r.error).toBe(0);
      expect(await usuarioDe(usuario)).toMatchObject({ rol, requiere_mfa: true, debe_cambiar_contrasena: true });
    }
  }, 60_000);

  it('un usuario repetido, un rol que no es de personal o argumentos faltantes salen con código distinto de cero sin crear nada', async () => {
    const usuario = nombre('ing');
    expect((await correr(['--rol', 'ing', '--usuario', usuario])).codigo).toBe(0);
    const repetido = await correr(['--rol', 'ing', '--usuario', usuario]);
    expect(repetido.codigo).not.toBe(0);
    expect(repetido.salida).not.toMatch(TEMPORAL);

    const empresa = nombre('empresa');
    expect((await correr(['--rol', 'empresa', '--usuario', empresa])).codigo).not.toBe(0);
    expect(await usuarioDe(empresa)).toBeUndefined();
    expect((await correr(['--rol', 'jefe'])).codigo).not.toBe(0);
    expect((await correr([])).codigo).not.toBe(0);
    expect((await correr(['--rol', 'jefe', '--usuario', nombre('jefe'), '--recuperar', 'x'])).codigo).not.toBe(0);
  }, 90_000);

  it('con ENTORNO ausente sale con código distinto de cero y no toca la base', async () => {
    const usuario = nombre('jefe');
    const r = await correr(['--rol', 'jefe', '--usuario', usuario], { ENTORNO: undefined });
    expect(r.codigo).not.toBe(0);
    expect(r.error).toContain('ENTORNO');
    expect(r.salida).not.toMatch(TEMPORAL);
    expect(await usuarioDe(usuario)).toBeUndefined();
  }, 30_000);
});

describe('npm run usuario:crear -- --recuperar <usuario>', () => {
  it('cambia el hash, borra el TOTP, cierra las sesiones y obliga a cambiar la contraseña', async () => {
    const jefe = await env.crearUsuario('jefe');
    const token = await env.entrar(jefe);
    expect(await leerSesion(env.redis, token)).not.toBeNull();
    const antes = await usuarioDe(jefe.usuario);
    expect(antes!.debe_cambiar_contrasena).toBe(false);

    const r = await correr(['--recuperar', jefe.usuario]);
    expect(r.codigo, r.error).toBe(0);
    const temporal = temporalDe(r.salida);
    expect(r.salida.split(temporal)).toHaveLength(2);

    const despues = await usuarioDe(jefe.usuario);
    expect(despues!.hash_contrasena).not.toBe(antes!.hash_contrasena);
    expect(despues!.debe_cambiar_contrasena).toBe(true);
    expect(despues!.rol).toBe('jefe');
    expect((await env.consulta(sql`select 1 from utoh.mfa_totp where usuario_id = ${jefe.id}::uuid`))).toHaveLength(0);

    expect(await leerSesion(env.redis, token)).toBeNull();
    expect((await env.get('/auth/yo', token)).statusCode).toBe(401);
    expect((await env.post('/auth/entrar', { usuario: jefe.usuario, contrasena: PASS })).statusCode).toBe(401);
    const entrada = await env.post('/auth/entrar', { usuario: jefe.usuario, contrasena: temporal });
    expect(entrada.json<{ estado: string }>().estado).toBe('cambiar_contrasena');

    const filas = await seguridadDe(jefe.usuario);
    expect(filas).toHaveLength(1);
    expect(JSON.stringify(filas)).not.toContain(temporal);
  }, 60_000);

  it('un usuario inexistente sale con código distinto de cero', async () => {
    const r = await correr(['--recuperar', nombre('nadie')]);
    expect(r.codigo).not.toBe(0);
    expect(r.salida).not.toMatch(TEMPORAL);
  }, 30_000);
});
