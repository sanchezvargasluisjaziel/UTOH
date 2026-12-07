-- Usuario con el que entrará quien acaba de registrar una empresa. Al reutilizar una empresa
-- sin_registro, registrar_empresa conserva su usuario anterior e ignora el que se le pasó, así que
-- la API no puede saber con cuál quedó (la seguridad por fila le oculta la tabla). Solo responde en
-- la misma transacción que acaba de crear la solicitud de esa empresa (creada_en = now()): un id
-- cualquiera no sirve para averiguar el usuario de una empresa existente.
create function utoh.registro_usuario(p_empresa uuid) returns text
language plpgsql
stable
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_usuario text;
begin
  select u.usuario::text into v_usuario
    from utoh.usuarios u
   where u.rol = 'empresa' and u.empresa_id = p_empresa
     and exists (select 1 from utoh.solicitudes_registro s
                  where s.empresa_id = p_empresa and s.creada_en = now());
  return v_usuario;
end $$;

revoke all on function utoh.registro_usuario(uuid) from public;
grant execute on function utoh.registro_usuario(uuid) to utoh_app;
