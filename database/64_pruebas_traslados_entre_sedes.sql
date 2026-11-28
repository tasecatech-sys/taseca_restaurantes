/* ============================================================================
   64 · PRUEBAS · TRASLADOS ENTRE SEDES

       psql "<conexión>" -v ON_ERROR_STOP=1 -f database/64_pruebas_traslados_entre_sedes.sql

   Se deshace sola. Tiene que salir «TODAS LAS PRUEBAS DE TRASLADOS PASARON».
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

/* Stock guardado y EN de hoy de un insumo en una sede */
CREATE FUNCTION pg_temp.stock(p_unidad INT, p_codigo TEXT) RETURNS NUMERIC LANGUAGE sql AS $$
  SELECT iu.stock_actual FROM core.insumo_unidades iu JOIN core.insumos i ON i.id = iu.insumo_id
   WHERE iu.unidad_id = p_unidad AND i.codigo = p_codigo; $$;
CREATE FUNCTION pg_temp.en(p_unidad INT, p_codigo TEXT, p_fecha DATE) RETURNS NUMERIC LANGUAGE sql AS $$
  SELECT COALESCE(sum(e.cantidad), 0) FROM core.entradas_inventario e
    JOIN core.insumo_unidades iu ON iu.id = e.insumo_unidad_id JOIN core.insumos i ON i.id = iu.insumo_id
   WHERE iu.unidad_id = p_unidad AND i.codigo = p_codigo AND e.fecha_operativa = p_fecha AND e.anulada_en IS NULL; $$;

DO $$
DECLARE
  v_emp INT; v_otra INT; v_s1 INT; v_s2 INT; v_s3 INT; v_ajena INT; v_admin INT; v_mesero INT; v_cati INT; v_desp INT;
  v_pech INT; v_ala INT; v_solo1 INT; v_hoy DATE; v_r JSONB; v_tras BIGINT; v_ent BIGINT; v_txt TEXT;
  v_com INT := (SELECT id FROM core.areas_inventario WHERE codigo = 'comidas');
  v_um  INT := (SELECT id FROM core.unidades_medida ORDER BY id LIMIT 1);
  v_tn  INT := (SELECT id FROM core.tipos_negocio ORDER BY id LIMIT 1);
BEGIN
  INSERT INTO core.empresas (codigo, nombre_comercial) VALUES ('empresa_t64', 'T64') RETURNING id INTO v_emp;
  INSERT INTO core.empresas (codigo, nombre_comercial) VALUES ('empresa_t64b', 'T64 otra') RETURNING id INTO v_otra;
  INSERT INTO core.empresa_modulos (empresa_id, modulo_id, activo) SELECT v_emp, id, TRUE FROM core.modulos;
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto) VALUES (v_emp, v_tn, 'T64 · Principal', 'P') RETURNING id INTO v_s1;
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto) VALUES (v_emp, v_tn, 'T64 · Sede 2', 'S2') RETURNING id INTO v_s2;
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto) VALUES (v_emp, v_tn, 'T64 · Sede 3', 'S3') RETURNING id INTO v_s3;
  INSERT INTO core.unidades (empresa_id, tipo_negocio_id, nombre, nombre_corto) VALUES (v_otra, v_tn, 'T64 · Ajena', 'X') RETURNING id INTO v_ajena;
  INSERT INTO core.categorias_insumo (empresa_id, nombre) VALUES (v_emp, 'Pollo') RETURNING id INTO v_cati;
  INSERT INTO core.insumos (empresa_id, categoria_insumo_id, area_id, unidad_medida_id, codigo, nombre)
  VALUES (v_emp, v_cati, v_com, v_um, 'T64PECH', 'Pechuga') RETURNING id INTO v_pech;
  INSERT INTO core.insumos (empresa_id, categoria_insumo_id, area_id, unidad_medida_id, codigo, nombre)
  VALUES (v_emp, v_cati, v_com, v_um, 'T64ALA', 'Ala') RETURNING id INTO v_ala;
  INSERT INTO core.insumos (empresa_id, categoria_insumo_id, area_id, unidad_medida_id, codigo, nombre)
  VALUES (v_emp, v_cati, v_com, v_um, 'T64SOLO', 'Sólo en la principal') RETURNING id INTO v_solo1;
  INSERT INTO core.insumo_unidades (insumo_id, unidad_id, stock_actual)
  VALUES (v_pech, v_s1, 50), (v_pech, v_s2, 0), (v_ala, v_s1, 50), (v_ala, v_s2, 0), (v_solo1, v_s1, 5);
  INSERT INTO core.despieces (empresa_id, nombre) VALUES (v_emp, 'Pollo entero') RETURNING id INTO v_desp;
  INSERT INTO core.despiece_componentes (despiece_id, insumo_id, cantidad) VALUES (v_desp, v_pech, 2), (v_desp, v_ala, 2);
  INSERT INTO core.usuarios (empresa_id, rol_id, nombre, usuario, pin_hash)
  VALUES (v_emp, (SELECT id FROM core.roles WHERE codigo = 'admin'), 'Admin T64', 't64.admin', core.fn_hash_pin('1111'))
  RETURNING id INTO v_admin;
  INSERT INTO core.usuarios (empresa_id, rol_id, nombre, usuario, pin_hash)
  VALUES (v_emp, (SELECT id FROM core.roles WHERE codigo = 'mesero'), 'Mesero T64', 't64.mesero', core.fn_hash_pin('2222'))
  RETURNING id INTO v_mesero;
  v_hoy := core.fn_fecha_operativa(v_emp, now());

  /* 1 · Traslado de un producto: sale de la principal y entra en la sede 2 */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_traslado('{"origen_id":%s,"destino_id":%s,"fecha":"%s","codigo":"t64pech","cantidad":10,"observacion":"para el fin de semana"}')$s$, v_s1, v_s2, v_hoy));
  v_tras := (v_r ->> 'traslado_id')::BIGINT;
  PERFORM pg_temp.anotar(v_tras IS NOT NULL AND pg_temp.en(v_s1, 'T64PECH', v_hoy) = -10 AND pg_temp.en(v_s2, 'T64PECH', v_hoy) = 10,
                         'el traslado resta 10 en la principal y suma 10 en la sede 2', COALESCE(v_r ->> 'error', ''));
  PERFORM pg_temp.anotar(pg_temp.stock(v_s1, 'T64PECH') = 40 AND pg_temp.stock(v_s2, 'T64PECH') = 10,
                         'el stock baja en la que envía y sube en la que recibe',
                         pg_temp.stock(v_s1, 'T64PECH') || ' · ' || pg_temp.stock(v_s2, 'T64PECH'));
  SELECT string_agg(te.codigo || ':' || e.observacion, ' | ' ORDER BY e.cantidad) INTO v_txt
    FROM core.entradas_inventario e JOIN core.tipos_entrada te ON te.id = e.tipo_entrada_id WHERE e.traslado_id = v_tras;
  PERFORM pg_temp.anotar(v_txt = 'traslado_salida:Traslado a T64 · Sede 2 · para el fin de semana | traslado:Traslado desde T64 · Principal · para el fin de semana',
                         'cada lado dice de dónde viene o a dónde va', v_txt);
  PERFORM pg_temp.anotar((v_r -> 'entradas' -> 0 ->> 'traslado_otra_sede') = 'T64 · Principal'
                         AND (v_r -> 'entradas' -> 0 ->> 'cantidad')::NUMERIC = 10,
                         'la respuesta trae la entrada de la sede que recibe, con la otra sede', (v_r -> 'entradas')::TEXT);

  /* 2 · Con despiece: 3 pollos enteros = 6 pechugas y 6 alas */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_traslado('{"origen_id":%s,"destino_id":%s,"fecha":"%s","despiece_id":%s,"cantidad":3}')$s$, v_s1, v_s2, v_hoy, v_desp));
  PERFORM pg_temp.anotar(pg_temp.en(v_s1, 'T64ALA', v_hoy) = -6 AND pg_temp.en(v_s2, 'T64ALA', v_hoy) = 6
                         AND pg_temp.en(v_s2, 'T64PECH', v_hoy) = 16,
                         'traslado por despiece: 3 pollos → 6 alas y 6 pechugas', COALESCE(v_r ->> 'error', jsonb_array_length(v_r -> 'entradas')::TEXT));

  /* 3 · Lo que no se deja */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_traslado('{"origen_id":%s,"destino_id":%s,"fecha":"%s","codigo":"T64PECH","cantidad":1}')$s$, v_s2, v_s2, v_hoy));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%tienen que ser distintas%', 'origen y destino iguales: no', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_traslado('{"origen_id":%s,"destino_id":%s,"fecha":"%s","codigo":"T64PECH","cantidad":1}')$s$, v_ajena, v_s2, v_hoy));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%de qué sede viene%', 'desde una sede de otra empresa: no', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_traslado('{"origen_id":%s,"destino_id":%s,"fecha":"%s","codigo":"T64PECH","cantidad":1}')$s$, v_s1, v_s2, v_hoy + 1));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%jornada futura%', 'a una jornada futura: no', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_traslado('{"origen_id":%s,"destino_id":%s,"fecha":"%s","codigo":"T64SOLO","cantidad":1}')$s$, v_s1, v_s2, v_hoy));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%no está activo en T64 · Sede 2%' AND pg_temp.en(v_s1, 'T64SOLO', v_hoy) = 0,
                         'un producto que la sede que recibe no maneja: no (y no queda nada a medias)', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_traslado('{"origen_id":%s,"destino_id":%s,"fecha":"%s","codigo":"T64PECH","cantidad":1.5}')$s$, v_s1, v_s2, v_hoy));
  PERFORM pg_temp.anotar(v_r ? 'error', 'cantidades con decimales: no', v_r::TEXT);
  v_r := pg_temp.app(v_mesero, v_emp, format($s$SELECT rest.registrar_traslado('{"origen_id":%s,"destino_id":%s,"fecha":"%s","codigo":"T64PECH","cantidad":1}')$s$, v_s1, v_s2, v_hoy));
  PERFORM pg_temp.anotar(v_r ? 'error', 'un mesero no registra traslados', v_r::TEXT);
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.registrar_entrada('{"unidad_id":%s,"codigo":"T64PECH","tipo":"traslado","cantidad":3,"fecha":"%s"}')$s$, v_s2, v_hoy));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%las genera el sistema%', 'ya no se registra un traslado suelto, sin origen', v_r::TEXT);
  BEGIN
    INSERT INTO core.entradas_inventario (insumo_unidad_id, tipo_entrada_id, fecha_operativa, cantidad)
    SELECT iu.id, core.fn_id_catalogo('tipos_entrada', 'ajuste'), v_hoy, -1
      FROM core.insumo_unidades iu WHERE iu.insumo_id = v_pech AND iu.unidad_id = v_s1;
    PERFORM pg_temp.anotar(FALSE, 'una entrada negativa que no es traslado se rechaza', 'entró');
  EXCEPTION WHEN check_violation THEN
    PERFORM pg_temp.anotar(TRUE, 'una entrada negativa que no es traslado se rechaza', '');
  END;

  /* 4 · Corregir por partes: no */
  SELECT id INTO v_ent FROM core.entradas_inventario WHERE traslado_id = v_tras AND cantidad > 0;
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.corregir_entrada(%s, '{"cantidad":4}')$s$, v_ent));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%es de un traslado%', 'una entrada de traslado no se corrige por partes', v_r::TEXT);

  /* 5 · Eliminar la entrada de la sede 2 deshace el traslado completo */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.anular_entrada(%s, 'Se registró mal')$s$, v_ent));
  PERFORM pg_temp.anotar((v_r ->> 'entradas_anuladas')::INT = 2
                         AND (SELECT anulado_en IS NOT NULL FROM core.traslados WHERE id = v_tras)
                         AND pg_temp.en(v_s1, 'T64PECH', v_hoy) = -6 AND pg_temp.en(v_s2, 'T64PECH', v_hoy) = 6,
                         'eliminar un lado elimina los dos (queda sólo el del despiece)', COALESCE(v_r ->> 'error', v_r::TEXT));
  PERFORM pg_temp.anotar(pg_temp.stock(v_s1, 'T64PECH') = 44 AND pg_temp.stock(v_s2, 'T64PECH') = 6,
                         'el stock vuelve en las dos sedes', pg_temp.stock(v_s1, 'T64PECH') || ' · ' || pg_temp.stock(v_s2, 'T64PECH'));
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.anular_traslado(%s, 'otra vez')$s$, v_tras));
  PERFORM pg_temp.anotar(v_r ->> 'error' LIKE '%ya estaba eliminado%', 'no se elimina dos veces', v_r::TEXT);

  /* 6 · El cruce: EN de la sede que envía ya trae la salida */
  v_r := pg_temp.app(v_admin, v_emp, format($s$SELECT rest.cruce_inventario(%s, %L, 'comidas')$s$, v_s1, v_hoy));
  SELECT f ->> 'EN' INTO v_txt FROM jsonb_array_elements(v_r -> 'filas') f WHERE f ->> 'codigo' = 'T64ALA';
  PERFORM pg_temp.anotar(v_txt::NUMERIC = -6, 'en el cruce de la principal las alas salen con EN −6', COALESCE(v_r ->> 'error', v_txt));
END $$;

SELECT CASE WHEN ok THEN '✔' ELSE '✘ FALLA' END AS r, que, detalle FROM resultados ORDER BY ok, n;

DO $$
DECLARE v_mal INT; v_total INT;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_mal, v_total FROM resultados;
  IF v_mal = 0 THEN RAISE NOTICE 'TODAS LAS PRUEBAS DE TRASLADOS PASARON (% comprobaciones)', v_total;
  ELSE RAISE NOTICE '% DE % COMPROBACIONES FALLARON', v_mal, v_total; END IF;
END $$;

ROLLBACK;
