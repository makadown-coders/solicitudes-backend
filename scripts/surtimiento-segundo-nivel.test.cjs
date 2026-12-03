const assert = require('node:assert/strict');
const {
  conciliarSegundoNivel,
  detectarSustituciones2N,
} = require('../dist/services/surtimiento-segundo-nivel-calculo');

const almacenes = [
  { id: 10, nombre: 'AZM', zonas: ['AZM'] },
  { id: 20, nombre: 'AZT', zonas: ['AZT'] },
  { id: 30, nombre: 'AZE', zonas: ['AZE'] },
];
const hospitales = [
  { id: 1, clues: 'BCIMB000010', cluessa: 'BCSSA000010', nombre: 'HGT', municipio: 'TIJUANA', jurisdiccion: 'TIJUANA', unico: true },
  { id: 2, clues: 'BCIMB000020', cluessa: 'BCSSA000020', nombre: 'HGM', municipio: 'MEXICALI', jurisdiccion: 'MEXICALI', unico: true },
];

const consulta = {
  ventanaSolicitudes: { desde: '2026-11-01', hasta: '2026-11-05' },
  ventanaSalidas: { desde: '2026-11-10', hasta: '2026-11-18' },
  zonas: ['AZM', 'AZT', 'AZE'],
};

const cabeceras = [
  // Legado (excluido)
  { id: 'LEG-1', origen: 'LEGADO', clues: 'BCIMB000010', periodo: 'noviembre 2026', fecha: '2026-11-02', tipo: 'Ordinario' },
  // V2 dentro de A
  { id: 'V2-1', origen: 'SOLICITUDES_V2', clues: 'BCIMB000010', periodo: 'noviembre 2026', fecha: '2026-11-01', tipo: 'Ordinario' },
  { id: 'V2-2', origen: 'SOLICITUDES_V2', clues: 'BCIMB000010', periodo: 'noviembre 2026', fecha: '2026-11-05', tipo: 'Ordinario' },
  // V2 fuera de A
  { id: 'V2-OUT', origen: 'SOLICITUDES_V2', clues: 'BCIMB000010', periodo: 'noviembre 2026', fecha: '2026-11-06', tipo: 'Ordinario' },
];

const detalles = [
  { id: 'LEG-1', clave: '010.000.0022.00', cantidad: 999, invalido: false, descripcion: 'Legado', tipoInsumo: 'MEDICAMENTO' },
  { id: 'V2-1', clave: '010.000.0022.00', cantidad: 60, invalido: false, descripcion: 'Paracetamol', tipoInsumo: 'MEDICAMENTO' },
  { id: 'V2-2', clave: '010.000.0022.00', cantidad: 40, invalido: false, descripcion: 'Paracetamol', tipoInsumo: 'MEDICAMENTO' },
  { id: 'V2-1', clave: '160.001.0005.00', cantidad: 50, invalido: false, descripcion: 'Estatal 160', tipoInsumo: 'MATERIAL DE CURACION' },
  { id: 'V2-OUT', clave: '010.000.0022.00', cantidad: 500, invalido: false, descripcion: 'Fuera A', tipoInsumo: 'MEDICAMENTO' },
];

const salidasSas = [
  // Dentro de B (neteo positivo + negativo)
  { origen: 20, destino: 1, clave: '010.000.0022.00', cantidad: 50, invalidas: 0, dia: '2026-11-10', descripcion: 'SAS' },
  { origen: 10, destino: 1, clave: '010.000.0022.00', cantidad: -10, invalidas: 0, dia: '2026-11-15', descripcion: 'Devolución' },
  // Fuera de B
  { origen: 20, destino: 1, clave: '010.000.0022.00', cantidad: 99, invalidas: 0, dia: '2026-11-09', descripcion: 'Antes B' },
  { origen: 20, destino: 1, clave: '010.000.0022.00', cantidad: 99, invalidas: 0, dia: '2026-11-19', descripcion: 'Después B' },
  // Sustituta en B sin solicitud
  { origen: 20, destino: 1, clave: '160.001.9999.00', cantidad: 20, invalidas: 0, dia: '2026-11-14', descripcion: 'Sustituta SAS' },
];

const recepcionesCita = [
  // Válida en B (suma junto con SAS = 40 + 80 = 120 -> cobertura cap 100%, excedente 20)
  { citaId: 101, ordenSuministro: 'OS-1', destino: 1, cluesDestino: 'BCSSA000010', clave: '010.000.0022.00', pzasRecibidas: 80, fechaRecepcionMax: '2026-11-12', estatus: 'ENTREGADA', recibido: true, descripcion: 'Cita Paracetamol', resolucionUnica: true },
  // Duplicada interna (mismo citaId -> no debe sumarse dos veces)
  { citaId: 101, ordenSuministro: 'OS-1', destino: 1, cluesDestino: 'BCSSA000010', clave: '010.000.0022.00', pzasRecibidas: 80, fechaRecepcionMax: '2026-11-12', estatus: 'ENTREGADA', recibido: true, descripcion: 'Cita Paracetamol', resolucionUnica: true },
  // Cancelada (excluida con incidencia)
  { citaId: 102, ordenSuministro: 'OS-2', destino: 1, cluesDestino: 'BCIMB000010', clave: '160.001.0005.00', pzasRecibidas: 30, fechaRecepcionMax: '2026-11-13', estatus: 'CANCELADA', recibido: true, descripcion: 'Cancelada', resolucionUnica: true },
  // Contradictoria (recibido=false con piezas > 0 -> excluida con incidencia)
  { citaId: 103, ordenSuministro: 'OS-3', destino: 1, cluesDestino: 'BCIMB000010', clave: '160.001.0005.00', pzasRecibidas: 15, fechaRecepcionMax: '2026-11-14', estatus: 'PENDIENTE', recibido: false, descripcion: 'Contradictoria', resolucionUnica: true },
  // Fuera de B
  { citaId: 104, ordenSuministro: 'OS-4', destino: 1, cluesDestino: 'BCIMB000010', clave: '160.001.0005.00', pzasRecibidas: 40, fechaRecepcionMax: '2026-11-20', estatus: 'ENTREGADA', recibido: true, descripcion: 'Fuera B', resolucionUnica: true },
  // Sin recepción (pzasRecibidas = 0)
  { citaId: 105, ordenSuministro: 'OS-5', destino: 1, cluesDestino: 'BCIMB000010', clave: '160.001.0005.00', pzasRecibidas: 0, fechaRecepcionMax: '2026-11-14', estatus: 'PROGRAMADA', recibido: false, descripcion: 'Sin recepción', resolucionUnica: true },
  // Sustituta proveniente de Citas
  { citaId: 106, ordenSuministro: 'OS-6', destino: 1, cluesDestino: 'BCIMB000010', clave: '160.001.9999.00', pzasRecibidas: 10, fechaRecepcionMax: '2026-11-16', estatus: 'ENTREGADA', recibido: true, descripcion: 'Sustituta Cita', resolucionUnica: true },
];

const res = conciliarSegundoNivel(consulta, '2026-11-19', hospitales, almacenes, cabeceras, detalles, salidasSas, recepcionesCita);
const fPara = res.filas.find(f => f.clave === '010.000.0022.00');
const f160 = res.filas.find(f => f.clave === '160.001.0005.00');

assert.equal(fPara.solicitado, 100);
assert.equal(fPara.surtidoSas, 40); // 50 - 10
assert.equal(fPara.recibidoCita, 80); // deduplicada citaId 101
assert.equal(fPara.surtidoTotal, 120);
assert.equal(fPara.cubierto, 100);
assert.equal(fPara.excedente, 20);
assert.equal(fPara.pendiente, 0);
assert.equal(fPara.cobertura, 100); // nunca > 100%

assert.equal(f160.solicitado, 50);
assert.equal(f160.recibidoCita, 0); // excluyó cancelada, contradictoria, fuera de B y sin recepción
assert.equal(f160.pendiente, 50);
assert.ok(res.incidencias.some(i => i.includes('Cita 102') && i.includes('estatus incompatible')));
assert.ok(res.incidencias.some(i => i.includes('Cita 103') && i.includes('contradictoria')));

// Filtro de un solo almacén SAS (AZM) NO excluye Citas
const soloAzm = conciliarSegundoNivel({ ...consulta, zonas: ['AZM'] }, '2026-11-19', hospitales, almacenes, cabeceras, detalles, salidasSas, recepcionesCita);
const fParaAzm = soloAzm.filas.find(f => f.clave === '010.000.0022.00');
assert.equal(fParaAzm.surtidoSas, -10); // solo AZM
assert.equal(fParaAzm.recibidoCita, 80); // Citas intactas!
assert.equal(fParaAzm.surtidoTotal, 70);

// Sustituciones potenciales con trazabilidad de fuente (SAS + CITAS)
const susts = detectarSustituciones2N(res, [
  { claveConsultada: '160.001.0005.00', candidato: '160.001.9999.00', direccion: 'FORWARD', factor: 1 },
]);
assert.equal(susts.length, 1);
assert.equal(susts[0].fuente, 'SAS + CITAS');
assert.equal(susts[0].cantidadSustituta, 30);

console.log('surtimiento-segundo-nivel: 24 escenarios SAS + Citas verificados correctamente');
