-- Un cliente puede tener más de una planta. La dirección de la ficha es la principal;
-- acá viven las demás. El pedido guarda a qué planta va (y copia su dirección de entrega).
create table if not exists public.client_sites (
  id bigint generated always as identity primary key,
  client_id text not null references public.clients(id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  address text not null check (btrim(address) <> ''),
  department text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists client_sites_client_idx on public.client_sites(client_id) where active;
alter table public.client_sites enable row level security;
revoke all on public.client_sites from anon, authenticated;

alter table public.orders
  add column if not exists client_site_id bigint references public.client_sites(id) on delete set null;

insert into public.audit_log(user_id, user_name, via, kind, summary, changes)
values ('sistema', 'Sistema', 'sistema', 'change', 'Habilitó varias plantas por cliente',
  '[{"field": "Clientes", "from": "Una dirección", "to": "Dirección principal y plantas"}]'::jsonb);
