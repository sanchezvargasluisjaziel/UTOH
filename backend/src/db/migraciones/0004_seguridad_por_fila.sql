-- Seguridad por fila (spec §6.4) y acceso al segundo factor.
--
-- Cada petición de la API fija su contexto con set_config(…, true) (ver src/db/contexto.ts):
-- utoh.usuario_id, utoh.rol, utoh.empresa_id y utoh.apartado. Las políticas leen ese contexto
-- y fallan cerrado: sin contexto o con un rol desconocido no se ve ni se escribe nada.
--
-- Las políticas de contexto aplican a utoh_app y utoh_lectura (y a utoh_sistema, que hereda de
-- utoh_app). utoh_dueno tiene en cada tabla una política que lo deja ver todo: no lo usa la API,
-- solo las migraciones, las semillas y las funciones security definer (que sin ella no verían
-- ninguna fila, por el FORCE).
--
-- Frontera de confianza: cualquier conexión puede fijar los ajustes utoh.* (no son secretos), así
-- que la API, si la comprometen, puede declararse jefe o empresa (aceptado en el spec §6.4). Lo que
-- nunca puede es declararse 'sistema': ctx_rol() solo lo reconoce si la sesión entró como
-- utoh_sistema (scripts de línea de comandos) o utoh_dueno (migraciones y semillas). Todo lo que
-- lee el rol (políticas, disparadores, funciones) pasa por ctx_rol().

-- ─── Contexto de la petición ────────────────────────────────────────────────────────────────
-- Cadena vacía (valor que deja conContexto para los nulos) cuenta como nulo.
create function utoh.ctx_usuario() returns uuid
language sql stable
as $$ select nullif(current_setting('utoh.usuario_id', true), '')::uuid $$;

-- Se usa session_user (el rol con el que entró la conexión) y no current_user: dentro de una
-- función security definer current_user es el dueño, y cualquiera llegaría a 'sistema' por ahí.
-- session_user no cambia con SET ROLE ni con security definer; solo un superusuario lo cambia.
create function utoh.ctx_rol() returns text
language sql stable
as $$
  select case when r = 'sistema' and session_user not in ('utoh_sistema', 'utoh_dueno') then null else r end
    from (select nullif(current_setting('utoh.rol', true), '') as r) x
$$;

create function utoh.ctx_empresa() returns uuid
language sql stable
as $$ select nullif(current_setting('utoh.empresa_id', true), '')::uuid $$;

create function utoh.ctx_apartado() returns text
language sql stable
as $$ select nullif(current_setting('utoh.apartado', true), '') $$;

-- jefe, ing y sistema ven todo.
create function utoh.ctx_ve_todo() returns boolean
language sql stable
as $$ select coalesce(utoh.ctx_rol() in ('jefe', 'ing', 'sistema'), false) $$;

-- Apartado de un administrador, solo si el contexto es coherente (admin1 con apartado 1, etc.).
-- Para cualquier otro rol, o un admin con el apartado de otro, es nulo y no coincide con nada.
create function utoh.ctx_apartado_admin() returns text
language sql stable
as $$
  select case when utoh.ctx_rol() in ('admin1', 'admin2', 'admin3')
               and utoh.ctx_apartado() = substr(utoh.ctx_rol(), 6)
              then utoh.ctx_apartado() end
$$;

-- ─── Seguridad por fila forzada ─────────────────────────────────────────────────────────────
alter table utoh.empresas enable row level security;
alter table utoh.empresas force row level security;
alter table utoh.usuarios enable row level security;
alter table utoh.usuarios force row level security;
alter table utoh.mfa_totp enable row level security;
alter table utoh.mfa_totp force row level security;
alter table utoh.solicitudes_registro enable row level security;
alter table utoh.solicitudes_registro force row level security;
alter table utoh.importaciones enable row level security;
alter table utoh.importaciones force row level security;
alter table utoh.cuotas enable row level security;
alter table utoh.cuotas force row level security;
alter table utoh.asignaciones enable row level security;
alter table utoh.asignaciones force row level security;
alter table utoh.resoluciones enable row level security;
alter table utoh.resoluciones force row level security;
alter table utoh.bajas enable row level security;
alter table utoh.bajas force row level security;
alter table utoh.bitacora enable row level security;
alter table utoh.bitacora force row level security;

-- El dueño ve y escribe todo (migraciones, semillas y funciones security definer).
create policy empresas_dueno on utoh.empresas for all to utoh_dueno using (true) with check (true);
create policy usuarios_dueno on utoh.usuarios for all to utoh_dueno using (true) with check (true);
create policy mfa_totp_dueno on utoh.mfa_totp for all to utoh_dueno using (true) with check (true);
create policy solicitudes_registro_dueno on utoh.solicitudes_registro for all to utoh_dueno using (true) with check (true);
create policy importaciones_dueno on utoh.importaciones for all to utoh_dueno using (true) with check (true);
create policy cuotas_dueno on utoh.cuotas for all to utoh_dueno using (true) with check (true);
create policy asignaciones_dueno on utoh.asignaciones for all to utoh_dueno using (true) with check (true);
create policy resoluciones_dueno on utoh.resoluciones for all to utoh_dueno using (true) with check (true);
create policy bajas_dueno on utoh.bajas for all to utoh_dueno using (true) with check (true);
create policy bitacora_dueno on utoh.bitacora for all to utoh_dueno using (true) with check (true);

-- Las funciones de contexto van dentro de (select …) para que se evalúen una vez por consulta
-- y no una vez por fila.

-- ─── empresas ───────────────────────────────────────────────────────────────────────────────
create policy empresas_ver on utoh.empresas for select to utoh_app, utoh_lectura
  using ((select utoh.ctx_ve_todo())
         or (select utoh.ctx_apartado_admin()) is not null
         or ((select utoh.ctx_rol()) = 'empresa' and id = (select utoh.ctx_empresa())));
create policy empresas_alta on utoh.empresas for insert to utoh_app
  with check ((select utoh.ctx_rol()) in ('jefe', 'sistema'));
create policy empresas_cambio on utoh.empresas for update to utoh_app
  using ((select utoh.ctx_rol()) in ('jefe', 'sistema'))
  with check ((select utoh.ctx_rol()) in ('jefe', 'sistema'));

-- ─── usuarios ───────────────────────────────────────────────────────────────────────────────
-- Cada quien ve su propia fila (con el mismo rol que trae el contexto) para poder cambiar su
-- contraseña; el disparador usuarios_cambio limita qué columnas puede cambiar.
create policy usuarios_ver on utoh.usuarios for select to utoh_app, utoh_lectura
  using ((select utoh.ctx_ve_todo())
         or (id = (select utoh.ctx_usuario()) and rol = (select utoh.ctx_rol())));
-- Las altas de personal son por script (sistema) o del jefe; el ing no crea cuentas.
create policy usuarios_alta on utoh.usuarios for insert to utoh_app
  with check ((select utoh.ctx_rol()) in ('jefe', 'sistema'));
create policy usuarios_cambio on utoh.usuarios for update to utoh_app
  using ((select utoh.ctx_ve_todo())
         or (id = (select utoh.ctx_usuario()) and rol = (select utoh.ctx_rol())))
  with check ((select utoh.ctx_ve_todo())
         or (id = (select utoh.ctx_usuario()) and rol = (select utoh.ctx_rol())));

-- Quién cambia qué en usuarios (spec §7):
--   sistema (script de línea de comandos, solo con utoh_sistema o el dueño: ver ctx_rol): todo,
--         incluido crear o recuperar al jefe.
--   jefe: crea y gestiona al personal y a las empresas, pero no crea ni modifica jefes; en su
--         propia fila solo cambia la contraseña.
--   ing:  restablece contraseña y activo de usuarios empresa y admin1/2/3; nunca cambia rol,
--         empresa, correo ni segundo factor, no toca filas ing ni jefe y en la suya solo cambia la
--         contraseña. Así, controlar la cuenta ing no sirve para suplantar al jefe ni crear otro.
--   resto: solo la contraseña propia.
create function utoh.validar_cambio_usuario() returns trigger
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
create trigger usuarios_cambio before insert or update on utoh.usuarios
  for each row execute function utoh.validar_cambio_usuario();

-- ─── solicitudes_registro e importaciones ───────────────────────────────────────────────────
create policy solicitudes_registro_ver on utoh.solicitudes_registro for select to utoh_app, utoh_lectura
  using ((select utoh.ctx_ve_todo())
         or ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa()))
         or apartado = (select utoh.ctx_apartado_admin()));
create policy solicitudes_registro_alta on utoh.solicitudes_registro for insert to utoh_app
  with check ((select utoh.ctx_rol()) = 'sistema'
         or ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa())));
-- Resuelven jefe y sistema. La empresa solo cancela una suya pendiente: los disparadores de
-- transición de 0002 no miran el rol, así que el límite lo pone esta política. El jefe resuelve
-- a su nombre (resuelta_por es el usuario del contexto, nunca nulo), como en resoluciones y bajas. Una
-- solicitud ya resuelta no cambia (disparador de 0002), así que esto solo mira la resolución.
create policy solicitudes_registro_cambio on utoh.solicitudes_registro for update to utoh_app
  using ((select utoh.ctx_rol()) in ('jefe', 'sistema'))
  with check ((select utoh.ctx_rol()) = 'sistema'
         or ((select utoh.ctx_rol()) = 'jefe' and resuelta_por = (select utoh.ctx_usuario())));
create policy solicitudes_registro_cancelar on utoh.solicitudes_registro for update to utoh_app
  using ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa())
         and estado = 'pendiente')
  with check ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa())
         and estado = 'cancelada' and resuelta_por is null);

create policy importaciones_ver on utoh.importaciones for select to utoh_app, utoh_lectura
  using ((select utoh.ctx_ve_todo())
         or ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa()))
         or apartado = (select utoh.ctx_apartado_admin()));
-- La empresa solo solicita en un apartado en el que tiene su registro aprobado.
create policy importaciones_alta on utoh.importaciones for insert to utoh_app
  with check ((select utoh.ctx_rol()) = 'sistema'
         or ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa())
             and exists (select 1 from utoh.solicitudes_registro s
                          where s.empresa_id = importaciones.empresa_id
                            and s.apartado = importaciones.apartado
                            and s.estado = 'aprobada')));
-- Igual que en solicitudes_registro: resuelven jefe y sistema; la empresa solo cancela. El jefe
-- resuelve a su nombre y anula a su nombre. Al anular solo se exige anulada_por: resuelta_por
-- es de quien aprobó (quizá otro jefe) y el disparador de 0002 impide cambiarlo.
create policy importaciones_cambio on utoh.importaciones for update to utoh_app
  using ((select utoh.ctx_rol()) in ('jefe', 'sistema'))
  with check ((select utoh.ctx_rol()) = 'sistema'
         or ((select utoh.ctx_rol()) = 'jefe'
             and case when estado = 'anulada' then anulada_por = (select utoh.ctx_usuario())
                      else resuelta_por = (select utoh.ctx_usuario()) end));
create policy importaciones_cancelar on utoh.importaciones for update to utoh_app
  using ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa())
         and estado = 'pendiente')
  with check ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa())
         and estado = 'cancelada' and resuelta_por is null);

-- ─── cuotas y asignaciones ──────────────────────────────────────────────────────────────────
-- Las cuotas son del apartado 1: entre los admins solo las ve y escribe admin1.
create policy cuotas_ver on utoh.cuotas for select to utoh_app, utoh_lectura
  using ((select utoh.ctx_ve_todo())
         or ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa()))
         or (select utoh.ctx_apartado_admin()) = '1');
create policy cuotas_alta on utoh.cuotas for insert to utoh_app
  with check ((select utoh.ctx_rol()) in ('jefe', 'sistema') or (select utoh.ctx_apartado_admin()) = '1');
create policy cuotas_cambio on utoh.cuotas for update to utoh_app
  using ((select utoh.ctx_rol()) in ('jefe', 'sistema') or (select utoh.ctx_apartado_admin()) = '1')
  with check ((select utoh.ctx_rol()) in ('jefe', 'sistema') or (select utoh.ctx_apartado_admin()) = '1');

create policy asignaciones_ver on utoh.asignaciones for select to utoh_app, utoh_lectura
  using ((select utoh.ctx_ve_todo())
         or ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa()))
         or apartado = (select utoh.ctx_apartado_admin()));
create policy asignaciones_alta on utoh.asignaciones for insert to utoh_app
  with check ((select utoh.ctx_rol()) in ('jefe', 'sistema') or apartado = (select utoh.ctx_apartado_admin()));
create policy asignaciones_cambio on utoh.asignaciones for update to utoh_app
  using ((select utoh.ctx_rol()) in ('jefe', 'sistema') or apartado = (select utoh.ctx_apartado_admin()))
  with check ((select utoh.ctx_rol()) in ('jefe', 'sistema') or apartado = (select utoh.ctx_apartado_admin()));

-- ─── resoluciones, bajas y bitácora (solo se agregan) ───────────────────────────────────────
create policy resoluciones_ver on utoh.resoluciones for select to utoh_app, utoh_lectura
  using ((select utoh.ctx_ve_todo())
         or ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa()))
         or apartado = (select utoh.ctx_apartado_admin()));
-- Fuera de sistema, la autoría (usuario_id) es la del contexto: nadie firma ni registra a
-- nombre de otro.
create policy resoluciones_alta on utoh.resoluciones for insert to utoh_app
  with check ((select utoh.ctx_rol()) = 'sistema'
         or ((select utoh.ctx_rol()) = 'jefe' and usuario_id = (select utoh.ctx_usuario())));

create policy bajas_ver on utoh.bajas for select to utoh_app, utoh_lectura
  using ((select utoh.ctx_ve_todo())
         or ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa()))
         or apartado = (select utoh.ctx_apartado_admin()));
create policy bajas_alta on utoh.bajas for insert to utoh_app
  with check ((select utoh.ctx_rol()) = 'sistema'
         or (usuario_id = (select utoh.ctx_usuario())
             and ((select utoh.ctx_rol()) = 'jefe' or apartado = (select utoh.ctx_apartado_admin()))));

-- Los admins no ven las filas sin apartado (sesión, seguridad), pero sí pueden agregarlas.
-- Ojo: un INSERT … RETURNING de una fila que el rol no puede ver falla por la política de
-- lectura; esas inserciones se hacen sin RETURNING.
create policy bitacora_ver on utoh.bitacora for select to utoh_app, utoh_lectura
  using ((select utoh.ctx_ve_todo())
         or ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa()))
         or apartado = (select utoh.ctx_apartado_admin()));
create policy bitacora_alta on utoh.bitacora for insert to utoh_app
  with check ((select utoh.ctx_rol()) = 'sistema'
         or (usuario_id is not distinct from (select utoh.ctx_usuario())
             and ((select utoh.ctx_rol()) in ('jefe', 'ing')
                  or ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa()))
                  or ((select utoh.ctx_apartado_admin()) is not null
                      and (apartado is null or apartado = (select utoh.ctx_apartado_admin()))))));

-- ─── sustancias (catálogo común) ────────────────────────────────────────────────────────────
-- Se lee con cualquier rol, sin seguridad por fila. Escriben solo jefe, sistema y cada admin en
-- su apartado (sin poder mover una sustancia a otro apartado); la empresa y el ing no escriben.
-- consecutivos no se restringe: lo usan los flujos de solicitud de cualquier rol que solicita.
create function utoh.validar_escritura_sustancia() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
declare
  v_apartado text := utoh.ctx_apartado_admin();
begin
  if utoh.ctx_rol() in ('jefe', 'sistema') then
    return new;
  end if;
  if v_apartado is not null and new.apartado = v_apartado
     and (tg_op = 'INSERT' or old.apartado = v_apartado) then
    return new;
  end if;
  raise exception 'Solo jefe, sistema o el administrador del apartado escriben sustancias'
    using errcode = 'insufficient_privilege';
end $$;
create trigger sustancias_escritura before insert or update on utoh.sustancias
  for each row execute function utoh.validar_escritura_sustancia();

-- ─── Funciones que deben ver todas las filas ────────────────────────────────────────────────
-- El disparador de sustancias revisa cuotas, asignaciones e importaciones de todas las
-- empresas, no solo las que la RLS deja ver a quien edita la sustancia.
alter function utoh.validar_cambio_apartado() security definer;
revoke all on function utoh.validar_cambio_apartado() from public;

-- verificar_cadena con RLS solo vería parte de la cadena: se limita a quien la ve completa.
-- El resto del cuerpo es idéntico al de 0003 (sin candados).
create or replace function utoh.verificar_cadena(p_tabla text)
returns table (n bigint, id uuid, problema text)
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_fila record;
  v_previo bytea := decode(repeat('00', 32), 'hex');
  v_ultimo_n bigint;
  v_ultimo_id uuid;
  v_cabeza_n bigint;
  v_cabeza_hash bytea;
begin
  if not utoh.ctx_ve_todo() then
    raise exception 'verificar_cadena requiere rol jefe, ing o sistema'
      using errcode = 'insufficient_privilege';
  end if;

  if p_tabla is null or p_tabla not in ('bitacora', 'resoluciones', 'bajas') then
    raise exception 'La tabla % no tiene cadena', coalesce(p_tabla, 'nula')
      using errcode = 'invalid_parameter_value';
  end if;

  for v_fila in execute format(
    'select c.n as cabeza_n, c.hash as cabeza_hash, t.n, t.id, t.hash_anterior, t.hash,
            utoh.contenido_canonico($1, t) as contenido
       from utoh.cadena_cabeza c
       left join utoh.%I t on true
      where c.tabla = $1
      order by t.n',
    p_tabla) using p_tabla
  loop
    v_cabeza_n := v_fila.cabeza_n;
    v_cabeza_hash := v_fila.cabeza_hash;
    continue when v_fila.n is null; -- cadena vacía: solo llega la cabeza
    if v_fila.n > v_cabeza_n then
      n := v_fila.n; id := v_fila.id; problema := 'cabeza';
      return next;
      continue;
    end if;
    if v_fila.hash_anterior is distinct from v_previo then
      n := v_fila.n; id := v_fila.id; problema := 'hash_anterior';
      return next;
    end if;
    if v_fila.hash is distinct from sha256(v_fila.hash_anterior || convert_to(v_fila.contenido::text, 'UTF8')) then
      n := v_fila.n; id := v_fila.id; problema := 'contenido';
      return next;
    end if;
    v_previo := v_fila.hash;
    v_ultimo_n := v_fila.n;
    v_ultimo_id := v_fila.id;
  end loop;

  if v_cabeza_hash is distinct from v_previo or v_cabeza_n is distinct from coalesce(v_ultimo_n, 0) then
    n := v_ultimo_n; id := v_ultimo_id; problema := 'cabeza';
    return next;
  end if;
end $$;

-- ─── Inicio de sesión y segundo factor ──────────────────────────────────────────────────────
-- mfa_totp no tiene permisos para utoh_app ni utoh_lectura: solo se toca con estas funciones
-- security definer, que ejecuta únicamente utoh_app (spec §6.4).

-- Datos para validar la contraseña. Se llama antes de que exista contexto.
-- citext vive en el esquema public, que no está en el search_path: se usa su operador
-- explícito para que la comparación no distinga mayúsculas.
create function utoh.usuario_para_login(p_usuario public.citext)
returns table (id uuid, hash_contrasena text, rol text, empresa_id uuid, activo boolean,
  requiere_mfa boolean, debe_cambiar_contrasena boolean)
language plpgsql stable
security definer
set search_path = utoh, pg_temp
as $$
begin
  if p_usuario is null then
    raise exception 'usuario_para_login requiere un usuario'
      using errcode = 'null_value_not_allowed';
  end if;
  return query
    select u.id, u.hash_contrasena, u.rol, u.empresa_id, u.activo, u.requiere_mfa, u.debe_cambiar_contrasena
      from utoh.usuarios u
     where u.usuario operator(public.=) p_usuario;
end $$;

create function utoh.totp_obtener(p_usuario uuid)
returns table (secreto_cifrado text, ultimo_paso bigint)
language plpgsql stable
security definer
set search_path = utoh, pg_temp
as $$
begin
  if p_usuario is null then
    raise exception 'totp_obtener requiere un usuario'
      using errcode = 'null_value_not_allowed';
  end if;
  return query
    select t.secreto_cifrado, t.ultimo_paso from utoh.mfa_totp t where t.usuario_id = p_usuario;
end $$;

-- Inscribe o reemplaza el secreto (ya cifrado por la API); reinscribir reinicia el último paso.
-- Quién puede (spec §7, mismas reglas que validar_cambio_usuario):
--   cada usuario activo, el suyo (con el contexto de su propio rol);
--   el ing restablece a empresas y admins; el jefe, a empresas, admins y al ing;
--   el de un jefe ajeno solo lo toca sistema (script con utoh_sistema): nadie desde la API
--   reemplaza el segundo factor del Jefe para suplantarlo.
-- Cualquier otro caso, incluido sin contexto, da insufficient_privilege, exista o no el usuario.
create function utoh.totp_guardar(p_usuario uuid, p_secreto_cifrado text)
returns void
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
  if p_usuario is null or p_secreto_cifrado is null then
    raise exception 'totp_guardar requiere usuario y secreto'
      using errcode = 'null_value_not_allowed';
  end if;
  if btrim(p_secreto_cifrado) = '' then
    raise exception 'totp_guardar requiere un secreto no vacío'
      using errcode = 'invalid_parameter_value';
  end if;

  select u.rol, u.activo into v_destino_rol, v_destino_activo from utoh.usuarios u where u.id = p_usuario;
  v_permitido := v_rol = 'sistema'
    or (found and p_usuario = utoh.ctx_usuario() and v_destino_activo and v_destino_rol = v_rol)
    or (found and v_rol = 'ing' and v_destino_rol in ('empresa', 'admin1', 'admin2', 'admin3'))
    or (found and v_rol = 'jefe' and v_destino_rol in ('empresa', 'admin1', 'admin2', 'admin3', 'ing'));
  if v_permitido is not true then
    raise exception 'totp_guardar: sin permiso para inscribir o restablecer el segundo factor de ese usuario'
      using errcode = 'insufficient_privilege';
  end if;

  insert into utoh.mfa_totp as t (usuario_id, secreto_cifrado) values (p_usuario, p_secreto_cifrado)
  on conflict (usuario_id) do update
    set secreto_cifrado = excluded.secreto_cifrado, alta_en = now(), ultimo_paso = null;
end $$;

-- Marca el paso TOTP como usado. Devuelve false si ese paso (o uno posterior) ya se usó, o si
-- el usuario no tiene secreto: así un código no se acepta dos veces. Es atómico: dos llamadas
-- concurrentes con el mismo paso no pueden devolver true las dos.
-- Corre antes de que exista contexto (inicio de sesión), así que no exige rol. Para que nadie
-- pueda bloquear el segundo factor de otro marcando un paso del futuro, el paso no puede pasar
-- del actual más uno (pasos de 30 segundos, RFC 6238), la misma tolerancia que acepta la API.
create function utoh.totp_marcar_paso(p_usuario uuid, p_paso bigint)
returns boolean
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
begin
  if p_usuario is null or p_paso is null then
    raise exception 'totp_marcar_paso requiere usuario y paso'
      using errcode = 'null_value_not_allowed';
  end if;
  if p_paso < 0 then
    raise exception 'El paso TOTP no puede ser negativo'
      using errcode = 'invalid_parameter_value';
  end if;
  if p_paso > floor(extract(epoch from clock_timestamp()) / 30)::bigint + 1 then
    raise exception 'El paso TOTP no puede ser del futuro'
      using errcode = 'invalid_parameter_value';
  end if;
  update utoh.mfa_totp t set ultimo_paso = p_paso
   where t.usuario_id = p_usuario and (t.ultimo_paso is null or t.ultimo_paso < p_paso);
  return found;
end $$;

-- ─── Permisos de las funciones ──────────────────────────────────────────────────────────────
revoke all on function utoh.ctx_usuario(), utoh.ctx_rol(), utoh.ctx_empresa(), utoh.ctx_apartado(),
  utoh.ctx_ve_todo(), utoh.ctx_apartado_admin(), utoh.validar_cambio_usuario(),
  utoh.validar_escritura_sustancia() from public;
grant execute on function utoh.ctx_usuario(), utoh.ctx_rol(), utoh.ctx_empresa(), utoh.ctx_apartado(),
  utoh.ctx_ve_todo(), utoh.ctx_apartado_admin() to utoh_app, utoh_lectura;

revoke all on function utoh.usuario_para_login(public.citext), utoh.totp_obtener(uuid),
  utoh.totp_guardar(uuid, text), utoh.totp_marcar_paso(uuid, bigint) from public;
grant execute on function utoh.usuario_para_login(public.citext), utoh.totp_obtener(uuid),
  utoh.totp_guardar(uuid, text), utoh.totp_marcar_paso(uuid, bigint) to utoh_app;
