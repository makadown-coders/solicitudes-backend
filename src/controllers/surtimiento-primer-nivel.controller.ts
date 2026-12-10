import { Request, Response } from 'express';
import { analizar } from '../services/surtimiento-primer-nivel.service';
import { procesarAbasto } from '../helpers/abasto-perf';
import { RangoFechas, ZonaAlmacen } from '../models/solicitudes/primer-nivel/Surtimiento';

const ZONAS_VALIDAS: ZonaAlmacen[] = ['AZM', 'AZT', 'AZE'];

function fecha(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return Number.isFinite(d.valueOf()) && d.toISOString().slice(0, 10) === s;
}

function rangoValido(r: unknown): r is RangoFechas {
  if (!r || typeof r !== 'object') return false;
  const { desde, hasta } = r as Record<string, unknown>;
  return fecha(desde) && fecha(hasta) && desde <= hasta;
}

export async function analizarSurtimiento(req: Request, res: Response) {
  const q = req.body;
  if (
    !q
    || !rangoValido(q.ventanaSolicitudes)
    || !rangoValido(q.ventanaSalidas)
    || !Array.isArray(q.zonas)
    || !q.zonas.length
    || q.zonas.length > 3
    || !q.zonas.every((z: unknown): z is ZonaAlmacen => typeof z === 'string' && ZONAS_VALIDAS.includes(z as ZonaAlmacen))
    || new Set(q.zonas).size !== q.zonas.length
  ) {
    res.status(400).json({ error: 'Revise la Ventana A (Solicitudes), la Ventana B (Salidas SAS) y los almacenes seleccionados.' });
    return;
  }
  try {
    const informe = await analizar({
      ventanaSolicitudes: { desde: q.ventanaSolicitudes.desde, hasta: q.ventanaSolicitudes.hasta },
      ventanaSalidas: { desde: q.ventanaSalidas.desde, hasta: q.ventanaSalidas.hasta },
      zonas: q.zonas,
    });
    procesarAbasto(() => res.json(informe), 'procesamiento', 'respuestaJson');
  } catch (e) {
    res.status(e instanceof RangeError ? 400 : 500).json({
      error: e instanceof RangeError ? e.message : 'No fue posible consultar los registros de abasto.',
    });
  }
}
