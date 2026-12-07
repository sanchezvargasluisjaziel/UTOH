import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hash } from '@node-rs/argon2';
import { sql, type Kysely, type Transaction } from 'kysely';
import { cargarConfigMigrador, cargarConfigSemillasDemo, type Entorno } from '../../config/index.js';
import { crearCifrador, type Cifrador } from '../../cripto/cifrado.js';
import { crearDb } from '../conexion.js';
import { conContexto, type Contexto } from '../contexto.js';
import type { BD } from '../tipos.js';

const SISTEMA: Contexto = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null };
const ANIO_DEMO = 2026;
const MIN_CONTRASENA = 12;
// Parámetros de Argon2id (OWASP): la Etapa 2 verificará con los mismos.
const ARGON2 = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

interface FilaCatalogo {
  nombre: string;
  fraccion: string;
  apartado: '1' | '2' | '3';
  pcg: number | null;
  pcg_confirmado: boolean;
  pcg_nota: string | null;
  refrigerante: string | null;
  tipo: 'equipo' | 'parte' | null;
}

function leerCatalogo(): FilaCatalogo[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  return JSON.parse(readFileSync(new URL('./catalogo.json', import.meta.url), 'utf8')) as FilaCatalogo[];
}

async function insertarCatalogo(trx: Transaction<BD>): Promise<number> {
  const { rows } = await sql<{ id: string }>`
    insert into utoh.sustancias (apartado, fraccion, nombre, pcg, pcg_confirmado, pcg_nota, refrigerante, tipo)
    select x.apartado, x.fraccion, x.nombre, x.pcg, x.pcg_confirmado, x.pcg_nota, x.refrigerante, x.tipo
      from jsonb_to_recordset(${JSON.stringify(leerCatalogo())}::jsonb)
        as x(apartado text, fraccion text, nombre text, pcg numeric, pcg_confirmado boolean, pcg_nota text, refrigerante text, tipo text)
    on conflict (apartado, lower(btrim(nombre))) do nothing
    returning id`.execute(trx);
  return rows.length;
}

/** Siembra el catálogo oficial. Idempotente: lo que ya existe (apartado + nombre) no se toca. */
export async function sembrarCatalogo(db: Kysely<BD>): Promise<{ insertadas: number }> {
  const insertadas = await conContexto(db, SISTEMA, insertarCatalogo);
  return { insertadas };
}

// ─── Datos de demostración (ficticios; vienen de js/data/demo-data.js y del README) ───────────

interface EmpresaDemo {
  nombre: string;
  rtn: string;
  representante: string;
  correo: string;
  telefono: string;
  direccion: string;
  usuario: string;
  apartado: '1' | '2' | '3';
}

const EMPRESAS: EmpresaDemo[] = [
  { nombre: 'FrioMax S.A.', rtn: '0801-1990-100001', representante: 'Ing. Marta Elena Rivera', correo: 'contacto@friomax.demo',
    telefono: '+504 2550-1001', direccion: 'Blvd. del Norte, San Pedro Sula, Cortés', usuario: 'friomax.sa', apartado: '1' },
  { nombre: 'EcoGas Honduras', rtn: '0501-1995-200002', representante: 'Lic. Carlos Andrés Mejía', correo: 'info@ecogas.demo',
    telefono: '+504 2220-2002', direccion: 'Col. Palmira, Tegucigalpa, Francisco Morazán', usuario: 'ecogas.honduras', apartado: '2' },
  { nombre: 'ClimaCorp Equipos S.A.', rtn: '0801-2001-300003', representante: 'Ing. Sofía Alejandra Torres', correo: 'ventas@climacorp.demo',
    telefono: '+504 2441-3003', direccion: 'Barrio Las Acacias, La Ceiba, Atlántida', usuario: 'climacorp.equipos.sa', apartado: '3' },
];

const PERSONAL = [
  { usuario: 'jefe', rol: 'jefe' },
  { usuario: 'admin.cuota', rol: 'admin1' },
  { usuario: 'admin.sincuota', rol: 'admin2' },
  { usuario: 'admin.equipos', rol: 'admin3' },
  { usuario: 'ing.sistemas', rol: 'ing' },
] as const;

const ASIGNACIONES = [
  { empresa: 'EcoGas Honduras', apartado: '2', sustancia: 'R-600a (Isobutano)' },
  { empresa: 'EcoGas Honduras', apartado: '2', sustancia: 'R-290 (Propano licuado)' },
  { empresa: 'ClimaCorp Equipos S.A.', apartado: '3', sustancia: 'Equipos de aire acondicionado tipo Split System' },
] as const;

const CUOTAS = [
  { sustancia: 'R-22', limiteTm: '500.00' },
  { sustancia: 'R-410A', limiteTm: '800.00' },
  { sustancia: 'R-134a', limiteTm: '450.00' },
] as const;

interface ImportacionDemo {
  empresa: string;
  apartado: '1' | '2' | '3';
  sustancia: string;
  fraccion: string;
  cantidad: number;
  fechaOrden: string;
  fechaLlegada: string;
  folioUtoh: string;
  codigo: string;
  equipo?: { descripcion: string; gas: string };
}

const IMPORTACIONES: ImportacionDemo[] = [
  { empresa: 'FrioMax S.A.', apartado: '1', sustancia: 'R-22', fraccion: '2903.71.00.00', cantidad: 120,
    fechaOrden: '2026-11-15', fechaLlegada: '2026-12-04', folioUtoh: 'UTOH-2026-M1-849201', codigo: '9F8A-44B1-C092-UTOH-7731' },
  { empresa: 'FrioMax S.A.', apartado: '1', sustancia: 'R-410A', fraccion: '3827.63.00.00', cantidad: 300,
    fechaOrden: '2026-12-28', fechaLlegada: '2027-01-11', folioUtoh: 'UTOH-2026-M1-592044', codigo: '3D7E-91A0-B842-UTOH-1109' },
  { empresa: 'EcoGas Honduras', apartado: '2', sustancia: 'R-600a (Isobutano)', fraccion: '2901.10.00.00', cantidad: 45,
    fechaOrden: '2026-05-10', fechaLlegada: '2026-05-28', folioUtoh: 'UTOH-2026-M2-310982', codigo: '7C1B-28F4-E650-UTOH-4920' },
  { empresa: 'ClimaCorp Equipos S.A.', apartado: '3', sustancia: 'Equipos de aire acondicionado tipo Split System', fraccion: '8415.10.00.00', cantidad: 150,
    fechaOrden: '2026-06-20', fechaLlegada: '2026-07-05', folioUtoh: 'UTOH-2026-M3-774190', codigo: '6A9D-53C2-F118-UTOH-8834',
    equipo: { descripcion: 'Minisplit Inverter 18,000 BTU', gas: 'R-410A' } },
];

function relleno(n: number | string): string {
  return String(n).padStart(6, '0');
}

// El año fiscal de la solicitud es el de (fecha de orden - 1 día), como utoh.anio_fiscal.
function anioFiscal(fecha: string): number {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.getUTCFullYear();
}

async function uno(trx: Transaction<BD>, consulta: ReturnType<typeof sql<{ id: string }>>, descripcion: string): Promise<string> {
  const { rows } = await consulta.execute(trx);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`Falta ${descripcion} en el catálogo o en la demostración.`);
  return id;
}

async function siguienteNumero(trx: Transaction<BD>, clave: string): Promise<string> {
  const { rows } = await sql<{ n: string }>`select utoh.siguiente_numero(${clave})::text as n`.execute(trx);
  return relleno(rows[0]?.n ?? '0');
}

function validarContrasena(contrasena: string | undefined): string {
  if (!contrasena) throw new Error('Falta DEMO_CONTRASENA: la contraseña de los usuarios de demostración es obligatoria y no tiene valor por defecto.');
  if (contrasena.length < MIN_CONTRASENA) throw new Error(`DEMO_CONTRASENA debe tener al menos ${MIN_CONTRASENA} caracteres.`);
  return contrasena;
}

/**
 * Siembra la demostración (empresas, usuarios, cuotas, asignaciones, registros e importaciones
 * aprobadas) en una sola transacción con contexto sistema. Idempotente: si algo ya existe no se
 * duplica, y la bitácora (que solo se agrega) recibe su entrada únicamente cuando se crean empresas.
 * Se niega en producción antes de abrir ninguna conexión.
 */
export async function sembrarDemo(
  db: Kysely<BD>,
  cifrador: Cifrador,
  entorno: Entorno,
  opciones: { contrasena?: string } = {},
): Promise<void> {
  if (entorno === 'produccion') throw new Error('Las semillas de demostración no se permiten en producción');
  const contrasena = validarContrasena(opciones.contrasena ?? process.env['DEMO_CONTRASENA']);

  const usuarios = [...PERSONAL.map((p) => ({ ...p, empresa: null as string | null })),
    ...EMPRESAS.map((e) => ({ usuario: e.usuario, rol: 'empresa', empresa: e.nombre }))];
  const hashes = await Promise.all(usuarios.map(() => hash(contrasena, ARGON2)));

  await conContexto(db, SISTEMA, async (trx) => {
    await insertarCatalogo(trx);
    await sql`insert into utoh.anios_fiscales (anio) values (${ANIO_DEMO}) on conflict do nothing`.execute(trx);

    // Empresas: los datos sensibles se cifran con '<tabla>.<columna>.<id>' como contexto,
    // así que el id se genera aquí para conocerlo antes de insertar.
    const empresaIds = new Map<string, string>();
    let empresasNuevas = 0;
    for (const e of EMPRESAS) {
      const { rows: existentes } = await sql<{ id: string }>`select id from utoh.empresas where utoh.solo_digitos(rtn) = utoh.solo_digitos(${e.rtn}) and estado <> 'sin_registro'`.execute(trx);
      if (existentes[0]) {
        empresaIds.set(e.nombre, existentes[0].id);
        continue;
      }
      const id = randomUUID();
      await sql`insert into utoh.empresas (id, nombre, rtn, correo, representante_cifrado, telefono_cifrado, direccion_cifrado, estado)
        values (${id}, ${e.nombre}, ${e.rtn}, ${e.correo},
          ${cifrador.cifrar(e.representante, `empresas.representante.${id}`)},
          ${cifrador.cifrar(e.telefono, `empresas.telefono.${id}`)},
          ${cifrador.cifrar(e.direccion, `empresas.direccion.${id}`)}, 'activa')`.execute(trx);
      empresaIds.set(e.nombre, id);
      empresasNuevas += 1;
    }

    for (const [i, u] of usuarios.entries()) {
      const empresaId = u.empresa === null ? null : (empresaIds.get(u.empresa) ?? null);
      // eslint-disable-next-line security/detect-object-injection
      const claveHash = hashes[i] as string;
      await sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id, requiere_mfa, debe_cambiar_contrasena)
        values (${u.usuario}, ${claveHash}, ${u.rol}, ${empresaId}, ${u.empresa === null}, false)
        on conflict (usuario) do nothing`.execute(trx);
    }
    const jefeId = await uno(trx, sql<{ id: string }>`select id from utoh.usuarios where usuario = 'jefe'`, 'el usuario jefe');

    const sustanciaId = (apartado: string, nombre: string): Promise<string> =>
      uno(trx, sql<{ id: string }>`select id from utoh.sustancias where apartado = ${apartado} and lower(btrim(nombre)) = lower(${nombre})`, `la sustancia ${nombre}`);

    for (const a of ASIGNACIONES) {
      await sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id)
        values (${empresaIds.get(a.empresa)}, ${a.apartado}, ${await sustanciaId(a.apartado, a.sustancia)})
        on conflict (empresa_id, apartado, sustancia_id) do nothing`.execute(trx);
    }

    for (const c of CUOTAS) {
      await sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm)
        values (${empresaIds.get('FrioMax S.A.')}, ${await sustanciaId('1', c.sustancia)}, ${ANIO_DEMO}, ${c.limiteTm})
        on conflict (empresa_id, sustancia_id, anio) do nothing`.execute(trx);
    }

    // Las solicitudes nacen pendientes (lo fuerza un disparador) y luego se aprueban.
    for (const e of EMPRESAS) {
      const empresaId = empresaIds.get(e.nombre);
      const { rows } = await sql`select 1 from utoh.solicitudes_registro where empresa_id = ${empresaId} and apartado = ${e.apartado} and estado in ('pendiente', 'aprobada')`.execute(trx);
      if (rows.length > 0) continue;
      const folio = `SOL-REG-${ANIO_DEMO}-${await siguienteNumero(trx, `SOL-REG-${ANIO_DEMO}`)}`;
      const { rows: [creada] } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado)
        values (${folio}, ${empresaId}, ${e.apartado}) returning id`.execute(trx);
      await sql`update utoh.solicitudes_registro set estado = 'aprobada', resuelta_en = now(), resuelta_por = ${jefeId}
        where id = ${creada?.id}`.execute(trx);
    }

    for (const m of IMPORTACIONES) {
      const { rows } = await sql`select 1 from utoh.importaciones where codigo_autorizacion = ${m.codigo}`.execute(trx);
      if (rows.length > 0) continue;
      const clave = `SOL-IMP-${anioFiscal(m.fechaOrden)}-M${m.apartado}`;
      const folio = `${clave}-${await siguienteNumero(trx, clave)}`;
      const gasId = m.equipo ? await sustanciaId('1', m.equipo.gas) : null;
      const equipo = m.equipo !== undefined;
      const { rows: [creada] } = await sql<{ id: string }>`insert into utoh.importaciones
        (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, fecha_llegada,
         descripcion, estado_equipo, tipo_articulo, marca, origen, gas_sustancia_id)
        values (${folio}, ${empresaIds.get(m.empresa)}, ${m.apartado}, ${await sustanciaId(m.apartado, m.sustancia)}, ${m.fraccion},
          ${m.cantidad}, ${m.fechaOrden}, ${m.fechaLlegada}, ${m.equipo?.descripcion ?? null},
          ${equipo ? 'nuevo' : null}, ${equipo ? 'equipo' : null}, ${equipo ? 'Marca de demostración' : null},
          ${equipo ? 'Origen de demostración' : null}, ${gasId})
        returning id`.execute(trx);
      // Apartado 1: el PCG aplicado es el de la sustancia y el TCO2eq es cantidad por PCG.
      await sql`update utoh.importaciones i set estado = 'aprobada', resuelta_en = now(), resuelta_por = ${jefeId},
          folio_utoh = ${m.folioUtoh}, codigo_autorizacion = ${m.codigo},
          pcg_aplicado = case when i.apartado = '1' then s.pcg end,
          tco2 = case when i.apartado = '1' then round(i.cantidad * s.pcg, 2) end
        from utoh.sustancias s where s.id = i.sustancia_id and i.id = ${creada?.id}`.execute(trx);
    }

    if (empresasNuevas > 0) {
      await sql`insert into utoh.bitacora (usuario_etiqueta, tipo, accion, detalle)
        values ('sistema', 'general', 'semillas_demo', ${JSON.stringify({ empresas: EMPRESAS.length, usuarios: usuarios.length, importaciones: IMPORTACIONES.length })}::jsonb)`.execute(trx);
    }
  });
}

async function main(): Promise<void> {
  const orden = process.argv[2];
  if (orden !== 'catalogo' && orden !== 'demo') {
    throw new Error('Uso: sembrar.ts catalogo | demo');
  }
  process.loadEnvFile(resolve(fileURLToPath(new URL('../../../', import.meta.url)), '.env'));
  // El catálogo solo necesita al dueño; la demostración además la llave de datos. Se valida todo
  // antes de conectarse.
  const config = cargarConfigMigrador(process.env);
  const demo = orden === 'demo' ? cargarConfigSemillasDemo(process.env) : null;
  const db = crearDb(config.db.urlDueno, { max: 1 });
  try {
    if (orden === 'catalogo') {
      const { insertadas } = await sembrarCatalogo(db);
      console.log(`Catálogo: ${insertadas} sustancias nuevas.`);
    } else if (demo !== null) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const llave = await readFile(resolve(demo.llaveDatosArchivo));
      await sembrarDemo(db, crearCifrador(llave), config.entorno);
      console.log('Demostración sembrada.');
    }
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
