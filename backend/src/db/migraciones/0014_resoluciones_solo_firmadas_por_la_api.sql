-- La API (utoh_app) solo agrega resoluciones firmadas con el contrato 2, a nombre de quien firma.
--
-- 0011 admite filas importadas (importada = true, sin firma, con fecha_original y usuario_nombre) para
-- la importación por consola, y 0004 solo pedía a la API ctx_rol() = 'jefe' y usuario_id del
-- contexto. Así, una sesión con contexto jefe podía agregar una resolución "histórica" sin firma y con
-- cualquier nombre de firmante. Igual que importaciones.importada (0012), las filas históricas quedan
-- solo para el contexto 'sistema', que ctx_rol() reconoce únicamente a utoh_sistema y utoh_dueno.
--
-- Fuera de 'sistema', toda conexión que actúa como utoh_app (la API y utoh_sistema sin el contexto)
-- debe insertar: importada = false, fecha_original nula, contrato_firma = 2 y usuario_nombre igual a
-- usuarios.usuario del usuario del contexto, tal como lo guarda la API (registrarResolucion toma
-- usuario::text). La regla no aplica al dueño ni al superusuario: ya pueden desactivar disparadores.

-- ─── Disparador: rechaza con un mensaje claro ───────────────────────────────────────────────
-- Security definer para leer usuarios sin depender de la política de lectura del rol. session_user
-- no cambia dentro de una función security definer (ver ctx_rol en 0004). El nombre empieza con
-- "r…" para correr antes de zz_resoluciones_encadenar: nada que se rechace llega a la cadena.
create function utoh.resoluciones_validar_autoria() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_usuario uuid := utoh.ctx_usuario();
  v_nombre text;
begin
  if utoh.ctx_rol() is not distinct from 'sistema' then
    return new;
  end if;
  -- pg_has_role da true a cualquier superusuario: se descarta aparte.
  if not pg_has_role(session_user, 'utoh_app', 'USAGE')
     or coalesce((select r.rolsuper from pg_catalog.pg_roles r where r.rolname = session_user), false) then
    return new;
  end if;
  if new.importada is distinct from false or new.fecha_original is not null then
    raise exception 'Solo la importación por consola agrega resoluciones históricas'
      using errcode = 'insufficient_privilege';
  end if;
  if new.contrato_firma is distinct from 2 then
    raise exception 'Las resoluciones nuevas se firman con el contrato 2'
      using errcode = 'insufficient_privilege';
  end if;
  select u.usuario::text into v_nombre from utoh.usuarios u where u.id = v_usuario;
  if v_usuario is null or v_nombre is null
     or new.usuario_id is distinct from v_usuario or new.usuario_nombre is distinct from v_nombre then
    raise exception 'La resolución debe ir a nombre del usuario que firma'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

revoke all on function utoh.resoluciones_validar_autoria() from public;

create trigger resoluciones_autoria before insert on utoh.resoluciones
  for each row execute function utoh.resoluciones_validar_autoria();

-- ─── Política: la misma regla en la seguridad por fila ──────────────────────────────────────
-- Respaldo del disparador para lo que se puede decir sin leer otra tabla. El nombre lo exige el
-- disparador (necesita leer usuarios).
drop policy resoluciones_alta on utoh.resoluciones;
create policy resoluciones_alta on utoh.resoluciones for insert to utoh_app
  with check ((select utoh.ctx_rol()) = 'sistema'
         or ((select utoh.ctx_rol()) = 'jefe' and usuario_id = (select utoh.ctx_usuario())
             and importada = false and fecha_original is null and contrato_firma = 2));
