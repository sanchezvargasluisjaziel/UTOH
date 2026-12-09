-- Registrar de nuevo una empresa sin_registro ya no la modifica ni toca la credencial de su
-- usuario: lo que se propone se guarda aparte, con la solicitud, y solo se aplica cuando el jefe
-- aprueba. Hasta entonces quien era dueño de la cuenta sigue con sus datos y su contraseña.

create table utoh.propuestas_registro (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references utoh.empresas (id),
  nombre text not null,
  rtn text not null,
  correo citext not null,
  -- Nombre de usuario que se usaría solo si la empresa no tuviera ninguno.
  usuario citext not null,
  -- Cifrados con los mismos contextos que la empresa (empresas.<campo>.<empresa_id>): al aprobar se
  -- copian tal cual. Se borran al cerrar la propuesta, igual que el hash.
  representante_cifrado text,
  telefono_cifrado text,
  direccion_cifrado text,
  hash_contrasena text,
  creada_en timestamptz not null default now(),
  cerrada_en timestamptz,
  aplicada boolean not null default false,
  -- Una propuesta abierta guarda su hash; una cerrada (aplicada o descartada) ya no lo tiene.
  constraint propuestas_registro_hash_abierta check ((cerrada_en is null) = (hash_contrasena is not null)),
  constraint propuestas_registro_aplicada_cerrada check (not aplicada or cerrada_en is not null)
);
create index propuestas_registro_empresa on utoh.propuestas_registro (empresa_id);

alter table utoh.solicitudes_registro add column propuesta_id uuid references utoh.propuestas_registro (id);
create index solicitudes_registro_propuesta on utoh.solicitudes_registro (propuesta_id) where propuesta_id is not null;

alter table utoh.propuestas_registro enable row level security;
alter table utoh.propuestas_registro force row level security;
create policy propuestas_registro_dueno on utoh.propuestas_registro for all to utoh_dueno using (true) with check (true);
-- Solo el jefe (y el sistema) ven lo propuesto; nadie lo escribe fuera de las funciones de abajo.
create policy propuestas_registro_ver on utoh.propuestas_registro for select to utoh_app
  using ((select utoh.ctx_rol()) in ('jefe', 'sistema'));

-- Lectura por columnas: utoh_app nunca puede leer hash_contrasena, ni siquiera el jefe.
revoke all on utoh.propuestas_registro from public;
grant select (id, empresa_id, nombre, rtn, correo, usuario, representante_cifrado, telefono_cifrado,
              direccion_cifrado, creada_en, cerrada_en, aplicada)
  on utoh.propuestas_registro to utoh_app;

-- ─── Choques con otras empresas ─────────────────────────────────────────────────────────────
-- Las mismas reglas de unicidad que aplicaría la base al dar de alta la empresa, comprobadas con
-- los datos propuestos para que el rechazo llegue al registrarse y otra vez al aprobar. Las
-- restricciones de RTN y correo solo cuentan empresas pendientes, activas o dadas de baja.
create function utoh.propuesta_conflicto(p_empresa uuid, p_nombre text, p_rtn text, p_correo text) returns void
language plpgsql
stable
security definer
set search_path = utoh, pg_temp
as $$
begin
  if exists (select 1 from utoh.empresas e
              where e.id <> p_empresa and lower(btrim(e.nombre)) = lower(btrim(p_nombre))) then
    raise exception 'El nombre ya está registrado en otra empresa'
      using errcode = 'unique_violation', constraint = 'empresas_nombre_unico';
  end if;
  if exists (select 1 from utoh.empresas e
              where e.id <> p_empresa and e.estado in ('pendiente', 'activa', 'baja')
                and utoh.solo_digitos(e.rtn) = utoh.solo_digitos(p_rtn)) then
    raise exception 'El RTN ya está registrado en otra empresa'
      using errcode = 'unique_violation', constraint = 'empresas_rtn_unico';
  end if;
  if p_correo is not null then
    if exists (select 1 from utoh.empresas e
                where e.id <> p_empresa and e.estado in ('pendiente', 'activa', 'baja')
                  and e.correo operator(public.=) p_correo::public.citext) then
      raise exception 'El correo ya está registrado en otra empresa'
        using errcode = 'unique_violation', constraint = 'empresas_correo_unico';
    end if;
    if exists (select 1 from utoh.usuarios u
                where u.empresa_id is distinct from p_empresa
                  and u.correo operator(public.=) p_correo::public.citext) then
      raise exception 'El correo ya está registrado'
        using errcode = 'unique_violation', constraint = 'usuarios_correo_unico';
    end if;
  end if;
end $$;
revoke all on function utoh.propuesta_conflicto(uuid, text, text, text) from public;

-- ─── Registro de empresa ────────────────────────────────────────────────────────────────────
-- Igual que en 0007, salvo la rama de la empresa sin_registro: no se escribe nada en la empresa
-- ni en su usuario; se guarda una propuesta y las solicitudes la referencian.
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
    insert into utoh.usuarios (usuario, correo, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)
    values (p_usuario, p_correo, p_hash, 'empresa', p_empresa_id, false, false, false);
  elsif v_estado = 'sin_registro' then
    -- La empresa y su usuario no cambian: lo propuesto espera la aprobación del jefe.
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

  -- Sin ninguna solicitud nueva la empresa quedaría pendiente para siempre: se revierte todo.
  if coalesce(array_length(v_nuevos, 1), 0) = 0 then
    raise exception 'Elige al menos un apartado disponible.'
      using errcode = 'invalid_parameter_value';
  end if;

  -- La bitácora va al final: su cadena es el candado más concurrido y se sostiene lo menos posible.
  -- Con una propuesta no se escribe el nombre propuesto: aún no es el de la empresa.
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

-- Dice si las solicitudes recién creadas en esta transacción para esa empresa llevan una propuesta
-- (la empresa ya existía). Solo responde en la misma transacción que las creó (creada_en = now()):
-- un id cualquiera no sirve para averiguar nada de una empresa. Reemplaza a registro_usuario, que
-- devolvía el usuario de la empresa reutilizada y ya no debe salir de la base.
create function utoh.registro_reutiliza(p_empresa uuid) returns boolean
language sql
stable
security definer
set search_path = utoh, pg_temp
as $$
  select exists (select 1 from utoh.solicitudes_registro s
                  where s.empresa_id = p_empresa and s.creada_en = now() and s.propuesta_id is not null)
$$;
revoke all on function utoh.registro_reutiliza(uuid) from public;
grant execute on function utoh.registro_reutiliza(uuid) to utoh_app;
drop function utoh.registro_usuario(uuid);

-- ─── Cierre de propuestas ───────────────────────────────────────────────────────────────────
-- Descarta (borra hash y datos cifrados) una propuesta abierta cuando ninguna de sus solicitudes
-- sigue pendiente. Si alguna se aprobó, la propuesta ya se aplicó y no queda abierta.
create function utoh.propuesta_descartar(p_propuesta uuid) returns void
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
begin
  update utoh.propuestas_registro p
     set cerrada_en = now(), aplicada = false, hash_contrasena = null,
         representante_cifrado = null, telefono_cifrado = null, direccion_cifrado = null
   where p.id = p_propuesta and p.cerrada_en is null
     and not exists (select 1 from utoh.solicitudes_registro s
                      where s.propuesta_id = p.id and s.estado = 'pendiente');
end $$;
revoke all on function utoh.propuesta_descartar(uuid) from public;

-- Para la API: tras rechazar o cancelar una solicitud. Solo actúa si la solicitud ya no está pendiente.
create function utoh.propuesta_cerrar(p_solicitud uuid) returns void
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_propuesta uuid;
begin
  select s.propuesta_id into v_propuesta
    from utoh.solicitudes_registro s
   where s.id = p_solicitud and s.estado <> 'pendiente';
  if v_propuesta is not null then
    perform utoh.propuesta_descartar(v_propuesta);
  end if;
end $$;
revoke all on function utoh.propuesta_cerrar(uuid) from public;
grant execute on function utoh.propuesta_cerrar(uuid) to utoh_app;

-- ─── Aplicar la propuesta al aprobar ────────────────────────────────────────────────────────
-- Copia lo propuesto a la empresa y a su usuario (correo, contraseña, sin obligar a cambiarla:
-- la eligió quien se registró) y cierra la propuesta. Solo el jefe (o el sistema) y solo sobre una
-- solicitud ya aprobada. Devuelve el usuario cuya credencial cambió, o null si no había nada que
-- aplicar (sin propuesta, o ya aplicada al aprobar otra solicitud del mismo registro). Orden de
-- candados: solicitud (de quien llama), propuesta, empresa, usuario.
create function utoh.propuesta_aplicar(p_solicitud uuid) returns uuid
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_rol text := utoh.ctx_rol();
  v_estado text;
  v_empresa uuid;
  v_propuesta uuid;
  p utoh.propuestas_registro%rowtype;
  v_usuario uuid;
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
  if not found or p.cerrada_en is not null then
    return null;
  end if;

  perform 1 from utoh.empresas e where e.id = v_empresa for no key update;
  perform utoh.propuesta_conflicto(v_empresa, p.nombre, p.rtn, p.correo::text);
  update utoh.empresas e
     set nombre = p.nombre, rtn = p.rtn, correo = p.correo, representante_cifrado = p.representante_cifrado,
         telefono_cifrado = p.telefono_cifrado, direccion_cifrado = p.direccion_cifrado
   where e.id = v_empresa;

  update utoh.usuarios u
     set correo = p.correo, hash_contrasena = p.hash_contrasena, debe_cambiar_contrasena = false
   where u.rol = 'empresa' and u.empresa_id = v_empresa
  returning u.id into v_usuario;
  if not found then
    insert into utoh.usuarios (usuario, correo, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)
    values (p.usuario, p.correo, p.hash_contrasena, 'empresa', v_empresa, false, false, false)
    returning id into v_usuario;
  end if;

  update utoh.propuestas_registro x
     set cerrada_en = now(), aplicada = true, hash_contrasena = null,
         representante_cifrado = null, telefono_cifrado = null, direccion_cifrado = null
   where x.id = p.id;
  return v_usuario;
end $$;
revoke all on function utoh.propuesta_aplicar(uuid) from public;
grant execute on function utoh.propuesta_aplicar(uuid) to utoh_app;

-- ─── Vencimiento ────────────────────────────────────────────────────────────────────────────
-- Igual que en 0005, y además descarta las propuestas que se quedan sin solicitudes pendientes.
create or replace function utoh.vencer_solicitudes() returns integer
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_filas jsonb;
  v_fila jsonb;
  v_empresa uuid;
  v_propuesta uuid;
begin
  with v as (
    update utoh.solicitudes_registro s set estado = 'vencida'
     where s.estado = 'pendiente' and s.vence_en <= now()
    returning s.id, s.folio, s.empresa_id, s.apartado, s.propuesta_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('folio', v.folio, 'empresa_id', v.empresa_id,
           'apartado', v.apartado, 'nombre', e.nombre, 'propuesta_id', v.propuesta_id) order by v.folio), '[]'::jsonb)
    into v_filas
    from v join utoh.empresas e on e.id = v.empresa_id;

  for v_propuesta in
    select distinct (f ->> 'propuesta_id')::uuid from jsonb_array_elements(v_filas) as f
     where f ->> 'propuesta_id' is not null
  loop
    perform utoh.propuesta_descartar(v_propuesta);
  end loop;

  for v_empresa in
    select distinct (f ->> 'empresa_id')::uuid from jsonb_array_elements(v_filas) as f
  loop
    if exists (select 1 from utoh.solicitudes_registro s where s.empresa_id = v_empresa and s.estado = 'aprobada') then
      update utoh.empresas e set estado = 'activa' where e.id = v_empresa and e.estado <> 'baja' and e.estado <> 'activa';
      if found then
        update utoh.usuarios u set activo = true where u.rol = 'empresa' and u.empresa_id = v_empresa and not u.activo;
      end if;
    elsif not exists (select 1 from utoh.solicitudes_registro s where s.empresa_id = v_empresa and s.estado = 'pendiente') then
      update utoh.empresas e set estado = 'sin_registro' where e.id = v_empresa and e.estado <> 'baja' and e.estado <> 'sin_registro';
      if found then
        update utoh.usuarios u set activo = false where u.rol = 'empresa' and u.empresa_id = v_empresa and u.activo;
      end if;
    end if;
  end loop;

  for v_fila in select f from jsonb_array_elements(v_filas) as f loop
    insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion, detalle)
    values (null, (v_fila ->> 'empresa_id')::uuid, v_fila ->> 'apartado', 'vencimiento',
      format('Venció la solicitud de registro de "%s" en el apartado %s [%s]', v_fila ->> 'nombre', v_fila ->> 'apartado', v_fila ->> 'folio'),
      jsonb_build_object('folio', v_fila ->> 'folio', 'apartado', v_fila ->> 'apartado'));
  end loop;

  return jsonb_array_length(v_filas);
end $$;
