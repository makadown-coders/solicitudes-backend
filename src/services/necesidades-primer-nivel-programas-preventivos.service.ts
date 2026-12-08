import { pool } from '../db/pool';
import { ProgramaPreventivoDetalle } from '../models/solicitudes/programas-preventivos/ProgramaPreventivoDetalle';
import { ProgramaPreventivoInsumo } from '../models/solicitudes/programas-preventivos/ProgramaPreventivoInsumo';
import { ProgramaPreventivoSeccion } from '../models/solicitudes/programas-preventivos/ProgramaPreventivoSeccion';
import {
  ProgramaPreventivoResumen,
  ProgramasPreventivosResponse,
} from '../models/solicitudes/programas-preventivos/ProgramaPreventivoResumen';
import {
  ResolverProgramaPreventivoInput,
  ResolverProgramaPreventivoResult,
} from '../models/solicitudes/programas-preventivos/ResolverProgramaPreventivo';

type ProgramaRow = {
  id: number;
  codigo: string;
  nombre: string;
  descripcion: string | null;
  orden: number;
};

type ProgramaResumenRow = ProgramaRow & { total_insumos: string | number };

type InsumoRow = {
  clave: string;
  nombre: string;
  descripcion: string | null;
  presentacion: string | null;
  obligatorio: boolean;
  orden: number;
};

type ClaveSeccionRow = {
  seccion_codigo: string;
  seccion_nombre: string;
  seccion_descripcion: string | null;
  seccion_orden: number;
  clave: string;
};

export class ProgramaPreventivoNoEncontradoError extends Error {
  constructor() {
    super('Programa no disponible');
    this.name = 'ProgramaPreventivoNoEncontradoError';
  }
}

export class ProgramaPreventivoValidacionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProgramaPreventivoValidacionError';
  }
}

export default class NecesidadesPrimerNivelProgramasPreventivosService {
  async listar(cluesimbInput?: string): Promise<ProgramasPreventivosResponse> {
    console.info('resolviendo clues ', cluesimbInput);
    const unidadMedicaId = await this.resolverUnidadMedicaId(cluesimbInput);
    console.info('unidad medica id ', unidadMedicaId);
    const { rows } = await pool.query<ProgramaResumenRow>(`
      SELECT
        p.id,
        p.codigo,
        p.nombre,
        p.descripcion,
        p.orden::integer AS orden,
        COUNT(pc.clave) FILTER (WHERE pc.activo = true)::integer AS total_insumos
      FROM preventivos.programa p
      LEFT JOIN preventivos.programa_clave pc
        ON pc.programa_id = p.id
       AND pc.activo = true
       AND NOT EXISTS (
         SELECT 1
         FROM public.v_solicitud_primer_nivel_clave_excluida ex
         WHERE ex.clave = UPPER(TRIM(pc.clave))
       )
      WHERE p.activo = true
        AND (
          NOT EXISTS (
            SELECT 1
            FROM preventivos.programa_unidad pu
            WHERE pu.programa_id = p.id
          )
          OR (
            $1::integer IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM preventivos.programa_unidad pu
              WHERE pu.programa_id = p.id
                AND pu.unidad_medica_id = $1::integer
            )
          )
        )
      GROUP BY p.id, p.codigo, p.nombre, p.descripcion, p.orden
      HAVING COUNT(pc.clave) > 0
      ORDER BY p.orden, p.nombre
    `, [unidadMedicaId]);

    const items: ProgramaPreventivoResumen[] = rows.map(row => ({
      codigo: row.codigo,
      nombre: row.nombre,
      descripcion: row.descripcion,
      orden: Number(row.orden),
      totalInsumos: Number(row.total_insumos),
    }));
    console.info('programas encontrados ', items);
    return { items };
  }

  async obtenerDetalle(codigoInput: string, cluesimbInput?: string): Promise<ProgramaPreventivoDetalle | null> {
    const codigo = this.normalizarPrograma(codigoInput);
    if (!codigo) throw new ProgramaPreventivoValidacionError('programa requerido');

    const clues = String(cluesimbInput ?? '').trim().toUpperCase();
    const { rows: [programa] } = await pool.query<ProgramaRow & { insumos: InsumoRow[]; secciones: ClaveSeccionRow[] }>(`
      WITH unidad AS (
        ${this.consultaUnidadMedica('$2')}
      ), programa AS (
        ${this.consultaProgramaDisponible('(SELECT id FROM unidad)')}
      ), insumos AS (
      SELECT
        v.clave,
        COALESCE(NULLIF(TRIM(i.nombre), ''), 'Insumo del programa') AS nombre,
        v.descripcion,
        COALESCE(NULLIF(TRIM(v.presentacion), ''), a.presentacion) AS presentacion,
        v.obligatorio,
        v.orden::integer AS orden
      FROM preventivos.v_programa_insumo v
      JOIN programa p ON p.id = v.programa_id
      LEFT JOIN cnis.insumo i
        ON UPPER(TRIM(i.clave)) = UPPER(TRIM(v.clave))
       AND i.activo = true
      LEFT JOIN LATERAL (
        SELECT NULLIF(TRIM(art.presentacion), '') AS presentacion
        FROM public.articulos art
        WHERE UPPER(TRIM(art.clave)) = UPPER(TRIM(v.clave))
          AND NULLIF(TRIM(art.presentacion), '') IS NOT NULL
        ORDER BY art.id DESC
        LIMIT 1
      ) a ON true
      WHERE v.activo = true
        AND NOT EXISTS (
          SELECT 1
          FROM public.v_solicitud_primer_nivel_clave_excluida ex
          WHERE ex.clave = UPPER(TRIM(v.clave))
        )
      ), secciones AS (
      SELECT
        ps.codigo AS seccion_codigo,
        ps.nombre AS seccion_nombre,
        ps.descripcion AS seccion_descripcion,
        ps.orden::integer AS seccion_orden,
        UPPER(TRIM(pc.clave)) AS clave,
        pc.orden AS insumo_orden,
        pc.clave AS clave_original
      FROM preventivos.programa_seccion ps
      JOIN programa p ON p.id = ps.programa_id
      INNER JOIN preventivos.programa_clave_seccion pcs
        ON pcs.programa_id = ps.programa_id
       AND UPPER(TRIM(pcs.seccion_codigo)) = UPPER(TRIM(ps.codigo))
      INNER JOIN preventivos.programa_clave pc
        ON pc.programa_id = pcs.programa_id
       AND UPPER(TRIM(pc.clave)) = UPPER(TRIM(pcs.clave))
       AND pc.activo = true
      WHERE ps.activo = true
        AND NOT EXISTS (
          SELECT 1
          FROM public.v_solicitud_primer_nivel_clave_excluida ex
          WHERE ex.clave = UPPER(TRIM(pc.clave))
        )
      )
      SELECT p.*,
        COALESCE((SELECT json_agg(i ORDER BY i.orden, i.clave) FROM insumos i), '[]'::json) AS insumos,
        COALESCE((SELECT json_agg(s ORDER BY s.seccion_orden, s.seccion_codigo, s.insumo_orden, s.clave_original)
                  FROM secciones s), '[]'::json) AS secciones
      FROM programa p
    `, [codigo, clues]);
    if (!programa) return null;

    const insumos = programa.insumos.map(this.mapearInsumo);
    const secciones = this.mapearSecciones(programa.secciones, insumos);

    return {
      codigo: programa.codigo,
      nombre: programa.nombre,
      descripcion: programa.descripcion,
      insumos,
      ...(secciones.length ? { secciones } : {}),
    };
  }

  async resolver(input: ResolverProgramaPreventivoInput): Promise<ResolverProgramaPreventivoResult> {
    const codigo = this.normalizarPrograma(input?.programa);
    if (!codigo) throw new ProgramaPreventivoValidacionError('programa requerido');

    const unidadMedicaId = await this.resolverUnidadMedicaId(input?.cluesimb);
    const programa = await this.obtenerProgramaDisponibleParaUnidad(codigo, unidadMedicaId);
    if (!programa) throw new ProgramaPreventivoNoEncontradoError();

    if (!Array.isArray(input?.insumos) || input.insumos.length < 1 || input.insumos.length > 500) {
      throw new ProgramaPreventivoValidacionError('La lista debe contener entre 1 y 500 insumos');
    }

    const vistos = new Set<string>();
    const capturados = input.insumos.map((item, index) => {
      const clave = this.normalizarClavePreventiva(item?.clave);
      const cantidadRaw: unknown = item?.cantidad;
      const cantidad = Number(cantidadRaw);
      if (!clave) throw new ProgramaPreventivoValidacionError(`clave requerida en insumos[${index}]`);
      if (vistos.has(clave)) throw new ProgramaPreventivoValidacionError(`Clave duplicada en el programa: ${clave}`);
      vistos.add(clave);
      if (cantidadRaw === null || cantidadRaw === undefined
        || (typeof cantidadRaw === 'string' && cantidadRaw.trim() === '')
        || !Number.isFinite(cantidad) || !Number.isInteger(cantidad) || cantidad < 0 || cantidad > 99999) {
        throw new ProgramaPreventivoValidacionError(`Cantidad inválida para la clave ${clave}`);
      }
      return { clave, cantidad };
    });

    const claves = capturados.map(item => item.clave);
    const { rows } = await pool.query<{ clave: string }>(`
      SELECT UPPER(TRIM(pc.clave)) AS clave
      FROM preventivos.programa_clave pc
      WHERE pc.programa_id = $1
        AND pc.activo = true
        AND UPPER(TRIM(pc.clave)) = ANY($2::text[])
        AND NOT EXISTS (
          SELECT 1
          FROM public.v_solicitud_primer_nivel_clave_excluida ex
          WHERE ex.clave = UPPER(TRIM(pc.clave))
        )
    `, [programa.id, claves]);
    const permitidas = new Set(rows.map(row => row.clave));
    const ajenas = claves.filter(clave => !permitidas.has(clave));
    if (ajenas.length) {
      throw new ProgramaPreventivoValidacionError(`Claves inexistentes o no pertenecientes al programa ${codigo}: ${ajenas.slice(0, 5).join(', ')}`);
    }

    const articulos = capturados.filter(item => item.cantidad > 0);
    if (!articulos.length) throw new ProgramaPreventivoValidacionError('La lista no contiene insumos con cantidad mayor a cero');

    return {
      programa: { codigo: programa.codigo, nombre: programa.nombre },
      articulos,
      totalArticulos: articulos.length,
      listoParaEnviar: true,
    };
  }

  private async obtenerProgramaDisponibleParaUnidad(
    codigo: string,
    unidadMedicaId: number | null
  ): Promise<ProgramaRow | null> {
    const { rows } = await pool.query<ProgramaRow>(this.consultaProgramaDisponible('$2::integer'), [codigo, unidadMedicaId]);
    return rows[0] ?? null;
  }

  private consultaProgramaDisponible(unidad: '$2::integer' | '(SELECT id FROM unidad)'): string {
    return `
      SELECT p.id, p.codigo, p.nombre, p.descripcion, p.orden::integer AS orden
      FROM preventivos.programa p
      WHERE p.codigo = $1
        AND p.activo = true
        AND EXISTS (
          SELECT 1
          FROM preventivos.programa_clave pc
          WHERE pc.programa_id = p.id
            AND pc.activo = true
            AND NOT EXISTS (
              SELECT 1
              FROM public.v_solicitud_primer_nivel_clave_excluida ex
              WHERE ex.clave = UPPER(TRIM(pc.clave))
            )
        )
        AND (
          NOT EXISTS (
            SELECT 1
            FROM preventivos.programa_unidad pu
            WHERE pu.programa_id = p.id
          )
          OR (
            ${unidad} IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM preventivos.programa_unidad pu
              WHERE pu.programa_id = p.id
                AND pu.unidad_medica_id = ${unidad}
            )
          )
        )
      LIMIT 1
    `;
  }

  private async resolverUnidadMedicaId(cluesInput: unknown): Promise<number | null> {
    const clues = String(cluesInput ?? '').trim().toUpperCase();
    if (!clues) return null;
    const { rows } = await pool.query<{ id: number }>(this.consultaUnidadMedica('$1'), [clues]);
    return rows[0] ? Number(rows[0].id) : null;
  }

  private consultaUnidadMedica(parametro: '$1' | '$2'): string {
    return `
      SELECT id
      FROM public.unidad_medica
      WHERE ${parametro} <> ''
        AND (UPPER(TRIM(cluesimb)) = ${parametro} OR UPPER(TRIM(cluessa)) = ${parametro})
      ORDER BY CASE WHEN UPPER(TRIM(cluesimb)) = ${parametro} THEN 0 ELSE 1 END
      LIMIT 1
    `;
  }

  private mapearInsumo(row: InsumoRow): ProgramaPreventivoInsumo {
    return {
      clave: row.clave,
      nombre: row.nombre,
      descripcion: row.descripcion,
      presentacion: row.presentacion,
      obligatorio: Boolean(row.obligatorio),
      orden: Number(row.orden),
    };
  }

  private mapearSecciones(
    rows: ClaveSeccionRow[],
    insumos: ProgramaPreventivoInsumo[]
  ): ProgramaPreventivoSeccion[] {
    const insumosPorClave = new Map(insumos.map(insumo => [insumo.clave.trim().toUpperCase(), insumo]));
    const secciones = new Map<string, ProgramaPreventivoSeccion>();
    for (const row of rows) {
      const insumo = insumosPorClave.get(row.clave);
      if (!insumo) continue;
      let seccion = secciones.get(row.seccion_codigo);
      if (!seccion) {
        seccion = {
          codigo: row.seccion_codigo,
          nombre: row.seccion_nombre,
          descripcion: row.seccion_descripcion,
          orden: Number(row.seccion_orden),
          insumos: [],
        };
        secciones.set(row.seccion_codigo, seccion);
      }
      seccion.insumos.push(insumo);
    }
    return [...secciones.values()];
  }

  private normalizarPrograma(value: unknown): string {
    return String(value ?? '').trim().toUpperCase();
  }

  private normalizarClavePreventiva(value: unknown): string {
    return String(value ?? '').trim().toUpperCase();
  }
}
