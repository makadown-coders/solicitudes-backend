import { calcularCantidadTeoricaSustituta, calcularFaltanteDirecto, calcularSurtimientoDirecto } from '../helpers/analisis-operativo-solicitud';
import type SolicitudesSegundoNivelAnalisisService from './solicitudes-segundo-nivel-analisis.service';

type DatosAnaliticos = Awaited<ReturnType<SolicitudesSegundoNivelAnalisisService['preparar']>>;
type Saldos = DatosAnaliticos['inventarioPorClave'][number]['almacenes'];
type Saldo = Saldos[keyof Saldos];

function existenciaConocida(saldo: Saldo | undefined): number | null {
  if (saldo?.estado !== 'DISPONIBLE' || !Number.isFinite(saldo.existencia) || saldo.existencia < 0) return null;
  return saldo.existencia;
}

/** Aplica las fórmulas de Wishlist a la fotografía V2, con referencia geográfica estricta. */
export function calcularAnalisisOperativoSegundoNivel(datos: DatosAnaliticos) {
  const { almacen } = datos.referencia;
  const inventario = new Map(datos.inventarioPorClave.map(fila => [fila.clave, fila.almacenes]));
  const analisisInterno = datos.articulos.map(articulo => {
    const almacenes = inventario.get(articulo.clave);
    const saldo = almacen ? almacenes?.[almacen] : undefined;
    const existenciaReferencia = existenciaConocida(saldo);
    const disponible = existenciaReferencia !== null && Number.isSafeInteger(articulo.cantidad) && articulo.cantidad > 0;
    const surtimientoPotencial = disponible ? calcularSurtimientoDirecto(articulo.cantidad, existenciaReferencia) : null;
    return {
      ...articulo, almacenes, existenciaReferencia,
      estadoEstimacion: surtimientoPotencial === null ? 'NO_DISPONIBLE' as const : 'ESTIMADA' as const,
      surtimientoPotencial,
      faltanteEstimado: surtimientoPotencial === null ? null : calcularFaltanteDirecto(articulo.cantidad, surtimientoPotencial),
      coberturaPotencial: surtimientoPotencial === null ? null : surtimientoPotencial / articulo.cantidad,
    };
  });

  const faltantes = new Map(analisisInterno.map(fila => [fila.clave, fila.faltanteEstimado]));
  const sustitucionesPotenciales = datos.homologos.flatMap(relacion => {
    const { clave, candidato, factor } = relacion;
    const faltante = faltantes.get(clave);
    if (faltante == null || faltante <= 0 || relacion.estado !== 'RELACION_POTENCIAL'
      || factor === null || !Number.isFinite(factor) || factor <= 0 || clave === candidato) return [];

    const almacenes = inventario.get(candidato);
    // Como en Wishlist, se consideran candidatos con algún saldo positivo observado.
    // El saldo de otro almacén sólo identifica una alternativa para revisión.
    if (!almacenes || !Object.values(almacenes).some(saldo => (existenciaConocida(saldo) ?? 0) > 0)) return [];
    const cantidadTeorica = calcularCantidadTeoricaSustituta(faltante, factor);
    if (!Number.isSafeInteger(cantidadTeorica)) return [];
    return [{
      ...relacion, factor, faltanteOriginal: faltante, cantidadTeorica, almacenes,
      existenciaReferencia: existenciaConocida(almacen ? almacenes[almacen] : undefined),
    }];
  });

  return { ...datos, analisisInterno, sustitucionesPotenciales };
}
