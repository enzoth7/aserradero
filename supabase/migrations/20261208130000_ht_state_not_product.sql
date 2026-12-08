-- El HT deja de ser parte del producto (decisión 2026-12-08).
-- * Cada unidad en stock está Sin HT (pending_treatment) o Con HT (ready), sea cual sea el producto.
-- * La línea de pedido dice si lleva HT: true = sí, false = no, null = a definir.
-- * Toda producción entra Sin HT; cualquier producto puede pasar por el secadero.
-- * Al armar y despachar un viaje, una línea con HT usa stock Con HT; sin HT o a definir, stock Sin HT
--   (a definir deja la advertencia ht_undefined). Una línea sin HT nunca toma stock Con HT.
-- * El catálogo guarda el "tratamiento habitual" solo como dato: no forma parte de la identidad del producto.
-- Esta migración no borra ni mueve datos.

alter table public.order_lines add column if not exists requires_treatment boolean;
comment on column public.order_lines.requires_treatment is 'Lleva HT: true sí, false no, null a definir.';

alter table public.stock_reservations add column if not exists stock_state text not null default 'ready'
  check (stock_state in ('pending_treatment','ready'));

create or replace view public.stock_balances with (security_invoker=true) as
select p.id product_id,
  coalesce(sum(sm.quantity) filter (where sm.stock_state='pending_treatment'),0)::integer pending_quantity,
  coalesce(sum(sm.quantity) filter (where sm.stock_state='ready'),0)::integer ready_quantity,
  coalesce((select sum(sr.quantity) from public.stock_reservations sr where sr.product_id=p.id and sr.status='active' and sr.stock_state='ready'),0)::integer reserved_quantity,
  (coalesce(sum(sm.quantity) filter (where sm.stock_state='ready'),0)-coalesce((select sum(sr.quantity) from public.stock_reservations sr where sr.product_id=p.id and sr.status='active' and sr.stock_state='ready'),0))::integer available_quantity,
  coalesce(sum(sm.quantity),0)::integer physical_quantity,
  max(sm.performed_at) last_movement_at,
  coalesce((select sum(sr.quantity) from public.stock_reservations sr where sr.product_id=p.id and sr.status='active' and sr.stock_state='pending_treatment'),0)::integer pending_reserved_quantity,
  (coalesce(sum(sm.quantity) filter (where sm.stock_state='pending_treatment'),0)-coalesce((select sum(sr.quantity) from public.stock_reservations sr where sr.product_id=p.id and sr.status='active' and sr.stock_state='pending_treatment'),0))::integer pending_available_quantity
from public.products p left join public.stock_movements sm on sm.product_id=p.id
where p.stock_active
group by p.id;

-- Lo que otras líneas abiertas del mismo producto ya tienen tomado de un estado de stock.
create or replace function public.logistics_other_claim_v2(p_product_id text,p_order_line_id text,p_state text)
returns integer language sql stable security invoker set search_path=public as $$
  select coalesce(sum(greatest(
    case when p_state='ready' then
      case when ol.requires_treatment then
        coalesce((select sum(case when tb.status='posted' then tb.quantity when tb.status='reversal' then -tb.quantity else 0 end)
          from public.treatment_batches tb where tb.order_line_id=ol.id),0)
      else 0 end
    else
      coalesce((select sum(pa.actual_quantity) from public.production_allocations pa
        where pa.order_line_id=ol.id and pa.status='completed' and pa.result_destination='client'),0)
      - case when ol.requires_treatment then
        coalesce((select sum(case when tb.status='posted' then tb.quantity when tb.status='reversal' then -tb.quantity else 0 end)
          from public.treatment_batches tb where tb.order_line_id=ol.id),0)
      else 0 end
    end
    - coalesce((select -sum(sm.quantity) from public.stock_movements sm
        where sm.order_line_id=ol.id and sm.movement_type='dispatch' and sm.stock_state=p_state),0)
    - coalesce((select sum(sr.quantity) from public.stock_reservations sr
        join public.shipment_lines sl on sl.id=sr.shipment_line_id
        where sl.order_line_id=ol.id and sr.status='active' and sr.stock_state=p_state),0),0)),0)::integer
  from public.order_lines ol
  where ol.product_id=p_product_id and ol.id<>p_order_line_id;
$$;
revoke all on function public.logistics_other_claim_v2(text,text,text) from public,anon,authenticated;
grant execute on function public.logistics_other_claim_v2(text,text,text) to service_role;

-- Identidad del producto sin el tratamiento habitual: "… Con HT" y "… Sin HT" son el mismo producto.
create or replace function public.product_identity_key(p_kind text, p_measure text, p_attributes jsonb)
returns text language sql immutable as $$
  select lower(p_kind) || '|' || public.product_measure_key(p_measure) || coalesce((
    select string_agg('|' || e.key || '=' || lower(btrim(e.value)), '' order by e.key collate "C")
    from jsonb_each_text(coalesce(p_attributes, '{}'::jsonb)) e where btrim(e.value) <> '' and e.key <> 'tratamiento'
  ), '')
$$;

update public.product_levels set label = 'Tratamiento habitual' where id = 'tratamiento';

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
      'pending_treatment',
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

create or replace function public.complete_production_allocation_v1(
  p_allocation_id bigint,
  p_actual_quantity integer,
  p_completion_note text
) returns boolean language plpgsql security invoker set search_path = public as $$
declare
  v_allocation public.production_allocations%rowtype;
  v_product_id text;
  v_requires_treatment boolean;
  v_state text;
begin
  select * into v_allocation from public.production_allocations where id = p_allocation_id for update;
  if not found then raise exception 'Asignación no encontrada.'; end if;
  if v_allocation.status <> 'confirmed' then raise exception 'Solo se completan asignaciones confirmadas.'; end if;
  if p_actual_quantity is null or p_actual_quantity < 0 or p_actual_quantity > v_allocation.planned_quantity then
    raise exception 'La cantidad real debe estar entre cero y la cantidad planificada.';
  end if;
  if p_actual_quantity <> v_allocation.planned_quantity and nullif(trim(p_completion_note), '') is null then
    raise exception 'Explique la diferencia entre lo planificado y lo producido.';
  end if;
  select ol.product_id, p.requires_treatment into v_product_id, v_requires_treatment
  from public.order_lines ol join public.products p on p.id = ol.product_id
  where ol.id = v_allocation.order_line_id;
  if v_product_id is null then raise exception 'La línea no está vinculada a un producto del maestro.'; end if;

  if p_actual_quantity > 0 then
    perform 1 from public.products where id = v_product_id for update;
    v_state := 'pending_treatment';
    insert into public.stock_movements(
      product_id, stock_state, quantity, movement_type, production_allocation_id,
      transformation_id, performed_at, responsible, note
    ) values (
      v_product_id, v_state, p_actual_quantity, 'production_receipt', p_allocation_id,
      gen_random_uuid(), now(), 'Producción', coalesce(nullif(trim(p_completion_note), ''), 'Producción completada')
    );
  end if;

  update public.production_allocations set
    actual_quantity = p_actual_quantity,
    completed_at = now(),
    completion_note = nullif(trim(p_completion_note), ''),
    status = 'completed'
  where id = p_allocation_id;
  return true;
end; $$;

create or replace function public.record_treatment_batch_v2(
  p_product_id text, p_client_product_id bigint, p_order_line_id text, p_quantity integer,
  p_performed_at timestamptz, p_responsible text, p_note text
)
returns jsonb
language plpgsql
set search_path to 'public'
as $$
declare
  v_requires_treatment boolean;
  v_client_product_id bigint := p_client_product_id;
  v_line_product_id text;
  v_line_client_product_id bigint;
  v_batch_id bigint;
  v_transformation_id uuid := gen_random_uuid();
  v_pending_before integer := 0;
  v_ready_before integer := 0;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'La cantidad debe ser mayor a cero.'; end if;
  if nullif(trim(p_responsible), '') is null then raise exception 'Indique quién realizó el tratamiento.'; end if;

  select requires_treatment into v_requires_treatment from public.products where id = p_product_id;
  if not found then raise exception 'Producto no encontrado.'; end if;

  if p_order_line_id is not null then
    select product_id, client_product_id into v_line_product_id, v_line_client_product_id
    from public.order_lines where id = p_order_line_id for share;
    if not found then raise exception 'Línea de pedido no encontrada.'; end if;
    if v_line_product_id is distinct from p_product_id then raise exception 'La línea no corresponde al producto seleccionado.'; end if;
    if v_line_client_product_id is null then raise exception 'La línea no tiene cliente/producto vinculado.'; end if;
    if p_client_product_id is not null and p_client_product_id <> v_line_client_product_id then raise exception 'La línea no corresponde al cliente/producto seleccionado.'; end if;
    v_client_product_id := v_line_client_product_id;
  end if;

  if v_client_product_id is not null and not exists (
    select 1 from public.client_products where id = v_client_product_id and product_id = p_product_id
  ) then raise exception 'El cliente/producto no coincide con el producto.'; end if;

  perform 1 from public.products where id = p_product_id for update;
  select coalesce(sum(quantity), 0) into v_pending_before
  from public.stock_movements where product_id = p_product_id and stock_state = 'pending_treatment';
  select coalesce(sum(quantity), 0) into v_ready_before
  from public.stock_movements where product_id = p_product_id and stock_state = 'ready';
  -- Si el stock pendiente no alcanza (producción sin registrar), se registra igual; el saldo queda negativo y la pantalla lo advierte.

  insert into public.treatment_batches(
    product_id, client_product_id, order_line_id, quantity, performed_at, responsible, status, note
  ) values (
    p_product_id, v_client_product_id, p_order_line_id, p_quantity, coalesce(p_performed_at, now()), trim(p_responsible), 'posted', nullif(trim(p_note), '')
  ) returning id into v_batch_id;

  insert into public.stock_movements(product_id, stock_state, quantity, movement_type, treatment_batch_id, transformation_id, performed_at, responsible, note)
  values
    (p_product_id, 'pending_treatment', -p_quantity, 'treatment_out', v_batch_id, v_transformation_id, coalesce(p_performed_at, now()), trim(p_responsible), nullif(trim(p_note), '')),
    (p_product_id, 'ready', p_quantity, 'treatment_in', v_batch_id, v_transformation_id, coalesce(p_performed_at, now()), trim(p_responsible), nullif(trim(p_note), ''));

  return jsonb_build_object(
    'batchId', v_batch_id,
    'status', 'posted',
    'transformationId', v_transformation_id,
    'previousPending', v_pending_before,
    'newPending', v_pending_before - p_quantity,
    'previousReady', v_ready_before,
    'newReady', v_ready_before + p_quantity
  );
end; $$;

create or replace function public.transition_shipment_v3(
  p_shipment_id bigint,p_next_status text,p_remittance text,p_shared_remittance_reason text,
  p_delivered_lines jsonb,p_loaded_lines jsonb,p_responsible text
) returns boolean language plpgsql security invoker set search_path=public as $$
declare
  v_shipment public.shipments%rowtype; v_line record; v_item jsonb; v_expected text;
  v_quantity integer; v_available integer; v_reserved integer; v_now timestamptz := now();
  v_actor text := coalesce(nullif(trim(p_responsible),''),'Operación'); v_remittance text;
  v_address text; v_balance integer; v_state text;
begin
  select * into v_shipment from public.shipments where id=p_shipment_id for update;
  if not found then raise exception 'Viaje no encontrado.'; end if;
  v_expected := case v_shipment.status when 'planned' then 'ready' when 'ready' then 'loaded'
    when 'loaded' then 'dispatched' when 'dispatched' then 'delivered' else null end;
  if p_next_status='cancelled' and v_shipment.status in ('planned','ready','loaded') then v_expected := 'cancelled'; end if;
  if p_next_status is distinct from v_expected then raise exception 'Transición inválida desde %.',v_shipment.status; end if;
  v_remittance := coalesce(nullif(trim(p_remittance),''),v_shipment.remittance);
  select delivery_address into v_address from public.orders where id=v_shipment.order_id;
  if p_next_status in ('ready','loaded','dispatched') then
    if v_remittance is null then
      insert into public.logistics_incidents(shipment_id,code,action,responsible)
      values(p_shipment_id,'missing_remittance',p_next_status,v_actor);
    elsif exists(select 1 from public.shipments where id<>p_shipment_id and status<>'cancelled'
      and lower(trim(remittance))=lower(trim(v_remittance))) and nullif(trim(p_shared_remittance_reason),'') is null then
      insert into public.logistics_incidents(shipment_id,code,action,responsible)
      values(p_shipment_id,'shared_remittance',p_next_status,v_actor);
    end if;
    if nullif(trim(coalesce(v_address,'')),'') is null then
      insert into public.logistics_incidents(shipment_id,code,action,responsible)
      values(p_shipment_id,'missing_address',p_next_status,v_actor);
    end if;
  end if;

  if p_next_status='loaded' then
    if p_loaded_lines is not null and jsonb_typeof(p_loaded_lines)<>'array' then raise exception 'Carga inválida.'; end if;
    for v_line in select sl.* from public.shipment_lines sl where sl.shipment_id=p_shipment_id for update loop
      select x into v_item from jsonb_array_elements(coalesce(p_loaded_lines,'[]'::jsonb)) x
      where (x->>'shipmentLineId')::bigint=v_line.id limit 1;
      v_quantity := coalesce((v_item->>'loadedQuantity')::integer,v_line.planned_quantity);
      if v_quantity<0 or v_quantity>v_line.planned_quantity then raise exception 'Cantidad cargada inválida.'; end if;
      update public.shipment_lines set loaded_quantity=v_quantity where id=v_line.id;
    end loop;
  end if;

  if p_next_status in ('ready','loaded','cancelled') then
    update public.stock_reservations set status='released',released_at=v_now,
      note=concat_ws(' ',note,'Liberada por cambio de estado')
    where shipment_line_id in (select id from public.shipment_lines where shipment_id=p_shipment_id) and status='active';
  end if;

  if p_next_status in ('ready','loaded') then
    for v_line in select sl.*,ol.product_id,ol.requires_treatment from public.shipment_lines sl
      join public.order_lines ol on ol.id=sl.order_line_id where sl.shipment_id=p_shipment_id
      order by ol.product_id,sl.id loop
      if v_line.product_id is null then raise exception 'Línea sin producto canónico.'; end if;
      -- El HT lo define la línea: con HT sale de Con HT; sin HT o a definir, de Sin HT.
      v_state := case when v_line.requires_treatment then 'ready' else 'pending_treatment' end;
      if v_line.requires_treatment is null then
        insert into public.logistics_incidents(shipment_id,code,action,detail,responsible)
        values(p_shipment_id,'ht_undefined',p_next_status,
          jsonb_build_object('shipmentLineId',v_line.id,'orderLineId',v_line.order_line_id,'productId',v_line.product_id),v_actor);
      end if;
      perform 1 from public.products where id=v_line.product_id for update;
      select greatest(case when v_state='ready' then coalesce(available_quantity,0) else coalesce(pending_available_quantity,0) end
        - public.logistics_other_claim_v2(v_line.product_id,v_line.order_line_id,v_state),0) into v_available
        from public.stock_balances where product_id=v_line.product_id;
      v_quantity := case when p_next_status='loaded' then v_line.loaded_quantity else v_line.planned_quantity end;
      v_reserved := least(coalesce(v_available,0),v_quantity);
      if v_reserved>0 then
        insert into public.stock_reservations(shipment_line_id,product_id,quantity,responsible,note,stock_state)
        values(v_line.id,v_line.product_id,v_reserved,v_actor,'Reserva física parcial o completa',v_state);
      end if;
      if v_reserved<v_quantity then
        insert into public.logistics_incidents(shipment_id,code,action,detail,responsible)
        values(p_shipment_id,'stock_shortage',p_next_status,
          jsonb_build_object('shipmentLineId',v_line.id,'productId',v_line.product_id,
            'requested',v_quantity,'reserved',v_reserved,'shortage',v_quantity-v_reserved),v_actor);
      end if;
    end loop;
  elsif p_next_status='dispatched' then
    for v_line in select sl.*,ol.product_id,ol.requires_treatment from public.shipment_lines sl
      join public.order_lines ol on ol.id=sl.order_line_id where sl.shipment_id=p_shipment_id
      order by ol.product_id,sl.id loop
      v_quantity := coalesce(v_line.loaded_quantity,v_line.planned_quantity);
      v_state := case when v_line.requires_treatment then 'ready' else 'pending_treatment' end;
      if v_quantity>0 then
        if v_line.requires_treatment is null then
          insert into public.logistics_incidents(shipment_id,code,action,detail,responsible)
          values(p_shipment_id,'ht_undefined','dispatched',
            jsonb_build_object('shipmentLineId',v_line.id,'orderLineId',v_line.order_line_id,'productId',v_line.product_id),v_actor);
        end if;
        perform 1 from public.products where id=v_line.product_id for update;
        select case when v_state='ready' then coalesce(ready_quantity,0) else coalesce(pending_quantity,0) end into v_balance
          from public.stock_balances where product_id=v_line.product_id;
        if coalesce(v_balance,0)<v_quantity then
          insert into public.logistics_incidents(shipment_id,code,action,detail,responsible)
          values(p_shipment_id,'negative_stock','dispatched',
            jsonb_build_object('shipmentLineId',v_line.id,'productId',v_line.product_id,
              'balanceBefore',coalesce(v_balance,0),'dispatched',v_quantity,'stockState',v_state),v_actor);
        end if;
        insert into public.stock_movements(product_id,stock_state,quantity,movement_type,
          order_line_id,shipment_line_id,remittance,performed_at,responsible,note,transformation_id)
        values(v_line.product_id,v_state,-v_quantity,'dispatch',v_line.order_line_id,v_line.id,
          v_remittance,v_now,v_actor,'Despacho de viaje '||p_shipment_id,gen_random_uuid());
      end if;
      update public.stock_reservations set status='consumed',consumed_at=v_now
      where shipment_line_id=v_line.id and status='active';
    end loop;
  elsif p_next_status='delivered' then
    if jsonb_typeof(p_delivered_lines)<>'array' then raise exception 'Cantidades entregadas inválidas.'; end if;
    for v_item in select * from jsonb_array_elements(p_delivered_lines) loop
      select sl.* into v_line from public.shipment_lines sl
        where sl.id=(v_item->>'shipmentLineId')::bigint and sl.shipment_id=p_shipment_id for update;
      v_quantity := (v_item->>'deliveredQuantity')::integer;
      if not found or v_quantity is null or v_quantity<0
        or v_quantity>coalesce(v_line.loaded_quantity,v_line.planned_quantity) then
        raise exception 'Cantidad entregada inválida.';
      end if;
      update public.shipment_lines set delivered_quantity=v_quantity where id=v_line.id;
    end loop;
  end if;

  update public.shipments set status=p_next_status, remittance=coalesce(v_remittance,remittance),
    shared_remittance_reason=coalesce(nullif(trim(p_shared_remittance_reason),''),shared_remittance_reason),
    delivery_address_snapshot=coalesce(nullif(trim(v_address),''),delivery_address_snapshot),
    loaded_at=case when p_next_status='loaded' then v_now else loaded_at end,
    dispatched_at=case when p_next_status='dispatched' then v_now else dispatched_at end,
    delivered_at=case when p_next_status='delivered' then v_now else delivered_at end
  where id=p_shipment_id;
  insert into public.shipment_events(shipment_id,event_type,previous_status,next_status,
    previous_remittance,next_remittance,responsible)
  values(p_shipment_id,'transition',v_shipment.status,p_next_status,v_shipment.remittance,v_remittance,v_actor);
  perform public.refresh_order_from_shipments(v_shipment.order_id);
  return true;
end; $$;

notify pgrst,'reload schema';
