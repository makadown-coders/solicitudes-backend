import { pool } from '../db/pool';
import {
  AnalisisOperativoAlternativa,
  AnalisisOperativoResponse,
  AnalisisOperativoSolicitud,
  ActualizarActivoResult,
  CatalogoClaveCandidataRow,
  IncorporarClaveInput,
  UniversoClaveRow,
  UniversoClavesQuery,
  UniversoUnidadRow,
  FichaVerificacionV2,
  VerificacionClavesV2Input,
} from '../models/universos-abasto.model';

const MAX_CLAVES_CATALOGO_V2 = 10_000;

export default class UniversosAbastoService {
  async obtenerCatalogoV2(unidadId: number, cluesimb: string) {
    type Fila = UniversoUnidadRow & Omit<UniversoClaveRow, 'clave' | 'cpm' | 'cpmRegistrado'> & {
      clave: string | null;
      cpm: string | null;
      coincidenciasArticulo: number | null;
      totalActivas: number;
    };
    const { rows } = await pool.query<Fila>(`
      WITH identidad AS (
        SELECT id, nombre, cluesimb, cluessa, activo, nivel_atencion
        FROM public.unidad_medica
        WHERE upper(trim(cluesimb)) = $2
      ), unidad AS (
        SELECT i.id, i.nombre, $2::text AS cluesimb, upper(trim(i.cluessa)) AS cluessa
        FROM identidad i
        WHERE i.id = $1 AND i.activo AND (SELECT count(*) FROM identidad) = 1
          AND EXISTS (
            SELECT FROM public.v_unidad_medica_detalle d
            WHERE d.id = i.id AND coalesce(d.es_segundo_nivel, upper(trim(i.nivel_atencion)) = 'SEGUNDO NIVEL')
          )
      ), universo AS (
        SELECT upper(trim(h.clave_cnis)) AS clave, h.tipo_insumo, h.activo
        FROM abasto.universo_hospital_2027 h JOIN unidad u ON u.id = h.unidad_medica_id
      ), activas AS (
        SELECT clave, tipo_insumo, activo FROM universo WHERE activo LIMIT ($3::int + 1)
      ), catalogo AS (
        SELECT * FROM activas WHERE (SELECT count(*) FROM activas) <= $3
      ), fichas AS (
        SELECT upper(trim(a.clave)) AS clave, max(a.descripcion) AS descripcion,
               max(a.presentacion) AS presentacion, count(*)::int AS coincidencias
        FROM public.articulos a
        WHERE upper(trim(a.clave)) IN (SELECT clave FROM catalogo)
        GROUP BY upper(trim(a.clave))
      ), cpm_unidad AS (
        SELECT upper(trim(c.clave_cnis)) AS clave, max(c.cpm) AS cpm
        FROM public.cpm c
        WHERE c.unidad_medica_id = $1 AND upper(trim(c.clave_cnis)) IN (SELECT clave FROM catalogo)
        GROUP BY upper(trim(c.clave_cnis))
      )
      SELECT u.*, (SELECT count(*)::int FROM universo) AS "totalClaves",
             (SELECT count(*)::int FROM activas) AS "totalActivas",
             h.clave, h.tipo_insumo AS "tipoInsumo", h.activo,
             f.descripcion, f.presentacion, f.coincidencias AS "coincidenciasArticulo",
             (f.coincidencias IS NOT NULL) AS "correspondenciaArticulo", c.cpm::text AS cpm
      FROM unidad u
      LEFT JOIN catalogo h ON true
      LEFT JOIN fichas f ON f.clave = h.clave
      LEFT JOIN cpm_unidad c ON c.clave = h.clave
      ORDER BY h.clave
    `, [unidadId, cluesimb, MAX_CLAVES_CATALOGO_V2]);

    const primera = rows[0];
    if (!primera) return { estado: 'UNIDAD_INVALIDA' } as const;
    const { id, nombre, cluessa, totalClaves, totalActivas } = primera;
    if (totalActivas > MAX_CLAVES_CATALOGO_V2) return { estado: 'LIMITE' } as const;
    const data = rows.flatMap(({ clave, descripcion, presentacion, tipoInsumo, activo, correspondenciaArticulo, cpm }) =>
      clave === null ? [] : [{
        clave, descripcion, presentacion, tipoInsumo, activo, correspondenciaArticulo,
        cpm: cpm === null ? null : Number(cpm), cpmRegistrado: cpm !== null,
      }],
    );
    if (data.length !== totalActivas || new Set(data.map(fila => fila.clave)).size !== data.length
      || rows.some(fila => fila.clave === '' || (fila.coincidenciasArticulo ?? 0) > 1)
      || data.some(fila => fila.cpm !== null && !Number.isFinite(fila.cpm))) {
      return { estado: 'INCONSISTENTE' } as const;
    }
    return {
      estado: 'OK',
      catalogo: { unidad: { id, nombre, cluesimb: primera.cluesimb, cluessa, totalClaves }, totalActivas, data },
    } as const;
  }

  async listarUnidades(): Promise<UniversoUnidadRow[]> {
    const { rows } = await pool.query<UniversoUnidadRow>(`
      SELECT
        um.id,
        um.nombre,
        UPPER(TRIM(um.cluesimb)) AS cluesimb,
        UPPER(TRIM(um.cluessa)) AS cluessa,
        COUNT(*)::int AS "totalClaves"
      FROM abasto.universo_hospital_2027 u
      INNER JOIN public.unidad_medica um ON um.id = u.unidad_medica_id
      GROUP BY um.id, um.nombre, um.cluesimb, um.cluessa
      ORDER BY um.nombre
    `);
    return rows;
  }

  async obtenerUnidad(unidadId: number): Promise<UniversoUnidadRow | null> {
    const { rows } = await pool.query<UniversoUnidadRow>(`
      SELECT
        um.id,
        um.nombre,
        UPPER(TRIM(um.cluesimb)) AS cluesimb,
        UPPER(TRIM(um.cluessa)) AS cluessa,
        COUNT(*)::int AS "totalClaves"
      FROM abasto.universo_hospital_2027 u
      INNER JOIN public.unidad_medica um ON um.id = u.unidad_medica_id
      WHERE um.id = $1
      GROUP BY um.id, um.nombre, um.cluesimb, um.cluessa
    `, [unidadId]);
    return rows[0] ?? null;
  }

  async listarClaves(unidadId: number, query: UniversoClavesQuery) {
    const offset = (query.page - 1) * query.pageSize;
    const { rows } = await pool.query<Omit<UniversoClaveRow, 'cpm'> & {
      cpm: string | number;
      totalRegistros: number;
    }>(`
      WITH cpm_unidad AS (
        SELECT
          UPPER(TRIM(clave_cnis)) AS clave,
          MAX(cpm) AS cpm,
          TRUE AS registrado
        FROM public.cpm
        WHERE unidad_medica_id = $1
        GROUP BY UPPER(TRIM(clave_cnis))
      )
      SELECT
        UPPER(TRIM(u.clave_cnis)) AS clave,
        a.descripcion,
        a.presentacion,
        u.tipo_insumo AS "tipoInsumo",
        COALESCE(c.cpm, 0) AS cpm,
        COALESCE(c.registrado, FALSE) AS "cpmRegistrado",
        u.activo,
        (a.id IS NOT NULL) AS "correspondenciaArticulo",
        COUNT(*) OVER()::int AS "totalRegistros"
      FROM abasto.universo_hospital_2027 u
      LEFT JOIN public.articulos a
        ON UPPER(TRIM(u.clave_cnis)) = UPPER(TRIM(a.clave))
      LEFT JOIN cpm_unidad c
        ON c.clave = UPPER(TRIM(u.clave_cnis))
      WHERE u.unidad_medica_id = $1
        AND (
          $2::text IS NULL
          OR UPPER(TRIM(u.clave_cnis)) ILIKE '%' || $2 || '%'
          OR COALESCE(a.descripcion, '') ILIKE '%' || $2 || '%'
        )
        AND ($3::text IS NULL OR u.tipo_insumo = $3)
        AND ($4::boolean IS NULL OR u.activo = $4)
      ORDER BY UPPER(TRIM(u.clave_cnis))
      LIMIT $5 OFFSET $6
    `, [
      unidadId,
      query.search?.trim() || null,
      query.tipoInsumo?.trim() || null,
      query.activo ?? null,
      query.pageSize,
      offset,
    ]);

    const total = rows[0]?.totalRegistros ?? 0;
    return {
      data: rows.map(({ totalRegistros: _totalRegistros, cpm, ...row }) => ({
        ...row,
        cpm: Number(cpm ?? 0),
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.ceil(total / query.pageSize),
      },
    };
  }

  async verificarClavesV2({ unidadId, cluesimb, claves }: VerificacionClavesV2Input) {
    const { rows } = await pool.query<FichaVerificacionV2>(`
      WITH unidades_clues AS (
        SELECT id, activo, nivel_atencion FROM public.unidad_medica WHERE upper(trim(cluesimb)) = $2
      ), unidad AS (
        SELECT u.id FROM unidades_clues u
        WHERE u.id = $1 AND u.activo AND (SELECT count(*) FROM unidades_clues) = 1
          AND EXISTS (SELECT FROM abasto.universo_hospital_2027 h WHERE h.unidad_medica_id = u.id)
          AND EXISTS (
            SELECT FROM public.v_unidad_medica_detalle d
            WHERE d.id = u.id AND coalesce(d.es_segundo_nivel, upper(trim(u.nivel_atencion)) = 'SEGUNDO NIVEL')
          )
      ), solicitadas AS (
        SELECT entrada.clave, entrada.orden, regexp_replace(entrada.clave, '[^0-9]', '', 'g') AS normalizada
        FROM unnest($3::text[]) WITH ORDINALITY AS entrada(clave, orden)
        CROSS JOIN unidad
      ), cnis_exacto AS (
        SELECT i.clave_normalizada, min(upper(trim(i.clave))) AS clave,
               min(coalesce(i.descripcion, i.nombre)) AS descripcion, min(i.categoria) AS categoria, count(*) AS total
        FROM cnis.insumo i
        WHERE i.activo AND i.clave_normalizada IN (SELECT normalizada FROM solicitadas)
        GROUP BY i.clave_normalizada
      ), claves_ficha AS (
        SELECT clave FROM solicitadas
        UNION
        SELECT clave FROM cnis_exacto
      ), articulos_exactos AS (
        SELECT DISTINCT upper(trim(a.clave)) AS clave, nullif(trim(a.descripcion), '') AS descripcion,
               nullif(trim(a.presentacion), '') AS presentacion, nullif(trim(a.categoria), '') AS categoria
        FROM public.articulos a
        WHERE upper(trim(a.clave)) IN (SELECT clave FROM claves_ficha)
      ), fichas AS (
        SELECT clave, min(descripcion) AS descripcion, min(presentacion) AS presentacion,
               min(categoria) AS categoria, count(*) AS total
        FROM articulos_exactos GROUP BY clave
      ), identidad AS (
        SELECT s.*, CASE WHEN f.total IS NOT NULL THEN s.clave ELSE coalesce(i.clave, s.clave) END AS canonica
        FROM solicitadas s
        LEFT JOIN fichas f ON f.clave = s.clave
        LEFT JOIN cnis_exacto i ON i.clave_normalizada = s.normalizada
      ), cpm_unidad AS (
        SELECT upper(trim(c.clave_cnis)) AS clave, max(c.cpm)::text AS cpm
        FROM public.cpm c JOIN unidad u ON u.id = c.unidad_medica_id
        WHERE upper(trim(c.clave_cnis)) IN (SELECT canonica FROM identidad)
        GROUP BY upper(trim(c.clave_cnis))
      ), universo AS (
        SELECT upper(trim(h.clave_cnis)) AS clave, bool_or(h.activo) AS activo
        FROM abasto.universo_hospital_2027 h JOIN unidad u ON u.id = h.unidad_medica_id
        WHERE upper(trim(h.clave_cnis)) IN (SELECT canonica FROM identidad)
        GROUP BY upper(trim(h.clave_cnis))
      )
      SELECT t.clave AS "claveSolicitada", t.canonica AS clave,
             coalesce(f.descripcion, i.descripcion) AS descripcion, f.presentacion,
             coalesce(i.categoria, f.categoria) AS "tipoInsumo",
             c.cpm, (h.clave IS NOT NULL) AS "perteneceUniverso", coalesce(h.activo, false) AS "universoActivo",
             (f.total IS NOT NULL) AS "correspondenciaArticulo",
             CASE WHEN i.total > 1 OR f.total > 1 THEN 'AMBIGUA'
                  WHEN i.total IS NOT NULL OR f.total IS NOT NULL THEN 'IDENTIFICADA'
                  ELSE 'NO_IDENTIFICADA' END AS estado
      FROM identidad t
      LEFT JOIN cnis_exacto i ON i.clave_normalizada = t.normalizada
      LEFT JOIN fichas f ON f.clave = t.canonica
      LEFT JOIN cpm_unidad c ON c.clave = t.canonica
      LEFT JOIN universo h ON h.clave = t.canonica
      ORDER BY t.orden
    `, [unidadId, cluesimb, claves]);
    if (!rows.length) return null;

    return rows.map(fila => {
      const identificada = fila.estado === 'IDENTIFICADA';
      const descripcion = identificada ? fila.descripcion : null;
      const presentacion = identificada ? fila.presentacion : null;
      const tipoInsumo = identificada ? fila.tipoInsumo : null;
      return {
        ...fila, descripcion, presentacion, tipoInsumo,
        cpm: fila.cpm === null ? null : Number(fila.cpm),
        camposFaltantes: identificada ? Object.entries({ descripcion, presentacion, tipoInsumo })
          .filter(([, valor]) => valor === null).map(([campo]) => campo) : [],
      };
    });
  }

  async resolverFichasV2(
    unidadId: number,
    claves: string[],
    conexion: Pick<import('pg').PoolClient, 'query'> = pool,
  ) {
    if (!claves.length) return [];
    const { rows } = await conexion.query<{
      claveSolicitada: string;
      clave: string;
      descripcion: string | null;
      presentacion: string | null;
      tipoInsumo: string | null;
      cpm: string | null;
      perteneceUniverso: boolean;
      universoActivo: boolean;
      correspondenciaArticulo: boolean;
      estado: 'IDENTIFICADA' | 'AMBIGUA' | 'NO_IDENTIFICADA';
    }>(`
      WITH solicitadas AS (
        SELECT entrada.clave, entrada.orden, regexp_replace(entrada.clave, '[^0-9]', '', 'g') AS normalizada
        FROM unnest($2::text[]) WITH ORDINALITY AS entrada(clave, orden)
      ), cnis_exacto AS (
        SELECT i.clave_normalizada, min(upper(trim(i.clave))) AS clave,
               min(coalesce(i.descripcion, i.nombre)) AS descripcion, min(i.categoria) AS categoria, count(*) AS total
        FROM cnis.insumo i
        WHERE i.activo AND i.clave_normalizada IN (SELECT normalizada FROM solicitadas)
        GROUP BY i.clave_normalizada
      ), claves_ficha AS (
        SELECT clave FROM solicitadas
        UNION
        SELECT clave FROM cnis_exacto
      ), articulos_exactos AS (
        SELECT DISTINCT upper(trim(a.clave)) AS clave, nullif(trim(a.descripcion), '') AS descripcion,
               nullif(trim(a.presentacion), '') AS presentacion, nullif(trim(a.categoria), '') AS categoria
        FROM public.articulos a
        WHERE upper(trim(a.clave)) IN (SELECT clave FROM claves_ficha)
      ), fichas AS (
        SELECT clave, min(descripcion) AS descripcion, min(presentacion) AS presentacion,
               min(categoria) AS categoria, count(*) AS total
        FROM articulos_exactos GROUP BY clave
      ), identidad AS (
        SELECT s.*, CASE WHEN f.total IS NOT NULL THEN s.clave ELSE coalesce(i.clave, s.clave) END AS canonica
        FROM solicitadas s
        LEFT JOIN fichas f ON f.clave = s.clave
        LEFT JOIN cnis_exacto i ON i.clave_normalizada = s.normalizada
      ), cpm_unidad AS (
        SELECT upper(trim(c.clave_cnis)) AS clave, max(c.cpm)::text AS cpm
        FROM public.cpm c
        WHERE c.unidad_medica_id = $1 AND upper(trim(c.clave_cnis)) IN (SELECT canonica FROM identidad)
        GROUP BY upper(trim(c.clave_cnis))
      ), universo AS (
        SELECT upper(trim(h.clave_cnis)) AS clave, bool_or(h.activo) AS activo
        FROM abasto.universo_hospital_2027 h
        WHERE h.unidad_medica_id = $1 AND upper(trim(h.clave_cnis)) IN (SELECT canonica FROM identidad)
        GROUP BY upper(trim(h.clave_cnis))
      )
      SELECT t.clave AS "claveSolicitada", t.canonica AS clave,
             coalesce(f.descripcion, i.descripcion) AS descripcion, f.presentacion,
             coalesce(i.categoria, f.categoria) AS "tipoInsumo",
             c.cpm, (h.clave IS NOT NULL) AS "perteneceUniverso", coalesce(h.activo, false) AS "universoActivo",
             (f.total IS NOT NULL) AS "correspondenciaArticulo",
             CASE WHEN i.total > 1 OR f.total > 1 THEN 'AMBIGUA'
                  WHEN i.total IS NOT NULL OR f.total IS NOT NULL THEN 'IDENTIFICADA'
                  ELSE 'NO_IDENTIFICADA' END AS estado
      FROM identidad t
      LEFT JOIN cnis_exacto i ON i.clave_normalizada = t.normalizada
      LEFT JOIN fichas f ON f.clave = t.canonica
      LEFT JOIN cpm_unidad c ON c.clave = t.canonica
      LEFT JOIN universo h ON h.clave = t.canonica
      ORDER BY t.orden
    `, [unidadId, claves]);
    return rows;
  }

  async resolverFichaV2(unidadId: number, clave: string, conexion: Pick<import('pg').PoolClient, 'query'> = pool) {
    const { rows: [fila] } = await conexion.query<{
      clave: string;
      descripcion: string | null;
      presentacion: string | null;
      tipoInsumo: string | null;
      cpm: string | null;
      perteneceUniverso: boolean;
      universoActivo: boolean;
      correspondenciaArticulo: boolean;
      estado: 'IDENTIFICADA' | 'AMBIGUA' | 'NO_IDENTIFICADA';
    }>(`
      WITH cnis_exacto AS (
        SELECT upper(trim(i.clave)) AS clave, i.nombre, i.descripcion, i.categoria
        FROM cnis.insumo i
        WHERE i.activo AND i.clave_normalizada = regexp_replace($2, '[^0-9]', '', 'g')
      ), identidad AS (
        SELECT CASE WHEN EXISTS (
                      SELECT FROM public.articulos a WHERE upper(trim(a.clave)) = $2
                    ) THEN $2 ELSE COALESCE((SELECT min(clave) FROM cnis_exacto), $2) END AS clave
      ), articulos_exactos AS (
        SELECT DISTINCT nullif(trim(a.descripcion), '') AS descripcion,
               nullif(trim(a.presentacion), '') AS presentacion, nullif(trim(a.categoria), '') AS categoria
        FROM public.articulos a JOIN identidad t ON upper(trim(a.clave)) = t.clave
      )
      SELECT t.clave,
             coalesce((SELECT min(descripcion) FROM articulos_exactos),
                      (SELECT min(coalesce(descripcion, nombre)) FROM cnis_exacto)) AS descripcion,
             (SELECT min(presentacion) FROM articulos_exactos) AS presentacion,
             EXISTS (SELECT FROM articulos_exactos) AS "correspondenciaArticulo",
             coalesce((SELECT min(categoria) FROM cnis_exacto),
                      (SELECT min(categoria) FROM articulos_exactos)) AS "tipoInsumo",
             (SELECT max(cpm)::text FROM public.cpm c
              WHERE c.unidad_medica_id = $1 AND upper(trim(c.clave_cnis)) = t.clave) AS cpm,
             EXISTS (SELECT FROM abasto.universo_hospital_2027 h
                     WHERE h.unidad_medica_id = $1 AND upper(trim(h.clave_cnis)) = t.clave) AS "perteneceUniverso",
             EXISTS (SELECT FROM abasto.universo_hospital_2027 h
                     WHERE h.unidad_medica_id = $1 AND upper(trim(h.clave_cnis)) = t.clave AND h.activo) AS "universoActivo",
             CASE WHEN (SELECT count(*) FROM cnis_exacto) > 1
                       OR (SELECT count(*) FROM articulos_exactos) > 1 THEN 'AMBIGUA'
                  WHEN EXISTS (SELECT FROM cnis_exacto)
                       OR EXISTS (SELECT FROM articulos_exactos) THEN 'IDENTIFICADA'
                  ELSE 'NO_IDENTIFICADA' END AS estado
      FROM identidad t
    `, [unidadId, clave]);
    return fila;
  }

  async consultarClaveExactaV2(unidadId: number, clave: string) {
    const { universoActivo: _universoActivo, ...fila } = await this.resolverFichaV2(unidadId, clave);
    return {
      ...fila,
      descripcion: fila.estado === 'IDENTIFICADA' ? fila.descripcion : null,
      presentacion: fila.estado === 'IDENTIFICADA' ? fila.presentacion : null,
      tipoInsumo: fila.estado === 'IDENTIFICADA' ? fila.tipoInsumo : null,
      cpm: fila.cpm === null ? null : Number(fila.cpm),
    };
  }

  async buscarClavesCandidatas(unidadId: number, search: string, page: number, pageSize: number) {
    const offset = (page - 1) * pageSize;
    const { rows } = await pool.query<Omit<CatalogoClaveCandidataRow, 'cpm'> & {
      cpm: string | number;
      totalRegistros: number;
    }>(`
      WITH catalogo AS (
        SELECT DISTINCT ON (UPPER(TRIM(a.clave)))
          a.clave,
          a.descripcion,
          a.presentacion
        FROM public.articulos a
        WHERE NULLIF(TRIM(a.clave), '') IS NOT NULL
          AND (
            a.clave ILIKE '%' || $2 || '%'
            OR COALESCE(a.descripcion, '') ILIKE '%' || $2 || '%'
          )
        ORDER BY UPPER(TRIM(a.clave)), a.clave, a.descripcion NULLS LAST, a.presentacion NULLS LAST
      )
      , clasificacion AS (
        SELECT
          c.clave,
          COUNT(DISTINCT i.id)::int AS insumos,
          COUNT(DISTINCT i.categoria)::int AS categorias,
          MIN(i.categoria) AS categoria
        FROM catalogo c
        LEFT JOIN cnis.insumo i
          ON i.clave_normalizada = regexp_replace(TRIM(c.clave), '[^0-9]', '', 'g')
        GROUP BY c.clave
      )
      , cpm_unidad AS (
        SELECT
          UPPER(TRIM(clave_cnis)) AS clave,
          MAX(cpm) AS cpm
        FROM public.cpm
        WHERE unidad_medica_id = $1
        GROUP BY UPPER(TRIM(clave_cnis))
      )
      SELECT
        c.clave,
        c.descripcion,
        c.presentacion,
        COALESCE(cpm.cpm, 0) AS cpm,
        EXISTS (
          SELECT 1
          FROM abasto.universo_hospital_2027 u
          WHERE u.unidad_medica_id = $1
            AND UPPER(TRIM(u.clave_cnis)) = UPPER(TRIM(c.clave))
        ) AS "perteneceUniverso",
        CASE
          WHEN cl.insumos > 1 OR cl.categorias > 1 THEN 'AMBIGUA'
          WHEN cl.insumos = 0 AND TRIM(c.clave) LIKE '160.%' THEN 'MANUAL_160'
          WHEN cl.insumos = 0 THEN 'NO_DISPONIBLE'
          WHEN cl.categoria IN ('Categoria I. Medicamentos', 'Categoría II. Material de Curación') THEN 'AUTOMATICA'
          ELSE 'INCOMPATIBLE'
        END AS "clasificacionEstado",
        CASE
          WHEN cl.insumos = 1 AND cl.categoria = 'Categoria I. Medicamentos' THEN 'Medicamento'
          WHEN cl.insumos = 1 AND cl.categoria = 'Categoría II. Material de Curación' THEN 'Material de curación'
          ELSE NULL
        END AS "tipoInsumo",
        CASE
          WHEN cl.insumos > 1 OR cl.categorias > 1 THEN 'La clave tiene múltiples clasificaciones CNIS.'
          WHEN cl.insumos = 0 AND TRIM(c.clave) LIKE '160.%' THEN 'Selecciona manualmente el tipo de insumo.'
          WHEN cl.insumos = 0 THEN 'Clasificación no disponible.'
          WHEN cl.categoria NOT IN ('Categoria I. Medicamentos', 'Categoría II. Material de Curación') THEN 'La clasificación CNIS no es compatible con el universo.'
          ELSE 'Clasificación determinada por CNIS.'
        END AS "clasificacionMensaje",
        COUNT(*) OVER()::int AS "totalRegistros"
      FROM catalogo c
      INNER JOIN clasificacion cl ON cl.clave = c.clave
      LEFT JOIN cpm_unidad cpm ON cpm.clave = UPPER(TRIM(c.clave))
      ORDER BY UPPER(TRIM(c.clave))
      LIMIT $3 OFFSET $4
    `, [unidadId, search, pageSize, offset]);

    const total = rows[0]?.totalRegistros ?? 0;
    return {
      data: rows.map(({ totalRegistros: _totalRegistros, cpm, ...row }) => ({
        ...row,
        cpm: Number(cpm ?? 0),
      })),
      pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
    };
  }

  async incorporarClave(unidadId: number, input: IncorporarClaveInput) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const unidad = await client.query<{ id: number }>(
        'SELECT id FROM public.unidad_medica WHERE id = $1',
        [unidadId],
      );
      if (!unidad.rowCount) return await this.rollbackResult(client, 'UNIDAD_NO_EXISTE');

      const articulo = await client.query<{ clave: string; descripcion: string | null; presentacion: string | null }>(`
        SELECT a.clave, a.descripcion, a.presentacion
        FROM public.articulos a
        WHERE UPPER(TRIM(a.clave)) = UPPER(TRIM($1))
        ORDER BY a.clave, a.descripcion NULLS LAST, a.presentacion NULLS LAST
        LIMIT 1
      `, [input.clave]);
      if (!articulo.rowCount) return await this.rollbackResult(client, 'CLAVE_NO_EXISTE');

      const clave = articulo.rows[0].clave;
      const duplicada = await client.query(`
        SELECT 1
        FROM abasto.universo_hospital_2027 u
        WHERE u.unidad_medica_id = $1
          AND UPPER(TRIM(u.clave_cnis)) = UPPER(TRIM($2))
        LIMIT 1
      `, [unidadId, clave]);
      if (duplicada.rowCount) return await this.rollbackResult(client, 'DUPLICADA');

      const clasificacion = await client.query<{ insumos: number; categorias: number; categoria: string | null }>(`
        SELECT
          COUNT(DISTINCT i.id)::int AS insumos,
          COUNT(DISTINCT i.categoria)::int AS categorias,
          MIN(i.categoria) AS categoria
        FROM cnis.insumo i
        WHERE i.clave_normalizada = regexp_replace(TRIM($1), '[^0-9]', '', 'g')
      `, [clave]);
      const { insumos, categorias, categoria } = clasificacion.rows[0];

      let tipoInsumo: 'Medicamento' | 'Material de curación';
      if (insumos > 1 || categorias > 1) return await this.rollbackResult(client, 'CLASIFICACION_AMBIGUA');
      if (insumos === 1 && categoria === 'Categoria I. Medicamentos') tipoInsumo = 'Medicamento';
      else if (insumos === 1 && categoria === 'Categoría II. Material de Curación') tipoInsumo = 'Material de curación';
      else if (insumos === 0 && clave.trim().startsWith('160.')) {
        if (!['Medicamento', 'Material de curación'].includes(input.tipoInsumoManual ?? '')) {
          return await this.rollbackResult(client, 'TIPO_MANUAL_REQUERIDO');
        }
        tipoInsumo = input.tipoInsumoManual as typeof tipoInsumo;
      } else if (insumos === 0) return await this.rollbackResult(client, 'CLASIFICACION_NO_DISPONIBLE');
      else return await this.rollbackResult(client, 'CLASIFICACION_INCOMPATIBLE');

      const { rows } = await client.query<{ clave: string; tipoInsumo: string }>(`
        INSERT INTO abasto.universo_hospital_2027
          (unidad_medica_id, clave_cnis, tipo_insumo, origen, activo)
        VALUES ($1, $2, $3, 'MANUAL', TRUE)
        RETURNING clave_cnis AS clave, tipo_insumo AS "tipoInsumo"
      `, [unidadId, clave, tipoInsumo]);
      await client.query('COMMIT');
      return { ok: true as const, data: rows[0] };
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === '23505') return { ok: false as const, reason: 'DUPLICADA' as const };
      throw error;
    } finally {
      client.release();
    }
  }

  async actualizarActivo(
    unidadId: number,
    claveCnis: string,
    activo: boolean,
  ): Promise<ActualizarActivoResult | null> {
    const actualizacion = await pool.query<{ clave: string; activo: boolean }>(`
      UPDATE abasto.universo_hospital_2027
      SET activo = $3
      WHERE unidad_medica_id = $1
        AND clave_cnis = $2
        AND activo IS DISTINCT FROM $3
      RETURNING clave_cnis AS clave, activo
    `, [unidadId, claveCnis, activo]);

    if (actualizacion.rows[0]) {
      return { ...actualizacion.rows[0], actualizado: true };
    }

    const relacion = await pool.query<{ clave: string; activo: boolean }>(`
      SELECT clave_cnis AS clave, activo
      FROM abasto.universo_hospital_2027
      WHERE unidad_medica_id = $1
        AND clave_cnis = $2
    `, [unidadId, claveCnis]);

    return relacion.rows[0]
      ? { ...relacion.rows[0], actualizado: false }
      : null;
  }

  async obtenerAnalisisOperativo(
    unidadId: number,
    solicitud: AnalisisOperativoSolicitud[],
  ): Promise<AnalisisOperativoResponse | null> {
    const claves = solicitud.map(item => item.clave.trim().toUpperCase());
    const unidad = await pool.query<{
      cluesimb: string;
      jurisdiccion: 'MEXICALI' | 'TIJUANA' | 'ENSENADA' | null;
    }>(`
      SELECT
        UPPER(TRIM(um.cluesimb)) AS cluesimb,
        CASE
          WHEN UPPER(TRIM(um.cluesimb)) = 'BCIMB000133' THEN 'MEXICALI'
          WHEN UPPER(COALESCE(vumd.nombre_municipio, '')) SIMILAR TO '%(TIJUANA|TECATE|PLAYAS DE ROSARITO)%' THEN 'TIJUANA'
          WHEN UPPER(COALESCE(vumd.nombre_municipio, '')) SIMILAR TO '%(MEXICALI|SAN FELIPE)%' THEN 'MEXICALI'
          WHEN UPPER(COALESCE(vumd.nombre_municipio, '')) SIMILAR TO '%(ENSENADA|SAN QUINTIN|SAN QUINTÍN)%' THEN 'ENSENADA'
          ELSE NULL
        END AS jurisdiccion
      FROM public.unidad_medica um
      LEFT JOIN public.v_unidad_medica_detalle vumd
        ON UPPER(TRIM(vumd.cluesimb)) = UPPER(TRIM(um.cluesimb))
      WHERE um.id = $1
      LIMIT 1
    `, [unidadId]);
    if (!unidad.rows[0]) return null;

    const pertenencia = await pool.query<{ clave: string }>(`
      SELECT DISTINCT UPPER(TRIM(u.clave_cnis)) AS clave
      FROM abasto.universo_hospital_2027 u
      WHERE u.unidad_medica_id = $1
        AND UPPER(TRIM(u.clave_cnis)) = ANY($2::text[])
    `, [unidadId, claves]);
    if (pertenencia.rows.length !== claves.length) return null;

    const { rows } = await pool.query<{
      clave: string;
      cpm: string | number | null;
      existencia_azm: string | number | null;
      existencia_azt: string | number | null;
      existencia_aze: string | number | null;
      fecha_snapshot: Date | string | null;
    }>(`
      WITH claves AS (SELECT UNNEST($2::text[]) AS clave),
      cpm_unidad AS (
        SELECT UPPER(TRIM(c.clave_cnis)) AS clave, MAX(c.cpm) AS cpm
        FROM public.cpm c
        WHERE c.unidad_medica_id = $1
          AND UPPER(TRIM(c.clave_cnis)) = ANY($2::text[])
        GROUP BY UPPER(TRIM(c.clave_cnis))
      ),
      existencias AS (
        SELECT
          UPPER(TRIM(t.clave_cnis)) AS clave,
          COALESCE(SUM(t.existencia) FILTER (
            WHERE UPPER(CONCAT_WS(' ', vumd.nombre_de_unidad, vumd.nombre_municipio, vumd.alias_sas, vumd.cluesimb))
              SIMILAR TO '%(MEXICALI|AZM)%'
          ), 0)::numeric AS existencia_azm,
          COALESCE(SUM(t.existencia) FILTER (
            WHERE UPPER(CONCAT_WS(' ', vumd.nombre_de_unidad, vumd.nombre_municipio, vumd.alias_sas, vumd.cluesimb))
              SIMILAR TO '%(TIJUANA|AZT)%'
          ), 0)::numeric AS existencia_azt,
          COALESCE(SUM(t.existencia) FILTER (
            WHERE UPPER(CONCAT_WS(' ', vumd.nombre_de_unidad, vumd.nombre_municipio, vumd.alias_sas, vumd.cluesimb))
              SIMILAR TO '%(ENSENADA|AZE)%'
          ), 0)::numeric AS existencia_aze,
          MAX(t.cargado_en) AS fecha_snapshot
        FROM public.tmp_existencias t
        INNER JOIN public.v_unidad_medica_detalle vumd
          ON UPPER(TRIM(vumd.cluesimb)) = UPPER(TRIM(t.cluesimb))
        WHERE vumd.tipo_unidad = 'ALMACENES'
          AND UPPER(TRIM(t.clave_cnis)) = ANY($2::text[])
        GROUP BY UPPER(TRIM(t.clave_cnis))
      )
      SELECT
        k.clave,
        COALESCE(c.cpm, 0) AS cpm,
        COALESCE(e.existencia_azm, 0) AS existencia_azm,
        COALESCE(e.existencia_azt, 0) AS existencia_azt,
        COALESCE(e.existencia_aze, 0) AS existencia_aze,
        e.fecha_snapshot
      FROM claves k
      LEFT JOIN cpm_unidad c ON c.clave = k.clave
      LEFT JOIN existencias e ON e.clave = k.clave
      ORDER BY k.clave
    `, [unidadId, claves]);

    const alternativasResult = await pool.query<{
      clave: string;
      candidato: string;
      factor: string | number;
      descripcion: string | null;
      presentacion: string | null;
      cpm: string | number | null;
      existencia_azm: string | number | null;
      existencia_azt: string | number | null;
      existencia_aze: string | number | null;
      fecha_snapshot: Date | string | null;
    }>(`
      WITH aristas AS (
        SELECT UPPER(TRIM(h.clave)) AS clave, UPPER(TRIM(h.sustituto)) AS candidato, h.factor::numeric AS factor
        FROM public.homologos h
        WHERE UPPER(TRIM(h.clave)) = ANY($2::text[])
          AND h.factor::numeric > 0
          AND NULLIF(UPPER(TRIM(h.sustituto)), '') IS NOT NULL
        UNION
        SELECT UPPER(TRIM(h.sustituto)), UPPER(TRIM(h.clave)), 1 / NULLIF(h.factor::numeric, 0)
        FROM public.homologos h
        WHERE UPPER(TRIM(h.sustituto)) = ANY($2::text[])
          AND h.factor::numeric > 0
          AND NULLIF(UPPER(TRIM(h.clave)), '') IS NOT NULL
      ),
      permitidas AS (
        SELECT a.* FROM aristas a
        WHERE NOT EXISTS (
          SELECT 1 FROM public.v_solicitud_primer_nivel_clave_excluida ex WHERE ex.clave = a.candidato
        )
      ),
      existencias AS (
        SELECT
          UPPER(TRIM(t.clave_cnis)) AS clave,
          COALESCE(SUM(t.existencia) FILTER (
            WHERE UPPER(CONCAT_WS(' ', vumd.nombre_de_unidad, vumd.nombre_municipio, vumd.alias_sas, vumd.cluesimb))
              SIMILAR TO '%(MEXICALI|AZM)%'
          ), 0)::numeric AS existencia_azm,
          COALESCE(SUM(t.existencia) FILTER (
            WHERE UPPER(CONCAT_WS(' ', vumd.nombre_de_unidad, vumd.nombre_municipio, vumd.alias_sas, vumd.cluesimb))
              SIMILAR TO '%(TIJUANA|AZT)%'
          ), 0)::numeric AS existencia_azt,
          COALESCE(SUM(t.existencia) FILTER (
            WHERE UPPER(CONCAT_WS(' ', vumd.nombre_de_unidad, vumd.nombre_municipio, vumd.alias_sas, vumd.cluesimb))
              SIMILAR TO '%(ENSENADA|AZE)%'
          ), 0)::numeric AS existencia_aze,
          MAX(t.cargado_en) AS fecha_snapshot
        FROM public.tmp_existencias t
        INNER JOIN public.v_unidad_medica_detalle vumd
          ON UPPER(TRIM(vumd.cluesimb)) = UPPER(TRIM(t.cluesimb))
        WHERE vumd.tipo_unidad = 'ALMACENES'
          AND UPPER(TRIM(t.clave_cnis)) IN (SELECT candidato FROM permitidas)
        GROUP BY UPPER(TRIM(t.clave_cnis))
      ),
      cpm_unidad AS (
        SELECT UPPER(TRIM(c.clave_cnis)) AS clave, MAX(c.cpm) AS cpm
        FROM public.cpm c
        WHERE c.unidad_medica_id = $1
          AND UPPER(TRIM(c.clave_cnis)) IN (SELECT candidato FROM permitidas)
        GROUP BY UPPER(TRIM(c.clave_cnis))
      )
      SELECT DISTINCT ON (p.clave)
        p.clave, p.candidato, p.factor,
        a.descripcion, a.presentacion,
        COALESCE(c.cpm, 0) AS cpm,
        e.existencia_azm, e.existencia_azt, e.existencia_aze, e.fecha_snapshot
      FROM permitidas p
      INNER JOIN existencias e ON e.clave = p.candidato
      LEFT JOIN cpm_unidad c ON c.clave = p.candidato
      LEFT JOIN LATERAL (
        SELECT art.descripcion, art.presentacion
        FROM public.articulos art
        WHERE UPPER(TRIM(art.clave)) = p.candidato
        ORDER BY art.id DESC
        LIMIT 1
      ) a ON TRUE
      WHERE p.factor > 0
        AND (e.existencia_azm + e.existencia_azt + e.existencia_aze) > 0
      ORDER BY p.clave,
        ((e.existencia_azm + e.existencia_azt + e.existencia_aze) / p.factor) DESC,
        p.candidato
    `, [unidadId, claves]);

    const alternativas = new Map<string, AnalisisOperativoAlternativa>(
      alternativasResult.rows.map(row => [row.clave, {
        clave: row.candidato,
        descripcion: row.descripcion,
        presentacion: row.presentacion,
        factor: Number(row.factor),
        cpm: Number(row.cpm ?? 0),
        existenciaAzm: Number(row.existencia_azm ?? 0),
        existenciaAzt: Number(row.existencia_azt ?? 0),
        existenciaAze: Number(row.existencia_aze ?? 0),
        fechaSnapshot: row.fecha_snapshot ? new Date(row.fecha_snapshot).toISOString() : null,
      }]),
    );
    const data = rows.map(row => ({
      clave: row.clave,
      cpm: Number(row.cpm ?? 0),
      existenciaAzm: Number(row.existencia_azm ?? 0),
      existenciaAzt: Number(row.existencia_azt ?? 0),
      existenciaAze: Number(row.existencia_aze ?? 0),
      fechaSnapshot: row.fecha_snapshot ? new Date(row.fecha_snapshot).toISOString() : null,
      alternativa: alternativas.get(row.clave) ?? null,
    }));
    const snapshots = data.flatMap(item => [item.fechaSnapshot, item.alternativa?.fechaSnapshot ?? null])
      .filter((value): value is string => Boolean(value));

    return {
      jurisdiccion: unidad.rows[0].jurisdiccion,
      snapshotExistencias: snapshots.sort().at(-1) ?? null,
      data,
    };
  }

  private async rollbackResult(client: { query: (sql: string) => Promise<unknown> }, reason: string) {
    await client.query('ROLLBACK');
    return { ok: false as const, reason };
  }
}
