/* ============================================================================
   73 · LA CAJA CONFIRMA LA ENTREGA, Y LO DE AYER SE CIERRA SOLO

   Con comanda (52) la caja marcaba «Listo», pero no tenía cómo marcar
   «Entregado»: los pedidos pagados se quedaban en «Listo» para siempre
   (Gusti, 3/12: 53 en la sede principal).

   1. rest.comanda_entregada(pedido): la caja confirma la entrega. Una venta
      de mostrador pasa directo desde «En preparación» (el cliente la recibe
      ahí mismo); lo demás, desde «Listo» o «En camino».

   2. core.empresas.entrega_automatica (apagado; se prende en ⚙️ El
      restaurante): cada hora, lo que quedó abierto de un día anterior, YA
      COBRADO y con más de 4 horas, pasa a «Entregado». Lo que no se ha
      cobrado no se toca: no se sabe si se entregó. Queda en el historial.

   Idempotente.
   ============================================================================ */

SET search_path = core, public;

ALTER TABLE core.empresas ADD COLUMN IF NOT EXISTS entrega_automatica BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN core.empresas.entrega_automatica IS
    'Lo cobrado que quedó abierto de un día anterior pasa solo a entregado (73).';

DO $$
DECLARE
    v_def TEXT := pg_get_viewdef('rest.empresas'::regclass);
BEGIN
    IF position('entrega_automatica' IN v_def) > 0 THEN
        RETURN;
    END IF;
    IF (length(v_def) - length(replace(v_def, 'e.maximos_activos', ''))) / length('e.maximos_activos') <> 1 THEN
        RAISE EXCEPTION 'No se reconoce la vista rest.empresas.';
    END IF;
    EXECUTE 'CREATE OR REPLACE VIEW rest.empresas AS '
         || replace(v_def, 'e.maximos_activos', 'e.maximos_activos, e.entrega_automatica');
END $$;

/* ------------------------------------------------ la caja confirma la entrega */
CREATE OR REPLACE FUNCTION rest.comanda_entregada(p_pedido_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
    v_p       RECORD;
BEGIN
    SELECT p.id, p.codigo, p.unidad_id, p.estado_pedido_id, e.codigo AS estado, e.nombre AS estado_nombre, t.codigo AS tipo
      INTO v_p
      FROM core.pedidos p
      JOIN core.estados_pedido e ON e.id = p.estado_pedido_id
      JOIN core.tipos_pedido   t ON t.id = p.tipo_pedido_id
     WHERE p.id = p_pedido_id AND p.empresa_id = core.fn_jwt_empresa();
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No se encontró el pedido.';
    END IF;
    PERFORM core.fn_exigir_estacion(v_usuario, v_p.unidad_id);
    IF NOT (v_p.estado IN ('listo', 'camino')
            OR (v_p.tipo = 'mostrador' AND v_p.estado IN ('nuevo', 'preparacion'))) THEN
        RAISE EXCEPTION 'El pedido % está en «%»: no se puede entregar.', v_p.codigo, v_p.estado_nombre;
    END IF;
    PERFORM set_config('taseca.usuario_id', v_usuario::TEXT, TRUE);

    UPDATE core.pedidos
       SET estado_pedido_id = core.fn_id_catalogo('estados_pedido', 'entregado')
     WHERE id = p_pedido_id AND estado_pedido_id = v_p.estado_pedido_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Ese pedido lo movió alguien más. Vuelve a intentarlo.';
    END IF;
    RETURN core.fn_pedido_json(p_pedido_id);
END;
$$;
REVOKE ALL ON FUNCTION rest.comanda_entregada(BIGINT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rest.comanda_entregada(BIGINT) TO taseca_app;

/* ------------------------------------------------- lo de ayer se cierra solo */
CREATE OR REPLACE PROCEDURE api.sp_entregar_rezagados()
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_entregado INTEGER := core.fn_id_catalogo('estados_pedido', 'entregado');
    r           RECORD;
BEGIN
    FOR r IN
        SELECT p.id, p.estado_pedido_id
          FROM core.pedidos p
          JOIN core.empresas       e  ON e.id = p.empresa_id AND e.entrega_automatica
          JOIN core.estados_pedido ep ON ep.id = p.estado_pedido_id
          JOIN core.estados_pago   pg ON pg.id = p.estado_pago_id
         WHERE ep.codigo IN ('nuevo', 'preparacion', 'listo', 'camino')
           AND pg.codigo = 'confirmado'
           AND p.fecha_operativa < (now() AT TIME ZONE e.zona_horaria)::DATE
           AND p.creado_en < now() - interval '4 hours'
         ORDER BY p.id
         LIMIT 1000
    LOOP
        BEGIN
            UPDATE core.pedidos SET estado_pedido_id = v_entregado
             WHERE id = r.id AND estado_pedido_id = r.estado_pedido_id;
            IF FOUND THEN
                INSERT INTO core.pedido_historial (pedido_id, descripcion)
                VALUES (r.id, 'Se cerró solo: estaba cobrado y quedó abierto de un día anterior');
            END IF;
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'Pedido % no se pudo entregar: %', r.id, SQLERRM; -- uno no frena a los demás
        END;
    END LOOP;
END;
$$;
REVOKE ALL ON PROCEDURE api.sp_entregar_rezagados() FROM PUBLIC;

CREATE OR REPLACE FUNCTION rest.configurar_entrega_automatica(p_activo BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
    v_empresa INTEGER := core.fn_jwt_empresa();
BEGIN
    IF v_empresa IS NULL THEN
        RAISE EXCEPTION 'Tu sesión no pertenece a una empresa.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM core.fn_preparar_operacion(v_usuario, 'config_local');
    UPDATE core.empresas SET entrega_automatica = COALESCE(p_activo, FALSE) WHERE id = v_empresa;
    RETURN jsonb_build_object('activo', COALESCE(p_activo, FALSE));
END;
$$;
REVOKE ALL ON FUNCTION rest.configurar_entrega_automatica(BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rest.configurar_entrega_automatica(BOOLEAN) TO taseca_app;

SELECT cron.schedule('taseca-entregar-rezagados', '10 * * * *', $$CALL api.sp_entregar_rezagados()$$);

NOTIFY pgrst, 'reload schema';
