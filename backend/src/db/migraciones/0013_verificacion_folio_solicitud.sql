-- El comprobante público también lleva el folio de la solicitud: es el folio que cubre la firma
-- (resoluciones.folio), distinto del folio UTOH que muestra el comprobante. Así la página de
-- verificación compara lo firmado con lo vigente. Mismo cuerpo y mismos permisos que en 0011,
-- con una columna más (cambia el tipo de retorno, por eso se vuelve a crear la función).
drop function utoh.verificar_resolucion(text);

create function utoh.verificar_resolucion(p_codigo text)
returns table (
  codigo_corto text, contrato_firma smallint, importada boolean, tipo_objeto text, objeto_id uuid, folio text,
  decision text, motivo text, usuario text, empresa_id uuid, apartado text, id_llave text,
  creada_en timestamptz, fecha_original timestamptz, hash_anterior bytea, firma bytea,
  c_folio text, c_folio_solicitud text, c_empresa text, c_apartado text, c_sustancia text, c_fraccion text,
  c_cantidad double precision, c_tco2 double precision, c_fecha_orden text, c_anio_fiscal integer,
  c_descripcion text, c_estado text
)
language sql
stable
security definer
set search_path = utoh, pg_temp
as $$
  select r.codigo_corto, r.contrato_firma, r.importada, r.tipo_objeto, r.objeto_id, r.folio,
    r.decision, r.motivo, coalesce(r.usuario_nombre, u.usuario::text), r.empresa_id, r.apartado, r.id_llave,
    r.creada_en, r.fecha_original, r.hash_anterior, r.firma,
    i.folio_utoh, i.folio_solicitud, e.nombre, i.apartado, s.nombre, i.fraccion, i.cantidad::double precision,
    i.tco2::double precision, i.fecha_orden::text, i.anio_fiscal, i.descripcion, i.estado
  from utoh.resoluciones r
  left join utoh.usuarios u on u.id = r.usuario_id
  left join utoh.importaciones i on r.tipo_objeto = 'importacion' and i.id = r.objeto_id
  left join utoh.empresas e on e.id = i.empresa_id
  left join utoh.sustancias s on s.id = i.sustancia_id
  where r.codigo_corto = p_codigo
$$;

revoke all on function utoh.verificar_resolucion(text) from public;
grant execute on function utoh.verificar_resolucion(text) to utoh_app;
