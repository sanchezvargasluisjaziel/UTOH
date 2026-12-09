-- registrar_empresa bloqueaba la fila de la empresa con for update, que choca con el for key share
-- que una fila de bitácora toma sobre su empresa al verificar la llave foránea; quien ya tuviera la
-- cabeza de la cadena de bitácora formaba así un ciclo de espera. La llave de la fila nunca cambia,
-- así que basta for no key update. El resto de la función queda igual.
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
  i int;
begin
  if p_empresa_id is null or p_nombre is null or p_rtn is null or p_usuario is null or p_hash is null then
    raise exception 'registrar_empresa requiere empresa, nombre, RTN, usuario y contraseña'
      using errcode = 'null_value_not_allowed';
  end if;

  -- El id debe ser el que registro_preparar da para este RTN y correo (y esto repite el rechazo de
  -- una empresa en baja): un id ajeno no sobrescribe a otra empresa ni duplica a una sin_registro.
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
  elsif v_estado = 'sin_registro' then
    update utoh.empresas e
       set nombre = p_nombre, rtn = p_rtn, correo = p_correo, representante_cifrado = p_representante_cifrado,
           telefono_cifrado = p_telefono_cifrado, direccion_cifrado = p_direccion_cifrado, estado = 'pendiente'
     where e.id = p_empresa_id;
  else
    raise exception 'La empresa % no se puede registrar de nuevo porque está %', p_empresa_id, v_estado
      using errcode = 'object_not_in_prerequisite_state';
  end if;

  update utoh.usuarios u
     set hash_contrasena = p_hash, correo = p_correo, activo = false, debe_cambiar_contrasena = false
   where u.rol = 'empresa' and u.empresa_id = p_empresa_id;
  if not found then
    insert into utoh.usuarios (usuario, correo, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)
    values (p_usuario, p_correo, p_hash, 'empresa', p_empresa_id, false, false, false);
  end if;

  for v_apartado in
    select distinct a from unnest(coalesce(p_apartados, '{}')) as a where a in ('1', '2', '3') order by a
  loop
    if exists (select 1 from utoh.solicitudes_registro s
                where s.empresa_id = p_empresa_id and s.apartado = v_apartado and s.estado in ('pendiente', 'aprobada')) then
      continue;
    end if;
    v_folio := format('SOL-REG-%s-%s', v_anio, lpad(utoh.siguiente_numero(format('SOL-REG-%s', v_anio))::text, 6, '0'));
    insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (v_folio, p_empresa_id, v_apartado);
    v_nuevos := v_nuevos || v_apartado;
    v_folios := v_folios || v_folio;
  end loop;

  -- Sin ninguna solicitud nueva la empresa quedaría pendiente para siempre: se revierte todo.
  if coalesce(array_length(v_nuevos, 1), 0) = 0 then
    raise exception 'Elige al menos un apartado disponible.'
      using errcode = 'invalid_parameter_value';
  end if;

  -- La bitácora va al final: su cadena es el candado más concurrido y se sostiene lo menos posible.
  for i in 1 .. coalesce(array_length(v_nuevos, 1), 0) loop
    insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion, detalle, id_peticion, ip_hmac)
    values (null, p_empresa_id, v_nuevos[i], 'registro',
      format('Solicitó registro de "%s" en el apartado %s [%s]', p_nombre, v_nuevos[i], v_folios[i]),
      jsonb_build_object('folio', v_folios[i], 'apartado', v_nuevos[i]), p_id_peticion, p_ip_hmac);
    folio := v_folios[i];
    apartado := v_nuevos[i];
    return next;
  end loop;
end $$;
