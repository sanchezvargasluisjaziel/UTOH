-- Documentos de una solicitud de importación (factura, ficha, poder…).
--
-- El archivo se guarda en la base, cifrado por la API (AES-256-GCM: 1 byte de versión, 12 de IV, 16 de
-- etiqueta y los datos), con el SHA-256 del archivo original. Las reglas se aplican aquí aunque la API se
-- equivoque: solo la empresa dueña agrega, solo a una solicitud pendiente, 5 MB por archivo y 10 por
-- solicitud. Un documento no se cambia ni se borra.
create table utoh.adjuntos (
  id uuid primary key,
  importacion_id uuid not null references utoh.importaciones (id),
  tipo text not null,
  nombre text not null,
  mime text not null,
  tamano integer not null,
  sha256 bytea not null,
  contenido_cifrado bytea not null,
  subido_por uuid not null references utoh.usuarios (id),
  creado_en timestamptz not null default now(),
  constraint adjuntos_tipo_valido check (tipo in ('factura', 'ficha', 'taller', 'contrato', 'poder', 'otro')),
  -- Sin rutas ni caracteres de control: el nombre viaja en un encabezado al descargar.
  constraint adjuntos_nombre_valido check (char_length(nombre) between 1 and 150 and nombre !~ '[[:cntrl:]/\\]'),
  constraint adjuntos_mime_valido check (mime in ('application/pdf', 'image/jpeg', 'image/png')),
  constraint adjuntos_tamano_rango check (tamano between 1 and 5242880),
  constraint adjuntos_sha256_largo check (octet_length(sha256) = 32),
  constraint adjuntos_contenido_largo check (octet_length(contenido_cifrado) = tamano + 29)
);
-- Lo cifrado no se comprime: se guarda fuera de la fila sin intentarlo.
alter table utoh.adjuntos alter column contenido_cifrado set storage external;
create index adjuntos_importacion_idx on utoh.adjuntos (importacion_id, creado_en, id);

-- ─── Alta ───────────────────────────────────────────────────────────────────────────────────
-- Bloquea la importación (for update): dos subidas simultáneas se forman y la segunda cuenta a la
-- primera, y una resolución en curso termina antes de decidir si sigue pendiente. Security definer para
-- poder bloquear y contar. Los disparadores BEFORE corren antes que la política de inserción, así que lo
-- primero es comprobar que la solicitud es de la empresa del contexto: nadie puede retener ni sondear
-- la de otra.
create function utoh.validar_adjunto_alta() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_estado text;
begin
  if utoh.ctx_rol() is distinct from 'empresa' or not exists (
    select 1 from utoh.importaciones i where i.id = new.importacion_id and i.empresa_id = utoh.ctx_empresa()) then
    raise exception 'Solo la empresa de la solicitud puede agregar documentos'
      using errcode = 'insufficient_privilege';
  end if;
  select i.estado into v_estado from utoh.importaciones i where i.id = new.importacion_id for update;
  if v_estado is distinct from 'pendiente' then
    raise exception 'Solo se pueden agregar documentos a una solicitud pendiente'
      using errcode = 'check_violation', constraint = 'adjuntos_solo_pendiente';
  end if;
  if (select count(*) from utoh.adjuntos a where a.importacion_id = new.importacion_id) >= 10 then
    raise exception 'La solicitud ya tiene 10 documentos'
      using errcode = 'check_violation', constraint = 'adjuntos_maximo';
  end if;
  -- La hora de la escritura y no la de la transacción: conserva el orden de subida.
  new.creado_en := clock_timestamp();
  return new;
end $$;
create trigger adjuntos_alta before insert on utoh.adjuntos
  for each row execute function utoh.validar_adjunto_alta();

-- Solo se agregan (la misma función que protege la bitácora, 0003).
create trigger adjuntos_solo_agregar before update or delete on utoh.adjuntos
  for each row execute function utoh.rechazar_cambio_cadena();
create trigger adjuntos_sin_vaciar before truncate on utoh.adjuntos
  for each statement execute function utoh.rechazar_cambio_cadena();

-- ─── Seguridad por fila ─────────────────────────────────────────────────────────────────────
alter table utoh.adjuntos enable row level security;
alter table utoh.adjuntos force row level security;
create policy adjuntos_dueno on utoh.adjuntos for all to utoh_dueno using (true) with check (true);
-- Los datos del documento los ve quien ve la importación: la subconsulta pasa por importaciones_ver.
create policy adjuntos_ver on utoh.adjuntos for select to utoh_app, utoh_lectura
  using (exists (select 1 from utoh.importaciones i where i.id = adjuntos.importacion_id));
create policy adjuntos_alta on utoh.adjuntos for insert to utoh_app
  with check ((select utoh.ctx_rol()) = 'empresa'
         and subido_por = (select utoh.ctx_usuario())
         and exists (select 1 from utoh.importaciones i
                      where i.id = adjuntos.importacion_id and i.empresa_id = (select utoh.ctx_empresa())));

-- ─── Contenido ──────────────────────────────────────────────────────────────────────────────
-- El contenido no se puede leer con un select: ningún rol tiene permiso sobre esa columna. Solo sale por
-- esta función y solo para quien ve los datos sensibles de la empresa: el jefe y la propia empresa.
create function utoh.leer_adjunto(p_importacion uuid, p_adjunto uuid)
returns table (nombre text, mime text, sha256 bytea, contenido_cifrado bytea)
language sql stable security definer
set search_path = utoh, pg_temp
as $$
  select a.nombre, a.mime, a.sha256, a.contenido_cifrado
    from utoh.adjuntos a join utoh.importaciones i on i.id = a.importacion_id
   where a.id = p_adjunto and a.importacion_id = p_importacion
     and (utoh.ctx_rol() = 'jefe' or (utoh.ctx_rol() = 'empresa' and i.empresa_id = utoh.ctx_empresa()))
$$;

revoke all on function utoh.validar_adjunto_alta(), utoh.leer_adjunto(uuid, uuid) from public;
grant execute on function utoh.leer_adjunto(uuid, uuid) to utoh_app;
grant insert (id, importacion_id, tipo, nombre, mime, tamano, sha256, contenido_cifrado, subido_por) on utoh.adjuntos to utoh_app;
grant select (id, importacion_id, tipo, nombre, mime, tamano, subido_por, creado_en) on utoh.adjuntos to utoh_app, utoh_lectura;
