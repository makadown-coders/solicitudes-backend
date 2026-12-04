const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const XLSX = require('xlsx');
const ExcelJS = require('exceljs');

// La vista previa de Angular se ejecuta aislada del navegador.
function cargarGenerador(archivo, transpilar = false) {
  const fuente = readFileSync(path.resolve(__dirname, archivo), 'utf8');
  const codigo = transpilar ? ts.transpileModule(fuente, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText : fuente;
  const modulo = { exports: {} };
  // ExcelJS comprueba los renglones con instanceof Array, por eso comparten el contexto de Node.
  vm.runInThisContext(`(function (exports, require, module) { ${codigo}\n})`, { filename: archivo })(modulo.exports, nombre => {
    assert.equal(nombre, 'exceljs', 'El generador sólo debe importar ExcelJS');
    return ExcelJS;
  }, modulo);
  return modulo.exports;
}

const { generarExcelInstitucionalSegundoNivel } = require('../dist/services/solicitudes-segundo-nivel-excel.js');
const { SolicitudesV2ExcelService } = cargarGenerador(
  '../../solicitudes-app/src/app/features/solicitudes-v2/solicitudes-v2-excel.service.ts', true,
);
const captura = Object.freeze({
  hospital: 'Hospital General de Ensenada', cluesimb: 'BCIMB000010', periodo: 'Diciembre 2026',
  capturista: 'Ana',
  articulos: Object.freeze([
    { clave: '160.000.0010', descripcion: 'Ficha estatal', presentacion: null, cantidad: 99999,
      tipoInsumo: 'Material de curación', perteneceUniverso: false, cpm: null },
    { clave: '080.235.1098', descripcion: 'Ficha excepcional', presentacion: 'Caja', cantidad: 1,
      tipoInsumo: null, perteneceUniverso: false, cpm: 8.025 },
    { clave: '010.000.0180.00', descripcion: 'Ficha del universo', presentacion: 'FRASCO 10.5 ML', cantidad: 12345,
      tipoInsumo: 'Medicamento', perteneceUniverso: true, cpm: 0 },
  ].map(Object.freeze)),
});

function celdas(hoja) {
  return Object.fromEntries(Object.entries(hoja)
    .filter(([clave]) => !clave.startsWith('!'))
    .map(([clave, { t, v }]) => [clave, { t, v }]));
}

const fecha = '2026-12-02T17:00:00.000Z';
const sinRegistros = { estado: 'SIN_REGISTROS', existencia: null, ultimaCargaObservada: null };
const errorConsulta = { ...sinRegistros, estado: 'ERROR_CONSULTA' };
const saldo = existencia => ({ estado: 'DISPONIBLE', existencia, ultimaCargaObservada: fecha });
const candidato = '060.000.0020';
const [estatal, excepcional, base] = captura.articulos.map(fila => fila.clave);
const existencia = (clave, AZM, AZT, AZE) => ({ clave, almacenes: { AZM, AZT, AZE } });
const homologos = [
  { clave: base, candidato, direccion: 'DIRECTA', factor: 1.25 },
  { clave: estatal, candidato, direccion: 'INVERSA', factor: 0.5 },
].map(r => ({ ...r, direcciones: [r.direccion], estado: 'RELACION_POTENCIAL', descripcion: 'Candidato', presentacion: 'Caja' }));
const inventario = [
  existencia(base, saldo(20000), saldo(500), saldo(12000)),
  existencia(excepcional, saldo(10), sinRegistros, saldo(1)),
  existencia(estatal, errorConsulta, saldo(3), saldo(0)),
  existencia(candidato, saldo(50), saldo(6), sinRegistros),
];
const hospital = { variante: 'HOSPITAL' };

function abasto(preparar) {
  return { variante: 'ABASTO', unidadId: 173, lecturaAnalitica: { preparar } };
}

function fotografia(input, relaciones = homologos) {
  return { ...input, consultadoEn: fecha, referencia: { criterio: 'GEOGRAFICO_REFERENCIAL', almacen: 'AZE' },
    ultimaCargaPorAlmacen: { AZM: fecha, AZT: fecha, AZE: fecha }, homologos: relaciones, inventarioPorClave: inventario };
}

test('Hospital tiene una hoja y comparte Solicitud celda por celda con Abasto y la vista previa Angular', async () => {
  const angular = await new SolicitudesV2ExcelService().generarExcelInstitucional({
    unidad: { nombre: captura.hospital }, periodo: captura.periodo,
    tipoPedido: 'Ordinario', responsableCaptura: captura.capturista,
  }, captura.cluesimb, captura.articulos.map(ficha => ({ clave: ficha.clave, cantidad: ficha.cantidad, ficha })));
  const backend = await generarExcelInstitucionalSegundoNivel(captura, hospital);
  let consultas = 0;
  const interno = XLSX.read(await generarExcelInstitucionalSegundoNivel(captura, abasto(async entrada => {
    consultas++;
    assert.equal(entrada.unidadId, 173);
    assert.equal(entrada.articulos, captura.articulos);
    return fotografia(entrada);
  })));
  assert.equal(consultas, 1);
  assert.deepEqual(interno.SheetNames, ['Solicitud', 'Análisis operativo']);
  assert.ok(Buffer.isBuffer(backend));
  const esperado = XLSX.read(angular, { type: 'array' });
  const obtenido = XLSX.read(backend, { type: 'buffer' });
  assert.deepEqual(obtenido.SheetNames, ['Solicitud']);
  const solicitud = celdas(obtenido.Sheets.Solicitud);
  assert.deepEqual(solicitud, celdas(esperado.Sheets.Solicitud));
  assert.deepEqual(solicitud, celdas(interno.Sheets.Solicitud));
  assert.deepEqual(['B3', 'B4', 'B5', 'B6', 'B7'].map(c => solicitud[c].v),
    [captura.hospital, captura.cluesimb, captura.periodo, 'Ordinario', captura.capturista]);
  assert.deepEqual([10, 11, 12].map(fila => [solicitud[`A${fila}`].v, solicitud[`D${fila}`].v]), [
    ['010.000.0180.00', 12345], ['080.235.1098', 1], ['160.000.0010', 99999],
  ]);
  assert.equal(solicitud.A10.t, 's');
  assert.equal(solicitud.C10.v, 'FRASCO 10.5 ML');
  const analisis = interno.Sheets['Análisis operativo'];
  assert.equal(analisis.B3.v, 'AZE');
  // Encabezado fila 7: 15 columnas de Wishlist + 2 de Segundo Nivel al final
  assert.deepEqual(['A7', 'B7', 'E7', 'F7', 'G7', 'H7', 'I7', 'J7', 'K7', 'L7', 'M7', 'P7', 'Q7'].map(c => analisis[c].v), [
    'No.', 'Clave', 'Necesidad', 'CPM unidad', 'Meses solicitados', 'AZM', 'AZT', 'AZE',
    'Total almacenes', 'Faltante local referencial', 'Origen de captura', 'Clasificación institucional', 'Pertenencia al universo',
  ]);
  // Fila 8: clave base (CPM 0 -> sin meses, faltante 345), Fila 9: sustituta 1.1 integrada debajo
  assert.equal(analisis.A8.v, 1);
  assert.equal(analisis.B8.v, base);
  assert.equal(analisis.F8.v, 0);
  assert.equal(analisis.G8, undefined);
  assert.deepEqual(['H8', 'I8', 'J8', 'K8', 'L8'].map(c => analisis[c].v), [20000, 500, 12000, 32500, 345]);
  assert.equal(analisis.A9.v, '1.1');
  assert.equal(analisis.B9.v, candidato);
  assert.equal(analisis.E9.v, 432);
  assert.equal(analisis.M9.v, 'Propuesta de sustitución');
  // Fila 10: clave 2 (CPM 8.025 -> meses = 1 / 8.025, AZT No disponible)
  assert.equal(analisis.A10.v, 2);
  assert.equal(analisis.F10.v, 8.025);
  assert.ok(Math.abs(analisis.G10.v - (1 / 8.025)) < 1e-6);
  assert.equal(analisis.I10.v, 'No disponible');
  // Fila 11: clave estatal 160.* (CPM null -> No disponible, Fuera del universo), Fila 12: sustituta 3.1
  assert.equal(analisis.A11.v, 3);
  assert.equal(analisis.B11.v, estatal);
  assert.equal(analisis.F11.v, 'No disponible');
  assert.equal(analisis.Q11.v, 'Fuera del universo');
  assert.equal(analisis.J11.v, 0);
  assert.equal(analisis.H11.v, 'No disponible');
  assert.equal(analisis.A12.v, '3.1');
  assert.equal(analisis.E12.v, 50000);
  assert.equal(interno.Sheets.Solicitud.A13, undefined);
});

test('Abasto con inventario local ausente y sin sustituciones mantiene ambas hojas e indica el motivo', async () => {
  const opciones = abasto(async entrada => ({ ...fotografia(entrada, []),
    referencia: { criterio: 'NO_DISPONIBLE', almacen: null } }));
  const libro = XLSX.read(await generarExcelInstitucionalSegundoNivel(captura, opciones));
  assert.deepEqual(libro.SheetNames, ['Solicitud', 'Análisis operativo']);
  const hoja = libro.Sheets['Análisis operativo'];
  assert.equal(hoja.B3.v, 'No disponible');
  assert.equal(hoja.L8.v, 'No disponible');
  assert.equal(hoja.A11, undefined);
});

test('presenta el folio institucional como texto y omite el capturista ausente', async () => {
  const folio = '01000000-0000-4000-8000-000000000001';
  const documento = await generarExcelInstitucionalSegundoNivel({ ...captura, capturista: null, folio }, hospital);
  const hoja = celdas(XLSX.read(documento).Sheets.Solicitud);
  assert.equal(hoja.B2.v, 'Solicitud institucional');
  assert.equal(hoja.A7.v, 'Folio');
  assert.deepEqual(hoja.B7, { t: 's', v: folio });
  assert.ok(!Object.values(hoja).some(c => c.v === 'Capturista'));
});

test('rechaza una proyección sin cantidades positivas enteras sin modificar la captura', async () => {
  await assert.rejects(generarExcelInstitucionalSegundoNivel({ ...captura, articulos: [] }, hospital), /cantidades enteras positivas/);
  for (const cantidad of [0, -1, 1.5, NaN]) {
    const articulos = [{ ...captura.articulos[0], cantidad }];
    await assert.rejects(generarExcelInstitucionalSegundoNivel({ ...captura, articulos }, hospital), /cantidades enteras positivas/);
    assert.equal(articulos[0].cantidad, cantidad);
  }
});
