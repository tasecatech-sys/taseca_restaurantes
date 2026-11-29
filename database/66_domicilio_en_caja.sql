/* ============================================================================
   66 · DOMICILIO EN UNA VENTA DE CAJA

   Lo que pidió el cliente (Gusti, 29/11): mientras los clientes se
   acostumbran al enlace, siguen pidiendo por WhatsApp y la cajera lo
   registra en Caja como venta. Le faltaba poder sumarle el domicilio:
   ahora escribe el valor y la venta lo lleva.

   CÓMO FUNCIONA
     · rest.crear_pedido y rest.vender_con_pago_dividido aceptan
       p_costo_domicilio (sólo para la venta de mostrador, que ya exige
       sesión con permiso de pagos). Lo pasan al trigger de inserción por
       la variable de la transacción taseca.domicilio_caja, como la 56
       pasa taseca.pago_dividido.
     · El trigger, para el mostrador, toma ese valor en vez de 0. Los demás
       tipos no cambian: el domicilio del portal sigue saliendo de la zona.
     · El domicilio entra en la cuenta (subtotal + domicilio): el recargo
       del método, el pago dividido y el total ya lo suman.

   Idempotente. Construido sobre el texto de PRODUCCIÓN de cada objeto.
   ============================================================================ */

SET search_path = core, public;

/* ------------------------------------------- el trigger de inserción */
CREATE OR REPLACE FUNCTION core.tg_pedidos_antes_insertar()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_tipo    VARCHAR;
    v_empresa INTEGER;
BEGIN
    PERFORM core.fn_exigir_unidad_operativa(NEW.unidad_id);   -- inactiva = sin pedidos nuevos
    v_empresa := core.fn_empresa_de_unidad(NEW.unidad_id);

    IF NEW.empresa_id IS NULL THEN
        NEW.empresa_id := v_empresa;
    ELSIF NEW.empresa_id <> v_empresa THEN
        RAISE EXCEPTION 'La unidad % no pertenece a la empresa %.', NEW.unidad_id, NEW.empresa_id;
    END IF;

    -- (62) Con numeración propia, el código sale del contador de la sede
    NEW.codigo           := COALESCE(NEW.codigo, core.fn_siguiente_codigo_pedido(NEW.empresa_id, NEW.unidad_id));
    NEW.fecha_operativa  := COALESCE(NEW.fecha_operativa, core.fn_fecha_operativa(NEW.empresa_id, now()));
    NEW.estado_pedido_id := COALESCE(NEW.estado_pedido_id, core.fn_id_catalogo('estados_pedido', 'nuevo'));
    NEW.estado_pago_id   := COALESCE(NEW.estado_pago_id,   core.fn_id_catalogo('estados_pago', 'pendiente'));

    SELECT codigo INTO v_tipo FROM core.tipos_pedido WHERE id = NEW.tipo_pedido_id;

    /* Venta directa (mostrador): se cobra y se entrega en el acto, así que
       no tiene mesa ni zona. El cliente es opcional: quien compra una
       gaseosa en la barra no deja sus datos. (66) Puede llevar domicilio:
       el pedido que llegó por WhatsApp y la caja registra; su valor lo
       escribe la cajera y llega por taseca.domicilio_caja. */
    IF v_tipo = 'mostrador' THEN
        NEW.mesa_id           := NULL;
        NEW.zona_domicilio_id := NULL;
        NEW.costo_domicilio   := GREATEST(COALESCE(NULLIF(current_setting('taseca.domicilio_caja', TRUE), '')::NUMERIC, 0), 0);
    ELSIF v_tipo = 'mesa' THEN
        IF NEW.mesa_id IS NULL THEN
            RAISE EXCEPTION 'Un pedido de mesa necesita la mesa.';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM core.mesas WHERE id = NEW.mesa_id AND unidad_id = NEW.unidad_id) THEN
            RAISE EXCEPTION 'La mesa % no es de la unidad %.', NEW.mesa_id, NEW.unidad_id;
        END IF;
        NEW.zona_domicilio_id := NULL;
        NEW.costo_domicilio   := 0;
    ELSIF v_tipo = 'domicilio' THEN
        IF NEW.cliente_id IS NULL OR NEW.direccion_entrega IS NULL OR length(trim(NEW.direccion_entrega)) < 8 THEN
            RAISE EXCEPTION 'Un domicilio necesita cliente y dirección completa.';
        END IF;
        NEW.mesa_id := NULL;

        -- Zona: obligatoria sólo si la unidad tiene zonas activas
        IF NEW.zona_domicilio_id IS NULL THEN
            IF EXISTS (SELECT 1 FROM core.zonas_domicilio WHERE unidad_id = NEW.unidad_id AND activa) THEN
                RAISE EXCEPTION 'Selecciona la zona de entrega.';
            END IF;
            NEW.costo_domicilio := 0;
        ELSE
            SELECT z.costo INTO NEW.costo_domicilio
              FROM core.zonas_domicilio z
             WHERE z.id = NEW.zona_domicilio_id AND z.unidad_id = NEW.unidad_id AND z.activa;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'La zona % no es una zona activa de la unidad %.', NEW.zona_domicilio_id, NEW.unidad_id;
            END IF;
        END IF;
    END IF;

    IF NEW.cliente_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM core.clientes WHERE id = NEW.cliente_id AND empresa_id = NEW.empresa_id) THEN
        RAISE EXCEPTION 'El cliente no es de esta empresa.';
    END IF;

    RETURN NEW;
END;
$$;

/* El valor que escribe la cajera: de 0 a 200.000, sin centavos. */
CREATE OR REPLACE FUNCTION core.fn_fijar_domicilio_caja(p_tipo TEXT, p_costo NUMERIC)
RETURNS VOID
LANGUAGE plpgsql
SET search_path TO 'core', 'public'
AS $$
BEGIN
    IF COALESCE(p_costo, 0) <> 0 THEN
        IF p_tipo IS DISTINCT FROM 'mostrador' THEN
            RAISE EXCEPTION 'El valor del domicilio a mano sólo va en una venta de caja.';
        END IF;
        IF p_costo < 0 OR p_costo > 200000 OR p_costo <> round(p_costo) THEN
            RAISE EXCEPTION 'El domicilio es un valor entre $0 y $200.000, sin centavos.';
        END IF;
    END IF;
    PERFORM set_config('taseca.domicilio_caja', COALESCE(p_costo, 0)::TEXT, TRUE);
END;
$$;
REVOKE ALL ON FUNCTION core.fn_fijar_domicilio_caja(TEXT, NUMERIC) FROM PUBLIC;

/* ------------------------------------------ rest.crear_pedido (de la 52) */
DROP FUNCTION IF EXISTS rest.crear_pedido(integer, text, text, jsonb, text, text, text, text, text, integer, numeric, text);
CREATE OR REPLACE FUNCTION rest.crear_pedido(p_unidad_id integer, p_tipo text, p_metodo_pago text, p_items jsonb,
                                             p_mesa text DEFAULT NULL::text, p_cliente_nombre text DEFAULT NULL::text,
                                             p_cliente_telefono text DEFAULT NULL::text, p_direccion text DEFAULT NULL::text,
                                             p_indicaciones text DEFAULT NULL::text, p_zona_id integer DEFAULT NULL::integer,
                                             p_paga_con numeric DEFAULT NULL::numeric, p_clave text DEFAULT NULL::text,
                                             p_costo_domicilio numeric DEFAULT NULL::numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_id     BIGINT;
    v_codigo VARCHAR;
BEGIN
    -- (66) El domicilio que la caja le suma a una venta
    PERFORM core.fn_fijar_domicilio_caja(p_tipo, p_costo_domicilio);

    CALL api.sp_crear_pedido(
        p_unidad_id => p_unidad_id, p_tipo => p_tipo, p_metodo_pago => p_metodo_pago, p_items => p_items,
        p_usuario_id => core.fn_jwt_usuario(), p_mesa => p_mesa,
        p_cliente_nombre => p_cliente_nombre, p_cliente_telefono => p_cliente_telefono,
        p_direccion => p_direccion, p_indicaciones => p_indicaciones, p_zona_id => p_zona_id,
        p_paga_con => p_paga_con, p_clave => NULLIF(trim(p_clave), ''),
        p_pedido_id => v_id, p_codigo => v_codigo);
    PERFORM set_config('taseca.domicilio_caja', '', TRUE);

    /* El recargo del método, congelado. Después del CALL porque necesita
       el subtotal, que no existe hasta que se insertan los ítems.

       Con `clave` repetida sp_crear_pedido devuelve el pedido que YA
       existía en vez de crear otro; el recargo que se recalcula entonces
       es el mismo, así que reintentar no lo mueve. */
    UPDATE core.pedidos p
       SET recargo_pago = core.fn_recargo_pago(
               p.empresa_id, p.metodo_pago_id,
               COALESCE((SELECT SUM(i.precio_unitario * i.cantidad)
                           FROM core.pedido_items i WHERE i.pedido_id = p.id), 0)
               + p.costo_domicilio)
     WHERE p.id = v_id
       AND p.recargo_pago IS DISTINCT FROM core.fn_recargo_pago(
               p.empresa_id, p.metodo_pago_id,
               COALESCE((SELECT SUM(i.precio_unitario * i.cantidad)
                           FROM core.pedido_items i WHERE i.pedido_id = p.id), 0)
               + p.costo_domicilio);

    -- (52) Sede con comanda impresa: directo a preparación
    PERFORM core.fn_comanda_al_crear(v_id);

    RETURN core.fn_pedido_json(v_id);
END;
$$;
GRANT EXECUTE ON FUNCTION rest.crear_pedido(integer, text, text, jsonb, text, text, text, text, text, integer, numeric, text, numeric)
    TO taseca_anon, taseca_app;

/* ------------------------------ rest.vender_con_pago_dividido (de la 56) */
DROP FUNCTION IF EXISTS rest.vender_con_pago_dividido(integer, jsonb, jsonb, text);
CREATE OR REPLACE FUNCTION rest.vender_con_pago_dividido(p_unidad_id integer, p_items jsonb, p_partes jsonb,
                                                         p_clave text DEFAULT NULL::text,
                                                         p_costo_domicilio numeric DEFAULT NULL::numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario  INTEGER := core.fn_exigir_sesion();
    v_id       BIGINT;
    v_codigo   VARCHAR;
    v_primero  TEXT := NULLIF(trim(p_partes -> 0 ->> 'metodo'), '');
BEGIN
    IF p_partes IS NULL OR jsonb_typeof(p_partes) <> 'array' OR jsonb_array_length(p_partes) < 2 THEN
        RAISE EXCEPTION 'Para dividir el pago hacen falta al menos dos métodos.';
    END IF;
    IF v_primero IS NULL OR v_primero = 'mixto' THEN
        RAISE EXCEPTION 'Elige el método de cada parte del pago.';
    END IF;

    /* El pedido nace con el método de la primera parte (tiene que ser uno
       habilitado); sp_pago_dividido lo deja en «Pago dividido». */
    PERFORM set_config('taseca.pago_dividido', 'si', TRUE);
    PERFORM core.fn_fijar_domicilio_caja('mostrador', p_costo_domicilio);   -- (66)
    CALL api.sp_crear_pedido(
        p_unidad_id => p_unidad_id, p_tipo => 'mostrador', p_metodo_pago => v_primero,
        p_items => p_items, p_usuario_id => v_usuario,
        p_clave => NULLIF(trim(p_clave), ''),
        p_pedido_id => v_id, p_codigo => v_codigo);
    PERFORM set_config('taseca.pago_dividido', '', TRUE);
    PERFORM set_config('taseca.domicilio_caja', '', TRUE);

    IF NOT EXISTS (SELECT 1 FROM core.pedidos p JOIN core.estados_pago ep ON ep.id = p.estado_pago_id
                    WHERE p.id = v_id AND ep.codigo = 'confirmado') THEN
        CALL api.sp_pago_dividido(v_id, p_partes, v_usuario, NULL);
    END IF;

    -- (52) Sede con comanda impresa: directo a preparación
    PERFORM core.fn_comanda_al_crear(v_id);

    RETURN core.fn_pedido_json(v_id);
END;
$$;
REVOKE ALL ON FUNCTION rest.vender_con_pago_dividido(integer, jsonb, jsonb, text, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rest.vender_con_pago_dividido(integer, jsonb, jsonb, text, numeric) TO taseca_app;

NOTIFY pgrst, 'reload schema';
