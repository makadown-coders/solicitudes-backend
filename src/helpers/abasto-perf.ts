import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';
import type { Pool, QueryResultRow } from 'pg';

type Operacion = 'listado' | 'exportacion' | 'matriz' | 'conciliacion';
type Etapa = 'procesamiento' | 'xlsx';
type Medicion = {
  consultas: number;
  comandosTransaccion: number;
  sqlMs: number;
  conexionesExplicitas: number;
  esperaPoolMs: number;
  etapasMs: Partial<Record<Etapa, number>>;
};

const contexto = new AsyncLocalStorage<Medicion>();
const memoria = () => {
  const { rss, heapUsed, external } = process.memoryUsage();
  return { rss, heapUsed, external };
};

export function instrumentarAbasto(nivel: 1 | 2, operacion: Operacion): RequestHandler {
  return (req, res, next) => {
    if (process.env.ABASTO_PERF_METRICS !== '1') return next();
    const inicio = performance.now();
    const formato = operacion === 'matriz' && nivel === 2 && req.query.formato === 'xlsx' ? 'xlsx' : 'json';
    const pagina = operacion === 'listado'
      ? (typeof req.query.page === 'string' && parseInt(req.query.page, 10) > 1 ? 'posterior' : 'primera')
      : undefined;
    const memoriaInicio = operacion === 'exportacion' || operacion === 'matriz' ? memoria() : undefined;
    const medicion: Medicion = {
      consultas: 0, comandosTransaccion: 0, sqlMs: 0, conexionesExplicitas: 0, esperaPoolMs: 0, etapasMs: {},
    };
    const registrar = (resultado: 'terminada' | 'interrumpida') => {
      res.off('finish', alTerminar);
      res.off('close', alCerrar);
      const longitud = res.getHeader('content-length');
      console.info(JSON.stringify({
        evento: 'abasto_performance', nivel, operacion, formato, pagina, resultado,
        estadoHttp: res.headersSent ? res.statusCode : undefined,
        totalMs: performance.now() - inicio,
        ...medicion,
        bytesContenido: typeof longitud === 'string' || typeof longitud === 'number' ? Number(longitud) : undefined,
        memoriaInicio,
        memoriaFin: memoriaInicio ? memoria() : undefined,
      }));
    };
    const alTerminar = () => registrar('terminada');
    const alCerrar = () => registrar('interrumpida');
    res.once('finish', alTerminar);
    res.once('close', alCerrar);
    contexto.run(medicion, next);
  };
}

export function consultaAbasto<R extends QueryResultRow = any>(db: Pick<Pool, 'query'>, sql: string, valores?: unknown[]) {
  const medicion = contexto.getStore();
  if (!medicion) return db.query<R>(sql, valores);
  if (/^\s*(BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)) medicion.comandosTransaccion++;
  else medicion.consultas++;
  const inicio = performance.now();
  return db.query<R>(sql, valores).finally(() => { medicion.sqlMs += performance.now() - inicio; });
}

export function conectarAbasto(db: Pick<Pool, 'connect'>) {
  const medicion = contexto.getStore();
  if (!medicion) return db.connect();
  medicion.conexionesExplicitas++;
  const inicio = performance.now();
  return db.connect().finally(() => { medicion.esperaPoolMs += performance.now() - inicio; });
}

export function procesarAbasto<T>(trabajo: () => T): T {
  const medicion = contexto.getStore();
  if (!medicion) return trabajo();
  const inicio = performance.now();
  try {
    return trabajo();
  } finally {
    medicion.etapasMs.procesamiento = (medicion.etapasMs.procesamiento ?? 0) + performance.now() - inicio;
  }
}

export async function generarXlsxAbasto<T>(trabajo: () => Promise<T>): Promise<T> {
  const medicion = contexto.getStore();
  if (!medicion) return trabajo();
  const inicio = performance.now();
  try {
    return await trabajo();
  } finally {
    medicion.etapasMs.xlsx = performance.now() - inicio;
  }
}
