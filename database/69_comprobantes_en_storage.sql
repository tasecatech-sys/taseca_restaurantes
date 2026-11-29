/* ============================================================================
   69 · LOS COMPROBANTES DE PAGO VAN A STORAGE, NO A LA BASE

   La validación de costos (29/11) encontró que la foto del comprobante se
   guardaba dentro de core.comprobantes_pago (data URL): 53 KB la de Gusti,
   lo que pesan 25 pedidos completos. Con domicilios pagados por Nequi eso
   sería ~1 GB al año por negocio, cinco veces todo lo demás.

   CÓMO FUNCIONA
     1. El portal pide un permiso de subida: rest.preparar_comprobante
        (mismo filtro que reportar_pago: pedido por transferencia de las
        últimas 24 h, sin pago confirmado). Devuelve una ruta con una parte
        al azar: <empresa>/<año>/<mes>/<factura>-<azar>.jpg
     2. Sube la foto al bucket PRIVADO «comprobantes». La política sólo deja
        subir a una ruta preparada, sin usar, de hace menos de 30 minutos.
     3. rest.reportar_pago recibe «storage:<ruta>»: comprueba que la ruta es
        de ESE pedido y que el archivo llegó, y guarda sólo la referencia.
     4. La caja lo ve con un enlace firmado de pocos minutos; la política de
        lectura exige que la carpeta sea de la empresa del token.
   Si la subida falla, el portal manda la imagen como antes (en la base):
   el comprobante nunca se pierde. Los viejos (data URL) se siguen viendo.

   Idempotente. Sobre el texto de PRODUCCIÓN de reportar_pago y comprobante.
   ============================================================================ */

SET search_path = core, public;

/* ------------------------------------------------------------ el bucket */
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('comprobantes', 'comprobantes', FALSE, 1048576, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
   SET public = FALSE, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

/* ------------------------------------------------- permisos de subida */
CREATE TABLE IF NOT EXISTS core.comprobantes_subidas (
    ruta       TEXT PRIMARY KEY,
    pedido_id  BIGINT NOT NULL REFERENCES core.pedidos (id) ON DELETE CASCADE,
    creado_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    usada      BOOLEAN NOT NULL DEFAULT FALSE
);
COMMENT ON TABLE core.comprobantes_subidas IS
    'Permiso de un solo uso para subir el comprobante de un pedido a Storage (migración 69).';
CREATE INDEX IF NOT EXISTS ix_comprobantes_subidas_pedido ON core.comprobantes_subidas (pedido_id);
ALTER TABLE core.comprobantes_subidas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core.comprobantes_subidas FROM PUBLIC;

/* ¿Se puede subir (o leer recién subido) a esta ruta? */
CREATE OR REPLACE FUNCTION core.fn_comprobante_subida_valida(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
    SELECT EXISTS (SELECT 1 FROM core.comprobantes_subidas s
                    WHERE s.ruta = p_name AND NOT s.usada
                      AND s.creado_en > now() - INTERVAL '30 minutes');
$$;
REVOKE ALL ON FUNCTION core.fn_comprobante_subida_valida(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.fn_comprobante_subida_valida(TEXT) TO anon, taseca_anon, taseca_app;

/* El pedido al que el portal puede reportarle un pago (el de reportar_pago) */
CREATE OR REPLACE FUNCTION core.fn_pedido_para_comprobante(p_codigo TEXT, p_empresa TEXT)
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
    SELECT p.id
      FROM core.pedidos p
      JOIN core.empresas e     ON e.id = p.empresa_id
      JOIN core.metodos_pago m ON m.id = p.metodo_pago_id
     WHERE e.codigo = p_empresa
       AND p.codigo = core.fn_normalizar_codigo_pedido(e.id, p_codigo)
       AND m.grupo_caja = 'transferencia'
       AND p.creado_en > now() - INTERVAL '24 hours';
$$;
REVOKE ALL ON FUNCTION core.fn_pedido_para_comprobante(TEXT, TEXT) FROM PUBLIC;

/* ------------------------------------------ 1 · el permiso de subida */
CREATE OR REPLACE FUNCTION rest.preparar_comprobante(p_codigo TEXT, p_empresa TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_id    BIGINT := core.fn_pedido_para_comprobante(p_codigo, p_empresa);
    v_ped   core.pedidos;
    v_ruta  TEXT;
BEGIN
    IF v_id IS NULL THEN
        RAISE EXCEPTION 'No se encontró un pedido por transferencia reciente con ese número.';
    END IF;
    SELECT * INTO v_ped FROM core.pedidos WHERE id = v_id;
    IF v_ped.estado_pago_id = core.fn_id_catalogo('estados_pago', 'confirmado') THEN
        RAISE EXCEPTION 'El pago de esta factura ya fue confirmado.';
    END IF;
    -- Un tope por pedido: nadie llena el bucket pidiendo permisos
    IF (SELECT count(*) FROM core.comprobantes_subidas WHERE pedido_id = v_id) >= 5 THEN
        RAISE EXCEPTION 'Ya se intentó subir el comprobante varias veces: envíalo por WhatsApp.';
    END IF;

    v_ruta := p_empresa || '/' || to_char(now() AT TIME ZONE 'America/Bogota', 'YYYY/MM') || '/' ||
              v_ped.codigo || '-' || substr(md5(random()::TEXT || clock_timestamp()::TEXT), 1, 16) || '.jpg';
    INSERT INTO core.comprobantes_subidas (ruta, pedido_id) VALUES (v_ruta, v_id);
    RETURN jsonb_build_object('ruta', v_ruta);
END;
$$;
REVOKE ALL ON FUNCTION rest.preparar_comprobante(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rest.preparar_comprobante(TEXT, TEXT) TO taseca_anon, taseca_app;

/* ------------------------------------------------- 2 · las políticas */
DROP POLICY IF EXISTS comprobantes_subir ON storage.objects;
CREATE POLICY comprobantes_subir ON storage.objects FOR INSERT TO anon, taseca_anon, taseca_app
    WITH CHECK (bucket_id = 'comprobantes' AND core.fn_comprobante_subida_valida(name));
-- Storage relee lo que acaba de insertar: sólo quien tiene el permiso vigente
DROP POLICY IF EXISTS comprobantes_leer_subida ON storage.objects;
CREATE POLICY comprobantes_leer_subida ON storage.objects FOR SELECT TO anon, taseca_anon
    USING (bucket_id = 'comprobantes' AND core.fn_comprobante_subida_valida(name));
-- La caja: los de su empresa (la carpeta es el código de la empresa)
DROP POLICY IF EXISTS comprobantes_leer_app ON storage.objects;
CREATE POLICY comprobantes_leer_app ON storage.objects FOR SELECT TO taseca_app
    USING (bucket_id = 'comprobantes' AND core.fn_storage_carpeta_propia(name));

/* ------------------------------------ 3 · rest.reportar_pago (de la 29) */
CREATE OR REPLACE FUNCTION rest.reportar_pago(p_codigo text, p_referencia text DEFAULT NULL::text,
                                              p_imagen text DEFAULT NULL::text,
                                              p_empresa text DEFAULT 'empresa_nascar'::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_id   BIGINT := core.fn_pedido_para_comprobante(p_codigo, p_empresa);
    v_comp BIGINT;
    v_ruta TEXT;
BEGIN
    IF v_id IS NULL THEN
        RAISE EXCEPTION 'No se encontró un pedido por transferencia reciente con ese número.';
    END IF;

    /* (69) La foto ya está en Storage: llega sólo su ruta. Tiene que ser
       un permiso de ESTE pedido y el archivo tiene que haber llegado. */
    IF p_imagen LIKE 'storage:%' THEN
        v_ruta := substr(p_imagen, 9);
        IF NOT EXISTS (SELECT 1 FROM core.comprobantes_subidas s
                        WHERE s.ruta = v_ruta AND s.pedido_id = v_id AND NOT s.usada)
           OR NOT EXISTS (SELECT 1 FROM storage.objects o
                           WHERE o.bucket_id = 'comprobantes' AND o.name = v_ruta) THEN
            RAISE EXCEPTION 'El comprobante no se subió bien: vuelve a adjuntarlo.';
        END IF;
        UPDATE core.comprobantes_subidas SET usada = TRUE WHERE ruta = v_ruta;
    END IF;

    CALL api.sp_registrar_comprobante(p_pedido_id     => v_id,
                                      p_archivo_url   => p_imagen,
                                      p_referencia    => p_referencia,
                                      p_comprobante_id => v_comp);
    RETURN rest.seguimiento(p_codigo, p_empresa);
END;
$$;

/* ------------------------------------------- 4 · rest.comprobante (de la 13) */
CREATE OR REPLACE FUNCTION rest.comprobante(p_pedido_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
DECLARE
    v_usuario INTEGER := core.fn_exigir_sesion();
BEGIN
    PERFORM core.fn_pedido_de_sesion(p_pedido_id);
    PERFORM core.fn_exigir_permiso(v_usuario, 'pagos');
    /* (69) Si está en Storage va la ruta (la pantalla pide un enlace
       firmado); si es de antes, la imagen como siempre. */
    RETURN (SELECT jsonb_build_object(
                       'imagen',     CASE WHEN c.archivo_url LIKE 'storage:%' THEN NULL ELSE c.archivo_url END,
                       'ruta',       CASE WHEN c.archivo_url LIKE 'storage:%' THEN substr(c.archivo_url, 9) END,
                       'referencia', c.referencia, 'creado_en', c.creado_en,
                       'peso_kb',    CASE WHEN c.archivo_url LIKE 'storage:%'
                                          THEN round(COALESCE((SELECT (o.metadata ->> 'size')::NUMERIC FROM storage.objects o
                                                                WHERE o.bucket_id = 'comprobantes'
                                                                  AND o.name = substr(c.archivo_url, 9)), 0) / 1024.0)
                                          ELSE round(length(c.archivo_url) / 1024.0) END)
              FROM core.comprobantes_pago c
             WHERE c.pedido_id = p_pedido_id AND c.archivo_url IS NOT NULL
             ORDER BY c.id DESC LIMIT 1);
END;
$$;

/* Los permisos que nadie usó, fuera a la semana (68: pg_cron) */
SELECT cron.schedule('taseca-limpiar-subidas', '15 9 * * 0',
                     $$DELETE FROM core.comprobantes_subidas WHERE creado_en < now() - interval '7 days'$$);

NOTIFY pgrst, 'reload schema';
