import { generarXlsxAbasto } from '../helpers/abasto-perf';
import ExcelJS from 'exceljs';
import { ALMACENES_MATRIZ } from './matriz-hospitalaria-calculo';
import { AdscripcionesHospitalarias, leerMatrizHospitalariaJurisdiccional } from './matriz-hospitalaria-lectura';

type Matriz = Awaited<ReturnType<typeof leerMatrizHospitalariaJurisdiccional>>;

const fecha = new Intl.DateTimeFormat('es-MX', {
  timeZone: 'America/Tijuana', dateStyle: 'short', timeStyle: 'short',
});
const horario = (valor: string | null) => valor ? fecha.format(new Date(valor)) : 'No verificable';
const fechaCivil = (valor: string) => valor.split('-').reverse().join('/');
const sumar = (a: number, b: number) => {
  const total = a + b;
  if (!Number.isSafeInteger(total)) throw new RangeError('El total de la matriz excede la precisión admitida.');
  return total;
};

export function crearLibroMatrizHospitalaria(matriz: Matriz): ExcelJS.Workbook {
  const libro = new ExcelJS.Workbook();
  libro.title = 'Matriz hospitalaria por jurisdicción';
  libro.created = new Date(matriz.generadoEn);
  for (const jurisdiccion of ['Ensenada', 'Mexicali', 'Tijuana', null] as const) {
    const celdas = matriz.celdas.filter(c => c.hospital.jurisdiccion === jurisdiccion);
    if (!celdas.length) continue;
    const hoja = libro.addWorksheet(jurisdiccion ?? 'Clasificación pendiente');
    const hospitales = [...new Map(celdas.map(c => [c.hospital.id, c.hospital])).values()].sort((a, b) =>
      a.municipio.localeCompare(b.municipio, 'es') || a.nombre.localeCompare(b.nombre, 'es')
      || a.clues.localeCompare(b.clues) || a.id - b.id);
    const totalCol = hospitales.length + 5;
    hoja.addRow([
      `Solicitudes V2 del ${fechaCivil(matriz.window.desde)} al ${fechaCivil(matriz.window.hasta)} · PROVISIONAL\nGenerado: ${horario(matriz.generadoEn)} (America/Tijuana)`,
      null, null, null,
      ...hospitales.map(h => h.almacen ?? 'Sin almacén de referencia'),
      null, 'EXISTENCIAS EN ALMACENES', null, null,
      'Directas y alternativas se contabilizan por separado. Las propuestas no acreditan surtimiento, reserva ni autorización clínica.',
    ]);
    hoja.mergeCells('A1:D1');
    hoja.mergeCells(1, totalCol + 1, 1, totalCol + 3);
    hoja.addRow([
      'Última carga observada por almacén. Corte completo sin verificar.', null, null, 'CLUES',
      ...hospitales.map(h => h.clues), null,
      ...ALMACENES_MATRIZ.map(a => horario(matriz.cortes[a])), null,
    ]);
    hoja.mergeCells('A2:C2');
    hoja.addRow([
      'No.', 'CLAVE', 'DESCRIPCIÓN', 'TIPO', ...hospitales.map(h => h.nombre),
      'TOTAL GENERAL', ...ALMACENES_MATRIZ.map(a => `EXISTENCIA ${a}`), 'OBSERVACIONES',
    ]);
    const porClave = new Map<string, typeof celdas>();
    for (const celda of celdas) {
      const filas = porClave.get(celda.clave) ?? [];
      filas.push(celda);
      porClave.set(celda.clave, filas);
    }
    const directas = hospitales.map(() => 0);
    const propuestas = hospitales.map(() => 0);
    const claves = [...porClave.keys()].sort();
    const sustitutasPorOrigen = new Map<string, string[]>();
    const clavesSustitutas = new Set<string>();
    for (const destino of claves) {
      const origen = porClave.get(destino)!.flatMap(celda => celda.propuestas.map(p => p.origen)).sort()[0];
      if (!origen || !porClave.has(origen)) continue;
      clavesSustitutas.add(destino);
      const relacionadas = sustitutasPorOrigen.get(origen) ?? [];
      relacionadas.push(destino);
      sustitutasPorOrigen.set(origen, relacionadas);
    }
    const ordenadas = new Set<string>();
    const incluir = (clave: string): void => {
      if (ordenadas.has(clave)) return;
      ordenadas.add(clave);
      for (const destino of sustitutasPorOrigen.get(clave) ?? []) incluir(destino);
    };
    claves.filter(clave => !clavesSustitutas.has(clave)).forEach(incluir);
    claves.forEach(incluir);
    for (const [i, clave] of [...ordenadas].entries()) {
      const grupo = porClave.get(clave)!;
      const ficha = grupo.find(c => c.directa > 0) ?? grupo[0];
      const celdasPorHospital = new Map(grupo.map(c => [c.hospital.id, c]));
      const valores = hospitales.map((h, indice) => {
        const celda = celdasPorHospital.get(h.id);
        if (!celda) return null;
        directas[indice] = sumar(directas[indice], celda.directa);
        propuestas[indice] = sumar(propuestas[indice], celda.sustituta);
        return sumar(celda.directa, celda.sustituta);
      });
      const notas = hospitales.flatMap(h => {
        const c = celdasPorHospital.get(h.id);
        if (!c) return [];
        const detalle = [];
        if (c.directa > 0) {
          const cobertura = c.cobertura === null
            ? h.almacen ? `Sin datos válidos en ${h.almacen}; faltante indeterminado` : 'Sin almacén de referencia; faltante indeterminado'
            : c.faltante === 0 ? `Cobertura local suficiente en ${h.almacen} (${c.cobertura})`
              : c.existencias[h.almacen!] === 0 ? `Existencia cero en ${h.almacen}; faltante ${c.faltante}`
                : `Cobertura potencial ${c.cobertura} en ${h.almacen}; faltante ${c.faltante}`;
          detalle.push(`Directa ${c.directa}. ${cobertura}.`);
        }
        for (const p of c.propuestas) {
          detalle.push(`Propuesta ${p.origen} → ${p.destino}: faltante ${p.faltante}, factor ${p.factor}, ${p.piezas} piezas. Validar antes de surtir.`);
        }
        return [`${h.clues} · ${[...detalle, ...c.notas].join(' ')}`];
      }).join('\n');
      if (notas.length > 32767) throw new RangeError(`Las observaciones de ${clave} exceden el límite de una celda de Excel.`);
      const fila = hoja.addRow([
        i + 1, clave, ficha.descripcion ?? 'Descripción no disponible', ficha.tipo, ...valores,
        valores.reduce<number>((s, v) => sumar(s, v ?? 0), 0),
        ...ALMACENES_MATRIZ.map(a => ficha.existencias[a] ?? 'Sin datos'), notas,
      ]);
      if (grupo.some(c => c.sustituta > 0)) {
        fila.eachCell({ includeEmpty: true }, c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } }; });
        fila.getCell(2).font = { bold: true, color: { argb: 'FF7A4E00' } };
      }
      const lineasNotas = notas.split('\n').reduce((lineas, texto) => lineas + Math.max(1, Math.ceil(texto.length / 62)), 0);
      const lineasDescripcion = Math.ceil(String(fila.getCell(3).value).length / 64);
      const lineasTipo = Math.ceil(String(ficha.tipo).length / 9);
      fila.height = Math.min(409, 6 + 15 * Math.max(lineasNotas, lineasDescripcion, lineasTipo));
      for (let j = totalCol + 1; j <= totalCol + 3; j++) {
        const celda = fila.getCell(j);
        if (typeof celda.value === 'number') celda.numFmt = Number.isInteger(celda.value) ? '#,##0' : 'General';
      }
    }
    hoja.autoFilter = { from: { row: 3, column: 1 }, to: { row: hoja.rowCount, column: totalCol + 4 } };
    for (const [titulo, valores] of [
      ['TOTAL DIRECTO', directas], ['TOTAL PROPUESTO', propuestas],
      ['TOTAL OPERATIVO (INCLUYE PROPUESTAS)', directas.map((n, i) => sumar(n, propuestas[i]))],
    ] as const) {
      hoja.addRow([null, null, titulo, null, ...valores, valores.reduce(sumar, 0)]).font = { bold: true };
    }
    hoja.views = [{ state: 'frozen', xSplit: 4, ySplit: 3 }];
    hoja.columns = [7, 20, 70, 10, ...hospitales.map(() => 22), 16, 22, 22, 22, 68].map(width => ({ width }));
    for (const columna of hoja.columns) columna.alignment = { wrapText: true, vertical: 'top' };
    for (let i = 5; i <= totalCol; i++) hoja.getColumn(i).numFmt = '#,##0';
    for (const [indice, altura] of [[1, 32], [2, 18], [3, 46.25]]) {
      const fila = hoja.getRow(indice);
      fila.height = altura;
      fila.font = { bold: true, color: { argb: 'FF000000' } };
    }
    for (let j = 5; j < totalCol; j++) {
      hoja.getCell(2, j).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    }
    for (let j = 1; j <= totalCol + 4; j++) {
      hoja.getCell(3, j).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    }
  }
  if (!libro.worksheets.length) {
    const hoja = libro.addWorksheet('Sin solicitudes');
    hoja.addRow(['No hay solicitudes V2 válidas en el intervalo seleccionado.']);
    hoja.addRow([`${fechaCivil(matriz.window.desde)} al ${fechaCivil(matriz.window.hasta)} · America/Tijuana`]);
    hoja.getColumn(1).width = 72;
  }
  return libro;
}

// Vista paralela aún sin montar en la ruta de descarga.
export async function exportarMatrizHospitalariaJurisdiccional(
  input: { desde?: unknown; hasta?: unknown }, adscripciones?: AdscripcionesHospitalarias,
) {
  const matriz = await leerMatrizHospitalariaJurisdiccional(input, undefined, adscripciones);
  return generarXlsxAbasto(() => crearLibroMatrizHospitalaria(matriz).xlsx.writeBuffer());
}
