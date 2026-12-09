-- Contrato de firma v2: la resolución guarda quién firmó (nombre al momento de firmar) y el contrato con
-- el que se firmó, y admite filas importadas de un sistema anterior que no llevan firma propia.
--
-- Las filas que ya existen siguen siendo válidas: contrato_firma = 1 y usuario_nombre nulo (el contrato 1
-- firmó siete campos con el usuario tal como estaba en usuarios.usuario). Su contenido canónico es el de
-- la versión 1 y no se toca; las filas nuevas llevan la versión canónica 2, que suma las columnas nuevas.

alter table utoh.resoluciones
  add column usuario_nombre text,
  add column contrato_firma smallint not null default 1,
  add column importada boolean not null default false,
  add column fecha_original timestamptz,
  alter column firma drop not null,
  alter column id_llave drop not null,
  alter column confirmado_mfa_en drop not null,
  alter column usuario_id drop not null,
  add constraint resoluciones_contrato_firma_valido check (contrato_firma in (1, 2)),
  -- Solo una fila importada puede carecer de firma, llave, confirmación y usuario.
  add constraint resoluciones_firmada_o_importada check (importada
    or (firma is not null and id_llave is not null and confirmado_mfa_en is not null and usuario_id is not null)),
  add constraint resoluciones_importada_completa check (not importada
    or (firma is null and fecha_original is not null and usuario_nombre is not null)),
  -- El contrato 2 siempre guarda quién firmó; solo el contrato 1 lo toma de usuarios.
  add constraint resoluciones_contrato_2_con_nombre check (contrato_firma = 1 or usuario_nombre is not null);

-- La lectura de la última resolución de cada objeto (listas de importaciones y solicitudes).
create index resoluciones_objeto_n on utoh.resoluciones (tipo_objeto, objeto_id, n desc);

-- Contenido canónico: se repiten las ramas existentes sin cambios y se agrega la versión 2 de
-- resoluciones (la 1 más usuario_nombre, contrato_firma, importada y fecha_original).
create or replace function utoh.contenido_canonico(p_tabla text, p_fila anyelement) returns jsonb
language plpgsql stable
set search_path = utoh, pg_temp
set timezone = 'UTC'
set bytea_output = 'hex'
as $$
declare
  f jsonb := to_jsonb(p_fila);
  v_version int := (f ->> 'version_canonica')::int;
begin
  if p_tabla = 'bitacora' and v_version = 1 then
    return jsonb_build_object('v', 1,
      'id', f -> 'id', 'creada_en', f -> 'creada_en', 'usuario_id', f -> 'usuario_id',
      'usuario_etiqueta', f -> 'usuario_etiqueta', 'empresa_id', f -> 'empresa_id', 'apartado', f -> 'apartado',
      'tipo', f -> 'tipo', 'accion', f -> 'accion', 'detalle', f -> 'detalle',
      'id_peticion', f -> 'id_peticion', 'ip_hmac', f -> 'ip_hmac');
  elsif p_tabla = 'resoluciones' and v_version = 1 then
    return jsonb_build_object('v', 1,
      'id', f -> 'id', 'tipo_objeto', f -> 'tipo_objeto', 'objeto_id', f -> 'objeto_id', 'folio', f -> 'folio',
      'decision', f -> 'decision', 'motivo', f -> 'motivo', 'usuario_id', f -> 'usuario_id',
      'empresa_id', f -> 'empresa_id', 'apartado', f -> 'apartado', 'creada_en', f -> 'creada_en',
      'firma', f -> 'firma', 'id_llave', f -> 'id_llave', 'codigo_corto', f -> 'codigo_corto',
      'confirmado_mfa_en', f -> 'confirmado_mfa_en');
  elsif p_tabla = 'resoluciones' and v_version = 2 then
    return jsonb_build_object('v', 2,
      'id', f -> 'id', 'tipo_objeto', f -> 'tipo_objeto', 'objeto_id', f -> 'objeto_id', 'folio', f -> 'folio',
      'decision', f -> 'decision', 'motivo', f -> 'motivo', 'usuario_id', f -> 'usuario_id',
      'empresa_id', f -> 'empresa_id', 'apartado', f -> 'apartado', 'creada_en', f -> 'creada_en',
      'firma', f -> 'firma', 'id_llave', f -> 'id_llave', 'codigo_corto', f -> 'codigo_corto',
      'confirmado_mfa_en', f -> 'confirmado_mfa_en',
      'usuario_nombre', f -> 'usuario_nombre', 'contrato_firma', f -> 'contrato_firma',
      'importada', f -> 'importada', 'fecha_original', f -> 'fecha_original');
  elsif p_tabla = 'bajas' and v_version = 1 then
    return jsonb_build_object('v', 1,
      'id', f -> 'id', 'tipo_objeto', f -> 'tipo_objeto', 'objeto_id', f -> 'objeto_id', 'accion', f -> 'accion',
      'motivo', f -> 'motivo', 'usuario_id', f -> 'usuario_id', 'empresa_id', f -> 'empresa_id',
      'apartado', f -> 'apartado', 'creada_en', f -> 'creada_en');
  end if;
  return null;
end $$;

-- Igual que en 0003, salvo la versión canónica: resoluciones usa la 2 y las otras dos tablas la 1.
create or replace function utoh.encadenar() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_n bigint;
  v_hash bytea;
  v_contenido jsonb;
begin
  if tg_table_schema <> 'utoh' or tg_table_name not in ('bitacora', 'resoluciones', 'bajas') then
    raise exception 'encadenar solo se usa en utoh.bitacora, utoh.resoluciones y utoh.bajas, no en %.%', tg_table_schema, tg_table_name
      using errcode = 'object_not_in_prerequisite_state';
  end if;

  select c.n, c.hash into v_n, v_hash from utoh.cadena_cabeza c where c.tabla = tg_table_name for update;
  if not found then
    raise exception 'La cadena de % no tiene cabeza', tg_table_name
      using errcode = 'object_not_in_prerequisite_state';
  end if;

  if new.hash_anterior is not null and new.hash_anterior <> v_hash then
    raise exception 'El hash_anterior enviado no coincide con el último de la cadena de %', tg_table_name
      using errcode = 'check_violation';
  end if;

  new.hash_anterior := v_hash;
  new.n := v_n + 1;
  new.creada_en := now(); -- la hora la pone el servidor
  new.version_canonica := case when tg_table_name = 'resoluciones' then 2 else 1 end; -- versión vigente de contenido_canonico
  v_contenido := utoh.contenido_canonico(tg_table_name, new);
  if v_contenido is null then
    raise exception 'No hay contenido canónico para % versión %', tg_table_name, new.version_canonica
      using errcode = 'object_not_in_prerequisite_state';
  end if;
  new.hash := sha256(v_hash || convert_to(v_contenido::text, 'UTF8'));

  update utoh.cadena_cabeza set n = new.n, hash = new.hash where tabla = tg_table_name;
  return new;
end $$;

-- Datos públicos de un comprobante por su código corto (la página de verificación no tiene sesión).
-- Security definer: lee resoluciones, usuarios, empresas e importaciones saltándose la seguridad por
-- fila, pero solo devuelve lo que el comprobante muestra (nada de RTN, correo, representante,
-- teléfono, dirección ni identificadores de usuario). La fila del contrato 1 no guarda el nombre de
-- quien firmó: se toma el usuario de hoy. Sin fila, no devuelve nada.
create function utoh.verificar_resolucion(p_codigo text)
returns table (
  codigo_corto text, contrato_firma smallint, importada boolean, tipo_objeto text, objeto_id uuid, folio text,
  decision text, motivo text, usuario text, empresa_id uuid, apartado text, id_llave text,
  creada_en timestamptz, fecha_original timestamptz, hash_anterior bytea, firma bytea,
  c_folio text, c_empresa text, c_apartado text, c_sustancia text, c_fraccion text, c_cantidad double precision,
  c_tco2 double precision, c_fecha_orden text, c_anio_fiscal integer, c_descripcion text, c_estado text
)
language sql
stable
security definer
set search_path = utoh, pg_temp
as $$
  select r.codigo_corto, r.contrato_firma, r.importada, r.tipo_objeto, r.objeto_id, r.folio,
    r.decision, r.motivo, coalesce(r.usuario_nombre, u.usuario::text), r.empresa_id, r.apartado, r.id_llave,
    r.creada_en, r.fecha_original, r.hash_anterior, r.firma,
    i.folio_utoh, e.nombre, i.apartado, s.nombre, i.fraccion, i.cantidad::double precision,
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
