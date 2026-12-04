import ExcelJS from 'exceljs';
import { calcularAnalisisOperativoSegundoNivel } from './solicitudes-segundo-nivel-calculo';
import type SolicitudesSegundoNivelAnalisisService from './solicitudes-segundo-nivel-analisis.service';

/** Proyección institucional validada en backend, con el folio si el registro ya fue confirmado. */
export interface SolicitudSegundoNivelParaExcel {
  readonly hospital: string;
  readonly cluesimb: string;
  readonly capturista?: string | null;
  readonly periodo: string;
  readonly folio?: string | null;
  readonly articulos: ReadonlyArray<Readonly<{
    clave: string;
    descripcion: string | null;
    presentacion: string | null;
    cantidad: number;
    tipoInsumo: string | null;
    perteneceUniverso: boolean;
    cpm: number | null;
  }>>;
}

type OpcionesExcel = { variante: 'HOSPITAL' } | {
  variante: 'ABASTO';
  unidadId: number;
  lecturaAnalitica: Pick<SolicitudesSegundoNivelAnalisisService, 'preparar'>;
};
type AnalisisOperativo = ReturnType<typeof calcularAnalisisOperativoSegundoNivel>;
type Saldos = AnalisisOperativo['inventarioPorClave'][number]['almacenes'];
type Saldo = Saldos[keyof Saldos];
const ZONAS = ['AZM', 'AZT', 'AZE'] as const;
const NO_DISPONIBLE = 'No disponible';
const NOTA_METODOLOGICA =
  'La información de existencias, consumo y propuestas de sustitución presentada en este apartado es de apoyo para el análisis operativo y corresponde a las fuentes, factores y fechas disponibles. Las propuestas no forman parte de la captura original del hospital. No confirma la disponibilidad para surtimiento ni constituye una autorización de entrega o traslado. Antes de tomar una decisión, valide la información con el área de Abasto.';

function formatearFechaTijuana(iso: string | null | undefined): string {
  if (!iso) return NO_DISPONIBLE;
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return iso;
  return new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Tijuana',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(fecha);
}

function configurarHoja(hoja: ExcelJS.Worksheet, encabezado: number, columnas: Partial<ExcelJS.Column>[]): void {
  hoja.mergeCells(1, 1, 1, columnas.length);
  hoja.getRow(1).font = { bold: true, size: 14, color: { argb: 'FF006B5F' } };
  estilizarEncabezado(hoja.getRow(encabezado));
  hoja.columns = columnas;
  hoja.views = [{ state: 'frozen', ySplit: encabezado }];
  hoja.autoFilter = { from: { row: encabezado, column: 1 }, to: { row: encabezado, column: columnas.length } };
}

function estilizarEncabezado(fila: ExcelJS.Row): void {
  fila.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  fila.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF006B5F' } };
  fila.alignment = { vertical: 'middle', wrapText: true };
  fila.height = 30;
}

function valorExistencia(saldo: Saldo | undefined): number | null {
  if (saldo?.estado === 'DISPONIBLE' && Number.isFinite(saldo.existencia) && saldo.existencia >= 0) {
    return saldo.existencia;
  }
  return null;
}

function resumenExistencias(almacenes?: Saldos): {
  azm: number | string;
  azt: number | string;
  aze: number | string;
  total: number | string;
} {
  const azm = valorExistencia(almacenes?.AZM);
  const azt = valorExistencia(almacenes?.AZT);
  const aze = valorExistencia(almacenes?.AZE);
  const disponibles = [azm, azt, aze].filter((v): v is number => v !== null);
  return {
    azm: azm ?? NO_DISPONIBLE,
    azt: azt ?? NO_DISPONIBLE,
    aze: aze ?? NO_DISPONIBLE,
    total: disponibles.length ? disponibles.reduce((s, v) => s + v, 0) : NO_DISPONIBLE,
  };
}

function resumenSnapshot(ultimaCargaPorAlmacen: Record<typeof ZONAS[number], string | null>): string {
  const partes = ZONAS.map(z => `${z}: ${formatearFechaTijuana(ultimaCargaPorAlmacen[z])}`);
  return partes.join(' | ');
}

function agregarAnalisis(workbook: ExcelJS.Workbook, datos: AnalisisOperativo): void {
  const hoja = workbook.addWorksheet('Análisis operativo');
  const referencia = datos.referencia.almacen ?? NO_DISPONIBLE;
  hoja.addRows([
    ['ANÁLISIS OPERATIVO · CPM Y EXISTENCIAS EN ALMACENES'],
    ['Generado (America/Tijuana)', formatearFechaTijuana(datos.consultadoEn)],
    ['Almacén de referencia', referencia],
    ['Snapshot de existencias (America/Tijuana)', resumenSnapshot(datos.ultimaCargaPorAlmacen)],
    ['Nota', NOTA_METODOLOGICA],
    [],
  ]);

  const encabezadoRow = hoja.addRow([
    'No.', 'Clave', 'Descripción', 'Presentación', 'Necesidad', 'CPM unidad',
    'Meses solicitados', 'AZM', 'AZT', 'AZE', 'Total almacenes', 'Faltante local referencial',
    'Origen de captura', 'Referencia', 'Contexto', 'Clasificación institucional', 'Pertenencia al universo',
  ]);

  const propuestasPorClave = new Map<string, AnalisisOperativo['sustitucionesPotenciales']>();
  for (const prop of datos.sustitucionesPotenciales) {
    const lista = propuestasPorClave.get(prop.clave) ?? [];
    if (!lista.some(p => p.candidato === prop.candidato)) {
      lista.push(prop);
      propuestasPorClave.set(prop.clave, lista);
    }
  }

  const articulos = [...datos.analisisInterno].sort((a, b) => a.clave.localeCompare(b.clave, 'es-MX'));
  articulos.forEach((fila, index) => {
    const num = index + 1;
    const ex = resumenExistencias(fila.almacenes);
    const cpm = fila.cpm;
    const meses = cpm !== null && Number.isFinite(cpm) && cpm > 0 ? fila.cantidad / cpm : null;
    const faltante = fila.faltanteEstimado;

    const renglon = hoja.addRow([
      num,
      fila.clave,
      fila.descripcion ?? '',
      fila.presentacion ?? '',
      fila.cantidad,
      cpm ?? NO_DISPONIBLE,
      meses,
      ex.azm,
      ex.azt,
      ex.aze,
      ex.total,
      faltante ?? NO_DISPONIBLE,
      'Solicitudes V2',
      '',
      '',
      fila.tipoInsumo ?? 'Sin clasificación registrada',
      fila.perteneceUniverso ? 'Dentro del universo' : 'Fuera del universo',
    ]);
    renglon.alignment = { vertical: 'top', wrapText: true };
    if (cpm === null || cpm <= 0) {
      renglon.getCell(6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF99' } };
    }
    if (faltante !== null && faltante > 0) {
      renglon.getCell(12).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC7CE' } };
    }

    const propuestas = propuestasPorClave.get(fila.clave) ?? [];
    propuestas.forEach((prop, pIdx) => {
      const exProp = resumenExistencias(prop.almacenes);
      const faltanteProp = prop.existenciaReferencia !== null
        ? Math.max(0, prop.cantidadTeorica - prop.existenciaReferencia)
        : NO_DISPONIBLE;
      const renglonProp = hoja.addRow([
        `${num}.${pIdx + 1}`,
        prop.candidato,
        prop.descripcion ?? '',
        prop.presentacion ?? '',
        prop.cantidadTeorica,
        NO_DISPONIBLE,
        null,
        exProp.azm,
        exProp.azt,
        exProp.aze,
        exProp.total,
        faltanteProp,
        'Propuesta de sustitución',
        `Sustituta de ${prop.clave} · factor ${prop.factor.toLocaleString('es-MX', { maximumFractionDigits: 4 })}`,
        `Propuesta informativa · Faltante directo ${prop.faltanteOriginal.toLocaleString('es-MX')} piezas de ${prop.clave}`,
        '',
        '',
      ]);
      renglonProp.eachCell({ includeEmpty: true }, cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
        cell.alignment = { vertical: 'top', wrapText: true };
      });
      renglonProp.getCell(13).font = { bold: true, color: { argb: 'FF7A4E00' } };
    });
  });

  const anchos = [8, 22, 60, 34, 14, 14, 18, 12, 12, 12, 18, 20, 24, 28, 42, 26, 22];
  configurarHoja(hoja, encabezadoRow.number, anchos.map(width => ({ width })));
  hoja.mergeCells('B5:Q5');
  hoja.getRow(5).height = 48;
  hoja.getRow(5).alignment = { vertical: 'middle', wrapText: true };
  hoja.getCell('A5').font = { bold: true, color: { argb: 'FF7A4E00' } };
  hoja.getCell('A5').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
  hoja.getCell('B5').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
  ['E', 'F', 'H', 'I', 'J', 'K', 'L'].forEach(col => { hoja.getColumn(col).numFmt = '0'; });
  hoja.getColumn('G').numFmt = '0.00';
}

/** Genera el documento en memoria a partir de la proyección validada. */
export async function generarExcelInstitucionalSegundoNivel(datos: SolicitudSegundoNivelParaExcel, opciones: OpcionesExcel): Promise<Buffer> {
  if (!datos.articulos.length || datos.articulos.some(({ cantidad }) => !Number.isSafeInteger(cantidad) || cantidad < 1)) {
    throw new Error('El documento requiere claves validadas con cantidades enteras positivas.');
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Solicitudes V2';
  workbook.created = new Date();
  const solicitud = workbook.addWorksheet('Solicitud');
  solicitud.addRows([
    ['SOLICITUD DE INSUMOS · SEGUNDO NIVEL'],
    ['Documento', datos.folio ? 'Solicitud institucional' : 'Vista previa'],
    ['Hospital', datos.hospital],
    ['CLUES IMSS-Bienestar', datos.cluesimb],
    ['Periodo', datos.periodo],
    ['Tipo de solicitud', 'Ordinario'],
  ]);
  if (datos.folio) solicitud.addRow(['Folio', datos.folio]);
  if (datos.capturista) solicitud.addRow(['Capturista', datos.capturista]);
  solicitud.addRow([]);
  const encabezado = solicitud.addRow(['Clave CNIS', 'Descripción', 'Presentación', 'Cantidad solicitada']).number;

  const articulos = [...datos.articulos].sort((a, b) => a.clave.localeCompare(b.clave, 'es-MX'));
  for (const articulo of articulos) {
    const { clave, descripcion, presentacion, cantidad } = articulo;
    const fila = solicitud.addRow([clave, descripcion ?? '', presentacion ?? '', cantidad]);
    fila.alignment = { vertical: 'top', wrapText: true };
  }

  configurarHoja(solicitud, encabezado, [
    { width: 24, style: { numFmt: '@' } }, { width: 62 }, { width: 38 }, { width: 24, style: { numFmt: '0' } },
  ]);
  if (opciones.variante === 'ABASTO') {
    const lectura = await opciones.lecturaAnalitica.preparar({ unidadId: opciones.unidadId, articulos: datos.articulos });
    agregarAnalisis(workbook, calcularAnalisisOperativoSegundoNivel(lectura));
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
