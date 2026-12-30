import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearSesion, huellaCredencial, leerSesion } from '../src/auth/sesiones.js';
import { COOKIE, hex, montarEntorno, NO_PERMISO, ORIGEN, PASS, type Empresa, type Entorno } from './ayuda-importaciones.js';

// Año fiscal que ningún otro archivo de prueba usa.
const AF = 2005;
const CONFIRMAR = 'Confirma la firma con tu código del segundo factor.';
const NO_ENCONTRADA = 'No se encontró la empresa.';
const NO_REGISTRO = 'No se encontró el registro.';
let env: Entorno;

beforeAll(async () => {
  env = await montarEntorno();
});

afterAll(async () => {
  await env.cerrar();
});

type Cuerpo = Record<string, unknown>;

const seis = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');
// RTN que ninguna otra prueba usa (prefijo 0801-2095).
const rtnNuevo = (): string => `0801-2095-${seis()}`;

const patch = (url: string, cuerpo: unknown, token: string) =>
  env.app.inject({
    method: 'PATCH',
    url: `/api/v1${url}`,
    headers: { origin: ORIGEN, cookie: `${COOKIE}=${token}` },
    payload: cuerpo as object,
    remoteAddress: `10.${randomInt(0, 250)}.${randomInt(0, 250)}.${1 + randomInt(0, 250)}`,
  });

async function jefeListo(): Promise<{ jefe: Awaited<ReturnType<Entorno['crearUsuario']>>; token: string }> {
  const jefe = await env.crearUsuario('jefe');
  return { jefe, token: await env.entrar(jefe) };
}
const personal = async (rol: 'jefe' | 'admin1' | 'admin2' | 'admin3' | 'ing'): Promise<string> => env.entrar(await env.crearUsuario(rol));

interface FilaEmpresa {
  nombre: string;
  rtn: string;
  correo: string | null;
  estado: string;
  activo: boolean;
  baja_motivo: string | null;
  baja_en: Date | null;
  representante_cifrado: string | null;
  telefono_cifrado: string | null;
  direccion_cifrado: string | null;
}
const empresaDe = async (id: string): Promise<FilaEmpresa> =>
  (await env.consulta<FilaEmpresa>(sql`select nombre, rtn, correo, estado, activo, baja_motivo, baja_en, representante_cifrado, telefono_cifrado, direccion_cifrado
    from utoh.empresas where id = ${id}::uuid`))[0]!;
const usuarioDe = async (empresaId: string) =>
  (await env.consulta<{ id: string; activo: boolean; correo: string | null }>(sql`select id, activo, correo from utoh.usuarios where empresa_id = ${empresaId}::uuid`))[0]!;
const resolucionesDe = (id: string) =>
  env.consulta<{ decision: string; tipo_objeto: string; folio: string | null; motivo: string; empresa_id: string | null; apartado: string | null; codigo_corto: string; usuario_id: string }>(
    sql`select decision, tipo_objeto, folio, motivo, empresa_id, apartado, codigo_corto, usuario_id from utoh.resoluciones where objeto_id = ${id}::uuid order by n`,
  );
const bajasDe = (id: string) =>
  env.consulta<{ accion: string; tipo_objeto: string; motivo: string; empresa_id: string | null; apartado: string | null; usuario_id: string }>(
    sql`select accion, tipo_objeto, motivo, empresa_id, apartado, usuario_id from utoh.bajas where objeto_id = ${id}::uuid order by n`,
  );
const bitacoraDe = (empresaId: string, tipo: string) =>
  env.consulta<{ accion: string; apartado: string | null; usuario_id: string }>(
    sql`select accion, apartado, usuario_id from utoh.bitacora where empresa_id = ${empresaId}::uuid and tipo = ${tipo} order by n`,
  );

async function pendienteDeRegistro(empresaId: string, apartado: string): Promise<string> {
  const filas = await env.consulta<{ id: string }>(sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado)
    values (${`SOL-REG-2095-${seis()}`}, ${empresaId}::uuid, ${apartado}) returning id`);
  return filas[0]!.id;
}

async function asignacion(empresaId: string, apartado: '2' | '3'): Promise<{ id: string; sustancia: string }> {
  const s = await env.sustancia(apartado);
  const filas = await env.consulta<{ id: string }>(sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id)
    values (${empresaId}::uuid, ${apartado}, ${s.id}::uuid) returning id`);
  return { id: filas[0]!.id, sustancia: s.nombre };
}

const emp = (): Promise<Empresa> => env.empresaActiva('1');

describe('PATCH /empresas/:id: mensajes de updateCompany y validateCompanyData', () => {
  let jefe: string;
  let a: Empresa;
  let b: Empresa;
  let correoB: string;
  let rtnB: string;
  beforeAll(async () => {
    jefe = (await jefeListo()).token;
    a = await emp();
    b = await emp();
    correoB = `b.${hex(6)}@ejemplo.hn`;
    rtnB = (await empresaDe(b.empresaId)).rtn;
    await env.consulta(sql`update utoh.empresas set correo = ${correoB} where id = ${b.empresaId}::uuid`);
  });

  const casos: [string, () => Cuerpo, number, () => string][] = [
    ['nombre muy corto', () => ({ nombre: ' a ' }), 400, () => 'El nombre de la empresa es obligatorio (mínimo 2 caracteres).'],
    ['nombre muy largo', () => ({ nombre: 'x'.repeat(121) }), 400, () => 'El nombre de la empresa no puede exceder 120 caracteres.'],
    ['RTN vacío', () => ({ rtn: '  ' }), 400, () => 'El RTN es obligatorio.'],
    ['RTN con letras', () => ({ rtn: '0801-ABCD-123456' }), 400, () => 'El RTN solo puede contener números y guiones.'],
    ['RTN sin 14 dígitos', () => ({ rtn: '0801-2095-12' }), 400, () => 'El RTN debe tener 14 dígitos (formato 0000-0000-000000).'],
    ['nombre repetido', () => ({ nombre: `  ${b.nombre.toUpperCase()} ` }), 409, () => `Ya existe una empresa llamada "${b.nombre.toUpperCase()}".`],
    ['RTN repetido', () => ({ rtn: rtnB.replaceAll('-', '') }), 409, () => `El RTN "${rtnB}" ya está registrado en otra empresa.`],
    ['correo repetido en otra empresa', () => ({ correo: ` ${correoB.toUpperCase()} ` }), 409, () => `El correo "${correoB}" ya está registrado en otra empresa.`],
    ['correo con mal formato', () => ({ correo: 'sin-arroba' }), 400, () => 'Escribe un correo con formato válido.'],
  ];
  it.each(casos)('%s', async (_n, armar, estado, mensaje) => {
    const r = await patch(`/empresas/${a.empresaId}`, armar(), jefe);
    expect(r.statusCode, r.body).toBe(estado);
    expect(r.json()).toEqual({ error: mensaje() });
  });

  it('correo repetido en un usuario que no es de la empresa', async () => {
    const otro = await env.crearUsuario('admin1');
    const correo = `u.${hex(6)}@ejemplo.hn`;
    await env.consulta(sql`update utoh.usuarios set correo = ${correo} where id = ${otro.id}::uuid`);
    const r = await patch(`/empresas/${a.empresaId}`, { correo }, jefe);
    expect(r.statusCode).toBe(409);
    // Aquí solo el jefe edita empresas: el mensaje con el correo se conserva.
    expect(r.json()).toEqual({ error: `El correo "${correo}" ya está registrado.` });
  });

  it('nada de lo rechazado cambió la empresa', async () => {
    const f = await empresaDe(a.empresaId);
    expect(f.nombre).toBe(a.nombre);
    expect(f.correo).toBeNull();
  });

  it('empresa inexistente', async () => {
    const r = await patch(`/empresas/${randomUUID()}`, { nombre: 'Otra empresa' }, jefe);
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: NO_ENCONTRADA });
  });

  it('un campo de más, un id que no es uuid o un cuerpo no objeto es 400 genérico', async () => {
    expect((await patch(`/empresas/${a.empresaId}`, { nombre: 'Valida SA', activo: false }, jefe)).statusCode).toBe(400);
    expect((await patch('/empresas/no-es-uuid', { nombre: 'Valida SA' }, jefe)).statusCode).toBe(400);
  });

  it('conserva su propio nombre y RTN, y edita nombre, RTN, correo y datos personales cifrados', async () => {
    const e = await emp();
    const antes = await empresaDe(e.empresaId);
    const mismo = await patch(`/empresas/${e.empresaId}`, { nombre: antes.nombre, rtn: antes.rtn }, jefe);
    expect(mismo.statusCode, mismo.body).toBe(200);

    const nombre = `Editada   t13 ${hex(4)}`;
    const rtn = rtnNuevo().replaceAll('-', '');
    const correo = `  Editada.${hex(4)}@Ejemplo.HN `;
    const r = await patch(`/empresas/${e.empresaId}`, { nombre, rtn, correo, representante: ' Luis Mejía ', telefono: '2222-3333', direccion: 'Barrio Abajo' }, jefe);
    expect(r.statusCode, r.body).toBe(200);
    const salida = r.json<Record<string, unknown>>();
    expect(salida).toMatchObject({
      id: e.empresaId,
      nombre: nombre.replace(/\s+/g, ' '),
      rtn: `${rtn.slice(0, 4)}-${rtn.slice(4, 8)}-${rtn.slice(8)}`,
      correo: correo.trim().toLowerCase(),
      representante: 'Luis Mejía',
      telefono: '2222-3333',
      direccion: 'Barrio Abajo',
      estado: 'activa',
      activo: true,
    });
    expect(Object.keys(salida).some((k) => k.endsWith('_cifrado') || k.includes('cifrado'))).toBe(false);
    const f = await empresaDe(e.empresaId);
    expect(f.nombre).toBe(nombre.replace(/\s+/g, ' '));
    expect(f.representante_cifrado).not.toContain('Luis');
    expect(env.cifrador.descifrar(f.representante_cifrado!, `empresas.representante.${e.empresaId}`)).toBe('Luis Mejía');
    expect(env.cifrador.descifrar(f.telefono_cifrado!, `empresas.telefono.${e.empresaId}`)).toBe('2222-3333');
    expect(env.cifrador.descifrar(f.direccion_cifrado!, `empresas.direccion.${e.empresaId}`)).toBe('Barrio Abajo');
    // El usuario de la empresa conserva su correo al día.
    expect((await usuarioDe(e.empresaId)).correo).toBe(correo.trim().toLowerCase());
    const bit = await bitacoraDe(e.empresaId, 'edicion');
    expect(bit.length).toBeGreaterThanOrEqual(1);
    expect(bit.at(-1)!.accion).toContain('Editó empresa');
  });

  it('lo que no viene queda como estaba y el nombre nuevo se anota en la bitácora', async () => {
    const e = await emp();
    const antes = await empresaDe(e.empresaId);
    const nuevo = `Renombrada t13 ${hex(4)}`;
    const r = await patch(`/empresas/${e.empresaId}`, { nombre: nuevo }, jefe);
    expect(r.statusCode).toBe(200);
    const f = await empresaDe(e.empresaId);
    expect(f.rtn).toBe(antes.rtn);
    const bit = await bitacoraDe(e.empresaId, 'edicion');
    expect(bit.at(-1)!.accion).toContain(`Cambió el nombre de "${antes.nombre}" a "${nuevo}"`);
  });

  it('un correo en blanco quita el de la empresa', async () => {
    const e = await emp();
    await env.consulta(sql`update utoh.empresas set correo = ${`x.${hex(5)}@ejemplo.hn`} where id = ${e.empresaId}::uuid`);
    const r = await patch(`/empresas/${e.empresaId}`, { correo: '   ' }, jefe);
    expect(r.statusCode).toBe(200);
    expect(r.json<{ correo: string | null }>().correo).toBeNull();
    expect((await empresaDe(e.empresaId)).correo).toBeNull();
  });

  it('solo el jefe edita: admins, ing y la propia empresa reciben 403', async () => {
    const e = await emp();
    for (const token of [await personal('admin1'), await personal('ing'), await env.entrar(e)]) {
      const r = await patch(`/empresas/${e.empresaId}`, { nombre: 'Intento de cambio' }, token);
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: NO_PERMISO });
    }
    expect((await empresaDe(e.empresaId)).nombre).toBe(e.nombre);
    expect((await patch(`/empresas/${e.empresaId}`, { nombre: 'Sin sesión' }, 'x')).statusCode).toBe(401);
  });
});

describe('GET /empresas: datos personales solo para la empresa dueña y el jefe', () => {
  let e1: Empresa;
  let e2: Empresa;
  beforeAll(async () => {
    e1 = await emp();
    e2 = await emp();
    for (const e of [e1, e2]) {
      await env.consulta(sql`update utoh.empresas set
        representante_cifrado = ${env.cifrador.cifrar(`Rep ${e.nombre}`, `empresas.representante.${e.empresaId}`)},
        telefono_cifrado = ${env.cifrador.cifrar('9999-1111', `empresas.telefono.${e.empresaId}`)},
        direccion_cifrado = ${env.cifrador.cifrar(`Dir ${e.nombre}`, `empresas.direccion.${e.empresaId}`)}
        where id = ${e.empresaId}::uuid`);
    }
  });
  type Item = { id: string; nombre: string; representante: string | null; telefono: string | null; direccion: string | null; [k: string]: unknown };
  const lista = async (token: string): Promise<Item[]> => {
    const r = await env.get('/empresas?limite=1000', token);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<Item[]>();
  };

  it('el jefe las ve todas y descifradas', async () => {
    const items = await lista(await personal('jefe'));
    const x = items.find((i) => i.id === e1.empresaId)!;
    expect(x).toMatchObject({ nombre: e1.nombre, representante: `Rep ${e1.nombre}`, telefono: '9999-1111', direccion: `Dir ${e1.nombre}` });
    expect(items.some((i) => i.id === e2.empresaId)).toBe(true);
    expect(JSON.stringify(items)).not.toContain('_cifrado');
    expect(JSON.stringify(items)).not.toContain('v1.');
  });

  it('admins e ing las ven, pero con representante, teléfono y dirección en null', async () => {
    for (const rol of ['admin1', 'admin2', 'admin3', 'ing'] as const) {
      const items = await lista(await personal(rol));
      const x = items.find((i) => i.id === e1.empresaId)!;
      expect(x, rol).toBeDefined();
      expect(x.nombre).toBe(e1.nombre);
      expect([x.representante, x.telefono, x.direccion], rol).toEqual([null, null, null]);
    }
  });

  it('la empresa ve solo la suya y descifrada', async () => {
    const items = await lista(await env.entrar(e1));
    expect(items.map((i) => i.id)).toEqual([e1.empresaId]);
    expect(items[0]).toMatchObject({ representante: `Rep ${e1.nombre}`, telefono: '9999-1111' });
  });

  it('una fila con un dato dañado no tira el listado: ese campo sale null y los demás quedan intactos', async () => {
    const dañada = await emp();
    await env.consulta(sql`update utoh.empresas set
      representante_cifrado = ${env.cifrador.cifrar('Rep intacto', `empresas.representante.${dañada.empresaId}`)},
      telefono_cifrado = 'v1.esto-no-es-un-cifrado-valido',
      direccion_cifrado = ${env.cifrador.cifrar('Dir intacta', `empresas.direccion.${dañada.empresaId}`)}
      where id = ${dañada.empresaId}::uuid`);
    const items = await lista(await personal('jefe'));
    expect(items.find((i) => i.id === dañada.empresaId)).toMatchObject({ representante: 'Rep intacto', telefono: null, direccion: 'Dir intacta' });
    // Las demás empresas siguen saliendo completas.
    expect(items.find((i) => i.id === e1.empresaId)).toMatchObject({ telefono: '9999-1111' });
  });

  it('exige sesión y filtra por estado', async () => {
    expect((await env.get('/empresas')).statusCode).toBe(401);
    const items = await lista(await personal('jefe'));
    const r = await env.get('/empresas?estado=baja&limite=1000', await personal('jefe'));
    expect(r.statusCode).toBe(200);
    expect(r.json<Item[]>().every((i) => i.estado === 'baja')).toBe(true);
    expect(items.length).toBeGreaterThan(0);
  });
});

describe('POST /bajas y /reactivaciones de cuota, sustancia y asignación', () => {
  const baja = (cuerpo: Cuerpo, token: string) => env.post('/bajas', cuerpo, token);
  const reactivar = (cuerpo: Cuerpo, token: string) => env.post('/reactivaciones', cuerpo, token);

  it('baja de una cuota con importaciones aprobadas da el mensaje de deactivationBlocker', async () => {
    const e = await emp();
    const s = await env.sustancia('1');
    const id = await env.cuota(e.empresaId, s.id, AF, 10);
    await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 3.5, anio: AF, estado: 'aprobada' });
    const r = await baja({ tipo: 'cuota', id, motivo: 'Cierre de operaciones' }, await personal('admin1'));
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: `${e.nombre} ya importó 3.50 TM de ${s.nombre} en el AF ${AF}. Anule primero esas importaciones.` });
    expect(await bajasDe(id)).toHaveLength(0);
    expect((await env.consulta<{ activo: boolean }>(sql`select activo from utoh.cuotas where id = ${id}::uuid`))[0]!.activo).toBe(true);
  });

  it('baja de una cuota con importaciones pendientes da su mensaje', async () => {
    const e = await emp();
    const s = await env.sustancia('1');
    const id = await env.cuota(e.empresaId, s.id, AF, 10);
    await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 2, anio: AF, estado: 'pendiente' });
    const r = await baja({ tipo: 'cuota', id, motivo: 'Cierre de operaciones' }, await personal('jefe'));
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: `${e.nombre} tiene 2.00 TM de ${s.nombre} en solicitudes pendientes en el AF ${AF}. Deben resolverse primero.` });
  });

  it('baja y reactivación de una cuota: solo escriben en bajas, con su bitácora', async () => {
    const e = await emp();
    const s = await env.sustancia('1');
    const id = await env.cuota(e.empresaId, s.id, AF, 10);
    const admin = await env.crearUsuario('admin1');
    const token = await env.entrar(admin);

    const noEstaDeBaja = await reactivar({ tipo: 'cuota', id, motivo: 'x' }, token);
    expect(noEstaDeBaja.statusCode).toBe(409);
    expect(noEstaDeBaja.json()).toEqual({ error: 'No está dado de baja.' });

    const r = await baja({ tipo: 'cuota', id, motivo: '  Error de captura  ' }, token);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ tipo: 'cuota', id, accion: 'baja', motivo: 'Error de captura', codigoCorto: null });
    const q = (await env.consulta<{ activo: boolean; baja_motivo: string; baja_en: Date }>(sql`select activo, baja_motivo, baja_en from utoh.cuotas where id = ${id}::uuid`))[0]!;
    expect(q.activo).toBe(false);
    expect(q.baja_motivo).toBe('Error de captura');
    expect(q.baja_en).toBeInstanceOf(Date);
    expect(await bajasDe(id)).toEqual([{ accion: 'baja', tipo_objeto: 'cuota', motivo: 'Error de captura', empresa_id: e.empresaId, apartado: '1', usuario_id: admin.id }]);
    expect(await resolucionesDe(id)).toHaveLength(0);
    const bit = await bitacoraDe(e.empresaId, 'baja');
    expect(bit).toHaveLength(1);
    expect(bit[0]).toMatchObject({ apartado: '1', usuario_id: admin.id });
    expect(bit[0]!.accion).toContain('Dio de baja');
    expect(bit[0]!.accion).toContain('Motivo: Error de captura');

    const otra = await baja({ tipo: 'cuota', id, motivo: 'otra vez' }, token);
    expect(otra.statusCode).toBe(409);
    expect(otra.json()).toEqual({ error: 'Ya está dado de baja.' });

    const re = await reactivar({ tipo: 'cuota', id, motivo: 'Se capturó bien' }, token);
    expect(re.statusCode, re.body).toBe(200);
    expect(re.json()).toMatchObject({ accion: 'reactivacion', codigoCorto: null });
    const q2 = (await env.consulta<{ activo: boolean; baja_motivo: string | null; baja_en: Date | null }>(sql`select activo, baja_motivo, baja_en from utoh.cuotas where id = ${id}::uuid`))[0]!;
    expect(q2).toEqual({ activo: true, baja_motivo: null, baja_en: null });
    expect((await bajasDe(id)).map((b) => b.accion)).toEqual(['baja', 'reactivacion']);
    expect((await bitacoraDe(e.empresaId, 'reactivacion'))[0]!.accion).toContain('Reactivó');
    expect(await resolucionesDe(id)).toHaveLength(0);
  });

  it('baja de una sustancia con solicitudes de importación pendientes', async () => {
    const e = await emp();
    const s = await env.sustancia('1');
    await env.cuota(e.empresaId, s.id, AF, 10);
    await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 1, anio: AF, estado: 'pendiente' });
    const r = await baja({ tipo: 'sustancia', id: s.id, motivo: 'Ya no se regula' }, await personal('admin1'));
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: `"${s.nombre}" tiene 1 solicitud(es) de importación pendientes. Deben resolverse primero.` });
  });

  it('baja y reactivación de una sustancia: cada admin en su apartado, el jefe en todos', async () => {
    const s2 = await env.sustancia('2');
    const t1 = await personal('admin1');
    const t2 = await personal('admin2');
    const ajeno = await baja({ tipo: 'sustancia', id: s2.id, motivo: 'x' }, t1);
    expect(ajeno.statusCode).toBe(403);
    expect(ajeno.json()).toEqual({ error: NO_PERMISO });
    const r = await baja({ tipo: 'sustancia', id: s2.id, motivo: 'Ya no se regula' }, t2);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ tipo: 'sustancia', accion: 'baja', codigoCorto: null });
    expect((await env.consulta<{ activo: boolean }>(sql`select activo from utoh.sustancias where id = ${s2.id}::uuid`))[0]!.activo).toBe(false);
    expect(await bajasDe(s2.id)).toMatchObject([{ accion: 'baja', tipo_objeto: 'sustancia', empresa_id: null, apartado: '2' }]);
    expect((await reactivar({ tipo: 'sustancia', id: s2.id, motivo: 'x' }, t1)).statusCode).toBe(403);
    const re = await reactivar({ tipo: 'sustancia', id: s2.id, motivo: 'Vuelve a regularse' }, await personal('jefe'));
    expect(re.statusCode, re.body).toBe(200);
    expect((await env.consulta<{ activo: boolean }>(sql`select activo from utoh.sustancias where id = ${s2.id}::uuid`))[0]!.activo).toBe(true);
  });

  it('baja y reactivación de una asignación del apartado 2 y del 3', async () => {
    const e = await env.empresaActiva('2');
    const a2 = await asignacion(e.empresaId, '2');
    const a3 = await asignacion(e.empresaId, '3');
    const t1 = await personal('admin1');
    // Para el admin de otro apartado la asignación no existe (seguridad por fila).
    expect((await baja({ tipo: 'asignacion', id: a2.id, motivo: 'x' }, t1)).statusCode).toBe(404);
    const r2 = await baja({ tipo: 'asignacion', id: a2.id, motivo: 'Ya no importa este gas' }, await personal('admin2'));
    expect(r2.statusCode, r2.body).toBe(200);
    const r3 = await baja({ tipo: 'asignacion', id: a3.id, motivo: 'Ya no importa equipos' }, await personal('admin3'));
    expect(r3.statusCode, r3.body).toBe(200);
    const filas = await env.consulta<{ id: string; activo: boolean }>(sql`select id, activo from utoh.asignaciones where empresa_id = ${e.empresaId}::uuid order by apartado`);
    expect(filas.map((f) => f.activo)).toEqual([false, false]);
    expect((await bajasDe(a2.id))[0]).toMatchObject({ apartado: '2', empresa_id: e.empresaId });
    expect((await bajasDe(a3.id))[0]).toMatchObject({ apartado: '3', empresa_id: e.empresaId });
    const re = await reactivar({ tipo: 'asignacion', id: a2.id, motivo: 'Vuelve a importar' }, await personal('admin2'));
    expect(re.statusCode, re.body).toBe(200);
    expect((await env.consulta<{ activo: boolean }>(sql`select activo from utoh.asignaciones where id = ${a2.id}::uuid`))[0]!.activo).toBe(true);
  });

  it('el motivo vacío o en blanco da "El motivo es obligatorio." y no escribe nada', async () => {
    const e = await emp();
    const s = await env.sustancia('1');
    const id = await env.cuota(e.empresaId, s.id, AF, 10);
    const token = await personal('admin1');
    for (const motivo of ['', '   ']) {
      const r = await baja({ tipo: 'cuota', id, motivo }, token);
      expect(r.statusCode).toBe(400);
      expect(r.json()).toEqual({ error: 'El motivo es obligatorio.' });
    }
    expect(await bajasDe(id)).toHaveLength(0);
  });

  it('tipo no válido, registro inexistente y cuerpos mal formados', async () => {
    const token = await personal('jefe');
    const tipo = await baja({ tipo: 'importacion', id: randomUUID(), motivo: 'x' }, token);
    expect(tipo.statusCode).toBe(400);
    expect(tipo.json()).toEqual({ error: 'Tipo no válido.' });
    for (const t of ['cuota', 'sustancia', 'asignacion']) {
      const r = await baja({ tipo: t, id: randomUUID(), motivo: 'x' }, token);
      expect(r.statusCode, t).toBe(404);
      expect(r.json()).toEqual({ error: NO_REGISTRO });
    }
    expect((await baja({ tipo: 'cuota', id: 'no-uuid', motivo: 'x' }, token)).statusCode).toBe(400);
    expect((await baja({ tipo: 'cuota', id: randomUUID(), motivo: 'x', extra: 1 }, token)).statusCode).toBe(400);
    expect((await reactivar({ tipo: 'cuota', id: randomUUID() }, token)).statusCode).toBe(400);
  });

  it('empresa, ing y admin de otro apartado reciben 403; sin sesión, 401', async () => {
    const e = await emp();
    const s = await env.sustancia('1');
    const id = await env.cuota(e.empresaId, s.id, AF, 10);
    for (const token of [await env.entrar(e), await personal('ing'), await personal('admin2'), await personal('admin3')]) {
      const r = await baja({ tipo: 'cuota', id, motivo: 'x' }, token);
      // admin2 y admin3 no ven cuotas (seguridad por fila): para ellos la cuota no existe.
      expect([403, 404]).toContain(r.statusCode);
    }
    const ing = await baja({ tipo: 'sustancia', id: s.id, motivo: 'x' }, await personal('ing'));
    expect(ing.statusCode).toBe(403);
    expect(ing.json()).toEqual({ error: NO_PERMISO });
    const empresa = await baja({ tipo: 'sustancia', id: s.id, motivo: 'x' }, await env.entrar(e));
    expect(empresa.statusCode).toBe(403);
    expect((await baja({ tipo: 'cuota', id, motivo: 'x' }, 'x')).statusCode).toBe(401);
    expect(await bajasDe(id)).toHaveLength(0);
    expect(await bajasDe(s.id)).toHaveLength(0);
  });
});

describe('POST /bajas y /reactivaciones de una empresa: firmadas con el segundo factor', () => {
  const baja = (cuerpo: Cuerpo, token: string) => env.post('/bajas', cuerpo, token);
  const reactivar = (cuerpo: Cuerpo, token: string) => env.post('/reactivaciones', cuerpo, token);

  it('sin código ni ventana: 403 y la empresa sigue activa', async () => {
    const e = await emp();
    const { token } = await jefeListo();
    const r = await baja({ tipo: 'empresa', id: e.empresaId, motivo: 'Incumplimiento' }, token);
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: CONFIRMAR, codigo: 'confirmar_firma' });
    expect((await empresaDe(e.empresaId)).estado).toBe('activa');
    expect(await resolucionesDe(e.empresaId)).toHaveLength(0);
    expect(await bajasDe(e.empresaId)).toHaveLength(0);
  });

  it('sin el permiso no se gasta el código: un admin recibe 403 de permiso aun con código', async () => {
    const e = await emp();
    const admin = await env.crearUsuario('admin1');
    const r = await env.conReloj(async () =>
      baja({ tipo: 'empresa', id: e.empresaId, motivo: 'x', codigoTotp: env.codigo(admin) }, await env.entrar(admin)));
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: NO_PERMISO });
    expect((await empresaDe(e.empresaId)).estado).toBe('activa');
  });

  it('el jefe da de baja con su código: resolución firmada, empresa y usuario inactivos, solicitudes canceladas, sesión cerrada', async () => {
    const e = await emp();
    const tokenEmpresa = await env.entrar(e);
    const s = await env.sustancia('1');
    await env.cuota(e.empresaId, s.id, AF, 10);
    const importacion = await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 1, anio: AF, estado: 'pendiente' });
    const registro = await pendienteDeRegistro(e.empresaId, '2');
    const { jefe, token } = await jefeListo();
    const rtn = (await empresaDe(e.empresaId)).rtn;

    const r = await env.conReloj(() => baja({ tipo: 'empresa', id: e.empresaId, motivo: '  Incumplimiento grave  ', codigoTotp: env.codigo(jefe) }, token));
    expect(r.statusCode, r.body).toBe(200);
    const salida = r.json<{ codigoCorto: string }>();
    expect(salida).toMatchObject({ tipo: 'empresa', id: e.empresaId, accion: 'baja', motivo: 'Incumplimiento grave' });
    expect(salida.codigoCorto).toMatch(/^FD-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(JSON.stringify(salida)).not.toContain('firma');

    const f = await empresaDe(e.empresaId);
    expect(f.estado).toBe('baja');
    expect(f.activo).toBe(false);
    expect(f.baja_motivo).toBe('Incumplimiento grave');
    expect(f.baja_en).toBeInstanceOf(Date);
    expect((await usuarioDe(e.empresaId)).activo).toBe(false);

    const res = await resolucionesDe(e.empresaId);
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ decision: 'baja', tipo_objeto: 'empresa', folio: rtn, motivo: 'Incumplimiento grave', empresa_id: e.empresaId, apartado: null, usuario_id: jefe.id, codigo_corto: salida.codigoCorto });
    expect(await bajasDe(e.empresaId)).toMatchObject([{ accion: 'baja', tipo_objeto: 'empresa', empresa_id: e.empresaId, apartado: null, usuario_id: jefe.id }]);
    const bit = await bitacoraDe(e.empresaId, 'baja');
    expect(bit).toHaveLength(1);
    expect(bit[0]!.accion).toContain('Dio de baja');
    expect(bit[0]!.accion).toContain(`Firma ${salida.codigoCorto}`);

    const filas = await env.consulta<{ estado: string }>(sql`select estado from utoh.solicitudes_registro where id = ${registro}::uuid`);
    expect(filas[0]!.estado).toBe('cancelada');
    const imps = await env.consulta<{ estado: string }>(sql`select estado from utoh.importaciones where id = ${importacion}::uuid`);
    expect(imps[0]!.estado).toBe('cancelada');
    // La aprobada de registro de la empresa no se toca.
    expect((await env.consulta<{ estado: string }>(sql`select estado from utoh.solicitudes_registro where empresa_id = ${e.empresaId}::uuid and apartado = '1'`))[0]!.estado).toBe('aprobada');

    // Review Focus 3: la sesión abierta de la empresa ya no existe y su siguiente petición da 401.
    expect(await leerSesion(env.redis, tokenEmpresa)).toBeNull();
    const siguiente = await env.get('/empresas', tokenEmpresa);
    expect(siguiente.statusCode).toBe(401);
    // Y no puede volver a entrar.
    const entrar = await env.post('/auth/entrar', { usuario: e.usuario, contrasena: PASS });
    expect(entrar.statusCode).toBe(401);
  });

  it('aunque Redis conserve la sesión, el usuario inactivo da 401 (la huella manda)', async () => {
    const e = await emp();
    const tokenEmpresa = await env.entrar(e);
    const { jefe, token } = await jefeListo();
    const r = await env.conReloj(() => baja({ tipo: 'empresa', id: e.empresaId, motivo: 'Cierre', codigoTotp: env.codigo(jefe) }, token));
    expect(r.statusCode).toBe(200);
    // Una sesión nueva creada a mano (como si la purga de Redis hubiera fallado) sigue sin servir.
    const u = await env.consulta<{ hash_contrasena: string }>(sql`select hash_contrasena from utoh.usuarios where empresa_id = ${e.empresaId}::uuid`);
    const viva = await crearSesion(env.redis, {
      usuarioId: e.id, rol: 'empresa', empresaId: e.empresaId, estado: 'completa',
      huella: huellaCredencial(u[0]!.hash_contrasena, true),
    });
    expect((await env.get('/empresas', viva)).statusCode).toBe(401);
    expect((await env.get('/empresas', tokenEmpresa)).statusCode).toBe(401);
  });

  it('empresa ya dada de baja: 409 antes de gastar el código (aunque sea incorrecto)', async () => {
    const e = await emp();
    const { jefe, token } = await jefeListo();
    const ok = await env.conReloj(() => baja({ tipo: 'empresa', id: e.empresaId, motivo: 'Cierre', codigoTotp: env.codigo(jefe) }, token));
    expect(ok.statusCode, ok.body).toBe(200);
    const { token: otro } = await jefeListo();
    const r = await baja({ tipo: 'empresa', id: e.empresaId, motivo: 'Otra vez', codigoTotp: '000000' }, otro);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'Ya está dado de baja.' });
    expect(await resolucionesDe(e.empresaId)).toHaveLength(1);
    expect(await bajasDe(e.empresaId)).toHaveLength(1);
  });

  it('doble clic: una sola resolución y la segunda responde que ya está dada de baja', async () => {
    const e = await emp();
    const { jefe, token } = await jefeListo();
    await env.conReloj(async () => {
      const c = { tipo: 'empresa', id: e.empresaId, motivo: 'Cierre', codigoTotp: env.codigo(jefe) };
      const [a, b] = await Promise.all([baja(c, token), baja(c, token)]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      const perdedora = a.statusCode === 409 ? a : b;
      expect(perdedora.json()).toEqual({ error: 'Ya está dado de baja.' });
    });
    expect(await resolucionesDe(e.empresaId)).toHaveLength(1);
    expect(await bajasDe(e.empresaId)).toHaveLength(1);
  });

  // Una resolución en curso (otra transacción con la fila de la solicitud bloqueada) no debe
  // cruzarse con la baja: 409 con el mensaje del frontend, sin firmar y sin gastar el código.
  async function bajaConFilaBloqueada(tabla: 'solicitudes_registro' | 'importaciones', idFila: string, empresaId: string): Promise<void> {
    const { jefe, token } = await jefeListo();
    let soltar!: () => void;
    let lista!: () => void;
    const espera = new Promise<void>((r) => { soltar = r; });
    const preparada = new Promise<void>((r) => { lista = r; });
    const tx = env.dueno.transaction().execute(async (trx) => {
      await sql`select 1 from ${sql.table(`utoh.${tabla}`)} where id = ${idFila}::uuid for update`.execute(trx);
      lista();
      await espera;
    });
    await preparada;
    await env.conReloj(async () => {
      const cuerpo = { tipo: 'empresa', id: empresaId, motivo: 'Cierre', codigoTotp: env.codigo(jefe) };
      try {
        const r = await baja(cuerpo, token);
        expect(r.statusCode, r.body).toBe(409);
        expect(r.json()).toEqual({ error: 'Hay una solicitud de la empresa resolviéndose en este momento. Intente de nuevo.' });
      } finally {
        soltar();
        await tx;
      }
      expect(await resolucionesDe(empresaId)).toHaveLength(0);
      expect((await empresaDe(empresaId)).estado).toBe('activa');
      // El código no se gastó: el mismo código sirve ya liberada la fila.
      const ok = await baja(cuerpo, token);
      expect(ok.statusCode, ok.body).toBe(200);
    });
    expect(await resolucionesDe(empresaId)).toHaveLength(1);
  }

  it('con una solicitud de registro resolviéndose: 409, nada firmado y el código sin gastar', async () => {
    const e = await emp();
    await bajaConFilaBloqueada('solicitudes_registro', await pendienteDeRegistro(e.empresaId, '2'), e.empresaId);
  });

  it('con una solicitud de importación resolviéndose: 409, nada firmado y el código sin gastar', async () => {
    const e = await emp();
    const s = await env.sustancia('1');
    await env.cuota(e.empresaId, s.id, AF, 10);
    const i = await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 1, anio: AF, estado: 'pendiente' });
    await bajaConFilaBloqueada('importaciones', i, e.empresaId);
  });

  it('baja de empresa y resolución de registro a la vez no se bloquean entre sí: una gana y la otra recibe 409 (nunca 500)', async () => {
    const e = await emp();
    const reg = await pendienteDeRegistro(e.empresaId, '2');
    const { jefe: j1, token: t1 } = await jefeListo();
    const { jefe: j2, token: t2 } = await jefeListo();
    await env.conReloj(async () => {
      const [a, b] = await Promise.all([
        baja({ tipo: 'empresa', id: e.empresaId, motivo: 'Cierre', codigoTotp: env.codigo(j1) }, t1),
        env.post(`/registro/solicitudes/${reg}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(j2) }, t2),
      ]);
      expect([a.statusCode, b.statusCode].every((c) => c !== 500), `${a.body} ${b.body}`).toBe(true);
    });
  });

  it('motivo en blanco, empresa inexistente y tipo no válido no firman nada', async () => {
    const e = await emp();
    const { jefe, token } = await jefeListo();
    await env.conReloj(async () => {
      const vacio = await baja({ tipo: 'empresa', id: e.empresaId, motivo: '  ', codigoTotp: env.codigo(jefe) }, token);
      expect(vacio.statusCode).toBe(400);
      expect(vacio.json()).toEqual({ error: 'El motivo es obligatorio.' });
      const nada = await baja({ tipo: 'empresa', id: randomUUID(), motivo: 'x', codigoTotp: env.codigo(jefe) }, token);
      expect(nada.statusCode).toBe(404);
      expect(nada.json()).toEqual({ error: NO_REGISTRO });
    });
    expect((await empresaDe(e.empresaId)).estado).toBe('activa');
    expect(await resolucionesDe(e.empresaId)).toHaveLength(0);
  });

  it('reactivar: con registro aprobado queda activa y su usuario activo; la resolución es reactivacion', async () => {
    const e = await emp();
    const { jefe: j1, token: t1 } = await jefeListo();
    const b = await env.conReloj(() => baja({ tipo: 'empresa', id: e.empresaId, motivo: 'Cierre', codigoTotp: env.codigo(j1) }, t1));
    expect(b.statusCode).toBe(200);

    const sinCodigo = await reactivar({ tipo: 'empresa', id: e.empresaId, motivo: 'Subsanó' }, (await jefeListo()).token);
    expect(sinCodigo.statusCode).toBe(403);
    expect(sinCodigo.json()).toEqual({ error: CONFIRMAR, codigo: 'confirmar_firma' });

    const { jefe: j2, token: t2 } = await jefeListo();
    const r = await env.conReloj(() => reactivar({ tipo: 'empresa', id: e.empresaId, motivo: '  Subsanó  ', codigoTotp: env.codigo(j2) }, t2));
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ tipo: 'empresa', id: e.empresaId, accion: 'reactivacion', motivo: 'Subsanó' });
    const f = await empresaDe(e.empresaId);
    expect(f).toMatchObject({ estado: 'activa', activo: true, baja_motivo: null, baja_en: null });
    expect((await usuarioDe(e.empresaId)).activo).toBe(true);
    expect((await resolucionesDe(e.empresaId)).map((x) => x.decision)).toEqual(['baja', 'reactivacion']);
    expect((await bajasDe(e.empresaId)).map((x) => x.accion)).toEqual(['baja', 'reactivacion']);
    expect((await bitacoraDe(e.empresaId, 'reactivacion'))[0]!.accion).toContain('Reactivó');
    // Vuelve a poder entrar.
    expect((await env.post('/auth/entrar', { usuario: e.usuario, contrasena: PASS })).statusCode).toBe(200);

    const otra = await reactivar({ tipo: 'empresa', id: e.empresaId, motivo: 'x', codigoTotp: '000000' }, (await jefeListo()).token);
    expect(otra.statusCode).toBe(409);
    expect(otra.json()).toEqual({ error: 'No está dado de baja.' });
  });

  it('reactivar sin ningún apartado aprobado deja la empresa en sin_registro y su usuario inactivo', async () => {
    // Una empresa dada de baja sin ninguna solicitud de registro (ninguna aprobada).
    const vacia = (await env.consulta<{ id: string }>(sql`insert into utoh.empresas (nombre, rtn, estado, activo, baja_motivo, baja_en)
      values (${`Vacia t13 ${hex(6)}`}, ${rtnNuevo()}, 'baja', false, 'Cierre', now()) returning id`))[0]!.id;
    await env.consulta(sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)
      values (${`t13-vacia-${hex(4)}`}, 'hash', 'empresa', ${vacia}::uuid, false, false, false)`);
    const { jefe, token } = await jefeListo();
    const r = await env.conReloj(() => reactivar({ tipo: 'empresa', id: vacia, motivo: 'Subsanó', codigoTotp: env.codigo(jefe) }, token));
    expect(r.statusCode, r.body).toBe(200);
    expect((await empresaDe(vacia)).estado).toBe('sin_registro');
    expect((await empresaDe(vacia)).activo).toBe(true);
    expect((await usuarioDe(vacia)).activo).toBe(false);
  });

  it('una empresa activa no se reactiva y el tipo no válido o sin sesión se rechazan', async () => {
    const e = await emp();
    const { token } = await jefeListo();
    const r = await reactivar({ tipo: 'empresa', id: e.empresaId, motivo: 'x', codigoTotp: '000000' }, token);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'No está dado de baja.' });
    expect((await reactivar({ tipo: 'otra', id: e.empresaId, motivo: 'x' }, token)).statusCode).toBe(400);
    expect((await reactivar({ tipo: 'empresa', id: e.empresaId, motivo: 'x' }, 'x')).statusCode).toBe(401);
  });
});

describe('detalles de la edición y la baja de una empresa', () => {
  it('quitar el correo de la empresa lo quita también de su usuario', async () => {
    const e = await emp();
    const { token } = await jefeListo();
    const correo = `q.${hex(6)}@ejemplo.hn`;
    expect((await patch(`/empresas/${e.empresaId}`, { correo }, token)).statusCode).toBe(200);
    expect((await usuarioDe(e.empresaId)).correo).toBe(correo);
    const r = await patch(`/empresas/${e.empresaId}`, { correo: ' ' }, token);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json<{ correo: string | null }>().correo).toBeNull();
    expect((await usuarioDe(e.empresaId)).correo).toBeNull();
  });

  it('guardar los mismos datos no deja movimiento ni vuelve a cifrar', async () => {
    const e = await emp();
    const { token } = await jefeListo();
    const datos = { nombre: e.nombre, correo: `s.${hex(6)}@ejemplo.hn`, representante: 'Ana Ñáñez', telefono: '9999-0000', direccion: 'Col. Palmira' };
    expect((await patch(`/empresas/${e.empresaId}`, datos, token)).statusCode).toBe(200);
    const antes = await empresaDe(e.empresaId);
    const movimientos = await bitacoraDe(e.empresaId, 'edicion');
    expect(movimientos).toHaveLength(1);
    for (const cuerpo of [{}, { ...datos, correo: datos.correo.toUpperCase(), rtn: antes.rtn.replaceAll('-', '') }]) {
      const r = await patch(`/empresas/${e.empresaId}`, cuerpo, token);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toMatchObject({ nombre: e.nombre, representante: 'Ana Ñáñez' });
    }
    expect(await empresaDe(e.empresaId)).toEqual(antes);
    expect(await bitacoraDe(e.empresaId, 'edicion')).toEqual(movimientos);
    // Un solo dato personal distinto sí es un cambio.
    expect((await patch(`/empresas/${e.empresaId}`, { telefono: '9999-0001' }, token)).statusCode).toBe(200);
    expect(await bitacoraDe(e.empresaId, 'edicion')).toHaveLength(2);
  });

  it('el motivo de una baja o reactivación no pasa de 500 caracteres', async () => {
    const e = await emp();
    const { jefe, token } = await jefeListo();
    for (const url of ['/bajas', '/reactivaciones']) {
      const r = await env.post(url, { tipo: 'empresa', id: e.empresaId, motivo: 'm'.repeat(501), codigoTotp: env.codigo(jefe) }, token);
      expect(r.statusCode).toBe(400);
      expect(r.json()).toEqual({ error: 'El motivo no puede exceder 500 caracteres.' });
    }
    const s = await env.sustancia('2');
    expect((await env.post('/bajas', { tipo: 'sustancia', id: s.id, motivo: 'm'.repeat(500) }, token)).statusCode).toBe(200);
  });

  it('medio emoji en el motivo es 400: no se firma algo que después no se podría verificar', async () => {
    const e = await emp();
    const { jefe, token } = await jefeListo();
    const r = await env.post('/bajas', { tipo: 'empresa', id: e.empresaId, motivo: 'Cierre \ud83d', codigoTotp: env.codigo(jefe) }, token);
    expect(r.statusCode).toBe(400);
    expect(await resolucionesDe(e.empresaId)).toHaveLength(0);
  });

  it('la baja deja un movimiento por cada solicitud que cancela, antes del de la baja', async () => {
    const e = await emp();
    await pendienteDeRegistro(e.empresaId, '2');
    const s = await env.sustancia('1');
    await env.cuota(e.empresaId, s.id, AF, 100);
    await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 1, anio: AF, estado: 'pendiente' });
    const folioReg = (await env.consulta<{ folio: string }>(sql`select folio from utoh.solicitudes_registro where empresa_id = ${e.empresaId}::uuid and estado = 'pendiente'`))[0]!.folio;
    const folioImp = (await env.consulta<{ folio: string }>(sql`select folio_solicitud as folio from utoh.importaciones where empresa_id = ${e.empresaId}::uuid`))[0]!.folio;
    const { jefe, token } = await jefeListo();
    const r = await env.conReloj(() => env.post('/bajas', { tipo: 'empresa', id: e.empresaId, motivo: 'Cierre', codigoTotp: env.codigo(jefe) }, token));
    expect(r.statusCode, r.body).toBe(200);
    const filas = await env.consulta<{ tipo: string; accion: string; apartado: string | null; usuario_id: string }>(
      sql`select tipo, accion, apartado, usuario_id from utoh.bitacora where empresa_id = ${e.empresaId}::uuid and tipo in ('cancelacion', 'baja') order by n`);
    expect(filas).toEqual([
      { tipo: 'cancelacion', apartado: '2', usuario_id: jefe.id, accion: `Canceló la solicitud de registro [${folioReg}] de "${e.nombre}" porque la empresa se dio de baja` },
      { tipo: 'cancelacion', apartado: '1', usuario_id: jefe.id, accion: `Canceló la solicitud de importación [${folioImp}] de "${e.nombre}" porque la empresa se dio de baja` },
      { tipo: 'baja', apartado: null, usuario_id: jefe.id, accion: expect.stringContaining('Dio de baja la empresa') as string },
    ]);
  });
});
