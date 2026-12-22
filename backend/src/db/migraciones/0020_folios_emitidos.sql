-- Auditoría de seguridad de la base (2/5): los folios solo los emite siguiente_numero.

-- ─── Folios: solo el que acaba de emitir siguiente_numero ───────────────────────────────────
-- Antes, quien insertaba elegía el número: ocupar un folio futuro (por ejemplo SOL-REG-2027-000001)
-- hacía chocar para siempre al primero de ese año, porque la reversión del choque también revierte
-- el consecutivo. Ahora el folio debe ser el último que emitió siguiente_numero para su clave. La
-- fila de consecutivos queda bloqueada por el upsert hasta el fin de la transacción, así que otra
-- transacción no puede adelantarse entre la emisión y el INSERT. El contexto sistema (respaldo,
-- semillas) queda fuera: trae folios históricos y avanza el consecutivo con consecutivo_al_menos.
create function utoh.validar_folio_emitido() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_folio text;
  v_clave text;
  v_ultimo bigint;
begin
  if utoh.ctx_rol() is not distinct from 'sistema' then
    return new;
  end if;
  if tg_table_name = 'solicitudes_registro' then
    v_folio := new.folio;
    v_clave := substring(v_folio from '^(SOL-REG-\d{4})-\d{6}$');
  else
    v_folio := new.folio_solicitud;
    v_clave := substring(v_folio from '^(SOL-IMP-\d{4}-M[123])-\d{6}$');
  end if;
  select c.ultimo into v_ultimo from utoh.consecutivos c where c.clave = v_clave;
  if v_clave is null or v_ultimo is null or v_ultimo <> substring(v_folio from '(\d{6})$')::bigint then
    raise exception 'El folio no lo emitió siguiente_numero'
      using errcode = 'check_violation';
  end if;
  return null;
end $$;
revoke all on function utoh.validar_folio_emitido() from public;

-- AFTER: corre después de la seguridad por fila y de los CHECK, así que a quien no puede insertar le
-- sigue llegando el rechazo de la política y no el del folio.
create trigger solicitudes_registro_folio_emitido after insert on utoh.solicitudes_registro
  for each row execute function utoh.validar_folio_emitido();
create trigger importaciones_folio_emitido after insert on utoh.importaciones
  for each row execute function utoh.validar_folio_emitido();

-- siguiente_numero solo emite claves de folio y nunca pasa de 6 dígitos: lpad('1000000', 6, '0')
-- trunca a '100000' y daría folios repetidos en lugar de un error claro.
create or replace function utoh.siguiente_numero(clave text) returns bigint
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v bigint;
begin
  if clave is null or clave !~ '^SOL-(REG-\d{4}|IMP-\d{4}-M[123])$' then
    raise exception 'Clave de consecutivo no válida'
      using errcode = 'invalid_parameter_value';
  end if;
  insert into utoh.consecutivos as c (clave, ultimo) values (clave, 1)
    on conflict on constraint consecutivos_pkey do update set ultimo = c.ultimo + 1
    returning c.ultimo into v;
  if v > 999999 then
    raise exception 'Se agotaron los folios de %', clave
      using errcode = 'check_violation';
  end if;
  return v;
end $$;
revoke all on function utoh.siguiente_numero(text) from public;
grant execute on function utoh.siguiente_numero(text) to utoh_app;
