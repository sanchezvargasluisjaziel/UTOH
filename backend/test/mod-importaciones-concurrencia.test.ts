import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conContexto } from '../src/db/contexto.js';
import { conFormulario, montarEntorno, SISTEMA, type Entorno } from './ayuda-importaciones.js';

// Concurrencia de la cuota (spec §6.2 y §11).
const AF = 2099;
let env: Entorno;

beforeAll(async () => {
  env = await montarEntorno();
});

afterAll(async () => {
  await env.cerrar();
});

const dormir = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Retiene el candado de la fila de la cuota mientras corre fn y lo suelta después. Las peticiones
 * que lanza fn pasan la revisión previa (que solo lee) y se forman todas en el candado de la
 * cuota: así la carrera es la de verdad y no depende de quién llegue primero.
 */
async function conCuotaRetenida<T>(cuotaId: string, fn: () => Promise<T>): Promise<T> {
  let soltar!: () => void;
  let retenida!: () => void;
  const espera = new Promise<void>((r) => { retenida = r; });
  const libera = new Promise<void>((r) => { soltar = r; });
  const retenedor = conContexto(env.dueno, SISTEMA, async (trx) => {
    await sql`select 1 from utoh.cuotas where id = ${cuotaId}::uuid for update`.execute(trx);
    retenida();
    await libera;
  });
  await espera;
  const trabajo = fn();
  await dormir(600);
  soltar();
  const [resultado] = await Promise.all([trabajo, retenedor]);
  return resultado;
}

const cuerpo = (sustanciaId: string, cantidad: number) => conFormulario({ apartado: '1', sustanciaId, cantidad, fechaOrden: `${AF}-06-15` });

const sumaCompromiso = async (empresaId: string, estado: string): Promise<number> => {
  const filas = await env.consulta<{ s: string }>(sql`select coalesce(sum(cantidad), 0)::text as s from utoh.importaciones
    where empresa_id = ${empresaId}::uuid and estado = ${estado}`);
  return Number(filas[0]!.s);
};

describe('concurrencia de la cuota', () => {
  it('solicitudes: con 10 TM, dos POST de 6 TM en paralelo terminan uno con 201 y el otro con el mensaje de cuota', async () => {
    const emp = await env.empresaActiva('1');
    const sus = await env.sustancia('1');
    const cuotaId = await env.cuota(emp.empresaId, sus.id, AF, 10);
    const token = await env.entrar(emp);

    const [a, b] = await conCuotaRetenida(cuotaId, () =>
      Promise.all([env.post('/importaciones', cuerpo(sus.id, 6), token), env.post('/importaciones', cuerpo(sus.id, 6), token)]),
    );
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    const perdedora = a.statusCode === 409 ? a : b;
    expect(perdedora.json()).toEqual({ error: `La cantidad (6.00 TM) supera la cuota restante (4.00 TM) de ${sus.nombre} para ${emp.nombre} en el AF ${AF}.` });
    expect(await sumaCompromiso(emp.empresaId, 'pendiente')).toBe(6);
    expect(await sumaCompromiso(emp.empresaId, 'aprobada')).toBe(0);
    const filas = await env.consulta(sql`select 1 from utoh.importaciones where empresa_id = ${emp.empresaId}::uuid`);
    expect(filas).toHaveLength(1);
  });

  it('solicitudes: tres de 4 TM contra 10 TM en paralelo, caben dos y la tercera recibe el mensaje', async () => {
    const emp = await env.empresaActiva('1');
    const sus = await env.sustancia('1');
    const cuotaId = await env.cuota(emp.empresaId, sus.id, AF, 10);
    const token = await env.entrar(emp);
    const r = await conCuotaRetenida(cuotaId, () => Promise.all([1, 2, 3].map(() => env.post('/importaciones', cuerpo(sus.id, 4), token))));
    expect(r.map((x) => x.statusCode).sort()).toEqual([201, 201, 409]);
    expect(r.find((x) => x.statusCode === 409)?.json()).toEqual({
      error: `La cantidad (4.00 TM) supera la cuota restante (2.00 TM) de ${sus.nombre} para ${emp.nombre} en el AF ${AF}.`,
    });
    expect(await sumaCompromiso(emp.empresaId, 'pendiente')).toBe(8);
  });

  it('aprobaciones: dos pendientes de 6 TM sobre 10 TM (sembradas sin disparadores), dos aprobaciones en paralelo: una 200 y la otra 409', async () => {
    const emp = await env.empresaActiva('1');
    const sus = await env.sustancia('1');
    const cuotaId = await env.cuota(emp.empresaId, sus.id, AF, 10);
    // La base no deja crear este estado: se siembra con el superusuario de pruebas y session_replication_role = replica.
    const a = await env.sembrar({ empresaId: emp.empresaId, sustanciaId: sus.id, cantidad: 6, anio: AF, estado: 'pendiente' });
    const b = await env.sembrar({ empresaId: emp.empresaId, sustanciaId: sus.id, cantidad: 6, anio: AF, estado: 'pendiente' });
    expect(await sumaCompromiso(emp.empresaId, 'pendiente')).toBe(12);
    // Dos jefes: cada uno con su propio código (el mismo código no se puede usar dos veces).
    const j1 = await env.crearUsuario('jefe');
    const j2 = await env.crearUsuario('jefe');
    const t1 = await env.entrar(j1);
    const t2 = await env.entrar(j2);

    const [r1, r2] = await env.conReloj(() =>
      conCuotaRetenida(cuotaId, () =>
        Promise.all([
          env.post(`/importaciones/${a}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(j1) }, t1),
          env.post(`/importaciones/${b}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(j2) }, t2),
        ]),
      ),
    );
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 409]);
    const perdedora = r1.statusCode === 409 ? r1 : r2;
    expect(perdedora.json()).toEqual({ error: `La cantidad (6.00 TM) supera la cuota restante (4.00 TM) de ${sus.nombre} para ${emp.nombre} en el AF ${AF}.` });
    expect(await sumaCompromiso(emp.empresaId, 'aprobada')).toBe(6);
    expect(await sumaCompromiso(emp.empresaId, 'aprobada')).toBeLessThanOrEqual(10);
    // La perdedora sigue pendiente, sin resolución firmada ni folio.
    const perdida = r1.statusCode === 409 ? a : b;
    const gana = r1.statusCode === 409 ? b : a;
    const filas = await env.consulta<{ id: string; estado: string; folio_utoh: string | null }>(
      sql`select id, estado, folio_utoh from utoh.importaciones where id in (${perdida}::uuid, ${gana}::uuid)`,
    );
    expect(filas.find((f) => f.id === perdida)).toMatchObject({ estado: 'pendiente', folio_utoh: null });
    expect(filas.find((f) => f.id === gana)?.estado).toBe('aprobada');
    expect(await env.consulta(sql`select 1 from utoh.resoluciones where objeto_id = ${perdida}::uuid`)).toHaveLength(0);
    expect(await env.consulta(sql`select 1 from utoh.resoluciones where objeto_id = ${gana}::uuid`)).toHaveLength(1);
  });

  it('aprobaciones: sin retener la cuota el resultado es el mismo (una 200 y la otra 409)', async () => {
    const emp = await env.empresaActiva('1');
    const sus = await env.sustancia('1');
    await env.cuota(emp.empresaId, sus.id, AF, 10);
    const a = await env.sembrar({ empresaId: emp.empresaId, sustanciaId: sus.id, cantidad: 6, anio: AF, estado: 'pendiente' });
    const b = await env.sembrar({ empresaId: emp.empresaId, sustanciaId: sus.id, cantidad: 6, anio: AF, estado: 'pendiente' });
    const j1 = await env.crearUsuario('jefe');
    const j2 = await env.crearUsuario('jefe');
    const t1 = await env.entrar(j1);
    const t2 = await env.entrar(j2);
    const [r1, r2] = await env.conReloj(() =>
      Promise.all([
        env.post(`/importaciones/${a}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(j1) }, t1),
        env.post(`/importaciones/${b}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(j2) }, t2),
      ]),
    );
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 409]);
    expect(await sumaCompromiso(emp.empresaId, 'aprobada')).toBe(6);
  });
});
