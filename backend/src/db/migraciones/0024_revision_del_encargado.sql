-- Revisión del encargado: un paso previo a la decisión del jefe.
--
-- El administrador de cada apartado (su encargado) revisa las solicitudes de importación y de registro
-- pendientes de SU apartado: les da su aprobación ('recomendada') o las marca 'no_recomendada' con un
-- motivo. No resuelve nada: la solicitud sigue pendiente y solo el jefe la aprueba o la rechaza, con o sin
-- revisión previa. Por eso la revisión vive en su propia tabla y los administradores siguen sin permiso de
-- actualizar las solicitudes.
create table utoh.revisiones (
  id uuid primary key default gen_random_uuid(),
  tipo_objeto text not null,
  objeto_id uuid not null,
  dictamen text not null,
  motivo text,
  usuario_id uuid not null references utoh.usuarios (id),
  -- Los cuatro siguientes los fija el disparador de alta: quien inserta no los elige.
  usuario_nombre text not null,
  empresa_id uuid not null references utoh.empresas (id),
  apartado text not null,
  creada_en timestamptz not null,
  confirmado_mfa_en timestamptz not null,
  constraint revisiones_tipo_objeto_valido check (tipo_objeto in ('registro', 'importacion')),
  constraint revisiones_dictamen_valido check (dictamen in ('recomendada', 'no_recomendada')),
  constraint revisiones_apartado_valido check (apartado in ('1', '2', '3')),
  constraint revisiones_motivo_valido check (motivo is null or (btrim(motivo) <> '' and char_length(motivo) <= 500)),
  constraint revisiones_motivo_obligatorio check (dictamen = 'recomendada' or motivo is not null),
  -- Una sola por solicitud: la revisión no se corrige ni se repite.
  constraint revisiones_unica unique (tipo_objeto, objeto_id)
);

-- ─── Candado ────────────────────────────────────────────────────────────────────────────────
-- Bloquea la solicitud y dice cómo está. Security definer porque un administrador no puede hacer
-- "for update" sobre las solicitudes (la seguridad por fila se lo pide como un cambio). Solo responde al
-- administrador del apartado de la solicitud: para los demás no hay fila, así que nadie retiene ni
-- sondea la de otro apartado. Es el mismo candado que toma el jefe al resolver.
create function utoh.revision_bloquear(p_tipo text, p_objeto uuid)
returns table (estado text, vencida boolean, revisada boolean, empresa_id uuid, apartado text)
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
#variable_conflict use_column
declare
  v_apartado text := utoh.ctx_apartado_admin();
  v_estado text;
  v_vencida boolean := false;
  v_empresa uuid;
begin
  if v_apartado is null then
    return;
  end if;
  if p_tipo = 'importacion' then
    select i.estado, i.empresa_id into v_estado, v_empresa
      from utoh.importaciones i where i.id = p_objeto and i.apartado = v_apartado for update;
  elsif p_tipo = 'registro' then
    select s.estado, s.empresa_id, s.vence_en <= now() into v_estado, v_empresa, v_vencida
      from utoh.solicitudes_registro s where s.id = p_objeto and s.apartado = v_apartado for update;
  end if;
  if v_estado is null then
    return;
  end if;
  return query select v_estado, v_vencida,
    exists (select 1 from utoh.revisiones r where r.tipo_objeto = p_tipo and r.objeto_id = p_objeto),
    v_empresa, v_apartado;
end $$;

-- ─── Alta ───────────────────────────────────────────────────────────────────────────────────
-- Las reglas se aplican aquí aunque la API se equivoque: solo el administrador del apartado, a su nombre,
-- y solo sobre una solicitud que siga pendiente y sin vencer.
create function utoh.validar_revision_alta() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v record;
  v_nombre text;
begin
  select * into v from utoh.revision_bloquear(new.tipo_objeto, new.objeto_id);
  if not found or new.usuario_id is distinct from utoh.ctx_usuario() then
    raise exception 'Solo el encargado del apartado revisa la solicitud, a su nombre'
      using errcode = 'insufficient_privilege';
  end if;
  -- El rol del contexto debe ser el del usuario: el nombre que queda es el de un encargado de ese apartado.
  select u.usuario::text into v_nombre from utoh.usuarios u
   where u.id = new.usuario_id and u.activo and u.rol = 'admin' || v.apartado;
  if v_nombre is null then
    raise exception 'Solo el encargado del apartado revisa la solicitud, a su nombre'
      using errcode = 'insufficient_privilege';
  end if;
  if v.estado <> 'pendiente' or v.vencida then
    raise exception 'Solo se revisa una solicitud pendiente'
      using errcode = 'check_violation', constraint = 'revisiones_solo_pendiente';
  end if;
  new.usuario_nombre := v_nombre;
  new.empresa_id := v.empresa_id;
  new.apartado := v.apartado;
  new.creada_en := clock_timestamp();
  return new;
end $$;
create trigger revisiones_alta before insert on utoh.revisiones
  for each row execute function utoh.validar_revision_alta();

-- Solo se agregan (la misma función que protege la bitácora, 0003).
create trigger revisiones_solo_agregar before update or delete on utoh.revisiones
  for each row execute function utoh.rechazar_cambio_cadena();
create trigger revisiones_sin_vaciar before truncate on utoh.revisiones
  for each statement execute function utoh.rechazar_cambio_cadena();

-- ─── Seguridad por fila ─────────────────────────────────────────────────────────────────────
-- La empresa no la ve: es una observación interna para el jefe.
alter table utoh.revisiones enable row level security;
alter table utoh.revisiones force row level security;
create policy revisiones_dueno on utoh.revisiones for all to utoh_dueno using (true) with check (true);
create policy revisiones_ver on utoh.revisiones for select to utoh_app, utoh_lectura
  using ((select utoh.ctx_ve_todo()) or apartado = (select utoh.ctx_apartado_admin()));
create policy revisiones_alta on utoh.revisiones for insert to utoh_app
  with check (apartado = (select utoh.ctx_apartado_admin()) and usuario_id = (select utoh.ctx_usuario()));

revoke all on function utoh.revision_bloquear(text, uuid), utoh.validar_revision_alta() from public;
grant execute on function utoh.revision_bloquear(text, uuid) to utoh_app;
grant select on utoh.revisiones to utoh_app, utoh_lectura;
grant insert (tipo_objeto, objeto_id, dictamen, motivo, usuario_id, confirmado_mfa_en) on utoh.revisiones to utoh_app;

-- ─── Bitácora: tipo 'revision', que la empresa no ve ────────────────────────────────────────
-- La empresa lee en su historial las filas de su empresa_id. Las de revisión llevan la empresa (para que el
-- personal las encuentre en el historial de esa empresa) pero no se le muestran a ella.
alter table utoh.bitacora drop constraint bitacora_tipo_valido;
alter table utoh.bitacora add constraint bitacora_tipo_valido check (tipo in ('registro', 'solicitud', 'revision', 'resolucion',
  'cancelacion', 'vencimiento', 'baja', 'reactivacion', 'cuota', 'asignacion', 'edicion', 'sesion', 'seguridad', 'general'));
drop policy bitacora_ver on utoh.bitacora;
create policy bitacora_ver on utoh.bitacora for select to utoh_app, utoh_lectura
  using ((select utoh.ctx_ve_todo())
         or ((select utoh.ctx_rol()) = 'empresa' and empresa_id = (select utoh.ctx_empresa()) and tipo <> 'revision')
         or apartado = (select utoh.ctx_apartado_admin()));

-- ─── Documentos: también el encargado del apartado ──────────────────────────────────────────
-- Para revisar necesita leerlos. Solo los de su apartado; el ing y los demás administradores siguen sin
-- acceso. "create or replace" conserva los permisos de 0018.
create or replace function utoh.leer_adjunto(p_importacion uuid, p_adjunto uuid)
returns table (nombre text, mime text, sha256 bytea, contenido_cifrado bytea)
language sql stable security definer
set search_path = utoh, pg_temp
as $$
  select a.nombre, a.mime, a.sha256, a.contenido_cifrado
    from utoh.adjuntos a join utoh.importaciones i on i.id = a.importacion_id
   where a.id = p_adjunto and a.importacion_id = p_importacion
     and (utoh.ctx_rol() = 'jefe'
          or (utoh.ctx_rol() = 'empresa' and i.empresa_id = utoh.ctx_empresa())
          or i.apartado = utoh.ctx_apartado_admin())
$$;
