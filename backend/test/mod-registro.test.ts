import { createHmac, generateKeyPairSync, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashContrasena, verificarContrasena } from '../src/auth/contrasenas.js';
import { crearSesion, huellaCredencial } from '../src/auth/sesiones.js';
import { codigoEn, generarSecreto, guardarSecreto, pasoActual } from '../src/auth/totp.js';
import { cargarConfigApi, type ConfigApi } from '../src/config/index.js';
import { LLAVE_DATOS_PRUEBAS } from './llave.js';
import { crearCifrador, type Cifrador } from '../src/cripto/cifrado.js';
import { conContexto } from '../src/db/contexto.js';
import type { BD, RolUsuario } from '../src/db/tipos.js';
import { crearFirmadorLocal } from '../src/firma/local.js';
import { crearServidor } from '../src/http/servidor.js';
import { vencerAhora } from '../src/modulos/registro/vencimientos.js';
import { crearRedis } from '../src/redis.js';
import { cargarEnv, cerrarTodas, dbComo, urlPruebas } from './ayuda.js';

const ORIGEN = 'http://127.0.0.1:8080';
const COOKIE = '__Host-utoh_sesion';
const PASS = 'caballo correcto batería grapa';
const CLAVE_REGISTRO = 'caballo correcto con registro';
const SISTEMA = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null } as const;
const GENERICO = 'No se pudo completar el registro con esos datos.';
const NO_PERMISO = 'No tienes permiso para esta acción.';

let app: FastifyInstance;
let redis: Redis;
let config: ConfigApi;
let dueno: Kysely<BD>;
let dbApp: Kysely<BD>;
let cifrador: Cifrador;
let desfase = 0;
let contadorIp = 0;
const baseIp = randomBytes(2);
const ip = (): string => {
  contadorIp += 1;
  return `${11 + (baseIp[0]! % 200)}.${baseIp[1]!}.${Math.floor(contadorIp / 250) % 250}.${contadorIp % 250}`;
};

const hex = (n = 4): string => randomBytes(n).toString('hex');
const usados = new Set<string>();
// RTN aleatorio de 14 dígitos que ninguna otra prueba usa (prefijo 0801-2097).
function rtnAleatorio(): string {
  for (;;) {
    const r = `0801-2097-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
    if (!usados.has(r)) {
      usados.add(r);
      return r;
    }
  }
}

async function consulta<T = Record<string, unknown>>(q: RawBuilder<unknown>): Promise<T[]> {
  return conContexto(dueno, SISTEMA, async (trx) => (await q.execute(trx)).rows as T[]);
}

interface DatosRegistro {
  nombre: string;
  rtn: string;
  correo: string;
  representante: string;
  telefono: string;
  direccion: string;
  contrasena: string;
  apartados: string[];
}

function datos(extra: Partial<DatosRegistro> = {}): DatosRegistro {
  return {
    nombre: `Empresa t9 ${hex(6)}`,
    rtn: rtnAleatorio(),
    correo: `t9.${hex(6)}@ejemplo.hn`,
    representante: 'Ana Pérez',
    telefono: '9999-0000',
    direccion: 'Col. Palmira, Tegucigalpa',
    contrasena: CLAVE_REGISTRO,
    apartados: ['1'],
    ...extra,
  };
}

const tokenDe = (r: { cookies: { name: string; value: string }[] }): string => r.cookies.find((c) => c.name === COOKIE)?.value ?? '';

function peticion(metodo: 'GET' | 'POST', url: string, cuerpo?: unknown, token?: string, remoteAddress = ip()) {
  return app.inject({
    method: metodo,
    url: `/api/v1${url}`,
    headers: { origin: ORIGEN, ...(token ? { cookie: `${COOKIE}=${token}` } : {}) },
    ...(cuerpo === undefined ? {} : { payload: cuerpo as object }),
    remoteAddress,
  });
}
const post = (url: string, cuerpo: unknown, token?: string, remoteAddress?: string) => peticion('POST', url, cuerpo, token, remoteAddress);
const get = (url: string, token?: string) => peticion('GET', url, undefined, token);

const codigo = (secreto: string, delta = 0): string => codigoEn(secreto, pasoActual(new Date()) + delta);

interface Usuario {
  id: string;
  usuario: string;
  secreto: string | null;
  empresaId: string | null;
}

async function crearUsuario(rol: RolUsuario, empresaId: string | null = null): Promise<Usuario> {
  const usuario = `t9-${rol}-${hex()}`;
  const id = randomUUID();
  const hash = await hashContrasena(PASS);
  const mfa = rol !== 'empresa';
  const secreto = mfa ? generarSecreto() : null;
  await conContexto(dueno, SISTEMA, async (trx) => {
    await sql`insert into utoh.usuarios (id, usuario, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)
      values (${id}::uuid, ${usuario}, ${hash}, ${rol}, ${empresaId}::uuid, true, ${mfa}, false)`.execute(trx);
    if (secreto) await guardarSecreto(trx, cifrador, id, secreto);
  });
  return { id, usuario, secreto, empresaId };
}

// Entra con contraseña y, si hace falta, con el código del paso actual; devuelve la cookie de la sesión completa.
async function entrar(u: Usuario): Promise<string> {
  const e = await post('/auth/entrar', { usuario: u.usuario, contrasena: PASS });
  if (!u.secreto) return tokenDe(e);
  const t = await post('/auth/totp', { codigoTotp: codigo(u.secreto) }, tokenDe(e));
  return tokenDe(t);
}

// Empresa activa con su usuario y un apartado aprobado (los demás se piden en cada prueba).
async function empresaActiva(aprobado = '1'): Promise<Usuario & { empresaId: string; nombre: string }> {
  const empresaId = randomUUID();
  const nombre = `Activa t9 ${hex(6)}`;
  await conContexto(dueno, SISTEMA, async (trx) => {
    await sql`insert into utoh.empresas (id, nombre, rtn, estado) values (${empresaId}::uuid, ${nombre}, ${rtnAleatorio()}, 'activa')`.execute(trx);
    await sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado, estado, resuelta_en)
      values (${`SOL-REG-2097-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`}, ${empresaId}::uuid, ${aprobado}, 'pendiente', null)`.execute(trx);
    await sql`update utoh.solicitudes_registro set estado = 'aprobada' where empresa_id = ${empresaId}::uuid`.execute(trx);
  });
  const u = await crearUsuario('empresa', empresaId);
  return { ...u, empresaId, nombre };
}

interface FilaSolicitud {
  id: string;
  folio: string;
  estado: string;
  apartado: string;
  empresa_id: string;
}

async function solicitudesDe(empresaId: string): Promise<FilaSolicitud[]> {
  return consulta<FilaSolicitud>(sql`select id, folio, estado, apartado, empresa_id from utoh.solicitudes_registro where empresa_id = ${empresaId}::uuid order by apartado`);
}

// Registra una empresa por la API y devuelve su solicitud del apartado 1.
async function registrarEmpresa(extra: Partial<DatosRegistro> = {}): Promise<{ d: DatosRegistro; empresaId: string; solicitudId: string; folio: string; usuario: string }> {
  const d = datos(extra);
  const r = await post('/registro', d);
  expect(r.statusCode).toBe(201);
  const e = await consulta<{ id: string }>(sql`select id from utoh.empresas where correo = ${d.correo}`);
  const empresaId = e[0]!.id;
  const s = (await solicitudesDe(empresaId))[0]!;
  return { d, empresaId, solicitudId: s.id, folio: s.folio, usuario: (r.json<{ usuario: string }>()).usuario };
}

beforeAll(async () => {
  cargarEnv();
  config = cargarConfigApi({ ...process.env, ENTORNO: 'pruebas', DATABASE_URL_APP: urlPruebas('app'), ORIGENES_PERMITIDOS: ORIGEN });
  redis = crearRedis(config.redisUrl);
  dueno = dbComo('dueno');
  dbApp = dbComo('app');
  cifrador = crearCifrador(LLAVE_DATOS_PRUEBAS);
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  app = await crearServidor({
    config,
    db: dbComo('app'),
    redis,
    cifrador,
    firmador: crearFirmadorLocal(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()),
    reloj: () => new Date(Date.now() + desfase),
  });
});

afterAll(async () => {
  await app.close();
  await redis.quit();
  await cerrarTodas();
});

describe('POST /registro: validaciones del frontend', () => {
  const casos: [string, Partial<DatosRegistro>, string][] = [
    ['nombre de un carácter', { nombre: 'A' }, 'El nombre de la empresa es obligatorio (mínimo 2 caracteres).'],
    ['nombre de 121 caracteres', { nombre: 'x'.repeat(121) }, 'El nombre de la empresa no puede exceder 120 caracteres.'],
    ['RTN vacío', { rtn: '' }, 'El RTN es obligatorio.'],
    ['RTN con letras', { rtn: 'abc' }, 'El RTN solo puede contener números y guiones.'],
    ['RTN corto', { rtn: '1234' }, 'El RTN debe tener 14 dígitos (formato 0000-0000-000000).'],
    ['representante en blanco', { representante: '   ' }, 'El representante legal es obligatorio.'],
    ['correo vacío', { correo: '' }, 'El correo es obligatorio.'],
    ['correo sin formato', { correo: 'sin-arroba' }, 'Escribe un correo con formato válido.'],
    ['teléfono vacío', { telefono: '' }, 'El teléfono es obligatorio.'],
    ['dirección vacía', { direccion: '' }, 'La dirección es obligatoria.'],
    ['contraseña corta', { contrasena: 'corta' }, 'La contraseña debe tener entre 12 y 128 caracteres.'],
    ['contraseña común', { contrasena: 'contraseña123' }, 'Esa contraseña es demasiado común. Elige otra.'],
    ['sin apartados', { apartados: [] }, 'Elige un apartado.'],
    ['solo apartados inexistentes', { apartados: ['9'] }, 'Elige un apartado.'],
    ['dos apartados', { apartados: ['1', '2'] }, 'Solo puedes solicitar un apartado al registrarte. Los demás los solicitas desde tu cuenta cuando se apruebe tu registro.'],
    ['los tres apartados', { apartados: ['3', '1', '2'] }, 'Solo puedes solicitar un apartado al registrarte. Los demás los solicitas desde tu cuenta cuando se apruebe tu registro.'],
    ['un apartado y uno inexistente', { apartados: ['1', '9'] }, 'Solo puedes solicitar un apartado al registrarte. Los demás los solicitas desde tu cuenta cuando se apruebe tu registro.'],
  ];
  it.each(casos)('%s', async (_nombre, cambio, mensaje) => {
    const d = datos(cambio);
    const r = await post('/registro', d);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: mensaje });
    expect(await consulta(sql`select 1 from utoh.empresas where correo = ${d.correo}`)).toHaveLength(0);
  });

  it('un campo de más o de otro tipo da 400 Datos inválidos.', async () => {
    const extra = await post('/registro', { ...datos(), estado: 'activa' });
    expect(extra.statusCode).toBe(400);
    expect(extra.json()).toEqual({ error: 'Datos inválidos.' });
    const tipo = await post('/registro', { ...datos(), apartados: 'uno' });
    expect(tipo.statusCode).toBe(400);
  });
});

describe('POST /registro: alta', () => {
  it('crea la empresa pendiente, su usuario inactivo, una solicitud de su apartado y cifra los datos personales', async () => {
    // El mismo apartado repetido cuenta como uno.
    const d = datos({ nombre: `  Compañía   Ñandú ${hex()}  `, correo: `T9.${hex(6)}@Ejemplo.HN`, apartados: ['3', '3'] });
    const r = await post('/registro', d);
    expect(r.statusCode).toBe(201);
    const cuerpo = r.json<{ folios: string[]; usuario: string }>();
    expect(Object.keys(cuerpo).sort()).toEqual(['folios', 'usuario']);
    expect(cuerpo.folios).toHaveLength(1);
    expect(cuerpo.usuario).toMatch(/^compania\.nandu\.[0-9a-f]{8}(\.[0-9])?$/);

    const correo = d.correo.toLowerCase();
    const [e] = await consulta<{ id: string; nombre: string; rtn: string; estado: string; representante_cifrado: string; telefono_cifrado: string; direccion_cifrado: string }>(
      sql`select id, nombre, rtn, estado, representante_cifrado, telefono_cifrado, direccion_cifrado from utoh.empresas where correo = ${correo}`,
    );
    expect(e).toMatchObject({ nombre: d.nombre.trim().replace(/\s+/g, ' '), rtn: d.rtn, estado: 'pendiente' });
    for (const [col, ctx, valor] of [
      [e!.representante_cifrado, 'representante', d.representante],
      [e!.telefono_cifrado, 'telefono', d.telefono],
      [e!.direccion_cifrado, 'direccion', d.direccion],
    ] as const) {
      expect(col.startsWith('v1.')).toBe(true);
      expect(cifrador.descifrar(col, `empresas.${ctx}.${e!.id}`)).toBe(valor);
    }
    expect(JSON.stringify(r.json())).not.toContain(e!.id);

    const [u] = await consulta<{ usuario: string; activo: boolean; correo: string; rol: string }>(
      sql`select usuario::text as usuario, activo, correo::text as correo, rol from utoh.usuarios where empresa_id = ${e!.id}::uuid`,
    );
    expect(u).toEqual({ usuario: cuerpo.usuario, activo: false, correo, rol: 'empresa' });

    const sol = await solicitudesDe(e!.id);
    expect(sol.map((s) => [s.apartado, s.estado])).toEqual([['3', 'pendiente']]);
    expect(sol.map((s) => s.folio)).toEqual(cuerpo.folios);
    const bit = await consulta<{ tipo: string; apartado: string }>(sql`select tipo, apartado from utoh.bitacora where empresa_id = ${e!.id}::uuid order by apartado`);
    expect(bit).toEqual([{ tipo: 'registro', apartado: '3' }]);
    // No se puede entrar hasta que se apruebe un apartado.
    const entrada = await post('/auth/entrar', { usuario: cuerpo.usuario, contrasena: d.contrasena });
    expect(entrada.statusCode).toBe(401);
  });

  it('el usuario sigue el nombre y toma sufijo .2 si ya existe', async () => {
    const suf = hex();
    const a = await post('/registro', datos({ nombre: `Compañía ${suf}` }));
    const b = await post('/registro', datos({ nombre: `Compania ${suf}` }));
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect((a.json<{ usuario: string }>()).usuario).toBe(`compania.${suf}`);
    expect((b.json<{ usuario: string }>()).usuario).toBe(`compania.${suf}.2`);
  });

  it('nombre repetido: usa el mensaje del frontend con el nombre', async () => {
    const previa = await registrarEmpresa();
    const r = await post('/registro', datos({ nombre: `  ${previa.d.nombre.toUpperCase()} ` }));
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: `Ya existe una empresa llamada "${previa.d.nombre.toUpperCase()}".` });
  });

  it('RTN repetido (escrito sin guiones): mensaje del frontend con el RTN formateado', async () => {
    const previa = await registrarEmpresa();
    const r = await post('/registro', datos({ rtn: previa.d.rtn.replaceAll('-', ' ') }));
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: `El RTN "${previa.d.rtn}" ya está registrado en otra empresa.` });
  });

  it('correo repetido (incluso con otras mayúsculas): mensaje genérico, sin revelar el correo', async () => {
    const previa = await registrarEmpresa();
    const r = await post('/registro', datos({ correo: previa.d.correo.toUpperCase() }));
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: GENERICO });
  });

  it('un fallo de base no deja empresa ni solicitudes a medias', async () => {
    const previa = await registrarEmpresa();
    const d = datos({ rtn: previa.d.rtn, apartados: ['2'] });
    const r = await post('/registro', d);
    expect(r.statusCode).toBe(409);
    expect(await consulta(sql`select 1 from utoh.empresas where correo = ${d.correo}`)).toHaveLength(0);
    expect(await solicitudesDe(previa.empresaId)).toHaveLength(1);
  });

  it('empresa dada de baja con ese RTN o correo: pide comunicarse con la UTOH', async () => {
    const rtn = rtnAleatorio();
    const correo = `baja.${hex()}@ejemplo.hn`;
    await consulta(sql`insert into utoh.empresas (nombre, rtn, correo, estado, activo, baja_motivo, baja_en)
      values (${`Baja t9 ${hex()}`}, ${rtn}, ${correo}, 'baja', false, 'cierre', now())`);
    for (const cambio of [{ rtn }, { correo }]) {
      const r = await post('/registro', datos(cambio));
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: 'Tu empresa está dada de baja. Comunícate con la UTOH.' });
    }
  });

  it('registrar de nuevo una empresa sin_registro no la modifica y no devuelve su usuario ni su id', async () => {
    const empresaId = randomUUID();
    const rtn = rtnAleatorio();
    const viejo = `viejo.${hex()}`;
    const hashViejo = await hashContrasena(PASS);
    await conContexto(dueno, SISTEMA, async (trx) => {
      await sql`insert into utoh.empresas (id, nombre, rtn, estado) values (${empresaId}::uuid, ${`Vieja t9 ${hex()}`}, ${rtn}, 'sin_registro')`.execute(trx);
      await sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)
        values (${viejo}, ${hashViejo}, 'empresa', ${empresaId}::uuid, false, false, false)`.execute(trx);
    });
    const antes = await consulta<{ nombre: string }>(sql`select nombre from utoh.empresas where id = ${empresaId}::uuid`);
    const d = datos({ rtn: rtn.replaceAll('-', ''), nombre: `Nueva razón ${hex()}`, apartados: ['2'] });
    const r = await post('/registro', d);
    expect(r.statusCode).toBe(201);
    const cuerpo = r.json<{ folios: string[]; usuario: string | null; mensaje: string }>();
    expect(cuerpo.usuario).toBeNull();
    expect(cuerpo.mensaje).toBe('Tu solicitud quedó registrada. Al aprobarse podrás entrar con tu usuario anterior y la contraseña que acabas de elegir.');
    expect(JSON.stringify(cuerpo)).not.toContain(empresaId);
    expect(JSON.stringify(cuerpo)).not.toContain(viejo);
    expect(Object.keys(cuerpo).sort()).toEqual(['folios', 'mensaje', 'usuario']);
    const [e] = await consulta<{ estado: string; nombre: string }>(sql`select estado, nombre from utoh.empresas where id = ${empresaId}::uuid`);
    expect(e).toEqual({ estado: 'sin_registro', nombre: antes[0]!.nombre });
    expect((await solicitudesDe(empresaId)).map((s) => s.estado)).toEqual(['pendiente']);
  });

  it('el 6.º registro desde la misma IP en una hora da 429 y no escribe nada', async () => {
    const mia = `${11 + (baseIp[0]! % 200)}.${baseIp[1]!}.251.${randomInt(1, 250)}`;
    for (let i = 0; i < 5; i += 1) {
      const r = await post('/registro', datos(), undefined, mia);
      expect(r.statusCode).toBe(201);
    }
    const d = datos();
    const sexto = await post('/registro', d, undefined, mia);
    expect(sexto.statusCode).toBe(429);
    expect(sexto.json()).toEqual({ error: 'Demasiados registros desde esta conexión. Intenta más tarde.' });
    const espera = Number(sexto.headers['retry-after']);
    expect(espera).toBeGreaterThan(3500);
    expect(espera).toBeLessThanOrEqual(3600);
    expect(await consulta(sql`select 1 from utoh.empresas where correo = ${d.correo}`)).toHaveLength(0);
    // Otra IP no se ve afectada.
    expect((await post('/registro', datos())).statusCode).toBe(201);
    const llave = `utoh:registro_ip:${createHmac('sha256', config.hmacIpSecreto).update(mia).digest('hex')}`;
    expect(await redis.ttl(llave)).toBeGreaterThan(0);
  });

  it('las direcciones IPv6 de un mismo /64 comparten el límite', async () => {
    const red = `2001:db8:${randomInt(1, 0xffff).toString(16)}:${randomInt(1, 0xffff).toString(16)}`;
    for (let i = 1; i <= 5; i += 1) expect((await post('/registro', datos(), undefined, `${red}::${i}`)).statusCode).toBe(201);
    expect((await post('/registro', datos(), undefined, `${red}:0:0:0:6`)).statusCode).toBe(429);
    // Otro /64 no se ve afectado.
    expect((await post('/registro', datos(), undefined, `2001:db8:${randomInt(1, 0xffff).toString(16)}:1::1`)).statusCode).toBe(201);
  });
});

describe('GET /registro/solicitudes', () => {
  it('la empresa solo ve las suyas; vencida aparece como vencida aunque la tarea no la haya barrido', async () => {
    const e1 = await empresaActiva('1');
    const e2 = await empresaActiva('1');
    const t = await entrar(e1);
    const r = await get('/registro/solicitudes', t);
    expect(r.statusCode).toBe(200);
    const lista = r.json<{ id: string; empresaId: string; empresaNombre: string; estado: string }[]>();
    expect(lista.length).toBeGreaterThan(0);
    expect(lista.every((s) => s.empresaId === e1.empresaId)).toBe(true);
    expect(lista[0]).toMatchObject({ empresaNombre: e1.nombre, estado: 'aprobada', apartado: '1', resueltaEn: expect.any(String) as string, motivo: null });
    expect(Object.keys(lista[0]!).sort()).toEqual(['anterior', 'apartado', 'creadaEn', 'empresaId', 'empresaNombre', 'estado', 'folio', 'id', 'motivo', 'propuesta', 'resolucion', 'resueltaEn', 'reutiliza', 'revision', 'venceEn']);
    expect(lista[0]).toMatchObject({ reutiliza: false, anterior: null, propuesta: null });
    expect((await solicitudesDe(e2.empresaId)).length).toBe(1);

    const reg = await registrarEmpresa();
    await envejecer([reg.solicitudId]);
    const jefe = await crearUsuario('jefe');
    const tj = await entrar(jefe);
    const todas = await get(`/registro/solicitudes?estado=vencida`, tj);
    const fila = (todas.json<{ id: string; estado: string }[]>()).find((s) => s.id === reg.solicitudId);
    expect(fila?.estado).toBe('vencida');
    // La base sigue con pendiente: aún no la barrió la tarea.
    expect((await solicitudesDe(reg.empresaId))[0]!.estado).toBe('pendiente');
    const pendientes = await get('/registro/solicitudes?estado=pendiente', tj);
    expect((pendientes.json<{ id: string }[]>()).some((s) => s.id === reg.solicitudId)).toBe(false);
  });

  it('un admin ve solo su apartado; pedir otro apartado o ser ing da 403', async () => {
    const admin = await crearUsuario('admin2');
    const ta = await entrar(admin);
    const reg = await registrarEmpresa({ apartados: ['2'] });
    const r = await get('/registro/solicitudes', ta);
    expect(r.statusCode).toBe(200);
    const lista = r.json<{ apartado: string; empresaId: string }[]>();
    expect(lista.every((s) => s.apartado === '2')).toBe(true);
    expect(lista.some((s) => s.empresaId === reg.empresaId)).toBe(true);
    const otro = await get('/registro/solicitudes?apartado=1', ta);
    expect(otro.statusCode).toBe(403);
    expect(otro.json()).toEqual({ error: NO_PERMISO });
    const ing = await crearUsuario('ing');
    const ti = await entrar(ing);
    expect((await get('/registro/solicitudes', ti)).statusCode).toBe(403);
    expect((await get('/registro/solicitudes')).statusCode).toBe(401);
  });
});

describe('POST /registro/apartados', () => {
  it('crea una solicitud pendiente del apartado adicional y la bitácora', async () => {
    const e = await empresaActiva('1');
    const t = await entrar(e);
    const r = await post('/registro/apartados', { apartado: '2' }, t);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ empresaId: e.empresaId, empresaNombre: e.nombre, apartado: '2', estado: 'pendiente', resueltaEn: null, motivo: null });
    expect((await solicitudesDe(e.empresaId)).map((s) => [s.apartado, s.estado])).toEqual([['1', 'aprobada'], ['2', 'pendiente']]);
    const bit = await consulta<{ tipo: string; apartado: string; usuario_id: string }>(sql`select tipo, apartado, usuario_id from utoh.bitacora where empresa_id = ${e.empresaId}::uuid and tipo = 'registro'`);
    expect(bit).toEqual([{ tipo: 'registro', apartado: '2', usuario_id: e.id }]);
  });

  it('mensajes del frontend: ya aprobado, ya pendiente, apartado no válido, sin permiso', async () => {
    const e = await empresaActiva('1');
    const t = await entrar(e);
    const aprobado = await post('/registro/apartados', { apartado: '1' }, t);
    expect(aprobado.statusCode).toBe(409);
    expect(aprobado.json()).toEqual({ error: 'Tu empresa ya tiene aprobado este apartado.' });
    expect((await post('/registro/apartados', { apartado: '3' }, t)).statusCode).toBe(201);
    const pendiente = await post('/registro/apartados', { apartado: '3' }, t);
    expect(pendiente.statusCode).toBe(409);
    expect(pendiente.json()).toEqual({ error: 'Ya tienes una solicitud pendiente para este apartado.' });
    const malo = await post('/registro/apartados', { apartado: '7' }, t);
    expect(malo.statusCode).toBe(400);
    expect(malo.json()).toEqual({ error: 'Apartado no válido.' });
    const jefe = await crearUsuario('jefe');
    const sinPermiso = await post('/registro/apartados', { apartado: '2' }, await entrar(jefe));
    expect(sinPermiso.statusCode).toBe(403);
    expect(sinPermiso.json()).toEqual({ error: NO_PERMISO });
  });

  it('una empresa dada de baja no puede solicitar apartados', async () => {
    const e = await empresaActiva('1');
    const t = await entrar(e);
    await consulta(sql`update utoh.empresas set estado = 'baja', activo = false, baja_motivo = 'x', baja_en = now() where id = ${e.empresaId}::uuid`);
    const r = await post('/registro/apartados', { apartado: '2' }, t);
    // La baja invalida la sesión (huella) o, si no, la regla de negocio.
    expect([401, 409]).toContain(r.statusCode);
    expect(await solicitudesDe(e.empresaId)).toHaveLength(1);
  });
});

describe('POST /registro/solicitudes/:id/cancelar', () => {
  it('la empresa cancela una solicitud suya pendiente y queda en bitácora', async () => {
    const e = await empresaActiva('1');
    const t = await entrar(e);
    const nueva = (await post('/registro/apartados', { apartado: '2' }, t)).json<{ id: string; folio: string }>();
    const r = await post(`/registro/solicitudes/${nueva.id}/cancelar`, {}, t);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: nueva.id, estado: 'cancelada', resueltaEn: expect.any(String) as string });
    const bit = await consulta<{ tipo: string; accion: string }>(sql`select tipo, accion from utoh.bitacora where empresa_id = ${e.empresaId}::uuid and tipo = 'cancelacion'`);
    expect(bit).toHaveLength(1);
    expect(bit[0]!.accion).toContain(nueva.folio);
    const otra = await post(`/registro/solicitudes/${nueva.id}/cancelar`, {}, t);
    expect(otra.statusCode).toBe(409);
    expect(otra.json()).toEqual({ error: 'Solo se puede cancelar una solicitud pendiente.' });
  });

  it('la de otra empresa o una inexistente dan "No se encontró la solicitud."; el personal da 403', async () => {
    const a = await empresaActiva('1');
    const b = await empresaActiva('1');
    const ta = await entrar(a);
    const tb = await entrar(b);
    const ajena = (await post('/registro/apartados', { apartado: '2' }, tb)).json<{ id: string }>();
    const r = await post(`/registro/solicitudes/${ajena.id}/cancelar`, {}, ta);
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'No se encontró la solicitud.' });
    expect((await post(`/registro/solicitudes/${randomUUID()}/cancelar`, {}, ta)).statusCode).toBe(404);
    expect((await solicitudesDe(b.empresaId)).find((s) => s.id === ajena.id)?.estado).toBe('pendiente');
    const jefe = await crearUsuario('jefe');
    const j = await post(`/registro/solicitudes/${ajena.id}/cancelar`, {}, await entrar(jefe));
    expect(j.statusCode).toBe(403);
    expect(j.json()).toEqual({ error: NO_PERMISO });
  });
});

describe('POST /registro/solicitudes/:id/resolver', () => {
  // Entra como jefe y deja listo un código vigente (con el reloj un paso adelante).
  async function jefeListo(): Promise<{ token: string; jefe: Usuario; c: () => string }> {
    const jefe = await crearUsuario('jefe');
    const token = await entrar(jefe);
    return { token, jefe, c: () => codigo(jefe.secreto!, 1) };
  }

  it('el jefe aprueba: empresa activa, usuario activo, resolución firmada y bitácora', async () => {
    const reg = await registrarEmpresa();
    const { token, jefe, c } = await jefeListo();
    desfase = 30_000;
    try {
      const r = await post(`/registro/solicitudes/${reg.solicitudId}/resolver`, { decision: 'aprobada', motivo: ' Documentos en regla ', codigoTotp: c() }, token);
      expect(r.statusCode).toBe(200);
      const cuerpo = r.json<{ estado: string; motivo: string; codigoCorto: string; resueltaEn: string }>();
      expect(cuerpo).toMatchObject({ id: reg.solicitudId, estado: 'aprobada', motivo: 'Documentos en regla' });
      expect(cuerpo.codigoCorto).toMatch(/^FD-/);

      const [e] = await consulta<{ estado: string }>(sql`select estado from utoh.empresas where id = ${reg.empresaId}::uuid`);
      expect(e!.estado).toBe('activa');
      const [u] = await consulta<{ activo: boolean }>(sql`select activo from utoh.usuarios where empresa_id = ${reg.empresaId}::uuid`);
      expect(u!.activo).toBe(true);
      const res = await consulta<{ decision: string; motivo: string; usuario_id: string; codigo_corto: string; tipo_objeto: string; folio: string }>(
        sql`select decision, motivo, usuario_id, codigo_corto, tipo_objeto, folio from utoh.resoluciones where objeto_id = ${reg.solicitudId}::uuid`,
      );
      expect(res).toEqual([{ decision: 'aprobada', motivo: 'Documentos en regla', usuario_id: jefe.id, codigo_corto: cuerpo.codigoCorto, tipo_objeto: 'registro', folio: reg.folio }]);
      const bit = await consulta<{ accion: string; usuario_id: string }>(sql`select accion, usuario_id from utoh.bitacora where empresa_id = ${reg.empresaId}::uuid and tipo = 'resolucion'`);
      expect(bit).toHaveLength(1);
      expect(bit[0]!.usuario_id).toBe(jefe.id);
      expect(bit[0]!.accion).toContain(reg.folio);
      expect(bit[0]!.accion).toContain(cuerpo.codigoCorto);
      // Ya puede entrar con su contraseña.
      desfase = 0;
      const entrada = await post('/auth/entrar', { usuario: reg.usuario, contrasena: reg.d.contrasena });
      expect(entrada.statusCode).toBe(200);
    } finally {
      desfase = 0;
    }
  });

  it('rechazar con la única solicitud deja la empresa sin_registro y el usuario inactivo', async () => {
    const reg = await registrarEmpresa();
    const { token, c } = await jefeListo();
    desfase = 30_000;
    try {
      const r = await post(`/registro/solicitudes/${reg.solicitudId}/resolver`, { decision: 'rechazada', motivo: 'Falta el RTN', codigoTotp: c() }, token);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ estado: 'rechazada', motivo: 'Falta el RTN' });
      const [e] = await consulta<{ estado: string }>(sql`select estado from utoh.empresas where id = ${reg.empresaId}::uuid`);
      expect(e!.estado).toBe('sin_registro');
      const [u] = await consulta<{ activo: boolean }>(sql`select activo from utoh.usuarios where empresa_id = ${reg.empresaId}::uuid`);
      expect(u!.activo).toBe(false);
    } finally {
      desfase = 0;
    }
  });

  it('mensajes del frontend: decisión no válida, motivo obligatorio, inexistente, ya no pendiente', async () => {
    const reg = await registrarEmpresa();
    const { token, c } = await jefeListo();
    desfase = 30_000;
    try {
      const url = `/registro/solicitudes/${reg.solicitudId}/resolver`;
      const decision = await post(url, { decision: 'quizá', motivo: 'x', codigoTotp: c() }, token);
      expect(decision.statusCode).toBe(400);
      expect(decision.json()).toEqual({ error: 'Decisión no válida.' });
      const motivo = await post(url, { decision: 'aprobada', motivo: '   ', codigoTotp: c() }, token);
      expect(motivo.statusCode).toBe(400);
      expect(motivo.json()).toEqual({ error: 'El motivo es obligatorio.' });
      const largo = await post(url, { decision: 'aprobada', motivo: 'x'.repeat(501), codigoTotp: c() }, token);
      expect(largo.statusCode).toBe(400);
      const nada = await post(`/registro/solicitudes/${randomUUID()}/resolver`, { decision: 'aprobada', motivo: 'x', codigoTotp: c() }, token);
      expect(nada.statusCode).toBe(404);
      expect(nada.json()).toEqual({ error: 'No se encontró la solicitud.' });
      // Nada de lo anterior gastó el código: sigue sirviendo.
      const ok = await post(url, { decision: 'aprobada', motivo: 'ok', codigoTotp: c() }, token);
      expect(ok.statusCode).toBe(200);
      const otra = await post(url, { decision: 'aprobada', motivo: 'ok' }, tokenDe(ok));
      expect(otra.statusCode).toBe(409);
      expect(otra.json()).toEqual({ error: 'La solicitud ya no está pendiente.' });
      expect(await consulta(sql`select 1 from utoh.resoluciones where objeto_id = ${reg.solicitudId}::uuid`)).toHaveLength(1);
    } finally {
      desfase = 0;
    }
  });

  it('plazo cumplido sin barrer: resolver responde 409 "La solicitud ya venció." sin gastar el código ni firmar', async () => {
    const reg = await registrarEmpresa();
    await envejecer([reg.solicitudId]);
    const { token, c } = await jefeListo();
    desfase = 30_000;
    try {
      const codigoUsado = c();
      const r = await post(`/registro/solicitudes/${reg.solicitudId}/resolver`, { decision: 'aprobada', motivo: 'x', codigoTotp: codigoUsado }, token);
      expect(r.statusCode).toBe(409);
      expect(r.json()).toEqual({ error: 'La solicitud ya venció.' });
      expect(await consulta(sql`select 1 from utoh.resoluciones where objeto_id = ${reg.solicitudId}::uuid`)).toHaveLength(0);
      expect((await solicitudesDe(reg.empresaId))[0]!.estado).toBe('pendiente');
      // Tras el barrido, el mensaje es el mismo.
      await vencerAhora(dbApp);
      const despues = await post(`/registro/solicitudes/${reg.solicitudId}/resolver`, { decision: 'aprobada', motivo: 'x', codigoTotp: codigoUsado }, token);
      expect(despues.statusCode).toBe(409);
      expect(despues.json()).toEqual({ error: 'La solicitud ya venció.' });
    } finally {
      desfase = 0;
    }
  });

  it('admin1 recibe 403; la empresa y sin sesión también', async () => {
    const reg = await registrarEmpresa();
    const admin = await crearUsuario('admin1');
    const ta = await entrar(admin);
    desfase = 30_000;
    try {
      const r = await post(`/registro/solicitudes/${reg.solicitudId}/resolver`, { decision: 'aprobada', motivo: 'x', codigoTotp: codigo(admin.secreto!, 1) }, ta);
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: NO_PERMISO });
    } finally {
      desfase = 0;
    }
    expect((await solicitudesDe(reg.empresaId))[0]!.estado).toBe('pendiente');
    const e = await empresaActiva('1');
    expect((await post(`/registro/solicitudes/${reg.solicitudId}/resolver`, { decision: 'aprobada', motivo: 'x' }, await entrar(e))).statusCode).toBe(403);
    expect((await post(`/registro/solicitudes/${reg.solicitudId}/resolver`, { decision: 'aprobada', motivo: 'x' })).statusCode).toBe(401);
  });

  it('doble clic: una sola resolución y la segunda responde que ya no está pendiente', async () => {
    const reg = await registrarEmpresa();
    const { token, c } = await jefeListo();
    desfase = 30_000;
    try {
      const url = `/registro/solicitudes/${reg.solicitudId}/resolver`;
      const cuerpo = { decision: 'aprobada', motivo: 'ok', codigoTotp: c() };
      const [a, b] = await Promise.all([post(url, cuerpo, token), post(url, cuerpo, token)]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      const perdedora = a.statusCode === 409 ? a : b;
      expect(perdedora.json()).toEqual({ error: 'La solicitud ya no está pendiente.' });
      expect(await consulta(sql`select 1 from utoh.resoluciones where objeto_id = ${reg.solicitudId}::uuid`)).toHaveLength(1);
    } finally {
      desfase = 0;
    }
  });
});

describe('vencimientos', () => {
  it('vencerAhora deja vencida la solicitud con plazo cumplido y escribe la bitácora vencimiento', async () => {
    const reg = await registrarEmpresa();
    const otra = await registrarEmpresa();
    await envejecer([reg.solicitudId]);
    const n = await vencerAhora(dbApp);
    expect(n).toBeGreaterThanOrEqual(1);
    const [s] = await solicitudesDe(reg.empresaId);
    expect(s!.estado).toBe('vencida');
    expect((await solicitudesDe(otra.empresaId))[0]!.estado).toBe('pendiente');
    const bit = await consulta<{ accion: string }>(sql`select accion from utoh.bitacora where empresa_id = ${reg.empresaId}::uuid and tipo = 'vencimiento'`);
    expect(bit).toHaveLength(1);
    expect(bit[0]!.accion).toContain(reg.folio);
    const [e] = await consulta<{ estado: string }>(sql`select estado from utoh.empresas where id = ${reg.empresaId}::uuid`);
    expect(e!.estado).toBe('sin_registro');
    expect(await vencerAhora(dbApp)).toBeGreaterThanOrEqual(0);
  });
});

// Envejece solicitudes: la base fija las fechas, así que se apagan los disparadores un momento.
async function envejecer(ids: string[]): Promise<void> {
  await conContexto(dueno, SISTEMA, async (trx) => {
    await sql`alter table utoh.solicitudes_registro disable trigger user`.execute(trx);
    await sql`update utoh.solicitudes_registro set creada_en = now() - interval '6 days', vence_en = now() - interval '1 day'
      where id = any(${ids}::uuid[])`.execute(trx);
    await sql`alter table utoh.solicitudes_registro enable trigger user`.execute(trx);
  });
}

// ─── Registrar de nuevo una empresa sin_registro ────────────────────────────────────────────

describe('registro de una empresa sin_registro existente: la propuesta espera al jefe', () => {
  const PASS_VIEJA = 'clave anterior de la empresa';

  interface Existente {
    empresaId: string;
    usuarioId: string;
    usuario: string;
    nombre: string;
    rtn: string;
    correo: string;
    hashViejo: string;
  }

  // Empresa sin_registro con datos cifrados y un usuario (activo, para poder abrirle sesión y entrar).
  async function existente(): Promise<Existente> {
    const empresaId = randomUUID();
    const rtn = rtnAleatorio();
    const nombre = `Anterior t9 ${hex(6)}`;
    const correo = `anterior.${hex(6)}@ejemplo.hn`;
    const usuario = `anterior.${hex()}`;
    const usuarioId = randomUUID();
    const hashViejo = await hashContrasena(PASS_VIEJA);
    await conContexto(dueno, SISTEMA, async (trx) => {
      await sql`insert into utoh.empresas (id, nombre, rtn, correo, representante_cifrado, telefono_cifrado, direccion_cifrado, estado)
        values (${empresaId}::uuid, ${nombre}, ${rtn}, ${correo},
          ${cifrador.cifrar('Rep Anterior', `empresas.representante.${empresaId}`)}, ${cifrador.cifrar('2222-0000', `empresas.telefono.${empresaId}`)},
          ${cifrador.cifrar('Dirección anterior', `empresas.direccion.${empresaId}`)}, 'sin_registro')`.execute(trx);
      await sql`insert into utoh.usuarios (id, usuario, correo, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)
        values (${usuarioId}::uuid, ${usuario}, ${correo}, ${hashViejo}, 'empresa', ${empresaId}::uuid, true, false, false)`.execute(trx);
    });
    return { empresaId, usuarioId, usuario, nombre, rtn, correo, hashViejo };
  }

  const reRegistrar = async (e: Existente, extra: Partial<DatosRegistro> = {}): Promise<{ d: DatosRegistro; solicitudId: string }> => {
    const d = datos({ rtn: e.rtn, nombre: `Propuesta ${hex(6)}`, contrasena: CLAVE_REGISTRO, representante: 'Rep Propuesto', telefono: '8888-1111', direccion: 'Dirección propuesta', ...extra });
    const r = await post('/registro', d);
    expect(r.statusCode).toBe(201);
    return { d, solicitudId: (await solicitudesDe(e.empresaId))[0]!.id };
  };

  // La API ya solo acepta un apartado por registro, pero la base sigue admitiendo una propuesta con
  // varias solicitudes: para probar esa lógica se llama a registrar_empresa como lo hace el servicio.
  const reRegistrarEnBase = async (e: Existente, apartados: string[]): Promise<void> => {
    const hash = await hashContrasena(CLAVE_REGISTRO);
    await dbApp.transaction().execute(async (trx) => {
      const { rows } = await sql<{ id: string }>`select utoh.registro_preparar(${e.rtn}, ${e.correo}) as id`.execute(trx);
      const id = rows[0]!.id;
      expect(id).toBe(e.empresaId);
      await sql`select * from utoh.registrar_empresa(${id}::uuid, ${`Propuesta ${hex(6)}`}, ${e.rtn}, ${e.correo},
        ${cifrador.cifrar('Rep Propuesto', `empresas.representante.${id}`)}, ${cifrador.cifrar('8888-1111', `empresas.telefono.${id}`)},
        ${cifrador.cifrar('Dirección propuesta', `empresas.direccion.${id}`)}, ${`propuesta.${hex()}`}, ${hash}, ${apartados}::text[],
        ${`peticion-${hex()}`}, ${`ip-${hex()}`})`.execute(trx);
    });
  };

  const filaUsuario = async (id: string) =>
    (await consulta<{ hash_contrasena: string; correo: string; activo: boolean; debe: boolean }>(
      sql`select hash_contrasena, correo::text as correo, activo, debe_cambiar_contrasena as debe from utoh.usuarios where id = ${id}::uuid`))[0]!;

  const propuestaDe = async (empresaId: string) =>
    (await consulta<{ cerrada_en: Date | null; aplicada: boolean; hash_contrasena: string | null; representante_cifrado: string | null }>(
      sql`select cerrada_en, aplicada, hash_contrasena, representante_cifrado from utoh.propuestas_registro where empresa_id = ${empresaId}::uuid`))[0]!;

  async function jefeConCodigo(): Promise<{ token: string; c: () => string }> {
    const jefe = await crearUsuario('jefe');
    return { token: await entrar(jefe), c: () => codigo(jefe.secreto!, 1) };
  }

  const resolver = async (solicitudId: string, decision: 'aprobada' | 'rechazada', jefe: { token: string; c: () => string }) => {
    desfase = 30_000;
    try {
      return await post(`/registro/solicitudes/${solicitudId}/resolver`, { decision, motivo: 'Revisión completa', codigoTotp: jefe.c() }, jefe.token);
    } finally {
      desfase = 0;
    }
  };

  it('al registrarse no cambia la empresa ni el usuario: la contraseña vieja sigue valiendo y la nueva no', async () => {
    const e = await existente();
    const { solicitudId } = await reRegistrar(e);
    const [emp] = await consulta<{ nombre: string; correo: string; estado: string; representante_cifrado: string }>(
      sql`select nombre, correo::text as correo, estado, representante_cifrado from utoh.empresas where id = ${e.empresaId}::uuid`);
    expect(emp).toMatchObject({ nombre: e.nombre, correo: e.correo, estado: 'sin_registro' });
    expect(cifrador.descifrar(emp!.representante_cifrado, `empresas.representante.${e.empresaId}`)).toBe('Rep Anterior');
    expect(await filaUsuario(e.usuarioId)).toEqual({ hash_contrasena: e.hashViejo, correo: e.correo, activo: true, debe: false });
    expect((await post('/auth/entrar', { usuario: e.usuario, contrasena: PASS_VIEJA })).statusCode).toBe(200);
    expect((await post('/auth/entrar', { usuario: e.usuario, contrasena: CLAVE_REGISTRO })).statusCode).toBe(401);
    // La propuesta guarda el hash de la contraseña nueva (nunca en claro) y la solicitud la referencia.
    const p = await propuestaDe(e.empresaId);
    expect(p.cerrada_en).toBeNull();
    expect(await verificarContrasena(p.hash_contrasena!, CLAVE_REGISTRO)).toBe(true);
    const [s] = await consulta<{ propuesta_id: string | null }>(sql`select propuesta_id from utoh.solicitudes_registro where id = ${solicitudId}::uuid`);
    expect(s!.propuesta_id).not.toBeNull();
    // La bitácora de la empresa no recibe el nombre propuesto.
    const bit = await consulta<{ accion: string }>(sql`select accion from utoh.bitacora where empresa_id = ${e.empresaId}::uuid and tipo = 'registro'`);
    expect(bit).toHaveLength(1);
    expect(bit[0]!.accion).toContain('empresa ya existente');
  });

  it('utoh_app no puede leer el hash propuesto ni con contexto de jefe; el correo ya registrado en otra empresa se rechaza al registrar', async () => {
    const e = await existente();
    await reRegistrar(e);
    const jefe = await crearUsuario('jefe');
    await expect(
      conContexto(dbApp, { rol: 'jefe', usuarioId: jefe.id, empresaId: null, apartado: null }, async (trx) => {
        await sql`select hash_contrasena from utoh.propuestas_registro`.execute(trx);
      }),
    ).rejects.toMatchObject({ code: '42501' });
    const filas = await conContexto(dbApp, { rol: 'jefe', usuarioId: jefe.id, empresaId: null, apartado: null }, async (trx) =>
      (await sql<{ n: string }>`select count(*)::text as n from utoh.propuestas_registro where empresa_id = ${e.empresaId}::uuid`.execute(trx)).rows);
    expect(filas[0]!.n).toBe('1');
    // Un correo que ya es de otra empresa activa se rechaza al registrar, no al aprobar.
    const ocupada = await empresaActiva('1');
    await consulta(sql`update utoh.empresas set correo = ${`ocupado.${hex()}@ejemplo.hn`} where id = ${ocupada.empresaId}::uuid`);
    const correo = (await consulta<{ correo: string }>(sql`select correo::text as correo from utoh.empresas where id = ${ocupada.empresaId}::uuid`))[0]!.correo;
    const otra = await existente();
    const r = await post('/registro', datos({ rtn: otra.rtn, correo }));
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: GENERICO });
    expect(await consulta(sql`select 1 from utoh.propuestas_registro where empresa_id = ${otra.empresaId}::uuid`)).toHaveLength(0);
  });

  it('el jefe ve reutiliza, anterior y propuesta (con datos personales); un admin solo reutiliza; nunca sale el hash', async () => {
    const e = await existente();
    const { d, solicitudId } = await reRegistrar(e, { apartados: ['2'] });
    const jefe = await jefeConCodigo();
    const lista = (await get('/registro/solicitudes?estado=pendiente', jefe.token)).json<{ id: string; reutiliza: boolean; anterior: Record<string, string | null> | null; propuesta: Record<string, string | null> | null }[]>();
    const fila = lista.find((x) => x.id === solicitudId)!;
    expect(fila.reutiliza).toBe(true);
    expect(fila.anterior).toEqual({ nombre: e.nombre, correo: e.correo, rtn: e.rtn, representante: 'Rep Anterior', telefono: '2222-0000', direccion: 'Dirección anterior' });
    expect(fila.propuesta).toEqual({ nombre: d.nombre, correo: d.correo, rtn: formatearRtnPrueba(e.rtn), representante: 'Rep Propuesto', telefono: '8888-1111', direccion: 'Dirección propuesta' });
    expect(JSON.stringify(lista)).not.toContain('$argon2');
    expect(JSON.stringify(lista)).not.toContain('hash');

    const ta = await entrar(await crearUsuario('admin2'));
    const deAdmin = (await get('/registro/solicitudes?estado=pendiente', ta)).json<{ id: string; reutiliza: boolean; anterior: unknown; propuesta: unknown }[]>().find((x) => x.id === solicitudId)!;
    expect(deAdmin).toMatchObject({ reutiliza: true, anterior: null, propuesta: null });

    const nueva = await registrarEmpresa();
    const deNueva = (await get('/registro/solicitudes?estado=pendiente', jefe.token)).json<{ id: string; reutiliza: boolean; anterior: unknown; propuesta: unknown }[]>().find((x) => x.id === nueva.solicitudId)!;
    expect(deNueva).toMatchObject({ reutiliza: false, anterior: null, propuesta: null });
  });

  it('aprobar aplica datos y contraseña, la vieja deja de valer, la sesión vieja da 401 y la bitácora lo dice', async () => {
    const e = await existente();
    // Sesión abierta con la credencial anterior.
    const tokenViejo = await crearSesion(redis, { usuarioId: e.usuarioId, rol: 'empresa', empresaId: e.empresaId, estado: 'completa', huella: huellaCredencial(e.hashViejo, true) });
    const { d, solicitudId } = await reRegistrar(e);
    expect((await get('/auth/yo', tokenViejo)).statusCode).toBe(200);

    const jefe = await jefeConCodigo();
    const r = await resolver(solicitudId, 'aprobada', jefe);
    expect(r.statusCode).toBe(200);
    expect(Object.keys(r.json()).sort()).toEqual(['anterior', 'apartado', 'codigoCorto', 'creadaEn', 'empresaId', 'empresaNombre', 'estado', 'folio', 'id', 'motivo', 'propuesta', 'resolucion', 'resueltaEn', 'reutiliza', 'revision', 'venceEn']);
    expect(JSON.stringify(r.json())).not.toContain('usuarioReemplazado');

    const [emp] = await consulta<{ nombre: string; rtn: string; correo: string; estado: string; representante_cifrado: string; telefono_cifrado: string; direccion_cifrado: string }>(
      sql`select nombre, rtn, correo::text as correo, estado, representante_cifrado, telefono_cifrado, direccion_cifrado from utoh.empresas where id = ${e.empresaId}::uuid`);
    expect(emp).toMatchObject({ nombre: d.nombre, correo: d.correo, estado: 'activa' });
    expect(cifrador.descifrar(emp!.representante_cifrado, `empresas.representante.${e.empresaId}`)).toBe('Rep Propuesto');
    expect(cifrador.descifrar(emp!.telefono_cifrado, `empresas.telefono.${e.empresaId}`)).toBe('8888-1111');
    expect(cifrador.descifrar(emp!.direccion_cifrado, `empresas.direccion.${e.empresaId}`)).toBe('Dirección propuesta');
    const u = await filaUsuario(e.usuarioId);
    expect(u).toMatchObject({ correo: d.correo, activo: true, debe: false });
    expect(await verificarContrasena(u.hash_contrasena, CLAVE_REGISTRO)).toBe(true);
    const p = await propuestaDe(e.empresaId);
    expect(p).toMatchObject({ aplicada: true, hash_contrasena: null, representante_cifrado: null });
    expect(p.cerrada_en).not.toBeNull();

    expect((await get('/auth/yo', tokenViejo)).statusCode).toBe(401);
    expect((await post('/auth/entrar', { usuario: e.usuario, contrasena: PASS_VIEJA })).statusCode).toBe(401);
    expect((await post('/auth/entrar', { usuario: e.usuario, contrasena: CLAVE_REGISTRO })).statusCode).toBe(200);

    const bit = await consulta<{ accion: string; detalle: Record<string, string> }>(sql`select accion, detalle from utoh.bitacora where empresa_id = ${e.empresaId}::uuid and tipo = 'resolucion'`);
    expect(bit).toHaveLength(1);
    expect(bit[0]!.accion).toContain('Se reemplazaron los datos de la empresa y la contraseña');
    expect(bit[0]!.accion).not.toContain(CLAVE_REGISTRO);
    expect(bit[0]!.accion).not.toContain('argon2');
  });

  it('rechazar descarta la propuesta: la contraseña y los datos viejos quedan y el hash propuesto se borra', async () => {
    const e = await existente();
    const { solicitudId } = await reRegistrar(e);
    const r = await resolver(solicitudId, 'rechazada', await jefeConCodigo());
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ estado: 'rechazada', reutiliza: true, anterior: null, propuesta: null });
    const u = await filaUsuario(e.usuarioId);
    expect(u.hash_contrasena).toBe(e.hashViejo);
    expect(u.correo).toBe(e.correo);
    expect(await verificarContrasena(u.hash_contrasena, PASS_VIEJA)).toBe(true);
    expect((await consulta<{ nombre: string }>(sql`select nombre from utoh.empresas where id = ${e.empresaId}::uuid`))[0]!.nombre).toBe(e.nombre);
    const p = await propuestaDe(e.empresaId);
    expect(p).toMatchObject({ aplicada: false, hash_contrasena: null, representante_cifrado: null });
    expect(p.cerrada_en).not.toBeNull();
  });

  it('re-registrar con más de un apartado es 400 y no deja propuesta, solicitudes ni cambios en la empresa', async () => {
    const e = await existente();
    const d = datos({ rtn: e.rtn, nombre: `Propuesta ${hex(6)}`, apartados: ['1', '2'] });
    const r = await post('/registro', d);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'Solo puedes solicitar un apartado al registrarte. Los demás los solicitas desde tu cuenta cuando se apruebe tu registro.' });
    expect(await consulta(sql`select 1 from utoh.propuestas_registro where empresa_id = ${e.empresaId}::uuid`)).toHaveLength(0);
    expect(await solicitudesDe(e.empresaId)).toHaveLength(0);
    const [empresa] = await consulta<{ nombre: string; estado: string }>(sql`select nombre, estado from utoh.empresas where id = ${e.empresaId}::uuid`);
    expect(empresa).toEqual({ nombre: e.nombre, estado: 'sin_registro' });
    const u = await filaUsuario(e.usuarioId);
    expect(u.hash_contrasena).toBe(e.hashViejo);
    expect(u.correo).toBe(e.correo);
  });

  it('una propuesta con dos apartados se aplica al aprobar uno; rechazar uno y vencer el otro la descarta', async () => {
    const e = await existente();
    await reRegistrarEnBase(e, ['1', '2']);
    const [s1, s2] = await solicitudesDe(e.empresaId);
    const jefe = await jefeConCodigo();
    expect((await resolver(s1!.id, 'rechazada', jefe)).statusCode).toBe(200);
    // Sigue abierta: queda una pendiente.
    expect((await propuestaDe(e.empresaId)).cerrada_en).toBeNull();
    await envejecer([s2!.id]);
    await vencerAhora(dbApp);
    const p = await propuestaDe(e.empresaId);
    expect(p).toMatchObject({ aplicada: false, hash_contrasena: null });
    expect(p.cerrada_en).not.toBeNull();
    expect((await filaUsuario(e.usuarioId)).hash_contrasena).toBe(e.hashViejo);
  });

  it('aprobar con un nombre que otra empresa tomó entretanto responde 409 y no cambia nada', async () => {
    const e = await existente();
    const { d, solicitudId } = await reRegistrar(e);
    await consulta(sql`insert into utoh.empresas (nombre, rtn, estado) values (${d.nombre}, ${rtnAleatorio()}, 'sin_registro')`);
    const r = await resolver(solicitudId, 'aprobada', await jefeConCodigo());
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'Ya existe una empresa con ese nombre.' });
    expect((await solicitudesDe(e.empresaId))[0]!.estado).toBe('pendiente');
    expect((await filaUsuario(e.usuarioId)).hash_contrasena).toBe(e.hashViejo);
    expect((await propuestaDe(e.empresaId)).cerrada_en).toBeNull();
  });

  // ─── Endurecimiento de las propuestas ─────────────────────────────────────────────────────

  const EN_CURSO = 'Ya hay una solicitud de registro en curso para esta empresa.';
  const PROPUESTA_VIEJA = 'La empresa ya tiene un registro aprobado; esta solicitud trae datos distintos.';

  // Propuesta abierta con su solicitud pendiente, escrita con el dueño: la API ya no deja crear
  // una segunda, pero así se prueba que la base tampoco la aplicaría.
  async function propuestaForzada(empresaId: string, apartado: string, rtn: string): Promise<{ propuestaId: string; solicitudId: string }> {
    const hash = await hashContrasena('clave de alguien ajeno a la empresa');
    return conContexto(dueno, SISTEMA, async (trx) => {
      const { rows: p } = await sql<{ id: string }>`insert into utoh.propuestas_registro (empresa_id, nombre, rtn, correo, usuario, hash_contrasena)
        values (${empresaId}::uuid, ${`Intrusa ${hex(6)}`}, ${rtn}, ${`intrusa.${hex(6)}@ejemplo.hn`}, ${`intrusa.${hex()}`}, ${hash}) returning id`.execute(trx);
      const propuestaId = p[0]!.id;
      const { rows: s } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado, propuesta_id)
        values (${`SOL-REG-2097-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`}, ${empresaId}::uuid, ${apartado}, ${propuestaId}::uuid) returning id`.execute(trx);
      return { propuestaId, solicitudId: s[0]!.id };
    });
  }

  const propuestaPorId = async (id: string) =>
    (await consulta<{ cerrada_en: Date | null; aplicada: boolean; hash_contrasena: string | null; representante_cifrado: string | null }>(
      sql`select cerrada_en, aplicada, hash_contrasena, representante_cifrado from utoh.propuestas_registro where id = ${id}::uuid`))[0]!;

  it('un segundo registro de la misma empresa mientras hay uno en curso da 409, aunque pida otro apartado', async () => {
    const e = await existente();
    await reRegistrar(e, { apartados: ['2'] });
    const r = await post('/registro', datos({ rtn: e.rtn, nombre: `Otra ${hex(6)}`, apartados: ['1'] }));
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: EN_CURSO });
    expect(await consulta(sql`select 1 from utoh.propuestas_registro where empresa_id = ${e.empresaId}::uuid`)).toHaveLength(1);
    expect(await solicitudesDe(e.empresaId)).toHaveLength(1);
  });

  it('dos registros simultáneos de la misma empresa: solo uno pasa', async () => {
    const e = await existente();
    const respuestas = await Promise.all(['1', '2'].map((a) =>
      post('/registro', datos({ rtn: e.rtn, nombre: `Simultanea ${hex(6)}`, apartados: [a] }))));
    expect(respuestas.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(await consulta(sql`select 1 from utoh.propuestas_registro where empresa_id = ${e.empresaId}::uuid`)).toHaveLength(1);
  });

  it('aplicar una propuesta descarta las demás abiertas y ninguna otra puede reemplazar la credencial activa', async () => {
    const e = await existente();
    const { d } = await reRegistrar(e, { apartados: ['1'] });
    const sB = (await solicitudesDe(e.empresaId))[0]!.id;
    const intrusa = await propuestaForzada(e.empresaId, '2', e.rtn);

    expect((await resolver(sB, 'aprobada', await jefeConCodigo())).statusCode).toBe(200);
    const descartada = await propuestaPorId(intrusa.propuestaId);
    expect(descartada).toMatchObject({ aplicada: false, hash_contrasena: null });
    expect(descartada.cerrada_en).not.toBeNull();

    const r = await resolver(intrusa.solicitudId, 'aprobada', await jefeConCodigo());
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: PROPUESTA_VIEJA });
    const u = await filaUsuario(e.usuarioId);
    expect(u.correo).toBe(d.correo);
    expect(await verificarContrasena(u.hash_contrasena, CLAVE_REGISTRO)).toBe(true);
    expect((await consulta<{ nombre: string }>(sql`select nombre from utoh.empresas where id = ${e.empresaId}::uuid`))[0]!.nombre).toBe(d.nombre);
    expect((await consulta<{ estado: string }>(sql`select estado from utoh.solicitudes_registro where id = ${intrusa.solicitudId}::uuid`))[0]!.estado).toBe('pendiente');

    // Una propuesta abierta sobre una empresa que ya está activa tampoco se aplica.
    const tardia = await propuestaForzada(e.empresaId, '3', e.rtn);
    const r2 = await resolver(tardia.solicitudId, 'aprobada', await jefeConCodigo());
    expect(r2.statusCode).toBe(409);
    expect(r2.json()).toEqual({ error: PROPUESTA_VIEJA });
    expect(await verificarContrasena((await filaUsuario(e.usuarioId)).hash_contrasena, CLAVE_REGISTRO)).toBe(true);
    expect((await propuestaPorId(tardia.propuestaId)).cerrada_en).toBeNull();
    // Rechazarla sí la descarta.
    expect((await resolver(tardia.solicitudId, 'rechazada', await jefeConCodigo())).statusCode).toBe(200);
    expect(await propuestaPorId(tardia.propuestaId)).toMatchObject({ hash_contrasena: null, aplicada: false });
  });

  it('aprobar quita el segundo factor del dueño anterior y deja requiere_mfa como el de una empresa', async () => {
    const e = await existente();
    await conContexto(dueno, SISTEMA, async (trx) => {
      await guardarSecreto(trx, cifrador, e.usuarioId, generarSecreto());
    });
    const { solicitudId } = await reRegistrar(e);
    expect((await resolver(solicitudId, 'aprobada', await jefeConCodigo())).statusCode).toBe(200);
    expect(await consulta(sql`select 1 from utoh.mfa_totp where usuario_id = ${e.usuarioId}::uuid`)).toHaveLength(0);
    const [u] = await consulta<{ requiere_mfa: boolean }>(sql`select requiere_mfa from utoh.usuarios where id = ${e.usuarioId}::uuid`);
    expect(u!.requiere_mfa).toBe(false);
    const entrada = await post('/auth/entrar', { usuario: e.usuario, contrasena: CLAVE_REGISTRO });
    expect(entrada.statusCode).toBe(200);
    expect(entrada.json<{ estado: string }>().estado).toBe('completa');
  });

  it('empresa sin usuario: al aprobar se crea su usuario y toma sufijo si el nombre ya existe', async () => {
    const empresaId = randomUUID();
    const rtn = rtnAleatorio();
    await consulta(sql`insert into utoh.empresas (id, nombre, rtn, correo, estado)
      values (${empresaId}::uuid, ${`Sin usuario ${hex(6)}`}, ${rtn}, ${`sinusuario.${hex(6)}@ejemplo.hn`}, 'sin_registro')`);
    const sufijo = hex(6);
    const base = `propuesta.${sufijo}`;
    await consulta(sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values (${base}, 'h', 'admin1', true)`);
    const d = datos({ rtn, nombre: `Propuesta ${sufijo}` });
    expect((await post('/registro', d)).statusCode).toBe(201);
    const solicitudId = (await solicitudesDe(empresaId))[0]!.id;
    const r = await resolver(solicitudId, 'aprobada', await jefeConCodigo());
    expect(r.statusCode, r.body).toBe(200);
    const [u] = await consulta<{ usuario: string; activo: boolean }>(sql`select usuario::text as usuario, activo from utoh.usuarios where empresa_id = ${empresaId}::uuid`);
    expect(u).toEqual({ usuario: `${base}.2`, activo: true });
    expect((await post('/auth/entrar', { usuario: `${base}.2`, contrasena: CLAVE_REGISTRO })).statusCode).toBe(200);
  });

  it('aprobar con un correo que otra empresa tomó entretanto responde 409 y no cambia nada', async () => {
    const e = await existente();
    const { d, solicitudId } = await reRegistrar(e);
    const ocupada = await empresaActiva('1');
    await consulta(sql`update utoh.empresas set correo = ${d.correo} where id = ${ocupada.empresaId}::uuid`);
    const r = await resolver(solicitudId, 'aprobada', await jefeConCodigo());
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'Ese correo ya está registrado en otra empresa.' });
    expect((await filaUsuario(e.usuarioId)).hash_contrasena).toBe(e.hashViejo);
    expect((await propuestaDe(e.empresaId)).cerrada_en).toBeNull();
  });

  it('utoh_app no puede fijar ni cambiar propuesta_id, ni como jefe ni como empresa', async () => {
    const e = await existente();
    const { solicitudId } = await reRegistrar(e);
    const [p] = await consulta<{ id: string }>(sql`select id from utoh.propuestas_registro where empresa_id = ${e.empresaId}::uuid`);
    const jefe = await crearUsuario('jefe');
    const ctxJefe = { rol: 'jefe', usuarioId: jefe.id, empresaId: null, apartado: null } as const;
    await expect(conContexto(dbApp, ctxJefe, async (trx) => {
      await sql`update utoh.solicitudes_registro set propuesta_id = null, resuelta_por = ${jefe.id}::uuid where id = ${solicitudId}::uuid`.execute(trx);
    })).rejects.toMatchObject({ code: '23514' });
    const otra = await existente();
    const ajena = await reRegistrar(otra);
    await expect(conContexto(dbApp, ctxJefe, async (trx) => {
      await sql`update utoh.solicitudes_registro set propuesta_id = ${p!.id}::uuid, resuelta_por = ${jefe.id}::uuid where id = ${ajena.solicitudId}::uuid`.execute(trx);
    })).rejects.toMatchObject({ code: '23514' });

    const activa = await empresaActiva('1');
    await expect(conContexto(dbApp, { rol: 'empresa', usuarioId: activa.id, empresaId: activa.empresaId, apartado: null }, async (trx) => {
      await sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado, propuesta_id)
        values (${`SOL-REG-2097-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`}, ${activa.empresaId}::uuid, '2', ${p!.id}::uuid)`.execute(trx);
    })).rejects.toMatchObject({ code: '42501' });
    await expect(conContexto(dbApp, ctxJefe, async (trx) => {
      await sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado, propuesta_id)
        values (${`SOL-REG-2097-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`}, ${activa.empresaId}::uuid, '3', ${p!.id}::uuid)`.execute(trx);
    })).rejects.toMatchObject({ code: '42501' });
  });

  it('dar de baja la empresa descarta su propuesta abierta', async () => {
    const e = await existente();
    await reRegistrar(e);
    const jefe = await jefeConCodigo();
    desfase = 30_000;
    let r;
    try {
      r = await post('/bajas', { tipo: 'empresa', id: e.empresaId, motivo: 'Cierre', codigoTotp: jefe.c() }, jefe.token);
    } finally {
      desfase = 0;
    }
    expect(r.statusCode, r.body).toBe(200);
    expect((await solicitudesDe(e.empresaId))[0]!.estado).toBe('cancelada');
    const p = await propuestaDe(e.empresaId);
    expect(p).toMatchObject({ aplicada: false, hash_contrasena: null, representante_cifrado: null });
    expect(p.cerrada_en).not.toBeNull();
  });

  it('dos rechazos simultáneos de las solicitudes de una misma propuesta la dejan cerrada', async () => {
    const e = await existente();
    await reRegistrarEnBase(e, ['1', '2']);
    const [s1, s2] = await solicitudesDe(e.empresaId);
    const jefe = await crearUsuario('jefe');
    const ctx = { rol: 'jefe', usuarioId: jefe.id, empresaId: null, apartado: null } as const;
    const rechazar = async (trx: Parameters<Parameters<typeof conContexto>[2]>[0], id: string): Promise<void> => {
      await sql`update utoh.solicitudes_registro set estado = 'rechazada', resuelta_por = ${jefe.id}::uuid, motivo = 'x'
        where id = ${id}::uuid`.execute(trx);
      await sql`select utoh.propuesta_cerrar(${id}::uuid)`.execute(trx);
    };
    let soltar!: () => void;
    const espera = new Promise<void>((res) => { soltar = res; });
    let avisar!: () => void;
    const primeraLista = new Promise<void>((res) => { avisar = res; });
    const primera = conContexto(dbApp, ctx, async (trx) => {
      await rechazar(trx, s1!.id);
      avisar();
      await espera;
    });
    await primeraLista;
    const segunda = conContexto(dbApp, ctx, async (trx) => rechazar(trx, s2!.id));
    await new Promise((res) => setTimeout(res, 300));
    soltar();
    await Promise.all([primera, segunda]);
    const p = await propuestaDe(e.empresaId);
    expect(p).toMatchObject({ aplicada: false, hash_contrasena: null });
    expect(p.cerrada_en).not.toBeNull();
  });
});

const formatearRtnPrueba = (rtn: string): string => `${rtn.replaceAll('-', '').slice(0, 4)}-${rtn.replaceAll('-', '').slice(4, 8)}-${rtn.replaceAll('-', '').slice(8)}`;
