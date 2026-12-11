import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';
import type { Pool, QueryResultRow } from 'pg';

type Operacion = 'listado' | 'exportacion' | 'matriz' | 'conciliacion';
type Proceso = 'existencias' | 'entradas' | 'salidas' | 'traspasos' | 'citas' | 'ib-onco'
  | 'inventario-unidad' | 'inventario-unidad-detalle' | 'inventario-almacenes'
  | 'inventario-consolidado' | 'catalogo-existencias' | 'inventario-lectura-consolidada';
type OperacionProceso = 'inicializacion' | 'lote' | 'actualizacion' | 'lectura';
type Etapa = 'procesamiento' | 'xlsx' | 'httpExterna' | 'csv' | 'escrituraPostgres';
type EstadoUnidad = 'completada' | 'fallida';
type FaseSql1N = 'corte' | 'almacenes' | 'centros' | 'solicitudesA' | 'detalleCnis'
  | 'salidasB' | 'contextoProgramatico' | 'catalogoProgramatico';
type FaseProceso1N = 'preparacion' | 'conciliacion' | 'desgloseProgramatico' | 'sustituciones' | 'respuestaJson';
type Fase1N = FaseSql1N | FaseProceso1N | 'homologos';
type FaseSql2N = 'corte' | 'almacenes' | 'hospitales' | 'solicitudesA' | 'detalleCnis' | 'salidasB' | 'citasB';
type Fase2N = FaseSql2N | Exclude<FaseProceso1N, 'desgloseProgramatico'> | 'homologos';
type FaseSurtimiento = Fase1N | Fase2N;
type Volumen1N = 'cabeceras' | 'detallePorFolioClave' | 'gruposSas' | 'filasConciliadas'
  | 'filasSinSolicitud' | 'incidencias' | 'candidatosHomologos' | 'propuestas' | 'filasProgramaticas';
type Volumen2N = Exclude<Volumen1N, 'filasProgramaticas' | 'candidatosHomologos'>
  | 'registrosCitas' | 'faltantes' | 'relacionesHomologas';
type Medicion = {
  consultas: number;
  comandosTransaccion: number;
  sqlMs: number;
  conexionesExplicitas: number;
  esperaPoolMs: number;
  etapasMs: Partial<Record<Etapa, number>>;
  bandaFilasAceptadas?: string;
  unidades?: { indice: number; estado: EstadoUnidad; sinFilas: boolean }[];
  fasesSurtimiento1NMs?: Partial<Record<Fase1N, number>>;
  bandasSurtimiento1N?: Partial<Record<Volumen1N, string>>;
  fasesSurtimiento2NMs?: Partial<Record<Fase2N, number>>;
  bandasSurtimiento2N?: Partial<Record<Volumen2N, string>>;
};

const contexto = new AsyncLocalStorage<Medicion>();
const memoria = () => {
  const { rss, heapUsed, external } = process.memoryUsage();
  return { rss, heapUsed, external };
};

export function instrumentarAbasto(nivel: 1 | 2, operacion: Operacion): RequestHandler;
export function instrumentarAbasto(proceso: Proceso, operacion: OperacionProceso): RequestHandler;
export function instrumentarAbasto(ambito: 1 | 2 | Proceso, operacion: Operacion | OperacionProceso): RequestHandler {
  return (req, res, next) => {
    if (process.env.ABASTO_PERF_METRICS !== '1') return next();
    const inicio = performance.now();
    const nivel = typeof ambito === 'number' ? ambito : undefined;
    const proceso = typeof ambito === 'string' ? ambito : undefined;
    const formato = operacion === 'matriz' && nivel === 2 && req.query.formato === 'xlsx' ? 'xlsx' : 'json';
    const pagina = operacion === 'listado'
      ? (typeof req.query.page === 'string' && parseInt(req.query.page, 10) > 1 ? 'posterior' : 'primera')
      : undefined;
    const memoriaInicio = operacion === 'exportacion' || operacion === 'matriz'
      || proceso === 'inventario-lectura-consolidada' ? memoria() : undefined;
    const medicion: Medicion = {
      consultas: 0, comandosTransaccion: 0, sqlMs: 0, conexionesExplicitas: 0, esperaPoolMs: 0, etapasMs: {},
    };
    const registrar = (resultado: 'terminada' | 'interrumpida') => {
      res.off('finish', alTerminar);
      res.off('close', alCerrar);
      try {
        const longitud = res.getHeader('content-length');
        const estadoHttp = res.headersSent ? res.statusCode : undefined;
        const resumenUnidades = medicion.unidades?.reduce((resumen, unidad) => {
          if (unidad.estado === 'fallida') resumen.fallidas++;
          else if (unidad.sinFilas) resumen.confirmadasSinFilas++;
          else resumen.confirmadasConFilas++;
          return resumen;
        }, { fallidas: 0, confirmadasSinFilas: 0, confirmadasConFilas: 0 });
        const error = !proceso ? undefined : resultado === 'interrumpida' ? 'interrupcion'
          : estadoHttp === 207 ? 'fallo_en_unidades'
            : (estadoHttp ?? 0) >= 500 ? 'servicio'
              : (estadoHttp ?? 0) >= 400 ? 'solicitud' : undefined;
        console.info(JSON.stringify({
          evento: 'abasto_performance', nivel, proceso, operacion, formato, pagina, resultado, error,
          estadoHttp,
          totalMs: performance.now() - inicio,
          ...medicion,
          resumenUnidades,
          bytesContenido: typeof longitud === 'string' || typeof longitud === 'number' ? Number(longitud) : undefined,
          memoriaInicio,
          memoriaFin: memoriaInicio ? memoria() : undefined,
        }));
      } catch {
        // La telemetría no interviene en el resultado institucional.
      }
    };
    const alTerminar = () => registrar('terminada');
    const alCerrar = () => registrar('interrumpida');
    res.once('finish', alTerminar);
    res.once('close', alCerrar);
    contexto.run(medicion, next);
  };
}

export function registrarFilasAceptadas(filas: number): void {
  const medicion = contexto.getStore();
  if (!medicion) return;
  medicion.bandaFilasAceptadas = bandaVolumen(filas);
}

function bandaVolumen(filas: number): string {
  return filas === 0 ? '0' : filas <= 100 ? '1-100'
    : filas <= 500 ? '101-500' : filas <= 1000 ? '501-1000' : filas <= 2000 ? '1001-2000' : '2001+';
}

export function registrarUnidadOnco(indice: number, estado: EstadoUnidad, sinFilas = false): void {
  const medicion = contexto.getStore();
  if (medicion) (medicion.unidades ??= []).push({ indice, estado, sinFilas });
}

export function consultaAbasto<R extends QueryResultRow = any>(
  db: Pick<Pool, 'query'>, sql: string, valores?: unknown[],
  fase?: FaseSql1N | FaseSql2N, nivel: 1 | 2 = 1,
) {
  const medicion = contexto.getStore();
  if (!medicion) return db.query<R>(sql, valores);
  if (/^\s*(BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)) medicion.comandosTransaccion++;
  else medicion.consultas++;
  const inicio = performance.now();
  return db.query<R>(sql, valores).finally(() => {
    const duracion = performance.now() - inicio;
    medicion.sqlMs += duracion;
    if (fase) registrarFaseSurtimiento(medicion, fase, duracion, nivel);
  });
}

function registrarFaseSurtimiento(medicion: Medicion, fase: FaseSurtimiento, duracion: number, nivel: 1 | 2): void {
  const fases: Partial<Record<FaseSurtimiento, number>> = nivel === 1
    ? (medicion.fasesSurtimiento1NMs ??= {}) : (medicion.fasesSurtimiento2NMs ??= {});
  fases[fase] = (fases[fase] ?? 0) + duracion;
}

export function registrarVolumen1N(volumen: Partial<Record<Volumen1N, number>>): void {
  const medicion = contexto.getStore();
  if (!medicion) return;
  const bandas = medicion.bandasSurtimiento1N ??= {};
  for (const clave of Object.keys(volumen) as Volumen1N[]) {
    bandas[clave] = bandaVolumen(volumen[clave]!);
  }
}

export function registrarVolumen2N(volumen: Partial<Record<Volumen2N, number>>): void {
  const medicion = contexto.getStore();
  if (!medicion) return;
  const bandas = medicion.bandasSurtimiento2N ??= {};
  for (const clave of Object.keys(volumen) as Volumen2N[]) {
    bandas[clave] = bandaVolumen(volumen[clave]!);
  }
}

export function medirHomologos1N<T>(trabajo: () => Promise<T>): Promise<T> {
  return medirHomologosSurtimiento(trabajo, 1);
}

export async function medirHomologosSurtimiento<T>(trabajo: () => Promise<T>, nivel: 1 | 2): Promise<T> {
  const medicion = contexto.getStore();
  if (!medicion) return trabajo();
  const inicio = performance.now();
  try {
    return await trabajo();
  } finally {
    registrarFaseSurtimiento(medicion, 'homologos', performance.now() - inicio, nivel);
  }
}

export function conectarAbasto(db: Pick<Pool, 'connect'>) {
  const medicion = contexto.getStore();
  if (!medicion) return db.connect();
  medicion.conexionesExplicitas++;
  const inicio = performance.now();
  return db.connect().finally(() => { medicion.esperaPoolMs += performance.now() - inicio; });
}

export function procesarAbasto<T>(
  trabajo: () => T, etapa: 'procesamiento' | 'csv' = 'procesamiento',
  fase?: FaseProceso1N, nivel: 1 | 2 = 1,
): T {
  const medicion = contexto.getStore();
  if (!medicion) return trabajo();
  const inicio = performance.now();
  try {
    return trabajo();
  } finally {
    const duracion = performance.now() - inicio;
    if (fase) registrarFaseSurtimiento(medicion, fase, duracion, nivel);
    if (fase !== 'respuestaJson') medicion.etapasMs[etapa] = (medicion.etapasMs[etapa] ?? 0) + duracion;
  }
}

export function generarXlsxAbasto<T>(trabajo: () => Promise<T>): Promise<T> {
  return medirEtapaAbasto('xlsx', trabajo);
}

export async function medirEtapaAbasto<T>(
  etapa: 'xlsx' | 'httpExterna' | 'escrituraPostgres', trabajo: () => Promise<T>,
): Promise<T> {
  const medicion = contexto.getStore();
  if (!medicion) return trabajo();
  const inicio = performance.now();
  try {
    return await trabajo();
  } finally {
    medicion.etapasMs[etapa] = (medicion.etapasMs[etapa] ?? 0) + performance.now() - inicio;
  }
}
