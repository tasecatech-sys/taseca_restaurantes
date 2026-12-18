/* ============================================================================
   75 · PRUEBAS · BODEGA POR SEDE

       psql "<conexión>" -v ON_ERROR_STOP=1 -f database/75_pruebas_bodega.sql

   Se deshace sola. Tiene que salir «TODAS LAS PRUEBAS DE BODEGA PASARON».
   ============================================================================ */
\pset pager off
BEGIN;

CREATE TEMP TABLE resultados (n SERIAL, ok BOOLEAN, que TEXT, detalle TEXT);

CREATE FUNCTION pg_temp.anotar(p_ok BOOLEAN, p_que TEXT, p_detalle TEXT DEFAULT '') RETURNS VOID LANGUAGE sql AS $$
  INSERT INTO resultados (ok, que, detalle) VALUES (COALESCE(p_ok, FALSE), p_que, p_detalle); $$;

CREATE FUNCTION pg_temp.app(p_usuario INT, p_empresa INT, p_sql TEXT) RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE v JSONB;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'taseca_app', 'usuario_id', p_usuario, 'empresa_id', p_empresa)::TEXT, TRUE);
  SET LOCAL ROLE taseca_app;
  EXECUTE p_sql INTO v;
  RESET ROLE;
  RETURN v;
EXCEPTION WHEN OTHERS THEN
  RESET ROLE;
  RETURN jsonb_build_object('error', SQLERRM);
END $$;

/* Stock del punto de venta, saldo de bodega y EN de hoy (lo que ve el cruce) */
CREATE FUNCTION pg_temp.stock(p_unidad INT, p_codigo TEXT) RETURNS NUMERIC LANGUAGE sql AS $$
  SELECT iu.stock_actual FROM core.insumo_unidades iu JOIN core.insumos i ON i.id = iu.insumo_id
   WHERE iu.unidad_id = p_unidad AND i.codigo = p_codigo; $$;
CREATE FUNCTION pg_temp.bod(p_unidad INT, p_codigo TEXT) RETURNS NUMERIC LANGUAGE sql AS $$
  SELECT core.fn_saldo_bodega(iu.id) FROM core.insumo_unidades iu JOIN core.insumos i ON i.id = iu.insumo_id
   WHERE iu.unidad_id = p_unidad AND i.codigo = p_codigo; $$;
CREATE FUNCTION pg_temp.en(p_unidad INT, p_codigo TEXT, p_fecha DATE) RETURNS NUMERIC LANGUAGE sql AS $$
  SELECT core.fn_en_insumo(iu.id, p_fecha - 1, p_fecha) FROM core.insumo_unidades iu JOIN core.insumos i ON i.id = iu.insumo_id
   WHERE iu.unidad_id = p_unidad AND i.codigo = p_codigo; $$;

DO $$
DECLARE
  v_emp INT; v_s1 INT; v_s2 INT; v_admin INT; v_mesero INT; v_cati INT; v_desp INT;
  v_pech INT; v_ala INT; v_hoy DATE; v_r JSONB; v_txt TEXT; v_compra BIGINT; v_mov BIGINT; v_f JSONB;
  v_com INT := (SELECT id FROM core.areas_inventario WHERE codigo = 'comidas');
  v_um  INT := (SELECT id FROM core.unidades_medida ORDER BY id LIMIT 1);
  v_tn  INT := (SELECT id FROM core.tipos_negocio ORDER BY id LIMIT 1);
BEGIN
  INSERT INTO core.empresas (codigo, nombre_comercial) VALUES ('empresa_t75', 'T75') RETURNING id INTO v_emp;
  INSERT INTO core.empresa_modulos (empresa_id, modulo_id, activo) SELECT v_emp, id, TRUE FROM core.modulos;
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto) VALUES (v_emp, v_tn, 'T75 · Principal', 'P') RETURNING id INTO v_s1;
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto) VALUES (v_emp, v_tn, 'T75 · Sede 2', 'S2') RETURNING id INTO v_s2;
  INSERT INTO core.categorias_insumo (empresa_id, nombre) VALUES (v_emp, 'Pollo') RETURNING id INTO v_cati;
  INSERT INTO core.insumos (empresa_id, categoria_insumo_id, area_id, unidad_medida_id, codigo, nombre)
  VALUES (v_emp, v_cati, v_com, v_um, 'T75PECH', 'Pechuga') RETURNING id INTO v_pech;
  INSERT INTO core.insumos (empresa_id, categoria_insumo_id, area_id, unidad_medida_id, codigo, nombre)
  VALUES (v_emp, v_cati, v_com, v_um, 'T75ALA', 'Ala') RETURNING id INTO v_ala;
  INSERT INTO core.insumo_unidades (insumo_id, unidad_id, stock_actual)
  VALUES (v_pech, v_s1, 10), (v_pech, v_s2, 0), (v_ala, v_s1, 10), (v_ala, v_s2, 0);
  INSERT INTO core.despieces (empresa_id, nombre) VALUES (v_emp, 'Pollo entero') RETURNING id INTO v_desp;
  INSERT INTO core.despiece_componentes (despiece_id, insumo_id, cantidad) VALUES (v_desp, v_pech, 2), (v_desp, v_ala, 2);
  INSERT INTO core.usuarios (empresa_id, rol_id, nombre, usuario, pin_hash)
  VALUES (v_emp, (SELECT id FROM core.roles WHERE codigo = 'admin'), 'Admin T75', 't75.admin', core.fn_hash_pin('1111'))
  RETURNING id INTO v_admin;
  INSERT INTO core.usuarios (empresa_id, rol_id, nombre, usuario, pin_hash)
  VALUES (v_emp, (SELECT id FROM core.roles WHERE codigo = 'mesero'), 'Mesero T75', 't75.mesero', core.fn_hash_pin('2222'))
  RETURNING id INTO v_mesero;
  v_hoy := core.fn_fecha_operativa(v_emp, now());

  /* 1 · Sin bodega, todo sigue igual */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_entrada('{"unidad_id":%s,"codigo":"T75PECH","tipo":"compra","cantidad":5,"fecha":"%s"}')$s$, v_s1, v_hoy));
  PERFORM pg_temp.anotar(pg_temp.stock(v_s1, 'T75PECH') = 15 AND pg_temp.en(v_s1, 'T75PECH', v_hoy) = 5 AND pg_temp.bod(v_s1, 'T75PECH') = 0,
                         'sin bodega la compra entra al punto de venta, como siempre', COALESCE(v_r ->> 'error', ''));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.mover_bodega('{"unidad_id":%s,"fecha":"%s","codigo":"T75PECH","cantidad":1}')$s$, v_s1, v_hoy));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%no trabaja con bodega%', 'sin bodega no se puede sacar de bodega', v_r::TEXT);

  /* 2 · Encender: sólo con permiso de configurar sedes */
  v_r := pg_temp.app(v_mesero, v_emp, format($s$SELECT rest.configurar_bodega(%s, TRUE)$s$, v_s1));
  PERFORM pg_temp.anotar(v_r ? 'error', 'un mesero no enciende la bodega', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.configurar_bodega(%s, TRUE)$s$, v_s1));
  PERFORM pg_temp.anotar((v_r ->> 'usa_bodega')::BOOLEAN, 'el admin la enciende y la sede lo muestra', v_r::TEXT);

  /* 3 · La compra entra a bodega: no toca el punto de venta ni el cruce */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_entrada('{"unidad_id":%s,"codigo":"T75PECH","tipo":"compra","cantidad":100,"fecha":"%s"}')$s$, v_s1, v_hoy));
  v_compra := (v_r ->> 'entrada_id')::BIGINT;
  PERFORM pg_temp.anotar(pg_temp.bod(v_s1, 'T75PECH') = 100 AND pg_temp.stock(v_s1, 'T75PECH') = 15 AND pg_temp.en(v_s1, 'T75PECH', v_hoy) = 5
                         AND (v_r ->> 'en_bodega')::BOOLEAN,
                         'la compra de 100 queda en bodega', COALESCE(v_r ->> 'error', '') || ' bod=' || pg_temp.bod(v_s1, 'T75PECH'));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_entrada('{"unidad_id":%s,"codigo":"T75PECH","tipo":"ajuste","cantidad":2,"fecha":"%s"}')$s$, v_s1, v_hoy));
  PERFORM pg_temp.anotar(pg_temp.bod(v_s1, 'T75PECH') = 100 AND pg_temp.en(v_s1, 'T75PECH', v_hoy) = 7,
                         'un ajuste va al punto de venta, no a bodega', COALESCE(v_r ->> 'error', ''));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_entrada('{"unidad_id":%s,"codigo":"T75PECH","tipo":"bodega_salida","cantidad":2,"fecha":"%s"}')$s$, v_s1, v_hoy));
  PERFORM pg_temp.anotar(v_r ? 'error', 'los tipos de bodega no se registran a mano', v_r::TEXT);

  /* 4 · Contar la bodega (saldo inicial): ajusta la diferencia */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.contar_bodega('{"unidad_id":%s,"fecha":"%s","conteos":[{"codigo":"T75PECH","cantidad":120},{"codigo":"T75ALA","cantidad":40}]}')$s$, v_s1, v_hoy));
  PERFORM pg_temp.anotar((v_r ->> 'ajustados')::INT = 2 AND pg_temp.bod(v_s1, 'T75PECH') = 120 AND pg_temp.bod(v_s1, 'T75ALA') = 40
                         AND pg_temp.stock(v_s1, 'T75ALA') = 10,
                         'el conteo deja la bodega en lo contado (120 y 40)', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.contar_bodega('{"unidad_id":%s,"fecha":"%s","conteos":[{"codigo":"T75PECH","cantidad":120}]}')$s$, v_s1, v_hoy));
  PERFORM pg_temp.anotar((v_r ->> 'ajustados')::INT = 0, 'contar lo mismo no ajusta nada', v_r::TEXT);
  v_r := pg_temp.app(v_mesero, v_emp, format($s$SELECT rest.contar_bodega('{"unidad_id":%s,"fecha":"%s","conteos":[{"codigo":"T75PECH","cantidad":1}]}')$s$, v_s1, v_hoy));
  PERFORM pg_temp.anotar(v_r ? 'error', 'un mesero no cuenta la bodega', v_r::TEXT);

  /* 5 · Sacar para vender: −N en bodega, +N en el punto de venta (y en el cruce) */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.mover_bodega('{"unidad_id":%s,"fecha":"%s","codigo":"t75pech","cantidad":50}')$s$, v_s1, v_hoy));
  v_mov := (v_r ->> 'movimiento_bodega')::BIGINT;
  PERFORM pg_temp.anotar(v_mov IS NOT NULL AND pg_temp.bod(v_s1, 'T75PECH') = 70 AND pg_temp.stock(v_s1, 'T75PECH') = 67
                         AND pg_temp.en(v_s1, 'T75PECH', v_hoy) = 57,
                         'sacar 50: bodega 70, el cruce recibe +50', COALESCE(v_r ->> 'error', '') || ' bod=' || pg_temp.bod(v_s1, 'T75PECH')
                         || ' stock=' || pg_temp.stock(v_s1, 'T75PECH') || ' en=' || pg_temp.en(v_s1, 'T75PECH', v_hoy));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.mover_bodega('{"unidad_id":%s,"fecha":"%s","codigo":"T75PECH","cantidad":71}')$s$, v_s1, v_hoy));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%sólo hay 70%', 'no se saca más de lo que hay en bodega', v_r::TEXT);
  v_r := pg_temp.app(v_mesero, v_emp, format($s$SELECT rest.mover_bodega('{"unidad_id":%s,"fecha":"%s","codigo":"T75PECH","cantidad":1}')$s$, v_s1, v_hoy));
  PERFORM pg_temp.anotar(v_r ? 'error', 'un mesero no saca de bodega', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.mover_bodega('{"unidad_id":%s,"fecha":"%s","codigo":"T75PECH","cantidad":1}')$s$, v_s1, v_hoy + 1));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%futura%', 'no se saca para una jornada futura', v_r::TEXT);

  /* 6 · Devolver a bodega */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.mover_bodega('{"unidad_id":%s,"fecha":"%s","codigo":"T75PECH","cantidad":10,"sentido":"devolver"}')$s$, v_s1, v_hoy));
  PERFORM pg_temp.anotar(pg_temp.bod(v_s1, 'T75PECH') = 80 AND pg_temp.stock(v_s1, 'T75PECH') = 57 AND pg_temp.en(v_s1, 'T75PECH', v_hoy) = 47,
                         'devolver 10: bodega 80, el cruce −10', COALESCE(v_r ->> 'error', ''));

  /* 7 · Sacar por despiece: 10 pollos = 20 pechugas y 20 alas */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.mover_bodega('{"unidad_id":%s,"fecha":"%s","despiece_id":%s,"cantidad":10}')$s$, v_s1, v_hoy, v_desp));
  PERFORM pg_temp.anotar(pg_temp.bod(v_s1, 'T75PECH') = 60 AND pg_temp.bod(v_s1, 'T75ALA') = 20
                         AND pg_temp.en(v_s1, 'T75ALA', v_hoy) = 20 AND jsonb_array_length(v_r -> 'entradas') = 4,
                         'sacar 10 pollos enteros: −20 pechugas y −20 alas de bodega', COALESCE(v_r ->> 'error', v_r::TEXT));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.mover_bodega('{"unidad_id":%s,"fecha":"%s","despiece_id":%s,"cantidad":11}')$s$, v_s1, v_hoy, v_desp));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%Ala%' AND pg_temp.bod(v_s1, 'T75PECH') = 60,
                         'un despiece sin alas suficientes no saca nada', v_r::TEXT);

  /* 8 · El resumen: inicial, entradas, salidas, ajustes, saldo */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.bodega_resumen(%s, %L, %L)$s$, v_s1, v_hoy, v_hoy));
  SELECT f INTO v_f FROM jsonb_array_elements(v_r -> 'filas') f WHERE f ->> 'codigo' = 'T75PECH';
  PERFORM pg_temp.anotar((v_f ->> 'inicial')::NUMERIC = 0 AND (v_f ->> 'entradas')::NUMERIC = 100 AND (v_f ->> 'ajustes')::NUMERIC = 20
                         AND (v_f ->> 'salidas')::NUMERIC = 60 AND (v_f ->> 'saldo')::NUMERIC = 60,
                         'resumen de pechuga: 0 + 100 compras + 20 conteo − 60 salidas = 60', COALESCE(v_r ->> 'error', v_f::TEXT));
  SELECT f INTO v_f FROM jsonb_array_elements(v_r -> 'filas') f WHERE f ->> 'codigo' = 'T75ALA';
  PERFORM pg_temp.anotar((v_f ->> 'inicial')::NUMERIC = 40 AND (v_f ->> 'ajustes')::NUMERIC = 0 AND (v_f ->> 'saldo')::NUMERIC = 20,
                         'el primer conteo del ala (40) sale como saldo inicial, no como ajuste', COALESCE(v_r ->> 'error', v_f::TEXT));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.bodega_resumen(%s, %L, %L)$s$, v_s1, v_hoy + 1, v_hoy + 1));
  SELECT f INTO v_f FROM jsonb_array_elements(v_r -> 'filas') f WHERE f ->> 'codigo' = 'T75PECH';
  PERFORM pg_temp.anotar((v_f ->> 'inicial')::NUMERIC = 60 AND (v_f ->> 'saldo')::NUMERIC = 60,
                         'al día siguiente, el saldo de hoy es el inicial', COALESCE(v_r ->> 'error', v_f::TEXT));

  /* 9 · El cruce sólo ve lo sacado */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.cruce_inventario(%s, %L, 'comidas')$s$, v_s1, v_hoy));
  SELECT f ->> 'EN' INTO v_txt FROM jsonb_array_elements(v_r -> 'filas') f WHERE f ->> 'codigo' = 'T75PECH';
  PERFORM pg_temp.anotar(v_txt::NUMERIC = 67, 'en el cruce la pechuga entra 5 + 2 + 50 − 10 + 20 = 67 (no las 100 compradas)',
                         COALESCE(v_r ->> 'error', v_txt));

  /* 10 · Eliminar un movimiento: se van sus dos mitades */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.anular_entrada(%s)$s$,
                     (SELECT min(id) FROM core.entradas_inventario WHERE movimiento_bodega = v_mov)));
  PERFORM pg_temp.anotar((v_r ->> 'entradas_anuladas')::INT = 2 AND pg_temp.bod(v_s1, 'T75PECH') = 110
                         AND pg_temp.stock(v_s1, 'T75PECH') = 27,
                         'eliminar la salida de 50: vuelve a bodega y sale del punto de venta',
                         COALESCE(v_r ->> 'error', v_r::TEXT) || ' bod=' || pg_temp.bod(v_s1, 'T75PECH') || ' stock=' || pg_temp.stock(v_s1, 'T75PECH'));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.corregir_entrada(%s, '{"cantidad":3}')$s$,
                     (SELECT max(id) FROM core.entradas_inventario WHERE movimiento_bodega IS NOT NULL AND anulada_en IS NULL)));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%movimiento de bodega%', 'un movimiento de bodega no se corrige: se elimina', v_r::TEXT);

  /* 11 · Una compra que ya salió no se puede eliminar */
  PERFORM pg_temp.app(v_admin, v_emp, format($s$SELECT rest.mover_bodega('{"unidad_id":%s,"fecha":"%s","codigo":"T75PECH","cantidad":100}')$s$, v_s1, v_hoy));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.anular_entrada(%s)$s$, v_compra));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%negativo%' AND pg_temp.bod(v_s1, 'T75PECH') = 10,
                         'eliminar la compra no deja la bodega en negativo', v_r::TEXT);

  /* 12 · Traslado: sale de la bodega de la sede que la tiene */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_traslado('{"origen_id":%s,"destino_id":%s,"fecha":"%s","codigo":"T75PECH","cantidad":4}')$s$, v_s1, v_s2, v_hoy));
  PERFORM pg_temp.anotar(pg_temp.bod(v_s1, 'T75PECH') = 6 AND pg_temp.stock(v_s2, 'T75PECH') = 4
                         AND pg_temp.en(v_s2, 'T75PECH', v_hoy) = 4,
                         'traslado de 4: salen de la bodega de la principal y entran a la sede 2', COALESCE(v_r ->> 'error', ''));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_traslado('{"origen_id":%s,"destino_id":%s,"fecha":"%s","codigo":"T75PECH","cantidad":7}')$s$, v_s1, v_s2, v_hoy));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%bodega%', 'no se traslada más de lo que hay en bodega', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_traslado('{"origen_id":%s,"destino_id":%s,"fecha":"%s","codigo":"T75ALA","cantidad":3}')$s$, v_s2, v_s1, v_hoy));
  PERFORM pg_temp.anotar(v_r ->> 'error' IS NULL AND pg_temp.bod(v_s1, 'T75ALA') = 23,
                         'lo que llega a una sede con bodega entra a su bodega', COALESCE(v_r ->> 'error', ''));

  /* 13 · Apagar: lo nuevo vuelve a entrar al punto de venta */
  PERFORM pg_temp.app(v_admin, v_emp, format($s$SELECT rest.configurar_bodega(%s, FALSE)$s$, v_s1));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_entrada('{"unidad_id":%s,"codigo":"T75ALA","tipo":"compra","cantidad":5,"fecha":"%s"}')$s$, v_s1, v_hoy));
  PERFORM pg_temp.anotar(NOT (v_r ->> 'en_bodega')::BOOLEAN AND pg_temp.bod(v_s1, 'T75ALA') = 23,
                         'con la bodega apagada la compra va al punto de venta', COALESCE(v_r ->> 'error', ''));

  /* 14 · La vista del cruce y el chequeo de integridad no se rompen */
  PERFORM pg_temp.anotar(position('en_bodega' IN pg_get_viewdef('api.v_cruce_inventario'::regclass)) > 0,
                         'api.v_cruce_inventario ignora la bodega');
  PERFORM pg_temp.anotar((SELECT count(*) FROM api.fn_chequeo_integridad()) > 0, 'el chequeo de integridad corre');
END $$;

SELECT CASE WHEN ok THEN '✔' ELSE '✘ FALLA' END AS r, que, detalle FROM resultados ORDER BY ok, n;

DO $$
DECLARE v_mal INT; v_total INT;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_mal, v_total FROM resultados;
  IF v_mal = 0 THEN RAISE NOTICE 'TODAS LAS PRUEBAS DE BODEGA PASARON (% comprobaciones)', v_total;
  ELSE RAISE NOTICE '% DE % COMPROBACIONES FALLARON', v_mal, v_total; END IF;
END $$;

ROLLBACK;
