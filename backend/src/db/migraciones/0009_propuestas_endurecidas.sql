-- Endurece las propuestas de registro de 0008:
--   * una empresa sin_registro tiene a lo sumo un registro en curso: mientras haya una propuesta
--     abierta o una solicitud pendiente, otro registro de la misma empresa se rechaza;
--   * una propuesta solo se aplica mientras la empresa siga sin_registro, y al aplicarla se
--     descartan las demás abiertas de esa empresa: ninguna puede reemplazar después la credencial
--     de una cuenta ya activa;
--   * al aplicarla se quita el segundo factor del dueño anterior;
--   * si la empresa no tenía usuario y el nombre ya existe, se usa el sufijo .2, .3… como al registrar;
--   * descartar bloquea la propuesta antes de mirar sus solicitudes (dos rechazos a la vez la cierran);
--   * propuesta_id no cambia y solo lo fija registrar_empresa.

-- ─── Registro de empresa ────────────────────────────────────────────────────────────────────
-- Igual que en 0008, salvo la rama sin_registro: la empresa ya está bloqueada (for no key update)
-- cuando se mira si hay otro registro en curso, así que dos registros simultáneos se esperan y el
-- segundo ve lo que dejó el primero.
create or replace function utoh.registrar_empresa(
  p_empresa_id uuid, p_nombre text, p_rtn text, p_correo text,
  p_representante_cifrado text, p_telefono_cifrado text, p_direccion_cifrado text,
  p_usuario text, p_hash text, p_apartados text[], p_id_peticion text, p_ip_hmac text)
returns table (folio text, apartado text)
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
#variable_conflict use_column
declare
  v_estado text;
  v_esperado uuid;
  v_anio int := extract(year from now() at time zone 'UTC')::int;
  v_apartado text;
  v_folio text;
  v_nuevos text[] := '{}';
  v_folios text[] := '{}';
  v_propuesta uuid := null;
  i int;
begin
  if p_empresa_id is null or p_nombre is null or p_rtn is null or p_usuario is null or p_hash is null then
    raise exception 'registrar_empresa requiere empresa, nombre, RTN, usuario y contraseña'
      using errcode = 'null_value_not_allowed';
  end if;

  v_esperado := utoh.registro_preparar(p_rtn, p_correo);
  if p_empresa_id is distinct from v_esperado
     and (exists (select 1 from utoh.empresas e where e.id = p_empresa_id)
          or exists (select 1 from utoh.empresas e where e.id = v_esperado)) then
    raise exception 'La empresa indicada no corresponde al RTN y correo enviados'
      using errcode = 'invalid_parameter_value';
  end if;

  select e.estado into v_estado from utoh.empresas e where e.id = p_empresa_id for no key update;
  if not found then
    insert into utoh.empresas (id, nombre, rtn, correo, representante_cifrado, telefono_cifrado, direccion_cifrado, estado)
    values (p_empresa_id, p_nombre, p_rtn, p_correo, p_representante_cifrado, p_telefono_cifrado, p_direccion_cifrado, 'pendiente');
    insert into utoh.usuarios (usuario, correo, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)
    values (p_usuario, p_correo, p_hash, 'empresa', p_empresa_id, false, false, false);
  elsif v_estado = 'sin_registro' then
    -- Un solo registro en curso por empresa: con dos, aprobar uno dejaría al otro listo para
    -- reemplazar la credencial de la cuenta ya activa.
    if exists (select 1 from utoh.propuestas_registro p where p.empresa_id = p_empresa_id and p.cerrada_en is null)
       or exists (select 1 from utoh.solicitudes_registro s where s.empresa_id = p_empresa_id and s.estado = 'pendiente') then
      raise exception 'Ya hay una solicitud de registro en curso para esta empresa.'
        using errcode = 'P0001';
    end if;
    perform utoh.propuesta_conflicto(p_empresa_id, p_nombre, p_rtn, p_correo);
    insert into utoh.propuestas_registro (empresa_id, nombre, rtn, correo, usuario, representante_cifrado,
                                          telefono_cifrado, direccion_cifrado, hash_contrasena)
    values (p_empresa_id, p_nombre, p_rtn, p_correo, p_usuario, p_representante_cifrado,
            p_telefono_cifrado, p_direccion_cifrado, p_hash)
    returning id into v_propuesta;
  else
    raise exception 'La empresa % no se puede registrar de nuevo porque está %', p_empresa_id, v_estado
      using errcode = 'object_not_in_prerequisite_state';
  end if;

  for v_apartado in
    select distinct a from unnest(coalesce(p_apartados, '{}')) as a where a in ('1', '2', '3') order by a
  loop
    if exists (select 1 from utoh.solicitudes_registro s
                where s.empresa_id = p_empresa_id and s.apartado = v_apartado and s.estado in ('pendiente', 'aprobada')) then
      continue;
    end if;
    v_folio := format('SOL-REG-%s-%s', v_anio, lpad(utoh.siguiente_numero(format('SOL-REG-%s', v_anio))::text, 6, '0'));
    insert into utoh.solicitudes_registro (folio, empresa_id, apartado, propuesta_id)
    values (v_folio, p_empresa_id, v_apartado, v_propuesta);
    v_nuevos := v_nuevos || v_apartado;
    v_folios := v_folios || v_folio;
  end loop;

  if coalesce(array_length(v_nuevos, 1), 0) = 0 then
    raise exception 'Elige al menos un apartado disponible.'
      using errcode = 'invalid_parameter_value';
  end if;

  for i in 1 .. coalesce(array_length(v_nuevos, 1), 0) loop
    insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion, detalle, id_peticion, ip_hmac)
    values (null, p_empresa_id, v_nuevos[i], 'registro',
      case when v_propuesta is null
        then format('Solicitó registro de "%s" en el apartado %s [%s]', p_nombre, v_nuevos[i], v_folios[i])
        else format('Solicitó registro con datos nuevos de una empresa ya existente en el apartado %s [%s]', v_nuevos[i], v_folios[i])
      end,
      jsonb_build_object('folio', v_folios[i], 'apartado', v_nuevos[i]), p_id_peticion, p_ip_hmac);
    folio := v_folios[i];
    apartado := v_nuevos[i];
    return next;
  end loop;
end $$;

-- ─── Descartar ──────────────────────────────────────────────────────────────────────────────
-- Primero se bloquea la propuesta y después, en otra sentencia (con una instantánea nueva), se
-- mira si le queda alguna solicitud pendiente. Así, de dos rechazos simultáneos de solicitudes
-- hermanas, el segundo en obtener el candado ya ve confirmado el primero y la cierra.
create or replace function utoh.propuesta_descartar(p_propuesta uuid) returns void
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
begin
  perform 1 from utoh.propuestas_registro p where p.id = p_propuesta and p.cerrada_en is null for update;
  if not found then
    return;
  end if;
  update utoh.propuestas_registro p
     set cerrada_en = now(), aplicada = false, hash_contrasena = null,
         representante_cifrado = null, telefono_cifrado = null, direccion_cifrado = null
   where p.id = p_propuesta and p.cerrada_en is null
     and not exists (select 1 from utoh.solicitudes_registro s
                      where s.propuesta_id = p.id and s.estado = 'pendiente');
end $$;

-- ─── Aplicar ────────────────────────────────────────────────────────────────────────────────
-- Como en 0008, con estas diferencias:
--   * una propuesta ya aplicada (otra solicitud del mismo registro) devuelve null, como antes;
--   * una propuesta descartada, o una abierta cuando la empresa ya no está sin_registro, no se
--     aplica: la aprobación se rechaza (P0001) y no cambia nada. El jefe puede rechazarla, lo que
--     la descarta; aprobarla daría el apartado a la cuenta activa con una solicitud de otra persona;
--   * el usuario queda sin segundo factor (se borra su secreto, como totp_restablecer) y con
--     requiere_mfa = false, el de una empresa: el secreto era del dueño anterior;
--   * sin usuario, el nombre propuesto toma el sufijo .2, .3… si ya existe;
--   * al final se descartan las demás propuestas abiertas de la empresa.
-- Orden de candados: solicitud (de quien llama), propuesta, empresa, usuario.
create or replace function utoh.propuesta_aplicar(p_solicitud uuid) returns uuid
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_rol text := utoh.ctx_rol();
  v_estado text;
  v_empresa uuid;
  v_propuesta uuid;
  v_estado_empresa text;
  p utoh.propuestas_registro%rowtype;
  v_usuario uuid;
  v_candidato text;
  n int;
begin
  if v_rol is distinct from 'jefe' and v_rol is distinct from 'sistema' then
    raise exception 'Solo el jefe aplica una propuesta de registro'
      using errcode = 'insufficient_privilege';
  end if;
  select s.estado, s.empresa_id, s.propuesta_id into v_estado, v_empresa, v_propuesta
    from utoh.solicitudes_registro s where s.id = p_solicitud;
  if not found or v_estado <> 'aprobada' then
    raise exception 'La solicitud no está aprobada'
      using errcode = 'object_not_in_prerequisite_state';
  end if;
  if v_propuesta is null then
    return null;
  end if;

  select * into p from utoh.propuestas_registro x
   where x.id = v_propuesta and x.empresa_id = v_empresa for update;
  if not found or p.aplicada then
    return null;
  end if;
  if p.cerrada_en is not null then
    raise exception 'La empresa ya tiene un registro aprobado; esta solicitud trae datos distintos.'
      using errcode = 'P0001';
  end if;

  select e.estado into v_estado_empresa from utoh.empresas e where e.id = v_empresa for no key update;
  if v_estado_empresa is distinct from 'sin_registro' then
    raise exception 'La empresa ya tiene un registro aprobado; esta solicitud trae datos distintos.'
      using errcode = 'P0001';
  end if;

  perform utoh.propuesta_conflicto(v_empresa, p.nombre, p.rtn, p.correo::text);
  update utoh.empresas e
     set nombre = p.nombre, rtn = p.rtn, correo = p.correo, representante_cifrado = p.representante_cifrado,
         telefono_cifrado = p.telefono_cifrado, direccion_cifrado = p.direccion_cifrado
   where e.id = v_empresa;

  update utoh.usuarios u
     set correo = p.correo, hash_contrasena = p.hash_contrasena, debe_cambiar_contrasena = false, requiere_mfa = false
   where u.rol = 'empresa' and u.empresa_id = v_empresa
  returning u.id into v_usuario;
  if found then
    delete from utoh.mfa_totp t where t.usuario_id = v_usuario;
  else
    for n in 1 .. 50 loop
      v_candidato := case when n = 1 then p.usuario::text else p.usuario::text || '.' || n end;
      if not exists (select 1 from utoh.usuarios u where u.usuario operator(public.=) v_candidato::public.citext) then
        insert into utoh.usuarios (usuario, correo, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)
        values (v_candidato::public.citext, p.correo, p.hash_contrasena, 'empresa', v_empresa, false, false, false)
        returning id into v_usuario;
        exit;
      end if;
    end loop;
    if v_usuario is null then
      raise exception 'No hay un nombre de usuario libre para la empresa'
        using errcode = 'unique_violation', constraint = 'usuarios_usuario_unico';
    end if;
  end if;

  update utoh.propuestas_registro x
     set cerrada_en = now(), aplicada = true, hash_contrasena = null,
         representante_cifrado = null, telefono_cifrado = null, direccion_cifrado = null
   where x.id = p.id;
  update utoh.propuestas_registro x
     set cerrada_en = now(), aplicada = false, hash_contrasena = null,
         representante_cifrado = null, telefono_cifrado = null, direccion_cifrado = null
   where x.empresa_id = v_empresa and x.cerrada_en is null;
  return v_usuario;
end $$;

-- ─── propuesta_id ───────────────────────────────────────────────────────────────────────────
-- No cambia nunca, y al dar de alta una solicitud solo lo fija registrar_empresa: esta función
-- no es security definer, así que current_user es utoh_dueno solo dentro de una función definer
-- (o con la conexión del dueño), nunca en una consulta directa de la API.
create or replace function utoh.validar_cambio_solicitud_registro() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
begin
  if new.id is distinct from old.id
     or new.folio is distinct from old.folio
     or new.empresa_id is distinct from old.empresa_id
     or new.apartado is distinct from old.apartado
     or new.creada_en is distinct from old.creada_en
     or new.vence_en is distinct from old.vence_en
     or new.propuesta_id is distinct from old.propuesta_id then
    raise exception 'Los datos de la solicitud de registro no se pueden modificar'
      using errcode = 'check_violation';
  end if;
  if old.estado <> 'pendiente' then
    raise exception 'Una solicitud de registro % ya no cambia', old.estado
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create or replace function utoh.validar_alta_solicitud_registro() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
begin
  if new.estado <> 'pendiente' then
    raise exception 'Una solicitud de registro nace pendiente y se resuelve después'
      using errcode = 'check_violation';
  end if;
  if new.propuesta_id is not null and current_user <> 'utoh_dueno' then
    raise exception 'Solo el registro de una empresa existente vincula una propuesta a la solicitud'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
