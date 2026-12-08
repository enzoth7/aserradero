-- Entrada de stock con origen «Stock inicial»: carga de lo que ya hay en planta, sin proveedor.
-- Es una entrada positiva más, igual que producción interna, recepción de proveedor o devolución, y se puede revertir.

alter table public.stock_movements drop constraint stock_movements_movement_type_check;
alter table public.stock_movements add constraint stock_movements_movement_type_check check (movement_type in (
  'initial_stock', 'internal_production', 'supplier_receipt', 'production_receipt', 'treatment_out', 'treatment_in',
  'treatment_reversal_out', 'treatment_reversal_in', 'dispatch', 'return', 'waste', 'adjustment', 'reversal'));

alter table public.stock_movements drop constraint stock_movements_semantics_check;
alter table public.stock_movements add constraint stock_movements_semantics_check check (
  (movement_type in ('initial_stock', 'internal_production', 'supplier_receipt', 'return') and quantity > 0)
  or (movement_type = 'production_receipt' and quantity > 0 and production_allocation_id is not null)
  or (movement_type = 'treatment_out' and stock_state = 'pending_treatment' and quantity < 0 and treatment_batch_id is not null)
  or (movement_type = 'treatment_in' and stock_state = 'ready' and quantity > 0 and treatment_batch_id is not null)
  or (movement_type = 'treatment_reversal_out' and stock_state = 'ready' and quantity < 0 and treatment_batch_id is not null)
  or (movement_type = 'treatment_reversal_in' and stock_state = 'pending_treatment' and quantity > 0 and treatment_batch_id is not null)
  or (movement_type in ('dispatch', 'waste') and quantity < 0)
  or (movement_type in ('adjustment', 'reversal') and quantity <> 0));

create or replace function public.record_stock_receipt_v1(
  p_product_id text,p_stock_state text,p_quantity integer,p_movement_type text,
  p_provider_id text,p_source_reference text,p_occurred_at timestamptz,p_responsible text,p_note text
) returns bigint language plpgsql security invoker set search_path=public as $$
declare v_id bigint;
begin
  if p_stock_state not in ('pending_treatment','ready') then raise exception 'Estado de stock inválido.'; end if;
  if p_movement_type not in ('initial_stock','internal_production','supplier_receipt','return') then raise exception 'Tipo de recepción inválido.'; end if;
  if p_quantity is null or p_quantity<=0 then raise exception 'La cantidad debe ser mayor a cero.'; end if;
  if nullif(trim(p_responsible),'') is null then raise exception 'Indique responsable.'; end if;
  if p_movement_type='supplier_receipt' and p_provider_id is null then raise exception 'Indique proveedor.'; end if;
  perform 1 from public.products where id=p_product_id for update;
  if not found then raise exception 'Producto no encontrado.'; end if;
  insert into public.stock_movements(product_id,stock_state,quantity,movement_type,provider_id,source_reference,performed_at,responsible,note,transformation_id)
  values(p_product_id,p_stock_state,p_quantity,p_movement_type,p_provider_id,nullif(trim(p_source_reference),''),coalesce(p_occurred_at,now()),trim(p_responsible),nullif(trim(p_note),''),gen_random_uuid()) returning id into v_id;
  return v_id;
end; $$;

create or replace function public.reverse_stock_movement_v1(
  p_movement_id bigint,p_occurred_at timestamptz,p_responsible text,p_reason text
) returns bigint language plpgsql security invoker set search_path=public as $$
declare v_original public.stock_movements%rowtype; v_balance integer; v_id bigint;
begin
  if nullif(trim(p_responsible),'') is null or nullif(trim(p_reason),'') is null then raise exception 'Responsable y motivo son obligatorios.'; end if;
  select * into v_original from public.stock_movements where id=p_movement_id for share;
  if not found then raise exception 'Movimiento no encontrado.'; end if;
  if v_original.movement_type not in ('initial_stock','internal_production','supplier_receipt','return','waste','adjustment') then raise exception 'Este movimiento se corrige desde su proceso de origen, no de forma aislada.'; end if;
  if exists(select 1 from public.stock_movements where correction_of_movement_id=p_movement_id) then raise exception 'El movimiento ya fue revertido.'; end if;
  perform 1 from public.products where id=v_original.product_id for update;
  select coalesce(sum(quantity),0) into v_balance from public.stock_movements where product_id=v_original.product_id and stock_state=v_original.stock_state;
  if v_balance-v_original.quantity<0 then raise exception 'La reversión dejaría stock negativo.'; end if;
  insert into public.stock_movements(product_id,stock_state,quantity,movement_type,performed_at,responsible,note,correction_of_movement_id,transformation_id)
  values(v_original.product_id,v_original.stock_state,-v_original.quantity,'reversal',coalesce(p_occurred_at,now()),trim(p_responsible),trim(p_reason),p_movement_id,gen_random_uuid()) returning id into v_id;
  return v_id;
end; $$;

revoke execute on function public.record_stock_receipt_v1(text,text,integer,text,text,text,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.record_stock_receipt_v1(text,text,integer,text,text,text,timestamptz,text,text) to service_role;
revoke execute on function public.reverse_stock_movement_v1(bigint,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.reverse_stock_movement_v1(bigint,timestamptz,text,text) to service_role;
notify pgrst,'reload schema';
