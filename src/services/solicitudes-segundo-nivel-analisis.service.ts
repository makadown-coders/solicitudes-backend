import type { SolicitudSegundoNivelParaExcel } from './solicitudes-segundo-nivel-excel';

const ALMACENES = ['AZM', 'AZT', 'AZE'] as const;
type Almacen = typeof ALMACENES[number];
type Direccion = 'DIRECTA' | 'INVERSA';

export interface ConsultaAnalisisSegundoNivel {
  query<Fila>(sql: string, parametros: [number] | [string[]]): Promise<{ rows: Fila[] }>;
}

type SolicitudValidada = Pick<SolicitudSegundoNivelParaExcel, 'articulos'> & { readonly unidadId: number };

type Saldo =
  | { estado: 'DISPONIBLE'; existencia: number; ultimaCargaObservada: string | null }
  | { estado: 'SIN_REGISTROS' | 'ERROR_CONSULTA'; existencia: null; ultimaCargaObservada: null };

type Referencia = { criterio: 'GEOGRAFICO_REFERENCIAL'; almacen: Almacen }
  | { criterio: 'NO_DISPONIBLE'; almacen: null };

type Relacion = {
  clave: string; candidato: string; factorOriginal: string; direccion: Direccion;
  descripcion: string | null; presentacion: string | null;
};

const SQL_REFERENCIA = `
  SELECT CASE
    WHEN UPPER(TRIM(um.cluesimb)) = 'BCIMB000133' THEN 'AZM'
    WHEN UPPER(COALESCE(vumd.nombre_municipio, '')) SIMILAR TO '%(TIJUANA|TECATE|PLAYAS DE ROSARITO)%' THEN 'AZT'
    WHEN UPPER(COALESCE(vumd.nombre_municipio, '')) SIMILAR TO '%(MEXICALI|SAN FELIPE)%' THEN 'AZM'
    WHEN UPPER(COALESCE(vumd.nombre_municipio, '')) SIMILAR TO '%(ENSENADA|SAN QUINTIN|SAN QUINTÍN)%' THEN 'AZE'
    ELSE NULL END AS almacen
  FROM public.unidad_medica um
  LEFT JOIN public.v_unidad_medica_detalle vumd
    ON UPPER(TRIM(vumd.cluesimb)) = UPPER(TRIM(um.cluesimb))
  WHERE um.id = $1
`;

const SQL_EXISTENCIAS = `
  WITH etiquetas AS (
    SELECT UPPER(TRIM(cluesimb)) AS cluesimb,
           UPPER(CONCAT_WS(' ', nombre_de_unidad, nombre_municipio, alias_sas, cluesimb)) AS etiqueta
    FROM public.v_unidad_medica_detalle
    WHERE tipo_unidad = 'ALMACENES' AND NULLIF(TRIM(cluesimb), '') IS NOT NULL
  ), clasificacion AS (
    SELECT cluesimb, almacen
    FROM etiquetas
    CROSS JOIN (VALUES ('AZM', '%(MEXICALI|AZM)%'), ('AZT', '%(TIJUANA|AZT)%'),
                       ('AZE', '%(ENSENADA|AZE)%')) AS zonas(almacen, patron)
    WHERE etiqueta SIMILAR TO patron
  ), almacenes AS (
    SELECT cluesimb, MIN(almacen) AS almacen
    FROM clasificacion GROUP BY cluesimb HAVING COUNT(DISTINCT almacen) = 1
  )
  SELECT UPPER(TRIM(t.clave_cnis)) AS clave, a.almacen,
         SUM(t.existencia)::text AS existencia, MAX(t.cargado_en) AS "ultimaCargaObservada"
  FROM public.tmp_existencias t
  JOIN almacenes a ON a.cluesimb = UPPER(TRIM(t.cluesimb))
  WHERE UPPER(TRIM(t.clave_cnis)) = ANY($1::text[])
  GROUP BY UPPER(TRIM(t.clave_cnis)), a.almacen
`;

// Se conserva el factor almacenado en ambos sentidos para comparar razones sin redondear el inverso.
const SQL_HOMOLOGOS = `
  WITH aristas AS (
    SELECT UPPER(TRIM(clave)) AS clave, UPPER(TRIM(sustituto)) AS candidato,
           factor::text AS "factorOriginal", 'DIRECTA' AS direccion
    FROM public.homologos WHERE UPPER(TRIM(clave)) = ANY($1::text[])
    UNION
    SELECT UPPER(TRIM(sustituto)), UPPER(TRIM(clave)), factor::text, 'INVERSA'
    FROM public.homologos WHERE UPPER(TRIM(sustituto)) = ANY($1::text[])
  ),
  candidatos AS (SELECT DISTINCT candidato FROM aristas),
  art_dist AS (
    SELECT DISTINCT UPPER(TRIM(a.clave)) AS clave,
           NULLIF(TRIM(a.descripcion), '') AS descripcion,
           NULLIF(TRIM(a.presentacion), '') AS presentacion
    FROM public.articulos a
    JOIN candidatos c ON UPPER(TRIM(a.clave)) = c.candidato
  ),
  art_agg AS (
    SELECT clave, COUNT(*) AS fichas, MIN(descripcion) AS descripcion, MIN(presentacion) AS presentacion
    FROM art_dist GROUP BY clave
  ),
  ins_agg AS (
    SELECT UPPER(TRIM(i.clave)) AS clave, COUNT(*) AS fichas,
           MIN(COALESCE(NULLIF(TRIM(i.descripcion), ''), NULLIF(TRIM(i.nombre), ''))) AS descripcion
    FROM cnis.insumo i
    JOIN candidatos c ON UPPER(TRIM(i.clave)) = c.candidato
    WHERE i.activo
    GROUP BY UPPER(TRIM(i.clave))
  )
  SELECT e.*, CASE WHEN COALESCE(a.fichas, 0) <= 1 AND COALESCE(i.fichas, 0) <= 1
                   THEN COALESCE(a.descripcion, i.descripcion) END AS descripcion,
              CASE WHEN COALESCE(a.fichas, 0) = 1 AND COALESCE(i.fichas, 0) <= 1
                   THEN a.presentacion END AS presentacion
  FROM aristas e
  LEFT JOIN art_agg a ON a.clave = e.candidato
  LEFT JOIN ins_agg i ON i.clave = e.candidato
  ORDER BY e.clave, e.candidato, e.direccion, e."factorOriginal"
`;

function leerFactor(original: string, direccion: Direccion) {
  if (!/^\d+(?:\.\d+)?$/.test(original)) return null;
  const [entero, decimales = ''] = original.split('.');
  const numerador = BigInt(entero + decimales);
  const denominador = BigInt(`1${'0'.repeat(decimales.length)}`);
  if (numerador === BigInt(0)) return null;
  const [n, d] = direccion === 'DIRECTA' ? [numerador, denominador] : [denominador, numerador];
  const factor = Number(n) / Number(d);
  return Number.isFinite(factor) && factor > 0 ? { n, d, factor } : null;
}

export default class SolicitudesSegundoNivelAnalisisService {
  constructor(private readonly consulta: ConsultaAnalisisSegundoNivel) {}

  private async obtenerReferencia(unidadId: number): Promise<Referencia> {
    // Misma regla geográfica que UniversosAbastoService; sin usar el total como alternativa.
    const { rows } = await this.consulta.query<{ almacen: Almacen | null }>(SQL_REFERENCIA, [unidadId]);
    const opciones = new Set(rows.map(({ almacen }) => almacen));
    const almacen = rows[0]?.almacen;
    return almacen && opciones.size === 1 ? { criterio: 'GEOGRAFICO_REFERENCIAL', almacen }
      : { criterio: 'NO_DISPONIBLE', almacen: null };
  }

  private async consultarHomologos(claves: string[]) {
    const { rows } = await this.consulta.query<Relacion>(SQL_HOMOLOGOS, [claves]);
    const grupos = new Map<string, Array<Relacion & NonNullable<ReturnType<typeof leerFactor>>>>();
    for (const relacion of rows) {
      if (!relacion.candidato || relacion.clave === relacion.candidato) continue;
      const razon = leerFactor(relacion.factorOriginal, relacion.direccion);
      if (!razon) continue;
      const id = JSON.stringify([relacion.clave, relacion.candidato]);
      const grupo = grupos.get(id) ?? [];
      grupo.push({ ...relacion, ...razon });
      grupos.set(id, grupo);
    }
    return [...grupos.values()].map(grupo => {
      const [primera] = grupo;
      const { clave, candidato, descripcion, presentacion } = primera;
      const factores = grupo.filter((a, indice) => grupo.findIndex(b => a.n * b.d === b.n * a.d) === indice);
      const contradictoria = factores.length > 1;
      return {
        clave, candidato, descripcion, presentacion,
        estado: contradictoria ? 'REVISAR_FACTORES_CONTRADICTORIOS' as const : 'RELACION_POTENCIAL' as const,
        factor: contradictoria ? null : primera.factor,
        factoresObservados: factores.map(({ factorOriginal, direccion }) => ({ factorOriginal, direccion })),
        direcciones: [...new Set(grupo.map(({ direccion }) => direccion))],
      };
    });
  }

  private async consultarExistencias(claves: string[]) {
    type Fila = { clave: string; almacen: Almacen; existencia: string; ultimaCargaObservada: Date | string | null };
    const consultadoEn = new Date().toISOString();
    const observado = new Map<string, Partial<Record<Almacen, Saldo>>>();
    const ultimaCargaPorAlmacen: Record<Almacen, string | null> = { AZM: null, AZT: null, AZE: null };
    let error = false;
    try {
      const { rows } = await this.consulta.query<Fila>(SQL_EXISTENCIAS, [claves]);
      for (const fila of rows) {
        if (typeof fila.existencia !== 'string' || !fila.existencia.trim()) throw new Error('Saldo de inventario ausente.');
        const existencia = Number(fila.existencia);
        const fecha = fila.ultimaCargaObservada ? new Date(fila.ultimaCargaObservada).toISOString() : null;
        if (!Number.isFinite(existencia)) throw new Error('Saldo de inventario no finito.');
        const saldos = observado.get(fila.clave) ?? {};
        saldos[fila.almacen] = { estado: 'DISPONIBLE', existencia, ultimaCargaObservada: fecha };
        observado.set(fila.clave, saldos);
        const anterior = ultimaCargaPorAlmacen[fila.almacen];
        if (fecha && (!anterior || fecha > anterior)) ultimaCargaPorAlmacen[fila.almacen] = fecha;
      }
    } catch {
      error = true;
      observado.clear();
      for (const almacen of ALMACENES) ultimaCargaPorAlmacen[almacen] = null;
    }
    const sinSaldo: Saldo = { estado: error ? 'ERROR_CONSULTA' : 'SIN_REGISTROS', existencia: null, ultimaCargaObservada: null };
    const inventarioPorClave = claves.map(clave => {
      const saldo = observado.get(clave);
      return { clave, almacenes: { AZM: saldo?.AZM ?? sinSaldo, AZT: saldo?.AZT ?? sinSaldo, AZE: saldo?.AZE ?? sinSaldo } };
    });
    return { consultadoEn, ultimaCargaPorAlmacen, inventarioPorClave };
  }

  async preparar(solicitud: SolicitudValidada) {
    const { unidadId, articulos } = solicitud;
    const claves = [...new Set(articulos.map(({ clave }) => clave))];
    const [referencia, homologos] = await Promise.all([
      this.obtenerReferencia(unidadId),
      this.consultarHomologos(claves),
    ]);
    const clavesInventario = [...new Set([...claves, ...homologos.map(({ candidato }) => candidato)])];
    const existencias = await this.consultarExistencias(clavesInventario);
    return { unidadId, articulos, referencia, homologos, ...existencias };
  }
}
