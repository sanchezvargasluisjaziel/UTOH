-- El saldo de cuota cuenta cada importación aprobada con el tCO2 que guardó al aprobarse.
--
-- Decisión 2.8 (opción A): lo que se aprobó y se firmó es lo que cuenta. Hasta 0014, saldo_cuota
-- calculaba el tCO2 usado como TM aprobadas × PCG vigente de la sustancia, así que corregir el PCG
-- movía el saldo de una empresa sin que importara nada. Ahora:
--   aprobadas: suma de importaciones.tco2, el que fijó la API al aprobar (cantidad × PCG de ese día).
--              Una aprobada sin tCO2 guardado (la sustancia no tenía PCG al aprobarse) cuenta con el
--              PCG vigente; si tampoco lo hay, el usado en tCO2 queda null como antes. Si ninguna
--              aprobada guardó tCO2 se usa la fórmula anterior (TM aprobadas × PCG vigente).
--   pendientes: no guardan tCO2 (la restricción importaciones_resolucion_por_estado lo exige nulo),
--              así que siguen como TM pendientes × PCG vigente: el valor que se valida al solicitar
--              y al aprobar.
-- Es el mismo criterio que getQuotaBalance de js/core/tco2.js (sumCO2 y calcImpCO2), redondeo incluido.
-- El límite en tCO2 sigue siendo el manual o límite TM × PCG vigente.
--
-- Misma firma, mismas columnas, security invoker, stable y search_path que en 0002; los permisos de
-- ejecución se conservan con create or replace y se vuelven a dar por claridad.
create or replace function utoh.saldo_cuota(p_empresa uuid, p_sustancia uuid, p_anio int, p_excluir uuid default null)
returns table (
  cuota_id uuid, cuota_activa boolean,
  limite_tm numeric, usado_tm numeric, pendiente_tm numeric, restante_tm numeric, disponible_tm numeric,
  limite_tco2 numeric, usado_tco2 numeric, pendiente_tco2 numeric, restante_tco2 numeric, disponible_tco2 numeric
)
language sql stable security invoker
set search_path = utoh, pg_temp
as $$
  with aprobadas as (
    select i.cantidad, i.tco2,
      coalesce(i.tco2, round(i.cantidad * (select pcg from utoh.sustancias where id = p_sustancia), 2)) as co2
    from utoh.importaciones i
    where i.apartado = '1' and i.empresa_id = p_empresa and i.sustancia_id = p_sustancia
      and i.anio_fiscal = p_anio and i.id is distinct from p_excluir and i.estado = 'aprobada'
  ), base as (
    select
      c.id as cuota_id,
      c.activo as cuota_activa,
      round(coalesce(c.limite_tm, 0), 2) as lim_tm,
      round(coalesce((select sum(a.cantidad) from aprobadas a), 0), 2) as usado,
      round(coalesce((select sum(i.cantidad) from utoh.importaciones i
        where i.apartado = '1' and i.empresa_id = p_empresa and i.sustancia_id = p_sustancia
          and i.anio_fiscal = p_anio and i.id is distinct from p_excluir and i.estado = 'pendiente'), 0), 2) as pendiente,
      (select count(a.tco2) from aprobadas a) as con_tco2,
      (select bool_and(a.co2 is not null) from aprobadas a) as todas_con_co2,
      (select sum(a.co2) from aprobadas a) as suma_co2,
      s.pcg,
      case
        when c.id is null then null
        when c.limite_tco2 is not null then c.limite_tco2
        when s.pcg is not null then round(c.limite_tm * s.pcg, 2)
      end as lim_co2
    from (select 1) uno
    left join utoh.cuotas c on c.empresa_id = p_empresa and c.sustancia_id = p_sustancia and c.anio = p_anio
    left join utoh.sustancias s on s.id = p_sustancia
  ), calc as (
    select b.*,
      case
        when b.con_tco2 = 0 then case when b.pcg is not null then round(b.usado * b.pcg, 2) end
        when b.todas_con_co2 then round(b.suma_co2, 2)
      end as usado_co2,
      case when b.pcg is not null then round(b.pendiente * b.pcg, 2) end as pendiente_co2
    from base b
  )
  select
    k.cuota_id, k.cuota_activa,
    k.lim_tm, k.usado, k.pendiente,
    round(k.lim_tm - k.usado, 2),
    round(k.lim_tm - k.usado - k.pendiente, 2),
    k.lim_co2, k.usado_co2, k.pendiente_co2,
    case when k.lim_co2 is null or k.usado_co2 is null then null else round(k.lim_co2 - k.usado_co2, 2) end,
    case when k.lim_co2 is null or k.usado_co2 is null or k.pendiente_co2 is null then null
         else round(k.lim_co2 - k.usado_co2 - k.pendiente_co2, 2) end
  from calc k
$$;

grant execute on function utoh.saldo_cuota(uuid, uuid, int, uuid) to utoh_app, utoh_lectura;
