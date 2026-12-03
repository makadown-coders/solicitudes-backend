import { pool } from '../db/pool';
import { parseIntSafe } from '../helpers/helper';
import { validarRangoFechasMatriz } from './concentrado-primer-nivel.service';
import {
  AlmacenReferencia2N,
  ConcentradoSegundoNivelV2Input,
  ConcentradoSegundoNivelV2Response,
  ConcentradoSegundoNivelV2Row,
  MatrizDistribucionSegundoNivelResponse,
  MatrizDistribucionSegundoNivelRow,
} from '../models/solicitudes/segundo-nivel/ConcentradoSegundoNivelV2';

const ZONA_HORARIA = 'America/Tijuana' as const;
const FECHA_ISO_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

function texto(value: unknown, max = 200): string {
  return String(value ?? '').trim().slice(0, max);
}

function obtenerHoyTijuana(ahora: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_HORARIA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ahora);
}

function parseFechaIso(iso: string): { utcMs: number } | null {
  const m = FECHA_ISO_REGEX.exec(iso);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const utcMs = Date.UTC(y, mo - 1, d);
  const check = new Date(utcMs);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return { utcMs };
}

function sumarDiasIso(iso: string, dias: number): string {
  const parsed = parseFechaIso(iso);
  if (!parsed) return iso;
  return new Date(parsed.utcMs + dias * 86400000).toISOString().slice(0, 10);
}

export function validarRangoFechasConcentrado2N(
  desdeInput: unknown,
  hastaInput: unknown,
  hoyInput?: string
): { desde: string; hasta: string; dias: number; zonaHoraria: typeof ZONA_HORARIA } {
  const hoy = hoyInput ?? obtenerHoyTijuana();
  const desdeRaw = texto(desdeInput, 20);
  const hastaRaw = texto(hastaInput, 20);
  const hasta = hastaRaw || hoy;
  const desde = desdeRaw || sumarDiasIso(hasta, -29);
  const pDesde = parseFechaIso(desde);
  const pHasta = parseFechaIso(hasta);
  if (!pDesde || !pHasta) {
    throw new RangeError('Debes indicar fechas válidas en formato YYYY-MM-DD para desde y hasta.');
  }
  if (desde > hasta) {
    throw new RangeError('La fecha inicial no puede ser posterior a la fecha final.');
  }
  if (hasta > hoy) {
    throw new RangeError(`No se permiten fechas posteriores a hoy (${hoy}) en ${ZONA_HORARIA}.`);
  }
  const dias = Math.round((pHasta.utcMs - pDesde.utcMs) / 86400000) + 1;
  return { desde, hasta, dias, zonaHoraria: ZONA_HORARIA };
}

export type RegistroDetalleV2Mock = {
  origen: string;
  solicitudId: string;
  fecha: string;
  jurisdiccion: string;
  municipio: string;
  unidad: string;
  cluesimb: string;
  clave: string;
  descripcion: string | null;
  presentacion: string | null;
  tipoInsumo: string | null;
  cantidad: number;
};

export function consolidarRegistrosV2(
  registros: RegistroDetalleV2Mock[],
  filtros: {
    desde: string;
    hasta: string;
    jurisdiccion?: string;
    municipio?: string;
    clues?: string;
    search?: string;
    clave?: string;
    tipoInsumo?: string;
    page?: number;
    pageSize?: number;
  }
): ConcentradoSegundoNivelV2Response {
  const jurF = texto(filtros.jurisdiccion, 60).toUpperCase();
  const munF = texto(filtros.municipio, 80).toUpperCase();
  const cluesF = texto(filtros.clues, 30).toUpperCase();
  const searchF = texto(filtros.search, 120).toUpperCase();
  const claveF = texto(filtros.clave, 40).toUpperCase();
  const tipoF = texto(filtros.tipoInsumo, 40).toUpperCase();

  const enVentana = registros.filter(r =>
    r.origen === 'SOLICITUDES_V2'
    && r.fecha >= filtros.desde
    && r.fecha <= filtros.hasta
  );

  const jurisdicciones = [...new Set(enVentana.map(r => r.jurisdiccion || 'SIN JURISDICCION'))].sort();
  const municipios = [...new Set(enVentana.map(r => r.municipio || 'SIN MUNICIPIO'))].sort();
  const tiposInsumo = [...new Set(enVentana.map(r => (r.tipoInsumo || 'SIN CLASIFICAR').toUpperCase()))].sort();

  const filtrados = enVentana.filter(r => {
    const jur = (r.jurisdiccion || 'SIN JURISDICCION').toUpperCase();
    const mun = (r.municipio || 'SIN MUNICIPIO').toUpperCase();
    const clues = r.cluesimb.trim().toUpperCase();
    const clave = r.clave.trim().toUpperCase();
    const tipo = (r.tipoInsumo || 'SIN CLASIFICAR').trim().toUpperCase();
    if (jurF && jur !== jurF) return false;
    if (munF && mun !== munF) return false;
    if (cluesF && clues !== cluesF) return false;
    if (claveF && !clave.includes(claveF)) return false;
    if (tipoF && tipo !== tipoF) return false;
    if (searchF) {
      const textoFila = `${r.unidad} ${clues} ${clave} ${r.descripcion ?? ''} ${r.presentacion ?? ''}`.toUpperCase();
      if (!textoFila.includes(searchF)) return false;
    }
    return true;
  });

  const hospitalesSet = new Set<string>();
  const solicitudesSet = new Set<string>();
  const clavesSet = new Set<string>();
  let totalPiezas = 0;

  const mapa = new Map<string, {
    row: ConcentradoSegundoNivelV2Row;
    folios: Set<string>;
  }>();

  for (const r of filtrados) {
    const clues = r.cluesimb.trim().toUpperCase();
    const clave = r.clave.trim().toUpperCase();
    const tipo = (r.tipoInsumo || 'SIN CLASIFICAR').trim().toUpperCase();
    hospitalesSet.add(clues);
    solicitudesSet.add(r.solicitudId);
    clavesSet.add(clave);
    totalPiezas += r.cantidad;

    const key = `${clues}|${clave}`;
    const actual = mapa.get(key);
    if (!actual) {
      mapa.set(key, {
        folios: new Set([r.solicitudId]),
        row: {
          jurisdiccion: r.jurisdiccion || 'SIN JURISDICCION',
          municipio: r.municipio || 'SIN MUNICIPIO',
          unidad: r.unidad,
          cluesimb: clues,
          clave,
          descripcion: r.descripcion,
          presentacion: r.presentacion,
          tipoInsumo: tipo,
          solicitudes: 1,
          piezas: r.cantidad,
          primeraSolicitud: r.fecha,
          ultimaSolicitud: r.fecha,
        },
      });
    } else {
      actual.folios.add(r.solicitudId);
      actual.row.solicitudes = actual.folios.size;
      actual.row.piezas += r.cantidad;
      if (r.fecha < actual.row.primeraSolicitud) actual.row.primeraSolicitud = r.fecha;
      if (r.fecha > actual.row.ultimaSolicitud) actual.row.ultimaSolicitud = r.fecha;
    }
  }

  const ordenadas = [...mapa.values()]
    .map(v => v.row)
    .sort((a, b) =>
      a.jurisdiccion.localeCompare(b.jurisdiccion, 'es')
      || a.municipio.localeCompare(b.municipio, 'es')
      || a.unidad.localeCompare(b.unidad, 'es')
      || a.cluesimb.localeCompare(b.cluesimb)
      || a.clave.localeCompare(b.clave)
    );

  const pageSize = Math.max(1, filtros.pageSize ?? 10);
  const page = Math.max(1, filtros.page ?? 1);
  const offset = (page - 1) * pageSize;
  const rango = validarRangoFechasConcentrado2N(filtros.desde, filtros.hasta, filtros.hasta);

  return {
    mode: 'concentrado-segundo-nivel-v2',
    window: rango,
    page,
    pageSize,
    total: ordenadas.length,
    resumen: {
      hospitales: hospitalesSet.size,
      solicitudes: solicitudesSet.size,
      clavesDistintas: clavesSet.size,
      piezas: totalPiezas,
    },
    filtrosDisponibles: { jurisdicciones, municipios, tiposInsumo },
    data: ordenadas.slice(offset, offset + pageSize),
  };
}

export function resolverAlmacenReferencia(jurisdiccion: string): AlmacenReferencia2N {
  const j = texto(jurisdiccion, 60).toUpperCase();
  if (j === 'MEXICALI') return 'AZM';
  if (j === 'TIJUANA') return 'AZT';
  if (j === 'ENSENADA') return 'AZE';
  return null;
}

export type ExistenciaAlmacen2N = {
  clave: string;
  existenciaAzm: number | null;
  existenciaAzt: number | null;
  existenciaAze: number | null;
};

export type HomologoCandidato2N = {
  clave: string;
  candidato: string;
  factor: number;
};

function existenciaDeAlmacen(ex: ExistenciaAlmacen2N | undefined, almacen: AlmacenReferencia2N): number | null {
  if (!ex || !almacen) return null;
  if (almacen === 'AZM') return ex.existenciaAzm;
  if (almacen === 'AZT') return ex.existenciaAzt;
  return ex.existenciaAze;
}

/**
 * Reutiliza la estrategia proporcional por residuo mayor (Hamilton) de Primer Nivel
 * para repartir la existencia del almacén de referencia entre hospitales que solicitan
 * la misma clave, evitando sobreasignar la existencia disponible.
 */
export function calcularMatrizHospitalaria(
  demandas: Array<{
    jurisdiccion: string;
    municipio: string;
    unidad: string;
    cluesimb: string;
    clave: string;
    descripcion: string | null;
    presentacion: string | null;
    tipoInsumo: string;
    solicitudes: number;
    piezas: number;
  }>,
  existencias: ExistenciaAlmacen2N[],
  homologos: HomologoCandidato2N[]
): MatrizDistribucionSegundoNivelRow[] {
  const exPorClave = new Map(existencias.map(e => [e.clave.trim().toUpperCase(), e]));
  const homPorClave = new Map<string, HomologoCandidato2N[]>();
  for (const h of homologos) {
    if (!(h.factor > 0)) continue;
    const k = h.clave.trim().toUpperCase();
    const list = homPorClave.get(k) ?? [];
    list.push({ clave: k, candidato: h.candidato.trim().toUpperCase(), factor: h.factor });
    homPorClave.set(k, list);
  }

  const ordenadas = [...demandas].sort((a, b) =>
    a.jurisdiccion.localeCompare(b.jurisdiccion, 'es')
    || a.municipio.localeCompare(b.municipio, 'es')
    || a.unidad.localeCompare(b.unidad, 'es')
    || a.cluesimb.localeCompare(b.cluesimb)
    || a.clave.localeCompare(b.clave)
  );

  // Agrupar por (almacenReferencia, clave) para reparto sin sobreasignación
  const grupos = new Map<string, Array<{ idx: number; piezas: number }>>();
  ordenadas.forEach((d, idx) => {
    const almacen = resolverAlmacenReferencia(d.jurisdiccion);
    if (!almacen) return;
    const gKey = `${almacen}|${d.clave}`;
    const arr = grupos.get(gKey) ?? [];
    arr.push({ idx, piezas: d.piezas });
    grupos.set(gKey, arr);
  });

  const asignacionPorIdx = new Map<number, number>();
  for (const [gKey, items] of grupos.entries()) {
    const [almacen, clave] = gKey.split('|') as [Exclude<AlmacenReferencia2N, null>, string];
    const disp = existenciaDeAlmacen(exPorClave.get(clave), almacen);
    if (disp === null) continue;
    const disponible = Math.max(0, Math.floor(disp));
    const demandaTotal = items.reduce((s, it) => s + it.piezas, 0);
    const aRepartir = Math.min(disponible, demandaTotal);
    if (aRepartir <= 0) {
      for (const it of items) asignacionPorIdx.set(it.idx, 0);
      continue;
    }
    const base = items.map((it, orden) => {
      const exacta = (aRepartir * it.piezas) / demandaTotal;
      const piso = Math.min(it.piezas, Math.floor(exacta));
      return { idx: it.idx, piezas: it.piezas, asignada: piso, residuo: exacta - piso, orden };
    });
    let restante = aRepartir - base.reduce((s, b) => s + b.asignada, 0);
    const prioridad = [...base].sort((a, b) => (b.residuo - a.residuo) || (a.orden - b.orden));
    for (const b of prioridad) {
      if (restante <= 0) break;
      if (b.asignada < b.piezas) { b.asignada++; restante--; }
    }
    for (const b of base) asignacionPorIdx.set(b.idx, b.asignada);
  }

  return ordenadas.map((d, idx) => {
    const almacen = resolverAlmacenReferencia(d.jurisdiccion);
    const disp = existenciaDeAlmacen(exPorClave.get(d.clave), almacen);
    const dist = almacen && disp !== null ? (asignacionPorIdx.get(idx) ?? 0) : null;
    const faltante = dist !== null ? Math.max(0, d.piezas - dist) : null;
    const cobertura = dist !== null && d.piezas > 0 ? Math.min(100, (100 * dist) / d.piezas) : null;

    // Homólogo informativo (sin modificar clave solicitada ni asignar existencias)
    let homologoInformativo: MatrizDistribucionSegundoNivelRow['homologoInformativo'] = null;
    if (almacen && (faltante === null || faltante > 0)) {
      const cands = (homPorClave.get(d.clave) ?? [])
        .map(h => ({ ...h, ex: existenciaDeAlmacen(exPorClave.get(h.candidato), almacen) }))
        .filter(h => h.ex !== null && h.ex > 0)
        .sort((a, b) => ((b.ex! / b.factor) - (a.ex! / a.factor)) || a.candidato.localeCompare(b.candidato));
      if (cands.length) {
        homologoInformativo = { clave: cands[0].candidato, factor: cands[0].factor, existenciaReferencia: cands[0].ex };
      }
    }

    const notas: string[] = [];
    if (!almacen) {
      notas.push('Pendiente de clasificación: hospital sin almacén de referencia asignado.');
    } else if (disp === null) {
      notas.push(`Sin datos de existencia en ${almacen} para esta clave.`);
    } else if (disp === 0) {
      notas.push(`Existencia cero en ${almacen}.`);
    } else if (faltante === 0) {
      notas.push(`Distribución potencial cubierta con existencia actual de ${almacen}.`);
    } else {
      notas.push(`Distribución potencial parcial desde ${almacen}; faltante estimado de ${faltante}.`);
    }
    if (homologoInformativo) {
      notas.push(`Alternativa homologada informativa: ${homologoInformativo.clave} (factor ${homologoInformativo.factor}, existencia en ${almacen}: ${homologoInformativo.existenciaReferencia}). Validar antes de surtir.`);
    }

    return {
      ...d,
      almacenReferencia: almacen,
      existenciaDisponible: disp,
      distribucionPotencial: dist,
      faltanteEstimado: faltante,
      coberturaPotencial: cobertura,
      homologoInformativo,
      observaciones: notas.join(' '),
    };
  });
}

export default class ConcentradoSegundoNivelV2Service {
  async matrizDistribucion(input: { desde?: unknown; hasta?: unknown }): Promise<MatrizDistribucionSegundoNivelResponse> {
    const rango = validarRangoFechasMatriz(input?.desde, input?.hasta);

    const [demandasRes, existenciasRes] = await Promise.all([
      pool.query(`
        WITH unidades_catalogo AS (
          SELECT DISTINCT ON (um.id)
                 um.id,
                 UPPER(TRIM(um.cluesimb)) AS cluesimb,
                 um.nombre AS unidad,
                 COALESCE(NULLIF(UPPER(TRIM(vumd.nombre_municipio)), ''), 'SIN MUNICIPIO') AS municipio,
                 CASE
                   WHEN UPPER(TRIM(um.cluesimb)) = 'BCIMB000133' THEN 'MEXICALI'
                   WHEN UPPER(TRIM(vumd.nombre_municipio)) IN ('TIJUANA', 'TECATE', 'PLAYAS DE ROSARITO') THEN 'TIJUANA'
                   WHEN UPPER(TRIM(vumd.nombre_municipio)) IN ('MEXICALI', 'SAN FELIPE') THEN 'MEXICALI'
                   WHEN UPPER(TRIM(vumd.nombre_municipio)) IN ('ENSENADA', 'SAN QUINTIN', 'SAN QUINTÍN') THEN 'ENSENADA'
                   ELSE COALESCE(NULLIF(UPPER(TRIM(vumd.nombre_municipio)), ''), 'SIN JURISDICCION')
                 END AS jurisdiccion
          FROM public.unidad_medica um
          LEFT JOIN public.v_unidad_medica_detalle vumd ON vumd.id = um.id
          WHERE NULLIF(UPPER(TRIM(um.cluesimb)), '') IS NOT NULL
          ORDER BY um.id
        ),
        solicitudes_v2 AS (
          SELECT b.id AS solicitud_id, u.cluesimb, u.unidad, u.municipio, u.jurisdiccion
          FROM public.solicitud_bitacora b
          INNER JOIN public.solicitud_segundo_nivel_contexto v ON v.solicitud_id = b.id
          INNER JOIN unidades_catalogo u ON u.id = v.unidad_medica_id
          WHERE v.origen = 'SOLICITUDES_V2'
            AND b.created_at >= ($1::date::timestamp AT TIME ZONE 'America/Tijuana')
            AND b.created_at < (($2::date + 1)::timestamp AT TIME ZONE 'America/Tijuana')
        ),
        detalle_contexto AS (
          SELECT detalle_id, MAX(NULLIF(UPPER(TRIM(clasificacion_insumo)), '')) AS clasificacion_insumo
          FROM public.solicitud_segundo_nivel_detalle_contexto
          GROUP BY detalle_id
        ),
        insumos_cnis AS (
          SELECT DISTINCT ON (UPPER(TRIM(i.clave)))
                 UPPER(TRIM(i.clave)) AS clave,
                 COALESCE(NULLIF(REGEXP_REPLACE(TRIM(i.descripcion), '[[:space:]]+', ' ', 'g'), ''),
                          NULLIF(REGEXP_REPLACE(TRIM(i.nombre), '[[:space:]]+', ' ', 'g'), '')) AS descripcion,
                 NULLIF(UPPER(TRIM(i.categoria)), '') AS categoria
          FROM cnis.insumo i
          WHERE NULLIF(UPPER(TRIM(i.clave)), '') IS NOT NULL
          ORDER BY UPPER(TRIM(i.clave)), i.activo DESC, i.id DESC
        ),
        articulos_cat AS (
          SELECT DISTINCT ON (UPPER(TRIM(a.clave)))
                 UPPER(TRIM(a.clave)) AS clave,
                 NULLIF(REGEXP_REPLACE(TRIM(a.descripcion), '[[:space:]]+', ' ', 'g'), '') AS descripcion,
                 NULLIF(REGEXP_REPLACE(TRIM(a.presentacion), '[[:space:]]+', ' ', 'g'), '') AS presentacion
          FROM public.articulos a
          WHERE NULLIF(UPPER(TRIM(a.clave)), '') IS NOT NULL
          ORDER BY UPPER(TRIM(a.clave)), a.id DESC
        )
        SELECT s.jurisdiccion,
               s.municipio,
               s.unidad,
               s.cluesimb,
               UPPER(TRIM(d.clave)) AS clave,
               MAX(COALESCE(i.descripcion, a.descripcion)) AS descripcion,
               MAX(a.presentacion) AS presentacion,
               MAX(COALESCE(
                 dc.clasificacion_insumo,
                 CASE
                   WHEN SPLIT_PART(UPPER(TRIM(d.clave)), '.', 1) = '010' THEN 'MEDICAMENTO'
                   WHEN SPLIT_PART(UPPER(TRIM(d.clave)), '.', 1) IN ('060', '070', '080', '160', '180', '200', '204', '254', '311', '531', '537') THEN 'MATERIAL DE CURACION'
                   WHEN COALESCE(i.categoria, '') LIKE '%MEDICAMENTO%' THEN 'MEDICAMENTO'
                   WHEN COALESCE(i.categoria, '') LIKE '%MATERIAL%CURACI%' THEN 'MATERIAL DE CURACION'
                   ELSE 'SIN CLASIFICAR'
                 END
               )) AS tipo_insumo,
               COUNT(DISTINCT s.solicitud_id)::int AS solicitudes,
               COALESCE(SUM(d.cantidad), 0)::float8 AS piezas
        FROM solicitudes_v2 s
        INNER JOIN public.solicitud_bitacora_detalle d ON d.solicitud_id = s.solicitud_id
        LEFT JOIN detalle_contexto dc ON dc.detalle_id = d.id
        LEFT JOIN insumos_cnis i ON i.clave = UPPER(TRIM(d.clave))
        LEFT JOIN articulos_cat a ON a.clave = UPPER(TRIM(d.clave))
        WHERE NULLIF(UPPER(TRIM(d.clave)), '') IS NOT NULL
          AND d.cantidad IS NOT NULL
          AND d.cantidad > 0
        GROUP BY s.jurisdiccion, s.municipio, s.unidad, s.cluesimb, UPPER(TRIM(d.clave))
        ORDER BY s.jurisdiccion, s.municipio, s.unidad, s.cluesimb, UPPER(TRIM(d.clave))
      `, [rango.desde, rango.hasta]),
      pool.query(`
        SELECT UPPER(TRIM(t.clave_cnis)) AS clave,
               CASE WHEN COUNT(*) FILTER (WHERE UPPER(CONCAT_WS(' ', vumd.nombre_de_unidad, vumd.nombre_municipio, vumd.alias_sas, vumd.cluesimb)) SIMILAR TO '%(MEXICALI|AZM)%') > 0
                    THEN COALESCE(SUM(t.existencia) FILTER (WHERE UPPER(CONCAT_WS(' ', vumd.nombre_de_unidad, vumd.nombre_municipio, vumd.alias_sas, vumd.cluesimb)) SIMILAR TO '%(MEXICALI|AZM)%'), 0)::float8
                    ELSE NULL END AS existencia_azm,
               CASE WHEN COUNT(*) FILTER (WHERE UPPER(CONCAT_WS(' ', vumd.nombre_de_unidad, vumd.nombre_municipio, vumd.alias_sas, vumd.cluesimb)) SIMILAR TO '%(TIJUANA|AZT)%') > 0
                    THEN COALESCE(SUM(t.existencia) FILTER (WHERE UPPER(CONCAT_WS(' ', vumd.nombre_de_unidad, vumd.nombre_municipio, vumd.alias_sas, vumd.cluesimb)) SIMILAR TO '%(TIJUANA|AZT)%'), 0)::float8
                    ELSE NULL END AS existencia_azt,
               CASE WHEN COUNT(*) FILTER (WHERE UPPER(CONCAT_WS(' ', vumd.nombre_de_unidad, vumd.nombre_municipio, vumd.alias_sas, vumd.cluesimb)) SIMILAR TO '%(ENSENADA|AZE)%') > 0
                    THEN COALESCE(SUM(t.existencia) FILTER (WHERE UPPER(CONCAT_WS(' ', vumd.nombre_de_unidad, vumd.nombre_municipio, vumd.alias_sas, vumd.cluesimb)) SIMILAR TO '%(ENSENADA|AZE)%'), 0)::float8
                    ELSE NULL END AS existencia_aze,
               MAX(t.cargado_en) AS snapshot_existencias
        FROM public.tmp_existencias t
        JOIN public.v_unidad_medica_detalle vumd ON UPPER(TRIM(vumd.cluesimb)) = UPPER(TRIM(t.cluesimb))
        WHERE vumd.tipo_unidad = 'ALMACENES'
          AND NULLIF(UPPER(TRIM(t.clave_cnis)), '') IS NOT NULL
        GROUP BY UPPER(TRIM(t.clave_cnis))
      `),
    ]);

    const demandas = demandasRes.rows.map((r: any) => ({
      jurisdiccion: String(r.jurisdiccion ?? 'SIN JURISDICCION'),
      municipio: String(r.municipio ?? 'SIN MUNICIPIO'),
      unidad: String(r.unidad ?? ''),
      cluesimb: String(r.cluesimb ?? ''),
      clave: String(r.clave ?? ''),
      descripcion: r.descripcion ?? null,
      presentacion: r.presentacion ?? null,
      tipoInsumo: String(r.tipo_insumo ?? 'SIN CLASIFICAR'),
      solicitudes: Number(r.solicitudes ?? 0),
      piezas: Number(r.piezas ?? 0),
    }));

    const claves = [...new Set(demandas.map(d => d.clave))];
    const homologosRes = claves.length ? await pool.query(`
      SELECT UPPER(TRIM(h.clave)) AS clave, UPPER(TRIM(h.sustituto)) AS candidato, h.factor::float8 AS factor
      FROM public.homologos h
      WHERE UPPER(TRIM(h.clave)) = ANY($1::text[])
        AND NULLIF(UPPER(TRIM(h.sustituto)), '') IS NOT NULL
        AND h.factor::numeric > 0
      UNION
      SELECT UPPER(TRIM(h.sustituto)) AS clave, UPPER(TRIM(h.clave)) AS candidato, (1 / NULLIF(h.factor::numeric, 0))::float8 AS factor
      FROM public.homologos h
      WHERE UPPER(TRIM(h.sustituto)) = ANY($1::text[])
        AND NULLIF(UPPER(TRIM(h.clave)), '') IS NOT NULL
        AND h.factor::numeric > 0
    `, [claves]) : { rows: [] as any[] };

    const existencias: ExistenciaAlmacen2N[] = existenciasRes.rows.map((r: any) => ({
      clave: String(r.clave),
      existenciaAzm: r.existencia_azm === null ? null : Number(r.existencia_azm),
      existenciaAzt: r.existencia_azt === null ? null : Number(r.existencia_azt),
      existenciaAze: r.existencia_aze === null ? null : Number(r.existencia_aze),
    }));

    const snapshotMax = existenciasRes.rows.reduce<Date | null>((max, r: any) => {
      const actual = r.snapshot_existencias ? new Date(r.snapshot_existencias) : null;
      return actual && (!max || actual > max) ? actual : max;
    }, null);

    const filas = calcularMatrizHospitalaria(demandas, existencias, homologosRes.rows);
    return {
      mode: 'matriz-distribucion-segundo-nivel-v2',
      window: rango,
      generadoEn: new Date().toISOString(),
      snapshotExistencias: snapshotMax ? snapshotMax.toISOString().slice(0, 10) : null,
      filas,
    };
  }

  async consultar(input: ConcentradoSegundoNivelV2Input): Promise<ConcentradoSegundoNivelV2Response> {
    const rango = validarRangoFechasConcentrado2N(input.desde, input.hasta);
    const page = Math.max(1, parseIntSafe(input.page, 1));
    const pageSize = Math.min(input.export ? 50000 : 100, Math.max(1, parseIntSafe(input.pageSize, 10)));
    const offset = (page - 1) * pageSize;

    const jurisdiccion = texto(input.jurisdiccion, 60).toUpperCase();
    const municipio = texto(input.municipio, 80).toUpperCase();
    const clues = texto(input.clues, 30).toUpperCase();
    const search = texto(input.search, 120).toUpperCase();
    const clave = texto(input.clave, 40).toUpperCase();
    const tipoInsumo = texto(input.tipoInsumo, 40).toUpperCase();

    const { rows } = await pool.query(`
      WITH unidades_catalogo AS (
        SELECT DISTINCT ON (um.id)
               um.id,
               UPPER(TRIM(um.cluesimb)) AS cluesimb,
               um.nombre AS unidad,
               COALESCE(NULLIF(UPPER(TRIM(vumd.nombre_municipio)), ''), 'SIN MUNICIPIO') AS municipio,
               CASE
                 WHEN UPPER(TRIM(um.cluesimb)) = 'BCIMB000133' THEN 'MEXICALI'
                 WHEN UPPER(TRIM(vumd.nombre_municipio)) IN ('TIJUANA', 'TECATE', 'PLAYAS DE ROSARITO') THEN 'TIJUANA'
                 WHEN UPPER(TRIM(vumd.nombre_municipio)) IN ('MEXICALI', 'SAN FELIPE') THEN 'MEXICALI'
                 WHEN UPPER(TRIM(vumd.nombre_municipio)) IN ('ENSENADA', 'SAN QUINTIN', 'SAN QUINTÍN') THEN 'ENSENADA'
                 ELSE COALESCE(NULLIF(UPPER(TRIM(vumd.nombre_municipio)), ''), 'SIN JURISDICCION')
               END AS jurisdiccion
        FROM public.unidad_medica um
        LEFT JOIN public.v_unidad_medica_detalle vumd ON vumd.id = um.id
        WHERE NULLIF(UPPER(TRIM(um.cluesimb)), '') IS NOT NULL
        ORDER BY um.id
      ),
      solicitudes_v2 AS (
        SELECT b.id AS solicitud_id,
               (b.created_at AT TIME ZONE 'America/Tijuana')::date::text AS fecha,
               u.cluesimb,
               u.unidad,
               u.municipio,
               u.jurisdiccion
        FROM public.solicitud_bitacora b
        INNER JOIN public.solicitud_segundo_nivel_contexto v ON v.solicitud_id = b.id
        INNER JOIN unidades_catalogo u ON u.id = v.unidad_medica_id
        WHERE v.origen = 'SOLICITUDES_V2'
          AND b.created_at >= ($1::date::timestamp AT TIME ZONE 'America/Tijuana')
          AND b.created_at < (($2::date + 1)::timestamp AT TIME ZONE 'America/Tijuana')
      ),
      detalle_contexto AS (
        SELECT detalle_id,
               MAX(NULLIF(UPPER(TRIM(clasificacion_insumo)), '')) AS clasificacion_insumo
        FROM public.solicitud_segundo_nivel_detalle_contexto
        GROUP BY detalle_id
      ),
      insumos_cnis AS (
        SELECT DISTINCT ON (UPPER(TRIM(i.clave)))
               UPPER(TRIM(i.clave)) AS clave,
               COALESCE(NULLIF(REGEXP_REPLACE(TRIM(i.descripcion), '[[:space:]]+', ' ', 'g'), ''),
                        NULLIF(REGEXP_REPLACE(TRIM(i.nombre), '[[:space:]]+', ' ', 'g'), '')) AS descripcion,
               NULLIF(UPPER(TRIM(i.categoria)), '') AS categoria
        FROM cnis.insumo i
        WHERE NULLIF(UPPER(TRIM(i.clave)), '') IS NOT NULL
        ORDER BY UPPER(TRIM(i.clave)), i.activo DESC, i.id DESC
      ),
      articulos_cat AS (
        SELECT DISTINCT ON (UPPER(TRIM(a.clave)))
               UPPER(TRIM(a.clave)) AS clave,
               NULLIF(REGEXP_REPLACE(TRIM(a.descripcion), '[[:space:]]+', ' ', 'g'), '') AS descripcion,
               NULLIF(REGEXP_REPLACE(TRIM(a.presentacion), '[[:space:]]+', ' ', 'g'), '') AS presentacion
        FROM public.articulos a
        WHERE NULLIF(UPPER(TRIM(a.clave)), '') IS NOT NULL
        ORDER BY UPPER(TRIM(a.clave)), a.id DESC
      ),
      base AS (
        SELECT s.solicitud_id,
               s.fecha,
               s.jurisdiccion,
               s.municipio,
               s.unidad,
               s.cluesimb,
               UPPER(TRIM(d.clave)) AS clave,
               COALESCE(i.descripcion, a.descripcion) AS descripcion,
               a.presentacion,
               COALESCE(
                 dc.clasificacion_insumo,
                 CASE
                   WHEN SPLIT_PART(UPPER(TRIM(d.clave)), '.', 1) = '010' THEN 'MEDICAMENTO'
                   WHEN SPLIT_PART(UPPER(TRIM(d.clave)), '.', 1) IN ('060', '070', '080', '160', '180', '200', '204', '254', '311', '531', '537') THEN 'MATERIAL DE CURACION'
                   WHEN COALESCE(i.categoria, '') LIKE '%MEDICAMENTO%' THEN 'MEDICAMENTO'
                   WHEN COALESCE(i.categoria, '') LIKE '%MATERIAL%CURACI%' THEN 'MATERIAL DE CURACION'
                   ELSE 'SIN CLASIFICAR'
                 END
               ) AS tipo_insumo,
               d.cantidad::numeric AS cantidad
        FROM solicitudes_v2 s
        INNER JOIN public.solicitud_bitacora_detalle d ON d.solicitud_id = s.solicitud_id
        LEFT JOIN detalle_contexto dc ON dc.detalle_id = d.id
        LEFT JOIN insumos_cnis i ON i.clave = UPPER(TRIM(d.clave))
        LEFT JOIN articulos_cat a ON a.clave = UPPER(TRIM(d.clave))
        WHERE NULLIF(UPPER(TRIM(d.clave)), '') IS NOT NULL
          AND d.cantidad IS NOT NULL
          AND d.cantidad > 0
      ),
      disponibles AS (
        SELECT COALESCE(ARRAY_AGG(DISTINCT jurisdiccion ORDER BY jurisdiccion), '{}') AS jurisdicciones,
               COALESCE(ARRAY_AGG(DISTINCT municipio ORDER BY municipio), '{}') AS municipios,
               COALESCE(ARRAY_AGG(DISTINCT tipo_insumo ORDER BY tipo_insumo), '{}') AS tipos_insumo
        FROM base
      ),
      filtrados AS (
        SELECT *
        FROM base
        WHERE ($3::text = '' OR jurisdiccion = $3)
          AND ($4::text = '' OR municipio = $4)
          AND ($5::text = '' OR cluesimb = $5)
          AND ($6::text = '' OR clave LIKE '%' || $6 || '%')
          AND ($7::text = '' OR tipo_insumo = $7)
          AND ($8::text = '' OR UPPER(CONCAT_WS(' ', unidad, cluesimb, clave, COALESCE(descripcion, ''), COALESCE(presentacion, ''))) LIKE '%' || $8 || '%')
      ),
      resumen AS (
        SELECT COUNT(DISTINCT cluesimb)::int AS hospitales,
               COUNT(DISTINCT solicitud_id)::int AS solicitudes,
               COUNT(DISTINCT clave)::int AS claves_distintas,
               COALESCE(SUM(cantidad), 0)::float8 AS piezas
        FROM filtrados
      ),
      consolidado AS (
        SELECT jurisdiccion,
               municipio,
               unidad,
               cluesimb,
               clave,
               MAX(descripcion) AS descripcion,
               MAX(presentacion) AS presentacion,
               MAX(tipo_insumo) AS tipo_insumo,
               COUNT(DISTINCT solicitud_id)::int AS solicitudes,
               COALESCE(SUM(cantidad), 0)::float8 AS piezas,
               MIN(fecha) AS primera_solicitud,
               MAX(fecha) AS ultima_solicitud
        FROM filtrados
        GROUP BY jurisdiccion, municipio, unidad, cluesimb, clave
      ),
      paginado AS (
        SELECT *,
               COUNT(*) OVER ()::int AS total_filas
        FROM consolidado
        ORDER BY jurisdiccion, municipio, unidad, cluesimb, clave
        LIMIT $9 OFFSET $10
      )
      SELECT (SELECT row_to_json(r) FROM resumen r) AS resumen,
             (SELECT row_to_json(d) FROM disponibles d) AS disponibles,
             COALESCE((SELECT MAX(total_filas) FROM paginado), (SELECT COUNT(*)::int FROM consolidado)) AS total,
             COALESCE((SELECT json_agg(p) FROM paginado p), '[]'::json) AS data
    `, [rango.desde, rango.hasta, jurisdiccion, municipio, clues, clave, tipoInsumo, search, pageSize, offset]);

    const out = rows[0] ?? {};
    const resumen = out.resumen ?? { hospitales: 0, solicitudes: 0, claves_distintas: 0, piezas: 0 };
    const disponibles = out.disponibles ?? { jurisdicciones: [], municipios: [], tipos_insumo: [] };
    const total = Number(out.total ?? 0);
    const data: ConcentradoSegundoNivelV2Row[] = (out.data ?? []).map((r: any) => ({
      jurisdiccion: String(r.jurisdiccion ?? 'SIN JURISDICCION'),
      municipio: String(r.municipio ?? 'SIN MUNICIPIO'),
      unidad: String(r.unidad ?? ''),
      cluesimb: String(r.cluesimb ?? ''),
      clave: String(r.clave ?? ''),
      descripcion: r.descripcion ?? null,
      presentacion: r.presentacion ?? null,
      tipoInsumo: String(r.tipo_insumo ?? 'SIN CLASIFICAR'),
      solicitudes: Number(r.solicitudes ?? 0),
      piezas: Number(r.piezas ?? 0),
      primeraSolicitud: String(r.primera_solicitud ?? ''),
      ultimaSolicitud: String(r.ultima_solicitud ?? ''),
    }));

    return {
      mode: 'concentrado-segundo-nivel-v2',
      window: rango,
      page,
      pageSize,
      total,
      ...(input.export && total > pageSize ? { truncated: true } : {}),
      resumen: {
        hospitales: Number(resumen.hospitales ?? 0),
        solicitudes: Number(resumen.solicitudes ?? 0),
        clavesDistintas: Number(resumen.claves_distintas ?? 0),
        piezas: Number(resumen.piezas ?? 0),
      },
      filtrosDisponibles: {
        jurisdicciones: disponibles.jurisdicciones ?? [],
        municipios: disponibles.municipios ?? [],
        tiposInsumo: disponibles.tipos_insumo ?? [],
      },
      data,
    };
  }
}
