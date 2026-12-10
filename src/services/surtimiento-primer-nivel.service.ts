import { conectarAbasto, consultaAbasto, medirHomologos1N, procesarAbasto, registrarVolumen1N } from '../helpers/abasto-perf';
import { pool } from '../db/pool';
import { Almacen, Cabecera, Centro, Consulta, Despacho, Detalle, Ventana } from '../models/solicitudes/primer-nivel/Surtimiento';
import { cabeceraElegible, conciliar, detectarSustituciones } from './surtimiento-calculo';
import HomologosService from './homologos.service';
import { cargarDesgloseProgramatico } from './surtimiento-programatico';

export async function analizar(input: Consulta) {
  const client = await conectarAbasto(pool);
  try {
    await consultaAbasto(client, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: [{ corte }] } = await consultaAbasto(client, "SELECT (now() AT TIME ZONE 'America/Tijuana')::date::text AS corte", undefined, 'corte');
    const { ventanaSolicitudes, ventanaSalidas, zonas } = input;
    if (ventanaSolicitudes.desde > ventanaSolicitudes.hasta || ventanaSalidas.desde > ventanaSalidas.hasta) {
      throw new RangeError('La fecha inicial no puede ser posterior a la fecha final.');
    }
    if (ventanaSolicitudes.hasta > corte || ventanaSalidas.hasta > corte) {
      throw new RangeError(`No se permiten fechas posteriores a la fecha de corte (${corte}).`);
    }
    const { rows: almacenes } = await consultaAbasto<Almacen>(client, `
      WITH zonas_institucionales(zona, cluesimb) AS (
        VALUES ('AZM','BCIMB001405'), ('AZT','BCIMB001335'), ('AZE','BCIMB001340')
      )
      SELECT u.id,u.nombre,ARRAY(SELECT z.zona FROM zonas_institucionales z
        WHERE z.cluesimb=upper(trim(u.cluesimb))
        UNION SELECT upper(trim(a.alias_dash))
        FROM public.unidad_medica_alias a WHERE a.unidad_medica_id=u.id
        AND upper(trim(a.alias_dash)) IN ('AZM','AZT','AZE')
        UNION SELECT upper(trim(a.alias_sas)) FROM public.unidad_medica_alias a
        WHERE a.unidad_medica_id=u.id AND upper(trim(a.alias_sas)) IN ('AZM','AZT','AZE')) zonas
      FROM public.unidad_medica u WHERE EXISTS (SELECT 1 FROM public.v_unidad_medica_detalle v
        WHERE v.id=u.id AND upper(trim(v.tipo_unidad))='ALMACENES') ORDER BY u.nombre,u.id`, undefined, 'almacenes');
    const pendientes = zonas.filter(zona => {
      const candidatos = almacenes.filter(a => a.zonas.includes(zona));
      return candidatos.length !== 1 || candidatos[0].zonas.length !== 1;
    });
    if (pendientes.length) {
      throw new RangeError('Revise la configuración del catálogo para ' + pendientes.join(', ')
        + '. Cada zona debe corresponder a un único almacén institucional.');
    }
    const ventanas: Ventana[] = zonas.map(zona => ({
      zona,
      desde: ventanaSalidas.desde,
      hasta: ventanaSalidas.hasta,
      almacenId: almacenes.find(a => a.zonas.includes(zona))!.id,
    }));
    const consulta: Consulta = { ventanaSolicitudes, ventanaSalidas, zonas, ventanas };
    const { rows: centros } = await consultaAbasto<Centro>(client, `
      WITH catalogo AS (SELECT id,nombre,activo,upper(trim(cluesimb)) clues,
        count(*) OVER (PARTITION BY upper(trim(cluesimb)))=1 unico FROM public.unidad_medica)
      SELECT u.id,u.clues,u.nombre,u.unico,max(v.nombre_municipio) municipio,
        CASE
          WHEN u.clues='BCIMB000133' THEN 'MEXICALI'
          WHEN upper(trim(max(v.nombre_municipio))) IN ('TIJUANA','TECATE','PLAYAS DE ROSARITO') THEN 'TIJUANA'
          WHEN upper(trim(max(v.nombre_municipio))) IN ('MEXICALI','SAN FELIPE') THEN 'MEXICALI'
          WHEN upper(trim(max(v.nombre_municipio))) IN ('ENSENADA','SAN QUINTIN','SAN QUINTÍN') THEN 'ENSENADA'
          ELSE upper(trim(max(v.nombre_municipio)))
        END jurisdiccion
      FROM catalogo u JOIN public.v_unidad_medica_detalle v ON v.id=u.id
      WHERE u.activo AND nullif(u.clues,'') IS NOT NULL AND upper(trim(v.tipo_unidad))='CENTRO DE SALUD'
      GROUP BY u.id,u.clues,u.nombre,u.unico`, undefined, 'centros');
    const { rows: cab } = await consultaAbasto<Cabecera>(client, `
      SELECT b.id::text,upper(trim(b.cluesimb)) clues,b.periodo_texto periodo,
        (b.created_at AT TIME ZONE 'America/Tijuana')::date::text fecha,b.tipo_pedido tipo,EXISTS(SELECT 1 FROM public.solicitud_primer_nivel_contexto c
        WHERE c.solicitud_id=b.id) contexto FROM public.solicitud_bitacora b
      WHERE upper(trim(b.cluesimb))=ANY($1::text[])
        AND b.created_at >= ($2::date::timestamp AT TIME ZONE 'America/Tijuana')
        AND b.created_at < (($3::date + 1)::timestamp AT TIME ZONE 'America/Tijuana')
      ORDER BY b.created_at,b.id`, [centros.map(c => c.clues), ventanaSolicitudes.desde, ventanaSolicitudes.hasta], 'solicitudesA');
    registrarVolumen1N({ cabeceras: cab.length });
    const { rows: detalle } = await consultaAbasto<Detalle>(client, `
      WITH d AS (SELECT solicitud_id::text id,upper(trim(clave)) clave,sum(cantidad)::float8 cantidad,
        bool_or(cantidad IS NULL OR cantidad<0) invalido
        FROM public.solicitud_bitacora_detalle WHERE solicitud_id=ANY($1::uuid[])
        GROUP BY solicitud_id,upper(trim(clave)))
      SELECT d.*,coalesce(i.descripcion,'') descripcion FROM d LEFT JOIN LATERAL
        (SELECT descripcion FROM cnis.insumo WHERE upper(trim(clave))=d.clave
        ORDER BY activo DESC,id DESC LIMIT 1) i ON true`,
      [procesarAbasto(() => cab.filter(c => cabeceraElegible(consulta, c)).map(c => c.id), 'procesamiento', 'preparacion')],
      'detalleCnis');
    registrarVolumen1N({ detallePorFolioClave: detalle.length });
    const almacenIds = ventanas.map(v => v.almacenId!);
    const { rows: salidas } = await consultaAbasto<Despacho>(client, `
      WITH diario AS (SELECT s.fecha_entregado dia,s.unidad_origen_id origen,s.unidad_destino_id destino,
        upper(trim(s.clave_cnis)) clave,
        sum(s.cantidad) FILTER (WHERE s.cantidad::text NOT IN ('NaN','Infinity','-Infinity'))::float8 cantidad,
        count(*) FILTER (WHERE s.cantidad IS NULL OR s.cantidad::text IN ('NaN','Infinity','-Infinity'))::int invalidas,
        string_agg(DISTINCT nullif(trim(s.descripcion),''),E'\\n') descripcion
        FROM public.salida s
        WHERE (s.unidad_origen_id=ANY($1::int[]) OR NOT EXISTS
            (SELECT 1 FROM public.unidad_medica u WHERE u.id=s.unidad_origen_id))
          AND ((s.fecha_entregado >= $2::date AND s.fecha_entregado <= $3::date)
            OR (s.fecha_entregado IS NULL AND s.unidad_origen_id=ANY($1::int[])))
        GROUP BY s.fecha_entregado,s.unidad_origen_id,s.unidad_destino_id,upper(trim(s.clave_cnis)))
      SELECT d.dia::text,o.id origen,d.destino,d.clave,d.cantidad,d.invalidas,d.descripcion,
        nullif(trim(u.cluesimb),'') IS NOT NULL identificado,
        EXISTS(SELECT 1 FROM public.v_unidad_medica_detalle v WHERE v.id=d.destino
          AND upper(trim(v.tipo_unidad))='CENTRO DE SALUD') centro
      FROM diario d LEFT JOIN public.unidad_medica u ON u.id=d.destino
      LEFT JOIN public.unidad_medica o ON o.id=d.origen`, [almacenIds, ventanaSalidas.desde, ventanaSalidas.hasta], 'salidasB');
    registrarVolumen1N({ gruposSas: salidas.length });
    const informe = procesarAbasto(
      () => conciliar(consulta, corte, centros, almacenes, cab, detalle, salidas), 'procesamiento', 'conciliacion',
    );
    informe.desgloseProgramatico = await cargarDesgloseProgramatico(
      client, informe.filas, cab.filter(c => cabeceraElegible(consulta, c)), detalle,
    );
    const clavesFaltantes = procesarAbasto(() => Array.from(new Set(informe.filas
      .filter(f => f.pendiente !== null && f.pendiente > 0 && !!f.clave).map(f => f.clave))), 'procesamiento', 'preparacion');
    const relaciones = clavesFaltantes.length
      ? await medirHomologos1N(() => new HomologosService().batchForward(clavesFaltantes))
      : [];
    informe.sustituciones = procesarAbasto(
      () => detectarSustituciones(informe, relaciones), 'procesamiento', 'sustituciones',
    );
    registrarVolumen1N({
      filasConciliadas: informe.filas.length, filasSinSolicitud: informe.sinSolicitud.length,
      incidencias: informe.incidencias.length, candidatosHomologos: relaciones.length,
      propuestas: informe.sustituciones.length, filasProgramaticas: informe.desgloseProgramatico.length,
    });
    await consultaAbasto(client, 'COMMIT');
    return informe;
  } catch (error) { await consultaAbasto(client, 'ROLLBACK'); throw error; } finally { client.release(); }
}
