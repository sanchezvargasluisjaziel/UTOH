-- Lo aprobado en el sistema anterior entra con su TCO2eq histórico, aunque el PCG de hoy dé un límite
-- automático menor: ya se había autorizado. El límite en toneladas se sigue exigiendo. La excepción es solo
-- para la importación de un respaldo (contexto 'sistema'); una pendiente importada que después aprueba el
-- jefe pasa por las dos revisiones. Lo demás es igual que en 0002.
create or replace function utoh.validar_cuota_importacion() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_activa boolean;
  v_saldo record;
  v_historica boolean := new.importada and utoh.ctx_rol() is not distinct from 'sistema';
begin
  if new.apartado <> '1' then
    return null;
  end if;
  if tg_op = 'UPDATE' and not (old.estado = 'pendiente' and new.estado = 'aprobada') then
    return null; -- rechazar, cancelar o anular solo liberan cuota
  end if;

  select c.activo into v_activa from utoh.cuotas c
   where c.empresa_id = new.empresa_id and c.sustancia_id = new.sustancia_id and c.anio = new.anio_fiscal
   for update;
  if not found or not v_activa then
    raise exception 'La empresa no tiene cuota vigente de esa sustancia para el año fiscal %', new.anio_fiscal
      using errcode = 'check_violation';
  end if;

  select * into v_saldo from utoh.saldo_cuota(new.empresa_id, new.sustancia_id, new.anio_fiscal);
  if tg_op = 'INSERT' and (v_saldo.disponible_tm < 0 or (v_saldo.disponible_tco2 < 0 and not v_historica)) then
    raise exception 'La solicitud excede la cuota disponible: quedaban % TM (aprobado y pendiente ya descontados)',
      v_saldo.disponible_tm + new.cantidad
      using errcode = 'check_violation';
  end if;
  if tg_op = 'UPDATE' and (v_saldo.restante_tm < 0 or (v_saldo.restante_tco2 < 0 and not v_historica)) then
    raise exception 'Aprobar excede la cuota: quedaban % TM sin contar esta solicitud',
      v_saldo.restante_tm + new.cantidad
      using errcode = 'check_violation';
  end if;
  return null;
end $$;
