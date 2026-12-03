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
  assert.deepEqual(interno.SheetNames, ['Solicitud', 'ANÁLISIS INTERNO']);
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
  const analisis = interno.Sheets['ANÁLISIS INTERNO'];
  assert.deepEqual(['B2', 'B3', 'B6'].map(c => analisis[c].v), [fecha, fecha, 'AZE']);
  assert.deepEqual(['E10', 'E11', 'E12', 'D12'].map(c => analisis[c].v),
    [0, 8.025, 'Sin CPM registrado', 'Fuera del universo']);
  assert.deepEqual(['G10', 'H10', 'I10', 'G11', 'I11', 'I12'].map(c => analisis[c].v),
    [12000, 345, 12000 / 12345, 1, 1, 0]);
  assert.deepEqual(['J10', 'M10', 'P10', 'M11', 'N11', 'J12', 'K12', 'P12'].map(c => analisis[c].v),
    [20000, 500, 12000, 'No disponible', 'Sin registros', 'No disponible', 'Error de consulta', 0]);
  assert.equal(analisis.A14.v, 'SUSTITUCIONES POTENCIALES');
  assert.deepEqual([16, 17].map(n => ['A', 'C', 'F', 'G', 'H', 'I', 'J', 'L'].map(col => analisis[col + n].v)), [
    [base, candidato, 'DIRECTA', 1.25, 432, 'No disponible', 50, fecha],
    [estatal, candidato, 'INVERSA', 0.5, 50000, 'No disponible', 50, fecha],
  ]);
  assert.equal(interno.Sheets.Solicitud.A13, undefined);
});

test('Abasto con inventario local ausente y sin sustituciones mantiene ambas hojas e indica el motivo', async () => {
  const opciones = abasto(async entrada => ({ ...fotografia(entrada, []),
    referencia: { criterio: 'NO_DISPONIBLE', almacen: null } }));
  const libro = XLSX.read(await generarExcelInstitucionalSegundoNivel(captura, opciones));
  assert.deepEqual(libro.SheetNames, ['Solicitud', 'ANÁLISIS INTERNO']);
  const hoja = libro.Sheets['ANÁLISIS INTERNO'];
  assert.equal(hoja.G10.v, 'No disponible');
  assert.equal(hoja.I10.v, 'No disponible');
  assert.match(hoja.A15.v, /No se identificaron sustituciones/);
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
