import { conectarAbasto, consultaAbasto, procesarAbasto } from '../helpers/abasto-perf';
import { pool } from '../db/pool';
import { validarRangoFechasMatriz } from './concentrado-primer-nivel.service';
import { Almacen, calcularMatrizHospitalariaJurisdiccional, HospitalMatriz, RelacionMatriz } from './matriz-hospitalaria-calculo';

type Adscripcion = {
  jurisdiccion: NonNullable<HospitalMatriz['jurisdiccion']>;
  almacen: Almacen | null;
};
export type AdscripcionesHospitalarias = ReadonlyMap<number, Adscripcion & { clues: string }>;

// Adscripciones explícitas de hospitalesData.ts y unidadesData.ts en solicitudes-app.
// El almacén es una referencia para la estimación de la matriz.
const adscripcionesCatalogo = new Map<string, Adscripcion>();
for (const [jurisdiccion, almacen, claves] of [
  ['Ensenada', 'AZE', ['BCIMB000010', 'BCIMB001656']],
  ['Mexicali', 'AZM', ['BCIMB000623', 'BCIMB000355', 'BCIMB001702', 'BCIMB001726', 'BCIMB001714']],
  ['Tijuana', 'AZT', ['BCIMB000676', 'BCIMB001422', 'BCIMB000734', 'BCIMB001796', 'BCIMB001352', 'BCIMB001282']],
] as const) {
  for (const clues of claves) adscripcionesCatalogo.set(clues, { jurisdiccion, almacen });
}

export async function leerMatrizHospitalariaJurisdiccional(
  input: { desde?: unknown; hasta?: unknown }, db: Pick<typeof pool, 'connect'> = pool,
  adscripciones?: AdscripcionesHospitalarias,
) {
  const window = validarRangoFechasMatriz(input.desde, input.hasta);
  const cliente = await conectarAbasto(db);
  try {
    await consultaAbasto(cliente, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: demanda } = await consultaAbasto<{
      id: number; clues: string; nombre: string; municipio: string; clave: string; piezas: string;
    }>(cliente, `
      WITH folios AS (
        SELECT DISTINCT b.id AS folio, u.id, upper(trim(u.cluesimb)) AS clues,
               u.nombre, coalesce(m.nombre_municipio, '') AS municipio
        FROM public.solicitud_bitacora b
        JOIN public.solicitud_segundo_nivel_contexto v ON v.solicitud_id = b.id
        JOIN public.unidad_medica u ON u.id = v.unidad_medica_id
          AND upper(trim(u.cluesimb)) = upper(trim(b.cluesimb))
        LEFT JOIN public.localidad l ON l.id = u.localidad_id
        LEFT JOIN public.municipio m ON m.id = l.municipio_id
        WHERE v.origen = 'SOLICITUDES_V2'
          AND NOT EXISTS (
            SELECT 1 FROM public.unidad_medica duplicada
            WHERE duplicada.id <> u.id AND upper(trim(duplicada.cluesimb)) = upper(trim(u.cluesimb))
          )
          AND b.created_at >= ($1::date::timestamp AT TIME ZONE 'America/Tijuana')
          AND b.created_at < (($2::date + 1)::timestamp AT TIME ZONE 'America/Tijuana')
      )
      SELECT f.id, f.clues, f.nombre, f.municipio, upper(trim(d.clave)) AS clave,
             sum(d.cantidad)::text AS piezas
      FROM folios f JOIN public.solicitud_bitacora_detalle d ON d.solicitud_id = f.folio
      WHERE d.cantidad > 0 AND nullif(trim(d.clave), '') IS NOT NULL AND nullif(f.clues, '') IS NOT NULL
      GROUP BY f.id, f.clues, f.nombre, f.municipio, upper(trim(d.clave))
    `, [window.desde, window.hasta]);
    const originales = [...new Set(demanda.map(f => f.clave))];
    const { rows: relaciones } = await consultaAbasto<RelacionMatriz>(cliente, `
      SELECT upper(trim(clave)) AS clave, upper(trim(sustituto)) AS sustituto, factor::text AS factor
      FROM public.homologos
      WHERE upper(trim(clave)) = ANY($1::text[]) OR upper(trim(sustituto)) = ANY($1::text[])
    `, [originales]);
    const claves = [...new Set([...originales, ...relaciones.flatMap(f => [f.clave, f.sustituto])])];
    const { rows: inventario } = await consultaAbasto<{
      clave: string; almacen: Almacen; saldo: string; corte: Date | null;
    }>(cliente, `
      WITH referencias(almacen, clues) AS (
        VALUES ('AZM', 'BCIMB001405'), ('AZT', 'BCIMB001335'), ('AZE', 'BCIMB001340')
      ), verificadas AS (
        SELECT r.* FROM referencias r
        WHERE (SELECT count(*) FROM public.unidad_medica u WHERE upper(trim(u.cluesimb)) = r.clues) = 1
          AND EXISTS (
            SELECT 1 FROM public.v_unidad_medica_detalle d
            WHERE upper(trim(d.cluesimb)) = r.clues AND upper(trim(d.tipo_unidad)) = 'ALMACENES'
          )
      )
      SELECT upper(trim(t.clave_cnis)) AS clave, v.almacen,
             sum(t.existencia)::text AS saldo, max(t.cargado_en) AS corte
      FROM verificadas v JOIN public.tmp_existencias t ON upper(trim(t.cluesimb)) = v.clues
      WHERE upper(trim(t.clave_cnis)) = ANY($1::text[])
      GROUP BY v.almacen, upper(trim(t.clave_cnis))
    `, [claves]);
    const { rows: fichas } = await consultaAbasto<{ clave: string; descripcion: string | null; tipo: string }>(cliente, `
      SELECT k.clave, coalesce(i.descripcion, i.nombre, a.descripcion) AS descripcion,
             CASE
               WHEN split_part(k.clave, '.', 1) = '010' THEN 'MEDICAMENTO'
               WHEN split_part(k.clave, '.', 1) IN ('060','070','080','160','180','200','204','254','311','531','537')
                 THEN 'MATERIAL DE CURACION'
               WHEN upper(i.categoria) LIKE '%MEDICAMENTO%' THEN 'MEDICAMENTO'
               WHEN upper(i.categoria) LIKE '%MATERIAL%CURACI%' THEN 'MATERIAL DE CURACION'
               ELSE 'SIN CLASIFICAR'
             END AS tipo
      FROM unnest($1::text[]) AS k(clave)
      LEFT JOIN LATERAL (
        SELECT nullif(trim(descripcion), '') AS descripcion, nullif(trim(nombre), '') AS nombre, categoria
        FROM cnis.insumo i WHERE upper(trim(i.clave)) = k.clave
        ORDER BY activo DESC, id DESC LIMIT 1
      ) i ON true
      LEFT JOIN LATERAL (
        SELECT nullif(trim(descripcion), '') AS descripcion FROM public.articulos a
        WHERE upper(trim(a.clave)) = k.clave ORDER BY id DESC LIMIT 1
      ) a ON true
    `, [claves]);
    await consultaAbasto(cliente, 'COMMIT');
    const porClave = new Map(fichas.map(f => [f.clave, f]));
    const cortes: Record<Almacen, string | null> = { AZM: null, AZT: null, AZE: null };
    for (const fila of inventario) {
      const fecha = fila.corte?.toISOString();
      if (fecha && (!cortes[fila.almacen] || fecha > cortes[fila.almacen]!)) cortes[fila.almacen] = fecha;
    }
    return {
      window, generadoEn: new Date().toISOString(), cortes,
      celdas: procesarAbasto(() => calcularMatrizHospitalariaJurisdiccional(
        demanda.map(({ id, clues, nombre, municipio, clave, piezas }) => {
          const adscripcion = adscripciones?.get(id);
          const verificada = adscripciones
            ? (adscripcion?.clues.trim().toUpperCase() === clues ? adscripcion : undefined)
            : adscripcionesCatalogo.get(clues);
          return {
            hospital: { id, clues, nombre, municipio, jurisdiccion: verificada?.jurisdiccion ?? null,
              almacen: verificada?.almacen ?? null },
            clave, directa: Number(piezas),
            descripcion: porClave.get(clave)?.descripcion ?? null, tipo: porClave.get(clave)?.tipo ?? 'SIN CLASIFICAR',
          };
        }),
        inventario,
        relaciones, fichas,
      )),
    };
  } catch (error) {
    await consultaAbasto(cliente, 'ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    cliente.release();
  }
}
