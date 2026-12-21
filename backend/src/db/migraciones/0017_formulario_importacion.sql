-- Formulario oficial de solicitud de importación.
--
-- formulario guarda el objeto del contrato (sustancia, envases, proveedor, transporte e ingreso) sin los
-- datos personales: el nombre y el DNI de la persona autorizada van aparte, cifrados por la API con
-- AES-256-GCM (igual que los datos de la empresa). Las tres columnas quedan nulas en las importaciones
-- anteriores al formulario y en las de un respaldo que no lo trae; no puede haber una sin las otras.
--
-- La restricción impide por error guardar los datos personales en claro dentro del jsonb.
alter table utoh.importaciones
  add column formulario jsonb,
  add column persona_autorizada_cifrado text,
  add column dni_autorizada_cifrado text,
  add constraint importaciones_formulario_completo check (
    num_nonnulls(formulario, persona_autorizada_cifrado, dni_autorizada_cifrado) in (0, 3)),
  add constraint importaciones_formulario_forma check (
    formulario is null
    or (jsonb_typeof(formulario) = 'object'
        and not jsonb_exists_any(formulario, array['personaAutorizada', 'dniAutorizada'])
        and octet_length(formulario::text) <= 32768)),
  add constraint importaciones_persona_cifrada check (
    persona_autorizada_cifrado is null
    or (persona_autorizada_cifrado like 'v1.%' and char_length(persona_autorizada_cifrado) <= 2000)),
  add constraint importaciones_dni_cifrado check (
    dni_autorizada_cifrado is null
    or (dni_autorizada_cifrado like 'v1.%' and char_length(dni_autorizada_cifrado) <= 500));

comment on column utoh.importaciones.formulario is 'Formulario oficial sin datos personales; nulo en las solicitudes anteriores al formulario.';
comment on column utoh.importaciones.persona_autorizada_cifrado is 'Nombre de la persona autorizada, cifrado por la API.';
comment on column utoh.importaciones.dni_autorizada_cifrado is 'DNI de la persona autorizada, cifrado por la API.';

-- Igual que en 0002, más las tres columnas del formulario: nada de lo solicitado cambia después del alta.
create or replace function utoh.validar_cambio_importacion() returns trigger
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
     or new.formulario is distinct from old.formulario
     or new.persona_autorizada_cifrado is distinct from old.persona_autorizada_cifrado
     or new.dni_autorizada_cifrado is distinct from old.dni_autorizada_cifrado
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
