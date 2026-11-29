/* ============================================================================
   68 · TAREAS PROGRAMADAS (pg_cron)

   La validación de costos (29/11) encontró que la limpieza de la auditoría
   de la 10 nunca se programó: pg_cron no estaba activo. Se activa y se
   programan, en horas sin operación (Bogotá = UTC−5):

     · taseca-purgar-auditoria   el día 1 de cada mes, 3:30 a. m.
       Borra por lotes la auditoría de más de un año. Las ventas, su
       historial y el inventario NO se tocan: sólo el registro de cambios.
     · taseca-refrescar-reportes todos los días, 4:00 a. m.
       Recalcula api.mv_ventas_mensuales.
     · taseca-limpiar-cron       los domingos, 4:00 a. m.
       El propio registro de ejecuciones de pg_cron, de más de 30 días.

   Idempotente: cron.schedule con nombre reemplaza la tarea si ya existe.
   ============================================================================ */

CREATE EXTENSION IF NOT EXISTS pg_cron;

SELECT cron.schedule('taseca-purgar-auditoria',   '30 8 1 * *', $$CALL api.sp_purgar_auditoria(365)$$);
SELECT cron.schedule('taseca-refrescar-reportes', '0 9 * * *',  $$CALL api.sp_refrescar_reportes()$$);
SELECT cron.schedule('taseca-limpiar-cron',       '0 9 * * 0',
                     $$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '30 days'$$);
