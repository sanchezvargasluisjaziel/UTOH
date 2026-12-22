import { sql, type Transaction } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import type { BD } from '../src/db/tipos.js';
import { aprobar, anular, empresa, enTx, estadoDe, importacion, sustancia, usuario } from './ayuda-bd.js';
import { cerrarTodas } from './ayuda.js';

afterAll(cerrarTodas);

interface Saldo {
  cuota_id: string | null; cuota_activa: boolean | null;
  limite_tm: string; usado_tm: string; pendiente_tm: string; restante_tm: string; disponible_tm: string;
  limite_tco2: string | null; usado_tco2: string | null; pendiente_tco2: string | null; restante_tco2: string | null; disponible_tco2: string | null;
}

async function saldo(trx: Transaction<BD>, e: string, s: string, anio = 2026, excluir: string | null = null): Promise<Saldo[]> {
  const { rows } = await sql<Saldo>`select * from utoh.saldo_cuota(${e}, ${s}, ${anio}, ${excluir})`.execute(trx);
  return rows.map((f) => ({
    ...f,
    limite_tco2: legible(f.limite_tco2), usado_tco2: legible(f.usado_tco2), pendiente_tco2: legible(f.pendiente_tco2),
    restante_tco2: legible(f.restante_tco2), disponible_tco2: legible(f.disponible_tco2),
  }));
}

/** El TCO2eq viene exacto: quita los ceros de sobra (deja 2 decimales al menos) y conserva todo lo demás. */
function legible(v: string | null): string | null {
  if (v === null) return null;
  const [entero, decimales = ''] = v.split('.');
  return `${entero}.${decimales.replace(/0+$/, '').padEnd(2, '0')}`;
}

async function cuota(trx: Transaction<BD>, e: string, s: string, limiteTm: number, limiteTco2: number | null = null, anio = 2026): Promise<string> {
  await sql`insert into utoh.anios_fiscales (anio) values (${anio}) on conflict do nothing`.execute(trx);
  const { rows } = await sql<{ id: string }>`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm, limite_tco2) values (${e}, ${s}, ${anio}, ${limiteTm}, ${limiteTco2}) returning id`.execute(trx);
  return rows[0]?.id as string;
}

async function r22(trx: Transaction<BD>, pcg: number | null = 1810): Promise<{ e: string; s: string; cuotaId: string }> {
  const e = await empresa(trx, 'FrioMax');
  const s = await sustancia(trx, '1', 'R-22', pcg);
  const cuotaId = await cuota(trx, e, s, 500);
  return { e, s, cuotaId };
}

describe('saldo_cuota', () => {
  it('aprobada 120 y pendiente 50: usado, pendiente, restante y disponible en TM', async () => {
    await enTx(async (trx) => {
      const { e, s, cuotaId } = await r22(trx);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 120 });
      await aprobar(trx, a, 1810, 217200);
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 50 });
      const filas = await saldo(trx, e, s);
      expect(filas).toHaveLength(1);
      expect(filas[0]).toMatchObject({ cuota_id: cuotaId, cuota_activa: true, limite_tm: '500.00', usado_tm: '120.00000', pendiente_tm: '50.00000', restante_tm: '380.00000', disponible_tm: '330.00000' });
    });
  });

  it('TCO2eq: usado 217200.00 y disponible (500−170)·1810 = 597300.00', async () => {
    await enTx(async (trx) => {
      const { e, s } = await r22(trx);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 120 });
      await aprobar(trx, a, 1810, 217200);
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 50 });
      const f = (await saldo(trx, e, s))[0];
      expect(f).toMatchObject({ limite_tco2: '905000.00', usado_tco2: '217200.00', pendiente_tco2: '90500.00', restante_tco2: '687800.00', disponible_tco2: '597300.00' });
    });
  });

  it('un límite tco2 manual de 900000 se usa en lugar de 500·1810', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'FrioMax');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      await cuota(trx, e, s, 500, 900000);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 120 });
      await aprobar(trx, a, 1810, 217200);
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 50 });
      const f = (await saldo(trx, e, s))[0];
      expect(f).toMatchObject({ limite_tco2: '900000.00', restante_tco2: '682800.00', disponible_tco2: '592300.00' });
    });
  });

  it('sin PCG las columnas tco2 vienen null, aun con límite manual', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'FrioMax');
      const s = await sustancia(trx, '1', 'Sin factor', null);
      await cuota(trx, e, s, 500, 900000);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 120 });
      await aprobar(trx, a);
      const f = (await saldo(trx, e, s))[0];
      expect(f).toMatchObject({ limite_tm: '500.00', usado_tm: '120.00000', restante_tm: '380.00000', limite_tco2: '900000.00', usado_tco2: null, pendiente_tco2: null, restante_tco2: null, disponible_tco2: null });
      // Sin límite manual tampoco hay límite tco2.
      const s2 = await sustancia(trx, '1', 'Sin factor 2', null);
      await cuota(trx, e, s2, 500);
      expect((await saldo(trx, e, s2))[0]).toMatchObject({ limite_tco2: null, usado_tco2: null, restante_tco2: null, disponible_tco2: null });
    });
  });

  it('p_excluir quita esa importación de la suma', async () => {
    await enTx(async (trx) => {
      const { e, s } = await r22(trx);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 120 });
      await aprobar(trx, a, 1810, 217200);
      const p = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 50 });
      expect((await saldo(trx, e, s, 2026, a))[0]).toMatchObject({ usado_tm: '0.00000', pendiente_tm: '50.00000', disponible_tm: '450.00000', usado_tco2: '0.00' });
      expect((await saldo(trx, e, s, 2026, p))[0]).toMatchObject({ usado_tm: '120.00000', pendiente_tm: '0.00000', disponible_tm: '380.00000' });
      expect((await saldo(trx, e, s, 2026, null))[0]).toMatchObject({ usado_tm: '120.00000', pendiente_tm: '50.00000' });
    });
  });

  it('las rechazada, cancelada y anulada no cuentan', async () => {
    await enTx(async (trx) => {
      const { e, s } = await r22(trx);
      const u = await usuario(trx);
      const rech = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 10 });
      await estadoDe(trx, rech, 'rechazada');
      const canc = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 20 });
      await estadoDe(trx, canc, 'cancelada');
      const anul = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 30 });
      await aprobar(trx, anul, 1810, 54300);
      expect((await saldo(trx, e, s))[0]).toMatchObject({ usado_tm: '30.00000' });
      await anular(trx, anul, u);
      expect((await saldo(trx, e, s))[0]).toMatchObject({ usado_tm: '0.00000', pendiente_tm: '0.00000', restante_tm: '500.00000', disponible_tm: '500.00000' });
    });
  });

  it('solo cuenta la empresa, la sustancia y el año fiscal pedidos', async () => {
    await enTx(async (trx) => {
      const { e, s } = await r22(trx);
      const otra = await empresa(trx, 'Otra');
      const s2 = await sustancia(trx, '1', 'R-12', 10900);
      await importacion(trx, { empresaId: otra, sustanciaId: s, cantidad: 7 });
      await importacion(trx, { empresaId: e, sustanciaId: s2, cantidad: 8 });
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 9, fechaOrden: '2027-03-01', folio: 'SOL-IMP-2027-M1-000999' });
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 4, fechaOrden: '2027-01-01', folio: 'SOL-IMP-2026-M1-000998' });
      expect((await saldo(trx, e, s, 2026))[0]).toMatchObject({ pendiente_tm: '4.00000' });
      // 2027 tiene su propia cuota (la amplia de la ayuda) y solo cuenta lo de ese año.
      expect((await saldo(trx, e, s, 2027))[0]).toMatchObject({ limite_tm: '10000000.00', pendiente_tm: '9.00000', disponible_tm: '9999991.00000' });
    });
  });

  it('sin cuota: una fila con cuota_id null y límites 0, como getQuotaBalance', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      const filas = await saldo(trx, e, s);
      expect(filas).toEqual([{
        cuota_id: null, cuota_activa: null,
        limite_tm: '0.00', usado_tm: '0.00000', pendiente_tm: '0.00000', restante_tm: '0.00000', disponible_tm: '0.00000',
        limite_tco2: null, usado_tco2: '0.00', pendiente_tco2: '0.00', restante_tco2: null, disponible_tco2: null,
      }]);
      // Con importaciones y sin cuota los saldos salen negativos. La base ya no deja solicitar sin
      // cuota: se simulan datos previos borrando la cuota como dueño después de aprobar.
      await cuota(trx, e, s, 500);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 12 });
      await aprobar(trx, a, 1810, 21720);
      await sql`delete from utoh.cuotas where empresa_id = ${e} and sustancia_id = ${s}`.execute(trx);
      expect((await saldo(trx, e, s))[0]).toMatchObject({ cuota_id: null, usado_tm: '12.00000', restante_tm: '-12.00000', disponible_tm: '-12.00000', limite_tco2: null });
    });
  });

  it('una cuota inactiva se reporta con cuota_activa false', async () => {
    await enTx(async (trx) => {
      const { e, s, cuotaId } = await r22(trx);
      await sql`update utoh.cuotas set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${cuotaId}`.execute(trx);
      expect((await saldo(trx, e, s))[0]).toMatchObject({ cuota_id: cuotaId, cuota_activa: false, limite_tm: '500.00' });
    });
  });

  it('redondea el TCO2eq a 2 decimales', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '1', 'R-134a', 1430.333);
      await cuota(trx, e, s, 10);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: '0.01' });
      // La base exige tco2 = cantidad × PCG aplicado (0021): 0.01 × 1430.333.
      await aprobar(trx, a, 1430.333, 14.30333);
      // El límite se redondea a 2 decimales; lo usado es el tco2 guardado, sin redondear (0016).
      expect((await saldo(trx, e, s))[0]).toMatchObject({ limite_tco2: '14303.33', usado_tco2: '14.30333', restante_tco2: '14289.02667' });
    });
  });

  // Migración 0015: cada aprobada cuenta con el tCO2 que guardó al aprobarse (decisión 2.8 A); las
  // pendientes no guardan tCO2 y se calculan con el PCG vigente.
  it('cambiar el PCG después de aprobar no cambia el tCO2 usado; lo pendiente sí sigue al PCG vigente', async () => {
    await enTx(async (trx) => {
      const { e, s } = await r22(trx);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 120 });
      await aprobar(trx, a, 1810, 217200);
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 50 });
      const antes = (await saldo(trx, e, s))[0];
      expect(antes).toMatchObject({ usado_tco2: '217200.00', pendiente_tco2: '90500.00' });
      await sql`update utoh.sustancias set pcg = 2000 where id = ${s}`.execute(trx);
      const despues = (await saldo(trx, e, s))[0];
      // Límite 500 × 2000 = 1000000; usado sigue en 217200; pendiente 50 × 2000 = 100000.
      expect(despues).toMatchObject({
        usado_tm: '120.00000', pendiente_tm: '50.00000',
        limite_tco2: '1000000.00', usado_tco2: '217200.00', pendiente_tco2: '100000.00',
        restante_tco2: '782800.00', disponible_tco2: '682800.00',
      });
    });
  });

  it('suma el tCO2 guardado de cada aprobada aunque se hayan aprobado con PCG distintos', async () => {
    await enTx(async (trx) => {
      const { e, s } = await r22(trx);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 10 });
      await aprobar(trx, a, 1810, 18100);
      await sql`update utoh.sustancias set pcg = 1000 where id = ${s}`.execute(trx);
      const b = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 10 });
      await aprobar(trx, b, 1000, 10000);
      expect((await saldo(trx, e, s))[0]).toMatchObject({ usado_tm: '20.00000', usado_tco2: '28100.00' });
      // p_excluir deja fuera también su tCO2 guardado.
      expect((await saldo(trx, e, s, 2026, a))[0]).toMatchObject({ usado_tco2: '10000.00' });
    });
  });

  it('una aprobada sin tCO2 guardado (sin PCG al aprobarse) cuenta con el PCG vigente', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'FrioMax');
      const s = await sustancia(trx, '1', 'Sin factor aún', null);
      await cuota(trx, e, s, 500);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 10 });
      await aprobar(trx, a);
      expect((await saldo(trx, e, s))[0]).toMatchObject({ usado_tco2: null });
      await sql`update utoh.sustancias set pcg = 100 where id = ${s}`.execute(trx);
      const b = await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: 5 });
      await aprobar(trx, b, 100, 500);
      // 500 guardado de b más 10 × 100 de a, que no guardó tCO2.
      expect((await saldo(trx, e, s))[0]).toMatchObject({ usado_tco2: '1500.00' });
    });
  });

  it('es security invoker y stable', async () => {
    await enTx(async (trx) => {
      const { rows } = await sql<{ prosecdef: boolean; provolatile: string }>`select prosecdef, provolatile from pg_proc where oid = 'utoh.saldo_cuota(uuid, uuid, int, uuid)'::regprocedure`.execute(trx);
      expect(rows[0]).toEqual({ prosecdef: false, provolatile: 's' });
    });
  });
});
