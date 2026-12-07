-- Bitácora, resoluciones firmadas y bajas: solo se agregan y van encadenadas por hash (spec §6.3).
--
-- Cada fila guarda hash = sha256(hash_anterior || contenido canónico en UTF-8). El contenido
-- canónico es una lista explícita de columnas por tabla y versión (ver contenido_canonico).
-- La base calcula todo: quien inserta no puede elegir el hash, la posición (n), la versión
-- canónica ni la hora (creada_en).
--
-- Se dice "a prueba de alteraciones no detectadas", no "inalterable": un superusuario (con
-- session_replication_role = replica) o el dueño utoh_dueno (que puede deshabilitar los
-- disparadores) pueden alterar filas, y verificar_cadena lo delata. Quien reescriba la
-- cadena completa y recalcule todos los hashes y la cabeza no se detecta desde la base:
-- eso depende del ancla externa (copia diaria del último hash en S3 con bloqueo WORM,
-- spec §6.3, etapa de despliegue).
--
-- El único candado de cada cadena es la fila de utoh.cadena_cabeza (select … for update). Esa
-- tabla no tiene permisos para utoh_app ni utoh_lectura: solo la alcanzan las funciones security
-- definer de abajo, así que nadie de fuera puede tomar ese candado y frenar las inserciones. No se
-- usa pg_advisory_lock: su llave sería pública y cualquier rol puede ejecutarlo.
--
-- Orden de candados para la Etapa 2: una transacción que agregue a varias cadenas toma
-- primero resoluciones o bajas y la bitácora al final, justo antes de confirmar. Así todas
-- toman los candados en el mismo orden (sin bloqueos mutuos) y el candado de la bitácora,
-- la cadena más concurrida, se sostiene el menor tiempo posible.

create table utoh.bitacora (
  id uuid primary key default gen_random_uuid(),
  n bigint generated always as identity,
  creada_en timestamptz not null default now(),
  usuario_id uuid references utoh.usuarios (id),
  usuario_etiqueta text,
  empresa_id uuid references utoh.empresas (id),
  apartado text,
  tipo text not null,
  accion text not null,
  detalle jsonb,
  id_peticion text,
  ip_hmac text,
  hash_anterior bytea not null,
  hash bytea not null,
  version_canonica smallint not null,
  constraint bitacora_n_unico unique (n),
  constraint bitacora_apartado_valido check (apartado is null or apartado in ('1', '2', '3')),
  constraint bitacora_tipo_valido check (tipo in ('registro', 'solicitud', 'resolucion', 'cancelacion', 'vencimiento',
    'baja', 'reactivacion', 'cuota', 'asignacion', 'edicion', 'sesion', 'seguridad', 'general')),
  constraint bitacora_hash_anterior_largo check (octet_length(hash_anterior) = 32),
  constraint bitacora_hash_largo check (octet_length(hash) = 32),
  constraint bitacora_version_canonica_valida check (version_canonica >= 1)
);

create table utoh.resoluciones (
  id uuid primary key default gen_random_uuid(),
  n bigint generated always as identity,
  tipo_objeto text not null,
  objeto_id uuid not null,
  folio text,
  decision text not null,
  motivo text not null,
  usuario_id uuid not null references utoh.usuarios (id),
  empresa_id uuid references utoh.empresas (id),
  apartado text,
  creada_en timestamptz not null default now(),
  firma bytea not null,
  id_llave text not null,
  codigo_corto text not null,
  confirmado_mfa_en timestamptz not null,
  hash_anterior bytea not null,
  hash bytea not null,
  version_canonica smallint not null,
  constraint resoluciones_n_unico unique (n),
  constraint resoluciones_codigo_corto_unico unique (codigo_corto),
  constraint resoluciones_tipo_objeto_valido check (tipo_objeto in ('registro', 'importacion', 'empresa')),
  constraint resoluciones_decision_valida check (decision in ('aprobada', 'rechazada', 'anulada', 'baja', 'reactivacion')),
  constraint resoluciones_motivo_no_vacio check (char_length(btrim(motivo)) > 0),
  constraint resoluciones_apartado_valido check (apartado is null or apartado in ('1', '2', '3')),
  constraint resoluciones_codigo_corto_formato check (codigo_corto ~ '^FD-[0-9A-F]{4}(-[0-9A-F]{4}){3}$'),
  constraint resoluciones_hash_anterior_largo check (octet_length(hash_anterior) = 32),
  constraint resoluciones_hash_largo check (octet_length(hash) = 32),
  constraint resoluciones_version_canonica_valida check (version_canonica >= 1)
);

create table utoh.bajas (
  id uuid primary key default gen_random_uuid(),
  n bigint generated always as identity,
  tipo_objeto text not null,
  objeto_id uuid not null,
  accion text not null,
  motivo text not null,
  usuario_id uuid not null references utoh.usuarios (id),
  empresa_id uuid references utoh.empresas (id),
  apartado text,
  creada_en timestamptz not null default now(),
  hash_anterior bytea not null,
  hash bytea not null,
  version_canonica smallint not null,
  constraint bajas_n_unico unique (n),
  constraint bajas_tipo_objeto_valido check (tipo_objeto in ('empresa', 'sustancia', 'cuota', 'asignacion')),
  constraint bajas_accion_valida check (accion in ('baja', 'reactivacion')),
  constraint bajas_motivo_no_vacio check (char_length(btrim(motivo)) > 0),
  constraint bajas_apartado_valido check (apartado is null or apartado in ('1', '2', '3')),
  constraint bajas_hash_anterior_largo check (octet_length(hash_anterior) = 32),
  constraint bajas_hash_largo check (octet_length(hash) = 32),
  constraint bajas_version_canonica_valida check (version_canonica >= 1)
);

-- Cabeza de cada cadena: último n y último hash. El disparador lee y actualiza esta tabla,
-- nunca "la última fila" de la tabla encadenada: con la seguridad por fila forzada (Task 8)
-- quien inserta solo vería sus filas y calcularía un hash_anterior equivocado.
-- Sin seguridad por fila y sin permisos para utoh_app ni utoh_lectura: solo la tocan las
-- funciones security definer de abajo.
create table utoh.cadena_cabeza (
  tabla text primary key,
  n bigint not null,
  hash bytea not null,
  constraint cadena_cabeza_tabla_valida check (tabla in ('bitacora', 'resoluciones', 'bajas')),
  constraint cadena_cabeza_n_no_negativo check (n >= 0),
  constraint cadena_cabeza_hash_largo check (octet_length(hash) = 32)
);
insert into utoh.cadena_cabeza (tabla, n, hash) values
  ('bitacora', 0, decode(repeat('00', 32), 'hex')),
  ('resoluciones', 0, decode(repeat('00', 32), 'hex')),
  ('bajas', 0, decode(repeat('00', 32), 'hex'));

-- Contenido canónico de una fila: una lista EXPLÍCITA de columnas por tabla y por versión,
-- más la llave 'v' con la versión. No se usa to_jsonb(fila) completo porque cualquier
-- alter table (agregar, renombrar o quitar una columna) cambiaría el contenido de todas las
-- filas viejas e invalidaría la cadena entera.
--
-- Agregar o quitar columnas de la cadena exige una versión nueva: se agrega una rama
-- "p_tabla = … and v_version = 2" con la lista nueva, el disparador encadenar pasa a fijar
-- esa versión y las filas viejas se siguen verificando con la suya (version_canonica).
-- Las ramas existentes nunca se modifican. Una versión o tabla desconocida devuelve null,
-- y verificar_cadena lo reporta como 'contenido'.
--
-- jsonb::text ordena las llaves de forma estable. La zona horaria y el formato de bytea se
-- fijan aquí porque cambian el texto de timestamptz y bytea en jsonb, y la cadena no puede
-- depender de la configuración de la sesión.
create function utoh.contenido_canonico(p_tabla text, p_fila anyelement) returns jsonb
language plpgsql stable
set search_path = utoh, pg_temp
set timezone = 'UTC'
set bytea_output = 'hex'
as $$
declare
  f jsonb := to_jsonb(p_fila);
  v_version int := (f ->> 'version_canonica')::int;
begin
  if p_tabla = 'bitacora' and v_version = 1 then
    return jsonb_build_object('v', 1,
      'id', f -> 'id', 'creada_en', f -> 'creada_en', 'usuario_id', f -> 'usuario_id',
      'usuario_etiqueta', f -> 'usuario_etiqueta', 'empresa_id', f -> 'empresa_id', 'apartado', f -> 'apartado',
      'tipo', f -> 'tipo', 'accion', f -> 'accion', 'detalle', f -> 'detalle',
      'id_peticion', f -> 'id_peticion', 'ip_hmac', f -> 'ip_hmac');
  elsif p_tabla = 'resoluciones' and v_version = 1 then
    return jsonb_build_object('v', 1,
      'id', f -> 'id', 'tipo_objeto', f -> 'tipo_objeto', 'objeto_id', f -> 'objeto_id', 'folio', f -> 'folio',
      'decision', f -> 'decision', 'motivo', f -> 'motivo', 'usuario_id', f -> 'usuario_id',
      'empresa_id', f -> 'empresa_id', 'apartado', f -> 'apartado', 'creada_en', f -> 'creada_en',
      'firma', f -> 'firma', 'id_llave', f -> 'id_llave', 'codigo_corto', f -> 'codigo_corto',
      'confirmado_mfa_en', f -> 'confirmado_mfa_en');
  elsif p_tabla = 'bajas' and v_version = 1 then
    return jsonb_build_object('v', 1,
      'id', f -> 'id', 'tipo_objeto', f -> 'tipo_objeto', 'objeto_id', f -> 'objeto_id', 'accion', f -> 'accion',
      'motivo', f -> 'motivo', 'usuario_id', f -> 'usuario_id', 'empresa_id', f -> 'empresa_id',
      'apartado', f -> 'apartado', 'creada_en', f -> 'creada_en');
  end if;
  return null;
end $$;

-- Encadena la fila nueva. El candado es select … for update de la fila de la cabeza: el mismo
-- que toma ultimo_hash, para que la API pueda leer la cabeza, firmar con ese hash_anterior e
-- insertar sin que otro se meta (si ya lo tomó ultimo_hash en la misma transacción, no espera).
-- La posición n se asigna aquí, con el candado tomado, y no la deja la identidad: la identidad
-- se evalúa antes del disparador y fuera del candado, así que dos inserciones concurrentes
-- podrían quedar con n en un orden distinto al de la cadena. Con cabeza.n + 1 el orden de n
-- es el orden de la cadena y no hay huecos (un rollback también revierte la cabeza).
-- La fila y la cabeza se confirman juntas: verificar_cadena se apoya en eso para no tomar candados.
create function utoh.encadenar() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_n bigint;
  v_hash bytea;
  v_contenido jsonb;
begin
  if tg_table_schema <> 'utoh' or tg_table_name not in ('bitacora', 'resoluciones', 'bajas') then
    raise exception 'encadenar solo se usa en utoh.bitacora, utoh.resoluciones y utoh.bajas, no en %.%', tg_table_schema, tg_table_name
      using errcode = 'object_not_in_prerequisite_state';
  end if;

  select c.n, c.hash into v_n, v_hash from utoh.cadena_cabeza c where c.tabla = tg_table_name for update;
  if not found then
    raise exception 'La cadena de % no tiene cabeza', tg_table_name
      using errcode = 'object_not_in_prerequisite_state';
  end if;

  if new.hash_anterior is not null and new.hash_anterior <> v_hash then
    raise exception 'El hash_anterior enviado no coincide con el último de la cadena de %', tg_table_name
      using errcode = 'check_violation';
  end if;

  new.hash_anterior := v_hash;
  new.n := v_n + 1;
  new.creada_en := now(); -- la hora la pone el servidor
  new.version_canonica := 1; -- versión vigente de contenido_canonico para estas tablas
  v_contenido := utoh.contenido_canonico(tg_table_name, new);
  if v_contenido is null then
    raise exception 'No hay contenido canónico para % versión %', tg_table_name, new.version_canonica
      using errcode = 'object_not_in_prerequisite_state';
  end if;
  new.hash := sha256(v_hash || convert_to(v_contenido::text, 'UTF8'));

  update utoh.cadena_cabeza set n = new.n, hash = new.hash where tabla = tg_table_name;
  return new;
end $$;

-- Aplica también al dueño de las tablas. Quien puede saltárselo (un superusuario con
-- session_replication_role = replica, o el dueño deshabilitando el disparador) deja una
-- alteración que verificar_cadena detecta, salvo que reescriba la cadena completa (ver arriba).
create function utoh.rechazar_cambio_cadena() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
begin
  raise exception 'solo se permite agregar a %', tg_table_name
    using errcode = 'check_violation';
end $$;

-- Los disparadores BEFORE INSERT corren en orden alfabético por nombre. El de la cadena se
-- llama zz_… para correr al final: si un disparador posterior cambiara NEW, el hash guardado
-- ya no correspondería a la fila guardada.
create trigger zz_bitacora_encadenar before insert on utoh.bitacora
  for each row execute function utoh.encadenar();
create trigger bitacora_solo_agregar before update or delete on utoh.bitacora
  for each row execute function utoh.rechazar_cambio_cadena();
create trigger bitacora_sin_vaciar before truncate on utoh.bitacora
  for each statement execute function utoh.rechazar_cambio_cadena();

create trigger zz_resoluciones_encadenar before insert on utoh.resoluciones
  for each row execute function utoh.encadenar();
create trigger resoluciones_solo_agregar before update or delete on utoh.resoluciones
  for each row execute function utoh.rechazar_cambio_cadena();
create trigger resoluciones_sin_vaciar before truncate on utoh.resoluciones
  for each statement execute function utoh.rechazar_cambio_cadena();

create trigger zz_bajas_encadenar before insert on utoh.bajas
  for each row execute function utoh.encadenar();
create trigger bajas_solo_agregar before update or delete on utoh.bajas
  for each row execute function utoh.rechazar_cambio_cadena();
create trigger bajas_sin_vaciar before truncate on utoh.bajas
  for each statement execute function utoh.rechazar_cambio_cadena();

-- Último hash de una cadena. Toma el mismo candado que el disparador (la fila de la cabeza,
-- for update) y lo conserva hasta
-- el fin de la transacción: la API lo llama antes de firmar una resolución (la firma
-- incluye hash_anterior) y nadie más puede agregar a esa cadena hasta que termine.
-- Por eso solo la ejecuta utoh_app.
create function utoh.ultimo_hash(p_tabla text) returns bytea
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_hash bytea;
begin
  if p_tabla is null or p_tabla not in ('bitacora', 'resoluciones', 'bajas') then
    raise exception 'La tabla % no tiene cadena', coalesce(p_tabla, 'nula')
      using errcode = 'invalid_parameter_value';
  end if;
  select c.hash into v_hash from utoh.cadena_cabeza c where c.tabla = p_tabla for update;
  return v_hash;
end $$;

-- Recorre la cadena por n, recalcula cada hash y devuelve las filas rotas en orden:
--   'hash_anterior': no apunta al hash de la fila previa (filas borradas, insertadas o reordenadas);
--   'contenido':     el contenido ya no da el hash guardado (fila alterada, o versión desconocida);
--   'cabeza':        una fila con n mayor que la cabeza (agregada sin el disparador), o la última
--                    fila no coincide con cadena_cabeza (filas borradas al final). En el segundo
--                    caso n e id son los de la última fila que queda, o nulos si no queda ninguna.
--
-- No toma candados: quien solo verifica no debe poder frenar las inserciones. La cabeza y las
-- filas se leen en UNA sola consulta, es decir con una sola instantánea; como el disparador
-- confirma cada fila junto con la cabeza, en esa instantánea toda fila legítima tiene
-- n <= cabeza.n, y una fila confirmada después ni se ve ni mueve la cabeza vista.
create function utoh.verificar_cadena(p_tabla text)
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

-- Permisos: solo agregar y leer; nadie borra. Las funciones nacen ejecutables por PUBLIC,
-- así que primero se les quita ese permiso y luego se da solo a quien corresponde.
revoke all on function utoh.contenido_canonico(text, anyelement), utoh.encadenar(), utoh.rechazar_cambio_cadena(),
  utoh.ultimo_hash(text), utoh.verificar_cadena(text) from public;
grant select, insert on utoh.bitacora, utoh.resoluciones, utoh.bajas to utoh_app;
grant select on utoh.bitacora, utoh.resoluciones, utoh.bajas to utoh_lectura;
grant execute on function utoh.ultimo_hash(text) to utoh_app;
grant execute on function utoh.verificar_cadena(text) to utoh_app, utoh_lectura;
