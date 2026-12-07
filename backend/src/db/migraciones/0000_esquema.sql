-- Extensión "trusted": la puede crear el dueño de la base. No se usa pgcrypto: gen_random_uuid()
-- y sha256() son parte del núcleo de PostgreSQL 17.
create extension if not exists citext;

-- El migrador ya creó el esquema para guardar su tabla de control; aquí solo se asegura.
create schema if not exists utoh authorization utoh_dueno;

-- Falla ruidosamente si el esquema existe pero lo creó otro usuario (migrador mal ejecutado).
do $$
begin
  if (select nspowner::regrole::text from pg_namespace where nspname = 'utoh') <> 'utoh_dueno' then
    raise exception 'El esquema utoh debe pertenecer a utoh_dueno: ejecuta el migrador como utoh_dueno';
  end if;
end $$;

revoke all on schema utoh from public;
grant usage on schema utoh to utoh_app, utoh_lectura;
-- utoh_sistema hereda de utoh_app (membresía creada en docker/postgres/00-roles.sh) el uso del
-- esquema, los permisos de cada tabla y las políticas "to utoh_app".

-- No se usa alter default privileges: los permisos se dan tabla por tabla en cada migración.
