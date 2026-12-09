-- Preparación de la base para la API (Etapa 2).
--
-- 1. La base fija lo que la API no debe poder elegir: la etiqueta de la bitácora y las fechas de
--    creación, vencimiento y resolución de solicitudes e importaciones.
-- 2. Funciones security definer para lo que corre sin sesión (registro público y vencimientos) y
--    para restablecer el segundo factor. Solo las ejecuta utoh_app.
--
-- Las funciones de abajo no usan candados consultivos: lo que evita el trabajo doble son los
-- candados de fila. En vencer_solicitudes, el UPDATE … WHERE estado = 'pendiente' reevalúa la fila
-- después de esperar su candado (READ COMMITTED), así que una segunda llamada simultánea ya no
-- la encuentra pendiente y no la procesa otra vez.

-- ─── Etiqueta de la bitácora ────────────────────────────────────────────────────────────────
-- Quien inserta no elige cómo aparece su nombre: se toma de usuarios.usuario, o 'Sistema' si la
-- fila no tiene usuario. Es security definer porque la política de usuarios solo deja ver al
-- propio usuario y la etiqueta de otro (p. ej. un registro público) debe poder resolverse igual.
-- El nombre empieza con "b…" para correr antes de zz_bitacora_encadenar, que calcula el hash
-- sobre la fila ya completa.
create function utoh.bitacora_fijar_etiqueta() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
begin
  new.usuario_etiqueta := coalesce((select u.usuario::text from utoh.usuarios u where u.id = new.usuario_id), 'Sistema');
  return new;
end $$;
create trigger bitacora_etiqueta before insert on utoh.bitacora
  for each row execute function utoh.bitacora_fijar_etiqueta();

-- ─── Fechas que fija la base ────────────────────────────────────────────────────────────────
create function utoh.solicitudes_registro_fijar_fechas() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.creada_en := now();
    new.vence_en := now() + interval '5 days';
  elsif old.estado = 'pendiente' and new.estado <> 'pendiente' then
    new.resuelta_en := now();
  end if;
  return new;
end $$;
create trigger solicitudes_registro_fechas before insert or update on utoh.solicitudes_registro
  for each row execute function utoh.solicitudes_registro_fijar_fechas();

create function utoh.importaciones_fijar_fechas() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.creada_en := now();
  elsif old.estado = 'pendiente' and new.estado <> 'pendiente' then
    new.resuelta_en := now();
  elsif old.estado = 'aprobada' and new.estado = 'anulada' then
    new.anulada_en := now();
  end if;
  return new;
end $$;
create trigger importaciones_fechas before insert or update on utoh.importaciones
  for each row execute function utoh.importaciones_fijar_fechas();

-- ─── Registro público ───────────────────────────────────────────────────────────────────────
-- citext vive en public, que no está en el search_path: la comparación usa su operador explícito
-- (igual que usuario_para_login en 0004) para que no distinga mayúsculas.
-- Paso previo: decide qué empresa se usa. Devuelve el id de la empresa sin_registro que se reutiliza
-- (mismo RTN por dígitos o mismo correo) o un uuid nuevo. Una empresa dada de baja con ese RTN o
-- correo lo impide (submitRegistration, js/services/requests.js:68-145). Se separa de
-- registrar_empresa para que la API valide los datos contra la empresa que se reutilizaría.
create function utoh.registro_preparar(p_rtn text, p_correo text) returns uuid
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_digitos text := utoh.solo_digitos(coalesce(p_rtn, ''));
  v_correo text := nullif(btrim(coalesce(p_correo, '')), '');
  v_id uuid;
begin
  if exists (
    select 1 from utoh.empresas e
     where e.estado = 'baja'
       and ((v_digitos <> '' and utoh.solo_digitos(e.rtn) = v_digitos)
            or (v_correo is not null and e.correo operator(public.=) v_correo::public.citext))
  ) then
    raise exception 'Tu empresa está dada de baja. Comunícate con la UTOH.'
      using errcode = 'P0001';
  end if;

  select e.id into v_id from utoh.empresas e
   where e.estado = 'sin_registro'
     and ((v_digitos <> '' and utoh.solo_digitos(e.rtn) = v_digitos)
          or (v_correo is not null and e.correo operator(public.=) v_correo::public.citext))
   order by (v_digitos <> '' and utoh.solo_digitos(e.rtn) = v_digitos) desc, e.creada_en
   limit 1;
  return coalesce(v_id, gen_random_uuid());
end $$;

-- Alta o reutilización de la empresa y de su usuario (inactivo hasta que se apruebe un apartado),
-- una solicitud por cada apartado que no esté ocupado y la bitácora de cada una, todo en la
-- transacción de quien llama. Al reutilizar el usuario no cambia su nombre de usuario.
create function utoh.registrar_empresa(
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

  select e.estado into v_estado from utoh.empresas e where e.id = p_empresa_id for update;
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

-- ─── Vencimiento de solicitudes de registro ─────────────────────────────────────────────────
-- Pasa a vencida toda solicitud pendiente con el plazo cumplido, deja una fila de bitácora por cada
-- una y recalcula el estado de su empresa (refreshCompanyRegistrationStatus, requests.js:46-59):
-- con un apartado aprobado queda activa; sin aprobados ni pendientes queda sin_registro y su
-- usuario inactivo; una empresa en baja no se toca. Devuelve cuántas venció.
create function utoh.vencer_solicitudes() returns integer
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_filas jsonb;
  v_fila jsonb;
  v_empresa uuid;
begin
  with v as (
    update utoh.solicitudes_registro s set estado = 'vencida'
     where s.estado = 'pendiente' and s.vence_en <= now()
    returning s.id, s.folio, s.empresa_id, s.apartado
  )
  select coalesce(jsonb_agg(jsonb_build_object('folio', v.folio, 'empresa_id', v.empresa_id,
           'apartado', v.apartado, 'nombre', e.nombre) order by v.folio), '[]'::jsonb)
    into v_filas
    from v join utoh.empresas e on e.id = v.empresa_id;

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

-- ─── Restablecer el segundo factor ──────────────────────────────────────────────────────────
-- Borra el secreto TOTP del usuario. Misma matriz de autorización que totp_guardar (0004): cada
-- usuario activo el suyo, el ing a empresas y admins, el jefe a empresas, admins e ing; el de un
-- jefe ajeno solo lo toca sistema. Cualquier otro caso da insufficient_privilege.
create function utoh.totp_restablecer(p_usuario uuid) returns void
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_rol text := utoh.ctx_rol();
  v_destino_rol text;
  v_destino_activo boolean;
  v_permitido boolean;
begin
  if p_usuario is null then
    raise exception 'totp_restablecer requiere un usuario'
      using errcode = 'null_value_not_allowed';
  end if;

  select u.rol, u.activo into v_destino_rol, v_destino_activo from utoh.usuarios u where u.id = p_usuario;
  v_permitido := v_rol = 'sistema'
    or (found and p_usuario = utoh.ctx_usuario() and v_destino_activo and v_destino_rol = v_rol)
    or (found and v_rol = 'ing' and v_destino_rol in ('empresa', 'admin1', 'admin2', 'admin3'))
    or (found and v_rol = 'jefe' and v_destino_rol in ('empresa', 'admin1', 'admin2', 'admin3', 'ing'));
  if v_permitido is not true then
    raise exception 'totp_restablecer: sin permiso para restablecer el segundo factor de ese usuario'
      using errcode = 'insufficient_privilege';
  end if;

  delete from utoh.mfa_totp t where t.usuario_id = p_usuario;
end $$;

-- ─── activo del usuario empresa desde las funciones de arriba ──────────────────────────────
-- registrar_empresa y vencer_solicitudes corren sin contexto (ctx_rol nulo) y cambian
-- usuarios.activo: validar_cambio_usuario (0004) lo rechazaría con 42501 y el lote entero se
-- revertiría. Se agrega una excepción acotada: solo en un UPDATE de una fila rol = 'empresa' que
-- sigue siendo de la misma empresa, cuando quien ejecuta (current_user) es utoh_dueno.
-- Esta función NO es security definer, así que current_user es el rol efectivo de quien la
-- dispara: dentro de una función security definer propiedad de utoh_dueno es utoh_dueno, y con
-- una consulta directa de la API es utoh_app. utoh_app no puede hacerse utoh_dueno (no es miembro
-- de ese rol, así que SET ROLE falla; lo comprueba una prueba) y las únicas funciones definer que
-- tocan usuarios sin contexto son las de este archivo. El resto de la lógica es la de 0004.
create or replace function utoh.validar_cambio_usuario() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
declare
  v_rol text := utoh.ctx_rol();
  v_propia boolean;
begin
  if v_rol = 'sistema' then
    return new;
  end if;

  if tg_op = 'UPDATE' and current_user = 'utoh_dueno'
     and old.rol = 'empresa' and new.rol = 'empresa'
     and new.id is not distinct from old.id
     and new.usuario is not distinct from old.usuario
     and new.empresa_id is not distinct from old.empresa_id
     and new.requiere_mfa is not distinct from old.requiere_mfa
     and new.creado_en is not distinct from old.creado_en then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.rol = 'jefe' then
      raise exception 'Solo el sistema puede crear un usuario jefe'
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;

  v_propia := old.id is not distinct from utoh.ctx_usuario() and old.id is not null;

  if (old.rol = 'jefe' or new.rol = 'jefe') and not v_propia then
    raise exception 'Solo el sistema puede modificar a un usuario jefe'
      using errcode = 'insufficient_privilege';
  end if;

  if v_rol = 'ing' and not v_propia then
    if old.rol not in ('empresa', 'admin1', 'admin2', 'admin3') then
      raise exception 'El ing solo restablece a usuarios de empresa y administradores'
        using errcode = 'insufficient_privilege';
    end if;
    if new.id is distinct from old.id
       or new.usuario is distinct from old.usuario
       or new.rol is distinct from old.rol
       or new.empresa_id is distinct from old.empresa_id
       or new.correo is distinct from old.correo -- cambiar el correo abriría la toma de la cuenta por recuperación
       or new.requiere_mfa is distinct from old.requiere_mfa
       or new.creado_en is distinct from old.creado_en then
      raise exception 'El ing solo restablece la contraseña y el estado activo'
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;

  if (v_propia or v_rol is distinct from 'jefe') and (
       new.id is distinct from old.id
       or new.usuario is distinct from old.usuario
       or new.rol is distinct from old.rol
       or new.empresa_id is distinct from old.empresa_id
       or new.activo is distinct from old.activo
       or new.requiere_mfa is distinct from old.requiere_mfa
       or new.creado_en is distinct from old.creado_en) then
    raise exception 'Solo se puede cambiar la contraseña propia: usuario, rol, empresa, activo y segundo factor no cambian'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

-- ─── Permisos ───────────────────────────────────────────────────────────────────────────────
revoke all on function utoh.bitacora_fijar_etiqueta(), utoh.solicitudes_registro_fijar_fechas(),
  utoh.importaciones_fijar_fechas() from public;
revoke all on function utoh.registro_preparar(text, text),
  utoh.registrar_empresa(uuid, text, text, text, text, text, text, text, text, text[], text, text),
  utoh.vencer_solicitudes(), utoh.totp_restablecer(uuid) from public;
grant execute on function utoh.registro_preparar(text, text),
  utoh.registrar_empresa(uuid, text, text, text, text, text, text, text, text, text[], text, text),
  utoh.vencer_solicitudes(), utoh.totp_restablecer(uuid) to utoh_app;
