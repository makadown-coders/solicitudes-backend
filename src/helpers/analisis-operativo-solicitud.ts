export function calcularSurtimientoDirecto(cantidad: number, existencia: number): number {
  return Math.min(cantidad, existencia);
}

export function calcularFaltanteDirecto(cantidad: number, surtimiento: number): number {
  return Math.max(cantidad - surtimiento, 0);
}

/** Piezas del candidato necesarias para el faltante original, sin asignar inventario. */
export function calcularCantidadTeoricaSustituta(faltante: number, factor: number): number {
  return Math.max(1, Math.ceil((faltante * factor) - 1e-9));
}
