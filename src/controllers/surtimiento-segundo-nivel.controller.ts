import { Request, Response } from 'express';
import { procesarAbasto } from '../helpers/abasto-perf';
import { analizarSurtimientoSegundoNivel } from '../services/surtimiento-segundo-nivel.service';
import { RangoFechas2N, ZonaAlmacen2N } from '../models/solicitudes/segundo-nivel/SurtimientoSegundoNivel';

const ZONAS_VALIDAS: ZonaAlmacen2N[] = ['AZM', 'AZT', 'AZE'];

function fechaValida(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return Number.isFinite(d.valueOf()) && d.toISOString().slice(0, 10) === s;
}

function rangoValido(r: unknown): r is RangoFechas2N {
  if (!r || typeof r !== 'object') return false;
  const { desde, hasta } = r as Record<string, unknown>;
  return fechaValida(desde) && fechaValida(hasta) && desde <= hasta;
}

export async function analizarSurtimiento2N(req: Request, res: Response): Promise<void> {
  const q = req.body;
  if (
    !q
    || !rangoValido(q.ventanaSolicitudes)
    || !rangoValido(q.ventanaSalidas)
    || !Array.isArray(q.zonas)
    || !q.zonas.length
    || q.zonas.length > 3
    || !q.zonas.every((z: unknown): z is ZonaAlmacen2N => typeof z === 'string' && ZONAS_VALIDAS.includes(z as ZonaAlmacen2N))
    || new Set(q.zonas).size !== q.zonas.length
  ) {
    res.status(400).json({ error: 'Revise Ventana A (Solicitudes V2), Ventana B (SAS + Citas) y las zonas seleccionadas.' });
    return;
  }
  try {
    const informe = await analizarSurtimientoSegundoNivel({
      ventanaSolicitudes: { desde: q.ventanaSolicitudes.desde, hasta: q.ventanaSolicitudes.hasta },
      ventanaSalidas: { desde: q.ventanaSalidas.desde, hasta: q.ventanaSalidas.hasta },
      zonas: q.zonas,
    });
    procesarAbasto(() => res.json(informe), 'procesamiento', 'respuestaJson', 2);
  } catch (e: any) {
    res.status(e instanceof RangeError ? 400 : 500).json({
      error: e instanceof RangeError ? e.message : 'No fue posible consultar el surtimiento de Segundo Nivel.',
    });
  }
}
