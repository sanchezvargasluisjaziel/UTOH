-- Auditoría de seguridad de la base (5/5): eventos de seguridad sin sesión en la bitácora.

-- ─── Eventos de seguridad sin sesión ────────────────────────────────────────────────────────
-- Un bloqueo de la entrada por intentos fallidos, o una racha de respuestas 401/403, ocurre sin
-- una sesión con la que escribir la bitácora. Esta función agrega solo esas filas (tipo seguridad,
-- sin usuario, sin empresa ni apartado) con acciones de una lista fija; la API además las limita
-- con Redis para que nadie llene la bitácora desde fuera.
create function utoh.registrar_evento_seguridad(p_evento text, p_detalle jsonb, p_id_peticion text, p_ip_hmac text)
returns void
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_accion text;
begin
  v_accion := case p_evento
    when 'bloqueo_entrada' then 'Se bloqueó temporalmente la entrada por intentos fallidos'
    when 'accesos_rechazados' then 'Se rechazaron accesos repetidos sin sesión o sin permiso'
  end;
  if v_accion is null then
    raise exception 'Evento de seguridad no válido'
      using errcode = 'invalid_parameter_value';
  end if;
  if p_detalle is not null and (jsonb_typeof(p_detalle) <> 'object' or octet_length(p_detalle::text) > 1000) then
    raise exception 'Detalle de evento no válido'
      using errcode = 'invalid_parameter_value';
  end if;
  insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion, detalle, id_peticion, ip_hmac)
  values (null, null, null, 'seguridad', v_accion, p_detalle, left(p_id_peticion, 100), left(p_ip_hmac, 100));
end $$;
revoke all on function utoh.registrar_evento_seguridad(text, jsonb, text, text) from public;
grant execute on function utoh.registrar_evento_seguridad(text, jsonb, text, text) to utoh_app;
