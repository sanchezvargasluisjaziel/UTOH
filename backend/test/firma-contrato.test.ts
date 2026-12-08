import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonico } from '../src/cripto/canonico.js';
import { conContexto } from '../src/db/contexto.js';
import { codigoCorto, verificarFirma } from '../src/firma/firmador.js';
import { contenidoFirmado, contenidoFirmadoV1, contenidoFirmadoV2 } from '../src/firma/contrato.js';
import { idDeLlave, registrarResolucion } from '../src/firma/resoluciones.js';
import { montarEntorno, SISTEMA, type Entorno } from './ayuda-importaciones.js';

let env: Entorno;

beforeAll(async () => {
  env = await montarEntorno();
});

afterAll(async () => {
  await env.cerrar();
});

interface FilaGuardada {
  folio: string | null;
  objeto_id: string;
  tipo_objeto: 'registro' | 'importacion' | 'empresa';
  decision: 'aprobada' | 'rechazada' | 'anulada' | 'baja' | 'reactivacion';
  motivo: string;
  usuario_nombre: string | null;
  contrato_firma: number;
  importada: boolean;
  empresa_id: string | null;
  apartado: '1' | '2' | '3' | null;
  id_llave: string;
  creada_en: Date;
  hash_anterior: Buffer;
  firma: Buffer;
  codigo_corto: string;
  version_canonica: number;
}

const COLUMNAS = sql`folio, objeto_id, tipo_objeto, decision, motivo, usuario_nombre, contrato_firma, importada, empresa_id, apartado,
  id_llave, creada_en, hash_anterior, firma, codigo_corto, version_canonica`;

async function filaDe(objetoId: string): Promise<FilaGuardada> {
  const [f] = await env.consulta<FilaGuardada>(sql`select ${COLUMNAS} from utoh.resoluciones where objeto_id = ${objetoId}::uuid`);
  return f as FilaGuardada;
}

async function cadenaRota(): Promise<unknown[]> {
  return env.consulta(sql`select * from utoh.verificar_cadena('resoluciones')`);
}

// La firma de antes de la migración 0011, copiada tal cual: contenido de siete campos.
function contenidoV1Antiguo(f: { folio: string | null; objeto: string; decision: string; motivo: string; usuario: string; fecha: string; hash_anterior: string }): Buffer {
  return Buffer.from(canonico({
    folio: f.folio, objeto: f.objeto, decision: f.decision, motivo: f.motivo, usuario: f.usuario, fecha: f.fecha, hash_anterior: f.hash_anterior,
  }));
}

describe('contrato de firma', () => {
  it('el vector compartido con el frontend da exactamente el mismo texto', () => {
    const texto = canonico(contenidoFirmadoV2({
      folio: 'SOL-IMP-2026-M1-000003',
      objeto: '00000000-0000-4000-8000-000000000001',
      tipo_objeto: 'importacion',
      decision: 'aprobada',
      motivo: 'Cumple «requisitos»',
      usuario: 'jefe',
      empresa_id: '00000000-0000-4000-8000-000000000002',
      apartado: '1',
      fecha: '2026-12-08T15:00:00.000Z',
      hash_anterior: '0'.repeat(64),
      id_llave: '0123456789abcdef',
    }));
    expect(texto).toBe('{"apartado":"1","decision":"aprobada","empresa_id":"00000000-0000-4000-8000-000000000002","fecha":"2026-12-08T15:00:00.000Z","folio":"SOL-IMP-2026-M1-000003","hash_anterior":"'
      + '0'.repeat(64) + '","id_llave":"0123456789abcdef","motivo":"Cumple «requisitos»","objeto":"00000000-0000-4000-8000-000000000001","tipo_objeto":"importacion","usuario":"jefe","v":2}');
  });

  it('la versión 1 conserva el objeto de siempre', () => {
    const v1 = contenidoFirmadoV1({ folio: null, objeto: 'x', decision: 'aprobada', motivo: 'm', usuario: 'u', fecha: 'f', hash_anterior: 'h' });
    expect(Object.keys(v1).sort()).toEqual(['decision', 'fecha', 'folio', 'hash_anterior', 'motivo', 'objeto', 'usuario']);
  });

  it('una resolución nueva queda con contrato 2, guarda quién firmó y su firma verifica', async () => {
    const jefe = await env.crearUsuario('jefe');
    const objetoId = randomUUID();
    const empresa = await env.empresaActiva('1');
    const folio = `SOL-IMP-2013-M1-${randomBytes(3).toString('hex')}`;
    const r = await conContexto(env.dueno, SISTEMA, (trx) => registrarResolucion(trx, env.firmador, {
      tipoObjeto: 'importacion', objetoId, folio, decision: 'aprobada', motivo: 'Cumple «requisitos»', usuarioId: jefe.id, usuarioNombre: jefe.usuario,
      empresaId: empresa.empresaId, apartado: '1', confirmadoMfaEn: new Date(),
    }));
    const f = await filaDe(objetoId);
    expect(f.contrato_firma).toBe(2);
    expect(f.importada).toBe(false);
    expect(f.usuario_nombre).toBe(jefe.usuario);
    expect(f.version_canonica).toBe(2);
    expect(r.idLlave).toBe(idDeLlave(env.firmador.llavePublicaPem()));
    const contenido = Buffer.from(canonico(contenidoFirmado({ ...f, usuario: f.usuario_nombre as string })));
    expect(verificarFirma(contenido, f.firma, env.firmador.llavePublicaPem())).toBe(true);
    expect(f.codigo_corto).toBe(codigoCorto(createHash('sha256').update(contenido).digest()));
    // El contexto (tipo, empresa, apartado, llave) está firmado: cambiar cualquiera invalida la firma.
    for (const cambio of [{ tipo_objeto: 'registro' }, { apartado: '2' }, { empresa_id: randomUUID() }, { id_llave: 'otra' }] as const) {
      const alterado = Buffer.from(canonico(contenidoFirmado({ ...f, ...cambio, usuario: f.usuario_nombre as string })));
      expect(verificarFirma(alterado, f.firma, env.firmador.llavePublicaPem())).toBe(false);
    }
    expect(await cadenaRota()).toEqual([]);
  });

  it('una fila con el contrato 1 (firmada con la función de antes) sigue verificando', async () => {
    const jefe = await env.crearUsuario('jefe');
    const objetoId = randomUUID();
    const folio = `SOL-REG-2013-${randomBytes(3).toString('hex')}`;
    await conContexto(env.dueno, SISTEMA, async (trx) => {
      const { rows: cabeza } = await sql<{ h: Buffer }>`select utoh.ultimo_hash('resoluciones') as h`.execute(trx);
      const { rows: reloj } = await sql<{ ahora: Date }>`select now() as ahora`.execute(trx);
      const contenido = contenidoV1Antiguo({
        folio, objeto: objetoId, decision: 'aprobada', motivo: 'Documentos en regla', usuario: jefe.usuario,
        fecha: (reloj[0] as { ahora: Date }).ahora.toISOString(), hash_anterior: (cabeza[0] as { h: Buffer }).h.toString('hex'),
      });
      const firma = await env.firmador.firmar(contenido);
      const codigo = codigoCorto(createHash('sha256').update(contenido).digest());
      // Sin las columnas nuevas, como insertaba la versión anterior.
      await sql`insert into utoh.resoluciones
        (tipo_objeto, objeto_id, folio, decision, motivo, usuario_id, firma, id_llave, codigo_corto, confirmado_mfa_en, hash_anterior)
        values ('registro', ${objetoId}::uuid, ${folio}, 'aprobada', 'Documentos en regla', ${jefe.id}::uuid, ${firma},
          ${idDeLlave(env.firmador.llavePublicaPem())}, ${codigo}, now(), ${(cabeza[0] as { h: Buffer }).h})`.execute(trx);
    });
    const f = await filaDe(objetoId);
    expect(f.contrato_firma).toBe(1);
    expect(f.usuario_nombre).toBeNull();
    expect(f.importada).toBe(false);
    const contenido = Buffer.from(canonico(contenidoFirmado({ ...f, usuario: jefe.usuario })));
    expect(verificarFirma(contenido, f.firma, env.firmador.llavePublicaPem())).toBe(true);
    expect(Object.keys(contenidoFirmado({ ...f, usuario: jefe.usuario })).sort()).toEqual(Object.keys(contenidoFirmadoV1({
      folio, objeto: objetoId, decision: 'aprobada', motivo: 'm', usuario: 'u', fecha: 'f', hash_anterior: 'h',
    })).sort());
  });

  it('verificar_cadena no reporta problemas con filas de versión canónica 1 y 2 mezcladas', async () => {
    const jefe = await env.crearUsuario('jefe');
    // Una fila como las de antes de 0011: versión canónica 1, escrita sin el disparador (solo el dueño puede apagarlo).
    await env.dueno.transaction().execute(async (trx) => {
      await sql`select set_config('utoh.rol', 'sistema', true)`.execute(trx);
      await sql`alter table utoh.resoluciones disable trigger zz_resoluciones_encadenar`.execute(trx);
      const { rows: cab } = await sql<{ n: string; hash: Buffer }>`select n::text as n, hash from utoh.cadena_cabeza where tabla = 'resoluciones' for update`.execute(trx);
      const cabeza = cab[0] as { n: string; hash: Buffer };
      const id = randomUUID();
      const n = String(BigInt(cabeza.n) + 1n);
      const fila = {
        id, n, tipo_objeto: 'registro', objeto_id: randomUUID(), folio: `SOL-REG-2013-${randomBytes(3).toString('hex')}`, decision: 'aprobada',
        motivo: 'Antigua', usuario_id: jefe.id, empresa_id: null, apartado: null, creada_en: new Date().toISOString(),
        firma: `\\x${randomBytes(64).toString('hex')}`, id_llave: 'llave-vieja', codigo_corto: `FD-${randomBytes(2).toString('hex')}-${randomBytes(2).toString('hex')}-${randomBytes(2).toString('hex')}-${randomBytes(2).toString('hex')}`.toUpperCase(),
        confirmado_mfa_en: new Date().toISOString(), version_canonica: 1,
      };
      const { rows } = await sql<{ c: string }>`select utoh.contenido_canonico('resoluciones', jsonb_populate_record(null::utoh.resoluciones, ${JSON.stringify(fila)}::jsonb))::text as c`.execute(trx);
      const hash = createHash('sha256').update(Buffer.concat([cabeza.hash, Buffer.from((rows[0] as { c: string }).c, 'utf8')])).digest();
      await sql`insert into utoh.resoluciones
        (id, n, tipo_objeto, objeto_id, folio, decision, motivo, usuario_id, creada_en, firma, id_llave, codigo_corto, confirmado_mfa_en, hash_anterior, hash, version_canonica)
        overriding system value
        values (${id}::uuid, ${n}::bigint, 'registro', ${fila.objeto_id}::uuid, ${fila.folio}, 'aprobada', 'Antigua', ${jefe.id}::uuid, ${fila.creada_en}::timestamptz,
          ${Buffer.from(fila.firma.slice(2), 'hex')}, 'llave-vieja', ${fila.codigo_corto}, ${fila.confirmado_mfa_en}::timestamptz, ${cabeza.hash}, ${hash}, 1)`.execute(trx);
      await sql`update utoh.cadena_cabeza set n = ${n}::bigint, hash = ${hash} where tabla = 'resoluciones'`.execute(trx);
      await sql`alter table utoh.resoluciones enable trigger zz_resoluciones_encadenar`.execute(trx);
    });
    // Una de versión 2 detrás de la de versión 1.
    await conContexto(env.dueno, SISTEMA, (trx) => registrarResolucion(trx, env.firmador, {
      tipoObjeto: 'registro', objetoId: randomUUID(), folio: null, decision: 'rechazada', motivo: 'Nueva', usuarioId: jefe.id, usuarioNombre: jefe.usuario,
      empresaId: null, apartado: null, confirmadoMfaEn: new Date(),
    }));
    const versiones = await env.consulta<{ v: number }>(sql`select distinct version_canonica as v from utoh.resoluciones order by 1`);
    expect(versiones.map((x) => x.v)).toEqual([1, 2]);
    expect(await cadenaRota()).toEqual([]);
  });
});
