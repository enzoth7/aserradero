-- Un producto fuera de la planilla pero con saldo tiene que seguir visible: stock_balances omite los ocultos.
update public.products p set stock_active = true
where not p.stock_active and (select coalesce(sum(m.quantity), 0) from public.stock_movements m where m.product_id = p.id) <> 0;
