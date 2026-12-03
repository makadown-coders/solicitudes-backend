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
  tipoInsumo: string | null;
  perteneceUniverso: boolean | null;
  cpm: string | null;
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
      SELECT b.id::text AS folio, v.unidad_medica_id AS "unidadId", v.operacion_id::text AS "operacionId",
             u.nombre AS hospital, b.cluesimb, v.capturista, b.periodo_texto AS periodo,
             d.clave, d.cantidad::text AS cantidad, x.clasificacion_insumo AS "tipoInsumo",
             x.pertenece_universo AS "perteneceUniverso", x.cpm_al_registro::text AS cpm,
             CASE WHEN a.fichas <= 1 AND i.fichas <= 1
                  THEN COALESCE(a.descripcion, i.descripcion) END AS descripcion,
             CASE WHEN a.fichas = 1 AND i.fichas <= 1 THEN a.presentacion END AS presentacion
      FROM public.solicitud_bitacora b
      JOIN public.solicitud_segundo_nivel_contexto v ON v.solicitud_id = b.id
      JOIN public.unidad_medica u ON u.id = v.unidad_medica_id
      JOIN public.solicitud_bitacora_detalle d ON d.solicitud_id = b.id
      LEFT JOIN public.solicitud_segundo_nivel_detalle_contexto x ON x.detalle_id = d.id
      LEFT JOIN LATERAL (
        SELECT count(*) AS fichas, min(descripcion) AS descripcion, min(presentacion) AS presentacion
        FROM (
          SELECT DISTINCT NULLIF(TRIM(a.descripcion), '') AS descripcion,
                          NULLIF(TRIM(a.presentacion), '') AS presentacion
          FROM public.articulos a WHERE UPPER(TRIM(a.clave)) = d.clave
        ) textos
      ) a ON true
      LEFT JOIN LATERAL (
        SELECT count(*) AS fichas, min(COALESCE(NULLIF(TRIM(i.descripcion), ''), NULLIF(TRIM(i.nombre), ''))) AS descripcion
        FROM cnis.insumo i WHERE i.activo AND UPPER(TRIM(i.clave)) = d.clave
      ) i ON true
      WHERE b.id = $1::uuid AND v.origen = 'SOLICITUDES_V2' AND b.tipo_pedido = 'Ordinario'
      ORDER BY d.id
    `, [folio]);
    const cabecera = rows[0];
    if (!cabecera) return null;
    const { unidadId, operacionId, hospital, cluesimb, capturista, periodo } = cabecera;
    const articulos = rows.map(fila => {
      const { clave, descripcion, presentacion, tipoInsumo, perteneceUniverso } = fila;
      const cantidad = Number(fila.cantidad);
      const cpm = fila.cpm === null ? null : Number(fila.cpm);
      if (typeof perteneceUniverso !== 'boolean' || !/^[0-9]+(?:\.0+)?$/.test(fila.cantidad)
        || !Number.isSafeInteger(cantidad) || cantidad < 1
        || (cpm !== null && !Number.isFinite(cpm))) {
        throw new Error('El detalle registrado de Segundo Nivel está incompleto o es inválido.');
      }
      return { clave, descripcion, presentacion, tipoInsumo, perteneceUniverso, cantidad, cpm };
    });
    return { folio: cabecera.folio, unidadId, operacionId, hospital, cluesimb, capturista, periodo, articulos };
  }
}
