-- Un pedido puede tomar productos del stock existente: esas unidades no se producen.
-- stock_ready_quantity: ya no necesitan HT (van directo a logística).
-- stock_pending_quantity: salen de stock sin HT y todavía lo necesitan (van directo al secadero).
alter table public.order_lines
  add column if not exists stock_ready_quantity integer not null default 0 check (stock_ready_quantity >= 0),
  add column if not exists stock_pending_quantity integer not null default 0 check (stock_pending_quantity >= 0);

alter table public.order_lines
  add constraint order_lines_stock_within_quantity_check
    check (stock_ready_quantity + stock_pending_quantity <= coalesce(requested_quantity, quantity));

insert into public.audit_log(user_id, user_name, via, kind, summary, changes)
values ('sistema', 'Sistema', 'sistema', 'change', 'Habilitó pedidos con productos desde stock',
  '[{"field": "Pedidos", "from": "Todo se produce", "to": "Se puede tomar de stock"}]'::jsonb);
