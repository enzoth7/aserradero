-- Usuarios del sistema y registro de actividad. Sólo los usa el servidor con la clave secreta.
create table if not exists public.app_users (
  id text primary key check (id ~ '^[a-z0-9-]+$'),
  name text not null check (btrim(name) <> ''),
  scope text not null default 'write' check (scope in ('write', 'read')),
  can_view_logs boolean not null default false,
  -- scrypt:<sal>:<huella>. Sin contraseña no se puede entrar (npm run user:password).
  password_hash text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.app_users enable row level security;
revoke all on public.app_users from anon, authenticated;

insert into public.app_users(id, name, can_view_logs) values
  ('jony', 'Jony', true),
  ('adrian', 'Adrian', true),
  ('administrativo', 'Administrativo', false),
  ('sistema', 'Sistema', true)
on conflict (id) do nothing;

create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id text,
  user_name text not null,
  via text not null check (via in ('web', 'mcp', 'sistema')),
  kind text not null check (kind in ('login', 'login_failed', 'logout', 'change')),
  summary text not null,
  entity_label text,
  changes jsonb not null default '[]'::jsonb,
  request jsonb,
  method text,
  path text
);
create index if not exists audit_log_at_idx on public.audit_log(at desc);
create index if not exists audit_log_user_idx on public.audit_log(user_name, id desc);
alter table public.audit_log enable row level security;
revoke all on public.audit_log from anon, authenticated;

-- El registro sólo crece: no se corrige ni se borra.
create or replace function public.prevent_audit_log_mutation()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'El registro de actividad no se puede modificar ni borrar.';
end; $$;
revoke execute on function public.prevent_audit_log_mutation() from public, anon, authenticated;
drop trigger if exists audit_log_append_only on public.audit_log;
create trigger audit_log_append_only before update or delete on public.audit_log
for each row execute function public.prevent_audit_log_mutation();
drop trigger if exists audit_log_no_truncate on public.audit_log;
create trigger audit_log_no_truncate before truncate on public.audit_log
for each statement execute function public.prevent_audit_log_mutation();
