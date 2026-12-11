import type { SolicitudSegundoNivelParaExcel } from './solicitudes-segundo-nivel-excel';

export interface SolicitudSegundoNivelRecuperada extends SolicitudSegundoNivelParaExcel {
  readonly folio: string;
  readonly unidadId: number;
  readonly operacionId: string;
}

interface FilaRegistrada {
  folio: string;
  unidadId: number;
  operacionId: string;
  hospital: string;
  cluesimb: string;
  capturista: string | null;
  periodo: string;
  clave: string;
  cantidad: string;
  descripcion: string | null;
  presentacion: string | null;
}

/** Puerto de sólo lectura. En esta fase se proporciona exclusivamente desde pruebas. */
export interface ConsultaSolicitudSegundoNivel {
  query(sql: string, parametros: [folio: string]): Promise<{ rows: FilaRegistrada[] }>;
}

export default class SolicitudesSegundoNivelLecturaService {
  constructor(private readonly consulta: ConsultaSolicitudSegundoNivel) {}

  async recuperar(folio: string): Promise<SolicitudSegundoNivelRecuperada | null> {
    const { rows } = await this.consulta.query(`
      WITH detalle_base AS (
        SELECT b.id::text AS folio, v.unidad_medica_id AS "unidadId", v.operacion_id::text AS "operacionId",
               u.nombre AS hospital, b.cluesimb, v.capturista, b.periodo_texto AS periodo,
               d.id AS detalle_id, d.clave, d.cantidad::text AS cantidad
        FROM public.solicitud_bitacora b
        JOIN public.solicitud_segundo_nivel_contexto v ON v.solicitud_id = b.id
        JOIN public.unidad_medica u ON u.id = v.unidad_medica_id
        JOIN public.solicitud_bitacora_detalle d ON d.solicitud_id = b.id
        WHERE b.id = $1::uuid AND v.origen = 'SOLICITUDES_V2' AND b.tipo_pedido = 'Ordinario'
      ),
      claves AS (SELECT DISTINCT clave FROM detalle_base),
      art_dist AS (
        SELECT DISTINCT UPPER(TRIM(a.clave)) AS clave,
               NULLIF(TRIM(a.descripcion), '') AS descripcion,
               NULLIF(TRIM(a.presentacion), '') AS presentacion
        FROM public.articulos a
        JOIN claves c ON UPPER(TRIM(a.clave)) = c.clave
      ),
      art_agg AS (
        SELECT clave, COUNT(*) AS fichas, MIN(descripcion) AS descripcion, MIN(presentacion) AS presentacion
        FROM art_dist GROUP BY clave
      ),
      ins_agg AS (
        SELECT UPPER(TRIM(i.clave)) AS clave, COUNT(*) AS fichas,
               MIN(COALESCE(NULLIF(TRIM(i.descripcion), ''), NULLIF(TRIM(i.nombre), ''))) AS descripcion
        FROM cnis.insumo i
        JOIN claves c ON UPPER(TRIM(i.clave)) = c.clave
        WHERE i.activo
        GROUP BY UPPER(TRIM(i.clave))
      )
      SELECT d.folio, d."unidadId", d."operacionId", d.hospital, d.cluesimb, d.capturista, d.periodo,
             d.clave, d.cantidad,
             CASE WHEN COALESCE(a.fichas, 0) <= 1 AND COALESCE(i.fichas, 0) <= 1
                  THEN COALESCE(a.descripcion, i.descripcion) END AS descripcion,
             CASE WHEN COALESCE(a.fichas, 0) = 1 AND COALESCE(i.fichas, 0) <= 1
                  THEN a.presentacion END AS presentacion
      FROM detalle_base d
      LEFT JOIN art_agg a ON a.clave = d.clave
      LEFT JOIN ins_agg i ON i.clave = d.clave
      ORDER BY d.detalle_id
    `, [folio]);
    const cabecera = rows[0];
    if (!cabecera) return null;
    const { unidadId, operacionId, hospital, cluesimb, capturista, periodo } = cabecera;
    const articulos = rows.map(fila => {
      const { clave, descripcion, presentacion } = fila;
      const cantidad = Number(fila.cantidad);
      if (!/^[0-9]+(?:\.0+)?$/.test(fila.cantidad) || !Number.isSafeInteger(cantidad) || cantidad < 1) {
        throw new Error('El detalle registrado de Segundo Nivel está incompleto o es inválido.');
      }
      return { clave, descripcion, presentacion, cantidad };
    });
    return { folio: cabecera.folio, unidadId, operacionId, hospital, cluesimb, capturista, periodo, articulos };
  }
}
