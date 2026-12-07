import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { aprobar, anular, cuotaAmplia, empresa, enTx, estadoDe, falla, folioImp, folioReg, importacion, sustancia, usuario } from './ayuda-bd.js';
import { cerrarTodas } from './ayuda.js';

afterAll(cerrarTodas);

describe('solicitudes_registro', () => {
  it('una sola pendiente o aprobada por empresa y apartado', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      await sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${e}, '1')`.execute(trx);
      await falla(trx, '23505', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${e}, '1')`, 'solicitudes_registro_activa_unica');
      // Otro apartado y otra empresa no chocan.
      await sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${e}, '2')`.execute(trx);
      const otra = await empresa(trx, 'Dos');
      await sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${otra}, '1')`.execute(trx);
    });
  });

  it('una rechazada previa no estorba, una aprobada sí', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const { rows } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${e}, '3') returning id`.execute(trx);
      await sql`update utoh.solicitudes_registro set estado = 'rechazada', resuelta_en = now() where id = ${rows[0]?.id}`.execute(trx);
      const { rows: r2 } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${e}, '3') returning id`.execute(trx);
      await sql`update utoh.solicitudes_registro set estado = 'aprobada', resuelta_en = now() where id = ${r2[0]?.id}`.execute(trx);
      await falla(trx, '23505', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${e}, '3')`, 'solicitudes_registro_activa_unica');
    });
  });

  it('vence = creada + 5 días por defecto', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const { rows } = await sql<{ dias: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${e}, '1')
        returning extract(epoch from (vence_en - creada_en)) / 86400 as dias`.execute(trx);
      expect(Number(rows[0]?.dias)).toBe(5);
    });
  });

  it('estado final no cambia', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const nueva = async (apartado: string): Promise<string> => {
        const { rows } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${e}, ${apartado}) returning id`.execute(trx);
        return rows[0]?.id as string;
      };
      const rechazada = await nueva('1');
      await sql`update utoh.solicitudes_registro set estado = 'rechazada', resuelta_en = now() where id = ${rechazada}`.execute(trx);
      await falla(trx, '23514', sql`update utoh.solicitudes_registro set estado = 'aprobada' where id = ${rechazada}`, undefined, 'ya no cambia');
      const cancelada = await nueva('2');
      await sql`update utoh.solicitudes_registro set estado = 'cancelada', resuelta_en = now() where id = ${cancelada}`.execute(trx);
      for (const destino of ['pendiente', 'aprobada', 'rechazada', 'vencida']) {
        await falla(trx, '23514', sql`update utoh.solicitudes_registro set estado = ${destino}, resuelta_en = now() where id = ${cancelada}`, undefined, 'ya no cambia');
      }
      // Tampoco cambian sus datos de resolución.
      await falla(trx, '23514', sql`update utoh.solicitudes_registro set motivo = 'x' where id = ${cancelada}`, undefined, 'ya no cambia');
    });
  });

  it('los datos de la solicitud no cambian, ni pendiente', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const otra = await empresa(trx, 'Dos');
      const { rows } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${e}, '1') returning id`.execute(trx);
      const id = rows[0]?.id as string;
      const m = 'no se pueden modificar';
      await falla(trx, '23514', sql`update utoh.solicitudes_registro set empresa_id = ${otra} where id = ${id}`, undefined, m);
      await falla(trx, '23514', sql`update utoh.solicitudes_registro set apartado = '2' where id = ${id}`, undefined, m);
      await falla(trx, '23514', sql`update utoh.solicitudes_registro set folio = ${folioReg()} where id = ${id}`, undefined, m);
      await falla(trx, '23514', sql`update utoh.solicitudes_registro set vence_en = vence_en + interval '1 day' where id = ${id}`, undefined, m);
    });
  });

  it('una pendiente pasa a aprobada, rechazada, vencida o cancelada y exige resuelta_en', async () => {
    await enTx(async (trx) => {
      const u = await usuario(trx);
      for (const destino of ['aprobada', 'rechazada', 'vencida', 'cancelada']) {
        const e = await empresa(trx, `Empresa ${destino}`);
        const { rows } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${e}, '1') returning id`.execute(trx);
        const id = rows[0]?.id as string;
        await falla(trx, '23514', sql`update utoh.solicitudes_registro set estado = ${destino} where id = ${id}`, 'solicitudes_registro_resolucion_completa');
        await sql`update utoh.solicitudes_registro set estado = ${destino}, resuelta_en = now(), resuelta_por = ${u} where id = ${id}`.execute(trx);
        const { rows: r } = await sql<{ estado: string }>`select estado from utoh.solicitudes_registro where id = ${id}`.execute(trx);
        expect(r[0]?.estado).toBe(destino);
      }
    });
  });

  it('folio con formato SOL-REG-AAAA-NNNNNN y único', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      for (const malo of ['SOL-REG-2026-123', 'SOL-REG-26-000001', 'sol-reg-2026-000001', 'SOL-IMP-2026-000001', 'SOL-REG-2026-0000011']) {
        await falla(trx, '23514', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${malo}, ${e}, '1')`, 'solicitudes_registro_folio_formato');
      }
      await sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values ('SOL-REG-2026-000001', ${e}, '1')`.execute(trx);
      await falla(trx, '23505', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values ('SOL-REG-2026-000001', ${e}, '2')`, 'solicitudes_registro_folio_unico');
    });
  });

  it('apartado, estado y empresa se validan, y nace pendiente', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      await falla(trx, '23514', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${e}, '4')`, 'solicitudes_registro_apartado_valido');
      const { rows } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${e}, '1') returning id`.execute(trx);
      await falla(trx, '23514', sql`update utoh.solicitudes_registro set estado = 'rara', resuelta_en = now() where id = ${rows[0]?.id}`, 'solicitudes_registro_estado_valido');
      await falla(trx, '23503', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, gen_random_uuid(), '1')`);
      await falla(trx, '23514', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado, estado, resuelta_en) values (${folioReg()}, ${e}, '1', 'aprobada', now())`, undefined, 'nace pendiente');
    });
  });
});

describe('importaciones: datos', () => {
  it('cantidad > 0 y ≤ 10,000,000', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      for (const mala of ['0', '-1', '10000000.01']) {
        await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
          values (${folioImp()}, ${e}, '1', ${s}, '2903.39.10.00', ${mala}, '2026-06-15')`, 'importaciones_cantidad_rango');
      }
      // El máximo va en el apartado 2: en el 1 agotaría la cuota (máximo 10,000,000) de las siguientes.
      const s2 = await sustancia(trx, '2', 'R-600a');
      await importacion(trx, { empresaId: e, sustanciaId: s2, apartado: '2', cantidad: '10000000' });
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: '0.01' });
      await importacion(trx, { empresaId: e, sustanciaId: s, cantidad: '12.5' });
    });
  });

  it('cantidad entera en apartado 3', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '3', 'Minisplit');
      const insertar = (cantidad: string): ReturnType<typeof sql> => sql`insert into utoh.importaciones
        (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, estado_equipo, tipo_articulo, marca, origen, gas_texto)
        values (${folioImp('3')}, ${e}, '3', ${s}, '2903.39.10.00', ${cantidad}, '2026-06-15', 'nuevo', 'equipo', 'Marca', 'México', 'Sin gas')`;
      await falla(trx, '23514', insertar('2.5'), 'importaciones_cantidad_entera_apartado_3');
      await insertar('3').execute(trx);
      await insertar('3.00').execute(trx);
    });
  });

  it('llegada ≥ orden', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, fecha_llegada)
        values (${folioImp()}, ${e}, '1', ${s}, '2903.39.10.00', 5, '2026-06-15', '2026-06-14')`, 'importaciones_llegada_posterior');
      await importacion(trx, { empresaId: e, sustanciaId: s, fechaLlegada: '2026-06-15' });
      await importacion(trx, { empresaId: e, sustanciaId: s, fechaLlegada: '2026-07-01' });
    });
  });

  it('anio_fiscal se calcula de la fecha de orden y no se puede fijar a mano', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s, fechaOrden: '2027-01-01', folio: folioImp('1', 2026) });
      const b = await importacion(trx, { empresaId: e, sustanciaId: s, fechaOrden: '2027-01-02', folio: folioImp('1', 2027) });
      const { rows } = await sql<{ id: string; anio_fiscal: number }>`select id, anio_fiscal from utoh.importaciones where id in (${a}, ${b})`.execute(trx);
      expect(rows.find((r) => r.id === a)?.anio_fiscal).toBe(2026);
      expect(rows.find((r) => r.id === b)?.anio_fiscal).toBe(2027);
      await falla(trx, '428C9', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, anio_fiscal)
        values (${folioImp()}, ${e}, '1', ${s}, '2903.39.10.00', 5, '2026-06-15', 2030)`);
      await falla(trx, '428C9', sql`update utoh.importaciones set anio_fiscal = 2030 where id = ${a}`);
    });
  });

  it('folio con formato, único, y coherente con el apartado y el año fiscal', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      await cuotaAmplia(trx, e, s, 2026);
      const insertar = (folio: string): ReturnType<typeof sql> => sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values (${folio}, ${e}, '1', ${s}, '2903.39.10.00', 5, '2026-06-15')`;
      for (const malo of ['SOL-IMP-2026-M1-0000011', 'SOL-IMP-2026-M1-1', 'SOL-REG-2026-000001', 'SOL-IMP-26-M1-000001']) {
        await falla(trx, '23514', insertar(malo), 'importaciones_folio_formato');
      }
      await falla(trx, '23514', insertar('SOL-IMP-2026-M2-000001'), 'importaciones_folio_apartado');
      await falla(trx, '23514', insertar('SOL-IMP-2027-M1-000001'), 'importaciones_folio_anio');
      await insertar('SOL-IMP-2026-M1-000001').execute(trx);
      await falla(trx, '23505', insertar('SOL-IMP-2026-M1-000001'), 'importaciones_folio_solicitud_unico');
    });
  });

  it('descripción, fracción y empresa se validan', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      await cuotaAmplia(trx, e, s, 2026);
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, descripcion)
        values (${folioImp()}, ${e}, '1', ${s}, '2903.39.10.00', 5, '2026-06-15', ${'x'.repeat(201)})`, 'importaciones_descripcion_largo');
      await sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, descripcion)
        values (${folioImp()}, ${e}, '1', ${s}, '2903.39.10.00', 5, '2026-06-15', ${'x'.repeat(200)})`.execute(trx);
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values (${folioImp()}, ${e}, '1', ${s}, '2903', 5, '2026-06-15')`, 'importaciones_fraccion_formato');
      await falla(trx, '23503', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values (${folioImp()}, gen_random_uuid(), '1', ${s}, '2903.39.10.00', 5, '2026-06-15')`);
    });
  });
});

describe('importaciones: equipo (apartado 3)', () => {
  it('en apartado 3 se exigen estado, tipo, marca y origen y exactamente un gas', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '3', 'Minisplit');
      const g = await sustancia(trx, '2', 'R-410A');
      const insertar = (estadoEquipo: string | null, tipo: string | null, marca: string | null, origen: string | null, gasId: string | null, gasTexto: string | null): ReturnType<typeof sql> =>
        sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden,
          estado_equipo, tipo_articulo, marca, origen, gas_sustancia_id, gas_texto)
          values (${folioImp('3')}, ${e}, '3', ${s}, '2903.39.10.00', 2, '2026-06-15', ${estadoEquipo}, ${tipo}, ${marca}, ${origen}, ${gasId}, ${gasTexto})`;
      const N = 'importaciones_equipo_segun_apartado';
      await falla(trx, '23514', insertar(null, 'equipo', 'M', 'MX', null, 'Sin gas'), N);
      await falla(trx, '23514', insertar('nuevo', null, 'M', 'MX', null, 'Sin gas'), N);
      await falla(trx, '23514', insertar('nuevo', 'equipo', null, 'MX', null, 'Sin gas'), N);
      await falla(trx, '23514', insertar('nuevo', 'equipo', 'M', null, null, 'Sin gas'), N);
      await falla(trx, '23514', insertar('nuevo', 'equipo', 'M', 'MX', null, null), N);
      await falla(trx, '23514', insertar('nuevo', 'equipo', 'M', 'MX', g, 'Sin gas'), N);
      await falla(trx, '23514', insertar('raro', 'equipo', 'M', 'MX', null, 'Sin gas'), 'importaciones_estado_equipo_valido');
      await falla(trx, '23514', insertar('nuevo', 'raro', 'M', 'MX', null, 'Sin gas'), 'importaciones_tipo_articulo_valido');
      await falla(trx, '23514', insertar('nuevo', 'equipo', 'M'.repeat(101), 'MX', null, 'Sin gas'), 'importaciones_marca_largo');
      await falla(trx, '23514', insertar('nuevo', 'equipo', 'M', 'X'.repeat(101), null, 'Sin gas'), 'importaciones_origen_largo');
      await falla(trx, '23514', insertar('nuevo', 'equipo', 'M', 'MX', null, 'g'.repeat(101)), 'importaciones_gas_texto_largo');
      await insertar('nuevo', 'equipo', 'M'.repeat(100), 'MX', g, null).execute(trx);
      await insertar('usado', 'parte', 'M', 'MX', null, 'Sin gas').execute(trx);
    });
  });

  it('en apartados 1 y 2 los datos de equipo son nulos', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      for (const apartado of ['1', '2']) {
        const s = await sustancia(trx, apartado, `Sust ${apartado}`);
        const N = 'importaciones_equipo_segun_apartado';
        await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, estado_equipo)
          values (${folioImp(apartado)}, ${e}, ${apartado}, ${s}, '2903.39.10.00', 2, '2026-06-15', 'nuevo')`, N);
        await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, gas_texto)
          values (${folioImp(apartado)}, ${e}, ${apartado}, ${s}, '2903.39.10.00', 2, '2026-06-15', 'x')`, N);
        await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, carga_gas_kg)
          values (${folioImp(apartado)}, ${e}, ${apartado}, ${s}, '2903.39.10.00', 2, '2026-06-15', 5)`, N);
      }
    });
  });

  it('carga de gas > 0 y ≤ 10,000 kg', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '3', 'Minisplit');
      const insertar = (carga: string): ReturnType<typeof sql> => sql`insert into utoh.importaciones
        (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, estado_equipo, tipo_articulo, marca, origen, gas_texto, carga_gas_kg)
        values (${folioImp('3')}, ${e}, '3', ${s}, '2903.39.10.00', 2, '2026-06-15', 'nuevo', 'equipo', 'M', 'MX', 'Sin gas', ${carga})`;
      await falla(trx, '23514', insertar('0'), 'importaciones_carga_gas_rango');
      await falla(trx, '23514', insertar('10000.5'), 'importaciones_carga_gas_rango');
      await insertar('10000').execute(trx);
      await insertar('0.5').execute(trx);
    });
  });

  it('Art. 70: equipo usado con gas del apartado 1 se rechaza', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '3', 'Minisplit');
      const g1 = await sustancia(trx, '1', 'R-22', 1810);
      const g2 = await sustancia(trx, '2', 'R-410A');
      const insertar = (estado: string, gasId: string | null, gasTexto: string | null): ReturnType<typeof sql> => sql`insert into utoh.importaciones
        (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, estado_equipo, tipo_articulo, marca, origen, gas_sustancia_id, gas_texto)
        values (${folioImp('3')}, ${e}, '3', ${s}, '2903.39.10.00', 2, '2026-06-15', ${estado}, 'equipo', 'M', 'MX', ${gasId}, ${gasTexto})`;
      await falla(trx, '23514', insertar('usado', g1, null), undefined, 'Art. 70');
      await falla(trx, '23514', insertar('usado', g1, null), undefined, 'con R-22, un gas sujeto a cuota');
      await insertar('usado', g2, null).execute(trx);
      await insertar('usado', null, 'Aire').execute(trx);
      await insertar('nuevo', g1, null).execute(trx);
    });
  });

  it('el gas debe ser del apartado 1 o 2 y la sustancia del mismo apartado que la importación', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s3 = await sustancia(trx, '3', 'Minisplit');
      const s3b = await sustancia(trx, '3', 'Chiller');
      const s1 = await sustancia(trx, '1', 'R-22', 1810);
      await falla(trx, '23514', sql`insert into utoh.importaciones
        (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, estado_equipo, tipo_articulo, marca, origen, gas_sustancia_id)
        values (${folioImp('3')}, ${e}, '3', ${s3}, '2903.39.10.00', 2, '2026-06-15', 'nuevo', 'equipo', 'M', 'MX', ${s3b})`, undefined, 'apartado 1 o 2');
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values (${folioImp('2')}, ${e}, '2', ${s1}, '2903.39.10.00', 2, '2026-06-15')`, undefined, 'mismo que el de la sustancia');
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values (${folioImp('1')}, ${e}, '1', ${s3}, '2903.39.10.00', 2, '2026-06-15')`, undefined, 'mismo que el de la sustancia');
    });
  });

  it('una sustancia con importaciones (como sustancia o como gas) no cambia de apartado', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s1 = await sustancia(trx, '1', 'R-22', 1810);
      const g2 = await sustancia(trx, '2', 'R-410A');
      const s3 = await sustancia(trx, '3', 'Minisplit');
      const libre = await sustancia(trx, '2', 'Libre');
      await importacion(trx, { empresaId: e, sustanciaId: s1 });
      await sql`insert into utoh.importaciones
        (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, estado_equipo, tipo_articulo, marca, origen, gas_sustancia_id)
        values (${folioImp('3')}, ${e}, '3', ${s3}, '2903.39.10.00', 2, '2026-06-15', 'nuevo', 'equipo', 'M', 'MX', ${g2})`.execute(trx);
      const m = 'ya tiene importaciones';
      // s1 (apartado 1) además tiene la cuota que exige solicitar: lo frena primero esa regla.
      await falla(trx, '23514', sql`update utoh.sustancias set apartado = '2' where id = ${s1}`, undefined, 'No se puede cambiar el apartado');
      await falla(trx, '23514', sql`update utoh.sustancias set apartado = '1' where id = ${g2}`, undefined, m);
      await falla(trx, '23514', sql`update utoh.sustancias set apartado = '2' where id = ${s3}`, undefined, m);
      await sql`update utoh.sustancias set apartado = '1' where id = ${libre}`.execute(trx);
    });
  });
});

describe('importaciones: estados', () => {
  it('nace pendiente', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, estado, resuelta_en)
        values (${folioImp()}, ${e}, '1', ${s}, '2903.39.10.00', 5, '2026-06-15', 'rechazada', now())`, undefined, 'nace pendiente');
    });
  });

  it('los datos de la solicitud no cambian después de insertarse, en ningún estado', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const otra = await empresa(trx, 'Dos');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      const otraSust = await sustancia(trx, '1', 'Otra', 5);
      const u = await usuario(trx);
      const pendiente = await importacion(trx, { empresaId: e, sustanciaId: s });
      const aprobada = await importacion(trx, { empresaId: e, sustanciaId: s });
      await aprobar(trx, aprobada, 1810, 18100);
      const anulada = await importacion(trx, { empresaId: e, sustanciaId: s });
      await aprobar(trx, anulada, 1810, 18100);
      await anular(trx, anulada, u);
      const rechazada = await importacion(trx, { empresaId: e, sustanciaId: s });
      await estadoDe(trx, rechazada, 'rechazada');
      const m = 'no se pueden modificar';
      for (const id of [pendiente, aprobada, anulada, rechazada]) {
        await falla(trx, '23514', sql`update utoh.importaciones set cantidad = 1 where id = ${id}`, undefined, m);
      }
      const cambios = [
        sql`empresa_id = ${otra}`,
        sql`sustancia_id = ${otraSust}`,
        sql`fraccion = '2903.39.10.01'`,
        sql`fecha_orden = '2026-06-16'`,
        sql`fecha_llegada = '2026-12-01'`,
        sql`descripcion = 'otra'`,
        sql`folio_solicitud = ${folioImp()}`,
        sql`carga_gas_kg = 5`,
      ];
      for (const set of cambios) {
        await falla(trx, '23514', sql`update utoh.importaciones set ${set} where id = ${aprobada}`, undefined, m);
      }
    });
  });

  it('transiciones permitidas: pendiente → aprobada|rechazada|cancelada y aprobada → anulada', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      const u = await usuario(trx);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s });
      await aprobar(trx, a, 1810, 18100);
      await anular(trx, a, u);
      const r = await importacion(trx, { empresaId: e, sustanciaId: s });
      await estadoDe(trx, r, 'rechazada');
      const c = await importacion(trx, { empresaId: e, sustanciaId: s });
      await estadoDe(trx, c, 'cancelada');
      const { rows } = await sql<{ estado: string }>`select estado from utoh.importaciones where id in (${a}, ${r}, ${c}) order by estado`.execute(trx);
      expect(rows.map((x) => x.estado)).toEqual(['anulada', 'cancelada', 'rechazada']);
    });
  });

  it('transiciones prohibidas: anulada → aprobada y las demás', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      const u = await usuario(trx);
      const m = 'Transición de estado no permitida';
      const a = await importacion(trx, { empresaId: e, sustanciaId: s });
      await aprobar(trx, a, 1810, 18100);
      await anular(trx, a, u);
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'aprobada' where id = ${a}`, undefined, m);
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'pendiente' where id = ${a}`, undefined, m);
      const ap = await importacion(trx, { empresaId: e, sustanciaId: s });
      await aprobar(trx, ap, 1810, 18100);
      for (const destino of ['pendiente', 'rechazada', 'cancelada']) {
        await falla(trx, '23514', sql`update utoh.importaciones set estado = ${destino} where id = ${ap}`, undefined, m);
      }
      for (const final of ['rechazada', 'cancelada'] as const) {
        const x = await importacion(trx, { empresaId: e, sustanciaId: s });
        await estadoDe(trx, x, final);
        for (const destino of ['pendiente', 'aprobada', 'anulada', 'rechazada', 'cancelada']) {
          if (destino === final) continue;
          await falla(trx, '23514', sql`update utoh.importaciones set estado = ${destino} where id = ${x}`, undefined, m);
        }
      }
      const p = await importacion(trx, { empresaId: e, sustanciaId: s });
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'anulada' where id = ${p}`, undefined, m);
    });
  });

  it('aprobar exige folio UTOH, código y fecha de resolución', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '2', 'R-410A');
      const p = await importacion(trx, { empresaId: e, sustanciaId: s, apartado: '2' });
      const N = 'importaciones_resolucion_por_estado';
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(), codigo_autorizacion = 'C1' where id = ${p}`, N);
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(), folio_utoh = 'F1' where id = ${p}`, N);
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'aprobada', folio_utoh = 'F1', codigo_autorizacion = 'C1' where id = ${p}`, N);
      await sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(), folio_utoh = 'F1', codigo_autorizacion = 'C1' where id = ${p}`.execute(trx);
      // Folio y código son únicos.
      const q = await importacion(trx, { empresaId: e, sustanciaId: s, apartado: '2' });
      await falla(trx, '23505', sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(), folio_utoh = 'F1', codigo_autorizacion = 'C2' where id = ${q}`, 'importaciones_folio_utoh_unico');
      await falla(trx, '23505', sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(), folio_utoh = 'F2', codigo_autorizacion = 'C1' where id = ${q}`, 'importaciones_codigo_unico');
    });
  });

  it('aprobar en apartado 1 con PCG exige pcg_aplicado y tco2; sin PCG no', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const conPcg = await sustancia(trx, '1', 'R-22', 1810);
      const sinPcg = await sustancia(trx, '1', 'Sin factor');
      const a = await importacion(trx, { empresaId: e, sustanciaId: conPcg });
      const base = sql`estado = 'aprobada', resuelta_en = now(), folio_utoh = 'F1', codigo_autorizacion = 'C1'`;
      await falla(trx, '23514', sql`update utoh.importaciones set ${base} where id = ${a}`, undefined, 'PCG aplicado');
      await falla(trx, '23514', sql`update utoh.importaciones set ${base}, pcg_aplicado = 1810 where id = ${a}`, undefined, 'PCG aplicado');
      await falla(trx, '23514', sql`update utoh.importaciones set ${base}, tco2 = 100 where id = ${a}`, undefined, 'PCG aplicado');
      await sql`update utoh.importaciones set ${base}, pcg_aplicado = 1810, tco2 = 18100 where id = ${a}`.execute(trx);
      const b = await importacion(trx, { empresaId: e, sustanciaId: sinPcg });
      await sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(), folio_utoh = 'F2', codigo_autorizacion = 'C2' where id = ${b}`.execute(trx);
    });
  });

  it('pcg_aplicado y tco2 solo existen en apartado 1', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '2', 'R-410A');
      const p = await importacion(trx, { empresaId: e, sustanciaId: s, apartado: '2' });
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(), folio_utoh = 'F1', codigo_autorizacion = 'C1', tco2 = 5 where id = ${p}`, 'importaciones_tco2_solo_apartado_1');
    });
  });

  it('anular exige motivo, fecha y usuario; rechazar y cancelar no llevan folio', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      const u = await usuario(trx);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s });
      await aprobar(trx, a, 1810, 18100);
      const N = 'importaciones_resolucion_por_estado';
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'anulada', anulada_en = now(), anulada_por = ${u} where id = ${a}`, N);
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'anulada', anulada_en = now(), anulada_por = ${u}, motivo_anulacion = '  ' where id = ${a}`, N);
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'anulada', anulada_por = ${u}, motivo_anulacion = 'x' where id = ${a}`, N);
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'anulada', anulada_en = now(), motivo_anulacion = 'x' where id = ${a}`, N);
      await anular(trx, a, u);
      const { rows } = await sql<{ folio_utoh: string | null; codigo_autorizacion: string | null }>`select folio_utoh, codigo_autorizacion from utoh.importaciones where id = ${a}`.execute(trx);
      expect(rows[0]?.folio_utoh).not.toBeNull();
      expect(rows[0]?.codigo_autorizacion).not.toBeNull();
      const p = await importacion(trx, { empresaId: e, sustanciaId: s });
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'rechazada', resuelta_en = now(), folio_utoh = 'X' where id = ${p}`, N);
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'cancelada' where id = ${p}`, N);
    });
  });

  it('lo resuelto no cambia después: folio, código, PCG, TCO2eq, vigencia y anulación', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '1', 'R-22', 1810);
      const u = await usuario(trx);
      const a = await importacion(trx, { empresaId: e, sustanciaId: s });
      await aprobar(trx, a, 1810, 18100);
      const m = 'no se puede modificar';
      for (const set of [sql`folio_utoh = 'otro'`, sql`codigo_autorizacion = 'otro'`, sql`pcg_aplicado = 1`, sql`tco2 = 1`, sql`vigencia = '2027-01-01'`, sql`resuelta_en = now() + interval '1 day'`, sql`resuelta_por = ${u}`]) {
        await falla(trx, '23514', sql`update utoh.importaciones set ${set} where id = ${a}`, undefined, m);
      }
      // Ni al anular se reescribe lo resuelto.
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'anulada', anulada_en = now(), anulada_por = ${u}, motivo_anulacion = 'x', tco2 = 1 where id = ${a}`, undefined, m);
      await anular(trx, a, u);
      await falla(trx, '23514', sql`update utoh.importaciones set folio_utoh = 'otro' where id = ${a}`, undefined, m);
      await falla(trx, '23514', sql`update utoh.importaciones set motivo_anulacion = 'otro' where id = ${a}`, undefined, 'anulación');
      await falla(trx, '23514', sql`update utoh.importaciones set anulada_por = null where id = ${a}`, undefined, 'anulación');
    });
  });

  it('los datos de anulación no se llenan al resolver ni estando aprobada', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno');
      const s = await sustancia(trx, '2', 'R-410A');
      const p = await importacion(trx, { empresaId: e, sustanciaId: s, apartado: '2' });
      await falla(trx, '23514', sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(), folio_utoh = 'F', codigo_autorizacion = 'C', motivo_anulacion = 'x' where id = ${p}`);
      await aprobar(trx, p);
      await falla(trx, '23514', sql`update utoh.importaciones set motivo_anulacion = 'x' where id = ${p}`);
    });
  });
});
