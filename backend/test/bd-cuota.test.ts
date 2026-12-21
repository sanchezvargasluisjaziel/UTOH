import { sql, type Transaction } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import type { BD } from '../src/db/tipos.js';
import { aprobar, empresa, enTx, falla, importacion, sustancia } from './ayuda-bd.js';
import { cerrarTodas } from './ayuda.js';

afterAll(cerrarTodas);

// La base hace cumplir la cuota aunque la API se equivoque (spec §2 y §6.2).
const EXCEDE = 'excede la cuota';

async function cuota(trx: Transaction<BD>, e: string, s: string, limiteTm: number, limiteTco2: number | null = null, anio = 2026): Promise<string> {
  await sql`insert into utoh.anios_fiscales (anio) values (${anio}) on conflict do nothing`.execute(trx);
  const { rows } = await sql<{ id: string }>`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm, limite_tco2)
    values (${e}, ${s}, ${anio}, ${limiteTm}, ${limiteTco2}) returning id`.execute(trx);
  return rows[0]?.id as string;
}

async function base(trx: Transaction<BD>, limiteTm = 100, pcg: number | null = null): Promise<{ e: string; s: string; c: string }> {
  const e = await empresa(trx, 'Cuota');
  const s = await sustancia(trx, '1', 'R-22', pcg);
  const c = await cuota(trx, e, s, limiteTm);
  return { e, s, c };
}

describe('cuota: al solicitar (aprobado + pendiente)', () => {
  it('rechaza una solicitud que excede lo disponible y acepta la que llega justo al límite', async () => {
    await enTx(async (trx) => {
      const { e, s } = await base(trx, 100);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 60 });
      await aprobar(trx, a);
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 30 });
      // Disponible: 100 − 60 aprobado − 30 pendiente = 10.
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values ('SOL-IMP-2026-M1-900001', ${e}, '1', ${s}, '2903.39.10.00', 10.01, '2026-06-15')`, undefined, EXCEDE);
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: '10.00' });
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values ('SOL-IMP-2026-M1-900002', ${e}, '1', ${s}, '2903.39.10.00', 0.01, '2026-06-15')`, undefined, EXCEDE);
    });
  });

  it('una sola solicitud igual al límite pasa', async () => {
    await enTx(async (trx) => {
      const { e, s } = await base(trx, 100);
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 100 });
    });
  });

  it('sin cuota para esa empresa, sustancia y año, o con la cuota dada de baja, se rechaza', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Sin cuota');
      const s = await sustancia(trx, '1', 'R-22');
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values ('SOL-IMP-2026-M1-900003', ${e}, '1', ${s}, '2903.39.10.00', 1, '2026-06-15')`, undefined, 'no tiene cuota');
      // La cuota de otro año no sirve.
      await cuota(trx, e, s, 100, null, 2027);
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values ('SOL-IMP-2026-M1-900004', ${e}, '1', ${s}, '2903.39.10.00', 1, '2026-06-15')`, undefined, 'no tiene cuota');
      const c = await cuota(trx, e, s, 100);
      await sql`update utoh.cuotas set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${c}`.execute(trx);
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values ('SOL-IMP-2026-M1-900005', ${e}, '1', ${s}, '2903.39.10.00', 1, '2026-06-15')`, undefined, 'no tiene cuota');
    });
  });

  it('los apartados 2 y 3 no llevan cuota', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Apartado 2');
      const s = await sustancia(trx, '2', 'R-600a');
      await importacion(trx, { empresaId: e, sustanciaId: s, apartado: '2', cantidad: 9999 });
    });
  });

  it('un límite TCO2eq manual menor que límite TM × PCG también se respeta', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Tco2');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      // 100 TM × 1810 = 181000, pero el límite manual es 18100 (equivale a 10 TM).
      await cuota(trx, e, s, 100, 18100);
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values ('SOL-IMP-2026-M1-900006', ${e}, '1', ${s}, '2903.39.10.00', 10.01, '2026-06-15')`, undefined, EXCEDE);
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 10 });
    });
  });
});

describe('cuota: al aprobar (solo lo aprobado, sin la propia)', () => {
  it('rechaza aprobar por encima del límite menos lo aprobado y acepta llegar justo al límite', async () => {
    await enTx(async (trx) => {
      const { e, s, c } = await base(trx, 100);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 70 });
      const b = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 30 });
      await aprobar(trx, a);
      // Con una cuota que se redujo por fuera de la regla (como dueño, quitando el disparador),
      // aprobar b (30) excedería: 70 + 30 > 90.
      await sql`alter table utoh.cuotas disable trigger cuotas_saldo`.execute(trx);
      await sql`update utoh.cuotas set limite_tm = 90 where id = ${c}`.execute(trx);
      await sql`alter table utoh.cuotas enable trigger cuotas_saldo`.execute(trx);
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(), folio_utoh = 'F-X', codigo_autorizacion = 'C-X' where id = ${b}`, undefined, EXCEDE);
      await sql`update utoh.cuotas set limite_tm = 100 where id = ${c}`.execute(trx);
      await aprobar(trx, b);
      const { rows } = await sql<{ restante_tm: string }>`select restante_tm from utoh.saldo_cuota(${e}, ${s}, 2026)`.execute(trx);
      expect(rows[0]?.restante_tm).toBe('0.00000');
    });
  });

  it('aprobar con la cuota dada de baja se rechaza', async () => {
    await enTx(async (trx) => {
      const { e, s, c } = await base(trx, 100);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 10 });
      await sql`update utoh.cuotas set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${c}`.execute(trx);
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(), folio_utoh = 'F-Y', codigo_autorizacion = 'C-Y' where id = ${a}`, undefined, 'no tiene cuota');
    });
  });

  it('rechazar, cancelar y anular no revisan la cuota', async () => {
    await enTx(async (trx) => {
      const { e, s, c } = await base(trx, 100);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 10 });
      const b = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 10 });
      await sql`update utoh.cuotas set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${c}`.execute(trx);
      await sql`update utoh.importaciones set estado = 'rechazada', resuelta_en = now() where id = ${a}`.execute(trx);
      await sql`update utoh.importaciones set estado = 'cancelada', resuelta_en = now() where id = ${b}`.execute(trx);
    });
  });
});

describe('cuota: cambiar el límite', () => {
  it('no baja de aprobado + pendiente; justo en ese valor sí', async () => {
    await enTx(async (trx) => {
      const { e, s, c } = await base(trx, 100);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 40 });
      await aprobar(trx, a);
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 25 });
      await falla(trx, '23514', sql`update utoh.cuotas set limite_tm = 64.99 where id = ${c}`, undefined, 'aprobado más lo pendiente');
      await sql`update utoh.cuotas set limite_tm = 65 where id = ${c}`.execute(trx);
      await sql`update utoh.cuotas set limite_tm = 500 where id = ${c}`.execute(trx);
    });
  });

  it('el límite TCO2eq manual tampoco baja de lo aprobado + pendiente', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Tco2 cambio');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      const c = await cuota(trx, e, s, 100);
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 10 });
      await falla(trx, '23514', sql`update utoh.cuotas set limite_tco2 = 18099 where id = ${c}`, undefined, 'aprobado más lo pendiente');
      await sql`update utoh.cuotas set limite_tco2 = 18100 where id = ${c}`.execute(trx);
    });
  });

  it('no se mueve a otra empresa, sustancia o año una cuota con solicitudes', async () => {
    await enTx(async (trx) => {
      const { e, s, c } = await base(trx, 100);
      const otra = await empresa(trx, 'Otra');
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 5 });
      await falla(trx, '23514', sql`update utoh.cuotas set empresa_id = ${otra} where id = ${c}`, undefined, 'tiene solicitudes');
      await sql`insert into utoh.anios_fiscales (anio) values (2030) on conflict do nothing`.execute(trx);
      await falla(trx, '23514', sql`update utoh.cuotas set anio = 2030 where id = ${c}`, undefined, 'tiene solicitudes');
    });
  });

  it('las funciones de la cuota son security definer y no las ejecuta PUBLIC', async () => {
    await enTx(async (trx) => {
      const { rows } = await sql<{ proname: string; prosecdef: boolean; publico: boolean }>`select p.proname, p.prosecdef,
          coalesce(p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0), true) as publico
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'utoh' and p.proname in ('validar_cuota_importacion', 'validar_cuota_cambio') order by p.proname`.execute(trx);
      expect(rows).toEqual([
        { proname: 'validar_cuota_cambio', prosecdef: true, publico: false },
        { proname: 'validar_cuota_importacion', prosecdef: true, publico: false },
      ]);
    });
  });
});
