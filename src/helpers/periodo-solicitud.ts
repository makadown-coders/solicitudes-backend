export function obtenerPeriodoActual(fecha = new Date()): string {
  const partes = new Intl.DateTimeFormat('es-MX', {
    month: 'long',
    year: 'numeric',
    timeZone: 'America/Tijuana',
  }).formatToParts(fecha);
  const mes = partes.find(parte => parte.type === 'month')?.value ?? '';
  const anio = partes.find(parte => parte.type === 'year')?.value ?? '';
  const mesCapitalizado = mes ? `${mes.charAt(0).toUpperCase()}${mes.slice(1)}` : '';
  return `${mesCapitalizado} ${anio}`.trim();
}
