-- Permisos por área de cada usuario: {"pedidos": "edit", "stock": "view", "logistica": "hidden", ...}.
-- Sin valor (null) vale el tipo de usuario: scope 'write' edita todo y 'read' sólo ve. Un administrador edita todo.
alter table public.app_users add column if not exists permissions jsonb;
alter table public.app_users drop constraint if exists app_users_permissions_object;
alter table public.app_users add constraint app_users_permissions_object check (permissions is null or jsonb_typeof(permissions) = 'object');
