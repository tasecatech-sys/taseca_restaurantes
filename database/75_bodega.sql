/* ============================================================================
   75 · BODEGA POR SEDE

   Gusti (15/12): «hoy saqué 50 pollos para vender: hago la cuenta con esos
   50 y no con todo el inventario, y sé que en bodega tengo 500».

   Una sede con bodega (core.unidades.usa_bodega, apagado; se prende en
   Unidades) separa dos sitios:

       BODEGA          lo guardado. Saldo inicial + entradas − salidas.
       PUNTO DE VENTA  lo que se sacó para vender. Es lo que se cuenta en el
                       cierre y lo que cruza con las ventas (Z).

   · Toda COMPRA de esa sede entra a la bodega (también por despiece). Un
     traslado entre sedes sale/entra por la bodega de la sede que la tenga.
   · «Sacar de bodega» mueve N: −N en bodega y +N en el punto de venta,
     enlazados (movimiento_bodega). «Devolver a bodega», al revés. Se puede
     sacar por despiece: 50 pollos enteros = 100 pechugas, 100 alas…
   · «Contar bodega» deja el saldo en lo contado (el primer día es el saldo
     inicial): una entrada de ajuste por la diferencia.
   · Las filas de bodega viven en entradas_inventario con en_bodega = TRUE.
     El cruce (fn_en_insumo, v_cruce_inventario) y el stock del punto de
     venta (stock_actual) las IGNORAN: para el cruce, lo sacado de bodega es
     una entrada más del punto de venta.
   · El saldo de bodega es la suma de sus filas vivas (core.fn_saldo_bodega):
     no hay un número guardado que se pueda descuadrar.

   Idempotente. Construido sobre el texto de PRODUCCIÓN de cada objeto.
   ============================================================================ */

SET search_path = core, public;

/* ---------------------------------------------------------------- tipos */
INSERT INTO core.tipos_entrada (id, codigo, nombre, automatico)
SELECT (SELECT COALESCE(max(id), 0) + 1 FROM core.tipos_entrada), 'bodega_salida', 'Sacado de bodega', TRUE
 WHERE NOT EXISTS (SELECT 1 FROM core.tipos_entrada WHERE codigo = 'bodega_salida');
INSERT INTO core.tipos_entrada (id, codigo, nombre, automatico)
SELECT (SELECT COALESCE(max(id), 0) + 1 FROM core.tipos_entrada), 'bodega_regreso', 'Devuelto a bodega', TRUE
 WHERE NOT EXISTS (SELECT 1 FROM core.tipos_entrada WHERE codigo = 'bodega_regreso');
INSERT INTO core.tipos_entrada (id, codigo, nombre, automatico)
SELECT (SELECT COALESCE(max(id), 0) + 1 FROM core.tipos_entrada), 'bodega_ajuste', 'Conteo de bodega', TRUE
 WHERE NOT EXISTS (SELECT 1 FROM core.tipos_entrada WHERE codigo = 'bodega_ajuste');

/* -------------------------------------------------------------- columnas */
ALTER TABLE core.unidades ADD COLUMN IF NOT EXISTS usa_bodega BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN core.unidades.usa_bodega IS
    'La sede guarda en bodega: las compras entran a bodega y se sacan para vender (75).';

ALTER TABLE core.entradas_inventario ADD COLUMN IF NOT EXISTS en_bodega BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE core.entradas_inventario ADD COLUMN IF NOT EXISTS movimiento_bodega BIGINT;
COMMENT ON COLUMN core.entradas_inventario.en_bodega IS
    'Movimiento de la BODEGA de la sede: no cuenta en el cruce ni en el stock del punto de venta (75).';
COMMENT ON COLUMN core.entradas_inventario.movimiento_bodega IS
    'Enlaza las dos mitades de sacar/devolver (bodega ↔ punto de venta) y las filas de un conteo de bodega (75).';
CREATE SEQUENCE IF NOT EXISTS core.seq_movimiento_bodega;
GRANT USAGE ON SEQUENCE core.seq_movimiento_bodega TO taseca_app;
CREATE INDEX IF NOT EXISTS ix_entradas_bodega ON core.entradas_inventario (insumo_unidad_id, fecha_operativa)
    WHERE en_bodega AND anulada_en IS NULL;
CREATE INDEX IF NOT EXISTS ix_entradas_movimiento_bodega ON core.entradas_inventario (movimiento_bodega)
    WHERE movimiento_bodega IS NOT NULL;

/* Negativas: la salida de un traslado (64) y los movimientos de bodega */
ALTER TABLE core.entradas_inventario DROP CONSTRAINT IF EXISTS entradas_inventario_cantidad_check;
ALTER TABLE core.entradas_inventario ADD CONSTRAINT entradas_inventario_cantidad_check
    CHECK (cantidad > 0 OR (cantidad < 0 AND (traslado_id IS NOT NULL OR movimiento_bodega IS NOT NULL)));

/* --------------------------------------------- el stock del punto de venta */
CREATE OR REPLACE FUNCTION core.tg_entradas_stock()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'core', 'public'
AS $function$
BEGIN
    -- (75) Lo de bodega no está en el punto de venta
    IF NEW.en_bodega THEN
        RETURN NEW;
    END IF;
    UPDATE core.insumo_unidades
       SET stock_actual = GREATEST(stock_actual + NEW.cantidad, 0), actualizado_en = now()
     WHERE id = NEW.insumo_unidad_id;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION core.tg_entradas_anular_stock()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'core', 'public'
AS $function$
BEGIN
    IF OLD.en_bodega THEN -- (75)
        RETURN NEW;
    END IF;
    UPDATE core.insumo_unidades
       SET stock_actual = GREATEST(stock_actual - OLD.cantidad, 0), actualizado_en = now()
     WHERE id = OLD.insumo_unidad_id;
    RETURN NEW;
END;
$function$;

/* ------------------------------------------------- el EN del cruce: sin bodega */
CREATE OR REPLACE FUNCTION core.fn_en_insumo(p_insumo_unidad_id integer, p_desde_excl date, p_hasta date)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'core', 'public'
AS $function$
    SELECT COALESCE(SUM(e.cantidad), 0)
      FROM core.entradas_inventario e
     WHERE e.insumo_unidad_id = p_insumo_unidad_id
       AND e.anulada_en IS NULL
       AND NOT e.en_bodega            -- (75)
       AND e.fecha_operativa >  p_desde_excl
       AND e.fecha_operativa <= p_hasta;
$function$;

DO $$
DECLARE
    v_def TEXT := pg_get_viewdef('api.v_cruce_inventario'::regclass);
    v_de  TEXT := '(e.anulada_en IS NULL) AND (e.fecha_operativa > COALESCE(b.fecha_anterior';
BEGIN
    IF position('en_bodega' IN v_def) > 0 THEN
        RETURN;
    END IF;
    IF (length(v_def) - length(replace(v_def, v_de, ''))) / length(v_de) <> 1 THEN
        RAISE EXCEPTION 'No se reconoce la vista api.v_cruce_inventario.';
    END IF;
    EXECUTE 'CREATE OR REPLACE VIEW api.v_cruce_inventario AS '
         || replace(v_def, v_de, '(e.anulada_en IS NULL) AND (NOT e.en_bodega) AND (e.fecha_operativa > COALESCE(b.fecha_anterior');
END $$;

/* ------------------------------------------------------- vistas de la app */
DO $$
DECLARE
    v_par TEXT[];
    v_def TEXT;
BEGIN
    FOREACH v_par SLICE 1 IN ARRAY ARRAY[
        ['rest.unidades', 'usa_bodega', 'cu.pedido_minimo_domicilio', 'cu.pedido_minimo_domicilio, cu.usa_bodega'],
        ['rest.entradas', 'en_bodega', 'uo.nombre AS traslado_otra_sede',
         'uo.nombre AS traslado_otra_sede, e.en_bodega, e.movimiento_bodega']]
    LOOP
        v_def := pg_get_viewdef(v_par[1]::regclass);
        CONTINUE WHEN position(v_par[2] IN v_def) > 0;
        IF (length(v_def) - length(replace(v_def, v_par[3], ''))) / length(v_par[3]) <> 1 THEN
            RAISE EXCEPTION 'No se reconoce la vista %.', v_par[1];
        END IF;
        EXECUTE 'CREATE OR REPLACE VIEW ' || v_par[1] || ' AS ' || replace(v_def, v_par[3], v_par[4]);
    END LOOP;
END $$;

/* ---------------------------------------------------- el saldo de bodega */
CREATE OR REPLACE FUNCTION core.fn_saldo_bodega(p_insumo_unidad_id INTEGER, p_hasta DATE DEFAULT 'infinity')
RETURNS NUMERIC
LANGUAGE sql
STABLE
SET search_path TO 'core', 'public'
AS $$
    SELECT COALESCE(SUM(e.cantidad), 0)
      FROM core.entradas_inventario e
     WHERE e.insumo_unidad_id = p_insumo_unidad_id
       AND e.en_bodega AND e.anulada_en IS NULL
       AND e.fecha_operativa <= p_hasta;
$$;

/* ------------------------------------- las compras de una sede con bodega */
CREATE OR REPLACE PROCEDURE api.sp_registrar_entrada(IN p_unidad_id integer, IN p_insumo_id integer, IN p_tipo character varying, IN p_cantidad numeric, IN p_usuario_id integer, IN p_observacion character varying DEFAULT NULL::character varying, IN p_fecha date DEFAULT NULL::date, INOUT p_entrada_id bigint DEFAULT NULL::bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'core', 'public'
AS $procedure$
DECLARE
    v_insumo_unidad INTEGER;
BEGIN
    PERFORM core.fn_preparar_operacion(p_usuario_id, 'entradas', p_unidad_id);

    IF (SELECT automatico FROM core.tipos_entrada WHERE codigo = p_tipo) THEN
        RAISE EXCEPTION 'Las entradas de tipo "%" las genera el sistema.', p_tipo;
    END IF;

    SELECT iu.id INTO v_insumo_unidad
      FROM core.insumo_unidades iu JOIN core.insumos i ON i.id = iu.insumo_id
     WHERE iu.insumo_id = p_insumo_id AND iu.unidad_id = p_unidad_id AND i.activo;
    IF v_insumo_unidad IS NULL THEN
        RAISE EXCEPTION 'El insumo % no está activo en la unidad %.', p_insumo_id, p_unidad_id;
    END IF;

    -- (75) En una sede con bodega, lo comprado entra a la bodega
    INSERT INTO core.entradas_inventario (insumo_unidad_id, tipo_entrada_id, fecha_operativa, cantidad, observacion, usuario_id, en_bodega)
    VALUES (v_insumo_unidad, core.fn_id_catalogo('tipos_entrada', p_tipo), p_fecha, p_cantidad,
            NULLIF(trim(p_observacion), ''), p_usuario_id,
            p_tipo = 'compra' AND COALESCE((SELECT usa_bodega FROM core.unidades WHERE id = p_unidad_id), FALSE))
    RETURNING id INTO p_entrada_id;
END;
$procedure$;

/* --------------------------------- el traslado sale/entra por la bodega */
CREATE OR REPLACE FUNCTION rest.registrar_traslado(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'core', 'public'
AS $function$
DECLARE
    v_usuario  INTEGER := core.fn_exigir_sesion();
    v_empresa  INTEGER := core.fn_jwt_empresa();
    v_origen   INTEGER := NULLIF(p ->> 'origen_id', '')::INTEGER;
    v_destino  INTEGER := NULLIF(p ->> 'destino_id', '')::INTEGER;
    v_fecha    DATE    := NULLIF(p ->> 'fecha', '')::DATE;
    v_cant     NUMERIC := NULLIF(p ->> 'cantidad', '')::NUMERIC;
    v_desp     core.despieces;
    v_insumo   INTEGER;
    v_obs      TEXT    := NULLIF(trim(COALESCE(p ->> 'observacion', '')), '');
    v_nom_o    TEXT;
    v_nom_d    TEXT;
    v_bod_o    BOOLEAN;
    v_bod_d    BOOLEAN;
    v_tras     BIGINT;
    r          RECORD;
    v_iu_o     INTEGER;
    v_iu_d     INTEGER;
    v_hay      NUMERIC;
BEGIN
    IF v_destino IS NULL OR core.fn_empresa_de_unidad(v_destino) IS DISTINCT FROM v_empresa THEN
        RAISE EXCEPTION 'Elige la sede que recibe.';
    END IF;
    IF v_origen IS NULL OR core.fn_empresa_de_unidad(v_origen) IS DISTINCT FROM v_empresa THEN
        RAISE EXCEPTION 'Elige de qué sede viene la mercancía.';
    END IF;
    IF v_origen = v_destino THEN
        RAISE EXCEPTION 'La sede de origen y la que recibe tienen que ser distintas.';
    END IF;
    -- Quien registra trabaja en la sede que recibe
    PERFORM core.fn_preparar_operacion(v_usuario, 'entradas', v_destino);
    PERFORM core.fn_exigir_unidad_operativa(v_origen);

    IF v_fecha IS NULL THEN
        RAISE EXCEPTION 'El traslado necesita una fecha válida.';
    END IF;
    IF v_fecha > core.fn_fecha_operativa(v_empresa, now()) THEN
        RAISE EXCEPTION 'El traslado no puede ser de una jornada futura.';
    END IF;
    PERFORM core.fn_cantidad_entera(v_cant, 'La cantidad', FALSE);

    SELECT nombre, usa_bodega INTO v_nom_o, v_bod_o FROM core.unidades WHERE id = v_origen;
    SELECT nombre, usa_bodega INTO v_nom_d, v_bod_d FROM core.unidades WHERE id = v_destino;

    /* Qué se mueve: un producto, o los componentes de un despiece */
    IF NULLIF(p ->> 'despiece_id', '') IS NOT NULL THEN
        SELECT * INTO v_desp FROM core.despieces
         WHERE id = (p ->> 'despiece_id')::INTEGER AND empresa_id = v_empresa;
        IF v_desp.id IS NULL THEN
            RAISE EXCEPTION 'Ese despiece no existe.';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM core.despiece_componentes WHERE despiece_id = v_desp.id) THEN
            RAISE EXCEPTION 'El despiece «%» no dice en qué se reparte.', v_desp.nombre;
        END IF;
        v_obs := 'Despiece: ' || trim(to_char(v_cant, 'FM999999999')) || ' × ' || v_desp.nombre || COALESCE(' · ' || v_obs, '');
    ELSE
        SELECT id INTO v_insumo FROM core.insumos
         WHERE empresa_id = v_empresa AND codigo = upper(trim(COALESCE(p ->> 'codigo', '')));
        IF v_insumo IS NULL THEN
            RAISE EXCEPTION 'El producto no existe en el catálogo de inventario.';
        END IF;
    END IF;

    INSERT INTO core.traslados (empresa_id, unidad_origen_id, unidad_destino_id, fecha_operativa, observacion, usuario_id)
    VALUES (v_empresa, v_origen, v_destino, v_fecha, left(v_obs, 400), v_usuario)
    RETURNING id INTO v_tras;

    FOR r IN SELECT x.insumo_id, x.cantidad, s.nombre, s.area_id, a.nombre AS area
               FROM (SELECT dc.insumo_id, dc.cantidad * v_cant AS cantidad
                       FROM core.despiece_componentes dc WHERE dc.despiece_id = v_desp.id
                     UNION ALL
                     SELECT v_insumo, v_cant WHERE v_insumo IS NOT NULL) x
               JOIN core.insumos s ON s.id = x.insumo_id
               JOIN core.areas_inventario a ON a.id = s.area_id
              ORDER BY s.nombre LOOP
        SELECT iu.id INTO v_iu_o FROM core.insumo_unidades iu JOIN core.insumos i ON i.id = iu.insumo_id
         WHERE iu.insumo_id = r.insumo_id AND iu.unidad_id = v_origen AND i.activo;
        SELECT iu.id INTO v_iu_d FROM core.insumo_unidades iu JOIN core.insumos i ON i.id = iu.insumo_id
         WHERE iu.insumo_id = r.insumo_id AND iu.unidad_id = v_destino AND i.activo;
        IF v_iu_o IS NULL THEN
            RAISE EXCEPTION '«%» no está activo en %: no puede salir de allá.', r.nombre, v_nom_o;
        END IF;
        IF v_iu_d IS NULL THEN
            RAISE EXCEPTION '«%» no está activo en %: actívalo en Stock.', r.nombre, v_nom_d;
        END IF;
        -- Un cierre ya revisado no se mueve, en ninguna de las dos sedes
        IF EXISTS (SELECT 1 FROM core.cierres_inventario c JOIN core.estados_cierre ec ON ec.id = c.estado_cierre_id
                    WHERE c.unidad_id IN (v_origen, v_destino) AND c.area_id = r.area_id
                      AND c.fecha_operativa = v_fecha AND ec.codigo = 'revisado') THEN
            RAISE EXCEPTION 'El cierre de % del % ya fue revisado: esa jornada quedó congelada.',
                  lower(r.area), to_char(v_fecha, 'DD/MM/YYYY');
        END IF;
        -- (75) De una sede con bodega sale de la bodega: tiene que haber
        IF v_bod_o THEN
            v_hay := core.fn_saldo_bodega(v_iu_o);
            IF v_hay < r.cantidad THEN
                RAISE EXCEPTION 'En la bodega de % sólo hay % de «%»: no pueden salir %.',
                      v_nom_o, trim(to_char(v_hay, 'FM999999990')), r.nombre, trim(to_char(r.cantidad, 'FM999999990'));
            END IF;
        END IF;

        INSERT INTO core.entradas_inventario (insumo_unidad_id, tipo_entrada_id, fecha_operativa, cantidad,
                                              observacion, usuario_id, traslado_id, en_bodega)
        VALUES (v_iu_o, core.fn_id_catalogo('tipos_entrada', 'traslado_salida'), v_fecha, -r.cantidad,
                left('Traslado a ' || v_nom_d || COALESCE(' · ' || v_obs, ''), 400), v_usuario, v_tras, COALESCE(v_bod_o, FALSE)),
               (v_iu_d, core.fn_id_catalogo('tipos_entrada', 'traslado'), v_fecha, r.cantidad,
                left('Traslado desde ' || v_nom_o || COALESCE(' · ' || v_obs, ''), 400), v_usuario, v_tras, COALESCE(v_bod_d, FALSE));
    END LOOP;

    RETURN jsonb_build_object(
        'traslado_id', v_tras,
        'entradas', (SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.nombre), '[]'::JSONB)
                       FROM rest.entradas e WHERE e.traslado_id = v_tras AND e.unidad_id = v_destino));
END;
$function$;

/* ------------------------------------------------ encender / apagar la bodega */
CREATE OR REPLACE FUNCTION rest.configurar_bodega(p_unidad_id INTEGER, p_activa BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
BEGIN
    IF core.fn_empresa_de_unidad(p_unidad_id) IS DISTINCT FROM core.fn_jwt_empresa() THEN
        RAISE EXCEPTION 'La unidad % no es de esta empresa.', p_unidad_id USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM core.fn_preparar_operacion(v_usuario, 'config_sucursales');
    UPDATE core.unidades SET usa_bodega = COALESCE(p_activa, FALSE) WHERE id = p_unidad_id;
    RETURN (SELECT to_jsonb(u) FROM rest.unidades u WHERE u.unidad_id = p_unidad_id);
END;
$$;

/* ------------------------------------- sacar de bodega / devolver a bodega */
CREATE OR REPLACE FUNCTION rest.mover_bodega(p JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
    v_empresa INTEGER := core.fn_jwt_empresa();
    v_unidad  INTEGER := NULLIF(p ->> 'unidad_id', '')::INTEGER;
    v_sacar   BOOLEAN := COALESCE(p ->> 'sentido', 'sacar') <> 'devolver';
    v_tipo    TEXT;
    v_fecha   DATE    := NULLIF(p ->> 'fecha', '')::DATE;
    v_cant    NUMERIC := NULLIF(p ->> 'cantidad', '')::NUMERIC;
    v_obs     TEXT    := NULLIF(trim(COALESCE(p ->> 'observacion', '')), '');
    v_desp    core.despieces;
    v_insumo  INTEGER;
    v_mov     BIGINT;
    v_iu      INTEGER;
    v_hay     NUMERIC;
    r         RECORD;
BEGIN
    IF v_unidad IS NULL OR core.fn_empresa_de_unidad(v_unidad) IS DISTINCT FROM v_empresa THEN
        RAISE EXCEPTION 'Elige la sede.';
    END IF;
    PERFORM core.fn_preparar_operacion(v_usuario, 'entradas', v_unidad);
    IF NOT (SELECT usa_bodega FROM core.unidades WHERE id = v_unidad) THEN
        RAISE EXCEPTION 'Esta sede no trabaja con bodega: actívala en Unidades.';
    END IF;
    IF v_fecha IS NULL THEN
        RAISE EXCEPTION 'Elige la jornada.';
    END IF;
    IF v_fecha > core.fn_fecha_operativa(v_empresa, now()) THEN
        RAISE EXCEPTION 'No puede ser de una jornada futura.';
    END IF;
    PERFORM core.fn_cantidad_entera(v_cant, 'La cantidad', FALSE);
    v_tipo := CASE WHEN v_sacar THEN 'bodega_salida' ELSE 'bodega_regreso' END;

    IF NULLIF(p ->> 'despiece_id', '') IS NOT NULL THEN
        SELECT * INTO v_desp FROM core.despieces
         WHERE id = (p ->> 'despiece_id')::INTEGER AND empresa_id = v_empresa;
        IF v_desp.id IS NULL THEN
            RAISE EXCEPTION 'Ese despiece no existe.';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM core.despiece_componentes WHERE despiece_id = v_desp.id) THEN
            RAISE EXCEPTION 'El despiece «%» no dice en qué se reparte.', v_desp.nombre;
        END IF;
        v_obs := 'Despiece: ' || trim(to_char(v_cant, 'FM999999999')) || ' × ' || v_desp.nombre || COALESCE(' · ' || v_obs, '');
    ELSE
        SELECT id INTO v_insumo FROM core.insumos
         WHERE empresa_id = v_empresa AND codigo = upper(trim(COALESCE(p ->> 'codigo', '')));
        IF v_insumo IS NULL THEN
            RAISE EXCEPTION 'El producto no existe en el catálogo de inventario.';
        END IF;
    END IF;

    v_mov := nextval('core.seq_movimiento_bodega');

    FOR r IN SELECT x.insumo_id, x.cantidad, s.nombre, a.id AS area_id, a.nombre AS area
               FROM (SELECT dc.insumo_id, dc.cantidad * v_cant AS cantidad
                       FROM core.despiece_componentes dc WHERE dc.despiece_id = v_desp.id
                     UNION ALL
                     SELECT v_insumo, v_cant WHERE v_insumo IS NOT NULL) x
               JOIN core.insumos s ON s.id = x.insumo_id
               JOIN core.areas_inventario a ON a.id = s.area_id
              ORDER BY s.nombre LOOP
        SELECT iu.id INTO v_iu FROM core.insumo_unidades iu JOIN core.insumos i ON i.id = iu.insumo_id
         WHERE iu.insumo_id = r.insumo_id AND iu.unidad_id = v_unidad AND i.activo;
        IF v_iu IS NULL THEN
            RAISE EXCEPTION '«%» no está activo en esta sede: actívalo en Stock.', r.nombre;
        END IF;
        IF EXISTS (SELECT 1 FROM core.cierres_inventario c JOIN core.estados_cierre ec ON ec.id = c.estado_cierre_id
                    WHERE c.unidad_id = v_unidad AND c.area_id = r.area_id
                      AND c.fecha_operativa = v_fecha AND ec.codigo = 'revisado') THEN
            RAISE EXCEPTION 'El cierre de % del % ya fue revisado: esa jornada quedó congelada.',
                  lower(r.area), to_char(v_fecha, 'DD/MM/YYYY');
        END IF;
        IF v_sacar THEN
            v_hay := core.fn_saldo_bodega(v_iu);
            IF v_hay < r.cantidad THEN
                RAISE EXCEPTION 'En bodega sólo hay % de «%»: no se pueden sacar %. Registra la compra que falta o cuenta la bodega.',
                      trim(to_char(v_hay, 'FM999999990')), r.nombre, trim(to_char(r.cantidad, 'FM999999990'));
            END IF;
        END IF;

        INSERT INTO core.entradas_inventario (insumo_unidad_id, tipo_entrada_id, fecha_operativa, cantidad,
                                              observacion, usuario_id, en_bodega, movimiento_bodega)
        VALUES (v_iu, core.fn_id_catalogo('tipos_entrada', v_tipo), v_fecha,
                CASE WHEN v_sacar THEN -r.cantidad ELSE r.cantidad END,
                left(CASE WHEN v_sacar THEN 'Sale de bodega para vender' ELSE 'Vuelve a bodega' END
                     || COALESCE(' · ' || v_obs, ''), 400), v_usuario, TRUE, v_mov),
               (v_iu, core.fn_id_catalogo('tipos_entrada', v_tipo), v_fecha,
                CASE WHEN v_sacar THEN r.cantidad ELSE -r.cantidad END,
                left(CASE WHEN v_sacar THEN 'Sacado de bodega' ELSE 'Devuelto a bodega' END
                     || COALESCE(' · ' || v_obs, ''), 400), v_usuario, FALSE, v_mov);
    END LOOP;

    RETURN jsonb_build_object(
        'movimiento_bodega', v_mov,
        'entradas', (SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.nombre, e.en_bodega), '[]'::JSONB)
                       FROM rest.entradas e WHERE e.movimiento_bodega = v_mov));
END;
$$;

/* -------------------------------------------- contar la bodega (saldo inicial) */
CREATE OR REPLACE FUNCTION rest.contar_bodega(p JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
    v_empresa INTEGER := core.fn_jwt_empresa();
    v_unidad  INTEGER := NULLIF(p ->> 'unidad_id', '')::INTEGER;
    v_fecha   DATE    := NULLIF(p ->> 'fecha', '')::DATE;
    v_obs     TEXT    := NULLIF(trim(COALESCE(p ->> 'observacion', '')), '');
    v_mov     BIGINT;
    v_iu      INTEGER;
    v_nombre  TEXT;
    v_contado NUMERIC;
    v_hay     NUMERIC;
    v_n       INTEGER := 0;
    c         JSONB;
BEGIN
    IF v_unidad IS NULL OR core.fn_empresa_de_unidad(v_unidad) IS DISTINCT FROM v_empresa THEN
        RAISE EXCEPTION 'Elige la sede.';
    END IF;
    PERFORM core.fn_preparar_operacion(v_usuario, 'stock', v_unidad);
    IF NOT (SELECT usa_bodega FROM core.unidades WHERE id = v_unidad) THEN
        RAISE EXCEPTION 'Esta sede no trabaja con bodega: actívala en Unidades.';
    END IF;
    IF v_fecha IS NULL THEN
        RAISE EXCEPTION 'Elige la jornada del conteo.';
    END IF;
    IF v_fecha > core.fn_fecha_operativa(v_empresa, now()) THEN
        RAISE EXCEPTION 'El conteo no puede ser de una jornada futura.';
    END IF;
    IF jsonb_typeof(p -> 'conteos') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'conteos') = 0 THEN
        RAISE EXCEPTION 'Escribe lo contado de al menos un producto.';
    END IF;

    v_mov := nextval('core.seq_movimiento_bodega');
    FOR c IN SELECT * FROM jsonb_array_elements(p -> 'conteos') LOOP
        SELECT iu.id, i.nombre INTO v_iu, v_nombre
          FROM core.insumo_unidades iu JOIN core.insumos i ON i.id = iu.insumo_id
         WHERE iu.unidad_id = v_unidad AND i.empresa_id = v_empresa AND i.activo
           AND i.codigo = upper(trim(COALESCE(c ->> 'codigo', '')));
        IF v_iu IS NULL THEN
            RAISE EXCEPTION 'El producto % no está activo en esta sede.', c ->> 'codigo';
        END IF;
        v_contado := NULLIF(c ->> 'cantidad', '')::NUMERIC;
        PERFORM core.fn_cantidad_entera(v_contado, 'Lo contado de «' || v_nombre || '»', TRUE);
        -- Lo que había en bodega HASTA esa jornada: el conteo la deja en lo contado
        v_hay := core.fn_saldo_bodega(v_iu, v_fecha);
        CONTINUE WHEN v_contado = v_hay;
        INSERT INTO core.entradas_inventario (insumo_unidad_id, tipo_entrada_id, fecha_operativa, cantidad,
                                              observacion, usuario_id, en_bodega, movimiento_bodega)
        VALUES (v_iu, core.fn_id_catalogo('tipos_entrada', 'bodega_ajuste'), v_fecha, v_contado - v_hay,
                left('Conteo de bodega: había ' || trim(to_char(v_hay, 'FM999999990')) || ', se contaron '
                     || trim(to_char(v_contado, 'FM999999990')) || COALESCE(' · ' || v_obs, ''), 400),
                v_usuario, TRUE, v_mov);
        v_n := v_n + 1;
    END LOOP;

    RETURN jsonb_build_object('movimiento_bodega', v_mov, 'ajustados', v_n);
END;
$$;

/* ---------------------------------------- el resumen de la bodega por fechas */
CREATE OR REPLACE FUNCTION rest.bodega_resumen(p_unidad_id INTEGER, p_desde DATE, p_hasta DATE)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = core, public
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
BEGIN
    IF core.fn_empresa_de_unidad(p_unidad_id) IS DISTINCT FROM core.fn_jwt_empresa()
       OR NOT core.fn_usuario_en_unidad(v_usuario, p_unidad_id) THEN
        RAISE EXCEPTION 'No trabajas en esa unidad.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT (core.fn_tiene_permiso(v_usuario, 'entradas') OR core.fn_tiene_permiso(v_usuario, 'stock')
            OR core.fn_tiene_permiso(v_usuario, 'cierres')) THEN
        RAISE EXCEPTION 'Tu perfil no puede ver la bodega.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_desde IS NULL OR p_hasta IS NULL OR p_desde > p_hasta THEN
        RAISE EXCEPTION 'Elige un rango de fechas válido.';
    END IF;

    RETURN (
        SELECT jsonb_build_object(
            'unidad_id', p_unidad_id, 'desde', p_desde, 'hasta', p_hasta,
            'filas', COALESCE(jsonb_agg(jsonb_build_object(
                'codigo', x.codigo, 'nombre', x.nombre, 'area', x.area,
                'inicial', x.inicial, 'entradas', x.entradas, 'traslados', x.traslados,
                'salidas', x.salidas, 'ajustes', x.ajustes,
                'saldo', x.inicial + x.entradas + x.traslados - x.salidas + x.ajustes)
              ORDER BY x.area, x.nombre), '[]'::JSONB))
          FROM (
            /* El PRIMER conteo de un producto (antes no tenía nada en bodega)
               es su saldo inicial, no un ajuste. */
            SELECT i.codigo, i.nombre, a.codigo AS area,
                   COALESCE(SUM(m.cantidad) FILTER (WHERE m.fecha_operativa < p_desde OR m.arranque), 0) AS inicial,
                   COALESCE(SUM(m.cantidad) FILTER (WHERE m.fecha_operativa >= p_desde AND m.tipo NOT IN
                       ('bodega_salida', 'bodega_regreso', 'bodega_ajuste', 'traslado', 'traslado_salida')), 0) AS entradas,
                   COALESCE(SUM(m.cantidad) FILTER (WHERE m.fecha_operativa >= p_desde AND m.tipo IN ('traslado', 'traslado_salida')), 0) AS traslados,
                   -COALESCE(SUM(m.cantidad) FILTER (WHERE m.fecha_operativa >= p_desde AND m.tipo IN ('bodega_salida', 'bodega_regreso')), 0) AS salidas,
                   COALESCE(SUM(m.cantidad) FILTER (WHERE m.fecha_operativa >= p_desde AND m.tipo = 'bodega_ajuste' AND NOT m.arranque), 0) AS ajustes
              FROM core.insumo_unidades iu
              JOIN core.insumos i            ON i.id = iu.insumo_id
              JOIN core.areas_inventario a   ON a.id = i.area_id
              LEFT JOIN LATERAL (
                    SELECT e.cantidad, e.fecha_operativa, te.codigo AS tipo,
                           (te.codigo = 'bodega_ajuste' AND NOT EXISTS (
                               SELECT 1 FROM core.entradas_inventario e0
                                WHERE e0.insumo_unidad_id = e.insumo_unidad_id AND e0.en_bodega AND e0.anulada_en IS NULL
                                  AND (e0.fecha_operativa, e0.id) < (e.fecha_operativa, e.id))) AS arranque
                      FROM core.entradas_inventario e
                      JOIN core.tipos_entrada te ON te.id = e.tipo_entrada_id
                     WHERE e.insumo_unidad_id = iu.id AND e.en_bodega AND e.anulada_en IS NULL
                       AND e.fecha_operativa <= p_hasta
              ) m ON TRUE
             WHERE iu.unidad_id = p_unidad_id
             GROUP BY iu.id, i.codigo, i.nombre, a.codigo, i.activo
            HAVING i.activo OR COUNT(m.tipo) > 0
          ) x);
END;
$$;

/* ------------------------------------------------ eliminar (anular) completo */
CREATE OR REPLACE FUNCTION rest.anular_entrada(p_entrada_id bigint, p_motivo text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'core', 'public'
AS $function$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
    v_lote    BIGINT;
    v_tras    BIGINT;
    v_mov     BIGINT;
    v_unidad  INTEGER;
    v_id      BIGINT;
    v_n       INTEGER := 0;
    v_motivo  TEXT := COALESCE(NULLIF(trim(COALESCE(p_motivo, '')), ''), 'Eliminada desde el panel');
    v_neg     TEXT;
    v_res     JSONB;
BEGIN
    SELECT e.lote_despiece, e.traslado_id, e.movimiento_bodega, iu.unidad_id INTO v_lote, v_tras, v_mov, v_unidad
      FROM core.entradas_inventario e
      JOIN core.insumo_unidades iu ON iu.id = e.insumo_unidad_id
      JOIN core.insumos i ON i.id = iu.insumo_id
     WHERE e.id = p_entrada_id AND i.empresa_id = core.fn_jwt_empresa();
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No se encontró la entrada.';
    END IF;

    -- (64) De un traslado: se deshace completo
    IF v_tras IS NOT NULL THEN
        v_res := rest.anular_traslado(v_tras, p_motivo) || jsonb_build_object('entrada_id', p_entrada_id);
    -- (75) Sacar/devolver/contar bodega: todas sus filas juntas
    ELSIF v_mov IS NOT NULL THEN
        PERFORM core.fn_preparar_operacion(v_usuario, 'entradas', v_unidad);
        IF EXISTS (SELECT 1 FROM core.entradas_inventario e
                     JOIN core.insumo_unidades iu ON iu.id = e.insumo_unidad_id
                     JOIN core.insumos i ON i.id = iu.insumo_id
                     JOIN core.cierres_inventario c ON c.unidad_id = iu.unidad_id AND c.area_id = i.area_id
                                                   AND c.fecha_operativa = e.fecha_operativa
                     JOIN core.estados_cierre ec ON ec.id = c.estado_cierre_id
                    WHERE e.movimiento_bodega = v_mov AND NOT e.en_bodega AND e.anulada_en IS NULL
                      AND ec.codigo = 'revisado') THEN
            RAISE EXCEPTION 'Un cierre de esa jornada ya fue revisado: el movimiento quedó congelado.';
        END IF;
        UPDATE core.entradas_inventario
           SET anulada_en = now(), anulada_por_id = v_usuario, motivo_anulacion = left(v_motivo, 300)
         WHERE movimiento_bodega = v_mov AND anulada_en IS NULL;
        GET DIAGNOSTICS v_n = ROW_COUNT;
    ELSE
        /* Sin lote: la de siempre. Con lote: todas las vivas del lote (si una no
           se puede, el error deshace las demás). */
        FOR v_id IN SELECT id FROM core.entradas_inventario
                     WHERE (v_lote IS NULL AND id = p_entrada_id)
                        OR (v_lote IS NOT NULL AND lote_despiece = v_lote AND anulada_en IS NULL)
                     ORDER BY id LOOP
            CALL api.sp_anular_entrada(v_id, v_motivo, v_usuario);
            v_n := v_n + 1;
        END LOOP;
    END IF;

    -- (75) Lo que ya salió de bodega no puede dejarla en negativo
    SELECT string_agg(DISTINCT i.nombre, ', ') INTO v_neg
      FROM core.entradas_inventario e
      JOIN core.insumo_unidades iu ON iu.id = e.insumo_unidad_id
      JOIN core.insumos i ON i.id = iu.insumo_id
     WHERE e.en_bodega AND e.anulada_por_id = v_usuario AND e.anulada_en = now()
       AND core.fn_saldo_bodega(iu.id) < 0;
    IF v_neg IS NOT NULL THEN
        RAISE EXCEPTION 'No se puede eliminar: la bodega quedaría en negativo en %. Parte de eso ya se sacó para vender.', v_neg;
    END IF;

    RETURN COALESCE(v_res, jsonb_build_object('entrada_id', p_entrada_id, 'anulada', TRUE, 'entradas_anuladas', v_n,
                                              'lote_despiece', v_lote, 'movimiento_bodega', v_mov));
END;
$function$;

/* Corregir no aplica a un movimiento de bodega: se elimina y se registra */
CREATE OR REPLACE FUNCTION rest.corregir_entrada(p_entrada_id bigint, p_datos jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'core', 'public'
AS $function$
DECLARE
    v_actual JSONB;
BEGIN
    SELECT to_jsonb(e) INTO v_actual FROM rest.entradas e WHERE e.entrada_id = p_entrada_id;
    IF v_actual IS NULL THEN
        RAISE EXCEPTION 'No se encontró la entrada (o ya no se puede corregir).';
    END IF;
    IF v_actual ->> 'traslado_id' IS NOT NULL THEN
        RAISE EXCEPTION 'Esta entrada es de un traslado: elimínalo (se deshace en las dos sedes) y regístralo de nuevo.';
    END IF;
    IF v_actual ->> 'lote_despiece' IS NOT NULL THEN
        RAISE EXCEPTION 'Esta entrada salió del despiece «%»: elimínala (se va el despiece completo) y regístralo de nuevo.',
              v_actual ->> 'despiece';
    END IF;
    IF v_actual ->> 'movimiento_bodega' IS NOT NULL THEN
        RAISE EXCEPTION 'Es un movimiento de bodega: elimínalo y regístralo de nuevo.';
    END IF;

    PERFORM rest.anular_entrada(p_entrada_id, 'Corregida desde el panel');
    RETURN rest.registrar_entrada(
        jsonb_build_object('unidad_id', v_actual -> 'unidad_id', 'codigo', v_actual -> 'codigo',
                           'tipo', v_actual -> 'tipo', 'cantidad', v_actual -> 'cantidad',
                           'observacion', v_actual -> 'observacion', 'fecha', v_actual -> 'fecha_operativa')
        || jsonb_strip_nulls(COALESCE(p_datos, '{}')));
END;
$function$;

/* ---------------------------------------------------------------- permisos */
REVOKE ALL ON FUNCTION rest.configurar_bodega(INTEGER, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION rest.mover_bodega(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION rest.contar_bodega(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION rest.bodega_resumen(INTEGER, DATE, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.fn_saldo_bodega(INTEGER, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rest.configurar_bodega(INTEGER, BOOLEAN) TO taseca_app;
GRANT EXECUTE ON FUNCTION rest.mover_bodega(JSONB) TO taseca_app;
GRANT EXECUTE ON FUNCTION rest.contar_bodega(JSONB) TO taseca_app;
GRANT EXECUTE ON FUNCTION rest.bodega_resumen(INTEGER, DATE, DATE) TO taseca_app;
GRANT EXECUTE ON FUNCTION core.fn_saldo_bodega(INTEGER, DATE) TO taseca_app;
