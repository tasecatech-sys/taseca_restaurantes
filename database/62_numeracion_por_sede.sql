/* ============================================================================
   62 · NUMERACIÓN DE FACTURAS POR SEDE (con prefijo)

   Lo que pidió el cliente (Gusti, 28/11): que la segunda sede lleve su
   propia numeración y no siga la de la principal.

   EL NÚMERO SIGUE SIENDO ÚNICO EN LA EMPRESA
     Con él se busca un pedido cuando el cliente lo consulta o reporta su
     pago, y lo usan la caja, la comanda y el domiciliario
     (uq_pedidos_codigo: empresa + código). Dos «00001» romperían eso. Por
     eso una sede con numeración propia factura con PREFIJO: S2-00001.

   CÓMO FUNCIONA
     · core.unidades.prefijo_factura (1–4 letras o números, único en la
       empresa). NULL = la sede sigue el contador de la empresa, como hasta
       hoy. Con prefijo, la sede lleva su propio contador
       (core.consecutivos, tipo 'pedido:<id de la sede>') y el código es
       <prefijo>-<número de 5 cifras>.
     · Lo ya facturado no cambia de número.
     · El borrado de facturas de prueba también reinicia los contadores de
       cada sede.

   Idempotente. Construido sobre el texto de PRODUCCIÓN de cada objeto.
   ============================================================================ */

SET search_path = core, public;

ALTER TABLE core.unidades ADD COLUMN IF NOT EXISTS prefijo_factura VARCHAR(4);
DO $$ BEGIN
    ALTER TABLE core.unidades ADD CONSTRAINT ck_unidades_prefijo_factura
        CHECK (prefijo_factura ~ '^[A-Z0-9]{1,4}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_unidades_prefijo_factura
    ON core.unidades (empresa_id, prefijo_factura) WHERE prefijo_factura IS NOT NULL;
COMMENT ON COLUMN core.unidades.prefijo_factura IS
    'Si la sede tiene numeración propia: su prefijo (S2 → S2-00001). NULL: sigue el contador de la empresa.';

/* El siguiente código de una sede: con prefijo, su propio contador; sin
   prefijo, el de la empresa (la función de siempre). */
CREATE OR REPLACE FUNCTION core.fn_siguiente_codigo_pedido(p_empresa_id INTEGER, p_unidad_id INTEGER)
RETURNS VARCHAR
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_prefijo VARCHAR;
    v_tipo    VARCHAR;
    v_numero  INTEGER;
    v_codigo  VARCHAR;
BEGIN
    SELECT prefijo_factura INTO v_prefijo FROM core.unidades WHERE id = p_unidad_id;
    IF v_prefijo IS NULL THEN
        RETURN core.fn_siguiente_codigo_pedido(p_empresa_id);
    END IF;

    v_tipo := 'pedido:' || p_unidad_id;
    INSERT INTO core.consecutivos (empresa_id, tipo)
    VALUES (p_empresa_id, v_tipo)
    ON CONFLICT (empresa_id, tipo) DO NOTHING;

    LOOP
        UPDATE core.consecutivos
           SET ultimo_numero = ultimo_numero + 1
         WHERE empresa_id = p_empresa_id AND tipo = v_tipo
        RETURNING ultimo_numero INTO v_numero;

        v_codigo := v_prefijo || '-' || lpad(v_numero::TEXT, GREATEST(5, length(v_numero::TEXT)), '0');

        EXIT WHEN NOT EXISTS (
            SELECT 1 FROM core.pedidos WHERE empresa_id = p_empresa_id AND codigo = v_codigo
        );
    END LOOP;

    RETURN v_codigo;
END;
$$;
REVOKE ALL ON FUNCTION core.fn_siguiente_codigo_pedido(INTEGER, INTEGER) FROM PUBLIC;

/* El trigger de siempre (texto de producción), pidiendo el código de la
   SEDE y no sólo de la empresa. */
CREATE OR REPLACE FUNCTION core.tg_pedidos_antes_insertar()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'core', 'public'
AS $function$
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
       no tiene mesa, ni zona, ni domicilio. El cliente es opcional: quien
       compra una gaseosa en la barra no deja sus datos. */
    IF v_tipo = 'mostrador' THEN
        NEW.mesa_id           := NULL;
        NEW.zona_domicilio_id := NULL;
        NEW.costo_domicilio   := 0;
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
$function$;

/* Configurar la numeración de una sede desde el panel. Vacío = vuelve al
   contador de la empresa. */
CREATE OR REPLACE FUNCTION rest.configurar_prefijo_factura(p_unidad_id INTEGER, p_prefijo TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
    v_empresa INTEGER := core.fn_jwt_empresa();
    v_prefijo TEXT    := NULLIF(upper(regexp_replace(COALESCE(p_prefijo, ''), '[^A-Za-z0-9]', '', 'g')), '');
    v_otra    TEXT;
BEGIN
    IF core.fn_empresa_de_unidad(p_unidad_id) IS DISTINCT FROM v_empresa THEN
        RAISE EXCEPTION 'La unidad % no es de esta empresa.', p_unidad_id USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM core.fn_preparar_operacion(v_usuario, 'config_sucursales');
    IF v_prefijo IS NOT NULL AND length(v_prefijo) > 4 THEN
        RAISE EXCEPTION 'El prefijo es de 1 a 4 letras o números (por ejemplo S2).';
    END IF;
    SELECT nombre INTO v_otra FROM core.unidades
     WHERE empresa_id = v_empresa AND prefijo_factura = v_prefijo AND id <> p_unidad_id;
    IF v_otra IS NOT NULL THEN
        RAISE EXCEPTION 'El prefijo % ya lo usa %.', v_prefijo, v_otra;
    END IF;

    UPDATE core.unidades SET prefijo_factura = v_prefijo WHERE id = p_unidad_id;
    RETURN (SELECT to_jsonb(u) FROM rest.unidades u WHERE u.unidad_id = p_unidad_id);
END;
$$;
REVOKE ALL ON FUNCTION rest.configurar_prefijo_factura(INTEGER, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rest.configurar_prefijo_factura(INTEGER, TEXT) TO taseca_app;

/* rest.unidades: + el prefijo (al final) */
CREATE OR REPLACE VIEW rest.unidades AS
 SELECT u.unidad_id,
    u.empresa_id,
    e.codigo AS empresa_codigo,
    u.nombre,
    u.nombre_corto,
    u.estado,
    u.activa,
    u.tipo_negocio,
    u.direccion,
    u.ciudad,
    u.telefono,
    u.whatsapp,
    u.horario,
    u.mapa_url,
    u.color,
    u.logo_url,
    u.mesas,
    u.creado_en,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('zona_id', z.id, 'nombre', z.nombre, 'costo', z.costo, 'pedido_minimo', z.pedido_minimo) ORDER BY z.nombre) AS jsonb_agg
           FROM core.zonas_domicilio z
          WHERE z.unidad_id = u.unidad_id AND z.activa), '[]'::jsonb) AS zonas,
    cu.color_marca,
    ( SELECT l.actualizado_en
           FROM core.unidad_logos l
          WHERE l.unidad_id = u.unidad_id) AS logo_version,
    cu.comanda_impresa,
    cu.cajon_monedero,
    cu.domicilio_activo,
    cu.prefijo_factura
   FROM api.v_unidades u
     JOIN core.empresas e ON e.id = u.empresa_id
     JOIN core.unidades cu ON cu.id = u.unidad_id;

/* El borrado de facturas de prueba (texto de producción) también
   reinicia los contadores de cada sede. */
CREATE OR REPLACE PROCEDURE api.sp_borrar_facturas_prueba(IN p_empresa_id integer, IN p_confirmacion character varying, IN p_usuario_id integer, INOUT p_borradas integer DEFAULT NULL::integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'core', 'public'
AS $procedure$
BEGIN
    PERFORM core.fn_preparar_operacion(p_usuario_id, 'pedidos_anular');

    IF upper(trim(COALESCE(p_confirmacion, ''))) <> 'BORRAR' THEN
        RAISE EXCEPTION 'Escribe BORRAR para confirmar.';
    END IF;
    IF p_usuario_id IS NOT NULL
       AND p_empresa_id IS DISTINCT FROM (SELECT empresa_id FROM core.usuarios WHERE id = p_usuario_id)
       AND NOT core.fn_tiene_permiso(p_usuario_id, 'plataforma') THEN
        RAISE EXCEPTION 'No puedes borrar facturas de otra empresa.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    PERFORM set_config('taseca.borrado_pruebas', 'si', TRUE);

    UPDATE core.insumo_unidades iu
       SET stock_actual = GREATEST(iu.stock_actual - e.total, 0)
      FROM (SELECT en.insumo_unidad_id, SUM(en.cantidad) AS total
              FROM core.entradas_inventario en
              JOIN core.pedidos p ON p.id = en.pedido_id
             WHERE p.empresa_id = p_empresa_id AND en.anulada_en IS NULL
             GROUP BY en.insumo_unidad_id) e
     WHERE iu.id = e.insumo_unidad_id;

    DELETE FROM core.entradas_inventario en USING core.pedidos p
     WHERE p.id = en.pedido_id AND p.empresa_id = p_empresa_id;
    DELETE FROM core.anulaciones a USING core.pedidos p
     WHERE p.id = a.pedido_id AND p.empresa_id = p_empresa_id;
    DELETE FROM core.pedidos WHERE empresa_id = p_empresa_id;
    GET DIAGNOSTICS p_borradas = ROW_COUNT;

    DELETE FROM core.clientes c
     WHERE c.empresa_id = p_empresa_id
       AND NOT EXISTS (SELECT 1 FROM core.pedidos p WHERE p.cliente_id = c.id);

    -- (62) El de la empresa y el de cada sede con numeración propia
    UPDATE core.consecutivos SET ultimo_numero = 0
     WHERE empresa_id = p_empresa_id AND (tipo = 'pedido' OR tipo LIKE 'pedido:%');

    PERFORM set_config('taseca.borrado_pruebas', '', TRUE);
END;
$procedure$;

/* El número que escribe el cliente para seguir o reportar su pedido
   (texto de producción): ahora también «s2-27» o «S2 27» → S2-00027. */
CREATE OR REPLACE FUNCTION core.fn_normalizar_codigo_pedido(p_empresa_id integer, p_codigo text)
 RETURNS character varying
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'core', 'public'
AS $function$
    SELECT CASE
             WHEN regexp_replace(upper(trim(p_codigo)), '^#', '') ~ '^[0-9]+$'
             THEN lpad(regexp_replace(trim(p_codigo), '^#', ''),
                       COALESCE((SELECT digitos FROM core.consecutivos
                                  WHERE empresa_id = p_empresa_id AND tipo = 'pedido'), 5),
                       '0')
             -- (62) Con prefijo de sede
             WHEN regexp_replace(upper(trim(p_codigo)), '^#', '') ~ '^[A-Z0-9]{1,4}[\s-]+[0-9]{1,5}$'
             THEN regexp_replace(regexp_replace(upper(trim(p_codigo)), '^#', ''), '^([A-Z0-9]{1,4})[\s-]+([0-9]{1,5})$', '\1')
                  || '-' ||
                  lpad(regexp_replace(regexp_replace(upper(trim(p_codigo)), '^#', ''), '^([A-Z0-9]{1,4})[\s-]+([0-9]{1,5})$', '\2'), 5, '0')
             ELSE regexp_replace(upper(trim(p_codigo)), '^#', '')
           END;
$function$;
