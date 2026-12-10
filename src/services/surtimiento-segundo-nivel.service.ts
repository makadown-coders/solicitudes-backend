import {
  conectarAbasto, consultaAbasto, medirHomologosSurtimiento, procesarAbasto, registrarVolumen2N,
} from '../helpers/abasto-perf';
import { pool } from '../db/pool';
import HomologosService from './homologos.service';
import {
  Almacen2N,
  Cabecera2N,
  ConsultaSurtimiento2N,
  Detalle2N,
  Hospital2N,
  RecepcionCita2N,
  SalidaSas2N,
} from '../models/solicitudes/segundo-nivel/SurtimientoSegundoNivel';
import { conciliarSegundoNivel, detectarSustituciones2N } from './surtimiento-segundo-nivel-calculo';

export async function analizarSurtimientoSegundoNivel(input: ConsultaSurtimiento2N) {
  const client = await conectarAbasto(pool);
  try {
    await consultaAbasto(client, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: [{ corte }] } = await consultaAbasto<{ corte: string }>(
      client,
      "SELECT (now() AT TIME ZONE 'America/Tijuana')::date::text AS corte",
      undefined, 'corte', 2,
    );
    const { ventanaSolicitudes, ventanaSalidas, zonas } = input;
    if (ventanaSolicitudes.desde > ventanaSolicitudes.hasta || ventanaSalidas.desde > ventanaSalidas.hasta) {
      throw new RangeError('La fecha inicial no puede ser posterior a la fecha final.');
    }
    if (ventanaSolicitudes.hasta > corte || ventanaSalidas.hasta > corte) {
      throw new RangeError(`No se permiten fechas posteriores a la fecha de corte (${corte}).`);
    }

    const { rows: almacenes } = await consultaAbasto<Almacen2N>(client, `
      WITH zonas_institucionales(zona, cluesimb) AS (
        VALUES ('AZM','BCIMB001405'), ('AZT','BCIMB001335'), ('AZE','BCIMB001340')
      )
      SELECT u.id, u.nombre, ARRAY(
        SELECT z.zona FROM zonas_institucionales z WHERE z.cluesimb = UPPER(TRIM(u.cluesimb))
        UNION SELECT UPPER(TRIM(a.alias_dash)) FROM public.unidad_medica_alias a
          WHERE a.unidad_medica_id = u.id AND UPPER(TRIM(a.alias_dash)) IN ('AZM','AZT','AZE')
        UNION SELECT UPPER(TRIM(a.alias_sas)) FROM public.unidad_medica_alias a
          WHERE a.unidad_medica_id = u.id AND UPPER(TRIM(a.alias_sas)) IN ('AZM','AZT','AZE')
      ) AS zonas
      FROM public.unidad_medica u
      WHERE EXISTS (SELECT 1 FROM public.v_unidad_medica_detalle v WHERE v.id = u.id AND UPPER(TRIM(v.tipo_unidad)) = 'ALMACENES')
      ORDER BY u.nombre, u.id
    `, undefined, 'almacenes', 2);

    const pendientes = zonas.filter(z => {
      const cands = almacenes.filter(a => a.zonas.includes(z));
      return cands.length !== 1 || cands[0].zonas.length !== 1;
    });
    if (pendientes.length) {
      throw new RangeError(`Revise la configuración del catálogo para ${pendientes.join(', ')}.`);
    }
    const almacenIds = zonas.map(z => almacenes.find(a => a.zonas.includes(z))!.id);

    const { rows: hospitales } = await consultaAbasto<Hospital2N>(client, `
      WITH base AS (
        SELECT um.id,
               UPPER(TRIM(um.cluesimb)) AS clues,
               NULLIF(UPPER(TRIM(um.cluessa)), '') AS cluessa,
               um.nombre,
               COUNT(*) OVER (PARTITION BY UPPER(TRIM(um.cluesimb))) = 1 AS unico
        FROM public.unidad_medica um
        WHERE NULLIF(UPPER(TRIM(um.cluesimb)), '') IS NOT NULL
      )
      SELECT b.id, b.clues, b.cluessa, b.nombre, b.unico,
             COALESCE(NULLIF(UPPER(TRIM(MAX(v.nombre_municipio))), ''), 'SIN MUNICIPIO') AS municipio,
             CASE
               WHEN b.clues = 'BCIMB000133' THEN 'MEXICALI'
               WHEN UPPER(TRIM(MAX(v.nombre_municipio))) IN ('TIJUANA','TECATE','PLAYAS DE ROSARITO') THEN 'TIJUANA'
               WHEN UPPER(TRIM(MAX(v.nombre_municipio))) IN ('MEXICALI','SAN FELIPE') THEN 'MEXICALI'
               WHEN UPPER(TRIM(MAX(v.nombre_municipio))) IN ('ENSENADA','SAN QUINTIN','SAN QUINTÍN') THEN 'ENSENADA'
               ELSE COALESCE(NULLIF(UPPER(TRIM(MAX(v.nombre_municipio))), ''), 'SIN JURISDICCION')
             END AS jurisdiccion
      FROM base b
      JOIN public.v_unidad_medica_detalle v ON v.id = b.id
      WHERE UPPER(TRIM(v.tipo_unidad)) = 'HOSPITALES'
         OR COALESCE(v.es_segundo_nivel, false) = true
         OR UPPER(TRIM(COALESCE(v.nivel_atencion, ''))) = 'SEGUNDO NIVEL'
      GROUP BY b.id, b.clues, b.cluessa, b.nombre, b.unico
    `, undefined, 'hospitales', 2);

    const hospIds = hospitales.map(h => h.id);
    const { rows: cabeceras } = await consultaAbasto<Cabecera2N>(client, `
      SELECT b.id::text, v.origen, UPPER(TRIM(u.cluesimb)) AS clues,
             COALESCE(b.periodo_texto, '') AS periodo,
             (b.created_at AT TIME ZONE 'America/Tijuana')::date::text AS fecha,
             COALESCE(b.tipo_pedido, 'Ordinario') AS tipo
      FROM public.solicitud_bitacora b
      INNER JOIN public.solicitud_segundo_nivel_contexto v ON v.solicitud_id = b.id
      INNER JOIN public.unidad_medica u ON u.id = v.unidad_medica_id
      WHERE v.origen = 'SOLICITUDES_V2'
        AND v.unidad_medica_id = ANY($1::int[])
        AND b.created_at >= ($2::date::timestamp AT TIME ZONE 'America/Tijuana')
        AND b.created_at < (($3::date + 1)::timestamp AT TIME ZONE 'America/Tijuana')
      ORDER BY b.created_at, b.id
    `, [hospIds, ventanaSolicitudes.desde, ventanaSolicitudes.hasta], 'solicitudesA', 2);
    registrarVolumen2N({ cabeceras: cabeceras.length });

    const { rows: detalles } = cabeceras.length ? await consultaAbasto<Detalle2N>(client, `
      WITH d AS (
        SELECT d.solicitud_id::text AS id,
               UPPER(TRIM(d.clave)) AS clave,
               SUM(d.cantidad)::float8 AS cantidad,
               BOOL_OR(d.cantidad IS NULL OR d.cantidad < 0) AS invalido
        FROM public.solicitud_bitacora_detalle d
        WHERE d.solicitud_id = ANY($1::uuid[])
        GROUP BY d.solicitud_id, UPPER(TRIM(d.clave))
      )
      SELECT d.id, d.clave, d.cantidad, d.invalido,
             COALESCE(i.descripcion, a.descripcion, '') AS descripcion,
             CASE
               WHEN SPLIT_PART(d.clave, '.', 1) = '010' THEN 'MEDICAMENTO'
               WHEN SPLIT_PART(d.clave, '.', 1) IN ('060', '070', '080', '160', '180', '200', '204', '254', '311', '531', '537') THEN 'MATERIAL DE CURACION'
               ELSE 'SIN CLASIFICAR'
             END AS "tipoInsumo"
      FROM d
      LEFT JOIN LATERAL (
        SELECT COALESCE(NULLIF(TRIM(descripcion), ''), NULLIF(TRIM(nombre), '')) AS descripcion
        FROM cnis.insumo WHERE UPPER(TRIM(clave)) = d.clave
        ORDER BY activo DESC, id DESC LIMIT 1
      ) i ON true
      LEFT JOIN LATERAL (
        SELECT NULLIF(REGEXP_REPLACE(TRIM(a.descripcion), '[[:space:]]+', ' ', 'g'), '') AS descripcion
        FROM public.articulos a
        WHERE i.descripcion IS NULL AND UPPER(TRIM(a.clave)) = d.clave
        ORDER BY a.id DESC LIMIT 1
      ) a ON true
    `, [cabeceras.map(c => c.id)], 'detalleCnis', 2) : { rows: [] as Detalle2N[] };
    registrarVolumen2N({ detallePorFolioClave: detalles.length });

    const { rows: salidasSas } = await consultaAbasto<SalidaSas2N>(client, `
      WITH alias_hosp AS (
        SELECT DISTINCT ON (UPPER(TRIM(a.alias_sas)))
               UPPER(TRIM(a.alias_sas)) AS alias,
               a.unidad_medica_id AS id
        FROM public.unidad_medica_alias a
        WHERE a.unidad_medica_id = ANY($1::int[])
          AND NULLIF(UPPER(TRIM(a.alias_sas)), '') IS NOT NULL
        ORDER BY UPPER(TRIM(a.alias_sas)), a.unidad_medica_id
      )
      SELECT s.fecha_entregado::text AS dia,
             s.unidad_origen_id AS origen,
             COALESCE(CASE WHEN s.unidad_destino_id = ANY($1::int[]) THEN s.unidad_destino_id END, ah.id) AS destino,
             UPPER(TRIM(s.clave_cnis)) AS clave,
             SUM(s.cantidad) FILTER (WHERE s.cantidad::text NOT IN ('NaN','Infinity','-Infinity'))::float8 AS cantidad,
             COUNT(*) FILTER (WHERE s.cantidad IS NULL OR s.cantidad::text IN ('NaN','Infinity','-Infinity'))::int AS invalidas,
             COALESCE(STRING_AGG(DISTINCT NULLIF(TRIM(s.descripcion), ''), E'\\n'), '') AS descripcion
      FROM public.salida s
      LEFT JOIN alias_hosp ah ON ah.alias = UPPER(TRIM(s.unidad_destino_texto))
      WHERE s.unidad_origen_id = ANY($2::int[])
        AND s.fecha_entregado >= $3::date
        AND s.fecha_entregado <= $4::date
      GROUP BY s.fecha_entregado, s.unidad_origen_id,
               COALESCE(CASE WHEN s.unidad_destino_id = ANY($1::int[]) THEN s.unidad_destino_id END, ah.id),
               UPPER(TRIM(s.clave_cnis))
    `, [hospIds, almacenIds, ventanaSalidas.desde, ventanaSalidas.hasta], 'salidasB', 2);
    registrarVolumen2N({ gruposSas: salidasSas.length });

    const { rows: recepcionesCita } = await consultaAbasto<RecepcionCita2N>(client, `
      WITH hosp AS (
        SELECT id, UPPER(TRIM(cluesimb)) AS cluesimb, NULLIF(UPPER(TRIM(cluessa)), '') AS cluessa
        FROM public.unidad_medica
        WHERE id = ANY($1::int[])
      ),
      match_cita AS (
        SELECT c.id AS cita_id,
               c.orden_de_suministro AS orden_suministro,
               UPPER(TRIM(COALESCE(c.clues_destino, ''))) AS clues_destino,
               UPPER(TRIM(COALESCE(c.clave_cnis, ''))) AS clave,
               c.pzas_recibidas_por_la_entidad::float8 AS pzas_recibidas,
               c.fecha_recepcion_max::text AS fecha_recepcion_max,
               c.estatus,
               c.recibido,
               COALESCE(NULLIF(TRIM(c.descripcion), ''), '') AS descripcion,
               COUNT(DISTINCT h.id)::int AS matches,
               MIN(h.id) AS destino
        FROM public.citas c
        LEFT JOIN hosp h
          ON UPPER(TRIM(COALESCE(c.clues_destino, ''))) IN (h.cluesimb, h.cluessa)
        WHERE c.fecha_recepcion_max IS NOT NULL
          AND c.fecha_recepcion_max >= $2::date
          AND c.fecha_recepcion_max <= $3::date
          AND COALESCE(c.pzas_recibidas_por_la_entidad, 0) > 0
          AND NULLIF(UPPER(TRIM(c.clave_cnis)), '') IS NOT NULL
        GROUP BY c.id, c.orden_de_suministro, c.clues_destino, c.clave_cnis,
                 c.pzas_recibidas_por_la_entidad, c.fecha_recepcion_max, c.estatus, c.recibido, c.descripcion
      )
      SELECT cita_id AS "citaId",
             orden_suministro AS "ordenSuministro",
             CASE WHEN matches = 1 THEN destino ELSE NULL END AS destino,
             clues_destino AS "cluesDestino",
             clave,
             pzas_recibidas AS "pzasRecibidas",
             fecha_recepcion_max AS "fechaRecepcionMax",
             estatus,
             recibido,
             descripcion,
             (matches = 1) AS "resolucionUnica"
      FROM match_cita
    `, [hospIds, ventanaSalidas.desde, ventanaSalidas.hasta], 'citasB', 2);
    registrarVolumen2N({ registrosCitas: recepcionesCita.length });

    const informe = procesarAbasto(() => conciliarSegundoNivel(
      input, corte, hospitales, almacenes, cabeceras, detalles, salidasSas, recepcionesCita
    ), 'procesamiento', 'conciliacion', 2);
    const clavesFaltantes = procesarAbasto(() => {
      const faltantes = informe.filas.filter(f => f.pendiente !== null && f.pendiente > 0 && !!f.clave);
      registrarVolumen2N({ faltantes: faltantes.length });
      return Array.from(new Set(faltantes.map(f => f.clave)));
    }, 'procesamiento', 'preparacion', 2);
    const relaciones = clavesFaltantes.length
      ? await medirHomologosSurtimiento(() => new HomologosService().batchForward(clavesFaltantes), 2)
      : [];
    informe.sustituciones = procesarAbasto(
      () => detectarSustituciones2N(informe, relaciones), 'procesamiento', 'sustituciones', 2,
    );
    registrarVolumen2N({
      filasConciliadas: informe.filas.length, filasSinSolicitud: informe.sinSolicitud.length,
      incidencias: informe.incidencias.length, relacionesHomologas: relaciones.length,
      propuestas: informe.sustituciones.length,
    });

    await consultaAbasto(client, 'COMMIT');
    return informe;
  } catch (error) {
    await consultaAbasto(client, 'ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
