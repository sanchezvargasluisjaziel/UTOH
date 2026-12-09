-- Importación por consola de un respaldo JSON v2 del navegador (npm run respaldo:importar).
--
-- El comando corre con utoh_sistema y contexto 'sistema' (ctx_rol() solo reconoce 'sistema' con
-- utoh_sistema o utoh_dueno, 0004). Necesita tres cosas que la API no tiene ni debe tener:
--   1. Avanzar los consecutivos de folios hasta el mayor importado (consecutivo_al_menos).
--   2. Conservar las fechas originales de solicitudes e importaciones: los disparadores de 0005 las
--      fijan con now(); con contexto 'sistema' ahora respetan el valor recibido. Para la API todo
--      sigue igual.
--   3. Guardar una importación anulada en el navegador, que no tiene un usuario de esta base que la
--      haya anulado: la columna importaciones.importada, que solo el contexto 'sistema' puede poner
--      en true al insertar (ver importaciones_resolucion_por_estado abajo).

-- ─── Consecutivos ───────────────────────────────────────────────────────────────────────────
-- Deja consecutivos.ultimo = greatest(ultimo, p_minimo): nunca lo baja, así que no puede hacer
-- chocar folios ya emitidos. Security definer porque utoh_app (de quien hereda utoh_sistema) ya no
-- escribe consecutivos (0010). Solo utoh_sistema la ejecuta, y además exige el contexto 'sistema'.
-- Las claves son las de los folios de solicitud: SOL-REG-AAAA y SOL-IMP-AAAA-M1|2|3.
create function utoh.consecutivo_al_menos(p_clave text, p_minimo bigint) returns void
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
begin
  if utoh.ctx_rol() is distinct from 'sistema' then
    raise exception 'consecutivo_al_menos solo se usa con contexto sistema'
      using errcode = 'insufficient_privilege';
  end if;
  if p_clave is null or p_clave !~ '^SOL-(REG-\d{4}|IMP-\d{4}-M[123])$' then
    raise exception 'La clave % no es de un folio de solicitud', coalesce(p_clave, 'nula')
      using errcode = 'invalid_parameter_value';
  end if;
  if p_minimo is null or p_minimo < 0 or p_minimo > 999999 then
    raise exception 'El consecutivo debe estar entre 0 y 999999'
      using errcode = 'invalid_parameter_value';
  end if;
  insert into utoh.consecutivos as c (clave, ultimo) values (p_clave, p_minimo)
  on conflict (clave) do update set ultimo = greatest(c.ultimo, excluded.ultimo);
end $$;

revoke all on function utoh.consecutivo_al_menos(text, bigint) from public;
grant execute on function utoh.consecutivo_al_menos(text, bigint) to utoh_sistema;

-- ─── Fechas: con contexto sistema se conserva el valor recibido ─────────────────────────────
-- Igual que en 0005, salvo con ctx_rol() = 'sistema': ahí se respeta la fecha que trae la fila (la
-- del respaldo) y, si no trae ninguna, se usa la misma que pondría la base. Las funciones security
-- definer que llama la API (vencer_solicitudes, registrar_empresa) corren con session_user =
-- utoh_app, así que para ellas ctx_rol() nunca es 'sistema' y siguen con now().
create or replace function utoh.solicitudes_registro_fijar_fechas() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
declare
  v_sistema boolean := utoh.ctx_rol() is not distinct from 'sistema';
begin
  if tg_op = 'INSERT' then
    if v_sistema then
      new.creada_en := coalesce(new.creada_en, now());
      new.vence_en := coalesce(new.vence_en, new.creada_en + interval '5 days');
    else
      new.creada_en := now();
      new.vence_en := now() + interval '5 days';
    end if;
  elsif old.estado = 'pendiente' and new.estado <> 'pendiente' then
    new.resuelta_en := case when v_sistema then coalesce(new.resuelta_en, now()) else now() end;
  end if;
  return new;
end $$;

create or replace function utoh.importaciones_fijar_fechas() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
declare
  v_sistema boolean := utoh.ctx_rol() is not distinct from 'sistema';
begin
  if tg_op = 'INSERT' then
    new.creada_en := case when v_sistema then coalesce(new.creada_en, now()) else now() end;
    -- Solo la importación por consola marca filas como importadas.
    new.importada := v_sistema and coalesce(new.importada, false);
    return new;
  end if;
  -- Nunca cambia después de insertar.
  new.importada := old.importada;
  if old.estado = 'pendiente' and new.estado <> 'pendiente' then
    new.resuelta_en := case when v_sistema then coalesce(new.resuelta_en, now()) else now() end;
  elsif old.estado = 'aprobada' and new.estado = 'anulada' then
    new.anulada_en := case when v_sistema then coalesce(new.anulada_en, now()) else now() end;
  end if;
  return new;
end $$;

-- ─── Importaciones anuladas en el navegador ─────────────────────────────────────────────────
-- Una anulación exige anulada_por. Una importación que llegó en un respaldo (importada) puede estar
-- anulada sin usuario, porque quien la anuló en el navegador no es un usuario de esta base.
-- importada solo la pone en true el contexto 'sistema' al insertar (importaciones_fijar_fechas,
-- arriba) y no cambia después, así que para la API la regla no cambia. El resto de la restricción
-- es igual a 0002.
alter table utoh.importaciones add column importada boolean not null default false;
comment on column utoh.importaciones.importada is 'Llegó en un respaldo JSON v2 del navegador (npm run respaldo:importar).';

alter table utoh.importaciones drop constraint importaciones_resolucion_por_estado;
alter table utoh.importaciones add constraint importaciones_resolucion_por_estado check (
  case estado
    when 'pendiente' then
      folio_utoh is null and codigo_autorizacion is null and pcg_aplicado is null and tco2 is null and vigencia is null
      and resuelta_en is null and resuelta_por is null
      and anulada_en is null and anulada_por is null and motivo_anulacion is null
    when 'aprobada' then
      folio_utoh is not null and codigo_autorizacion is not null and resuelta_en is not null
      and anulada_en is null and anulada_por is null and motivo_anulacion is null
    when 'anulada' then
      folio_utoh is not null and codigo_autorizacion is not null and resuelta_en is not null
      and anulada_en is not null and (anulada_por is not null or importada)
      and motivo_anulacion is not null and btrim(motivo_anulacion) <> ''
    else -- rechazada, cancelada
      folio_utoh is null and codigo_autorizacion is null and pcg_aplicado is null and tco2 is null and vigencia is null
      and resuelta_en is not null
      and anulada_en is null and anulada_por is null and motivo_anulacion is null
  end
);

-- ─── Resoluciones importadas ────────────────────────────────────────────────────────────────
-- Una fila importada siempre guarda quién la firmó en el sistema anterior (usuario_nombre), que es
-- lo que define el contrato 2; el valor por omisión de contrato_firma (1, 0011) no aplica a ellas.
alter table utoh.resoluciones
  add constraint resoluciones_importada_contrato_2 check (not importada or contrato_firma = 2);
