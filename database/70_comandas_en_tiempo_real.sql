/* ============================================================================
   70 · LA ESTACIÓN DE COMANDAS SE ENTERA AL INSTANTE (Supabase Realtime)

   La validación de costos (29/11) midió que la estación de la impresora
   hacía el 36 % de todas las consultas: preguntaba cada 6 s si había algo
   que imprimir (10.600 veces al día) aunque no hubiera nada.

   Ahora la base AVISA: cuando un pedido de una sede con comanda impresa
   queda por imprimir (nuevo, pasa de estado o se pide reimprimir), manda
   un aviso por Realtime al canal «taseca-comandas-<sede>». La estación,
   conectada a ese canal, pregunta en ese momento (y cada 30 s, que es su
   señal de vida: la caja alarma a los 90 s). Si el canal se cae, vuelve a
   preguntar cada 6 s, como antes.

   El aviso no lleva datos del pedido: sólo el número de la sede. Lo que se
   imprime lo sigue entregando rest.tomar_comandas, con sesión y permiso.
   Si el aviso falla, el pedido entra igual (la estación igual pregunta).

   Idempotente.
   ============================================================================ */

SET search_path = core, public;

CREATE OR REPLACE FUNCTION core.tg_pedidos_aviso_comanda()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'core', 'public'
AS $$
BEGIN
    IF NEW.comanda_impresa_en IS NULL
       AND EXISTS (SELECT 1 FROM core.unidades u WHERE u.id = NEW.unidad_id AND u.comanda_impresa) THEN
        BEGIN
            PERFORM realtime.send(jsonb_build_object('unidad', NEW.unidad_id), 'comanda',
                                  'taseca-comandas-' || NEW.unidad_id, FALSE);
        EXCEPTION WHEN OTHERS THEN
            NULL; -- un aviso perdido no frena el pedido: la estación igual pregunta
        END;
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_pedidos_aviso_comanda ON core.pedidos;
CREATE TRIGGER trg_pedidos_aviso_comanda
    AFTER INSERT OR UPDATE OF comanda_impresa_en, estado_pedido_id ON core.pedidos
    FOR EACH ROW EXECUTE FUNCTION core.tg_pedidos_aviso_comanda();
