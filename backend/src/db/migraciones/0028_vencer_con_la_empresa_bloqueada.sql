-- Vencer una solicitud mientras el jefe rechaza la otra de la misma empresa: cada transacción veía pendiente
-- la de la otra y ninguna recalculaba, así que la empresa se quedaba 'pendiente' sin solicitudes. Ahora se
-- bloquea la empresa antes de mirar sus solicitudes, como hace la API al resolver (solicitud y después
-- empresa): la segunda espera y ve lo que confirmó la primera. En orden de id, para que dos vencimientos
-- simultáneos no se esperen entre sí. Lo demás es igual que en 0008.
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
    select distinct (f ->> 'empresa_id')::uuid from jsonb_array_elements(v_filas) as f order by 1
  loop
    perform 1 from utoh.empresas e where e.id = v_empresa for no key update;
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
