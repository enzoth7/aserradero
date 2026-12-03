-- Producción por adelantado: se planifica sin pedido (sin línea de pedido) y el resultado entra directo a stock.
alter table public.production_allocations
  alter column order_line_id drop not null,
  add column if not exists product_id text references public.products(id) on delete restrict;

alter table public.production_allocations
  add constraint production_allocations_target_check
    check (order_line_id is not null or product_id is not null);

create index if not exists production_allocations_stock_idx
  on public.production_allocations(planned_date, id) where order_line_id is null;

-- El resultado de una producción para stock nunca queda asignado a un cliente.
create or replace function public.record_production_result_v1(
  p_allocation_id bigint,
  p_actual_quantity integer,
  p_actual_date date,
  p_destination text,
  p_note text
) returns boolean language plpgsql security invoker set search_path = public as $$
declare
  v_allocation public.production_allocations%rowtype;
  v_product_id text;
  v_client_id text;
  v_requires_treatment boolean;
  v_resource_name text;
  v_destination text := p_destination;
begin
  select * into v_allocation from public.production_allocations where id = p_allocation_id for update;
  if not found then raise exception 'Asignación no encontrada.'; end if;
  if v_allocation.status not in ('draft', 'confirmed') then
    raise exception 'Esta asignación ya tiene un resultado o fue cancelada.';
  end if;
  if v_allocation.production_resource_id is null then raise exception 'Indique quién realizó la producción.'; end if;
  if p_actual_quantity is null or p_actual_quantity < 0 then raise exception 'Indique una cantidad real válida.'; end if;
  if p_actual_date is null or p_actual_date > (now() at time zone 'America/Montevideo')::date then
    raise exception 'Indique una fecha real que no sea futura.';
  end if;

  if v_allocation.order_line_id is null then
    v_destination := 'stock';
    select p.id, p.requires_treatment into v_product_id, v_requires_treatment
    from public.products p where p.id = v_allocation.product_id;
  else
    if p_actual_quantity > 0 and (p_destination is null or p_destination not in ('client', 'stock')) then
      raise exception 'Indique si la producción va al cliente o a stock.';
    end if;
    select ol.product_id, cp.client_id, p.requires_treatment into v_product_id, v_client_id, v_requires_treatment
    from public.order_lines ol
    left join public.client_products cp on cp.id = ol.client_product_id
    join public.products p on p.id = ol.product_id
    where ol.id = v_allocation.order_line_id;
  end if;
  if v_product_id is null then raise exception 'La asignación no tiene un producto válido.'; end if;
  select name into v_resource_name from public.production_resources where id = v_allocation.production_resource_id;

  if p_actual_quantity > 0 then
    perform 1 from public.products where id = v_product_id for update;
    insert into public.stock_movements(
      product_id, stock_state, quantity, movement_type, production_allocation_id,
      transformation_id, performed_at, responsible, note, order_line_id, client_id
    ) values (
      v_product_id,
      case when v_requires_treatment then 'pending_treatment' else 'ready' end,
      p_actual_quantity, 'production_receipt', p_allocation_id,
      gen_random_uuid(), (p_actual_date + time '12:00') at time zone 'America/Montevideo',
      coalesce(v_resource_name, 'Producción'), nullif(trim(p_note), ''),
      case when v_destination = 'client' then v_allocation.order_line_id else null end,
      case when v_destination = 'client' then v_client_id else null end
    );
  end if;

  update public.production_allocations set
    actual_quantity = p_actual_quantity,
    actual_date = p_actual_date,
    result_destination = case when p_actual_quantity = 0 then null else v_destination end,
    completed_at = now(),
    completion_note = nullif(trim(p_note), ''),
    status = 'completed'
  where id = p_allocation_id;
  return true;
end; $$;

revoke execute on function public.record_production_result_v1(bigint,integer,date,text,text)
  from public, anon, authenticated;
grant execute on function public.record_production_result_v1(bigint,integer,date,text,text)
  to service_role;

insert into public.audit_log(user_id, user_name, via, kind, summary, changes)
values ('sistema', 'Sistema', 'sistema', 'change', 'Habilitó la producción para stock sin pedido',
  '[{"field": "Producción", "from": "Solo por pedido", "to": "Por pedido y para stock"}]'::jsonb);
