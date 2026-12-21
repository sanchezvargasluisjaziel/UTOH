import { readFileSync } from 'node:fs';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LLAVE_DATOS_PRUEBAS } from './llave.js';
import { crearCifrador } from '../src/cripto/cifrado.js';
import { conContexto, type Contexto } from '../src/db/contexto.js';
import { sembrarCatalogo, sembrarDemo } from '../src/db/semillas/sembrar.js';
import { crearDb } from '../src/db/conexion.js';
import { migrarHastaUltima } from '../src/db/migrar.js';
import type { BD } from '../src/db/tipos.js';
import type { Kysely } from 'kysely';
import { asegurarSuperLocal } from './global.js';
import { cargarEnv } from './ayuda.js';

const SISTEMA: Contexto = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null };
const CONTRASENA_DEMO = 'Contrasena-De-Prueba-2026';
// eslint-disable-next-line security/detect-non-literal-fs-filename
const catalogo = JSON.parse(readFileSync(new URL('../src/db/semillas/catalogo.json', import.meta.url), 'utf8')) as unknown[];

// Las semillas se confirman de verdad (no hay rollback), así que corren en su propia base
// y no contaminan a utoh_pruebas, que comparten las demás pruebas.
const BASE_SEMILLAS = 'utoh_semillas';
let db: Kysely<BD>;
const cifrador = crearCifrador(LLAVE_DATOS_PRUEBAS);

async function contar(tabla: string): Promise<number> {
  const { rows } = await conContexto(db, SISTEMA, (trx) => sql<{ n: string }>`select count(*)::text as n from ${sql.table(`utoh.${tabla}`)}`.execute(trx));
  return Number(rows[0]?.n);
}

async function consultar<T extends object>(consulta: ReturnType<typeof sql<T>>): Promise<T[]> {
  const { rows } = await conContexto(db, SISTEMA, (trx) => consulta.execute(trx));
  return rows;
}

function urlBase(variable: 'DATABASE_URL_DUENO', base: string): string {
  const valor = process.env['DATABASE_URL_DUENO'];
  if (!valor) throw new Error(`Falta ${variable} en backend/.env`);
  const url = new URL(valor);
  url.pathname = `/${base}`;
  return url.toString();
}

beforeAll(async () => {
  cargarEnv();
  const urlSuper = process.env['DATABASE_URL_SUPER'];
  if (!urlSuper) throw new Error('Falta DATABASE_URL_SUPER en backend/.env');
  asegurarSuperLocal(urlSuper);
  const admin = new pg.Client({ connectionString: urlSuper });
  await admin.connect();
  try {
    await admin.query(`drop database if exists ${BASE_SEMILLAS} with (force)`);
    await admin.query(`create database ${BASE_SEMILLAS} owner utoh_dueno`);
    await admin.query(`grant connect on database ${BASE_SEMILLAS} to utoh_app, utoh_lectura, utoh_sistema`);
  } finally {
    await admin.end();
  }
  const migracion = crearDb(urlBase('DATABASE_URL_DUENO', BASE_SEMILLAS), { max: 1 });
  try {
    await migrarHastaUltima(migracion);
  } finally {
    await migracion.destroy();
  }
  db = crearDb(urlBase('DATABASE_URL_DUENO', BASE_SEMILLAS), { max: 4 });
});

afterAll(async () => {
  await db.destroy();
  const urlSuper = process.env['DATABASE_URL_SUPER'] as string;
  const admin = new pg.Client({ connectionString: urlSuper });
  await admin.connect();
  try {
    await admin.query(`drop database if exists ${BASE_SEMILLAS} with (force)`);
  } finally {
    await admin.end();
  }
});

describe('sembrarCatalogo', () => {
  it('dos veces deja el mismo número de sustancias, igual al largo del JSON', async () => {
    await sembrarCatalogo(db);
    const segunda = await sembrarCatalogo(db);
    expect(segunda.insertadas).toBe(0);
    expect(await contar('sustancias')).toBe(catalogo.length);
  });

  it('R-22 queda con pcg 1810 y apartado 1', async () => {
    const [r22] = await consultar<{ pcg: string; apartado: string; pcg_confirmado: boolean }>(
      sql`select pcg::text, apartado, pcg_confirmado from utoh.sustancias where nombre = 'R-22'`);
    expect(r22).toEqual({ pcg: '1810', apartado: '1', pcg_confirmado: true });
  });

  it('las sustancias con PCG pendiente quedan con pcg_confirmado=false', async () => {
    const pendientes = await consultar<{ nombre: string; pcg_confirmado: boolean; pcg_nota: string | null }>(
      sql`select nombre, pcg_confirmado, pcg_nota from utoh.sustancias where nombre in ('R-141a', 'R-507F', 'FREON MO89')`);
    expect(pendientes).toHaveLength(3);
    for (const s of pendientes) {
      expect(s.pcg_confirmado, s.nombre).toBe(false);
      expect(s.pcg_nota, s.nombre).toContain('confirmar');
    }
  });

  it('los equipos del apartado 3 llevan tipo y refrigerante, sin PCG', async () => {
    const [e] = await consultar<{ tipo: string; refrigerante: string; pcg: string | null }>(
      sql`select tipo, refrigerante, pcg::text from utoh.sustancias where apartado = '3' and nombre like '%Split System'`);
    expect(e).toEqual({ tipo: 'equipo', refrigerante: 'R-410A / R-32', pcg: null });
  });
});

describe('sembrarDemo', () => {
  it('rechaza produccion sin conectarse', async () => {
    const trampa = { transaction: () => { throw new Error('se abrió una conexión'); } } as unknown as typeof db;
    await expect(sembrarDemo(trampa, cifrador, 'produccion', { contrasena: CONTRASENA_DEMO }))
      .rejects.toThrow('Las semillas de demostración no se permiten en producción');
  });

  it('exige la contraseña de demostración y que tenga al menos 12 caracteres', async () => {
    const trampa = { transaction: () => { throw new Error('se abrió una conexión'); } } as unknown as typeof db;
    const anterior = process.env['DEMO_CONTRASENA'];
    delete process.env['DEMO_CONTRASENA'];
    try {
      await expect(sembrarDemo(trampa, cifrador, 'desarrollo')).rejects.toThrow('DEMO_CONTRASENA');
      await expect(sembrarDemo(trampa, cifrador, 'desarrollo', { contrasena: 'corta' })).rejects.toThrow('12 caracteres');
    } finally {
      if (anterior !== undefined) process.env['DEMO_CONTRASENA'] = anterior;
    }
  });

  describe('con la demostración sembrada', () => {
    beforeAll(async () => {
      await sembrarDemo(db, cifrador, 'pruebas', { contrasena: CONTRASENA_DEMO });
    });

    it('crea 3 empresas, 8 usuarios, 3 cuotas de 2026, 3 asignaciones y 4 importaciones aprobadas', async () => {
      const empresas = await consultar<{ nombre: string; estado: string }>(sql`select nombre, estado from utoh.empresas order by nombre`);
      expect(empresas).toEqual([
        { nombre: 'ClimaCorp Equipos S.A.', estado: 'activa' },
        { nombre: 'EcoGas Honduras', estado: 'activa' },
        { nombre: 'FrioMax S.A.', estado: 'activa' },
      ]);

      const usuarios = await consultar<{ usuario: string; rol: string; requiere_mfa: boolean; debe_cambiar_contrasena: boolean; empresa: string | null }>(
        sql`select u.usuario::text, u.rol, u.requiere_mfa, u.debe_cambiar_contrasena, e.nombre as empresa
            from utoh.usuarios u left join utoh.empresas e on e.id = u.empresa_id order by u.usuario`);
      expect(usuarios.map((u) => u.usuario)).toEqual(['admin.cuota', 'admin.equipos', 'admin.sincuota', 'climacorp.equipos.sa',
        'ecogas.honduras', 'friomax.sa', 'ing.sistemas', 'jefe']);
      expect(Object.fromEntries(usuarios.map((u) => [u.usuario, u.rol]))).toEqual({
        jefe: 'jefe', 'admin.cuota': 'admin1', 'admin.sincuota': 'admin2', 'admin.equipos': 'admin3', 'ing.sistemas': 'ing',
        'friomax.sa': 'empresa', 'ecogas.honduras': 'empresa', 'climacorp.equipos.sa': 'empresa' });
      for (const u of usuarios) {
        expect(u.debe_cambiar_contrasena, u.usuario).toBe(false);
        if (u.rol !== 'empresa') expect(u.requiere_mfa, u.usuario).toBe(true);
      }
      expect(usuarios.find((u) => u.usuario === 'friomax.sa')?.empresa).toBe('FrioMax S.A.');

      const cuotas = await consultar<{ empresa: string; sustancia: string; anio: number; limite_tm: string }>(
        sql`select e.nombre as empresa, s.nombre as sustancia, c.anio, c.limite_tm::text from utoh.cuotas c
            join utoh.empresas e on e.id = c.empresa_id join utoh.sustancias s on s.id = c.sustancia_id order by s.nombre`);
      expect(cuotas).toEqual([
        { empresa: 'FrioMax S.A.', sustancia: 'R-134a', anio: 2026, limite_tm: '450.00' },
        { empresa: 'FrioMax S.A.', sustancia: 'R-22', anio: 2026, limite_tm: '500.00' },
        { empresa: 'FrioMax S.A.', sustancia: 'R-410A', anio: 2026, limite_tm: '800.00' },
      ]);

      const asignaciones = await consultar<{ empresa: string; apartado: string; sustancia: string }>(
        sql`select e.nombre as empresa, a.apartado, s.nombre as sustancia from utoh.asignaciones a
            join utoh.empresas e on e.id = a.empresa_id join utoh.sustancias s on s.id = a.sustancia_id order by e.nombre, s.nombre`);
      expect(asignaciones).toEqual([
        { empresa: 'ClimaCorp Equipos S.A.', apartado: '3', sustancia: 'Equipos de aire acondicionado tipo Split System' },
        { empresa: 'EcoGas Honduras', apartado: '2', sustancia: 'R-290 (Propano licuado)' },
        { empresa: 'EcoGas Honduras', apartado: '2', sustancia: 'R-600a (Isobutano)' },
      ]);

      const importaciones = await consultar<{ folio_utoh: string; estado: string; apartado: string; cantidad: string; tco2: string | null; folio_solicitud: string; anio_fiscal: number }>(
        sql`select folio_utoh, estado, apartado, cantidad::text, tco2::text, folio_solicitud, anio_fiscal from utoh.importaciones order by folio_utoh`);
      expect(importaciones.map((i) => [i.folio_utoh, i.estado, i.apartado, i.cantidad, i.tco2 === null ? null : Number(i.tco2)])).toEqual([
        ['UTOH-2026-M1-592044', 'aprobada', '1', '300.00000', 626400],
        ['UTOH-2026-M1-849201', 'aprobada', '1', '120.00000', 217200],
        ['UTOH-2026-M2-310982', 'aprobada', '2', '45.00000', null],
        ['UTOH-2026-M3-774190', 'aprobada', '3', '150.00000', null],
      ]);
      for (const i of importaciones) expect(i.folio_solicitud).toMatch(/^SOL-IMP-2026-M[123]-\d{6}$/);

      const registros = await consultar<{ empresa: string; apartado: string; estado: string; folio: string }>(
        sql`select e.nombre as empresa, r.apartado, r.estado, r.folio from utoh.solicitudes_registro r
            join utoh.empresas e on e.id = r.empresa_id order by e.nombre`);
      expect(registros.map((r) => [r.empresa, r.apartado, r.estado])).toEqual([
        ['ClimaCorp Equipos S.A.', '3', 'aprobada'],
        ['EcoGas Honduras', '2', 'aprobada'],
        ['FrioMax S.A.', '1', 'aprobada'],
      ]);
      for (const r of registros) expect(r.folio).toMatch(/^SOL-REG-2026-\d{6}$/);
    });

    it('los datos sensibles quedan cifrados y se descifran con su contexto', async () => {
      const [e] = await consultar<{ id: string; telefono_cifrado: string; representante_cifrado: string; direccion_cifrado: string }>(
        sql`select id, telefono_cifrado, representante_cifrado, direccion_cifrado from utoh.empresas where nombre = 'FrioMax S.A.'`);
      expect(e?.telefono_cifrado.startsWith('v1.')).toBe(true);
      expect(e?.telefono_cifrado).not.toContain('2550-1001');
      expect(cifrador.descifrar(e!.telefono_cifrado, `empresas.telefono.${e!.id}`)).toBe('+504 2550-1001');
      expect(cifrador.descifrar(e!.representante_cifrado, `empresas.representante.${e!.id}`)).toBe('Ing. Marta Elena Rivera');
      expect(cifrador.descifrar(e!.direccion_cifrado, `empresas.direccion.${e!.id}`)).toContain('San Pedro Sula');
      expect(() => cifrador.descifrar(e!.telefono_cifrado, `empresas.direccion.${e!.id}`)).toThrow();
    });

    it('guarda las contraseñas como hash Argon2id, nunca en claro', async () => {
      const usuarios = await consultar<{ hash_contrasena: string }>(sql`select hash_contrasena from utoh.usuarios`);
      expect(usuarios).toHaveLength(8);
      for (const u of usuarios) {
        expect(u.hash_contrasena).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
        expect(u.hash_contrasena).not.toContain(CONTRASENA_DEMO);
      }
    });

    it('dos veces no duplica', async () => {
      const tablas = ['empresas', 'usuarios', 'cuotas', 'asignaciones', 'solicitudes_registro', 'importaciones', 'sustancias', 'bitacora'];
      const antes = await Promise.all(tablas.map(contar));
      await sembrarDemo(db, cifrador, 'pruebas', { contrasena: CONTRASENA_DEMO });
      expect(await Promise.all(tablas.map(contar))).toEqual(antes);
    });

    it('deja una entrada de bitácora tipo general y la cadena íntegra', async () => {
      const generales = await consultar<{ accion: string }>(sql`select accion from utoh.bitacora where tipo = 'general' and accion = 'semillas_demo'`);
      expect(generales).toHaveLength(1);
      const problemas = await consultar<{ problema: string }>(sql`select * from utoh.verificar_cadena('bitacora')`);
      expect(problemas).toEqual([]);
    });
  });
});
