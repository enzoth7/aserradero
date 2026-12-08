-- Arranque de cero (decisión 2026-12-08): los pedidos y el stock cargados hasta hoy son ficticios.
--
-- 1. BORRA todos los datos operativos: pedidos, líneas, historial de pedidos, producción planificada,
--    viajes, salidas de logística, secadero (lotes y reservas) y TODOS los movimientos de stock.
--    No toca: catálogo, clientes, productos de cada cliente y sus planos, proveedores, recursos,
--    reglas de capacidad, flota, usuarios ni el registro de auditoría.
-- 2. Une las parejas de catálogo que solo se diferenciaban por el HT ("… Con HT" / "… Sin HT"):
--    queda la ficha Con HT (con su código); los clientes, planos y reglas de la otra pasan a ella.
-- 3. Saca el HT del nombre guardado y recalcula la identidad de todos los productos.
--
-- Requiere 20261208130000_ht_state_not_product.sql (identidad sin tratamiento).
-- IRREVERSIBLE: hacer un respaldo antes de aplicarla.

-- ---- 1. Datos operativos -----------------------------------------------------------------------
do $$
declare
  candidates text[] := array[
    'logistics_incidents', 'logistics_runs', 'drying_allocations', 'stock_reservations', 'stock_movements',
    'treatment_batches', 'production_allocations', 'shipment_events', 'shipment_lines', 'shipments',
    'order_change_items', 'order_changes', 'order_lines', 'orders'];
  existing text[];
begin
  select array_agg(format('public.%I', name)) into existing
  from unnest(candidates) as name where to_regclass('public.' || name) is not null;
  -- Sin CASCADE: si otra tabla apunta a estas, la migración falla en vez de borrar de más.
  if existing is not null then
    execute 'truncate table ' || array_to_string(existing, ', ') || ' restart identity';
  end if;
end $$;

-- ---- 2. Parejas Con HT / Sin HT ------------------------------------------------------------------
create temporary table ht_merge on commit drop as
with keyed as (
  select p.id, p.code, p.attributes,
    public.product_identity_key(p.kind, p.measure, p.attributes) as new_key
  from public.products p
), ranked as (
  select k.*,
    count(*) over (partition by new_key) as group_size,
    first_value(id) over (partition by new_key order by
      (attributes->>'tratamiento' = 'Con HT') desc nulls last,
      code nulls last, id) as keep_id
  from keyed k
)
select id as drop_id, keep_id from ranked where group_size > 1 and id <> keep_id;

-- Productos del cliente: si el cliente ya tiene la ficha que queda, se pasan planos y reglas y se borra la repetida.
create temporary table ht_merge_cp on commit drop as
select loser.id as drop_cp, winner.id as keep_cp, m.keep_id
from ht_merge m
join public.client_products loser on loser.product_id = m.drop_id
join public.client_products winner on winner.product_id = m.keep_id and winner.client_id = loser.client_id;

update public.client_product_assets a set is_primary = false
from ht_merge_cp c
where a.client_product_id = c.drop_cp and a.is_primary
  and exists (select 1 from public.client_product_assets w where w.client_product_id = c.keep_cp and w.active and w.is_primary);
update public.client_product_assets a set client_product_id = c.keep_cp
from ht_merge_cp c where a.client_product_id = c.drop_cp;

-- Reglas de producción: las de la ficha que se va pasan a la que queda, salvo que choquen con una existente.
delete from public.production_capacity_rules r
using ht_merge m
where r.product_id = m.drop_id and exists (
  select 1 from public.production_capacity_rules w
  where w.product_id = m.keep_id and w.resource_id = r.resource_id
    and coalesce(w.people_count, 0) = coalesce(r.people_count, 0)
    and coalesce(w.client_product_id, 0) = coalesce((select c.keep_cp from ht_merge_cp c where c.drop_cp = r.client_product_id), r.client_product_id, 0)
    and daterange(w.valid_from, coalesce(w.valid_to, 'infinity'::date), '[]') && daterange(r.valid_from, coalesce(r.valid_to, 'infinity'::date), '[]'));
update public.production_capacity_rules r set client_product_id = c.keep_cp, product_id = c.keep_id
from ht_merge_cp c where r.client_product_id = c.drop_cp;

delete from public.client_products cp using ht_merge_cp c where cp.id = c.drop_cp;
-- Clientes que solo tenían la ficha que se va: pasan a la que queda (con sus reglas).
update public.client_products cp set product_id = m.keep_id from ht_merge m where cp.product_id = m.drop_id;
update public.production_capacity_rules r set product_id = m.keep_id from ht_merge m where r.product_id = m.drop_id;

-- Clase logística (una por producto).
do $$ begin
  if to_regclass('public.logistics_product_classes') is not null then
    delete from public.logistics_product_classes l using ht_merge m
    where l.product_id = m.drop_id and exists (select 1 from public.logistics_product_classes w where w.product_id = m.keep_id);
    update public.logistics_product_classes l set product_id = m.keep_id from ht_merge m where l.product_id = m.drop_id;
  end if;
end $$;

-- Si la pareja tenía tratamientos habituales distintos, la ficha que queda no tiene uno solo: se deja vacío.
update public.products p set attributes = p.attributes - 'tratamiento'
where p.id in (select keep_id from ht_merge)
  and exists (
    select 1 from ht_merge m join public.products o on o.id = m.drop_id
    where m.keep_id = p.id and coalesce(o.attributes->>'tratamiento', '') <> coalesce(p.attributes->>'tratamiento', ''));

delete from public.products p using ht_merge m where p.id = m.drop_id;

-- ---- 3. Nombres e identidad ---------------------------------------------------------------------
update public.products set stock_name = btrim(regexp_replace(regexp_replace(stock_name,
    '\s*[·/]\s*(Con|Sin) (HT|marcado)\M', '', 'gi'), '^(Con|Sin) (HT|marcado)\s*[·/]\s*', '', 'i'))
where stock_name ~* '(Con|Sin) (HT|marcado)';

update public.products set identity_key = public.product_identity_key(kind, measure, attributes);
