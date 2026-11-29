/* ============================================================================
   65 · MÉTODOS DE PAGO Y CUENTAS POR SEDE

   Lo que pidió el cliente (Gusti, 29/11): cada sede recibe sus pagos en su
   propia cuenta. Hasta ahora los métodos y los números (Nequi, Daviplata,
   Bre-B…) eran de la EMPRESA: las dos sedes enseñaban el mismo número y el
   cuadre semanal sumaba las dos.

   CÓMO FUNCIONA
     · La empresa sigue mandando: qué métodos existen, su nombre, su
       descripción y su recargo (⚙️ Configuración). Sus números son los de
       POR DEFECTO.
     · core.unidad_metodos_pago: lo propio de una sede, sólo si difiere.
         activo  = FALSE → ese método no se ofrece en esa sede (ni en el
                   portal ni en su caja). Sin fila, se ofrece si la empresa
                   lo tiene activo.
         cuenta  = el número o la llave a la que se paga en esa sede.
         titular = a nombre de quién está.
       Vacíos: los de la empresa.
     · Un pedido no puede quedar con un método que su sede apagó (trigger),
       venga de donde venga.
     · CUENTAS SEMANALES POR SEDE (61): base, cobrado, gastos, retiros y el
       cierre de la semana son de UNA sede. El día en que arranca la semana
       sigue siendo de la empresa.

   Idempotente. Construido sobre el texto de PRODUCCIÓN de cada objeto
   (rest.unidades de la 62, rest.guardar_unidad de la 12 y las cuentas de
   la 61).
   ============================================================================ */

SET search_path = core, public;

/* ------------------------------------------------- lo propio de la sede */
CREATE TABLE IF NOT EXISTS core.unidad_metodos_pago (
    id              SERIAL PRIMARY KEY,
    unidad_id       INTEGER NOT NULL REFERENCES core.unidades (id) ON DELETE CASCADE,
    metodo_pago_id  INTEGER NOT NULL REFERENCES core.metodos_pago (id),
    activo          BOOLEAN NOT NULL DEFAULT TRUE,
    cuenta          VARCHAR(60),
    titular         VARCHAR(120),
    CONSTRAINT uq_unidad_metodos_pago UNIQUE (unidad_id, metodo_pago_id)
);
COMMENT ON TABLE core.unidad_metodos_pago IS
    'Método de pago en una sede: si se ofrece y a qué cuenta se paga. Sin fila, lo de la empresa. Ver la migración 65.';
ALTER TABLE core.unidad_metodos_pago ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core.unidad_metodos_pago FROM PUBLIC;

/* ¿Se ofrece este método en esta sede? La empresa lo tiene activo y la
   sede no lo apagó. */
CREATE OR REPLACE FUNCTION core.fn_metodo_en_unidad(p_unidad_id INTEGER, p_metodo_pago_id INTEGER)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
    SELECT EXISTS (SELECT 1 FROM core.unidades u
                     JOIN core.empresa_metodos_pago emp
                       ON emp.empresa_id = u.empresa_id AND emp.metodo_pago_id = p_metodo_pago_id AND emp.activo
                    WHERE u.id = p_unidad_id)
       AND NOT EXISTS (SELECT 1 FROM core.unidad_metodos_pago x
                        WHERE x.unidad_id = p_unidad_id AND x.metodo_pago_id = p_metodo_pago_id AND NOT x.activo);
$$;
REVOKE ALL ON FUNCTION core.fn_metodo_en_unidad(INTEGER, INTEGER) FROM PUBLIC;

/* Un pedido con un método que su sede apagó no entra (ni cambia a él).
   Sólo mira lo que apagó la SEDE: lo de la empresa ya lo revisa
   api.sp_crear_pedido, y un pedido viejo puede conservar el suyo. */
CREATE OR REPLACE FUNCTION core.tg_pedidos_metodo_de_sede()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path TO 'core', 'public'
AS $$
BEGIN
    IF NEW.metodo_pago_id IS NOT NULL
       AND (TG_OP = 'INSERT' OR NEW.metodo_pago_id IS DISTINCT FROM OLD.metodo_pago_id)
       AND EXISTS (SELECT 1 FROM core.unidad_metodos_pago x
                    WHERE x.unidad_id = NEW.unidad_id AND x.metodo_pago_id = NEW.metodo_pago_id AND NOT x.activo) THEN
        RAISE EXCEPTION 'El método de pago "%" no está disponible en esta sede.',
            (SELECT nombre FROM core.metodos_pago WHERE id = NEW.metodo_pago_id);
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pedidos_metodo_de_sede ON core.pedidos;
CREATE TRIGGER trg_pedidos_metodo_de_sede
    BEFORE INSERT OR UPDATE OF metodo_pago_id ON core.pedidos
    FOR EACH ROW EXECUTE FUNCTION core.tg_pedidos_metodo_de_sede();

/* ------------------------------------------------ rest.unidades (de la 62) */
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
          WHERE ((z.unidad_id = u.unidad_id) AND z.activa)), '[]'::jsonb) AS zonas,
    cu.color_marca,
    ( SELECT l.actualizado_en
           FROM core.unidad_logos l
          WHERE (l.unidad_id = u.unidad_id)) AS logo_version,
    cu.comanda_impresa,
    cu.cajon_monedero,
    cu.domicilio_activo,
    cu.prefijo_factura,
    -- (65) Lo propio de la sede en cada método: si se ofrece y su cuenta
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('metodo', mp.codigo, 'activo', x.activo,
                                                   'cuenta', x.cuenta, 'titular', x.titular) ORDER BY mp.id)
           FROM core.unidad_metodos_pago x
           JOIN core.metodos_pago mp ON mp.id = x.metodo_pago_id
          WHERE x.unidad_id = u.unidad_id), '[]'::jsonb) AS metodos_pago
   FROM ((api.v_unidades u
     JOIN core.empresas e ON ((e.id = u.empresa_id)))
     JOIN core.unidades cu ON ((cu.id = u.unidad_id)));

/* ------------------------------------------ rest.guardar_unidad (de la 12) */
CREATE OR REPLACE FUNCTION rest.guardar_unidad(p_unidad jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario  INTEGER := core.fn_exigir_sesion();
    v_empresa  INTEGER := core.fn_jwt_empresa();
    v_id       INTEGER := NULLIF(p_unidad ->> 'unidad_id', '')::INTEGER;
    v_zona     INTEGER;
    z          JSONB;
    v_metodo   INTEGER;
BEGIN
    IF v_empresa IS NULL THEN
        RAISE EXCEPTION 'Tu sesión no pertenece a una empresa.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    CALL api.sp_guardar_unidad(
        p_empresa_id   => v_empresa,
        p_nombre       => p_unidad ->> 'nombre',
        p_tipo_negocio => COALESCE(NULLIF(p_unidad ->> 'tipoNegocio', ''), 'restaurante'),
        p_usuario_id   => v_usuario,
        p_nombre_corto => p_unidad ->> 'corto',
        p_direccion    => p_unidad ->> 'direccion',
        p_ciudad       => p_unidad ->> 'ciudad',
        p_telefono     => p_unidad ->> 'telefono',
        p_whatsapp     => regexp_replace(COALESCE(p_unidad ->> 'whatsapp', ''), '\D', '', 'g'),
        p_horario      => p_unidad ->> 'horario',
        p_mapa_url     => p_unidad ->> 'mapa',
        p_mesas        => NULLIF(p_unidad ->> 'mesas', '')::NUMERIC::INTEGER,
        p_color        => p_unidad ->> 'color',
        p_color_marca  => p_unidad ->> 'colorMarca',
        p_unidad_id    => v_id);

    IF p_unidad ? 'activa' THEN
        CALL api.sp_cambiar_estado_unidad(v_id, COALESCE((p_unidad ->> 'activa')::BOOLEAN, TRUE), v_usuario);
    END IF;

    -- Zonas: las que no vienen se retiran; las que vienen se guardan por nombre
    IF jsonb_typeof(p_unidad -> 'zonas') = 'array' THEN
        FOR v_zona IN
            SELECT zd.id FROM core.zonas_domicilio zd
             WHERE zd.unidad_id = v_id AND zd.activa
               AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_unidad -> 'zonas') x
                                WHERE lower(regexp_replace(trim(x ->> 'nombre'), '\s+', ' ', 'g')) = lower(zd.nombre))
        LOOP
            CALL api.sp_retirar_zona(v_zona, v_usuario);
        END LOOP;

        FOR z IN SELECT * FROM jsonb_array_elements(p_unidad -> 'zonas') LOOP
            v_zona := NULL;
            CALL api.sp_guardar_zona(v_id, z ->> 'nombre', NULLIF(z ->> 'costo', '')::NUMERIC,
                                     NULLIF(z ->> 'min', '')::NUMERIC, v_usuario, v_zona);
        END LOOP;
    END IF;

    /* (65) Métodos de pago de la sede. Viene la lista completa de lo que
       difiere de la empresa: lo que no viene vuelve a ser lo de la empresa. */
    IF jsonb_typeof(p_unidad -> 'metodos_pago') = 'array' THEN
        DELETE FROM core.unidad_metodos_pago x
         WHERE x.unidad_id = v_id
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_unidad -> 'metodos_pago') m
                            JOIN core.metodos_pago mp ON mp.codigo = m ->> 'metodo'
                           WHERE mp.id = x.metodo_pago_id);

        FOR z IN SELECT * FROM jsonb_array_elements(p_unidad -> 'metodos_pago') LOOP
            v_metodo := (SELECT id FROM core.metodos_pago WHERE codigo = z ->> 'metodo');
            IF v_metodo IS NULL THEN
                RAISE EXCEPTION 'El método de pago "%" no existe.', z ->> 'metodo';
            END IF;
            INSERT INTO core.unidad_metodos_pago (unidad_id, metodo_pago_id, activo, cuenta, titular)
            VALUES (v_id, v_metodo,
                    COALESCE((z ->> 'activo')::BOOLEAN, TRUE),
                    NULLIF(left(trim(COALESCE(z ->> 'cuenta', '')), 60), ''),
                    NULLIF(left(trim(COALESCE(z ->> 'titular', '')), 120), ''))
            ON CONFLICT (unidad_id, metodo_pago_id) DO UPDATE
               SET activo = EXCLUDED.activo, cuenta = EXCLUDED.cuenta, titular = EXCLUDED.titular;
        END LOOP;
    END IF;

    IF p_unidad ? 'logo' THEN
        CALL api.sp_guardar_logo_unidad(v_id, p_unidad ->> 'logo', v_usuario);
    END IF;

    RETURN jsonb_build_object('unidad_id', v_id);
END;
$$;

/* ============================================================================
   CUENTAS SEMANALES POR SEDE (sobre la 61)
   ============================================================================ */
ALTER TABLE core.cuentas_semana  ADD COLUMN IF NOT EXISTS unidad_id INTEGER REFERENCES core.unidades (id) ON DELETE CASCADE;
ALTER TABLE core.cuentas_retiros ADD COLUMN IF NOT EXISTS unidad_id INTEGER REFERENCES core.unidades (id) ON DELETE CASCADE;
-- Lo que hubiera de antes (sumaba la empresa) queda en su primera sede
UPDATE core.cuentas_semana c SET unidad_id = (SELECT min(u.id) FROM core.unidades u WHERE u.empresa_id = c.empresa_id)
 WHERE c.unidad_id IS NULL;
UPDATE core.cuentas_retiros r SET unidad_id = (SELECT min(u.id) FROM core.unidades u WHERE u.empresa_id = r.empresa_id)
 WHERE r.unidad_id IS NULL;
ALTER TABLE core.cuentas_semana  ALTER COLUMN unidad_id SET NOT NULL;
ALTER TABLE core.cuentas_retiros ALTER COLUMN unidad_id SET NOT NULL;

ALTER TABLE core.cuentas_semana DROP CONSTRAINT IF EXISTS uq_cuentas_semana;
DO $$ BEGIN
    ALTER TABLE core.cuentas_semana ADD CONSTRAINT uq_cuentas_semana_sede
        UNIQUE (empresa_id, unidad_id, metodo_pago_id, semana_inicio);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
END $$;
DROP INDEX IF EXISTS core.ix_cuentas_retiros_semana;
CREATE INDEX IF NOT EXISTS ix_cuentas_retiros_sede ON core.cuentas_retiros (unidad_id, metodo_pago_id, fecha_operativa);
COMMENT ON TABLE core.cuentas_semana IS
    'Por sede, cuenta digital y semana: la base con que arrancó y, al cerrar, la foto del cuadre. Ver las migraciones 61 y 65.';

/* La sede de las cuentas: la pedida, que tiene que ser de la empresa y de
   quien pregunta. Sin sede: la única a la que está asignado, o la única
   que tiene la empresa. */
CREATE OR REPLACE FUNCTION core.fn_unidad_cuentas(p_usuario INTEGER, p_empresa INTEGER, p_unidad INTEGER)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_unidad INTEGER := p_unidad;
BEGIN
    IF v_unidad IS NULL THEN
        SELECT min(x.unidad_id) INTO v_unidad FROM core.usuario_unidades x
         WHERE x.usuario_id = p_usuario HAVING count(*) = 1;
    END IF;
    IF v_unidad IS NULL THEN
        SELECT min(u.id) INTO v_unidad FROM core.unidades u
         WHERE u.empresa_id = p_empresa AND u.estado = 'activa' HAVING count(*) = 1;
    END IF;
    IF v_unidad IS NULL THEN
        RAISE EXCEPTION 'Escoge la sede de las cuentas.';
    END IF;
    IF core.fn_empresa_de_unidad(v_unidad) IS DISTINCT FROM p_empresa THEN
        RAISE EXCEPTION 'Esa sede no es de esta empresa.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT core.fn_usuario_en_unidad(p_usuario, v_unidad) THEN
        RAISE EXCEPTION 'No trabajas en esa sede: sus cuentas no son tuyas.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN v_unidad;
END;
$$;
REVOKE ALL ON FUNCTION core.fn_unidad_cuentas(INTEGER, INTEGER, INTEGER) FROM PUBLIC;

/* Lo que se movió en la cuenta de UNA sede entre dos fechas operativas. */
DROP FUNCTION IF EXISTS core.fn_movimiento_cuenta(INTEGER, INTEGER, DATE, DATE);
CREATE OR REPLACE FUNCTION core.fn_movimiento_cuenta(p_empresa INTEGER, p_unidad INTEGER, p_metodo INTEGER,
                                                     p_desde DATE, p_hasta DATE,
                                                     OUT cobrado NUMERIC, OUT gastos NUMERIC, OUT retiros NUMERIC)
LANGUAGE sql
STABLE
SET search_path TO 'core', 'public'
AS $$
    SELECT
        COALESCE((SELECT SUM(pg.valor)
                    FROM api.v_pedidos vp
                    CROSS JOIN LATERAL core.fn_partes_pago(vp.pedido_id, vp.metodo_pago, vp.grupo_caja, vp.total) pg
                   WHERE vp.empresa_id = p_empresa AND vp.unidad_id = p_unidad
                     AND vp.fecha_operativa BETWEEN p_desde AND p_hasta
                     AND vp.cuenta_como_venta AND vp.estado_pago = 'confirmado'
                     AND pg.metodo_pago = (SELECT codigo FROM core.metodos_pago WHERE id = p_metodo)), 0),
        COALESCE((SELECT SUM(g.monto)
                    FROM core.gastos g
                    JOIN core.unidades u       ON u.id = g.unidad_id
                    JOIN core.estados_gasto eg ON eg.id = g.estado_gasto_id
                   WHERE u.empresa_id = p_empresa AND g.unidad_id = p_unidad AND g.metodo_pago_id = p_metodo
                     AND g.fecha_operativa BETWEEN p_desde AND p_hasta
                     AND eg.codigo <> 'anulado'), 0),
        COALESCE((SELECT SUM(r.monto)
                    FROM core.cuentas_retiros r
                   WHERE r.empresa_id = p_empresa AND r.unidad_id = p_unidad AND r.metodo_pago_id = p_metodo
                     AND r.fecha_operativa BETWEEN p_desde AND p_hasta
                     AND r.anulado_en IS NULL), 0);
$$;

/* Las cuentas de una sede: los métodos que se ofrecen en ella y no son
   efectivo (ni «mixto»), y los que ya tienen algo esa semana. */
DROP FUNCTION IF EXISTS core.fn_cuentas_de(INTEGER, DATE);
CREATE OR REPLACE FUNCTION core.fn_cuentas_de(p_empresa INTEGER, p_unidad INTEGER, p_semana DATE)
RETURNS TABLE (metodo_pago_id INTEGER, codigo TEXT, nombre TEXT)
LANGUAGE sql
STABLE
SET search_path TO 'core', 'public'
AS $$
    SELECT mp.id, mp.codigo::TEXT, mp.nombre::TEXT
      FROM core.metodos_pago mp
     WHERE mp.grupo_caja <> 'efectivo' AND mp.codigo <> 'mixto'
       AND (core.fn_metodo_en_unidad(p_unidad, mp.id)
            OR EXISTS (SELECT 1 FROM core.cuentas_semana cs
                        WHERE cs.empresa_id = p_empresa AND cs.unidad_id = p_unidad
                          AND cs.metodo_pago_id = mp.id AND cs.semana_inicio = p_semana))
     ORDER BY mp.id;
$$;

/* ------------------------------------------------------------ leer */
DROP FUNCTION IF EXISTS rest.cuentas_semana(DATE);
CREATE OR REPLACE FUNCTION rest.cuentas_semana(p_semana DATE DEFAULT NULL, p_unidad INTEGER DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
    v_empresa INTEGER := core.fn_jwt_empresa();
    v_unidad  INTEGER;
    v_dia     SMALLINT;
    v_hoy     DATE;
    v_ini     DATE;
    v_fin     DATE;
    v_cuentas JSONB;
    v_semanas JSONB;
BEGIN
    PERFORM core.fn_exigir_cuentas(v_usuario);
    v_unidad := core.fn_unidad_cuentas(v_usuario, v_empresa, p_unidad);
    SELECT dia_inicio_semana_cuentas INTO v_dia FROM core.empresas WHERE id = v_empresa;
    v_hoy := core.fn_fecha_operativa(v_empresa, now());
    IF v_dia IS NULL THEN
        RETURN jsonb_build_object('configurado', FALSE, 'hoy', v_hoy, 'unidad_id', v_unidad);
    END IF;

    v_ini := core.fn_semana_cuentas(v_empresa, COALESCE(p_semana, v_hoy));
    v_fin := v_ini + 6;

    SELECT COALESCE(jsonb_agg(x ORDER BY (x ->> 'metodo_pago_id')::INTEGER), '[]') INTO v_cuentas
      FROM (
        SELECT jsonb_build_object(
                   'metodo_pago_id', c.metodo_pago_id, 'metodo', c.codigo, 'nombre', c.nombre,
                   'base', COALESCE(cs.base, 0),
                   'base_registrada', cs.base_por_id IS NOT NULL,
                   'base_por', (SELECT nombre FROM core.usuarios WHERE id = cs.base_por_id),
                   'base_en', cs.base_en, 'base_motivo', cs.base_motivo,
                   'cobrado',  CASE WHEN cs.cerrada_en IS NOT NULL THEN cs.cobrado ELSE m.cobrado END,
                   'gastos',   CASE WHEN cs.cerrada_en IS NOT NULL THEN cs.gastos  ELSE m.gastos  END,
                   'retiros',  CASE WHEN cs.cerrada_en IS NOT NULL THEN cs.retiros ELSE m.retiros END,
                   'esperado', CASE WHEN cs.cerrada_en IS NOT NULL THEN cs.esperado
                                    ELSE COALESCE(cs.base, 0) + m.cobrado - m.gastos - m.retiros END,
                   'saldo_real', cs.saldo_real,
                   'diferencia', CASE WHEN cs.cerrada_en IS NOT NULL THEN cs.saldo_real - cs.esperado END,
                   'cerrada', cs.cerrada_en IS NOT NULL,
                   'retiros_lista', COALESCE((
                        SELECT jsonb_agg(jsonb_build_object(
                                   'id', r.id, 'fecha', r.fecha_operativa, 'monto', r.monto, 'motivo', r.motivo,
                                   'por', (SELECT nombre FROM core.usuarios WHERE id = r.usuario_id),
                                   'anulado', r.anulado_en IS NOT NULL, 'motivo_anulacion', r.motivo_anulacion)
                                ORDER BY r.fecha_operativa, r.id)
                          FROM core.cuentas_retiros r
                         WHERE r.empresa_id = v_empresa AND r.unidad_id = v_unidad
                           AND r.metodo_pago_id = c.metodo_pago_id
                           AND r.fecha_operativa BETWEEN v_ini AND v_fin), '[]')) AS x
          FROM core.fn_cuentas_de(v_empresa, v_unidad, v_ini) c
          LEFT JOIN core.cuentas_semana cs
                 ON cs.empresa_id = v_empresa AND cs.unidad_id = v_unidad
                AND cs.metodo_pago_id = c.metodo_pago_id AND cs.semana_inicio = v_ini
          CROSS JOIN LATERAL core.fn_movimiento_cuenta(v_empresa, v_unidad, c.metodo_pago_id, v_ini, v_fin) m
      ) t;

    -- Las semanas anteriores de la sede con algo registrado (para el historial)
    SELECT COALESCE(jsonb_agg(s ORDER BY s ->> 'semana_inicio' DESC), '[]') INTO v_semanas
      FROM (
        SELECT jsonb_build_object(
                   'semana_inicio', cs.semana_inicio, 'semana_fin', cs.semana_inicio + 6,
                   'cerrada', bool_and(cs.cerrada_en IS NOT NULL),
                   'diferencia', SUM(cs.saldo_real - cs.esperado) FILTER (WHERE cs.cerrada_en IS NOT NULL)) AS s
          FROM core.cuentas_semana cs
         WHERE cs.empresa_id = v_empresa AND cs.unidad_id = v_unidad AND cs.semana_inicio <> v_ini
         GROUP BY cs.semana_inicio
         ORDER BY cs.semana_inicio DESC
         LIMIT 12
      ) h;

    RETURN jsonb_build_object(
        'configurado', TRUE, 'dia', v_dia, 'hoy', v_hoy,
        'unidad_id', v_unidad, 'unidad', (SELECT nombre FROM core.unidades WHERE id = v_unidad),
        'semana_inicio', v_ini, 'semana_fin', v_fin,
        'es_actual', v_ini = core.fn_semana_cuentas(v_empresa, v_hoy),
        'cerrada', EXISTS (SELECT 1 FROM core.cuentas_semana
                            WHERE empresa_id = v_empresa AND unidad_id = v_unidad
                              AND semana_inicio = v_ini AND cerrada_en IS NOT NULL),
        'cuentas', v_cuentas, 'semanas', v_semanas);
END;
$$;

/* ------------------------------------------------------- escribir */
/* La base de la semana de una cuenta de la sede. Corregirla pide el motivo. */
CREATE OR REPLACE FUNCTION rest.registrar_base_cuenta(p_base JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
    v_empresa INTEGER := core.fn_jwt_empresa();
    v_metodo  INTEGER := (SELECT id FROM core.metodos_pago WHERE codigo = p_base ->> 'metodo');
    v_monto   NUMERIC := NULLIF(p_base ->> 'monto', '')::NUMERIC;
    v_motivo  TEXT    := NULLIF(trim(COALESCE(p_base ->> 'motivo', '')), '');
    v_unidad  INTEGER;
    v_ini     DATE;
    v_fila    core.cuentas_semana;
BEGIN
    PERFORM core.fn_exigir_cuentas(v_usuario);
    PERFORM core.fn_fijar_usuario(v_usuario);
    v_unidad := core.fn_unidad_cuentas(v_usuario, v_empresa, NULLIF(p_base ->> 'unidad', '')::INTEGER);
    v_ini := core.fn_semana_cuentas(v_empresa, COALESCE(NULLIF(p_base ->> 'semana', '')::DATE,
                                                         core.fn_fecha_operativa(v_empresa, now())));
    IF v_ini IS NULL THEN
        RAISE EXCEPTION 'Primero escoge el día en que empieza la semana de las cuentas.';
    END IF;
    IF v_metodo IS NULL OR NOT EXISTS (SELECT 1 FROM core.fn_cuentas_de(v_empresa, v_unidad, v_ini) c WHERE c.metodo_pago_id = v_metodo) THEN
        RAISE EXCEPTION 'Esa cuenta no está activa en esta sede.';
    END IF;
    IF v_monto IS NULL OR v_monto < 0 THEN
        RAISE EXCEPTION 'La base es un valor de 0 en adelante.';
    END IF;

    SELECT * INTO v_fila FROM core.cuentas_semana
     WHERE empresa_id = v_empresa AND unidad_id = v_unidad AND metodo_pago_id = v_metodo AND semana_inicio = v_ini
       FOR UPDATE;
    IF v_fila.cerrada_en IS NOT NULL THEN
        RAISE EXCEPTION 'Esa semana ya está cerrada: su base no se cambia.';
    END IF;
    IF v_fila.base_por_id IS NOT NULL AND v_fila.base IS DISTINCT FROM v_monto
       AND length(COALESCE(v_motivo, '')) < 3 THEN
        RAISE EXCEPTION 'La base ya estaba registrada: escribe el motivo de la corrección.';
    END IF;

    INSERT INTO core.cuentas_semana (empresa_id, unidad_id, metodo_pago_id, semana_inicio, base, base_por_id, base_en, base_motivo)
    VALUES (v_empresa, v_unidad, v_metodo, v_ini, v_monto, v_usuario, now(), v_motivo)
    ON CONFLICT (empresa_id, unidad_id, metodo_pago_id, semana_inicio) DO UPDATE
       SET base = EXCLUDED.base, base_por_id = EXCLUDED.base_por_id, base_en = EXCLUDED.base_en,
           base_motivo = CASE WHEN core.cuentas_semana.base_por_id IS NULL THEN EXCLUDED.base_motivo
                              ELSE COALESCE(EXCLUDED.base_motivo, core.cuentas_semana.base_motivo) END;

    RETURN jsonb_build_object('semana_inicio', v_ini, 'unidad_id', v_unidad, 'metodo', p_base ->> 'metodo', 'base', v_monto);
END;
$$;

/* Un retiro a mitad de semana de la cuenta de una sede. */
CREATE OR REPLACE FUNCTION rest.registrar_retiro_cuenta(p_retiro JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
    v_empresa INTEGER := core.fn_jwt_empresa();
    v_metodo  INTEGER := (SELECT id FROM core.metodos_pago WHERE codigo = p_retiro ->> 'metodo');
    v_monto   NUMERIC := NULLIF(p_retiro ->> 'monto', '')::NUMERIC;
    v_motivo  TEXT    := trim(COALESCE(p_retiro ->> 'motivo', ''));
    v_hoy     DATE    := core.fn_fecha_operativa(v_empresa, now());
    v_fecha   DATE    := COALESCE(NULLIF(p_retiro ->> 'fecha', '')::DATE, v_hoy);
    v_unidad  INTEGER;
    v_ini     DATE;
    v_id      BIGINT;
BEGIN
    PERFORM core.fn_exigir_cuentas(v_usuario);
    PERFORM core.fn_fijar_usuario(v_usuario);
    v_unidad := core.fn_unidad_cuentas(v_usuario, v_empresa, NULLIF(p_retiro ->> 'unidad', '')::INTEGER);
    v_ini := core.fn_semana_cuentas(v_empresa, v_fecha);
    IF v_ini IS NULL THEN
        RAISE EXCEPTION 'Primero escoge el día en que empieza la semana de las cuentas.';
    END IF;
    IF v_fecha > v_hoy THEN
        RAISE EXCEPTION 'Un retiro no puede tener fecha futura.';
    END IF;
    IF v_metodo IS NULL OR NOT EXISTS (SELECT 1 FROM core.fn_cuentas_de(v_empresa, v_unidad, v_ini) c WHERE c.metodo_pago_id = v_metodo) THEN
        RAISE EXCEPTION 'Esa cuenta no está activa en esta sede.';
    END IF;
    IF v_monto IS NULL OR v_monto <= 0 THEN
        RAISE EXCEPTION 'El retiro tiene que ser mayor que 0.';
    END IF;
    IF length(v_motivo) < 3 THEN
        RAISE EXCEPTION 'Escribe para qué fue el retiro.';
    END IF;
    IF EXISTS (SELECT 1 FROM core.cuentas_semana
                WHERE empresa_id = v_empresa AND unidad_id = v_unidad AND semana_inicio = v_ini AND cerrada_en IS NOT NULL) THEN
        RAISE EXCEPTION 'La semana de esa fecha ya está cerrada.';
    END IF;

    INSERT INTO core.cuentas_retiros (empresa_id, unidad_id, metodo_pago_id, fecha_operativa, monto, motivo, usuario_id)
    VALUES (v_empresa, v_unidad, v_metodo, v_fecha, v_monto, left(v_motivo, 200), v_usuario)
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION rest.anular_retiro_cuenta(p_id BIGINT, p_motivo TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
    v_empresa INTEGER := core.fn_jwt_empresa();
    v_r       core.cuentas_retiros;
BEGIN
    PERFORM core.fn_exigir_cuentas(v_usuario);
    PERFORM core.fn_fijar_usuario(v_usuario);
    SELECT * INTO v_r FROM core.cuentas_retiros WHERE id = p_id AND empresa_id = v_empresa FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Ese retiro no existe.';
    END IF;
    PERFORM core.fn_unidad_cuentas(v_usuario, v_empresa, v_r.unidad_id);
    IF v_r.anulado_en IS NOT NULL THEN
        RAISE EXCEPTION 'Ese retiro ya está anulado.';
    ELSIF length(trim(COALESCE(p_motivo, ''))) < 3 THEN
        RAISE EXCEPTION 'Escribe el motivo de la anulación.';
    ELSIF EXISTS (SELECT 1 FROM core.cuentas_semana
                   WHERE empresa_id = v_empresa AND unidad_id = v_r.unidad_id AND cerrada_en IS NOT NULL
                     AND semana_inicio = core.fn_semana_cuentas(v_empresa, v_r.fecha_operativa)) THEN
        RAISE EXCEPTION 'La semana de ese retiro ya está cerrada.';
    END IF;
    UPDATE core.cuentas_retiros
       SET anulado_en = now(), anulado_por_id = v_usuario, motivo_anulacion = left(trim(p_motivo), 200)
     WHERE id = p_id;
    RETURN jsonb_build_object('id', p_id, 'anulado', TRUE);
END;
$$;

/* Cerrar la semana de una sede: el saldo real de cada cuenta, y la foto. */
CREATE OR REPLACE FUNCTION rest.cerrar_semana_cuentas(p_cierre JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
    v_empresa INTEGER := core.fn_jwt_empresa();
    v_hoy     DATE    := core.fn_fecha_operativa(v_empresa, now());
    v_unidad  INTEGER;
    v_ini     DATE;
    v_obs     TEXT    := NULLIF(trim(COALESCE(p_cierre ->> 'observacion', '')), '');
    c         RECORD;
    v_saldo   NUMERIC;
    m         RECORD;
    v_n       INTEGER := 0;
BEGIN
    PERFORM core.fn_exigir_cuentas(v_usuario);
    PERFORM core.fn_fijar_usuario(v_usuario);
    v_unidad := core.fn_unidad_cuentas(v_usuario, v_empresa, NULLIF(p_cierre ->> 'unidad', '')::INTEGER);
    v_ini := core.fn_semana_cuentas(v_empresa, COALESCE(NULLIF(p_cierre ->> 'semana', '')::DATE, v_hoy));
    IF v_ini IS NULL THEN
        RAISE EXCEPTION 'Primero escoge el día en que empieza la semana de las cuentas.';
    END IF;
    IF v_ini > v_hoy THEN
        RAISE EXCEPTION 'Esa semana todavía no empieza.';
    END IF;
    IF EXISTS (SELECT 1 FROM core.cuentas_semana
                WHERE empresa_id = v_empresa AND unidad_id = v_unidad AND semana_inicio = v_ini AND cerrada_en IS NOT NULL) THEN
        RAISE EXCEPTION 'Esa semana ya está cerrada.';
    END IF;

    FOR c IN SELECT * FROM core.fn_cuentas_de(v_empresa, v_unidad, v_ini) LOOP
        SELECT NULLIF(x ->> 'saldo_real', '')::NUMERIC INTO v_saldo
          FROM jsonb_array_elements(COALESCE(p_cierre -> 'saldos', '[]')) x
         WHERE x ->> 'metodo' = c.codigo;
        IF v_saldo IS NULL OR v_saldo < 0 THEN
            RAISE EXCEPTION 'Falta el saldo real de %: escribe lo que dice la cuenta (0 si está vacía).', c.nombre;
        END IF;
        SELECT * INTO m FROM core.fn_movimiento_cuenta(v_empresa, v_unidad, c.metodo_pago_id, v_ini, v_ini + 6);

        INSERT INTO core.cuentas_semana (empresa_id, unidad_id, metodo_pago_id, semana_inicio)
        VALUES (v_empresa, v_unidad, c.metodo_pago_id, v_ini)
        ON CONFLICT (empresa_id, unidad_id, metodo_pago_id, semana_inicio) DO NOTHING;

        UPDATE core.cuentas_semana
           SET cobrado = m.cobrado, gastos = m.gastos, retiros = m.retiros,
               esperado = base + m.cobrado - m.gastos - m.retiros,
               saldo_real = v_saldo, cerrada_por_id = v_usuario, cerrada_en = now(), observacion = v_obs
         WHERE empresa_id = v_empresa AND unidad_id = v_unidad
           AND metodo_pago_id = c.metodo_pago_id AND semana_inicio = v_ini;
        v_n := v_n + 1;
    END LOOP;

    RETURN jsonb_build_object('semana_inicio', v_ini, 'unidad_id', v_unidad, 'cuentas', v_n);
END;
$$;

REVOKE ALL ON FUNCTION rest.cuentas_semana(DATE, INTEGER), rest.registrar_base_cuenta(JSONB),
                       rest.registrar_retiro_cuenta(JSONB), rest.anular_retiro_cuenta(BIGINT, TEXT),
                       rest.cerrar_semana_cuentas(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rest.cuentas_semana(DATE, INTEGER), rest.registrar_base_cuenta(JSONB),
                          rest.registrar_retiro_cuenta(JSONB), rest.anular_retiro_cuenta(BIGINT, TEXT),
                          rest.cerrar_semana_cuentas(JSONB) TO taseca_app;
