/* ============================================================================
   65 · PRUEBAS · MÉTODOS DE PAGO Y CUENTAS POR SEDE

       psql "<conexión>" -v ON_ERROR_STOP=1 -f database/65_pruebas_metodos_pago_por_sede.sql

   Se deshace sola. Tiene que salir «TODAS LAS PRUEBAS DE PAGOS POR SEDE PASARON».
   Monta su propia empresa con dos sedes: no depende de los datos que haya.
   (Las de la 61 suponían cuentas de toda la empresa; desde la 65 son por
   sede, y lo que probaban se prueba aquí sede por sede.)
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

CREATE FUNCTION pg_temp.de(p_r JSONB, p_metodo TEXT, p_campo TEXT) RETURNS NUMERIC LANGUAGE sql AS $$
  SELECT (c ->> p_campo)::NUMERIC FROM jsonb_array_elements(p_r -> 'cuentas') c WHERE c ->> 'metodo' = p_metodo; $$;

DO $$
DECLARE
  v_emp INT; v_u1 INT; v_u2 INT; v_cat INT; v_admin INT; v_cajera INT; v_prod INT; v_catg INT;
  v_hoy DATE; v_r JSONB; v_ped BIGINT; v_cod VARCHAR; v_txt TEXT;
  v_tn INT := (SELECT id FROM core.tipos_negocio ORDER BY id LIMIT 1);
  v_tn_cod TEXT := (SELECT codigo FROM core.tipos_negocio ORDER BY id LIMIT 1);
  v_davi INT := (SELECT id FROM core.metodos_pago WHERE codigo = 'daviplata');
BEGIN
  INSERT INTO core.empresas (codigo, nombre_comercial) VALUES ('empresa_t65', 'T65') RETURNING id INTO v_emp;
  INSERT INTO core.empresa_modulos (empresa_id, modulo_id, activo) SELECT v_emp, id, TRUE FROM core.modulos;
  INSERT INTO core.consecutivos (empresa_id, tipo, ultimo_numero, digitos) VALUES (v_emp, 'pedido', 0, 5);
  INSERT INTO core.empresa_metodos_pago (empresa_id, metodo_pago_id, activo)
  SELECT v_emp, id, TRUE FROM core.metodos_pago WHERE codigo IN ('efectivo', 'nequi', 'daviplata');
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto)
  VALUES (v_emp, v_tn, 'T65 · Sede 1', 'S1') RETURNING id INTO v_u1;
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto)
  VALUES (v_emp, v_tn, 'T65 · Sede 2', 'S2') RETURNING id INTO v_u2;
  INSERT INTO core.categorias (empresa_id, nombre) VALUES (v_emp, 'Pollo') RETURNING id INTO v_cat;
  INSERT INTO core.productos (empresa_id, categoria_id, codigo, nombre, precio, requiere_preparacion)
  VALUES (v_emp, v_cat, 'T65-A', 'Ala', 10000, FALSE) RETURNING id INTO v_prod;
  INSERT INTO core.producto_unidades (producto_id, unidad_id) VALUES (v_prod, v_u1), (v_prod, v_u2);
  INSERT INTO core.categorias_gasto (empresa_id, nombre) VALUES (v_emp, 'Varios') RETURNING id INTO v_catg;
  INSERT INTO core.usuarios (empresa_id, rol_id, nombre, usuario, pin_hash)
  VALUES (v_emp, (SELECT id FROM core.roles WHERE codigo = 'admin'), 'Admin T65', 't65.admin', core.fn_hash_pin('1111'))
  RETURNING id INTO v_admin;
  INSERT INTO core.usuarios (empresa_id, rol_id, nombre, usuario, pin_hash)
  VALUES (v_emp, (SELECT id FROM core.roles WHERE codigo = 'caja'), 'Cajera T65', 't65.caja', core.fn_hash_pin('2222'))
  RETURNING id INTO v_cajera;
  INSERT INTO core.usuario_unidades (usuario_id, unidad_id) VALUES (v_cajera, v_u2);
  v_hoy := core.fn_fecha_operativa(v_emp, now());

  /* 1 · La sede 2 apaga Daviplata y tiene su propio Nequi */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.guardar_unidad('{"unidad_id":%s,"nombre":"T65 · Sede 2","tipoNegocio":"%s","metodos_pago":[{"metodo":"daviplata","activo":false},{"metodo":"nequi","activo":true,"cuenta":" 3000000002 ","titular":"Sede Dos SAS"}]}')$s$, v_u2, v_tn_cod));
  SELECT metodos_pago::TEXT INTO v_txt FROM rest.unidades WHERE unidad_id = v_u2;
  PERFORM pg_temp.anotar(v_r ->> 'error' IS NULL
                         AND v_txt LIKE '%"cuenta": "3000000002"%' AND v_txt LIKE '%"titular": "Sede Dos SAS"%'
                         AND EXISTS (SELECT 1 FROM core.unidad_metodos_pago
                                      WHERE unidad_id = v_u2 AND metodo_pago_id = v_davi AND NOT activo),
                         'rest.unidades trae el Nequi propio de la sede 2 y su Daviplata apagado', COALESCE(v_r ->> 'error', v_txt));
  SELECT metodos_pago::TEXT INTO v_txt FROM rest.unidades WHERE unidad_id = v_u1;
  PERFORM pg_temp.anotar(v_txt = '[]', 'la sede 1 no tiene nada propio: es la de la empresa', v_txt);
  PERFORM pg_temp.anotar(NOT core.fn_metodo_en_unidad(v_u2, v_davi) AND core.fn_metodo_en_unidad(v_u1, v_davi),
                         'Daviplata se ofrece en la sede 1 y no en la 2');

  /* 2 · Un pedido con el método apagado en su sede no entra */
  BEGIN
    CALL api.sp_crear_pedido(p_unidad_id => v_u2, p_tipo => 'mostrador', p_metodo_pago => 'daviplata',
         p_items => jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 1)), p_usuario_id => v_admin,
         p_pedido_id => v_ped, p_codigo => v_cod);
    PERFORM pg_temp.anotar(FALSE, 'Daviplata en la sede 2: no');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.anotar(SQLERRM LIKE '%no está disponible en esta sede%', 'Daviplata en la sede 2: no', SQLERRM);
  END;
  v_ped := NULL;
  CALL api.sp_crear_pedido(p_unidad_id => v_u1, p_tipo => 'mostrador', p_metodo_pago => 'daviplata',
       p_items => jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 1)), p_usuario_id => v_admin,
       p_pedido_id => v_ped, p_codigo => v_cod);
  PERFORM pg_temp.anotar(v_ped IS NOT NULL, 'Daviplata en la sede 1: sí');

  /* 3 · Ventas por Nequi en cada sede y un gasto en la 2 */
  v_ped := NULL;
  CALL api.sp_crear_pedido(p_unidad_id => v_u1, p_tipo => 'mostrador', p_metodo_pago => 'nequi',
       p_items => jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 2)), p_usuario_id => v_admin,
       p_pedido_id => v_ped, p_codigo => v_cod);
  v_ped := NULL;
  CALL api.sp_crear_pedido(p_unidad_id => v_u2, p_tipo => 'mostrador', p_metodo_pago => 'nequi',
       p_items => jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 1)), p_usuario_id => v_admin,
       p_pedido_id => v_ped, p_codigo => v_cod);
  -- Uno por cobrar (el cobrado ya no cambia de método por otra regla)
  v_ped := NULL;
  CALL api.sp_crear_pedido(p_unidad_id => v_u2, p_tipo => 'recoger', p_metodo_pago => 'efectivo',
       p_items => jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 1)),
       p_cliente_nombre => 'Cliente T65', p_cliente_telefono => '3001234567',
       p_pedido_id => v_ped, p_codigo => v_cod);
  BEGIN
    UPDATE core.pedidos SET metodo_pago_id = v_davi WHERE id = v_ped;
    PERFORM pg_temp.anotar(FALSE, 'pasar a Daviplata un pedido de la sede 2: no');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.anotar(SQLERRM LIKE '%no está disponible en esta sede%', 'pasar a Daviplata un pedido de la sede 2: no', SQLERRM);
  END;
  PERFORM core.fn_fijar_usuario(v_admin);
  INSERT INTO core.gastos (unidad_id, categoria_gasto_id, metodo_pago_id, estado_gasto_id, fecha_operativa, descripcion, monto, registrado_por_id)
  VALUES (v_u2, v_catg, (SELECT id FROM core.metodos_pago WHERE codigo = 'nequi'),
          (SELECT id FROM core.estados_gasto WHERE codigo = 'confirmado'), v_hoy, 'Gas', 5000, v_admin);

  /* 4 · Cuentas por sede */
  PERFORM pg_temp.app(v_admin, v_emp, format('SELECT rest.configurar_semana_cuentas(%s)', EXTRACT(ISODOW FROM v_hoy)::INT));
  v_r := pg_temp.app(v_admin, v_emp, 'SELECT rest.cuentas_semana()');
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%Escoge la sede%', 'con dos sedes y sin decir cuál, la pide', v_r::TEXT);

  v_r := pg_temp.app(v_admin, v_emp, format('SELECT rest.cuentas_semana(NULL, %s)', v_u1));
  PERFORM pg_temp.anotar(pg_temp.de(v_r, 'nequi', 'cobrado') = 20000 AND pg_temp.de(v_r, 'nequi', 'gastos') = 0
                         AND pg_temp.de(v_r, 'daviplata', 'cobrado') = 10000 AND (v_r ->> 'unidad_id')::INT = v_u1,
                         'sede 1: sólo lo suyo (Nequi 20.000, Daviplata 10.000)', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format('SELECT rest.cuentas_semana(NULL, %s)', v_u2));
  PERFORM pg_temp.anotar(pg_temp.de(v_r, 'nequi', 'cobrado') = 10000 AND pg_temp.de(v_r, 'nequi', 'gastos') = 5000
                         AND pg_temp.de(v_r, 'daviplata', 'cobrado') IS NULL,
                         'sede 2: Nequi 10.000 y su gasto; sin Daviplata (lo apagó)', v_r::TEXT);

  v_r := pg_temp.app(v_cajera, v_emp, 'SELECT rest.cuentas_semana()');
  PERFORM pg_temp.anotar((v_r ->> 'unidad_id')::INT = v_u2, 'la cajera asignada a la sede 2 ve la suya sin decirla', v_r::TEXT);
  v_r := pg_temp.app(v_cajera, v_emp, format('SELECT rest.cuentas_semana(NULL, %s)', v_u1));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%No trabajas en esa sede%', 'y no ve las de la sede 1', v_r::TEXT);

  /* 5 · Base, retiro y cierre: cada sede lo suyo */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_base_cuenta('{"metodo":"nequi","monto":1000,"unidad":%s}')$s$, v_u1));
  v_r := pg_temp.app(v_cajera, v_emp, $s$SELECT rest.registrar_base_cuenta('{"metodo":"nequi","monto":2000}')$s$);
  v_r := pg_temp.app(v_cajera, v_emp, $s$SELECT rest.registrar_retiro_cuenta('{"metodo":"nequi","monto":3000,"motivo":"Proveedor"}')$s$);
  v_r := pg_temp.app(v_cajera, v_emp, $s$SELECT rest.registrar_base_cuenta('{"metodo":"daviplata","monto":1}')$s$);
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%no está activa en esta sede%', 'base de Daviplata en la sede 2: no', v_r::TEXT);

  v_r := pg_temp.app(v_admin, v_emp, format('SELECT rest.cuentas_semana(NULL, %s)', v_u2));
  PERFORM pg_temp.anotar(pg_temp.de(v_r, 'nequi', 'base') = 2000 AND pg_temp.de(v_r, 'nequi', 'retiros') = 3000
                         AND pg_temp.de(v_r, 'nequi', 'esperado') = 2000 + 10000 - 5000 - 3000,
                         'sede 2: base 2.000 + 10.000 − 5.000 − 3.000 = 4.000', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format('SELECT rest.cuentas_semana(NULL, %s)', v_u1));
  PERFORM pg_temp.anotar(pg_temp.de(v_r, 'nequi', 'base') = 1000 AND pg_temp.de(v_r, 'nequi', 'retiros') = 0
                         AND pg_temp.de(v_r, 'nequi', 'esperado') = 21000,
                         'sede 1: base 1.000 + 20.000 = 21.000 (el retiro de la 2 no la toca)', v_r::TEXT);

  v_r := pg_temp.app(v_cajera, v_emp, $s$SELECT rest.cerrar_semana_cuentas('{"saldos":[{"metodo":"nequi","saldo_real":4000}]}')$s$);
  PERFORM pg_temp.anotar(v_r ->> 'error' IS NULL AND (v_r ->> 'cuentas')::INT = 1, 'la sede 2 cierra su semana con su única cuenta', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format('SELECT rest.cuentas_semana(NULL, %s)', v_u2));
  PERFORM pg_temp.anotar((v_r ->> 'cerrada')::BOOLEAN AND pg_temp.de(v_r, 'nequi', 'diferencia') = 0, 'sede 2 cerrada y cuadrada', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format('SELECT rest.cuentas_semana(NULL, %s)', v_u1));
  PERFORM pg_temp.anotar(NOT (v_r ->> 'cerrada')::BOOLEAN, 'la sede 1 sigue abierta', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_retiro_cuenta('{"metodo":"nequi","monto":500,"motivo":"Cambio","unidad":%s}')$s$, v_u1));
  PERFORM pg_temp.anotar(v_r ->> 'error' IS NULL, 'y le entra un retiro aunque la 2 ya cerró', v_r::TEXT);

  /* 6 · Quitar lo propio: vuelve a ser lo de la empresa */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.guardar_unidad('{"unidad_id":%s,"nombre":"T65 · Sede 2","tipoNegocio":"%s","metodos_pago":[]}')$s$, v_u2, v_tn_cod));
  PERFORM pg_temp.anotar(core.fn_metodo_en_unidad(v_u2, v_davi)
                         AND NOT EXISTS (SELECT 1 FROM core.unidad_metodos_pago WHERE unidad_id = v_u2),
                         'sin lista propia, la sede 2 vuelve a ofrecer Daviplata', COALESCE(v_r ->> 'error', ''));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.guardar_unidad('{"unidad_id":%s,"nombre":"T65 · Sede 2","tipoNegocio":"%s","metodos_pago":[{"metodo":"inventado"}]}')$s$, v_u2, v_tn_cod));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%no existe%', 'un método que no existe: no', v_r::TEXT);
END $$;

SELECT CASE WHEN ok THEN '✔' ELSE '✘ FALLA' END AS r, que, detalle FROM resultados ORDER BY ok, n;

DO $$
DECLARE v_mal INT; v_total INT;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_mal, v_total FROM resultados;
  IF v_mal = 0 THEN RAISE NOTICE 'TODAS LAS PRUEBAS DE PAGOS POR SEDE PASARON (% comprobaciones)', v_total;
  ELSE RAISE NOTICE '% DE % COMPROBACIONES FALLARON', v_mal, v_total; END IF;
END $$;

ROLLBACK;
