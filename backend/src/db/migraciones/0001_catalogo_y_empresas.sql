-- Catálogo, empresas y usuarios.

create function utoh.anio_fiscal(fecha date) returns int
language sql immutable parallel safe
as $$ select extract(year from (fecha - 1))::int $$;

create function utoh.solo_digitos(t text) returns text
language sql immutable parallel safe
as $$ select regexp_replace(t, '\D', '', 'g') $$;

create table utoh.empresas (
  id uuid primary key default gen_random_uuid(),
  nombre text not null,
  rtn text not null,
  correo citext,
  representante_cifrado text,
  telefono_cifrado text,
  direccion_cifrado text,
  estado text not null default 'pendiente',
  activo boolean not null default true,
  baja_motivo text,
  baja_en timestamptz,
  creada_en timestamptz not null default now(),
  constraint empresas_nombre_largo check (char_length(btrim(nombre)) between 2 and 120),
  constraint empresas_rtn_caracteres check (rtn ~ '^[0-9 -]+$'),
  constraint empresas_rtn_14_digitos check (utoh.solo_digitos(rtn) ~ '^\d{14}$'),
  constraint empresas_correo_limpio check (correo is null or (correo <> '' and correo = btrim(correo))),
  constraint empresas_estado_valido check (estado in ('pendiente', 'activa', 'sin_registro', 'baja')),
  constraint empresas_baja_completa check (activo or (baja_motivo is not null and baja_en is not null))
);
create unique index empresas_nombre_unico on utoh.empresas (lower(btrim(nombre)));
create unique index empresas_rtn_unico on utoh.empresas (utoh.solo_digitos(rtn))
  where estado in ('pendiente', 'activa', 'baja');
create unique index empresas_correo_unico on utoh.empresas (correo)
  where estado in ('pendiente', 'activa', 'baja') and correo is not null;

create table utoh.usuarios (
  id uuid primary key default gen_random_uuid(),
  usuario citext not null,
  correo citext,
  hash_contrasena text not null,
  rol text not null,
  empresa_id uuid references utoh.empresas (id),
  activo boolean not null default true,
  requiere_mfa boolean not null default false,
  debe_cambiar_contrasena boolean not null default true,
  creado_en timestamptz not null default now(),
  constraint usuarios_correo_limpio check (correo is null or (correo <> '' and correo = btrim(correo))),
  constraint usuarios_usuario_unico unique (usuario),
  constraint usuarios_correo_unico unique (correo),
  constraint usuarios_rol_valido check (rol in ('jefe', 'admin1', 'admin2', 'admin3', 'ing', 'empresa')),
  constraint usuarios_rol_empresa check ((rol = 'empresa') = (empresa_id is not null)),
  -- Segundo factor obligatorio para el personal; opcional para las empresas (spec §7).
  constraint usuarios_mfa_personal check (rol = 'empresa' or requiere_mfa)
);

create table utoh.mfa_totp (
  usuario_id uuid primary key references utoh.usuarios (id),
  secreto_cifrado text not null,
  alta_en timestamptz not null default now(),
  ultimo_paso bigint
);

create table utoh.sustancias (
  id uuid primary key default gen_random_uuid(),
  apartado text not null,
  fraccion text not null,
  nombre text not null,
  pcg numeric,
  pcg_confirmado boolean not null default false,
  pcg_nota text,
  refrigerante text,
  tipo text,
  activo boolean not null default true,
  baja_motivo text,
  baja_en timestamptz,
  constraint sustancias_apartado_valido check (apartado in ('1', '2', '3')),
  constraint sustancias_fraccion_formato check (fraccion ~ '^\d{4}\.\d{2}\.\d{2}\.\d{2}$'),
  constraint sustancias_nombre_largo check (char_length(btrim(nombre)) between 2 and 150),
  constraint sustancias_pcg_positivo check (pcg is null or pcg > 0),
  constraint sustancias_refrigerante_largo check (refrigerante is null or char_length(refrigerante) <= 100),
  constraint sustancias_pcg_no_apartado_3 check (pcg is null or apartado <> '3'),
  constraint sustancias_tipo_valido check (tipo is null or tipo in ('equipo', 'parte')),
  constraint sustancias_tipo_solo_apartado_3 check (tipo is null or apartado = '3'),
  constraint sustancias_baja_completa check (activo or (baja_motivo is not null and baja_en is not null))
);
create unique index sustancias_nombre_unico on utoh.sustancias (apartado, lower(btrim(nombre)));

create table utoh.anios_fiscales (
  anio int primary key,
  constraint anios_fiscales_rango check (anio between 2000 and 2100)
);

create table utoh.cuotas (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references utoh.empresas (id),
  sustancia_id uuid not null references utoh.sustancias (id),
  anio int not null references utoh.anios_fiscales (anio),
  limite_tm numeric(14,2) not null,
  limite_tco2 numeric(14,2),
  activo boolean not null default true,
  baja_motivo text,
  baja_en timestamptz,
  constraint cuotas_unica unique (empresa_id, sustancia_id, anio),
  constraint cuotas_limite_tm_rango check (limite_tm >= 0 and limite_tm <= 10000000),
  constraint cuotas_limite_tco2_no_negativo check (limite_tco2 is null or limite_tco2 >= 0),
  constraint cuotas_baja_completa check (activo or (baja_motivo is not null and baja_en is not null))
);

create table utoh.asignaciones (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references utoh.empresas (id),
  apartado text not null,
  sustancia_id uuid not null references utoh.sustancias (id),
  activo boolean not null default true,
  baja_motivo text,
  baja_en timestamptz,
  constraint asignaciones_unica unique (empresa_id, apartado, sustancia_id),
  constraint asignaciones_apartado_valido check (apartado in ('2', '3')),
  constraint asignaciones_baja_completa check (activo or (baja_motivo is not null and baja_en is not null))
);

create table utoh.consecutivos (
  clave text primary key,
  ultimo bigint not null
);

create function utoh.siguiente_numero(clave text) returns bigint
language sql
set search_path = utoh, pg_temp
as $$
  insert into utoh.consecutivos as c (clave, ultimo) values (clave, 1)
  on conflict (clave) do update set ultimo = c.ultimo + 1
  returning ultimo
$$;

create function utoh.validar_cuota() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
begin
  if (select apartado from utoh.sustancias where id = new.sustancia_id for share) is distinct from '1' then
    raise exception 'La cuota solo puede referirse a una sustancia del apartado 1'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger cuotas_validar before insert or update of sustancia_id on utoh.cuotas
  for each row execute function utoh.validar_cuota();

create function utoh.validar_asignacion() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
begin
  if (select apartado from utoh.sustancias where id = new.sustancia_id for share) is distinct from new.apartado then
    raise exception 'El apartado de la asignación debe ser el mismo que el de la sustancia'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger asignaciones_validar before insert or update of sustancia_id, apartado on utoh.asignaciones
  for each row execute function utoh.validar_asignacion();

create function utoh.validar_cambio_apartado() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
begin
  if new.apartado is distinct from old.apartado and (
    exists (select 1 from utoh.cuotas where sustancia_id = old.id)
    or exists (select 1 from utoh.asignaciones where sustancia_id = old.id)
  ) then
    raise exception 'No se puede cambiar el apartado de una sustancia que ya tiene cuotas o asignaciones'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger sustancias_cambio_apartado before update of apartado on utoh.sustancias
  for each row execute function utoh.validar_cambio_apartado();

-- Permisos: sin DELETE para nadie; mfa_totp sin permisos hasta la Task 8.
grant select, insert, update on utoh.empresas, utoh.usuarios, utoh.sustancias,
  utoh.anios_fiscales, utoh.cuotas, utoh.asignaciones, utoh.consecutivos to utoh_app;
grant select on utoh.empresas, utoh.sustancias, utoh.anios_fiscales, utoh.cuotas,
  utoh.asignaciones, utoh.consecutivos to utoh_lectura;
grant execute on function utoh.anio_fiscal(date), utoh.solo_digitos(text),
  utoh.siguiente_numero(text) to utoh_app;
