# Ensayo transaccional de Solicitudes V2

Este procedimiento queda preparado para una autorización posterior. El ensayo verifica commits y rollback **dentro de una instancia desechable** mediante el servicio de registro, sin iniciar Express. El endpoint HTTP, los flags institucionales y el transporte quedan fuera del ensayo.

## Requisitos y preparación futura

1. Aprovisionar una instancia independiente de PostgreSQL 13 o posterior, accesible por `127.0.0.1` en un puerto explícito. Usar una instancia que pueda destruirse por completo, sin túneles, proxies ni datos copiados de producción.
2. Crear una base vacía con prefijo `solicitudes_v2_prueba_` y un rol local `v2_prueba`, sin acceso a otros entornos. Para el esquema, usar las definiciones, restricciones, secuencia y defaults del dump local de `unidad_medica`, `solicitud_bitacora` y `solicitud_bitacora_detalle`. Incluir el índice único histórico `(cluesimb, created_day, payload_hash)`. Aplicar el DDL aprobado de ambos contextos V2, incluidas las FK a la unidad, cabecera y detalle, y el índice único sobre `operacion_id`. El dump revisado antecede a esos contextos. Obtener el DDL exacto antes del ensayo. El script comprueba compatibilidad funcional y no reemplaza la revisión de ese DDL.
3. Verificar que las cuatro tablas de escritura estén vacías. Agregar únicamente la unidad sintética y la marca de base desechable. Ejemplo para la base `solicitudes_v2_prueba_01`:

```sql
COMMENT ON DATABASE solicitudes_v2_prueba_01 IS 'SOLICITUDES_V2_ENSAYO_DESECHABLE';

INSERT INTO public.unidad_medica (id, cluesimb, nombre, nivel_atencion, activo)
VALUES (2147000000, 'ZZZZZ000001', 'HOSPITAL SINTÉTICO V2', 'SEGUNDO NIVEL', true);
```

4. Compilar con `npm run build`. Proporcionar `V2_PRUEBA_DATABASE_URL` al proceso mediante el entorno local, con las credenciales exclusivas de `v2_prueba`. El formato es `postgresql://v2_prueba:<contraseña>@127.0.0.1:<puerto>/solicitudes_v2_prueba_01`. El script valida el destino, el rol, la marca y la ausencia de otros datos antes de invocar el registro. No lee ni modifica configuraciones del backend para elegir el destino.

```text
node scripts/solicitudes-v2-ensayo-aislado.cjs --ejecutar-en-base-desechable
```

El runner inyecta el cliente de la base aislada y simula el FLAG y la ficha institucional. La identidad de unidad sí se verifica con la consulta del servicio. El periodo viene de `obtenerPeriodoActual` y el tipo del registro es `Ordinario`. El servidor HTTP y Power Automate permanecen fuera de la ejecución.

## Resultados esperados

| Escenario | Resultado esperado |
|---|---|
| Dos llamadas simultáneas con el mismo UUID | Ambas devuelven un folio común. Una indica `reutilizada: true`. Quedan 1 cabecera, 3 detalles, 1 contexto de cabecera y 3 contextos de detalle. |
| Reintento idéntico y cambio de contenido | El reintento recupera el mismo folio. Cambiar el capturista bajo el mismo UUID devuelve `OPERACION_EN_CONFLICTO`. |
| Identidad inconsistente | La CLUES sintética alternativa no corresponde al ID y devuelve `UNIDAD_NO_AUTORIZADA`. |
| Contenido registrado | `Ordinario`, periodo vigente de Tijuana, origen `SOLICITUDES_V2`, capturista sintético y 6 piezas. Las tres claves sintéticas suman 1, 2 y 3 piezas respectivamente. Sus CPM quedan `1.25`, `0` y `NULL`. Las dos últimas quedan fuera del universo. |
| Error de inserción | El runner inyecta una cantidad negativa al ejecutar la sentencia de detalle, después de la cabecera y su contexto. PostgreSQL debe devolver `23514`. Los cuatro conteos quedan iguales al resultado confirmado y el UUID fallido no deja contexto. |

El resultado `ENSAYO_OK` imprime folio y UUID sintéticos para cotejarlos. Los cambios de mes, las validaciones de ficha, el FLAG cerrado y casos adicionales de idempotencia se comprueban aparte con los mocks locales.

## Consultas de verificación para la futura ejecución

El runner ya realiza estas comprobaciones por parámetros. Para verificarlas manualmente, usar únicamente la base marcada, reemplazando los UUID por los que informa el runner:

```sql
SELECT (SELECT count(*) FROM public.solicitud_bitacora) AS cabeceras,
       (SELECT count(*) FROM public.solicitud_bitacora_detalle) AS detalles,
       (SELECT count(*) FROM public.solicitud_segundo_nivel_contexto) AS contextos,
       (SELECT count(*) FROM public.solicitud_segundo_nivel_detalle_contexto) AS contextos_detalle;

SELECT b.id AS folio, b.cluesimb, b.periodo_texto, b.tipo_pedido,
       v.unidad_medica_id, v.operacion_id, v.origen, v.capturista,
       d.clave, d.cantidad, x.clasificacion_insumo, x.pertenece_universo, x.cpm_al_registro
FROM public.solicitud_bitacora b
JOIN public.solicitud_segundo_nivel_contexto v ON v.solicitud_id = b.id
JOIN public.solicitud_bitacora_detalle d ON d.solicitud_id = b.id
JOIN public.solicitud_segundo_nivel_detalle_contexto x ON x.detalle_id = d.id
WHERE v.operacion_id = '<UUID confirmado>'::uuid ORDER BY d.clave;

SELECT count(*) AS contextos_de_operacion_revertida
FROM public.solicitud_segundo_nivel_contexto
WHERE operacion_id = '<UUID revertido>'::uuid;
```

## Limpieza y alcance

Al terminar, cerrar las conexiones y eliminar la instancia desechable junto con su volumen y credenciales exclusivas. Si el ensayo falla, desecharla de la misma forma. Para repetir, aprovisionar una base vacía desde el esquema. La prueba de rollback compara filas, ya que un valor de secuencia puede consumirse aun cuando su transacción se revierta.

El resultado comprueba integridad relacional y transaccional del esquema aislado. El estado del FLAG y las fichas vienen de dobles de prueba. La configuración real de catálogos, el esquema desplegado y la autorización por CLUES quedan fuera de esta prueba.
