-- Ajusta dos permisos de utoh_app que dejaban más de lo que la API necesita.

-- ─── bitácora ───────────────────────────────────────────────────────────────────────────────
-- Igual que en 0004, con dos límites más:
--   * un admin solo agrega filas sin apartado si tampoco llevan empresa (sesiones, exportaciones
--     generales): una fila sin apartado con la empresa de otro saldría en el historial de esa empresa;
--   * la empresa solo escribe los tipos que la API le registra (sesion, registro, solicitud,
--     cancelacion), nunca una resolución, una fila de seguridad ni otra a nombre del personal.
-- jefe e ing no cambian. Las funciones security definer (registro, vencimientos) escriben como el
-- dueño y no pasan por esta política.
drop policy bitacora_alta on utoh.bitacora;
create policy bitacora_alta on utoh.bitacora for insert to utoh_app
  with check ((select utoh.ctx_rol()) = 'sistema'
         or (usuario_id is not distinct from (select utoh.ctx_usuario())
             and ((select utoh.ctx_rol()) in ('jefe', 'ing')
                  or ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa())
                      and tipo in ('sesion', 'registro', 'solicitud', 'cancelacion'))
                  or ((select utoh.ctx_apartado_admin()) is not null
                      and (apartado = (select utoh.ctx_apartado_admin())
                           or (apartado is null and empresa_id is null))))));

-- ─── consecutivos ───────────────────────────────────────────────────────────────────────────
-- utoh_app podía escribir la tabla directamente con cualquier contexto: devolver `ultimo` a un
-- valor viejo haría chocar los folios siguientes (unicidad) y frenaría todas las solicitudes. El
-- único camino legítimo es siguiente_numero, que ahora corre como el dueño.
create or replace function utoh.siguiente_numero(clave text) returns bigint
language sql
security definer
set search_path = utoh, pg_temp
as $$
  insert into utoh.consecutivos as c (clave, ultimo) values (clave, 1)
  on conflict (clave) do update set ultimo = c.ultimo + 1
  returning ultimo
$$;
revoke all on function utoh.siguiente_numero(text) from public;
grant execute on function utoh.siguiente_numero(text) to utoh_app;
revoke insert, update on utoh.consecutivos from utoh_app;
