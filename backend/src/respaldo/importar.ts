// Escribe en la base el plan de un respaldo JSON v2 ya analizado (analizarRespaldo). Corre dentro de
// la transacción de quien llama, con contexto 'sistema' (solo utoh_sistema o el dueño lo pueden fijar):
// todo o nada.
//
// Lo que la base exige y cómo se cumple:
//   * Las solicitudes y las importaciones nacen pendientes (disparadores de 0002): se insertan así y
//     luego se resuelven en la misma transacción. Con contexto 'sistema' los disparadores de fechas
//     conservan las del respaldo (0012).
//   * La cuota del apartado 1 se revisa al insertar y al aprobar: se insertan antes las cuotas (todas
//     activas; las que el respaldo trae dadas de baja se dan de baja al final) y las importaciones van
//     en un orden que no la rebasa a medio camino: anuladas, rechazadas y canceladas, aprobadas y al
//     final las pendientes.
//   * Las resoluciones firmadas en el navegador se guardan como históricas (importada, contrato 2, sin
//     firma) y pasan por el disparador de la cadena como cualquier otra fila.
//   * Las cadenas se tocan al final y la bitácora al último (orden de candados de 0003).
import { randomBytes, randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { hashContrasena } from '../auth/contrasenas.js';
import type { Cifrador } from '../cripto/cifrado.js';
import type { BD } from '../db/tipos.js';
import type { AnalisisRespaldo, Baja, ConteosImportables, EmpresaPlan, ImportacionPlan, PlanImportacion, SolicitudPlan } from './validar.js';

const MAX_ENTRADAS_BITACORA = 500;
const ESTADOS_UNICOS_EMPRESA = ['pendiente', 'activa', 'baja'];

/** Error con un mensaje apto para la consola (sin datos personales). */
export class ErrorImportacion extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = 'ErrorImportacion';
  }
}

export interface DepsImportacion {
  cifrador: Cifrador;
  reloj: () => Date;
}

export type ResumenImportacion = ConteosImportables & { sustanciasNuevas: number };

export interface Temporal {
  usuario: string;
  correo: string | null;
  temporal: string;
}

const generarTemporal = (): string => randomBytes(12).toString('base64url');

async function primero(trx: Transaction<BD>, consulta: ReturnType<typeof sql<{ v: string }>>): Promise<string | undefined> {
  return (await consulta.execute(trx)).rows[0]?.v;
}

/** Antes de escribir nada: lo que ya existe en la base hace que no se importe nada. */
async function revisarConflictos(trx: Transaction<BD>, plan: PlanImportacion): Promise<void> {
  const nada = 'No se importó nada.';
  for (const e of plan.empresas) {
    const { rows } = await sql`select 1 from utoh.empresas
      where utoh.solo_digitos(rtn) = utoh.solo_digitos(${e.rtn}) or lower(btrim(nombre)) = lower(btrim(${e.nombre})) limit 1`.execute(trx);
    if (rows.length > 0) throw new ErrorImportacion(`La base ya tiene la empresa "${e.nombre}". ${nada}`);
  }
  const correosEmpresa = plan.empresas.filter((e) => e.correo !== null && ESTADOS_UNICOS_EMPRESA.includes(e.estado));
  const correoEmpresa = await primero(trx, sql<{ v: string }>`select lower(correo::text) as v from utoh.empresas
    where lower(correo::text) = any(${correosEmpresa.map((e) => e.correo)}::text[]) and estado in ('pendiente', 'activa', 'baja') limit 1`);
  if (correoEmpresa !== undefined) {
    const e = correosEmpresa.find((x) => x.correo === correoEmpresa) as EmpresaPlan;
    throw new ErrorImportacion(`La base ya tiene una empresa con el correo de "${e.nombre}". ${nada}`);
  }
  const usuario = await primero(trx, sql<{ v: string }>`select lower(usuario::text) as v from utoh.usuarios
    where lower(usuario::text) = any(${plan.usuarios.map((u) => u.usuario.toLowerCase())}::text[]) limit 1`);
  if (usuario !== undefined) throw new ErrorImportacion(`La base ya tiene el usuario "${usuario}". ${nada}`);
  const correoUsuario = await primero(trx, sql<{ v: string }>`select lower(correo::text) as v from utoh.usuarios
    where lower(correo::text) = any(${plan.usuarios.flatMap((u) => (u.correo === null ? [] : [u.correo]))}::text[]) limit 1`);
  if (correoUsuario !== undefined) {
    const u = plan.usuarios.find((x) => x.correo === correoUsuario);
    throw new ErrorImportacion(`La base ya tiene una cuenta con el correo del usuario "${u?.usuario ?? ''}". ${nada}`);
  }
  const folio = await primero(trx, sql<{ v: string }>`select folio as v from utoh.solicitudes_registro where folio = any(${plan.solicitudes.map((s) => s.folio)}::text[])
    union all select folio_solicitud from utoh.importaciones where folio_solicitud = any(${plan.importaciones.map((i) => i.folio)}::text[])
    union all select folio_utoh from utoh.importaciones where folio_utoh = any(${plan.importaciones.flatMap((i) => (i.folioUtoh === null ? [] : [i.folioUtoh]))}::text[])
    limit 1`);
  if (folio !== undefined) throw new ErrorImportacion(`La base ya tiene el folio ${folio}. ${nada}`);
  const codigo = await primero(trx, sql<{ v: string }>`select folio_solicitud as v from utoh.importaciones
    where codigo_autorizacion = any(${plan.importaciones.flatMap((i) => (i.codigo === null ? [] : [i.codigo]))}::text[]) limit 1`);
  if (codigo !== undefined) throw new ErrorImportacion(`La base ya tiene el código de autorización de una importación del respaldo (está en ${codigo}). ${nada}`);
  const corto = await primero(trx, sql<{ v: string }>`select codigo_corto as v from utoh.resoluciones
    where codigo_corto = any(${plan.resoluciones.map((r) => r.codigoCorto)}::text[]) limit 1`);
  if (corto !== undefined) throw new ErrorImportacion(`La base ya tiene el comprobante ${corto}. ${nada}`);
}

/** Orden de inserción: primero lo que no ocupa cuota ni el lugar de la solicitud activa. */
function ordenImportaciones(lista: ImportacionPlan[]): ImportacionPlan[] {
  const turno = (e: string): number => (e === 'anulada' ? 0 : e === 'aprobada' ? 2 : e === 'pendiente' ? 3 : 1);
  return [...lista].sort((a, b) => turno(a.estado) - turno(b.estado));
}

function ordenSolicitudes(lista: SolicitudPlan[]): SolicitudPlan[] {
  const turno = (e: string): number => (e === 'aprobada' ? 1 : e === 'pendiente' ? 2 : 0);
  return [...lista].sort((a, b) => turno(a.estado) - turno(b.estado));
}

/** Importa el respaldo analizado. Lanza ErrorImportacion si hay errores o si algo ya existe. */
export async function importarRespaldo(
  trx: Transaction<BD>,
  analisis: AnalisisRespaldo,
  deps: DepsImportacion,
): Promise<{ resumen: ResumenImportacion; temporales: Temporal[]; avisos: string[] }> {
  const plan = analisis.plan;
  if (analisis.errores.length > 0 || plan === null) throw new ErrorImportacion('El respaldo tiene errores. No se importó nada.');
  await revisarConflictos(trx, plan);
  const ahora = deps.reloj().toISOString();
  const bajaEn = (b: Baja): string => b.en ?? ahora;

  // Sustancias: se reutilizan las del catálogo (mismo apartado y nombre); las demás se agregan.
  const sustanciaId = new Map<string, string>();
  let sustanciasNuevas = 0;
  const avisos: string[] = [];
  for (const s of plan.sustancias) {
    const { rows: [existente] } = await sql<{ id: string; pcg: number | null; activo: boolean }>`select id::text as id, pcg::float8 as pcg, activo
      from utoh.sustancias where apartado = ${s.apartado} and lower(btrim(nombre)) = lower(btrim(${s.nombre}))`.execute(trx);
    if (existente !== undefined) {
      sustanciaId.set(s.clave, existente.id);
      const cual = `${s.nombre} (apartado ${s.apartado})`;
      if (existente.pcg !== s.pcg) {
        avisos.push(`${cual}: el respaldo trae el PCG ${s.pcg ?? 'vacío'} y la base tiene ${existente.pcg ?? 'ninguno'}; se conserva el de la base.`);
      }
      if (existente.activo !== s.activo) {
        const como = (activo: boolean): string => (activo ? 'activa' : 'dada de baja');
        avisos.push(`${cual}: está ${como(s.activo)} en el respaldo y ${como(existente.activo)} en la base; se conserva como está en la base.`);
      }
      continue;
    }
    const { rows } = await sql<{ id: string }>`insert into utoh.sustancias
      (apartado, fraccion, nombre, pcg, pcg_confirmado, pcg_nota, refrigerante, tipo, activo, baja_motivo, baja_en)
      values (${s.apartado}, ${s.fraccion}, ${s.nombre}, ${s.pcg}, ${s.pcgConfirmado}, ${s.pcgNota}, ${s.refrigerante}, ${s.tipo},
        ${s.activo}, ${s.baja?.motivo ?? null}, ${s.baja ? bajaEn(s.baja) : null}::timestamptz)
      returning id`.execute(trx);
    sustanciaId.set(s.clave, (rows[0] as { id: string }).id);
    sustanciasNuevas += 1;
  }
  const sus = (clave: string): string => sustanciaId.get(clave) as string;

  for (const anio of plan.anios) {
    await sql`insert into utoh.anios_fiscales (anio) values (${anio}) on conflict do nothing`.execute(trx);
  }

  // Empresas: los datos sensibles se cifran con el mismo contexto que usa la API ('empresas.<campo>.<id>').
  const empresaId = new Map<string, string>();
  for (const e of plan.empresas) {
    const id = randomUUID();
    const cifrar = (valor: string | null, campo: string): string | null => (valor === null ? null : deps.cifrador.cifrar(valor, `empresas.${campo}.${id}`));
    await sql`insert into utoh.empresas
      (id, nombre, rtn, correo, representante_cifrado, telefono_cifrado, direccion_cifrado, estado, activo, baja_motivo, baja_en, creada_en)
      values (${id}::uuid, ${e.nombre}, ${e.rtn}, ${e.correo}, ${cifrar(e.representante, 'representante')}, ${cifrar(e.telefono, 'telefono')},
        ${cifrar(e.direccion, 'direccion')}, ${e.estado}, ${e.baja === null}, ${e.baja?.motivo ?? null}, ${e.baja ? bajaEn(e.baja) : null}::timestamptz,
        coalesce(${e.creadaEn}::timestamptz, now()))`.execute(trx);
    empresaId.set(e.clave, id);
  }
  const emp = (clave: string): string => empresaId.get(clave) as string;

  // Usuarios de empresa: nunca se usa el hash del navegador; cada uno recibe una contraseña temporal
  // que debe cambiar en su primer inicio de sesión.
  const temporales: Temporal[] = [];
  for (const u of plan.usuarios) {
    const temporal = generarTemporal();
    await sql`insert into utoh.usuarios (usuario, correo, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)
      values (${u.usuario}, ${u.correo}, ${await hashContrasena(temporal)}, 'empresa', ${emp(u.empresaClave)}::uuid, ${u.activo}, false, true)`.execute(trx);
    temporales.push({ usuario: u.usuario, correo: u.correo, temporal });
  }

  const cuotasDeBaja: { id: string; baja: Baja }[] = [];
  for (const c of plan.cuotas) {
    const { rows } = await sql<{ id: string }>`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm, limite_tco2)
      values (${emp(c.empresaClave)}::uuid, ${sus(c.sustanciaClave)}::uuid, ${c.anio}, ${c.limiteTm}, ${c.limiteTco2}) returning id`.execute(trx);
    if (c.baja !== null) cuotasDeBaja.push({ id: (rows[0] as { id: string }).id, baja: c.baja });
  }

  for (const a of plan.asignaciones) {
    await sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id, activo, baja_motivo, baja_en)
      values (${emp(a.empresaClave)}::uuid, ${a.apartado}, ${sus(a.sustanciaClave)}::uuid, ${a.baja === null}, ${a.baja?.motivo ?? null},
        ${a.baja ? bajaEn(a.baja) : null}::timestamptz)
      on conflict (empresa_id, apartado, sustancia_id) do nothing`.execute(trx);
  }

  const solicitudId = new Map<string, string>();
  for (const s of ordenSolicitudes(plan.solicitudes)) {
    const { rows } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado, creada_en, vence_en)
      values (${s.folio}, ${emp(s.empresaClave)}::uuid, ${s.apartado}, ${s.creadaEn}::timestamptz, ${s.venceEn}::timestamptz) returning id`.execute(trx);
    const id = (rows[0] as { id: string }).id;
    solicitudId.set(s.clave, id);
    if (s.estado !== 'pendiente') {
      await sql`update utoh.solicitudes_registro set estado = ${s.estado}, resuelta_en = ${s.resueltaEn}::timestamptz, motivo = ${s.motivo}
        where id = ${id}::uuid`.execute(trx);
    }
  }

  const importacionId = new Map<string, string>();
  for (const i of ordenImportaciones(plan.importaciones)) {
    const eq = i.equipo;
    // El id se genera aquí porque es parte del contexto con el que se cifran los datos personales.
    const id = randomUUID();
    const persona = i.formulario?.persona;
    await sql`insert into utoh.importaciones
      (id, folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, fecha_llegada, descripcion,
       estado_equipo, tipo_articulo, marca, origen, gas_sustancia_id, gas_texto, carga_gas_kg, creada_en, importada,
       formulario, persona_autorizada_cifrado, dni_autorizada_cifrado)
      values (${id}::uuid, ${i.folio}, ${emp(i.empresaClave)}::uuid, ${i.apartado}, ${sus(i.sustanciaClave)}::uuid, ${i.fraccion}, ${i.cantidad},
        ${i.fechaOrden}::date, ${i.fechaLlegada}::date, ${i.descripcion}, ${eq?.estadoEquipo ?? null}, ${eq?.tipoArticulo ?? null},
        ${eq?.marca ?? null}, ${eq?.origen ?? null}, ${eq?.gasSustanciaClave ? sus(eq.gasSustanciaClave) : null}::uuid, ${eq?.gasTexto ?? null},
        ${eq?.cargaGasKg ?? null}, ${i.creadaEn}::timestamptz, true,
        ${i.formulario ? JSON.stringify(i.formulario.publico) : null}::jsonb,
        ${persona ? deps.cifrador.cifrar(persona.personaAutorizada, `importaciones.persona_autorizada.${id}`) : null},
        ${persona ? deps.cifrador.cifrar(persona.dniAutorizada, `importaciones.dni_autorizada.${id}`) : null})`.execute(trx);
    importacionId.set(i.clave, id);
    if (i.estado === 'aprobada' || i.estado === 'anulada') {
      // En el apartado 1 se guardan el PCG y el TCO2eq con los que se aprobó. Si el respaldo no los trae, como al
      // aprobar en la API: el PCG de la sustancia y cantidad × PCG, sin redondear.
      await sql`update utoh.importaciones m set estado = 'aprobada', resuelta_en = ${i.resueltaEn}::timestamptz, folio_utoh = ${i.folioUtoh},
          codigo_autorizacion = ${i.codigo}, vigencia = ${i.vigencia}::date,
          pcg_aplicado = case when m.apartado = '1' then coalesce(${i.pcgAplicado}::numeric, s.pcg) end,
          tco2 = case when m.apartado = '1' then coalesce(${i.tco2}::numeric, m.cantidad * coalesce(${i.pcgAplicado}::numeric, s.pcg)) end
        from utoh.sustancias s where s.id = m.sustancia_id and m.id = ${id}::uuid`.execute(trx);
      if (i.estado === 'anulada') {
        await sql`update utoh.importaciones set estado = 'anulada', anulada_en = ${i.anuladaEn}::timestamptz, motivo_anulacion = ${i.motivoAnulacion}
          where id = ${id}::uuid`.execute(trx);
      }
    } else if (i.estado !== 'pendiente') {
      await sql`update utoh.importaciones set estado = ${i.estado}, resuelta_en = ${i.resueltaEn}::timestamptz where id = ${id}::uuid`.execute(trx);
    }
  }

  for (const c of cuotasDeBaja) {
    await sql`update utoh.cuotas set activo = false, baja_motivo = ${c.baja.motivo}, baja_en = ${bajaEn(c.baja)}::timestamptz where id = ${c.id}::uuid`.execute(trx);
  }

  // Consecutivos: la siguiente solicitud de la API recibe un folio mayor que el mayor importado.
  const mayores = new Map<string, number>();
  for (const folio of [...plan.solicitudes.map((s) => s.folio), ...plan.importaciones.map((i) => i.folio)]) {
    const clave = folio.slice(0, folio.lastIndexOf('-'));
    mayores.set(clave, Math.max(mayores.get(clave) ?? 0, Number(folio.slice(folio.lastIndexOf('-') + 1))));
  }
  for (const [clave, minimo] of mayores) {
    await sql`select utoh.consecutivo_al_menos(${clave}, ${minimo})`.execute(trx);
  }

  // Resoluciones históricas: sin firma, llave, usuario ni confirmación; la fecha del respaldo va en fecha_original.
  for (const r of plan.resoluciones) {
    const objetoId = r.tipoObjeto === 'registro' ? solicitudId.get(r.objetoClave) : r.tipoObjeto === 'importacion' ? importacionId.get(r.objetoClave) : empresaId.get(r.objetoClave);
    await sql`insert into utoh.resoluciones
      (tipo_objeto, objeto_id, folio, decision, motivo, empresa_id, apartado, importada, fecha_original, usuario_nombre, contrato_firma, codigo_corto)
      values (${r.tipoObjeto}, ${objetoId}::uuid, ${r.folio}, ${r.decision}, ${r.motivo}, ${r.empresaClave === null ? null : emp(r.empresaClave)}::uuid,
        ${r.apartado}, true, ${r.fechaOriginal}::timestamptz, ${r.usuarioNombre}, 2, ${r.codigoCorto})`.execute(trx);
  }

  const resumen: ResumenImportacion = { ...analisis.importable, sustanciasNuevas };
  const idPeticion = `cli-${randomUUID()}`;
  // La bitácora va al último: su cadena es el candado más concurrido.
  await sql`insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion, detalle, id_peticion)
    values (null, null, null, 'seguridad', 'Importó un respaldo JSON v2', ${JSON.stringify({ ...resumen, importadoEn: ahora })}::jsonb, ${idPeticion})`.execute(trx);

  // La bitácora del navegador, resumida: una fila por empresa (y una sin empresa) con sus 500 entradas
  // más recientes, con la fecha original, y cuántas quedaron fuera.
  const grupos = new Map<string | null, typeof plan.bitacora>();
  for (const entrada of plan.bitacora) {
    const grupo = grupos.get(entrada.empresaClave) ?? [];
    grupo.push(entrada);
    grupos.set(entrada.empresaClave, grupo);
  }
  for (const [clave, entradas] of grupos) {
    const recientes = [...entradas].sort((a, b) => b.fecha.localeCompare(a.fecha));
    const detalle = {
      entradas: recientes.slice(0, MAX_ENTRADAS_BITACORA).map((x) => ({ fecha: x.fecha, usuario: x.usuario, modulo: x.modulo, accion: x.accion })),
      omitidas: Math.max(0, recientes.length - MAX_ENTRADAS_BITACORA),
    };
    await sql`insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion, detalle, id_peticion)
      values (null, ${clave === null ? null : emp(clave)}::uuid, null, 'general', 'Bitácora anterior del respaldo JSON v2', ${JSON.stringify(detalle)}::jsonb, ${idPeticion})`.execute(trx);
  }

  return { resumen, temporales, avisos };
}
