-- Las parrillas cargadas de la planilla se nombran «Parrilla», no con el tipo interno «Piso».
update public.products set stock_name = 'Parrilla' || substr(stock_name, 5) where kind = 'Piso' and stock_name like 'Piso · %';
