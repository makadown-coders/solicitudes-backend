import type { RequestHandler } from 'express';
import { pool } from '../db/pool';

const PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 50;
const UNIDAD = `EXISTS (
  SELECT 1 FROM public.v_unidad_medica_detalle u
  WHERE upper(trim(u.cluesimb)) = $1 AND u.es_segundo_nivel = false
)`;
const WISHLIST = `EXISTS (
  SELECT 1 FROM public.solicitud_primer_nivel_contexto c WHERE c.solicitud_id = b.id
)`;

export function crearHistorialPrimerNivel(db: Pick<typeof pool, 'query'> = pool): {
  listar: RequestHandler; detalle: RequestHandler;
} {
  const consultar = (esDetalle: boolean): RequestHandler => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const clues = typeof req.query.cluesimb === 'string' ? req.query.cluesimb.trim().toUpperCase() : '';
    const periodo = typeof req.query.periodo === 'string' ? req.query.periodo.trim() : '';
    const pagina = req.query.page === undefined ? 1 : Number(req.query.page);
    const tamanoSolicitado = req.query.pageSize === undefined ? PAGE_SIZE : Number(req.query.pageSize);
    const pageSize = Math.min(tamanoSolicitado, MAX_PAGE_SIZE);
    const id = req.params.id;
    if (!/^[A-Z]{5}[0-9]{6}$/.test(clues)
      || (esDetalle && (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)))
      || (!esDetalle && ((req.query.periodo !== undefined && !periodo) || periodo.length > 120
        || (req.query.page !== undefined && typeof req.query.page !== 'string')
        || !Number.isSafeInteger(pagina) || pagina < 1 || pagina > 100000
        || (req.query.pageSize !== undefined && typeof req.query.pageSize !== 'string')
        || !Number.isSafeInteger(tamanoSolicitado) || tamanoSolicitado < 1))) {
      res.status(400).json({ error: 'Revisa la CLUES, el periodo, la página o la solicitud seleccionada.' });
      return;
    }

    try {
      if (esDetalle) {
        const { rows: [solicitud] } = await db.query(`
          SELECT b.id::text AS folio, b.periodo_texto AS periodo, b.created_at AS "fechaRegistro",
                 COALESCE((SELECT jsonb_agg(to_jsonb(fila) ORDER BY fila.id) FROM (
                   SELECT d.id::text AS id, d.clave, d.cantidad::text AS cantidad,
                          ficha.descripcion, ficha.presentacion,
                          ARRAY(SELECT DISTINCT c.origen_captura FROM public.solicitud_primer_nivel_contexto c
                                WHERE c.solicitud_id = d.solicitud_id AND c.clave = d.clave
                                ORDER BY c.origen_captura) AS origenes
                   FROM public.solicitud_bitacora_detalle d
                   LEFT JOIN LATERAL (
                     SELECT min(descripcion) AS descripcion, min(presentacion) AS presentacion
                     FROM (SELECT DISTINCT NULLIF(trim(a.descripcion), '') AS descripcion,
                                   NULLIF(trim(a.presentacion), '') AS presentacion
                           FROM public.articulos a WHERE upper(trim(a.clave)) = d.clave) textos
                     HAVING count(*) = 1
                   ) ficha ON true
                   WHERE d.solicitud_id = b.id
                 ) fila), '[]'::jsonb) AS articulos
          FROM public.solicitud_bitacora b
          WHERE b.id = $2::uuid AND upper(trim(b.cluesimb)) = $1 AND ${UNIDAD} AND ${WISHLIST}
        `, [clues, id]);
        if (!solicitud || !solicitud.articulos.length) {
          res.status(404).json({ error: 'Detalle no disponible para esta unidad.' });
          return;
        }
        res.json(solicitud);
        return;
      }

      const { rows: [lista] } = await db.query(`
        WITH registros AS (
          SELECT b.id::text AS folio, b.created_at AS "fechaRegistro", b.periodo_texto AS periodo,
                 b.total_renglones AS "totalClaves", b.total_piezas::text AS "totalPiezas"
          FROM public.solicitud_bitacora b
          WHERE upper(trim(b.cluesimb)) = $1 AND ${UNIDAD} AND ${WISHLIST}
        ), filtrados AS (
          SELECT * FROM registros WHERE $2::text IS NULL OR periodo = $2
        ), pagina AS (
          SELECT * FROM filtrados ORDER BY "fechaRegistro" DESC, folio DESC LIMIT $3 OFFSET $4
        )
        SELECT ${UNIDAD} AS "unidadValida",
          ARRAY(SELECT periodo FROM registros WHERE nullif(trim(periodo), '') IS NOT NULL
                GROUP BY periodo ORDER BY max("fechaRegistro") DESC, periodo) AS periodos,
          (SELECT count(*)::int FROM filtrados) AS total,
          COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p."fechaRegistro" DESC, p.folio DESC)
                    FROM pagina p), '[]'::jsonb) AS items
      `, [clues, periodo || null, pageSize, (pagina - 1) * pageSize]);
      if (!lista.unidadValida) {
        res.status(404).json({ error: 'La CLUES no corresponde a una unidad de Primer Nivel reconocida.' });
        return;
      }
      const { items, total, periodos } = lista;
      res.json({ items, total, periodos, page: pagina, pageSize, totalPages: Math.ceil(total / pageSize) });
    } catch {
      res.status(500).json({ error: esDetalle ? 'No se pudo consultar el detalle.' : 'No se pudieron consultar las solicitudes.' });
    }
  };
  return { listar: consultar(false), detalle: consultar(true) };
}
