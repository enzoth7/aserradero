-- Traspaso confirmado por Enzo: el producto viejo 17 de Granja Pocha (fuera de la planilla) pasa al 34.
-- stock_movements es de solo agregado: se traspasa con dos ajustes.
do $move$
declare v_link bigint; v_tx uuid := gen_random_uuid(); v_bal integer;
begin
  select id into strict v_link from public.client_products
  where product_id = 'planilla-pallet-34' and client_id = 'cliente-04b9246c2858' and active;
  perform 1 from public.products where id in ('catalogo-17', 'planilla-pallet-34') for update;
  select coalesce(sum(quantity), 0) into v_bal from public.stock_movements where product_id = 'catalogo-17' and stock_state = 'ready';
  if v_bal <> 240 then raise exception 'Saldo esperado 240, hay %', v_bal; end if;

  insert into public.stock_movements(product_id, stock_state, quantity, movement_type, transformation_id, performed_at, responsible, note, client_id, order_line_id)
  values
    ('catalogo-17', 'ready', -240, 'adjustment', v_tx, now(), 'Enzo', 'Traspaso al código 34 por revisión del catálogo', 'cliente-04b9246c2858', 'pedido-1794312917658-f6b100-2'),
    ('planilla-pallet-34', 'ready', 240, 'adjustment', v_tx, now(), 'Enzo', 'Traspaso desde el producto viejo 17 por revisión del catálogo', 'cliente-04b9246c2858', 'pedido-1794312917658-f6b100-2');

  update public.order_lines set product_id = 'planilla-pallet-34', client_product_id = v_link
  where id = 'pedido-1794312917658-f6b100-2' and product_id = 'catalogo-17';
  if not found then raise exception 'No se encontró la línea del pedido'; end if;

  update public.products set stock_active = false where id = 'catalogo-17';
end
$move$;
