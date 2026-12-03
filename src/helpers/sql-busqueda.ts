const marcasCombinantes = Array.from({ length: 0x70 }, (_, i) => String.fromCharCode(0x300 + i)).join('');

/** Normaliza expresiones SQL internas. El texto del usuario siempre se enlaza como parámetro. */
export function sqlBusqueda(expresion: string): string {
  return `lower(translate(normalize(${expresion}, NFD), '${marcasCombinantes}', ''))`;
}
