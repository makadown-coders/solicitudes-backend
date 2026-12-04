-- ============================================================================
-- Retiro físico controlado de public.solicitud_segundo_nivel_detalle_contexto
-- ADVERTENCIA: Operación irreversible sin respaldo previo.
-- Ejecutar SOLO DESPUÉS de desplegar el backend actualizado que ya no consulta
-- ni inserta en esta tabla.
-- NO utiliza CASCADE. NO altera solicitud_bitacora, solicitud_bitacora_detalle
-- ni solicitud_segundo_nivel_contexto.
-- ============================================================================

-- 1. Verificar existencia y conteo actual antes del retiro
SELECT to_regclass('public.solicitud_segundo_nivel_detalle_contexto') AS tabla_objetivo;
SELECT COUNT(*)::bigint AS registros_a_eliminar
FROM public.solicitud_segundo_nivel_detalle_contexto;

-- 2. Verificar dependencias (vistas, FKs entrantes, triggers, reglas)
SELECT d.classid::regclass AS tipo_dependiente,
       d.objid::regclass AS objeto_dependiente,
       d.deptype
FROM pg_depend d
WHERE d.refobjid = 'public.solicitud_segundo_nivel_detalle_contexto'::regclass
  AND d.deptype IN ('n', 'a')
  AND d.classid <> 'pg_type'::regclass;

-- 3. Eliminación controlada SIN CASCADE (fallará de forma segura si existe alguna dependencia activa)
DROP TABLE IF EXISTS public.solicitud_segundo_nivel_detalle_contexto RESTRICT;

-- 4. Verificaciones posteriores: confirmar ausencia de la 4a tabla e integridad de las 3 tablas vigentes
SELECT to_regclass('public.solicitud_segundo_nivel_detalle_contexto') AS tabla_eliminada_debe_ser_null;
SELECT COUNT(*)::bigint AS bitacora_cabeceras FROM public.solicitud_bitacora;
SELECT COUNT(*)::bigint AS bitacora_detalles FROM public.solicitud_bitacora_detalle;
SELECT COUNT(*)::bigint AS contextos_segundo_nivel FROM public.solicitud_segundo_nivel_contexto;
