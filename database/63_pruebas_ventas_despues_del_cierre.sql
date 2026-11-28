/* ============================================================================
   63 · PRUEBAS · LO VENDIDO DESPUÉS DEL CIERRE VA A LA JORNADA SIGUIENTE

       psql "<conexión>" -v ON_ERROR_STOP=1 -f database/63_pruebas_ventas_despues_del_cierre.sql

   Se deshace sola. Tiene que salir «TODAS LAS PRUEBAS DE VENTAS DESPUÉS DEL CIERRE PASARON».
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

/* Vende un producto y lo deja en la jornada y la hora que se diga (dentro
   de una transacción todo tendría la misma hora) */
CREATE FUNCTION pg_temp.vender(p_unidad INT, p_prod INT, p_usuario INT, p_fecha DATE, p_hora TIMESTAMPTZ) RETURNS BIGINT LANGUAGE plpgsql AS $$
DECLARE v_ped BIGINT; v_cod VARCHAR;
BEGIN
  CALL api.sp_crear_pedido(p_unidad_id => p_unidad, p_tipo => 'mostrador', p_metodo_pago => 'efectivo',
       p_items => jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', 1)), p_usuario_id => p_usuario,
       p_pedido_id => v_ped, p_codigo => v_cod);
  SET LOCAL session_replication_role = replica;   -- sólo en la prueba: fecha y hora a la medida
  UPDATE core.pedidos SET fecha_operativa = p_fecha, creado_en = p_hora WHERE id = v_ped;
  SET LOCAL session_replication_role = origin;
  RETURN v_ped;
END $$;

/* Z de un insumo en la jornada que se diga, como la calcula el cruce */
CREATE FUNCTION pg_temp.z(p_cruce JSONB, p_codigo TEXT) RETURNS NUMERIC LANGUAGE sql AS $$
  SELECT (f ->> 'Z')::NUMERIC FROM jsonb_array_elements(p_cruce -> 'filas') f WHERE f ->> 'codigo' = p_codigo; $$;

DO $$
DECLARE
  v_emp INT; v_uni INT; v_admin INT; v_cat INT; v_cati INT; v_agua INT; v_papa INT; v_iu_agua INT; v_iu_papa INT;
  v_p_agua INT; v_p_combo INT; v_hoy DATE; v_f DATE; v_r JSONB; v_cierre BIGINT; v_n NUMERIC; v_txt TEXT;
  v_a1 BIGINT; v_a2 BIGINT; v_c1 BIGINT;
  v_bar INT := (SELECT id FROM core.areas_inventario WHERE codigo = 'bar');
  v_com INT := (SELECT id FROM core.areas_inventario WHERE codigo = 'comidas');
  v_um  INT := (SELECT id FROM core.unidades_medida ORDER BY id LIMIT 1);
BEGIN
  INSERT INTO core.empresas (codigo, nombre_comercial) VALUES ('empresa_t63', 'T63') RETURNING id INTO v_emp;
  INSERT INTO core.empresa_modulos (empresa_id, modulo_id, activo) SELECT v_emp, id, TRUE FROM core.modulos;
  INSERT INTO core.consecutivos (empresa_id, tipo, ultimo_numero, digitos) VALUES (v_emp, 'pedido', 0, 5);
  INSERT INTO core.empresa_metodos_pago (empresa_id, metodo_pago_id, activo)
  SELECT v_emp, id, TRUE FROM core.metodos_pago WHERE codigo = 'efectivo';
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto)
  VALUES (v_emp, (SELECT id FROM core.tipos_negocio ORDER BY id LIMIT 1), 'T63 · Sede', 'T63') RETURNING id INTO v_uni;
  INSERT INTO core.categorias_insumo (empresa_id, nombre) VALUES (v_emp, 'Varios') RETURNING id INTO v_cati;
  INSERT INTO core.insumos (empresa_id, categoria_insumo_id, area_id, unidad_medida_id, codigo, nombre)
  VALUES (v_emp, v_cati, v_bar, v_um, 'T63AGUA', 'Agua') RETURNING id INTO v_agua;
  INSERT INTO core.insumos (empresa_id, categoria_insumo_id, area_id, unidad_medida_id, codigo, nombre)
  VALUES (v_emp, v_cati, v_com, v_um, 'T63PAPA', 'Francesa') RETURNING id INTO v_papa;
  INSERT INTO core.insumo_unidades (insumo_id, unidad_id) VALUES (v_agua, v_uni) RETURNING id INTO v_iu_agua;
  INSERT INTO core.insumo_unidades (insumo_id, unidad_id) VALUES (v_papa, v_uni) RETURNING id INTO v_iu_papa;
  INSERT INTO core.categorias (empresa_id, nombre) VALUES (v_emp, 'Carta') RETURNING id INTO v_cat;
  INSERT INTO core.productos (empresa_id, categoria_id, codigo, nombre, precio, requiere_preparacion)
  VALUES (v_emp, v_cat, 'T63-AGUA', 'Agua', 3000, FALSE) RETURNING id INTO v_p_agua;
  INSERT INTO core.productos (empresa_id, categoria_id, codigo, nombre, precio, requiere_preparacion)
  VALUES (v_emp, v_cat, 'T63-COMBO', 'Francesa con agua', 8000, FALSE) RETURNING id INTO v_p_combo;
  INSERT INTO core.producto_unidades (producto_id, unidad_id) VALUES (v_p_agua, v_uni), (v_p_combo, v_uni);
  INSERT INTO core.producto_insumos (producto_id, insumo_id, cantidad)
  VALUES (v_p_agua, v_agua, 1), (v_p_combo, v_agua, 1), (v_p_combo, v_papa, 1);
  INSERT INTO core.usuarios (empresa_id, rol_id, nombre, usuario, pin_hash)
  VALUES (v_emp, (SELECT id FROM core.roles WHERE codigo = 'admin'), 'Admin T63', 't63.admin', core.fn_hash_pin('1111'))
  RETURNING id INTO v_admin;

  v_hoy := core.fn_fecha_operativa(v_emp, now());
  v_f   := v_hoy - 1;   -- la jornada de anoche

  /* Anoche: un agua ANTES del cierre del bar; el cierre; y después un
     agua y un combo (agua del bar + francesa de cocina, que no se cerró) */
  v_a1 := pg_temp.vender(v_uni, v_p_agua, v_admin, v_f, now() - interval '3 hours');
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_cierre('{"unidad_id": %s, "area": "bar", "fecha": "%s",
        "productos": [{"codigo": "T63AGUA", "saldo": 10}], "nuevo": true}')$s$, v_uni, v_f));
  v_cierre := (v_r ->> 'cierre_id')::BIGINT;
  SET LOCAL session_replication_role = replica;
  UPDATE core.cierres_inventario SET creado_en = now() - interval '2 hours' WHERE id = v_cierre;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.anotar(v_cierre IS NOT NULL, 'se registra el cierre del bar de anoche', COALESCE(v_r ->> 'error', ''));
  v_a2 := pg_temp.vender(v_uni, v_p_agua, v_admin, v_f, now() - interval '1 hour');
  v_c1 := pg_temp.vender(v_uni, v_p_combo, v_admin, v_f, now() - interval '1 hour');

  /* 1 · La regla */
  PERFORM pg_temp.anotar(core.fn_jornada_inventario(v_uni, v_bar, v_f, now() - interval '3 hours') = v_f
                         AND core.fn_jornada_inventario(v_uni, v_bar, v_f, now() - interval '1 hour') = v_hoy
                         AND core.fn_jornada_inventario(v_uni, v_com, v_f, now() - interval '1 hour') = v_f,
                         'antes del cierre: su jornada · después: la siguiente · área sin cierre: su jornada', '');

  /* 2 · La Z */
  v_n := core.fn_z_insumo(v_iu_agua, v_f - 1, v_f);
  PERFORM pg_temp.anotar(v_n = 1, 'Z del agua anoche: sólo la vendida antes del cierre', v_n::TEXT);
  v_n := core.fn_z_insumo(v_iu_agua, v_f, v_hoy);
  PERFORM pg_temp.anotar(v_n = 2, 'Z del agua hoy: las dos vendidas después del cierre (agua + combo)', v_n::TEXT);
  v_n := core.fn_z_insumo(v_iu_papa, v_f - 1, v_f);
  PERFORM pg_temp.anotar(v_n = 1, 'la francesa del combo sigue en anoche: cocina no se había cerrado', v_n::TEXT);
  PERFORM pg_temp.anotar((SELECT ventas FROM api.v_cruce_inventario WHERE cierre_id = v_cierre AND codigo = 'T63AGUA') = 1,
                         'el cruce del cierre guardado (vista) cuenta igual', '');
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.cruce_inventario(%s, %L, 'bar')$s$, v_uni, v_hoy));
  PERFORM pg_temp.anotar(pg_temp.z(v_r, 'T63AGUA') = 2, 'el cruce de hoy en pantalla trae las dos', COALESCE(v_r ->> 'error', pg_temp.z(v_r, 'T63AGUA')::TEXT));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT to_jsonb(count(*)) FROM api.v_cruce_inventario WHERE cierre_id = %s$s$, v_cierre));
  PERFORM pg_temp.anotar(v_r ->> 'error' IS NULL, 'la aplicación puede leer la vista del cruce', v_r::TEXT);

  /* 3 · La factura no cambia de día: su plata sigue en la caja de anoche */
  PERFORM pg_temp.anotar((SELECT fecha_operativa FROM core.pedidos WHERE id = v_a2) = v_f, 'la factura conserva su jornada', '');

  /* 4 · Anular lo vendido DESPUÉS del cierre: deja de contar y ya */
  CALL api.sp_anular_pedido(v_a2, 'Prueba después del cierre', v_admin);
  PERFORM pg_temp.anotar(NOT EXISTS (SELECT 1 FROM core.entradas_inventario WHERE pedido_id = v_a2)
                         AND (SELECT jornada_retorno FROM core.anulaciones WHERE pedido_id = v_a2) = v_f
                         AND core.fn_z_insumo(v_iu_agua, v_f, v_hoy) = 1,
                         'anulada después del cierre: sin entrada de retorno, sale de la Z de hoy (queda 1)',
                         core.fn_z_insumo(v_iu_agua, v_f, v_hoy)::TEXT);

  /* 5 · Anular lo vendido ANTES del cierre: el cierre no se toca, vuelve como entrada de hoy */
  CALL api.sp_anular_pedido(v_a1, 'Prueba antes del cierre', v_admin);
  SELECT string_agg(fecha_operativa || ' +' || cantidad, ' ') INTO v_txt FROM core.entradas_inventario WHERE pedido_id = v_a1;
  PERFORM pg_temp.anotar(v_txt = v_hoy || ' +1.00' AND core.fn_z_insumo(v_iu_agua, v_f - 1, v_f) = 1
                         AND (SELECT jornada_retorno FROM core.anulaciones WHERE pedido_id = v_a1) = v_hoy,
                         'anulada antes del cierre: sigue en la Z de anoche y vuelve como entrada de hoy', COALESCE(v_txt, 'sin entrada'));

  /* 6 · El combo (bar cerrado, cocina abierta) anulado: nada vuelve por entrada */
  CALL api.sp_anular_pedido(v_c1, 'Prueba combo', v_admin);
  PERFORM pg_temp.anotar(NOT EXISTS (SELECT 1 FROM core.entradas_inventario WHERE pedido_id = v_c1)
                         AND core.fn_z_insumo(v_iu_papa, v_f - 1, v_f) = 0
                         AND core.fn_z_insumo(v_iu_agua, v_f, v_hoy) = 0,
                         'combo anulado: la francesa sale de anoche y el agua de hoy, sin entradas', '');

  /* 7 · Un cierre de antes de la regla no corta: su cruce no cambia */
  PERFORM pg_temp.anotar((SELECT corta_ventas FROM core.cierres_inventario WHERE id = v_cierre),
                         'los cierres nuevos cortan las ventas', '');
  SET LOCAL session_replication_role = replica;
  UPDATE core.cierres_inventario SET corta_ventas = FALSE WHERE id = v_cierre;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.anotar(core.fn_jornada_inventario(v_uni, v_bar, v_f, now() - interval '1 hour') = v_f,
                         'un cierre anterior a la regla no mueve lo vendido después', '');
END $$;

SELECT CASE WHEN ok THEN '✔' ELSE '✘ FALLA' END AS r, que, detalle FROM resultados ORDER BY ok, n;

DO $$
DECLARE v_mal INT; v_total INT;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_mal, v_total FROM resultados;
  IF v_mal = 0 THEN RAISE NOTICE 'TODAS LAS PRUEBAS DE VENTAS DESPUÉS DEL CIERRE PASARON (% comprobaciones)', v_total;
  ELSE RAISE NOTICE '% DE % COMPROBACIONES FALLARON', v_mal, v_total; END IF;
END $$;

ROLLBACK;
