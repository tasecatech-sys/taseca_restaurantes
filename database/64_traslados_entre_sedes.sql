/* ============================================================================
   64 · TRASLADOS ENTRE SEDES

   Hasta hoy «Traslado entre unidades» era sólo un tipo de entrada: sumaba
   en la sede que recibe y la que envía no se enteraba (su cruce mostraba
   el faltante). Ahora un traslado es UN registro con dos movimientos
   enlazados, en la misma jornada:

       sede que envía   →  −N  (tipo «Traslado a otra sede»)
       sede que recibe  →  +N  (tipo «Traslado desde otra sede»)

   · Lo registra quien RECIBE (permiso «entradas» en su sede): elige la
     sede de origen y el producto —o un despiece: 18 pollos enteros salen
     como 36 pechugas, 36 alas…— y la cantidad.
   · Los dos tipos los genera el sistema: ya no se registra un traslado
     suelto (sin origen) desde Entradas.
   · Se anula completo: eliminar cualquiera de los dos movimientos
     elimina el traslado entero, y se deshace en las dos sedes.
   · La salida es una entrada NEGATIVA: así el EN del cruce de la sede que
     envía ya la resta, y el stock baja. Sólo un traslado puede tener
     cantidad negativa.

   Idempotente. Construido sobre el texto de PRODUCCIÓN de cada objeto.
   ============================================================================ */

SET search_path = core, public;

/* ---------- Tipos ---------- */
UPDATE core.tipos_entrada SET nombre = 'Traslado desde otra sede', automatico = TRUE WHERE codigo = 'traslado';
INSERT INTO core.tipos_entrada (id, codigo, nombre, automatico)
SELECT (SELECT COALESCE(max(id), 0) + 1 FROM core.tipos_entrada), 'traslado_salida', 'Traslado a otra sede', TRUE
 WHERE NOT EXISTS (SELECT 1 FROM core.tipos_entrada WHERE codigo = 'traslado_salida');

/* ---------- El traslado ---------- */
CREATE TABLE IF NOT EXISTS core.traslados (
    id                 BIGSERIAL PRIMARY KEY,
    empresa_id         INTEGER NOT NULL REFERENCES core.empresas(id) ON DELETE CASCADE,
    unidad_origen_id   INTEGER NOT NULL REFERENCES core.unidades(id),
    unidad_destino_id  INTEGER NOT NULL REFERENCES core.unidades(id),
    fecha_operativa    DATE    NOT NULL,
    observacion        VARCHAR(400),
    usuario_id         INTEGER REFERENCES core.usuarios(id),
    creado_en          TIMESTAMPTZ NOT NULL DEFAULT now(),
    anulado_en         TIMESTAMPTZ,
    anulado_por_id     INTEGER REFERENCES core.usuarios(id),
    motivo_anulacion   VARCHAR(300),
    CONSTRAINT ck_traslados_sedes CHECK (unidad_origen_id <> unidad_destino_id)
);
COMMENT ON TABLE core.traslados IS
    'Mercancía que pasa de una sede a otra: una salida (−) en el origen y una entrada (+) en el destino, enlazadas (64).';
CREATE INDEX IF NOT EXISTS ix_traslados_empresa ON core.traslados (empresa_id, fecha_operativa);
ALTER TABLE core.traslados ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core.traslados FROM PUBLIC;

ALTER TABLE core.entradas_inventario ADD COLUMN IF NOT EXISTS traslado_id BIGINT REFERENCES core.traslados(id);
CREATE INDEX IF NOT EXISTS ix_entradas_traslado ON core.entradas_inventario (traslado_id) WHERE traslado_id IS NOT NULL;

/* Sólo la salida de un traslado es negativa */
ALTER TABLE core.entradas_inventario DROP CONSTRAINT IF EXISTS entradas_inventario_cantidad_check;
DO $$ BEGIN
    ALTER TABLE core.entradas_inventario ADD CONSTRAINT entradas_inventario_cantidad_check
        CHECK (cantidad > 0 OR (cantidad < 0 AND traslado_id IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

/* El stock sube con cada entrada (texto de producción). Con la salida de
   un traslado baja; nunca por debajo de cero (el stock guardado es lo
   último contado: el número bueno lo da el cruce). */
CREATE OR REPLACE FUNCTION core.tg_entradas_stock()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'core', 'public'
AS $function$
BEGIN
    UPDATE core.insumo_unidades
       SET stock_actual = GREATEST(stock_actual + NEW.cantidad, 0), actualizado_en = now()
     WHERE id = NEW.insumo_unidad_id;
    RETURN NEW;
END;
$function$;

/* ---------- Registrar ---------- */
/* p: {origen_id, destino_id, fecha, codigo | despiece_id, cantidad, observacion} */
CREATE OR REPLACE FUNCTION rest.registrar_traslado(p jsonb)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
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
    v_tras     BIGINT;
    r          RECORD;
    v_iu_o     INTEGER;
    v_iu_d     INTEGER;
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

    SELECT nombre INTO v_nom_o FROM core.unidades WHERE id = v_origen;
    SELECT nombre INTO v_nom_d FROM core.unidades WHERE id = v_destino;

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

        INSERT INTO core.entradas_inventario (insumo_unidad_id, tipo_entrada_id, fecha_operativa, cantidad,
                                              observacion, usuario_id, traslado_id)
        VALUES (v_iu_o, core.fn_id_catalogo('tipos_entrada', 'traslado_salida'), v_fecha, -r.cantidad,
                left('Traslado a ' || v_nom_d || COALESCE(' · ' || v_obs, ''), 400), v_usuario, v_tras),
               (v_iu_d, core.fn_id_catalogo('tipos_entrada', 'traslado'), v_fecha, r.cantidad,
                left('Traslado desde ' || v_nom_o || COALESCE(' · ' || v_obs, ''), 400), v_usuario, v_tras);
    END LOOP;

    RETURN jsonb_build_object(
        'traslado_id', v_tras,
        'entradas', (SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.nombre), '[]'::JSONB)
                       FROM rest.entradas e WHERE e.traslado_id = v_tras AND e.unidad_id = v_destino));
END;
$$;
REVOKE ALL ON FUNCTION rest.registrar_traslado(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rest.registrar_traslado(jsonb) TO taseca_app;

/* ---------- Anular (completo, en las dos sedes) ---------- */
CREATE OR REPLACE FUNCTION rest.anular_traslado(p_traslado_id BIGINT, p_motivo TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
    v_t       core.traslados;
    v_motivo  TEXT := COALESCE(NULLIF(trim(COALESCE(p_motivo, '')), ''), 'Eliminado desde el panel');
    v_n       INTEGER;
BEGIN
    SELECT * INTO v_t FROM core.traslados
     WHERE id = p_traslado_id AND empresa_id = core.fn_jwt_empresa() FOR UPDATE;
    IF v_t.id IS NULL THEN
        RAISE EXCEPTION 'No se encontró el traslado.';
    END IF;
    IF v_t.anulado_en IS NOT NULL THEN
        RAISE EXCEPTION 'Ese traslado ya estaba eliminado.';
    END IF;
    -- Puede deshacerlo quien registra entradas en cualquiera de las dos sedes
    IF NOT (core.fn_usuario_en_unidad(v_usuario, v_t.unidad_destino_id)
            OR core.fn_usuario_en_unidad(v_usuario, v_t.unidad_origen_id)) THEN
        RAISE EXCEPTION 'No trabajas en ninguna de las dos sedes del traslado.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM core.fn_preparar_operacion(v_usuario, 'entradas',
        CASE WHEN core.fn_usuario_en_unidad(v_usuario, v_t.unidad_destino_id) THEN v_t.unidad_destino_id
             ELSE v_t.unidad_origen_id END);
    IF EXISTS (SELECT 1 FROM core.entradas_inventario e
                 JOIN core.insumo_unidades iu ON iu.id = e.insumo_unidad_id
                 JOIN core.insumos i ON i.id = iu.insumo_id
                 JOIN core.cierres_inventario c ON c.unidad_id = iu.unidad_id AND c.area_id = i.area_id
                                               AND c.fecha_operativa = e.fecha_operativa
                 JOIN core.estados_cierre ec ON ec.id = c.estado_cierre_id
                WHERE e.traslado_id = v_t.id AND ec.codigo = 'revisado') THEN
        RAISE EXCEPTION 'Un cierre de esa jornada ya fue revisado: el traslado quedó congelado.';
    END IF;

    UPDATE core.entradas_inventario
       SET anulada_en = now(), anulada_por_id = v_usuario, motivo_anulacion = left(v_motivo, 300)
     WHERE traslado_id = v_t.id AND anulada_en IS NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    UPDATE core.traslados
       SET anulado_en = now(), anulado_por_id = v_usuario, motivo_anulacion = left(v_motivo, 300)
     WHERE id = v_t.id;

    RETURN jsonb_build_object('traslado_id', v_t.id, 'anulado', TRUE, 'entradas_anuladas', v_n);
END;
$$;
REVOKE ALL ON FUNCTION rest.anular_traslado(BIGINT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rest.anular_traslado(BIGINT, TEXT) TO taseca_app;

/* rest.entradas (texto de producción): + el traslado y la otra sede, al final */
CREATE OR REPLACE VIEW rest.entradas AS
 WITH sesion AS MATERIALIZED (
         SELECT core.fn_jwt_usuario() AS usuario_id,
            core.fn_jwt_empresa() AS empresa_id
        )
 SELECT e.id AS entrada_id,
    i.empresa_id,
    iu.unidad_id,
    i.codigo,
    i.nombre,
    a.codigo AS area,
    e.cantidad,
    te.codigo AS tipo,
    e.observacion,
    e.fecha_operativa,
    e.usuario_id,
    us.nombre AS registrada_por,
    e.creado_en,
    p.codigo AS factura,
    e.lote_despiece,
    d.nombre AS despiece,
    e.traslado_id,
    uo.nombre AS traslado_otra_sede
   FROM ((((((((core.entradas_inventario e
     JOIN core.insumo_unidades iu ON ((iu.id = e.insumo_unidad_id)))
     JOIN core.insumos i ON ((i.id = iu.insumo_id)))
     JOIN sesion s ON ((s.empresa_id = i.empresa_id)))
     JOIN core.areas_inventario a ON ((a.id = i.area_id)))
     JOIN core.tipos_entrada te ON ((te.id = e.tipo_entrada_id)))
     LEFT JOIN core.usuarios us ON ((us.id = e.usuario_id)))
     LEFT JOIN core.pedidos p ON ((p.id = e.pedido_id)))
     LEFT JOIN core.despieces d ON ((d.id = e.despiece_id)))
     LEFT JOIN core.traslados t ON t.id = e.traslado_id
     LEFT JOIN core.unidades uo ON uo.id = CASE WHEN iu.unidad_id = t.unidad_destino_id THEN t.unidad_origen_id
                                                ELSE t.unidad_destino_id END
  WHERE ((e.anulada_en IS NULL) AND (e.fecha_operativa >= (core.fn_fecha_operativa(i.empresa_id, now()) - 62)) AND core.fn_usuario_en_unidad(s.usuario_id, iu.unidad_id) AND (EXISTS ( SELECT 1
           FROM unnest(ARRAY['stock'::text, 'entradas'::text, 'cierres'::text]) p2(p2)
          WHERE api.fn_tiene_permiso(s.usuario_id, (p2.p2)::character varying))));

/* Eliminar una entrada (texto de producción): si es de un traslado, se va
   el traslado completo, en las dos sedes */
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
    v_id      BIGINT;
    v_n       INTEGER := 0;
BEGIN
    SELECT e.lote_despiece, e.traslado_id INTO v_lote, v_tras
      FROM core.entradas_inventario e
      JOIN core.insumo_unidades iu ON iu.id = e.insumo_unidad_id
      JOIN core.insumos i ON i.id = iu.insumo_id
     WHERE e.id = p_entrada_id AND i.empresa_id = core.fn_jwt_empresa();
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No se encontró la entrada.';
    END IF;

    -- (64) De un traslado: se deshace completo
    IF v_tras IS NOT NULL THEN
        RETURN rest.anular_traslado(v_tras, p_motivo) || jsonb_build_object('entrada_id', p_entrada_id);
    END IF;

    /* Sin lote: la de siempre. Con lote: todas las vivas del lote (si una no
       se puede, el error deshace las demás). */
    FOR v_id IN SELECT id FROM core.entradas_inventario
                 WHERE (v_lote IS NULL AND id = p_entrada_id)
                    OR (v_lote IS NOT NULL AND lote_despiece = v_lote AND anulada_en IS NULL)
                 ORDER BY id LOOP
        CALL api.sp_anular_entrada(v_id, COALESCE(NULLIF(trim(p_motivo), ''), 'Eliminada desde el panel'), v_usuario);
        v_n := v_n + 1;
    END LOOP;
    RETURN jsonb_build_object('entrada_id', p_entrada_id, 'anulada', TRUE, 'entradas_anuladas', v_n, 'lote_despiece', v_lote);
END;
$function$;

/* Corregir una entrada (texto de producción): un traslado no se corrige
   por partes */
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

    PERFORM rest.anular_entrada(p_entrada_id, 'Corregida desde el panel');
    RETURN rest.registrar_entrada(
        jsonb_build_object('unidad_id', v_actual -> 'unidad_id', 'codigo', v_actual -> 'codigo',
                           'tipo', v_actual -> 'tipo', 'cantidad', v_actual -> 'cantidad',
                           'observacion', v_actual -> 'observacion', 'fecha', v_actual -> 'fecha_operativa')
        || jsonb_strip_nulls(COALESCE(p_datos, '{}')));
END;
$function$;
