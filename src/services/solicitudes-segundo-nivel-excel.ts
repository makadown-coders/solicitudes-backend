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
const ZONAS = ['AZM', 'AZT', 'AZE'] as const;
const NO_DISPONIBLE = 'No disponible';
const ENCABEZADOS_INVENTARIO = ZONAS.flatMap(zona => [`Existencia ${zona}`, `Estado ${zona}`, `Carga ${zona} (UTC)`]);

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

function celdasInventario(almacenes?: Saldos): Array<string | number> {
  return ZONAS.flatMap(zona => {
    const saldo = almacenes?.[zona];
    if (saldo?.estado === 'DISPONIBLE' && Number.isFinite(saldo.existencia) && saldo.existencia >= 0) {
      return [saldo.existencia, 'Disponible', saldo.ultimaCargaObservada ?? NO_DISPONIBLE];
    }
    const estado = saldo?.estado === 'ERROR_CONSULTA' ? 'Error de consulta'
      : saldo?.estado === 'DISPONIBLE' ? 'Saldo inválido' : 'Sin registros';
    return [NO_DISPONIBLE, estado, saldo?.ultimaCargaObservada ?? NO_DISPONIBLE];
  });
}

function agregarAnalisis(workbook: ExcelJS.Workbook, datos: AnalisisOperativo): void {
  const hoja = workbook.addWorksheet('ANÁLISIS INTERNO');
  const referencia = datos.referencia.almacen ?? NO_DISPONIBLE;
  hoja.addRows([
    ['ANÁLISIS INTERNO'],
    ['Consulta de inventario (UTC)', datos.consultadoEn],
    ...ZONAS.map(zona => [`Última carga ${zona} (UTC)`, datos.ultimaCargaPorAlmacen[zona] ?? NO_DISPONIBLE]),
    ['Almacén de referencia geográfica', referencia],
    ['Uso interno', 'Existencias referenciales. Las estimaciones no acreditan surtimiento, reserva ni autorización de sustitución o traslado.'],
    [],
  ]);
  const principal = hoja.addRow([
    'Clave CNIS', 'Cantidad solicitada', 'Clasificación institucional', 'Pertenencia al universo', 'CPM de referencia',
    'Almacén de referencia', 'Surtimiento potencial directo', 'Faltante estimado', 'Cobertura potencial',
    ...ENCABEZADOS_INVENTARIO,
  ]);
  const articulos = [...datos.analisisInterno].sort((a, b) => a.clave.localeCompare(b.clave, 'es-MX'));
  for (const fila of articulos) {
    const renglon = hoja.addRow([
      fila.clave, fila.cantidad, fila.tipoInsumo ?? 'Sin clasificación registrada',
      fila.perteneceUniverso ? 'Dentro del universo' : 'Fuera del universo', fila.cpm ?? 'Sin CPM registrado',
      referencia, fila.surtimientoPotencial ?? NO_DISPONIBLE, fila.faltanteEstimado ?? NO_DISPONIBLE,
      fila.coberturaPotencial ?? NO_DISPONIBLE, ...celdasInventario(fila.almacenes),
    ]);
    renglon.getCell(9).numFmt = '0.00%';
  }
  const ultimoPrincipal = hoja.lastRow!.number;
  hoja.addRow([]);
  const titulo = hoja.addRow(['SUSTITUCIONES POTENCIALES']);
  hoja.mergeCells(titulo.number, 1, titulo.number, 18);
  titulo.font = { bold: true, size: 13, color: { argb: 'FF006B5F' } };
  if (!datos.sustitucionesPotenciales.length) {
    hoja.addRow(['No se identificaron sustituciones potenciales estimables con los datos disponibles.']);
  } else {
    estilizarEncabezado(hoja.addRow([
      'Clave original', 'Faltante original', 'Clave candidata', 'Descripción del candidato', 'Presentación del candidato',
      'Dirección', 'Factor aplicado', 'Cantidad teórica', 'Existencia en referencia', ...ENCABEZADOS_INVENTARIO,
    ]));
    for (const propuesta of datos.sustitucionesPotenciales) {
      const fila = hoja.addRow([
        propuesta.clave, propuesta.faltanteOriginal, propuesta.candidato, propuesta.descripcion ?? '', propuesta.presentacion ?? '',
        propuesta.direcciones.join(' / '), propuesta.factor, propuesta.cantidadTeorica,
        propuesta.existenciaReferencia ?? NO_DISPONIBLE, ...celdasInventario(propuesta.almacenes),
      ]);
      fila.alignment = { vertical: 'top', wrapText: true };
    }
  }
  const anchos = [35, 22, 38, 48, 29, 20, 23, 21, 21, ...ZONAS.flatMap(() => [16, 21, 30])];
  configurarHoja(hoja, principal.number, anchos.map(width => ({ width })));
  hoja.autoFilter = { from: { row: principal.number, column: 1 }, to: { row: ultimoPrincipal, column: anchos.length } };
  hoja.mergeCells('B7:R7');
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
