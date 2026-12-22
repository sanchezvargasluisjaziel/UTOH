-- Auditoría de seguridad de la base (4/5): permisos de utoh_app más justos en usuarios, años y bajas.

-- ─── usuarios: utoh_app ya no lee hash_contrasena ───────────────────────────────────────────
-- Con contexto jefe o ing, un SELECT * mal hecho (o una inyección) entregaba todos los Argon2id.
-- La API solo necesita la credencial propia, que da credencial_propia(). El inicio de sesión sigue
-- con usuario_para_login (0004). utoh_sistema hereda estos permisos de utoh_app.
revoke select on utoh.usuarios from utoh_app;
grant select (id, usuario, correo, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena, creado_en)
  on utoh.usuarios to utoh_app;

create function utoh.credencial_propia() returns table (hash_contrasena text, activo boolean)
language sql
stable
security definer
set search_path = utoh, pg_temp
as $$
  select u.hash_contrasena, u.activo from utoh.usuarios u
   where u.id = utoh.ctx_usuario() and utoh.ctx_rol() is not null
$$;
revoke all on function utoh.credencial_propia() from public;
grant execute on function utoh.credencial_propia() to utoh_app;

-- ─── usuarios: quitarse el cambio obligatorio exige una contraseña nueva ────────────────────
-- Igual que en 0005, con una condición más en la rama de la fila propia (y de quien no es jefe):
-- debe_cambiar_contrasena no se apaga sin cambiar hash_contrasena.
create or replace function utoh.validar_cambio_usuario() returns trigger
language plpgsql
set search_path = utoh, pg_temp
as $$
declare
  v_rol text := utoh.ctx_rol();
  v_propia boolean;
begin
  if v_rol = 'sistema' then
    return new;
  end if;

  if tg_op = 'UPDATE' and current_user = 'utoh_dueno'
     and old.rol = 'empresa' and new.rol = 'empresa'
     and new.id is not distinct from old.id
     and new.usuario is not distinct from old.usuario
     and new.empresa_id is not distinct from old.empresa_id
     and new.requiere_mfa is not distinct from old.requiere_mfa
     and new.creado_en is not distinct from old.creado_en then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.rol = 'jefe' then
      raise exception 'Solo el sistema puede crear un usuario jefe'
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;

  v_propia := old.id is not distinct from utoh.ctx_usuario() and old.id is not null;

  if (old.rol = 'jefe' or new.rol = 'jefe') and not v_propia then
    raise exception 'Solo el sistema puede modificar a un usuario jefe'
      using errcode = 'insufficient_privilege';
  end if;

  if v_rol = 'ing' and not v_propia then
    if old.rol not in ('empresa', 'admin1', 'admin2', 'admin3') then
      raise exception 'El ing solo restablece a usuarios de empresa y administradores'
        using errcode = 'insufficient_privilege';
    end if;
    if new.id is distinct from old.id
       or new.usuario is distinct from old.usuario
       or new.rol is distinct from old.rol
       or new.empresa_id is distinct from old.empresa_id
       or new.correo is distinct from old.correo -- cambiar el correo abriría la toma de la cuenta por recuperación
       or new.requiere_mfa is distinct from old.requiere_mfa
       or new.creado_en is distinct from old.creado_en then
      raise exception 'El ing solo restablece la contraseña y el estado activo'
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;

  if (v_propia or v_rol is distinct from 'jefe') and (
       new.id is distinct from old.id
       or new.usuario is distinct from old.usuario
       or new.rol is distinct from old.rol
       or new.empresa_id is distinct from old.empresa_id
       or new.activo is distinct from old.activo
       or new.requiere_mfa is distinct from old.requiere_mfa
       or new.creado_en is distinct from old.creado_en
       or (old.debe_cambiar_contrasena and not new.debe_cambiar_contrasena
           and new.hash_contrasena is not distinct from old.hash_contrasena)) then
    raise exception 'Solo se puede cambiar la contraseña propia: usuario, rol, empresa, activo y segundo factor no cambian, y el cambio obligatorio pide una contraseña nueva'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

-- ─── anios_fiscales: la API solo agrega años ────────────────────────────────────────────────
-- Sin RLS ni disparador, el UPDATE dejaba renombrar un año sin uso con cualquier contexto.
revoke update on utoh.anios_fiscales from utoh_app;

-- ─── bajas: un administrador no asienta bajas de empresa ────────────────────────────────────
-- Las bajas de empresa solo las hace el jefe (con firma); un admin podía escribir una "baja de la
-- empresa X" en su apartado que nunca ocurrió y que el historial de X mostraría.
drop policy bajas_alta on utoh.bajas;
create policy bajas_alta on utoh.bajas for insert to utoh_app
  with check ((select utoh.ctx_rol()) = 'sistema'
         or (usuario_id = (select utoh.ctx_usuario())
             and ((select utoh.ctx_rol()) = 'jefe'
                  or (tipo_objeto <> 'empresa' and apartado = (select utoh.ctx_apartado_admin())))));
