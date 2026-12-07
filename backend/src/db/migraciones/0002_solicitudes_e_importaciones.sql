-- Solicitudes de registro, importaciones y saldo de cuota.

create table utoh.solicitudes_registro (
  id uuid primary key default gen_random_uuid(),
  folio text not null,
  empresa_id uuid not null references utoh.empresas (id),
  apartado text not null,
  estado text not null default 'pendiente',
  creada_en timestamptz not null default now(),
  vence_en timestamptz not null default (now() + interval '5 days'),
  resuelta_en timestamptz,
  resuelta_por uuid references utoh.usuarios (id),
  motivo text,
  constraint solicitudes_registro_folio_unico unique (folio),
  constraint solicitudes_registro_folio_formato check (folio ~ '^SOL-REG-\d{4}-\d{6}$'),
  constraint solicitudes_registro_apartado_valido check (apartado in ('1', '2', '3')),
  constraint solicitudes_registro_estado_valido check (estado in ('pendiente', 'aprobada', 'rechazada', 'vencida', 'cancelada')),
  constraint solicitudes_registro_vence_posterior check (vence_en > creada_en),
  constraint solicitudes_registro_resolucion_completa check ((estado = 'pendiente') = (resuelta_en is null)),
  constraint solicitudes_registro_motivo_largo check (motivo is null or char_length(motivo) <= 500)
);
create unique index solicitudes_registro_activa_unica on utoh.solicitudes_registro (empresa_id, apartado)
  where estado in ('pendiente', 'aprobada');

create table utoh.importaciones (
  id uuid primary key default gen_random_uuid(),
  folio_solicitud text not null,
  folio_utoh text,
  codigo_autorizacion text,
  empresa_id uuid not null references utoh.empresas (id),
  apartado text not null,
  sustancia_id uuid not null references utoh.sustancias (id),
  fraccion text not null,
  cantidad numeric(14,2) not null,
  fecha_orden date not null,
  fecha_llegada date,
  anio_fiscal int generated always as (utoh.anio_fiscal(fecha_orden)) stored,
  descripcion text,
  estado_equipo text,
  tipo_articulo text,
  marca text,
  origen text,
  gas_sustancia_id uuid references utoh.sustancias (id),
  gas_texto text,
  carga_gas_kg numeric,
  pcg_aplicado numeric,
  tco2 numeric(14,2),
  vigencia date,
  estado text not null default 'pendiente',
  creada_en timestamptz not null default now(),
  resuelta_en timestamptz,
  resuelta_por uuid references utoh.usuarios (id),
  anulada_en timestamptz,
  anulada_por uuid references utoh.usuarios (id),
  motivo_anulacion text,
  constraint importaciones_folio_solicitud_unico unique (folio_solicitud),
  constraint importaciones_folio_utoh_unico unique (folio_utoh),
  constraint importaciones_codigo_unico unique (codigo_autorizacion),
  constraint importaciones_folio_formato check (folio_solicitud ~ '^SOL-IMP-\d{4}-M[123]-\d{6}$'),
  constraint importaciones_folio_apartado check (substring(folio_solicitud from '-M(\d)-') = apartado),
  constraint importaciones_folio_anio check (substring(folio_solicitud from '^SOL-IMP-(\d{4})-')::int = anio_fiscal),
  constraint importaciones_apartado_valido check (apartado in ('1', '2', '3')),
  constraint importaciones_fraccion_formato check (fraccion ~ '^\d{4}\.\d{2}\.\d{2}\.\d{2}$'),
  constraint importaciones_cantidad_rango check (cantidad > 0 and cantidad <= 10000000),
  constraint importaciones_cantidad_entera_apartado_3 check (apartado <> '3' or cantidad = trunc(cantidad)),
  constraint importaciones_llegada_posterior check (fecha_llegada is null or fecha_llegada >= fecha_orden),
  constraint importaciones_descripcion_largo check (descripcion is null or char_length(descripcion) <= 200),
  constraint importaciones_estado_equipo_valido check (estado_equipo is null or estado_equipo in ('nuevo', 'usado')),
  constraint importaciones_tipo_articulo_valido check (tipo_articulo is null or tipo_articulo in ('equipo', 'parte')),
  constraint importaciones_marca_largo check (marca is null or char_length(btrim(marca)) between 1 and 100),
  constraint importaciones_origen_largo check (origen is null or char_length(btrim(origen)) between 1 and 100),
  constraint importaciones_gas_texto_largo check (gas_texto is null or char_length(btrim(gas_texto)) between 1 and 100),
  constraint importaciones_carga_gas_rango check (carga_gas_kg is null or (carga_gas_kg > 0 and carga_gas_kg <= 10000)),
  constraint importaciones_equipo_segun_apartado check (
    (apartado = '3'
      and estado_equipo is not null and tipo_articulo is not null and marca is not null and origen is not null
      and ((gas_sustancia_id is not null) <> (gas_texto is not null)))
    or (apartado <> '3'
      and estado_equipo is null and tipo_articulo is null and marca is null and origen is null
      and gas_sustancia_id is null and gas_texto is null and carga_gas_kg is null)
  ),
  constraint importaciones_estado_valido check (estado in ('pendiente', 'aprobada', 'rechazada', 'cancelada', 'anulada')),
  constraint importaciones_tco2_solo_apartado_1 check (apartado = '1' or (pcg_aplicado is null and tco2 is null)),
  constraint importaciones_pcg_aplicado_positivo check (pcg_aplicado is null or pcg_aplicado > 0),
  constraint importaciones_resolucion_por_estado check (
    case estado
      when 'pendiente' then
        folio_utoh is null and codigo_autorizacion is null and pcg_aplicado is null and tco2 is null and vigencia is null
        and resuelta_en is null and resuelta_por is null
        and anulada_en is null and anulada_por is null and motivo_anulacion is null
      when 'aprobada' then
        folio_utoh is not null and codigo_autorizacion is not null and resuelta_en is not null
        and anulada_en is null and anulada_por is null and motivo_anulacion is null
      when 'anulada' then
        folio_utoh is not null and codigo_autorizacion is not null and resuelta_en is not null
        and anulada_en is not null and anulada_por is not null
        and motivo_anulacion is not null and btrim(motivo_anulacion) <> ''
      else -- rechazada, cancelada
        folio_utoh is null and codigo_autorizacion is null and pcg_aplicado is null and tco2 is null and vigencia is null
        and resuelta_en is not null
        and anulada_en is null and anulada_por is null and motivo_anulacion is null
    end
  )
);
create index importaciones_empresa_idx on utoh.importaciones (empresa_id);
create index importaciones_saldo_idx on utoh.importaciones (empresa_id, sustancia_id, anio_fiscal)
  where apartado = '1';

-- Alta: nace pendiente y las sustancias deben ser coherentes con el apartado.
create function utoh.validar_importacion_alta() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
begin
  if new.estado <> 'pendiente' then
    raise exception 'Una importación nace pendiente y se resuelve después'
      using errcode = 'check_violation';
  end if;
  if (select apartado from utoh.sustancias where id = new.sustancia_id for share) is distinct from new.apartado then
    raise exception 'El apartado de la importación debe ser el mismo que el de la sustancia'
      using errcode = 'check_violation';
  end if;
  if new.gas_sustancia_id is not null
     and (select apartado from utoh.sustancias where id = new.gas_sustancia_id for share) not in ('1', '2') then
    raise exception 'El gas del equipo debe ser una sustancia del apartado 1 o 2'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger importaciones_alta_validar before insert on utoh.importaciones
  for each row execute function utoh.validar_importacion_alta();

-- Art. 70: un equipo o parte usado no puede traer un gas sujeto a cuota.
create function utoh.validar_equipo_usado() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
declare
  v_nombre text;
begin
  if new.estado_equipo = 'usado' and new.gas_sustancia_id is not null then
    select nombre into v_nombre from utoh.sustancias where id = new.gas_sustancia_id and apartado = '1';
    if found then
      raise exception 'No se puede solicitar un equipo o parte usado con %, un gas sujeto a cuota. Art. 70 del Acuerdo 006-2012 y la prohibición de importar equipos usados con gases sujetos a cuota.', v_nombre
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
create trigger importaciones_art70 before insert on utoh.importaciones
  for each row execute function utoh.validar_equipo_usado();

-- Cambios: los datos de la solicitud no cambian y el estado sigue la tabla de transiciones.
create function utoh.validar_cambio_importacion() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
begin
  if new.id is distinct from old.id
     or new.folio_solicitud is distinct from old.folio_solicitud
     or new.empresa_id is distinct from old.empresa_id
     or new.apartado is distinct from old.apartado
     or new.sustancia_id is distinct from old.sustancia_id
     or new.fraccion is distinct from old.fraccion
     or new.cantidad is distinct from old.cantidad
     or new.fecha_orden is distinct from old.fecha_orden
     or new.fecha_llegada is distinct from old.fecha_llegada
     or new.descripcion is distinct from old.descripcion
     or new.estado_equipo is distinct from old.estado_equipo
     or new.tipo_articulo is distinct from old.tipo_articulo
     or new.marca is distinct from old.marca
     or new.origen is distinct from old.origen
     or new.gas_sustancia_id is distinct from old.gas_sustancia_id
     or new.gas_texto is distinct from old.gas_texto
     or new.carga_gas_kg is distinct from old.carga_gas_kg
     or new.creada_en is distinct from old.creada_en then
    raise exception 'Los datos de la solicitud de importación no se pueden modificar'
      using errcode = 'check_violation';
  end if;

  if new.estado is distinct from old.estado then
    if not ((old.estado = 'pendiente' and new.estado in ('aprobada', 'rechazada', 'cancelada'))
            or (old.estado = 'aprobada' and new.estado = 'anulada')) then
      raise exception 'Transición de estado no permitida: de % a %', old.estado, new.estado
        using errcode = 'check_violation';
    end if;
  end if;

  -- Las columnas de resolución solo se fijan en la transición que les corresponde.
  if old.estado = 'pendiente' and new.estado = 'pendiente' then
    null;
  elsif old.estado = 'pendiente' then
    -- La anulación no se llena al resolver.
    if new.anulada_en is not null or new.anulada_por is not null or new.motivo_anulacion is not null then
      raise exception 'Los datos de anulación solo se fijan al anular'
        using errcode = 'check_violation';
    end if;
  else
    -- aprobada → aprobada, aprobada → anulada, anulada → anulada: lo resuelto no cambia.
    if new.resuelta_en is distinct from old.resuelta_en
       or new.resuelta_por is distinct from old.resuelta_por
       or new.pcg_aplicado is distinct from old.pcg_aplicado
       or new.tco2 is distinct from old.tco2
       or new.vigencia is distinct from old.vigencia
       or new.folio_utoh is distinct from old.folio_utoh
       or new.codigo_autorizacion is distinct from old.codigo_autorizacion then
      raise exception 'La resolución de la importación no se puede modificar'
        using errcode = 'check_violation';
    end if;
    if old.estado = 'anulada' and (
         new.anulada_en is distinct from old.anulada_en
         or new.anulada_por is distinct from old.anulada_por
         or new.motivo_anulacion is distinct from old.motivo_anulacion) then
      raise exception 'La anulación de la importación no se puede modificar'
        using errcode = 'check_violation';
    end if;
    if old.estado = 'aprobada' and new.estado = 'aprobada' and (
         new.anulada_en is not null or new.anulada_por is not null or new.motivo_anulacion is not null) then
      raise exception 'Los datos de anulación solo se fijan al anular'
        using errcode = 'check_violation';
    end if;
  end if;

  -- Aprobar en el apartado 1 con una sustancia que tiene PCG exige PCG aplicado y TCO2eq.
  if old.estado = 'pendiente' and new.estado = 'aprobada' and new.apartado = '1'
     and (select pcg from utoh.sustancias where id = new.sustancia_id) is not null
     and (new.pcg_aplicado is null or new.tco2 is null) then
    raise exception 'Aprobar una importación del apartado 1 con PCG exige el PCG aplicado y el TCO2eq'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger importaciones_cambio before update on utoh.importaciones
  for each row execute function utoh.validar_cambio_importacion();

create function utoh.validar_cambio_solicitud_registro() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
begin
  if new.id is distinct from old.id
     or new.folio is distinct from old.folio
     or new.empresa_id is distinct from old.empresa_id
     or new.apartado is distinct from old.apartado
     or new.creada_en is distinct from old.creada_en
     or new.vence_en is distinct from old.vence_en then
    raise exception 'Los datos de la solicitud de registro no se pueden modificar'
      using errcode = 'check_violation';
  end if;
  if old.estado <> 'pendiente' then
    raise exception 'Una solicitud de registro % ya no cambia', old.estado
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger solicitudes_registro_cambio before update on utoh.solicitudes_registro
  for each row execute function utoh.validar_cambio_solicitud_registro();

create function utoh.validar_alta_solicitud_registro() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
begin
  if new.estado <> 'pendiente' then
    raise exception 'Una solicitud de registro nace pendiente y se resuelve después'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger solicitudes_registro_alta before insert on utoh.solicitudes_registro
  for each row execute function utoh.validar_alta_solicitud_registro();

-- Una sustancia con cuotas, asignaciones o importaciones no cambia de apartado.
create or replace function utoh.validar_cambio_apartado() returns trigger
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
  if new.apartado is distinct from old.apartado and (
    exists (select 1 from utoh.importaciones where sustancia_id = old.id or gas_sustancia_id = old.id)
  ) then
    raise exception 'No se puede cambiar el apartado de una sustancia que ya tiene importaciones'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

-- Saldo de cuota (apartado 1), igual que getQuotaBalance de js/core/tco2.js.
create function utoh.saldo_cuota(p_empresa uuid, p_sustancia uuid, p_anio int, p_excluir uuid default null)
returns table (
  cuota_id uuid, cuota_activa boolean,
  limite_tm numeric, usado_tm numeric, pendiente_tm numeric, restante_tm numeric, disponible_tm numeric,
  limite_tco2 numeric, usado_tco2 numeric, pendiente_tco2 numeric, restante_tco2 numeric, disponible_tco2 numeric
)
language sql stable security invoker
set search_path = utoh, pg_temp
as $$
  with base as (
    select
      c.id as cuota_id,
      c.activo as cuota_activa,
      round(coalesce(c.limite_tm, 0), 2) as lim_tm,
      round(coalesce((select sum(i.cantidad) from utoh.importaciones i
        where i.apartado = '1' and i.empresa_id = p_empresa and i.sustancia_id = p_sustancia
          and i.anio_fiscal = p_anio and i.id is distinct from p_excluir and i.estado = 'aprobada'), 0), 2) as usado,
      round(coalesce((select sum(i.cantidad) from utoh.importaciones i
        where i.apartado = '1' and i.empresa_id = p_empresa and i.sustancia_id = p_sustancia
          and i.anio_fiscal = p_anio and i.id is distinct from p_excluir and i.estado = 'pendiente'), 0), 2) as pendiente,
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
      case when b.pcg is not null then round(b.usado * b.pcg, 2) end as usado_co2,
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

-- ─── La base hace cumplir la cuota (spec §2 y §6.2) ─────────────────────────────────────────
-- Aunque la API se equivoque, ninguna escritura deja el apartado 1 por encima de la cuota:
--   al solicitar: lo aprobado más lo pendiente (incluida la solicitud nueva) no rebasa el límite;
--   al aprobar:   lo aprobado (incluida la que se aprueba) no rebasa el límite, sin contar pendientes;
--   al cambiar la cuota: el límite no baja de lo aprobado más lo pendiente.
-- Se usa saldo_cuota tal cual (la misma fórmula y redondeo que getQuotaBalance), en TM y, si se
-- puede calcular, en TCO2eq (cuenta el límite TCO2eq manual cuando es menor que TM × PCG).
-- Sin cuota para esa empresa, sustancia y año fiscal, o con la cuota dada de baja, se rechaza.
--
-- Son disparadores AFTER: miran el estado ya escrito (la fila nueva cuenta en el saldo), corren
-- después de los CHECK y de la seguridad por fila (no sirven para averiguar la cuota de otra
-- empresa: la política rechaza antes) y bloquean primero la fila de la cuota (FOR UPDATE), así que
-- dos solicitudes o aprobaciones simultáneas de la misma cuota se forman y la segunda ve a la
-- primera. Son security definer para ver todas las importaciones de la empresa aunque quien
-- escribe esté limitado por la seguridad por fila; nadie más las ejecuta.
create function utoh.validar_cuota_importacion() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_activa boolean;
  v_saldo record;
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
  if tg_op = 'INSERT' and (v_saldo.disponible_tm < 0 or v_saldo.disponible_tco2 < 0) then
    raise exception 'La solicitud excede la cuota disponible: quedaban % TM (aprobado y pendiente ya descontados)',
      v_saldo.disponible_tm + new.cantidad
      using errcode = 'check_violation';
  end if;
  if tg_op = 'UPDATE' and (v_saldo.restante_tm < 0 or v_saldo.restante_tco2 < 0) then
    raise exception 'Aprobar excede la cuota: quedaban % TM sin contar esta solicitud',
      v_saldo.restante_tm + new.cantidad
      using errcode = 'check_violation';
  end if;
  return null;
end $$;
create trigger importaciones_cuota after insert or update of estado on utoh.importaciones
  for each row execute function utoh.validar_cuota_importacion();

create function utoh.validar_cuota_cambio() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_mueve boolean := (new.empresa_id, new.sustancia_id, new.anio) is distinct from (old.empresa_id, old.sustancia_id, old.anio);
  v_saldo record;
begin
  if v_mueve and exists (
    select 1 from utoh.importaciones i
     where i.apartado = '1' and i.empresa_id = old.empresa_id and i.sustancia_id = old.sustancia_id
       and i.anio_fiscal = old.anio and i.estado in ('pendiente', 'aprobada')) then
    raise exception 'No se puede mover a otra empresa, sustancia o año una cuota que tiene solicitudes pendientes o aprobadas'
      using errcode = 'check_violation';
  end if;

  if v_mueve or new.limite_tm is distinct from old.limite_tm or new.limite_tco2 is distinct from old.limite_tco2 then
    select * into v_saldo from utoh.saldo_cuota(new.empresa_id, new.sustancia_id, new.anio);
    if v_saldo.disponible_tm < 0 or v_saldo.disponible_tco2 < 0 then
      raise exception 'El límite de la cuota no puede quedar por debajo de lo aprobado más lo pendiente (% TM)',
        v_saldo.usado_tm + v_saldo.pendiente_tm
        using errcode = 'check_violation';
    end if;
  end if;
  return null;
end $$;
create trigger cuotas_saldo after update on utoh.cuotas
  for each row execute function utoh.validar_cuota_cambio();

revoke all on function utoh.validar_cuota_importacion(), utoh.validar_cuota_cambio() from public;

grant select, insert, update on utoh.solicitudes_registro, utoh.importaciones to utoh_app;
grant select on utoh.solicitudes_registro, utoh.importaciones to utoh_lectura;
grant execute on function utoh.saldo_cuota(uuid, uuid, int, uuid) to utoh_app, utoh_lectura;
