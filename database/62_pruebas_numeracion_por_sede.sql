/* ============================================================================
   62 · PRUEBAS · NUMERACIÓN DE FACTURAS POR SEDE

       psql "<conexión>" -v ON_ERROR_STOP=1 -f database/62_pruebas_numeracion_por_sede.sql

   Se deshace sola. Tiene que salir «TODAS LAS PRUEBAS DE NUMERACIÓN POR SEDE PASARON».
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

/* Vende un ala en la sede y devuelve el número de factura */
CREATE FUNCTION pg_temp.vender(p_unidad INT, p_prod INT, p_usuario INT) RETURNS VARCHAR LANGUAGE plpgsql AS $$
DECLARE v_ped BIGINT; v_cod VARCHAR;
BEGIN
  CALL api.sp_crear_pedido(p_unidad_id => p_unidad, p_tipo => 'mostrador', p_metodo_pago => 'efectivo',
       p_items => jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', 1)), p_usuario_id => p_usuario,
       p_pedido_id => v_ped, p_codigo => v_cod);
  RETURN v_cod;
END $$;

DO $$
DECLARE
  v_emp INT; v_otra INT; v_u1 INT; v_u2 INT; v_u3 INT; v_uo INT; v_cat INT; v_prod INT; v_admin INT; v_mesero INT;
  v_r JSONB; v_a VARCHAR; v_b VARCHAR; v_c VARCHAR; v_d VARCHAR; v_n INT; v_borradas INT;
BEGIN
  INSERT INTO core.empresas (codigo, nombre_comercial) VALUES ('empresa_t62', 'T62') RETURNING id INTO v_emp;
  INSERT INTO core.empresas (codigo, nombre_comercial) VALUES ('empresa_t62b', 'T62 otra') RETURNING id INTO v_otra;
  INSERT INTO core.empresa_modulos (empresa_id, modulo_id, activo) SELECT v_emp, id, TRUE FROM core.modulos;
  INSERT INTO core.consecutivos (empresa_id, tipo, ultimo_numero, digitos) VALUES (v_emp, 'pedido', 866, 5);
  INSERT INTO core.empresa_metodos_pago (empresa_id, metodo_pago_id, activo)
  SELECT v_emp, id, TRUE FROM core.metodos_pago WHERE codigo = 'efectivo';
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto)
  VALUES (v_emp, (SELECT id FROM core.tipos_negocio ORDER BY id LIMIT 1), 'T62 · Principal', 'P') RETURNING id INTO v_u1;
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto)
  VALUES (v_emp, (SELECT id FROM core.tipos_negocio ORDER BY id LIMIT 1), 'T62 · Sede 2', 'S2') RETURNING id INTO v_u2;
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto)
  VALUES (v_emp, (SELECT id FROM core.tipos_negocio ORDER BY id LIMIT 1), 'T62 · Sede 3', 'S3') RETURNING id INTO v_u3;
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto)
  VALUES (v_otra, (SELECT id FROM core.tipos_negocio ORDER BY id LIMIT 1), 'T62 · Ajena', 'X') RETURNING id INTO v_uo;
  INSERT INTO core.categorias (empresa_id, nombre) VALUES (v_emp, 'Pollo') RETURNING id INTO v_cat;
  INSERT INTO core.productos (empresa_id, categoria_id, codigo, nombre, precio, requiere_preparacion)
  VALUES (v_emp, v_cat, 'T62-A', 'Ala', 10000, FALSE) RETURNING id INTO v_prod;
  INSERT INTO core.producto_unidades (producto_id, unidad_id) VALUES (v_prod, v_u1), (v_prod, v_u2), (v_prod, v_u3);

  INSERT INTO core.usuarios (empresa_id, rol_id, nombre, usuario, pin_hash)
  VALUES (v_emp, (SELECT id FROM core.roles WHERE codigo = 'admin'), 'Admin T62', 't62.admin', core.fn_hash_pin('1111'))
  RETURNING id INTO v_admin;
  INSERT INTO core.usuarios (empresa_id, rol_id, nombre, usuario, pin_hash)
  VALUES (v_emp, (SELECT id FROM core.roles WHERE codigo = 'mesero'), 'Mesero T62', 't62.mesero', core.fn_hash_pin('2222'))
  RETURNING id INTO v_mesero;

  /* 1 · Sin prefijo, todo sigue como hoy: un solo contador de la empresa */
  v_a := pg_temp.vender(v_u1, v_prod, v_admin);
  v_b := pg_temp.vender(v_u2, v_prod, v_admin);
  PERFORM pg_temp.anotar(v_a = '00867' AND v_b = '00868', 'sin prefijo: las dos sedes siguen el contador de la empresa', v_a || ' · ' || v_b);

  /* 2 · Ponerle prefijo a la sede 2 (escrito a la ligera: « s2 ») */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.configurar_prefijo_factura(%s, ' s2 ')$s$, v_u2));
  PERFORM pg_temp.anotar(v_r ->> 'prefijo_factura' = 'S2', 'el prefijo se guarda limpio (S2) y sale en rest.unidades', v_r::TEXT);

  /* 3 · La sede 2 arranca su propia cuenta; la principal sigue la suya */
  v_a := pg_temp.vender(v_u2, v_prod, v_admin);
  v_b := pg_temp.vender(v_u2, v_prod, v_admin);
  v_c := pg_temp.vender(v_u1, v_prod, v_admin);
  PERFORM pg_temp.anotar(v_a = 'S2-00001' AND v_b = 'S2-00002', 'la sede 2 factura S2-00001, S2-00002', v_a || ' · ' || v_b);
  PERFORM pg_temp.anotar(v_c = '00869', 'la principal sigue en 00869 (no se salta números)', v_c);

  /* 4 · Lo ya facturado no cambió de número */
  PERFORM pg_temp.anotar((SELECT count(*) FROM core.pedidos WHERE empresa_id = v_emp AND codigo IN ('00867', '00868')) = 2,
                         'lo facturado antes conserva su número', '');

  /* 5 · Otra sede con su propio prefijo: contadores independientes */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.configurar_prefijo_factura(%s, 'S3')$s$, v_u3));
  v_d := pg_temp.vender(v_u3, v_prod, v_admin);
  v_a := pg_temp.vender(v_u2, v_prod, v_admin);
  PERFORM pg_temp.anotar(v_d = 'S3-00001' AND v_a = 'S2-00003', 'S3 arranca en 1 y no mueve el contador de S2', v_d || ' · ' || v_a);

  /* 6 · Un prefijo ya usado en la empresa no se deja; malo de forma tampoco */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.configurar_prefijo_factura(%s, 's-2')$s$, v_u3));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%ya lo usa T62 · Sede 2%', 'no se repite el prefijo de otra sede', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.configurar_prefijo_factura(%s, 'SEDE2')$s$, v_u3));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%1 a 4 letras%', 'el prefijo es de 1 a 4 letras o números', v_r::TEXT);

  /* 7 · Permisos: un mesero no la cambia; otra empresa tampoco */
  v_r := pg_temp.app(v_mesero, v_emp, format($s$SELECT rest.configurar_prefijo_factura(%s, 'ZZ')$s$, v_u2));
  PERFORM pg_temp.anotar(v_r ? 'error' AND (SELECT prefijo_factura FROM core.unidades WHERE id = v_u2) = 'S2',
                         'un mesero no cambia la numeración', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.configurar_prefijo_factura(%s, 'ZZ')$s$, v_uo));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%no es de esta empresa%', 'no se toca la sede de otra empresa', v_r::TEXT);

  /* 8 · El cliente sigue su pedido escribiendo «s2-3», «S2 3» o el número completo */
  PERFORM pg_temp.anotar(core.fn_normalizar_codigo_pedido(v_emp, 's2-3') = 'S2-00003'
                         AND core.fn_normalizar_codigo_pedido(v_emp, '#S2 3') = 'S2-00003'
                         AND core.fn_normalizar_codigo_pedido(v_emp, 'S2-00003') = 'S2-00003'
                         AND core.fn_normalizar_codigo_pedido(v_emp, '869') = '00869',
                         'el número escrito a la ligera se entiende', core.fn_normalizar_codigo_pedido(v_emp, 's2-3'));
  v_r := rest.seguimiento('s2-3', 'empresa_t62');
  PERFORM pg_temp.anotar(v_r ->> 'codigo' = 'S2-00003', 'seguimiento por número con prefijo', COALESCE(v_r ->> 'codigo', 'no lo encontró'));

  /* 9 · Quitar el prefijo: la sede vuelve al contador de la empresa */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.configurar_prefijo_factura(%s, '')$s$, v_u3));
  v_d := pg_temp.vender(v_u3, v_prod, v_admin);
  PERFORM pg_temp.anotar(v_r ->> 'prefijo_factura' IS NULL AND v_d = '00870', 'sin prefijo vuelve a la numeración de la empresa', v_d);

  /* 10 · Ningún número repetido en la empresa */
  SELECT count(*) - count(DISTINCT codigo) INTO v_n FROM core.pedidos WHERE empresa_id = v_emp;
  PERFORM pg_temp.anotar(v_n = 0, 'ningún número de factura se repite', v_n::TEXT);

  /* 11 · Si el número ya existe (pedido cargado a mano), se lo salta */
  UPDATE core.consecutivos SET ultimo_numero = 3 WHERE empresa_id = v_emp AND tipo = 'pedido:' || v_u2;
  v_a := pg_temp.vender(v_u2, v_prod, v_admin);
  PERFORM pg_temp.anotar(v_a = 'S2-00004', 'un número ocupado no se repite: se salta', v_a);

  /* 12 · Borrar las facturas de prueba reinicia también el contador de la sede */
  CALL api.sp_borrar_facturas_prueba(v_emp, 'BORRAR', v_admin, v_borradas);
  v_a := pg_temp.vender(v_u2, v_prod, v_admin);
  v_c := pg_temp.vender(v_u1, v_prod, v_admin);
  PERFORM pg_temp.anotar(v_a = 'S2-00001' AND v_c = '00001', 'tras el borrado de pruebas, ambas numeraciones arrancan de nuevo', v_a || ' · ' || v_c);
END $$;

SELECT CASE WHEN ok THEN '✔' ELSE '✘ FALLA' END AS r, que, detalle FROM resultados ORDER BY ok, n;

DO $$
DECLARE v_mal INT; v_total INT;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_mal, v_total FROM resultados;
  IF v_mal = 0 THEN RAISE NOTICE 'TODAS LAS PRUEBAS DE NUMERACIÓN POR SEDE PASARON (% comprobaciones)', v_total;
  ELSE RAISE NOTICE '% DE % COMPROBACIONES FALLARON', v_mal, v_total; END IF;
END $$;

ROLLBACK;
