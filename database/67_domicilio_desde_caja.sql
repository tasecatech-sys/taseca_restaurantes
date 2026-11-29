/* ============================================================================
   67 · DOMICILIO DE VERDAD DESDE LA CAJA

   Lo que pidió el cliente (Gusti, 29/11): el pedido que llega por WhatsApp
   la cajera lo registra como DOMICILIO -con cliente, dirección y barrio-,
   no como venta de mostrador: así va a cocina, se le asigna domiciliario
   en 🛵 Domiciliarios y se cobra al entregar, como los del enlace.

   QUÉ CAMBIA
     · api.sp_crear_pedido: un domicilio o un «recoger» lo puede tomar
       también quien tiene permiso de PAGOS (la caja). Antes sólo
       pedidos_mesa / pedidos_gestionar.
     · El valor del domicilio, a mano, también en un domicilio (66 lo
       dejaba sólo en el mostrador), y sólo con sesión de caja: el portal
       nunca lo escribe. Si viene, manda sobre el de la zona; con él, la
       zona deja de ser obligatoria (un barrio que no está en la lista).
     · core.fn_fijar_domicilio_caja: sin valor deja la variable VACÍA (no
       en 0): un domicilio del portal sigue cobrando el de su zona.

   Idempotente. Construido sobre el texto de PRODUCCIÓN (sp_crear_pedido de
   la 45/56 y lo de la 66).
   ============================================================================ */

SET search_path = core, public;

/* ------------------------------------------- el valor escrito a mano */
CREATE OR REPLACE FUNCTION core.fn_fijar_domicilio_caja(p_tipo TEXT, p_costo NUMERIC)
RETURNS VOID
LANGUAGE plpgsql
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario INTEGER := core.fn_jwt_usuario();
BEGIN
    IF p_costo IS NOT NULL THEN
        IF p_tipo IS DISTINCT FROM 'mostrador' AND p_tipo IS DISTINCT FROM 'domicilio' THEN
            RAISE EXCEPTION 'El valor del domicilio a mano sólo va en una venta o un domicilio de caja.';
        END IF;
        -- Sólo la caja: el cliente del portal nunca pone su propio domicilio
        IF v_usuario IS NULL OR NOT core.fn_tiene_permiso(v_usuario, 'pagos') THEN
            RAISE EXCEPTION 'El valor del domicilio a mano lo escribe la caja.' USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF p_costo < 0 OR p_costo > 200000 OR p_costo <> round(p_costo) THEN
            RAISE EXCEPTION 'El domicilio es un valor entre $0 y $200.000, sin centavos.';
        END IF;
    END IF;
    PERFORM set_config('taseca.domicilio_caja', COALESCE(p_costo::TEXT, ''), TRUE);
END;
$$;
REVOKE ALL ON FUNCTION core.fn_fijar_domicilio_caja(TEXT, NUMERIC) FROM PUBLIC;

/* ------------------------------------------- el trigger de inserción */
CREATE OR REPLACE FUNCTION core.tg_pedidos_antes_insertar()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_tipo    VARCHAR;
    v_empresa INTEGER;
    v_manual  NUMERIC := NULLIF(current_setting('taseca.domicilio_caja', TRUE), '')::NUMERIC;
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
       no tiene mesa ni zona. (66) Puede llevar un domicilio escrito a mano. */
    IF v_tipo = 'mostrador' THEN
        NEW.mesa_id           := NULL;
        NEW.zona_domicilio_id := NULL;
        NEW.costo_domicilio   := GREATEST(COALESCE(v_manual, 0), 0);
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

        /* Zona: obligatoria sólo si la unidad tiene zonas activas y nadie
           escribió el valor a mano (67: la caja, para un barrio fuera de la
           lista o una sede sin zonas). Con valor a mano, manda ese. */
        IF NEW.zona_domicilio_id IS NULL THEN
            IF v_manual IS NULL
               AND EXISTS (SELECT 1 FROM core.zonas_domicilio WHERE unidad_id = NEW.unidad_id AND activa) THEN
                RAISE EXCEPTION 'Selecciona la zona de entrega.';
            END IF;
            NEW.costo_domicilio := COALESCE(v_manual, 0);
        ELSE
            SELECT z.costo INTO NEW.costo_domicilio
              FROM core.zonas_domicilio z
             WHERE z.id = NEW.zona_domicilio_id AND z.unidad_id = NEW.unidad_id AND z.activa;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'La zona % no es una zona activa de la unidad %.', NEW.zona_domicilio_id, NEW.unidad_id;
            END IF;
            NEW.costo_domicilio := COALESCE(v_manual, NEW.costo_domicilio);
        END IF;
    END IF;

    IF NEW.cliente_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM core.clientes WHERE id = NEW.cliente_id AND empresa_id = NEW.empresa_id) THEN
        RAISE EXCEPTION 'El cliente no es de esta empresa.';
    END IF;

    RETURN NEW;
END;
$$;

/* --------------------------------- api.sp_crear_pedido: quién lo toma */
CREATE OR REPLACE PROCEDURE api.sp_crear_pedido(IN p_unidad_id integer, IN p_tipo character varying, IN p_metodo_pago character varying, IN p_items jsonb, IN p_usuario_id integer DEFAULT NULL::integer, IN p_mesa character varying DEFAULT NULL::character varying, IN p_cliente_nombre character varying DEFAULT NULL::character varying, IN p_cliente_telefono character varying DEFAULT NULL::character varying, IN p_direccion character varying DEFAULT NULL::character varying, IN p_indicaciones character varying DEFAULT NULL::character varying, IN p_zona_id integer DEFAULT NULL::integer, IN p_paga_con numeric DEFAULT NULL::numeric, IN p_clave character varying DEFAULT NULL::character varying, INOUT p_pedido_id bigint DEFAULT NULL::bigint, INOUT p_codigo character varying DEFAULT NULL::character varying)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'core', 'public'
AS $procedure$
DECLARE
    v_empresa   INTEGER := core.fn_empresa_de_unidad(p_unidad_id);
    v_metodo    INTEGER := core.fn_id_catalogo('metodos_pago', p_metodo_pago);
    v_tipo      INTEGER := core.fn_id_catalogo('tipos_pedido', p_tipo);
    v_cliente   BIGINT;
    v_mesa      INTEGER;
    v_linea     JSONB;
    v_item      BIGINT;
    v_menu      BIGINT;
    v_minimo    NUMERIC;
    v_falta     TEXT;
BEGIN
    IF v_empresa IS NULL THEN
        RAISE EXCEPTION 'La unidad % no existe.', p_unidad_id;
    END IF;

    /* ¿Este mismo envío ya entró? Entonces no es un pedido nuevo: es el
       mismo toque que llegó dos veces. Se devuelve el que ya existe. */
    IF p_clave IS NOT NULL THEN
        SELECT id, codigo INTO p_pedido_id, p_codigo
          FROM core.pedidos
         WHERE empresa_id = v_empresa AND clave_envio = p_clave;
        IF FOUND THEN
            RETURN;
        END IF;
    END IF;

    PERFORM core.fn_preparar_operacion(p_usuario_id, NULL, p_unidad_id);
    IF p_tipo = 'mostrador' THEN
        IF p_usuario_id IS NULL THEN
            RAISE EXCEPTION 'Una venta directa la registra quien está en caja: hace falta iniciar sesión.';
        END IF;
        PERFORM core.fn_exigir_permiso(p_usuario_id, 'pagos');
    ELSIF p_usuario_id IS NOT NULL THEN
        /* (67) Un domicilio o un «recoger» también lo toma la caja: el
           pedido que llega por WhatsApp. */
        PERFORM core.fn_exigir_alguno(p_usuario_id,
            CASE WHEN p_tipo IN ('domicilio', 'recoger') THEN ARRAY['pedidos_mesa', 'pedidos_gestionar', 'pagos']
                 ELSE ARRAY['pedidos_mesa', 'pedidos_gestionar'] END);
    END IF;

    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
        RAISE EXCEPTION 'El pedido está vacío.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM core.empresa_metodos_pago
                    WHERE empresa_id = v_empresa AND metodo_pago_id = v_metodo AND activo) THEN
        RAISE EXCEPTION 'El método de pago "%" no está disponible.', p_metodo_pago;
    END IF;

    IF p_tipo IN ('domicilio', 'recoger') THEN
        IF length(trim(COALESCE(p_cliente_nombre, ''))) < 3 THEN
            RAISE EXCEPTION 'Escribe tu nombre completo.';
        END IF;
        IF regexp_replace(COALESCE(p_cliente_telefono, ''), '\D', '', 'g') !~ '^[0-9]{7,10}$' THEN
            RAISE EXCEPTION 'El celular debe tener entre 7 y 10 dígitos.';
        END IF;
        INSERT INTO core.clientes (empresa_id, nombre, telefono)
        VALUES (v_empresa, trim(p_cliente_nombre), regexp_replace(p_cliente_telefono, '\D', '', 'g'))
        ON CONFLICT (empresa_id, telefono) DO UPDATE SET nombre = EXCLUDED.nombre
        RETURNING id INTO v_cliente;
    ELSIF p_tipo = 'mesa' THEN
        SELECT id INTO v_mesa FROM core.mesas
         WHERE unidad_id = p_unidad_id AND numero = trim(p_mesa) AND activa;
        IF v_mesa IS NULL THEN
            RAISE EXCEPTION 'La mesa "%" no existe en esta unidad.', p_mesa;
        END IF;
    END IF;

    BEGIN
        INSERT INTO core.pedidos (unidad_id, tipo_pedido_id, metodo_pago_id, mesa_id, cliente_id,
                                  zona_domicilio_id, direccion_entrega, indicaciones, paga_con, tomado_por_id,
                                  clave_envio)
        VALUES (p_unidad_id, v_tipo, v_metodo, v_mesa, v_cliente, p_zona_id,
                NULLIF(trim(p_direccion), ''), NULLIF(trim(p_indicaciones), ''), p_paga_con, p_usuario_id,
                p_clave)
        RETURNING id, codigo INTO p_pedido_id, p_codigo;
    EXCEPTION WHEN unique_violation THEN
        SELECT id, codigo INTO p_pedido_id, p_codigo
          FROM core.pedidos
         WHERE empresa_id = v_empresa AND clave_envio = p_clave;
        IF FOUND THEN
            RETURN;
        END IF;
        RAISE;
    END;

    FOR v_linea IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        INSERT INTO core.pedido_items (pedido_id, producto_id, plato_dia_id, menu_dia_id, cantidad, notas)
        VALUES (p_pedido_id,
                (v_linea ->> 'producto_id')::INTEGER,
                (v_linea ->> 'plato_dia_id')::BIGINT,
                (v_linea ->> 'menu_dia_id')::BIGINT,
                COALESCE((v_linea ->> 'cantidad')::INTEGER, 1),
                NULLIF(trim(v_linea ->> 'notas'), ''))
        RETURNING id INTO v_item;

        -- (58) Lo elegido en la receta: la gaseosa del combo
        IF v_linea ? 'cambios' THEN
            PERFORM core.fn_guardar_cambios_item(v_item, v_linea -> 'cambios');
        END IF;

        /* A qué menú pertenece la línea: el armado lo trae en menu_dia_id; el
           plato del chef lo hereda de su plato. */
        v_menu := COALESCE((v_linea ->> 'menu_dia_id')::BIGINT,
                           (SELECT menu_dia_id FROM core.platos_dia WHERE id = (v_linea ->> 'plato_dia_id')::BIGINT));

        /* Elige acompañamientos si es armado (siempre) o si es un plato del
           chef cuyo menú los pide. */
        IF v_menu IS NOT NULL AND (
               (v_linea ? 'menu_dia_id')
            OR EXISTS (SELECT 1 FROM core.menus_dia md WHERE md.id = v_menu AND md.pide_acompanamientos)
           ) THEN
            INSERT INTO core.pedido_item_opciones (pedido_item_id, menu_opcion_id)
            SELECT v_item, x::BIGINT FROM jsonb_array_elements_text(COALESCE(v_linea -> 'opciones', '[]')) x;

            -- Toda categoría obligatoria con opciones activas debe tener al menos una elegida
            SELECT string_agg(c.nombre, ', ' ORDER BY c.orden) INTO v_falta
              FROM core.menu_categorias c
             WHERE c.menu_dia_id = v_menu
               AND c.activa AND c.obligatoria
               AND EXISTS (SELECT 1 FROM core.menu_opciones o WHERE o.menu_categoria_id = c.id AND o.activa)
               AND NOT EXISTS (SELECT 1 FROM core.pedido_item_opciones x
                                 JOIN core.menu_opciones o ON o.id = x.menu_opcion_id
                                WHERE x.pedido_item_id = v_item AND o.menu_categoria_id = c.id);
            IF v_falta IS NOT NULL THEN
                RAISE EXCEPTION 'Te falta elegir: %.', v_falta;
            END IF;
        END IF;
    END LOOP;

    SELECT pedido_minimo INTO v_minimo FROM core.zonas_domicilio WHERE id = p_zona_id;
    IF v_minimo IS NOT NULL AND core.fn_subtotal_pedido(p_pedido_id) < v_minimo THEN
        RAISE EXCEPTION 'El pedido mínimo para esta zona es %.', v_minimo;
    END IF;

    /* ---- VENTA DIRECTA (mostrador): entrega si nada se prepara, y cobra. --- */
    IF p_tipo = 'mostrador' THEN
        IF NOT EXISTS (
            SELECT 1 FROM core.pedido_items i
              JOIN core.productos pr ON pr.id = i.producto_id
             WHERE i.pedido_id = p_pedido_id AND pr.requiere_preparacion
        ) AND NOT EXISTS (
            SELECT 1 FROM core.pedido_items i
             WHERE i.pedido_id = p_pedido_id
               AND (i.plato_dia_id IS NOT NULL OR i.menu_dia_id IS NOT NULL)
        ) THEN
            UPDATE core.pedidos
               SET estado_pedido_id = core.fn_id_catalogo('estados_pedido', 'entregado')
             WHERE id = p_pedido_id;
        END IF;

        -- (56) Con pago dividido lo cobra api.sp_pago_dividido, enseguida
        IF current_setting('taseca.pago_dividido', TRUE) IS DISTINCT FROM 'si' THEN
            CALL api.sp_actualizar_pago(p_pedido_id, 'confirmado', p_usuario_id, NULL, p_metodo_pago);
        END IF;
    END IF;
END;
$procedure$;

/* La versión de 11 parámetros de rest.crear_pedido (sin p_clave) ya no la
   podía usar nadie: toda llamada que le servía también le servía a la
   completa, y PostgREST no sabía cuál escoger. Se quita. */
DROP FUNCTION IF EXISTS rest.crear_pedido(integer, text, text, jsonb, text, text, text, text, text, integer, numeric);

NOTIFY pgrst, 'reload schema';
