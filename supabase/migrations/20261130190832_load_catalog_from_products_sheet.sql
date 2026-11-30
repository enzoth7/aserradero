-- Carga del catálogo desde la planilla PRODUCTOS (Pallets 79 filas, Bins 7, Parrillas 6) revisada con producción.
-- Filas iguales que sólo cambian de cliente = un producto compartido; su código es el menor Nro del grupo.
-- Bins: código 100 + Nro. Parrillas: 200 + Nro.

-- Copia previa, fuera de la API.
create schema catalog_backup_20261130;
revoke all on schema catalog_backup_20261130 from public, anon, authenticated;
create table catalog_backup_20261130.products as select * from public.products;
create table catalog_backup_20261130.clients as select * from public.clients;
create table catalog_backup_20261130.client_products as select * from public.client_products;
create table catalog_backup_20261130.product_levels as select * from public.product_levels;
create table catalog_backup_20261130.production_capacity_rules as select * from public.production_capacity_rules;
create table catalog_backup_20261130.logistics_product_classes as select * from public.logistics_product_classes;

do $load$
declare
  r record; v_id text; v_attrs jsonb; v_key text; v_name text; v_clients text[]; v_n integer;
  v_ids text[] := array[]::text[];
  v_lines integer; v_moves integer;
begin
  select count(*) into v_lines from public.order_lines;
  select count(*) into v_moves from public.stock_movements;

  -- Bajas confirmadas (sin pedidos, stock ni secadero; la función lo vuelve a controlar).
  for r in select id from public.products where id in ('catalogo-23','catalogo-39','catalogo-46','catalogo-51') loop
    perform public.delete_catalog_product_v2(r.id);
  end loop;

  insert into public.clients(id, name) values
    ('cliente-ghelfa-alimentos', 'Ghelfa Alimentos'), ('cliente-ghelfa-jugos', 'Ghelfa Jugos')
  on conflict (name) do nothing;

  -- Libera códigos e identidades antes de reasignarlos.
  update public.products set code = null, identity_key = null;

  for r in
    select * from (values
    ('Pallet','1','producto-1793245211793-6ad96e','100 x 100','Pamer','Doble entrada','9 tacos',null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','2','producto-1793245212036-218ccb','100 x 100','Pamer','Doble entrada','9 tacos',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','3','catalogo-3','100 x 120','Pamer','Adium','9 tacos',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','4','catalogo-4','100 x 120','Pamer','Mercosur','9 tacos',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','5','catalogo-5','100 x 120','Pamer','Mercosur','9 tacos',null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','6',null,'100 x 120','Pamer','Mercosur',null,'Reforzado',null,null,null,'Con HT',null,null),
    ('Pallet','7','producto-1793245211485-25d6c4','100 x 80','Pamer','Doble entrada',null,null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','8','catalogo-8','106 x 106','Saint Gobain','Simple entrada','Taco corrido',null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','9','catalogo-9','113 x 113','Frutura Uruguay S.A. BIC|San Miguel','Citrus','Taco corrido',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','11','catalogo-10','115 x 115','Aluminio del Uruguay','Doble entrada','9 tacos',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','12','catalogo-11','115 x 115','Aluminio del Uruguay','Doble entrada','9 tacos',null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','13','catalogo-12','116 x 116','Frutura Uruguay S.A. BIC','Citrus','9 tacos',null,null,null,'Cepillado','Con HT',null,'small'),
    ('Pallet','14','catalogo-13','116,5 x 114','San Miguel','Citrus','9 tacos',null,null,'Con corte en maquina','Cepillado','Con HT',null,'small'),
    ('Pallet','15','catalogo-14','119 x 106','Cristalpet',null,null,null,null,null,'Rústico',null,null,'small'),
    ('Pallet','16','catalogo-18','120 x 100','Alimentos Fray Bentos','Mercosur','9 tacos',null,null,'Con corte','Cepillado','Con HT',null,'small'),
    ('Pallet','17','catalogo-28','120 x 100','Aluminio del Uruguay|Pamer','Doble entrada','9 tacos',null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','18','catalogo-27','120 x 100','Aluminio del Uruguay|Pamer','Doble entrada','9 tacos',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','19','catalogo-29','120 x 100','Antonio de Souza e Hijos|Azucitrus|Forbel|Frutos de Chapicuy Ltda.|Frutura Uruguay S.A. BIC|Gamorel','Citrus','9 tacos',null,'N° 1',null,'Rústico','Con HT',null,'small'),
    ('Pallet','20',null,'120 x 100','Azucarlito','Mercosur','9 tacos',null,null,'Sin corte','Rústico','Con HT','Azucarlito','small'),
    ('Pallet','21',null,'120 x 100','Azucarlito','Mercosur','9 tacos',null,null,'Sin corte','Rústico','Sin HT','Azucarlito','small'),
    ('Pallet','23',null,'120 x 100','Conaprole|Ghelfa Alimentos|Ghelfa Jugos|Granja Pocha|Labrezza','Mercosur','9 tacos',null,null,'Con corte','Rústico','Con HT',null,'small'),
    ('Pallet','24','catalogo-20','120 x 100','CRUFI','Doble entrada','9 tacos',null,null,null,'Rústico','Sin HT','Crufi','small'),
    ('Pallet','30','catalogo-15','120 x 100','Ghelfa Alimentos|Ghelfa Jugos','Mercosur','9 tacos',null,null,'Con corte','Rústico','Sin HT',null,'small'),
    ('Pallet','34',null,'120 x 100','Granja Pocha','Doble entrada','9 tacos',null,'Punto Rojo','Sin corte','Rústico','Sin HT',null,'small'),
    ('Pallet','36',null,'120 x 100','Labrezza','Mercosur','Taco fino',null,null,null,null,'Con HT',null,'small'),
    ('Pallet','37','catalogo-19','120 x 100','Molinos San José','Mercosur','9 tacos',null,null,'Con corte','Rebaje en todas las tablas del piso','Sin HT','MSJ','small'),
    ('Pallet','38',null,'120 x 100','Noridel','Citrus','9 tacos','Reforzado','N° 1',null,null,'Con HT',null,null),
    ('Pallet','39','catalogo-25','120 x 100','Pamer','Mercosur','9 tacos','Reforzado',null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','40','catalogo-26','120 x 100','Pamer','Mercosur','9 tacos','Reforzado',null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','43',null,'120 x 100','Proquimur','Mercosur 20 mm','9 tacos','Reforzado','Pintado','Con corte','Rústico','Sin HT',null,'small'),
    ('Pallet','44','catalogo-16','120 x 100','Proquimur','Mercosur 20 mm','9 tacos','Reforzado','Pintado','Con corte','Rústico','Con HT',null,'small'),
    ('Pallet','45','catalogo-6','120 x 100','Sanducitrus SRL','Citrus','8 tacos',null,'N° 1',null,'Rústico','Con HT',null,'small'),
    ('Pallet','46','catalogo-30','120 x 112','Frutura Uruguay S.A. BIC','Citrus','Taco corrido',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','47','producto-1793245213327-29c606','120 x 120','Pamer','Doble entrada','9 tacos',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','48','catalogo-32','120 x 120','Pamer','Doble entrada','9 tacos',null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','49','catalogo-34','120 x 120','San Miguel','Citrus','Taco corrido',null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','50','catalogo-35','120 x 120','San Miguel','Citrus','Taco corrido','Reforzado',null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','51','catalogo-36','120 x 130','Forestal Oriental','Doble entrada','9 tacos',null,null,'Sin corte','Rústico','Sin HT',null,'small'),
    ('Pallet','52','producto-1793245212240-4f09ba','120 x 80','Pamer','Doble entrada','9 tacos',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','53','producto-1793245212472-120034','120 x 80','Pamer','Doble entrada','9 tacos',null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','54','catalogo-40','120 x 80','Noridel','Citrus','9 tacos',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','55','producto-1793245212686-8bf9cc','120 x 90','Pamer','Doble entrada','9 tacos',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','56','catalogo-42','120 x 90','Pamer','Doble entrada','9 tacos',null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','57','catalogo-43','121 x 103','Azucitrus','Citrus','9 tacos',null,'N° 3 Punto Azul',null,'Rústico','Con HT',null,'small'),
    ('Pallet','58','catalogo-44','122 x 102','Antonio de Souza e Hijos|Frutos de Chapicuy Ltda.|Frutura Uruguay S.A. BIC','Citrus','9 tacos',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','59','catalogo-48','122 x 102','Azucitrus','Citrus','9 tacos','Reforzado','N° 6',null,'Rústico','Con HT',null,'small'),
    ('Pallet','60','catalogo-45','122 x 102','Forbel','Citrus','9 tacos',null,'Punto Azul',null,'Rústico','Con HT',null,'small'),
    ('Pallet','63','catalogo-47','122 x 102','Noridel','Citrus','9 tacos','Reforzado','Punto Negro',null,'Rústico','Con HT',null,'small'),
    ('Pallet','64',null,'122 x 102','Noridel','Citrus','9 tacos',null,'Punto Rojo',null,'Rústico','Con HT',null,'small'),
    ('Pallet','65','catalogo-49','140 x 120','Pamer','Doble entrada','9 tacos','7 tablas',null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','66','producto-1793245213528-b4b88d','140 x 120','Pamer','Doble entrada','9 tacos','7 tablas',null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','67','producto-1793245213931-af9dce','145 x 100','Pamer','Doble entrada','9 tacos',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','68',null,'145 x 100','Pamer','Doble entrada','9 tacos',null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','69',null,'145 x 100','Pamer','Doble entrada','9 tacos','Reforzado',null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','70',null,'145 x 100','Pamer','Doble entrada','9 tacos','Reforzado',null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','71','producto-1793245213736-87d749','145 x 80','Pamer','Doble entrada','9 tacos','Reforzado',null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','72','catalogo-55','145 x 80','Pamer','Doble entrada','9 tacos','Reforzado',null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','73','producto-1793245214377-491cd6','160 x 110','Pamer','Simple entrada','Taco corrido',null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','74',null,'160 x 110','Pamer','Simple entrada','Taco corrido',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','75','producto-1793245214578-26634f','216 x 110','Pamer','Simple entrada','Taco corrido',null,null,null,'Rústico','Con HT',null,'small'),
    ('Pallet','76','producto-1793245214788-978630','216 x 110','Pamer','Simple entrada','Taco corrido',null,null,null,'Rústico','Sin HT',null,'small'),
    ('Pallet','77',null,'220 x 116','Conaprole','Simple entrada','Taco corrido',null,null,'Con corte','Rústico','Con HT',null,'large'),
    ('Pallet','78',null,'220 x 117','Alimentos Fray Bentos','Simple entrada','Taco corrido',null,null,'Sin corte','Rústico','Con HT',null,'large'),
    ('Pallet','79',null,'220 x 120','Molinos San José','Simple entrada','Taco corrido',null,null,null,null,'Sin HT','MSJ','large'),
    ('Bin','101',null,'120 x 100','Azucitrus','x3','9 tacos',null,null,null,'Cepillado','Con HT',null,'small'),
    ('Bin','102',null,'120 x 100','Azucitrus','x2','9 tacos',null,null,null,'Cepillado','Con HT',null,'large'),
    ('Bin','103',null,'115 x 115','Azucitrus','Chacra','Taco corrido','Reforzado',null,null,'Cepillado','Sin HT','Azucitrus + Año','small'),
    ('Bin','104',null,'120 x 100','Forbel','x3','9 tacos',null,null,null,'Cepillado','Con HT','Forbel','small'),
    ('Bin','105',null,'120 x 100','Noridel','x3','9 tacos',null,null,null,'Cepillado','Con HT','Noridel','small'),
    ('Bin','106',null,'114 x 114','Noridel','Chacra','Taco corrido','Reforzado',null,null,'Cepillado','Sin HT','Noridel','small'),
    ('Bin','107',null,'120 x 100','Frutura Uruguay S.A. BIC','x3','9 tacos',null,null,null,'Cepillado','Con HT','Frutura','small'),
    ('Piso','201',null,'120 x 100','Azucarlito',null,null,null,null,null,'Rústico','Sin HT',null,'small'),
    ('Piso','202',null,'132 x 105','Granja Pocha',null,null,null,null,'Con corte','Rústico','Sin HT',null,'small'),
    ('Piso','203',null,'115 x 115','Aluminio del Uruguay',null,null,null,null,null,'Rústico','Con HT',null,'small'),
    ('Piso','204',null,'115 x 115','Aluminio del Uruguay',null,null,null,null,null,'Rústico','Sin HT',null,'small'),
    ('Piso','205',null,'100 x 120','Aluminio del Uruguay',null,null,null,null,null,'Rústico','Con HT',null,'small'),
    ('Piso','206',null,'100 x 120','Aluminio del Uruguay',null,null,null,null,null,'Rústico','Sin HT',null,'small')
    ) as t(kind, code, id, measure, clients, modelo, taco, refuerzo, ident, corte, term, trat, logo, size)
  loop
    v_attrs := public.clean_product_attributes(jsonb_strip_nulls(jsonb_build_object(
      'modelo', r.modelo, 'taco', r.taco, 'refuerzo', r.refuerzo, 'identificacion', r.ident,
      'corte-esquina', r.corte, 'terminacion', r.term, 'tratamiento', r.trat, 'logo-propio', r.logo)));
    v_key := public.product_identity_key(r.kind, r.measure, v_attrs);
    v_name := concat_ws(' · ', r.kind, r.measure, r.modelo, r.taco, r.refuerzo, r.ident, r.corte, r.term, r.trat, r.logo);
    if r.id is null then
      v_id := 'planilla-' || lower(r.kind) || '-' || r.code;
      insert into public.products(id, kind, measure, height_cm, requires_treatment, code, stock_name, attributes, identity_key)
      values (v_id, r.kind, r.measure, case when r.kind = 'Pallet' then 10 end, coalesce(r.trat = 'Con HT', false), r.code, v_name, v_attrs, v_key);
    else
      v_id := r.id;
      update public.products set measure = r.measure, requires_treatment = coalesce(r.trat = 'Con HT', false),
        code = r.code, stock_name = v_name, attributes = v_attrs, identity_key = v_key, stock_active = true
      where id = v_id and kind = r.kind;
      if not found then raise exception 'No existe el producto %', v_id; end if;
    end if;
    v_ids := v_ids || v_id;

    select array_agg(c.id) into v_clients from public.clients c where c.name = any(string_to_array(r.clients, '|'));
    if coalesce(cardinality(v_clients), 0) <> cardinality(string_to_array(r.clients, '|')) then
      raise exception 'Cliente sin correspondencia en código %: %', r.code, r.clients;
    end if;
    perform public.set_product_clients_v1(v_id, v_clients);

    delete from public.logistics_product_classes where product_id = v_id;
    -- Sólo se guarda el tamaño manual cuando difiere del automático (hasta 1,20 m² es chico).
    if r.size is not null and (r.kind <> 'Pallet' or r.size <> (
      case when replace(split_part(r.measure, ' x ', 1), ',', '.')::numeric * replace(split_part(r.measure, ' x ', 2), ',', '.')::numeric <= 12000
           then 'small' else 'large' end)) then
      insert into public.logistics_product_classes(product_id, pallet_class, reason) values (v_id, r.size, 'Planilla PRODUCTOS');
    end if;
  end loop;

  -- Fuera de la planilla: se ocultan del catálogo y se conservan pedidos y stock.
  for r in select id, kind, measure, attributes from public.products where id <> all(v_ids) loop
    perform public.set_product_clients_v1(r.id, array[]::text[]);
    update public.products set stock_active = false, commercial_active = false,
      identity_key = public.product_identity_key(r.kind, r.measure, r.attributes) where id = r.id;
  end loop;

  update public.product_levels l set options = v.options, updated_at = now()
  from (values
    ('medida', '["100 x 80","100 x 100","100 x 120","106 x 106","113 x 113","114 x 114","115 x 115","116 x 116","116,5 x 114","119 x 106","120 x 80","120 x 90","120 x 100","120 x 112","120 x 120","120 x 130","121 x 103","122 x 102","132 x 105","140 x 120","145 x 80","145 x 100","160 x 110","216 x 110","220 x 116","220 x 117","220 x 120"]'::jsonb),
    ('modelo', '["Mercosur","Mercosur 20 mm","Simple entrada","Doble entrada","Citrus","Adium","x2","x3","Chacra"]'),
    ('taco', '["9 tacos","8 tacos","Taco fino","Taco corrido"]'),
    ('refuerzo', '["Liviano","Reforzado","7 tablas"]'),
    ('identificacion', '["N° 1","N° 3","N° 6","Punto Azul","Punto Rojo","Punto Negro","N° 3 Punto Azul","Pintado"]'),
    ('corte-esquina', '["Con corte","Sin corte","Con corte en maquina"]'),
    ('terminacion', '["Cepillado","Rebaje en todas las tablas del piso","Rústico"]'),
    ('tratamiento', '["Sin HT","Con HT"]'),
    ('logo-propio', '["Azucarlito","Crufi","MSJ","Azucitrus + Año","Forbel","Noridel","Frutura"]')
  ) as v(id, options) where l.id = v.id;

  -- Controles: si algo no cierra, se deshace todo.
  select count(*) into v_n from public.products where stock_active;
  if v_n <> 77 then raise exception 'Productos activos esperados 77, hay %', v_n; end if;
  select count(*) into v_n from public.products where not stock_active;
  if v_n <> 5 then raise exception 'Productos ocultos esperados 5, hay %', v_n; end if;
  select count(*) into v_n from public.client_products cp join public.products p on p.id = cp.product_id where cp.active and p.stock_active;
  if v_n <> 92 then raise exception 'Vínculos esperados 92 (79+7+6), hay %', v_n; end if;
  if (select count(*) from public.order_lines) <> v_lines or (select count(*) from public.stock_movements) <> v_moves then
    raise exception 'Cambió la cantidad de líneas de pedido o movimientos de stock';
  end if;
end
$load$;
