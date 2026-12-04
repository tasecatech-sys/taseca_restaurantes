/* ============================================================================
   74 · EL MÁXIMO POR PRODUCTO ES SÓLO DE LOS DOMICILIOS

   La 71 lo exigía en todo pedido. Gusti aclaró (3/12) que es sólo para
   domicilios —los pida el cliente o los tome la caja—: en el sitio
   (mostrador, mesa, para recoger) se vende lo que haya.

   Idempotente.
   ============================================================================ */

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
     WHERE p.id = NEW.producto_id AND e.maximos_activos AND p.maximo_por_pedido IS NOT NULL
       AND EXISTS (SELECT 1 FROM core.pedidos x JOIN core.tipos_pedido t ON t.id = x.tipo_pedido_id
                    WHERE x.id = NEW.pedido_id AND t.codigo = 'domicilio');
    IF v_max IS NOT NULL
       AND (SELECT SUM(i.cantidad) FROM core.pedido_items i
             WHERE i.pedido_id = NEW.pedido_id AND i.producto_id = NEW.producto_id) > v_max THEN
        RAISE EXCEPTION 'Puedes pedir máximo % % de % por domicilio.', v_max,
            CASE WHEN v_max = 1 THEN 'unidad' ELSE 'unidades' END, v_nombre;
    END IF;
    RETURN NULL;
END;
$$;
