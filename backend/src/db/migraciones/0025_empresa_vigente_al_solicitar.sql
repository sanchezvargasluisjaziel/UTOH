-- Una solicitud no puede entrar mientras se da de baja a la empresa.
--
-- La API revisa que la empresa esté activa y después inserta. Si la baja se confirma entre una cosa y la
-- otra, la solicitud quedaba pendiente en una empresa dada de baja (la llave foránea solo toma "for key
-- share", que no espera a la baja). Aquí se toma "for share" sobre la empresa: si hay una baja en curso el
-- alta la espera y la ve; si el alta va primero, la baja la espera y la cancela con las demás.
--
-- Security definer porque la empresa no puede bloquear su propia fila (la seguridad por fila se lo pide
-- como un cambio). Solo mira la empresa del contexto: con otra no revisa nada ni dice cómo está, y la
-- rechaza la política de alta. El registro, los vencimientos, las semillas y los respaldos no usan el rol
-- 'empresa' y siguen igual.
create function utoh.validar_empresa_vigente() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_estado text;
begin
  if utoh.ctx_rol() is distinct from 'empresa' or new.empresa_id is distinct from utoh.ctx_empresa() then
    return new;
  end if;
  select e.estado into v_estado from utoh.empresas e where e.id = new.empresa_id for share;
  if v_estado = 'baja' or (tg_table_name = 'importaciones' and v_estado is distinct from 'activa') then
    raise exception 'La empresa no está activa'
      using errcode = 'check_violation', constraint = 'empresa_vigente';
  end if;
  return new;
end $$;
revoke all on function utoh.validar_empresa_vigente() from public;

-- Los disparadores corren por orden alfabético: estos van antes que los demás de alta.
create trigger importaciones_a_empresa_vigente before insert on utoh.importaciones
  for each row execute function utoh.validar_empresa_vigente();
create trigger solicitudes_registro_a_empresa_vigente before insert on utoh.solicitudes_registro
  for each row execute function utoh.validar_empresa_vigente();
