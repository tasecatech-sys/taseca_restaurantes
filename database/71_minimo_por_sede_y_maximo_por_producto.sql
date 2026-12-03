/* ============================================================================
   71 · PEDIDO MÍNIMO POR SEDE Y MÁXIMO POR PRODUCTO

   Lo que pidió el cliente (Gusti, 3/12):

   1. El pedido mínimo del domicilio es UNO por sede, no uno por barrio.
      core.unidades.pedido_minimo_domicilio (0 = sin mínimo). Se compara con
      los productos, sin el domicilio. Vale para todo domicilio, lo pida el
      cliente o lo tome la caja. El de cada barrio deja de usarse (en
      producción todos estaban en 0).

   2. Máximo de unidades de un producto por pedido, para que rote lo demás.
      Es OPCIONAL por empresa (core.empresas.maximos_activos, apagado) y se
      escribe en cada producto (core.productos.maximo_por_pedido, vacío = sin
      tope). Suma todas las líneas del mismo producto y vale para portal,
      mesa y caja. Lo que va dentro de un combo no cuenta.

   Idempotente. Las funciones y vistas se parchan sobre el texto que haya.
   ============================================================================ */

SET search_path = core, public;

ALTER TABLE core.unidades  ADD COLUMN IF NOT EXISTS pedido_minimo_domicilio NUMERIC(12, 2) NOT NULL DEFAULT 0
    CHECK (pedido_minimo_domicilio >= 0);
ALTER TABLE core.empresas  ADD COLUMN IF NOT EXISTS maximos_activos BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE core.productos ADD COLUMN IF NOT EXISTS maximo_por_pedido INTEGER
    CHECK (maximo_por_pedido BETWEEN 1 AND 99);
COMMENT ON COLUMN core.unidades.pedido_minimo_domicilio IS 'Mínimo en productos para un domicilio de la sede. 0 = sin mínimo (71).';
COMMENT ON COLUMN core.empresas.maximos_activos IS 'La empresa usa el máximo por pedido de sus productos (71).';
COMMENT ON COLUMN core.productos.maximo_por_pedido IS 'Tope de unidades por pedido. NULL = sin tope (71).';

/* ------------------------------------------------------------- las vistas */
DO $$
DECLARE
    v_par TEXT[];
    v_def TEXT;
BEGIN
    FOREACH v_par SLICE 1 IN ARRAY ARRAY[
        ['rest.unidades', 'pedido_minimo_domicilio', ' AS metodos_pago', ' AS metodos_pago, cu.pedido_minimo_domicilio'],
        ['rest.carta',    'maximo_por_pedido',       ' AS cambios',      ' AS cambios, p.maximo_por_pedido'],
        ['rest.empresas', 'maximos_activos',         'v.modo',           'v.modo, e.maximos_activos']]
    LOOP
        v_def := pg_get_viewdef(v_par[1]::regclass);
        CONTINUE WHEN position(v_par[2] IN v_def) > 0;
        IF (length(v_def) - length(replace(v_def, v_par[3], ''))) / length(v_par[3]) <> 1 THEN
            RAISE EXCEPTION 'No se reconoce la vista %.', v_par[1];
        END IF;
        EXECUTE 'CREATE OR REPLACE VIEW ' || v_par[1] || ' AS ' || replace(v_def, v_par[3], v_par[4]);
    END LOOP;
END $$;

/* ---------------------------------------------------------- las funciones */
DO $$
DECLARE
    v_par TEXT[];
    v_def TEXT;
BEGIN
    FOREACH v_par SLICE 1 IN ARRAY ARRAY[
        -- el mínimo es de la sede, y sólo del domicilio
        ['api.sp_crear_pedido', 'pedido_minimo_domicilio',
         'SELECT pedido_minimo INTO v_minimo FROM core.zonas_domicilio WHERE id = p_zona_id;',
         'SELECT NULLIF(pedido_minimo_domicilio, 0) INTO v_minimo FROM core.unidades WHERE id = p_unidad_id AND p_tipo = ''domicilio''; -- (71)'],
        ['api.sp_crear_pedido', 'El pedido mínimo para domicilio es',
         'RAISE EXCEPTION ''El pedido mínimo para esta zona es %.'', v_minimo;',
         'RAISE EXCEPTION ''El pedido mínimo para domicilio es $% en productos.'', replace(to_char(v_minimo, ''FM999,999,999''), '','', ''.'');'],
        ['rest.guardar_unidad', 'pedido_minimo_domicilio',
         'IF p_unidad ? ''logo'' THEN',
         'IF p_unidad ? ''pedidoMinimo'' THEN -- (71)
        UPDATE core.unidades
           SET pedido_minimo_domicilio = GREATEST(COALESCE(NULLIF(p_unidad ->> ''pedidoMinimo'', '''')::NUMERIC, 0), 0)
         WHERE id = v_id;
    END IF;

    IF p_unidad ? ''logo'' THEN'],
        ['rest.sincronizar_catalogo', 'maximo_por_pedido',
         'IF r ? ''soloPersonal'' THEN',
         'IF r ? ''maximo'' THEN -- (71)
            UPDATE core.productos
               SET maximo_por_pedido = NULLIF(LEAST(GREATEST(COALESCE(NULLIF(r ->> ''maximo'', '''')::NUMERIC, 0), 0), 99)::INTEGER, 0)
             WHERE id = v_int AND empresa_id = v_empresa;
        END IF;

        IF r ? ''soloPersonal'' THEN']]
    LOOP
        SELECT pg_get_functiondef(p.oid) INTO STRICT v_def
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname || '.' || p.proname = v_par[1];
        CONTINUE WHEN position(v_par[2] IN v_def) > 0;
        IF (length(v_def) - length(replace(v_def, v_par[3], ''))) / length(v_par[3]) <> 1 THEN
            RAISE EXCEPTION 'No se reconoce la función % (%).', v_par[1], v_par[2];
        END IF;
        EXECUTE replace(v_def, v_par[3], v_par[4]);
    END LOOP;
END $$;

/* ------------------------------------------- el máximo, en cualquier canal */
CREATE OR REPLACE FUNCTION core.tg_pedido_items_maximo()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_max    INTEGER;
    v_nombre TEXT;
BEGIN
    SELECT p.maximo_por_pedido, p.nombre INTO v_max, v_nombre
      FROM core.productos p JOIN core.empresas e ON e.id = p.empresa_id
     WHERE p.id = NEW.producto_id AND e.maximos_activos AND p.maximo_por_pedido IS NOT NULL;
    IF v_max IS NOT NULL
       AND (SELECT SUM(i.cantidad) FROM core.pedido_items i
             WHERE i.pedido_id = NEW.pedido_id AND i.producto_id = NEW.producto_id) > v_max THEN
        RAISE EXCEPTION 'Puedes pedir máximo % % de % por pedido.', v_max,
            CASE WHEN v_max = 1 THEN 'unidad' ELSE 'unidades' END, v_nombre;
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_pedido_items_maximo ON core.pedido_items;
CREATE TRIGGER trg_pedido_items_maximo
    AFTER INSERT OR UPDATE OF cantidad, producto_id ON core.pedido_items
    FOR EACH ROW WHEN (NEW.producto_id IS NOT NULL)
    EXECUTE FUNCTION core.tg_pedido_items_maximo();

/* ------------------------------------------------- prenderlo en la empresa */
CREATE OR REPLACE FUNCTION rest.configurar_maximos(p_activo BOOLEAN)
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
    UPDATE core.empresas SET maximos_activos = COALESCE(p_activo, FALSE) WHERE id = v_empresa;
    RETURN jsonb_build_object('activo', COALESCE(p_activo, FALSE));
END;
$$;
REVOKE ALL ON FUNCTION rest.configurar_maximos(BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rest.configurar_maximos(BOOLEAN) TO taseca_app;

NOTIFY pgrst, 'reload schema';
