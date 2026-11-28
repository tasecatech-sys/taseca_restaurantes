/* ============================================================================
   63 · LO VENDIDO DESPUÉS DEL CIERRE VA A LA JORNADA SIGUIENTE (inventario)

   El caso (Gusti, 27/11): el cierre de inventario se hizo a las 11:23 pm,
   pero la jornada va hasta las 11 am, así que lo vendido a las 11:40 pm
   seguía siendo de la jornada YA CERRADA. El conteo no lo vio, la Z sí lo
   contaba, y al anular el agua de las 11:40 el sistema la trató como
   «jornada cerrada»: siguió en la Z y volvió como entrada del otro día.

   REGLA
     Lo vendido en un área DESPUÉS de registrar su cierre de la jornada
     cuenta en la Z de la jornada SIGUIENTE (la que arranca con ese
     conteo). La factura NO cambia: conserva su fecha, y su plata sigue en
     la caja de su día. Esto mueve sólo el inventario.

     · core.fn_jornada_inventario(unidad, área, fecha, momento) dice a qué
       jornada de inventario va lo vendido en ese momento.
     · La Z (core.fn_z_insumo y api.v_cruce_inventario) cuenta por esa
       jornada.
     · Anular: si la venta fue después del cierre, su jornada de inventario
       es la siguiente, que no está cerrada → deja de contar y ya. Sólo si
       ESA jornada también está cerrada vuelve como entrada.

   Idempotente. Construido sobre el texto de PRODUCCIÓN de cada objeto.
   ============================================================================ */

SET search_path = core, public;

/* Sólo los cierres registrados desde esta migración cortan las ventas.
   Los de antes conservan su cruce tal cual (el histórico no se toca: el
   de Gusti del 27/11 se corrigió al otro día con un conteo que ya veía
   esas ventas). Se agrega con DEFAULT FALSE —las filas existentes quedan
   en FALSE sin tocarlas: un UPDATE dispararía los triggers de corrección
   y de auditoría— y luego el default pasa a TRUE para los nuevos. */
ALTER TABLE core.cierres_inventario ADD COLUMN IF NOT EXISTS corta_ventas BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE core.cierres_inventario ALTER COLUMN corta_ventas SET DEFAULT TRUE;
COMMENT ON COLUMN core.cierres_inventario.corta_ventas IS
    'Lo vendido después de registrar este cierre cuenta en la jornada siguiente (63). FALSE en los cierres anteriores a la regla.';

CREATE OR REPLACE FUNCTION core.fn_jornada_inventario(p_unidad_id INTEGER, p_area_id INTEGER,
                                                      p_fecha DATE, p_momento TIMESTAMPTZ)
RETURNS DATE
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
    SELECT CASE
             WHEN EXISTS (SELECT 1 FROM core.cierres_inventario c
                           WHERE c.unidad_id = p_unidad_id AND c.area_id = p_area_id
                             AND c.fecha_operativa = p_fecha AND c.corta_ventas
                             AND c.creado_en < p_momento)
             THEN p_fecha + 1
             ELSE p_fecha
           END;
$$;
COMMENT ON FUNCTION core.fn_jornada_inventario(INTEGER, INTEGER, DATE, TIMESTAMPTZ) IS
    'Jornada de INVENTARIO de lo vendido: la de la factura, o la siguiente si el área ya tenía cierre de esa jornada cuando se vendió.';
REVOKE ALL ON FUNCTION core.fn_jornada_inventario(INTEGER, INTEGER, DATE, TIMESTAMPTZ) FROM PUBLIC;
-- La usa api.v_cruce_inventario, que leen la aplicación y el usuario de lectura
GRANT EXECUTE ON FUNCTION core.fn_jornada_inventario(INTEGER, INTEGER, DATE, TIMESTAMPTZ) TO taseca_app, taseca_lectura;

/* La Z de un insumo entre dos cierres (texto de producción + 63) */
CREATE OR REPLACE FUNCTION core.fn_z_insumo(p_insumo_unidad_id integer, p_desde_excl date, p_hasta date)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'core', 'public'
AS $function$
    /* (58) Cada línea de la receta gasta el insumo ELEGIDO al vender, si se
       eligió uno; si no, el de la receta.
       (63) Cuenta por la jornada de INVENTARIO: lo vendido después del
       cierre del área va a la jornada siguiente. */
    SELECT COALESCE(SUM(it.cantidad * pi.cantidad), 0)
      FROM core.insumo_unidades iu
      JOIN core.insumos s           ON s.id = iu.insumo_id
      JOIN core.pedidos p           ON p.unidad_id = iu.unidad_id
      JOIN core.pedido_items it     ON it.pedido_id = p.id
      JOIN core.producto_insumos pi ON pi.producto_id = it.producto_id
      LEFT JOIN core.pedido_item_cambios cb
             ON cb.pedido_item_id = it.id AND cb.insumo_original_id = pi.insumo_id
      JOIN core.estados_pedido ep   ON ep.id = p.estado_pedido_id
     WHERE iu.id = p_insumo_unidad_id
       AND COALESCE(cb.insumo_elegido_id, pi.insumo_id) = iu.insumo_id
       AND p.fecha_operativa >= p_desde_excl          -- la del día anterior puede pasar a éste
       AND p.fecha_operativa <= p_hasta
       AND core.fn_jornada_inventario(p.unidad_id, s.area_id, p.fecha_operativa, p.creado_en) >  p_desde_excl
       AND core.fn_jornada_inventario(p.unidad_id, s.area_id, p.fecha_operativa, p.creado_en) <= p_hasta
       AND (ep.cuenta_como_venta
            /* Una factura anulada deja de contar… salvo que su mercancía NO
               haya vuelto: porque se dio de baja, o porque la jornada ya
               estaba cerrada y volvió como entrada de otro día. En los dos
               casos lo consumido se consumió. */
            OR (ep.codigo = 'anulado'
                AND (core.fn_item_dado_de_baja(it.id)
                     OR EXISTS (SELECT 1 FROM core.entradas_inventario e
                                 WHERE e.pedido_id = p.id AND e.insumo_unidad_id = iu.id))));
$function$;

/* El cruce de los cierres guardados (texto de producción + 63: la Z por
   jornada de inventario) */
CREATE OR REPLACE VIEW api.v_cruce_inventario AS
 WITH base AS (
         SELECT d.id AS cierre_detalle_id,
            c.id AS cierre_id,
            c.unidad_id,
            c.area_id,
            c.fecha_operativa,
            d.insumo_unidad_id,
            iu.insumo_id,
            d.saldo_fisico,
            ant.saldo_fisico AS saldo_anterior,
            ant.fecha_operativa AS fecha_anterior
           FROM (((core.cierre_detalles d
             JOIN core.cierres_inventario c ON ((c.id = d.cierre_id)))
             JOIN core.insumo_unidades iu ON ((iu.id = d.insumo_unidad_id)))
             LEFT JOIN LATERAL ( SELECT d2.saldo_fisico,
                    c2.fecha_operativa
                   FROM (core.cierre_detalles d2
                     JOIN core.cierres_inventario c2 ON ((c2.id = d2.cierre_id)))
                  WHERE ((d2.insumo_unidad_id = d.insumo_unidad_id) AND (c2.fecha_operativa < c.fecha_operativa))
                  ORDER BY c2.fecha_operativa DESC
                 LIMIT 1) ant ON (true))
        )
 SELECT b.cierre_id,
    b.cierre_detalle_id,
    b.unidad_id,
    u.empresa_id,
    u.nombre AS unidad,
    a.codigo AS area,
    b.fecha_operativa,
    b.fecha_anterior,
    i.codigo,
    i.nombre AS insumo,
    COALESCE(b.saldo_anterior, (0)::numeric) AS inicial,
    (b.saldo_anterior IS NULL) AS sin_cierre_anterior,
    x.en AS entradas,
    x.z AS ventas,
    b.saldo_fisico,
    ((COALESCE(b.saldo_anterior, (0)::numeric) + x.en) - x.z) AS saldo_esperado,
    (((COALESCE(b.saldo_anterior, (0)::numeric) + x.en) - x.z) - b.saldo_fisico) AS diferencia
   FROM ((((base b
     JOIN core.unidades u ON ((u.id = b.unidad_id)))
     JOIN core.areas_inventario a ON ((a.id = b.area_id)))
     JOIN core.insumos i ON ((i.id = b.insumo_id)))
     CROSS JOIN LATERAL ( SELECT ( SELECT COALESCE(sum(e.cantidad), (0)::numeric) AS "coalesce"
                   FROM core.entradas_inventario e
                  WHERE ((e.insumo_unidad_id = b.insumo_unidad_id) AND (e.anulada_en IS NULL) AND (e.fecha_operativa > COALESCE(b.fecha_anterior, (b.fecha_operativa - 1))) AND (e.fecha_operativa <= b.fecha_operativa))) AS en,
            ( SELECT COALESCE(sum(((it.cantidad)::numeric * pi.cantidad)), (0)::numeric) AS "coalesce"
                   FROM ((((core.pedidos p
                     JOIN core.pedido_items it ON ((it.pedido_id = p.id)))
                     JOIN core.producto_insumos pi ON ((pi.producto_id = it.producto_id)))
                     LEFT JOIN core.pedido_item_cambios cb ON (((cb.pedido_item_id = it.id) AND (cb.insumo_original_id = pi.insumo_id))))
                     JOIN core.estados_pedido ep ON ((ep.id = p.estado_pedido_id)))
                  WHERE ((p.unidad_id = b.unidad_id) AND (COALESCE(cb.insumo_elegido_id, pi.insumo_id) = b.insumo_id)
                    -- (63) por jornada de INVENTARIO: lo vendido después del cierre va a la siguiente
                    AND (p.fecha_operativa >= COALESCE(b.fecha_anterior, (b.fecha_operativa - 1))) AND (p.fecha_operativa <= b.fecha_operativa)
                    AND (core.fn_jornada_inventario(p.unidad_id, b.area_id, p.fecha_operativa, p.creado_en) > COALESCE(b.fecha_anterior, (b.fecha_operativa - 1)))
                    AND (core.fn_jornada_inventario(p.unidad_id, b.area_id, p.fecha_operativa, p.creado_en) <= b.fecha_operativa)
                    AND (ep.cuenta_como_venta OR (((ep.codigo)::text = 'anulado'::text) AND (core.fn_item_dado_de_baja(it.id) OR (EXISTS ( SELECT 1
                           FROM core.entradas_inventario e2
                          WHERE ((e2.pedido_id = p.id) AND (e2.insumo_unidad_id = b.insumo_unidad_id))))))))) AS z) x);

/* Anular (texto de producción + 63: la jornada cerrada se mira por la
   jornada de INVENTARIO de la venta, por área) */
CREATE OR REPLACE PROCEDURE api.sp_anular_pedido(IN p_pedido_id bigint, IN p_motivo character varying, IN p_usuario_id integer, IN p_items_baja bigint[] DEFAULT NULL::bigint[])
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'core', 'public'
AS $procedure$
DECLARE
    v_pedido     core.pedidos;
    v_estado     VARCHAR;
    v_hoy        DATE;
    v_retorno    DATE;
    v_diferido   BOOLEAN := FALSE;
    v_consumo    RECORD;
    v_anulacion  BIGINT;
    v_baja       BIGINT[] := COALESCE(p_items_baja, '{}');
    v_nombres    TEXT;
    v_vuelve     INTEGER[] := '{}';   -- (63) lo que vuelve como entrada: insumo de la sede,
    v_cuanto     NUMERIC[] := '{}';   --      cuánto
    v_cuando     DATE[]    := '{}';   --      y a qué jornada
BEGIN
    SELECT * INTO v_pedido FROM core.pedidos WHERE id = p_pedido_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Esa factura no existe.';
    END IF;

    PERFORM core.fn_preparar_operacion(p_usuario_id, 'pedidos_anular', v_pedido.unidad_id);

    SELECT codigo INTO v_estado FROM core.estados_pedido WHERE id = v_pedido.estado_pedido_id;
    IF v_estado = 'anulado' THEN
        RAISE EXCEPTION 'Esa factura ya está anulada. No se puede anular dos veces.';
    ELSIF v_estado = 'cancelado' THEN
        RAISE EXCEPTION 'Ese pedido está cancelado: nunca fue una venta efectiva, no hay nada que anular.';
    ELSIF length(trim(COALESCE(p_motivo, ''))) < 3 THEN
        RAISE EXCEPTION 'Hay que escribir el motivo de la anulación.';
    END IF;

    v_hoy := core.fn_fecha_operativa(v_pedido.empresa_id, now());

    /* Por área: su jornada de inventario (63: la siguiente si se vendió
       después del cierre) y si ESA jornada ya está cerrada. Lo de un área
       cerrada vuelve como entrada de una jornada abierta: la de hoy, y
       nunca una ya cerrada. Se junta aquí y se registra más abajo. */
    FOR v_consumo IN
        SELECT x.insumo_unidad_id, x.cantidad,
               EXISTS (SELECT 1 FROM core.cierres_inventario c
                        WHERE c.unidad_id = v_pedido.unidad_id AND c.area_id = x.area_id
                          AND c.fecha_operativa = x.jornada) AS area_cerrada,
               GREATEST(v_hoy, x.jornada + 1) AS retorno
          FROM (
            SELECT iu.id AS insumo_unidad_id, s.area_id,
                   core.fn_jornada_inventario(v_pedido.unidad_id, s.area_id, v_pedido.fecha_operativa, v_pedido.creado_en) AS jornada,
                   SUM(i.cantidad * pi.cantidad) AS cantidad
              FROM core.pedido_items i
              JOIN core.producto_insumos pi ON pi.producto_id = i.producto_id
              -- (58) El insumo consumido es el elegido al vender, si se eligió
              LEFT JOIN core.pedido_item_cambios cb ON cb.pedido_item_id = i.id AND cb.insumo_original_id = pi.insumo_id
              JOIN core.insumos s           ON s.id = COALESCE(cb.insumo_elegido_id, pi.insumo_id)
              JOIN core.insumo_unidades iu  ON iu.insumo_id = s.id AND iu.unidad_id = v_pedido.unidad_id
             WHERE i.pedido_id = p_pedido_id
               AND NOT (i.id = ANY (v_baja))   -- lo dado de baja no vuelve
             GROUP BY iu.id, s.area_id
          ) x
    LOOP
        /* Nunca las dos cosas a la vez, o el inventario vuelve dos veces:
             · área SIN cierre en su jornada de inventario → basta con que la
               factura anulada deje de contar en esa Z
             · área YA cerrada → ese cierre no se toca; la mercancía vuelve
               como entrada de una jornada abierta */
        CONTINUE WHEN NOT v_consumo.area_cerrada;
        v_diferido := TRUE;
        v_retorno  := GREATEST(COALESCE(v_retorno, v_consumo.retorno), v_consumo.retorno);
        v_vuelve   := v_vuelve || v_consumo.insumo_unidad_id;
        v_cuanto   := v_cuanto || v_consumo.cantidad;
        v_cuando   := v_cuando || v_consumo.retorno;
    END LOOP;
    v_retorno := CASE WHEN v_diferido THEN v_retorno ELSE v_pedido.fecha_operativa END;

    INSERT INTO core.anulaciones (pedido_id, motivo, usuario_id, jornada_original, jornada_retorno)
    VALUES (p_pedido_id, trim(p_motivo), p_usuario_id, v_pedido.fecha_operativa, v_retorno)
    RETURNING id INTO v_anulacion;

    /* Lo que NO vuelve al inventario. Tienen que ser ítems de esta factura:
       marcar el plato de otra sería dar de baja mercancía ajena. */
    IF array_length(v_baja, 1) > 0 THEN
        IF EXISTS (SELECT 1 FROM unnest(v_baja) x
                    WHERE x NOT IN (SELECT id FROM core.pedido_items WHERE pedido_id = p_pedido_id)) THEN
            RAISE EXCEPTION 'Sólo se pueden dar de baja productos de esta misma factura.'
                  USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        INSERT INTO core.anulacion_items (anulacion_id, pedido_item_id)
        SELECT v_anulacion, x FROM unnest(v_baja) x;

        SELECT string_agg(i.cantidad || '× ' || i.nombre, ', ' ORDER BY i.id) INTO v_nombres
          FROM core.pedido_items i WHERE i.id = ANY (v_baja);
    END IF;

    INSERT INTO core.entradas_inventario (insumo_unidad_id, tipo_entrada_id, fecha_operativa, cantidad,
                                          observacion, pedido_id, usuario_id)
    SELECT r.iu, core.fn_id_catalogo('tipos_entrada', 'retorno_anulacion'), r.cuando, r.cuanto,
           'Retorno por anulación de la factura ' || v_pedido.codigo ||
           ' (jornada ' || v_pedido.fecha_operativa || '). Motivo: ' || trim(p_motivo),
           p_pedido_id, p_usuario_id
      FROM unnest(v_vuelve, v_cuanto, v_cuando) AS r(iu, cuanto, cuando);

    UPDATE core.pedidos SET estado_pedido_id = core.fn_id_catalogo('estados_pedido', 'anulado')
     WHERE id = p_pedido_id;

    INSERT INTO core.pedido_historial (pedido_id, descripcion, usuario_id)
    VALUES (p_pedido_id, 'Factura ANULADA: ' || trim(p_motivo) ||
            CASE WHEN v_nombres IS NOT NULL THEN ' · dado de baja: ' || v_nombres ELSE '' END ||
            CASE WHEN v_diferido THEN ' · retorno imputado a la jornada ' || v_retorno ELSE '' END,
            p_usuario_id);
END;
$procedure$;

/* rest.cierres (texto de producción): + corta_ventas, al final, para que
   el panel aplique la misma regla en Stock */
CREATE OR REPLACE VIEW rest.cierres AS
 WITH sesion AS MATERIALIZED (
         SELECT core.fn_jwt_usuario() AS usuario_id,
            core.fn_jwt_empresa() AS empresa_id
        )
 SELECT c.id AS cierre_id,
    u.empresa_id,
    c.unidad_id,
    a.codigo AS area,
    c.fecha_operativa,
    ec.codigo AS estado,
    c.observacion,
    c.aplicado_a_stock,
    c.registrado_por_id,
    ur.nombre AS registrado_por,
    uv.nombre AS revisado_por,
    c.revisado_en,
    c.creado_en,
    c.actualizado_en,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('codigo', i.codigo, 'nombre', i.nombre, 'saldo', d.saldo_fisico) ORDER BY i.codigo) AS jsonb_agg
           FROM ((core.cierre_detalles d
             JOIN core.insumo_unidades iu ON ((iu.id = d.insumo_unidad_id)))
             JOIN core.insumos i ON ((i.id = iu.insumo_id)))
          WHERE (d.cierre_id = c.id)), '[]'::jsonb) AS productos,
    c.conteo_despieces,
    c.corta_ventas
   FROM ((((((core.cierres_inventario c
     JOIN core.unidades u ON ((u.id = c.unidad_id)))
     JOIN sesion s ON ((s.empresa_id = u.empresa_id)))
     JOIN core.areas_inventario a ON ((a.id = c.area_id)))
     JOIN core.estados_cierre ec ON ((ec.id = c.estado_cierre_id)))
     LEFT JOIN core.usuarios ur ON ((ur.id = c.registrado_por_id)))
     LEFT JOIN core.usuarios uv ON ((uv.id = c.revisado_por_id)))
  WHERE ((c.fecha_operativa >= (core.fn_fecha_operativa(u.empresa_id, now()) - 62)) AND core.fn_usuario_en_unidad(s.usuario_id, c.unidad_id) AND (EXISTS ( SELECT 1
           FROM unnest(ARRAY['stock'::text, 'cierres'::text, 'cierres_registrar'::text]) p(p)
          WHERE api.fn_tiene_permiso(s.usuario_id, (p.p)::character varying))));
