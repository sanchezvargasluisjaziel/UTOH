-- La cantidad de una importación admite 5 decimales de tonelada (10 g).
--
-- El formulario oficial calcula la cantidad con los envases (cantidad × peso neto en kg): 25 cilindros de
-- 13.62 kg son 0.3405 TM, que con 2 decimales se guardaban como 0.34. La cuota asignada sigue con 2
-- decimales; lo que cambia es que ninguna suma o resta de toneladas redondea a 2.
--
-- El TCO2eq se guarda y se compara exacto (cantidad × PCG) y se redondea a 2 decimales solo al mostrarlo.
-- Con el redondeo por importación, tres solicitudes que suman justo la cuota se aceptaban y la última ya no
-- se podía aprobar por una centésima.
--
-- Ningún índice, política ni disparador depende del tipo de la columna; las restricciones de cantidad se
-- revisan solas al cambiarlo. Los valores existentes no cambian (se agregan ceros).
alter table utoh.importaciones alter column cantidad type numeric(14, 5);
alter table utoh.importaciones alter column tco2 type numeric;

-- Igual que en 0015, salvo que lo usado, lo pendiente, lo restante y lo disponible en TM van con 5
-- decimales. Los disparadores de cuota (0002) comparan estos valores y no redondean por su cuenta.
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
      coalesce(i.tco2, i.cantidad * (select pcg from utoh.sustancias where id = p_sustancia)) as co2
    from utoh.importaciones i
    where i.apartado = '1' and i.empresa_id = p_empresa and i.sustancia_id = p_sustancia
      and i.anio_fiscal = p_anio and i.id is distinct from p_excluir and i.estado = 'aprobada'
  ), base as (
    select
      c.id as cuota_id,
      c.activo as cuota_activa,
      round(coalesce(c.limite_tm, 0), 2) as lim_tm,
      round(coalesce((select sum(a.cantidad) from aprobadas a), 0), 5) as usado,
      round(coalesce((select sum(i.cantidad) from utoh.importaciones i
        where i.apartado = '1' and i.empresa_id = p_empresa and i.sustancia_id = p_sustancia
          and i.anio_fiscal = p_anio and i.id is distinct from p_excluir and i.estado = 'pendiente'), 0), 5) as pendiente,
      (select count(a.tco2) from aprobadas a) as con_tco2,
      (select bool_and(a.co2 is not null) from aprobadas a) as todas_con_co2,
      (select sum(a.co2) from aprobadas a) as suma_co2,
      s.pcg,
      case
        when c.id is null then null
        when c.limite_tco2 is not null then c.limite_tco2
        when s.pcg is not null then c.limite_tm * s.pcg
      end as lim_co2
    from (select 1) uno
    left join utoh.cuotas c on c.empresa_id = p_empresa and c.sustancia_id = p_sustancia and c.anio = p_anio
    left join utoh.sustancias s on s.id = p_sustancia
  ), calc as (
    select b.*,
      case
        when b.con_tco2 = 0 then case when b.pcg is not null then b.usado * b.pcg end
        when b.todas_con_co2 then b.suma_co2
      end as usado_co2,
      case when b.pcg is not null then b.pendiente * b.pcg end as pendiente_co2
    from base b
  )
  select
    k.cuota_id, k.cuota_activa,
    k.lim_tm, k.usado, k.pendiente,
    round(k.lim_tm - k.usado, 5),
    round(k.lim_tm - k.usado - k.pendiente, 5),
    k.lim_co2, k.usado_co2, k.pendiente_co2,
    case when k.lim_co2 is null or k.usado_co2 is null then null else k.lim_co2 - k.usado_co2 end,
    case when k.lim_co2 is null or k.usado_co2 is null or k.pendiente_co2 is null then null
         else k.lim_co2 - k.usado_co2 - k.pendiente_co2 end
  from calc k
$$;

grant execute on function utoh.saldo_cuota(uuid, uuid, int, uuid) to utoh_app, utoh_lectura;
