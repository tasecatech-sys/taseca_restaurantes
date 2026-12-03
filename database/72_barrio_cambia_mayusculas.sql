/* ============================================================================
   72 · CAMBIAR SÓLO LAS MAYÚSCULAS DE UN BARRIO

   Al corregir «molinos» por «Molinos» la sede quedaba con los dos: se
   buscaba el barrio viejo sin mirar mayúsculas (y no se retiraba), pero el
   nuevo se guardaba mirándolas (y se creaba). Ahora los dos las miran: el
   viejo se retira y queda uno solo.

   Idempotente. Se parcha sobre el texto que haya.
   ============================================================================ */

DO $$
DECLARE
    v_def   TEXT := pg_get_functiondef('rest.guardar_unidad(jsonb)'::regprocedure);
    v_viejo TEXT := 'WHERE lower(regexp_replace(trim(x ->> ''nombre''), ''\s+'', '' '', ''g'')) = lower(zd.nombre))';
    v_nuevo TEXT := 'WHERE regexp_replace(trim(x ->> ''nombre''), ''\s+'', '' '', ''g'') = zd.nombre)';
BEGIN
    IF position(v_nuevo IN v_def) > 0 THEN
        RETURN;
    END IF;
    IF position(v_viejo IN v_def) = 0 THEN
        RAISE EXCEPTION 'No se reconoce rest.guardar_unidad.';
    END IF;
    EXECUTE replace(v_def, v_viejo, v_nuevo);
END $$;

NOTIFY pgrst, 'reload schema';
