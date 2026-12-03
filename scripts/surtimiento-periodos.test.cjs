const assert = require('node:assert/strict');
const { cabeceraElegible, conciliar, detectarSustituciones, rangoUltimos30 } = require('../dist/services/surtimiento-calculo');

const rango = rangoUltimos30('2026-11-19');
assert.deepEqual(rango, { desde: '2026-10-21', hasta: '2026-11-19' });

const almacenes = [
  { id: 10, nombre: 'AZM', zonas: ['AZM'] },
  { id: 20, nombre: 'AZT', zonas: ['AZT'] },
  { id: 30, nombre: 'AZE', zonas: ['AZE'] },
];
const centros = [{ id: 1, clues: 'BC1', nombre: 'Centro Uno', municipio: 'Tijuana', jurisdiccion: 'TIJUANA', unico: true }];
const cab = (id, fecha, periodo = 'octubre 2026') => ({ id, clues: 'BC1', periodo, fecha, tipo: 'Ordinario', contexto: true });

// 1-3. Ventana A: solicitud dentro, anterior y posterior (incluso con periodo_texto distinto)
const consultaAB = {
  ventanaSolicitudes: { desde: '2026-10-29', hasta: '2026-11-05' },
  ventanaSalidas: { desde: '2026-11-10', hasta: '2026-11-18' },
  zonas: ['AZM', 'AZT', 'AZE'],
};
assert.equal(cabeceraElegible(consultaAB, cab('IN1', '2026-10-29', 'septiembre 2026')), true);
assert.equal(cabeceraElegible(consultaAB, cab('IN2', '2026-11-05', 'diciembre 2026')), true);
assert.equal(cabeceraElegible(consultaAB, cab('BEFORE', '2026-10-28', 'noviembre 2026')), false);
assert.equal(cabeceraElegible(consultaAB, cab('AFTER', '2026-11-06', 'noviembre 2026')), false);

// 4-10, 13-14. Cruce de meses, salidas dentro/antes/después de B, AZM+AZT+AZE en común, positivos y negativos,
// solicitudes repetidas (aviso) y sustituciones solo con salidas dentro de B.
const cabeceras = [
  cab('A1', '2026-10-29', 'octubre 2026'),
  cab('A2', '2026-11-02', 'noviembre 2026'),
  cab('OUT_A', '2026-10-20', 'octubre 2026'),
];
const detalles = [
  { id: 'A1', clave: '010.000.0001.00', cantidad: 60, invalido: false, descripcion: 'Insumo 1' },
  { id: 'A2', clave: '010.000.0001.00', cantidad: 40, invalido: false, descripcion: 'Insumo 1' },
  { id: 'OUT_A', clave: '010.000.0001.00', cantidad: 500, invalido: false, descripcion: 'Fuera de A' },
];
const salidas = [
  // Dentro de B (AZM + AZT + AZE, con movimiento negativo)
  { origen: 10, destino: 1, clave: '010.000.0001.00', cantidad: 50, invalidas: 0, dia: '2026-11-10', descripcion: 'SAS', centro: true, identificado: true },
  { origen: 20, destino: 1, clave: '010.000.0001.00', cantidad: 30, invalidas: 0, dia: '2026-11-18', descripcion: 'SAS', centro: true, identificado: true },
  { origen: 30, destino: 1, clave: '010.000.0001.00', cantidad: -5, invalidas: 0, dia: '2026-11-14', descripcion: 'Devolución', centro: true, identificado: true },
  // Fuera de B (antes y después): NO deben entrar
  { origen: 10, destino: 1, clave: '010.000.0001.00', cantidad: 99, invalidas: 0, dia: '2026-11-09', descripcion: 'Antes de B', centro: true, identificado: true },
  { origen: 20, destino: 1, clave: '010.000.0001.00', cantidad: 99, invalidas: 0, dia: '2026-11-19', descripcion: 'Después de B', centro: true, identificado: true },
  // Sustitutas: una dentro de B y otra fuera de B
  { origen: 10, destino: 1, clave: '010.000.9999.00', cantidad: 10, invalidas: 0, dia: '2026-11-12', descripcion: 'Sustituta en B', centro: true, identificado: true },
  { origen: 10, destino: 1, clave: '010.000.8888.00', cantidad: 10, invalidas: 0, dia: '2026-11-20', descripcion: 'Sustituta fuera B', centro: true, identificado: true },
];

const res = conciliar(consultaAB, '2026-11-19', centros, almacenes, cabeceras, detalles, salidas);
assert.equal(res.filas.length, 1);
assert.equal(res.filas[0].solicitado, 100);
assert.equal(res.filas[0].surtido, 75); // 50 + 30 - 5; excluye 99 antes y 99 después
assert.equal(res.filas[0].pendiente, 25);
assert.equal(res.filas[0].cobertura, 75);
assert.ok(res.incidencias.some(i => i.includes('2 solicitudes acumuladas')));
assert.equal(res.limitacionesTemporales.length, 1);
assert.equal(res.sinSolicitud.length, 1);
assert.equal(res.sinSolicitud[0].clave, '010.000.9999.00');

const susts = detectarSustituciones(res, [
  { claveConsultada: '010.000.0001.00', candidato: '010.000.9999.00', direccion: 'FORWARD', factor: 1 },
  { claveConsultada: '010.000.0001.00', candidato: '010.000.8888.00', direccion: 'FORWARD', factor: 1 },
]);
assert.equal(susts.length, 1);
assert.equal(susts[0].claveSustituta, '010.000.9999.00');

// 8. Selección de un solo almacén (AZM)
const soloAzm = conciliar({ ...consultaAB, zonas: ['AZM'] }, '2026-11-19', centros, almacenes, cabeceras, detalles, salidas);
assert.equal(soloAzm.filas[0].surtido, 50);

// 11. Intervalo de un solo día (desde === hasta)
const unDia = {
  ventanaSolicitudes: { desde: '2026-11-02', hasta: '2026-11-02' },
  ventanaSalidas: { desde: '2026-11-10', hasta: '2026-11-10' },
  zonas: ['AZM', 'AZT', 'AZE'],
};
const resUnDia = conciliar(unDia, '2026-11-19', centros, almacenes, cabeceras, detalles, salidas);
assert.equal(resUnDia.filas[0].solicitado, 40);
assert.equal(resUnDia.filas[0].surtido, 50);
assert.equal(resUnDia.filas[0].excedente, 10);

console.log('surtimiento-periodos: dos ventanas independientes, límites, neteo, almacén único y sustituciones correctas');
