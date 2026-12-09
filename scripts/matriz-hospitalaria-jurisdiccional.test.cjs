const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const test = require('node:test');
const ExcelJS = require('exceljs');
const { calcularMatrizHospitalariaJurisdiccional: calcular } = require('../dist/services/matriz-hospitalaria-calculo');
const { crearLibroMatrizHospitalaria } = require('../dist/services/matriz-hospitalaria-excel');
const { leerMatrizHospitalariaJurisdiccional } = require('../dist/services/matriz-hospitalaria-lectura');

const norte = { id: 1, clues: 'BCIMB000901', nombre: 'Hospital simulado Norte', municipio: 'TIJUANA', jurisdiccion: 'Tijuana', almacen: 'AZT' };
const costa = { id: 2, clues: 'BCIMB000902', nombre: 'Hospital simulado Costa', municipio: 'ENSENADA', jurisdiccion: 'Ensenada', almacen: 'AZT' };
const valle = { id: 3, clues: 'BCIMB000903', nombre: 'Hospital simulado Valle', municipio: 'MEXICALI', jurisdiccion: 'Mexicali', almacen: 'AZM' };
const pendiente = { id: 4, clues: 'BCIMB000904', nombre: 'Hospital simulado Pendiente', municipio: '', jurisdiccion: null, almacen: null };
const sur = { ...norte, id: 5, clues: 'BCIMB000905', nombre: 'Hospital simulado Sur' };
const A = '010.000.0101.00', B = '010.000.0103.00', C = '010.000.6222.00', D = '010.000.0104.00';
const EXCEPCIONAL = '160.000.0272.00';
const demanda = (hospital, clave, directa) => ({ hospital, clave, directa, descripcion: 'Ficha simulada', tipo: 'Insumo' });
const saldo = (clave, almacen, cantidad) => ({ clave, almacen, saldo: cantidad });
const relacion = (clave, sustituto, factor) => ({ clave, sustituto, factor });
const entradas = [
  demanda(norte, A, 30), demanda(norte, A, 20), demanda(norte, B, 10), demanda(norte, C, 100),
  demanda(norte, D, 8), demanda(costa, D, 2), demanda(valle, EXCEPCIONAL, 5),
  demanda(pendiente, EXCEPCIONAL, 2), demanda(sur, EXCEPCIONAL, 1),
];
const inventario = [
  saldo(A, 'AZT', 0), saldo(B, 'AZT', '0'), saldo(C, 'AZT', 12055), saldo(C, 'AZE', 10),
  saldo(D, 'AZT', '3.75'), saldo(D, 'AZE', 900),
];
const relaciones = [relacion(C, A, '0.3000000000'), relacion(C, B, '0.4500000000'), relacion(C, A, '0.30')];
const window = { desde: '2026-11-24', hasta: '2026-12-08', dias: 15, zonaHoraria: 'America/Tijuana' };

test('consolida originales, asigna un solo saldo por almacén y convierte exactamente 167 y 23', () => {
  const original = JSON.stringify(entradas);
  const celdas = calcular(entradas, inventario, relaciones);
  const buscar = (id, clave) => celdas.find(c => c.hospital.id === id && c.clave === clave);
  assert.equal(buscar(1, A).directa, 50);
  assert.equal(buscar(1, A).cobertura, 0);
  assert.deepEqual(buscar(1, C).propuestas.map(p => [p.origen, p.factor, p.piezas]), [[A, '10/3', 167], [B, '20/9', 23]]);
  assert.equal(buscar(1, C).directa, 100);
  assert.equal(buscar(1, C).sustituta, 190);
  assert.deepEqual([buscar(1, D).cobertura, buscar(2, D).cobertura], [2, 1]);
  assert.equal(buscar(3, EXCEPCIONAL).faltante, null);
  assert.equal(buscar(4, EXCEPCIONAL).cobertura, null);
  for (const c of celdas.filter(c => c.cobertura !== null)) assert.equal(c.directa, c.cobertura + c.faltante);
  assert.equal(celdas.reduce((n, c) => n + c.directa, 0), entradas.reduce((n, c) => n + c.directa, 0));
  assert.equal(JSON.stringify(entradas), original);
  const [limite] = calcular([demanda(norte, D, 8)], [saldo(D, 'AZT', '3.9999999999999999')], []);
  assert.equal(limite.cobertura, 3);
});

test('bloquea factores contradictorios, autorrelaciones, cascadas y ciclos', () => {
  const celdas = calcular([demanda(norte, A, 5), demanda(norte, B, 5), demanda(norte, C, 5)],
    [saldo(A, 'AZT', 1), saldo(B, 'AZT', 1), saldo(C, 'AZT', 1)], [
      relacion(A, B, '1'), relacion(A, B, '2'),
      relacion(A, A, '100'), relacion(A, C, 'NaN'), relacion(A, C, '1'),
    ]);
  const origen = celdas.find(c => c.clave === A);
  const destino = celdas.find(c => c.clave === C);
  assert.ok(origen.notas.some(n => n.includes('contradictorios')));
  assert.ok(destino.notas.some(n => n.includes('ciclo')));
  assert.equal(destino.sustituta, 4);
  assert.equal(origen.sustituta, 0);
  const soloDirecta = calcular([demanda(norte, A, 5)],
    [saldo(A, 'AZT', 0), saldo(B, 'AZT', 1), saldo(C, 'AZT', 4)],
    [relacion(A, B, '1'), relacion(B, C, '1')]);
  assert.deepEqual(soloDirecta.map(c => [c.clave, c.directa, c.sustituta]), [[A, 5, 0], [B, 0, 5]]);
});

test('el XLSX materializa celdas y totales, aplica formato y conserva las incidencias', async () => {
  const celdas = calcular(entradas, inventario, relaciones);
  const libro = crearLibroMatrizHospitalaria({
    window, generadoEn: '2026-12-09T00:30:00Z',
    cortes: { AZM: null, AZT: '2026-12-08T17:00:00Z', AZE: '2026-12-08T16:00:00Z' }, celdas,
  });
  const buffer = await libro.xlsx.writeBuffer();
  const copia = new ExcelJS.Workbook();
  await copia.xlsx.load(buffer);
  assert.deepEqual(copia.worksheets.map(s => s.name), ['Ensenada', 'Mexicali', 'Tijuana', 'Clasificación pendiente']);
  for (const hoja of copia.worksheets) {
    assert.equal(hoja.getCell('A3').value, 'No.');
    const columnaTotal = hoja.name === 'Tijuana' ? 7 : 6;
    assert.equal(hoja.getCell(3, columnaTotal).value, 'TOTAL GENERAL');
    const claves = new Set();
    hoja.eachRow((fila, numero) => {
      if (numero < 4 || numero > hoja.rowCount - 3) return;
      assert.equal(claves.has(fila.getCell(2).value), false);
      claves.add(fila.getCell(2).value);
      assert.equal(fila.getCell(columnaTotal).value,
        (fila.getCell(5).value ?? 0) + (columnaTotal === 7 ? fila.getCell(6).value ?? 0 : 0));
      fila.eachCell(celda => assert.notEqual(celda.type, ExcelJS.ValueType.Formula));
    });
  }
  const hoja = copia.getWorksheet('Tijuana');
  assert.equal(hoja.getCell('D2').value, 'CLUES');
  assert.equal(hoja.getCell('E2').value, norte.clues);
  assert.equal(hoja.getCell('F2').value, sur.clues);
  assert.deepEqual(hoja.getRow(3).values.slice(1), [
    'No.', 'CLAVE', 'DESCRIPCIÓN', 'TIPO', norte.nombre, sur.nombre,
    'TOTAL GENERAL', 'EXISTENCIA AZM', 'EXISTENCIA AZT', 'EXISTENCIA AZE', 'OBSERVACIONES',
  ]);
  assert.deepEqual(hoja.columns.map(c => c.width), [7, 20, 70, 10, 22, 22, 16, 22, 22, 22, 68]);
  assert.equal(hoja.getRow(3).height, 46.25);
  assert.equal(hoja.views[0].xSplit, 4);
  assert.equal(hoja.views[0].ySplit, 3);
  const destino = hoja.getRows(4, hoja.rowCount - 3).find(r => r.getCell(2).value === C);
  assert.equal(hoja.getCell(destino.number - 1, 2).value, A);
  assert.equal(destino.getCell(5).value, 290);
  assert.equal(destino.getCell(7).value, 290);
  assert.equal(destino.getCell(7).numFmt, '#,##0');
  assert.equal(destino.getCell(2).fill.fgColor.argb, 'FFFFF2CC');
  assert.equal(destino.getCell(6).value, null);
  assert.match(destino.getCell(11).value, /167 piezas.*23 piezas/);
  assert.equal(copia.getWorksheet('Mexicali').getCell('G4').value, 'Sin datos');
  assert.equal(hoja.getCell(4, 9).value, 0);
  assert.equal(hoja.getCell(hoja.rowCount - 1, 7).value, 190);
  if (process.env.MATRIZ_XLSX_SIMULADO) await fs.writeFile(process.env.MATRIZ_XLSX_SIMULADO, Buffer.from(buffer));
});

test('la adscripción exige coincidencia de ID y CLUES y no se deduce del municipio', async () => {
  const demanda = [
    { ...norte, municipio: 'TIJUANA', clave: A, piezas: '2' },
    { ...sur, municipio: 'TIJUANA', clave: A, piezas: '3' },
    { id: 987, clues: 'BCIMB000999', nombre: 'Unidad simulada', municipio: 'TIJUANA', clave: A, piezas: '4' },
  ];
  const db = { connect: async () => ({
    query: async sql => ({ rows: sql.includes('WITH folios') ? demanda : [] }),
    release() {},
  }) };
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Tijuana' }).format(new Date());
  const ayer = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Tijuana' }).format(new Date(Date.now() - 86400000));
  const matriz = await leerMatrizHospitalariaJurisdiccional({ desde: ayer, hasta: hoy }, db, new Map([
    [norte.id, { clues: norte.clues, jurisdiccion: 'Ensenada', almacen: 'AZE' }],
    [sur.id, { clues: 'BCIMB000000', jurisdiccion: 'Tijuana', almacen: 'AZT' }],
  ]));
  const resultado = new Map(matriz.celdas.map(({ hospital, directa, faltante }) =>
    [hospital.id, [hospital.jurisdiccion, hospital.almacen, directa, faltante]]));
  assert.deepEqual(resultado.get(norte.id), ['Ensenada', 'AZE', 2, null]);
  assert.deepEqual(resultado.get(sur.id), [null, null, 3, null]);
  assert.deepEqual(resultado.get(987), [null, null, 4, null]);
});

test('la lectura usa un cliente simulado y un solo corte de transacción, sin escrituras', async () => {
  const consultas = [];
  const db = { connect: async () => ({
    query: async (sql, args) => { consultas.push({ sql, args }); return { rows: [] }; },
    release: () => consultas.push({ sql: 'RELEASE' }),
  }) };
  const hoy = new Date();
  const formatear = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Tijuana' }).format(d);
  const hasta = formatear(hoy), desde = formatear(new Date(hoy.getTime() - 86400000));
  const resultado = await leerMatrizHospitalariaJurisdiccional({ desde, hasta }, db);
  assert.deepEqual(resultado.celdas, []);
  assert.match(consultas[0].sql, /^BEGIN.*REPEATABLE READ READ ONLY$/);
  assert.equal(consultas.filter(q => q.args).length, 4);
  assert.match(consultas[1].sql, /v\.origen = 'SOLICITUDES_V2'/);
  assert.doesNotMatch(consultas[1].sql, /universo_hospital/);
  assert.match(consultas[3].sql, /BCIMB001405.*BCIMB001335.*BCIMB001340/s);
  assert.deepEqual(consultas.slice(-2).map(q => q.sql), ['COMMIT', 'RELEASE']);
});

test('la descarga del Concentrado responde con el XLSX jurisdiccional', async (t) => {
  const { pool } = require('../dist/db/pool');
  const Controller = require('../dist/controllers/concentrado-segundo-nivel-v2.controller').default;
  t.mock.method(pool, 'connect', async () => ({
    query: async sql => {
      if (sql.includes('WITH folios')) return { rows: [
        { id: 1, clues: 'BCIMB000010', nombre: 'Hospital simulado Ensenada', municipio: '', clave: D, piezas: '5' },
        { id: 2, clues: 'BCIMB000676', nombre: 'Hospital simulado Tecate', municipio: '', clave: A, piezas: '50' },
      ] };
      if (sql.includes('public.homologos')) return { rows: [relacion(C, A, '0.30')] };
      if (sql.includes('public.tmp_existencias')) return { rows: [saldo(A, 'AZT', '0'), saldo(C, 'AZT', '500')] };
      return { rows: [] };
    },
    release() {},
  }));
  const controller = new Controller();
  const fecha = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Tijuana' });
  const query = { desde: fecha.format(new Date(Date.now() - 86400000)), hasta: fecha.format(new Date()) };
  const respuesta = {
    type(tipo) { this.tipo = tipo; return this; },
    attachment(nombre) { this.nombre = nombre; return this; },
    send(archivo) { this.archivo = archivo; },
  };
  await controller.matrizDistribucion({ query: { ...query, formato: 'xlsx' } }, respuesta);
  assert.equal(respuesta.tipo, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const libro = await new ExcelJS.Workbook().xlsx.load(respuesta.archivo);
  assert.deepEqual(libro.worksheets.map(s => s.name), ['Ensenada', 'Tijuana']);
  const hoja = libro.getWorksheet('Tijuana');
  assert.equal(hoja.getCell('E2').value, 'BCIMB000676');
  assert.equal(hoja.getCell('E3').value, 'Hospital simulado Tecate');
  assert.equal(hoja.getCell('B5').value, C);
  assert.equal(hoja.getCell('E5').value, 167);
  assert.equal(hoja.getCell('F5').value, 167);
  const json = { filas: [] };
  t.mock.method(controller.service, 'matrizDistribucion', async () => json);
  await controller.matrizDistribucion({ query }, { json: body => assert.equal(body, json) });
});
