const assert = require('node:assert/strict');
const test = require('node:test');
const {
  calcularMatrizHospitalaria,
  consolidarRegistrosV2,
  resolverAlmacenReferencia,
  validarRangoFechasConcentrado2N,
} = require('../dist/services/concentrado-segundo-nivel-v2.service');

// Validación de rango en America/Tijuana
const rDef = validarRangoFechasConcentrado2N('2026-11-01', '2026-11-30', '2026-12-03');
assert.deepEqual(rDef, { desde: '2026-11-01', hasta: '2026-11-30', dias: 30, zonaHoraria: 'America/Tijuana' });
assert.throws(() => validarRangoFechasConcentrado2N('2026-11-10', '2026-11-01', '2026-12-03'));
assert.throws(() => validarRangoFechasConcentrado2N('2026-11-01', '2026-12-04', '2026-12-03'));

const registros = [
  // Legado (debe excluirse siempre)
  { origen: 'LEGADO', solicitudId: 'LEG-1', fecha: '2026-11-10', jurisdiccion: 'TIJUANA', municipio: 'TIJUANA', unidad: 'Hospital General Tijuana', cluesimb: 'BCIMB000010', clave: '010.000.0022.00', descripcion: 'Paracetamol', presentacion: 'Caja', tipoInsumo: 'MEDICAMENTO', cantidad: 999 },
  // V2: múltiples solicitudes del mismo hospital, clave ordinaria + 160.* estatal + excepcional
  { origen: 'SOLICITUDES_V2', solicitudId: 'V2-1', fecha: '2026-11-05', jurisdiccion: 'TIJUANA', municipio: 'TIJUANA', unidad: 'Hospital General Tijuana', cluesimb: 'BCIMB000010', clave: '010.000.0022.00', descripcion: 'Paracetamol 500mg', presentacion: 'Caja c/10', tipoInsumo: 'MEDICAMENTO', cantidad: 100 },
  { origen: 'SOLICITUDES_V2', solicitudId: 'V2-2', fecha: '2026-11-12', jurisdiccion: 'TIJUANA', municipio: 'TIJUANA', unidad: 'Hospital General Tijuana', cluesimb: 'BCIMB000010', clave: '010.000.0022.00', descripcion: 'Paracetamol 500mg', presentacion: 'Caja c/10', tipoInsumo: 'MEDICAMENTO', cantidad: 50 },
  { origen: 'SOLICITUDES_V2', solicitudId: 'V2-2', fecha: '2026-11-12', jurisdiccion: 'TIJUANA', municipio: 'TIJUANA', unidad: 'Hospital General Tijuana', cluesimb: 'BCIMB000010', clave: '160.001.0005.00', descripcion: 'Insumo estatal 160', presentacion: 'Pieza', tipoInsumo: 'MATERIAL DE CURACION', cantidad: 25 },
  // Otro hospital en Mexicali, sin clasificación
  { origen: 'SOLICITUDES_V2', solicitudId: 'V2-3', fecha: '2026-11-15', jurisdiccion: 'MEXICALI', municipio: 'MEXICALI', unidad: 'Hospital General Mexicali', cluesimb: 'BCIMB000020', clave: '060.125.0001.00', descripcion: 'Gasa estéril', presentacion: null, tipoInsumo: null, cantidad: 40 },
  // Fuera de rango
  { origen: 'SOLICITUDES_V2', solicitudId: 'V2-OUT', fecha: '2026-10-15', jurisdiccion: 'ENSENADA', municipio: 'ENSENADA', unidad: 'Hospital General Ensenada', cluesimb: 'BCIMB000030', clave: '010.000.0022.00', descripcion: 'Paracetamol', presentacion: null, tipoInsumo: 'MEDICAMENTO', cantidad: 80 },
];

// 1-8. Solo V2, exclusión legado, KPIs, suma de cantidades, 160.*, orden determinista
const general = consolidarRegistrosV2(registros, { desde: '2026-11-01', hasta: '2026-11-30', page: 1, pageSize: 10 });
assert.equal(general.resumen.hospitales, 2);
assert.equal(general.resumen.solicitudes, 3);
assert.equal(general.resumen.clavesDistintas, 3);
assert.equal(general.resumen.piezas, 215); // 100 + 50 + 25 + 40 (sin 999 legado ni 80 fuera de rango)
assert.equal(general.total, 3);
assert.equal(general.data[0].jurisdiccion, 'MEXICALI');
assert.equal(general.data[0].tipoInsumo, 'SIN CLASIFICAR');
assert.equal(general.data[1].clave, '010.000.0022.00');
assert.equal(general.data[1].solicitudes, 2);
assert.equal(general.data[1].piezas, 150);
assert.equal(general.data[2].clave, '160.001.0005.00');

// 9-14. Filtros combinables e indicadores consistentes con filtros
const filtrado = consolidarRegistrosV2(registros, {
  desde: '2026-11-01', hasta: '2026-11-30',
  jurisdiccion: 'TIJUANA', municipio: 'TIJUANA', clues: 'BCIMB000010',
  clave: '160.', tipoInsumo: 'MATERIAL DE CURACION', search: 'estatal',
});
assert.equal(filtrado.total, 1);
assert.equal(filtrado.resumen.hospitales, 1);
assert.equal(filtrado.resumen.solicitudes, 1);
assert.equal(filtrado.resumen.piezas, 25);

// 15. Paginación
const pag2 = consolidarRegistrosV2(registros, { desde: '2026-11-01', hasta: '2026-11-30', page: 2, pageSize: 2 });

test('acotar fichas a claves de demanda conserva ganadores y reduce filas candidatas', () => {
  const normalizar = clave => clave?.trim().toUpperCase() || '';
  const demanda = [
    { clave: ' 010.A ', cantidad: 2 }, { clave: '010.a', cantidad: 3 },
    { clave: '160.B', cantidad: 1 }, { clave: 'SIN.FICHA', cantidad: 4 },
    { clave: 'SOLO.CERO', cantidad: 0 }, { clave: 'NEGATIVA', cantidad: -1 },
  ].filter(fila => normalizar(fila.clave) && fila.cantidad > 0);
  const catalogo = [
    { clave: '010.A', id: 1, activo: true }, { clave: ' 010.a ', id: 2, activo: true },
    { clave: '010.A', id: 3, activo: false }, { clave: '160.b', id: 4, activo: true },
    { clave: 'SOLO.CERO', id: 5, activo: true }, { clave: 'NEGATIVA', id: 6, activo: true },
    { clave: 'SIN.DEMANDA', id: 7, activo: true },
  ];
  const claves = new Set(demanda.map(fila => normalizar(fila.clave)));
  const candidatas = catalogo.filter(ficha => claves.has(normalizar(ficha.clave)));
  assert.equal(catalogo.length, 7);
  assert.equal(candidatas.length, 4);
  for (const usaActivo of [true, false]) {
    const resolver = fichas => demanda.map(fila => fichas
      .filter(ficha => normalizar(ficha.clave) === normalizar(fila.clave))
      .sort((a, b) => (usaActivo ? Number(b.activo) - Number(a.activo) : 0) || b.id - a.id)[0]?.id ?? null);
    assert.deepEqual(resolver(candidatas), resolver(catalogo));
    assert.deepEqual(resolver(candidatas), [usaActivo ? 2 : 3, usaActivo ? 2 : 3, 4, null]);
    assert.deepEqual(resolver([]), [null, null, null, null]);
  }
});

test('consultar y exportar conservan una sentencia, parámetros y contrato', async t => {
  const { pool } = require('../dist/db/pool');
  const Service = require('../dist/services/concentrado-segundo-nivel-v2.service').default;
  const fechas = { desde: '2026-11-01', hasta: '2026-11-30' };
  const resumen = { hospitales: 2, solicitudes: 3, claves_distintas: 3, piezas: 215 };
  const disponibles = { jurisdicciones: ['MEXICALI', 'TIJUANA'], municipios: ['MEXICALI', 'TIJUANA'],
    tipos_insumo: ['MATERIAL DE CURACION', 'MEDICAMENTO', 'SIN CLASIFICAR'] };
  const data = general.data.map(row => ({
    ...row, tipo_insumo: row.tipoInsumo, primera_solicitud: row.primeraSolicitud, ultima_solicitud: row.ultimaSolicitud,
  }));
  const consulta = t.mock.method(pool, 'query', async (sql, args) => {
    assert.equal((sql.match(/JOIN claves_periodo k/g) ?? []).length, 2);
    assert.match(sql, /SELECT DISTINCT clave FROM demanda_periodo/);
    assert.match(sql, /SELECT COUNT\(\*\)::int FROM consolidado/);
    assert.doesNotMatch(sql, /COUNT\(\*\) OVER|total_filas/);
    assert.match(sql, /json_agg\(p ORDER BY p.jurisdiccion, p.municipio, p.unidad, p.cluesimb, p.clave\)/);
    assert.deepEqual(args.slice(0, 8), [fechas.desde, fechas.hasta, '', '', '', '', '', '']);
    return { rows: [{ resumen, disponibles, total: data.length, data: data.slice(args[9], args[9] + args[8]) }] };
  });
  const service = new Service();
  const pagina = await service.consultar({ ...fechas, page: 2, pageSize: 2 });
  assert.equal(pagina.total, general.total);
  assert.deepEqual(pagina.resumen, general.resumen);
  assert.deepEqual(pagina.filtrosDisponibles, {
    jurisdicciones: disponibles.jurisdicciones,
    municipios: disponibles.municipios,
    tiposInsumo: disponibles.tipos_insumo,
  });
  assert.deepEqual(pagina.data, general.data.slice(2));
  const vacia = await service.consultar({ ...fechas, page: 3, pageSize: 2 });
  assert.deepEqual(vacia.data, []);
  assert.equal(vacia.total, general.total);
  const archivo = await service.consultar({ ...fechas, export: true, pageSize: 50000 });
  assert.deepEqual(archivo.data, general.data);
  assert.equal(archivo.truncated, undefined);
  assert.equal(consulta.mock.callCount(), 3);
});
assert.equal(pag2.total, 3);
assert.equal(pag2.data.length, 1);

// 19. Estado sin registros V2
const vacio = consolidarRegistrosV2(registros, { desde: '2026-01-01', hasta: '2026-01-31' });
assert.equal(vacio.total, 0);
assert.deepEqual(vacio.resumen, { hospitales: 0, solicitudes: 0, clavesDistintas: 0, piezas: 0 });

// --- Etapa 3: Matriz de Distribución Hospitalaria ---
assert.equal(resolverAlmacenReferencia('MEXICALI'), 'AZM');
assert.equal(resolverAlmacenReferencia('TIJUANA'), 'AZT');
assert.equal(resolverAlmacenReferencia('ENSENADA'), 'AZE');
assert.equal(resolverAlmacenReferencia('SIN JURISDICCION'), null);

const matriz = calcularMatrizHospitalaria(
  [
    // Dos hospitales en TIJUANA compiten por misma clave en AZT (existencia 100, demanda total 150)
    { jurisdiccion: 'TIJUANA', municipio: 'TIJUANA', unidad: 'HGT', cluesimb: 'BCIMB000010', clave: '010.000.0022.00', descripcion: 'Paracetamol', presentacion: 'Caja', tipoInsumo: 'MEDICAMENTO', solicitudes: 2, piezas: 100 },
    { jurisdiccion: 'TIJUANA', municipio: 'TECATE', unidad: 'HGTecate', cluesimb: 'BCIMB000011', clave: '010.000.0022.00', descripcion: 'Paracetamol', presentacion: 'Caja', tipoInsumo: 'MEDICAMENTO', solicitudes: 1, piezas: 50 },
    // Existencia cero vs desconocida
    { jurisdiccion: 'MEXICALI', municipio: 'MEXICALI', unidad: 'HGM', cluesimb: 'BCIMB000020', clave: '160.001.0005.00', descripcion: 'Estatal 160', presentacion: null, tipoInsumo: 'MATERIAL DE CURACION', solicitudes: 1, piezas: 30 },
    { jurisdiccion: 'ENSENADA', municipio: 'ENSENADA', unidad: 'HGE', cluesimb: 'BCIMB000030', clave: '060.125.0001.00', descripcion: 'Gasa', presentacion: null, tipoInsumo: 'MATERIAL DE CURACION', solicitudes: 1, piezas: 20 },
    // Hospital sin almacén de referencia
    { jurisdiccion: 'SIN JURISDICCION', municipio: 'OTRO', unidad: 'Hosp X', cluesimb: 'BCIMB000099', clave: '010.000.0022.00', descripcion: 'Paracetamol', presentacion: null, tipoInsumo: 'MEDICAMENTO', solicitudes: 1, piezas: 10 },
  ],
  [
    { clave: '010.000.0022.00', existenciaAzm: 500, existenciaAzt: 100, existenciaAze: null },
    { clave: '010.000.9999.00', existenciaAzm: null, existenciaAzt: 80, existenciaAze: null },
    { clave: '160.001.0005.00', existenciaAzm: 0, existenciaAzt: null, existenciaAze: null },
  ],
  [
    { clave: '010.000.0022.00', candidato: '010.000.9999.00', factor: 1 },
  ]
);

const hgt = matriz.find(f => f.cluesimb === 'BCIMB000010');
const hgte = matriz.find(f => f.cluesimb === 'BCIMB000011');
assert.equal(hgt.distribucionPotencial + hgte.distribucionPotencial, 100); // Sin sobreasignación de AZT=100
assert.equal(hgt.distribucionPotencial, 67);
assert.equal(hgte.distribucionPotencial, 33);
assert.equal(hgt.faltanteEstimado, 33);
assert.equal(hgt.homologoInformativo.clave, '010.000.9999.00'); // Informativo, no reemplaza clave

const hgm = matriz.find(f => f.cluesimb === 'BCIMB000020');
assert.equal(hgm.existenciaDisponible, 0);
assert.equal(hgm.distribucionPotencial, 0);
assert.equal(hgm.coberturaPotencial, 0);

const hge = matriz.find(f => f.cluesimb === 'BCIMB000030');
assert.equal(hge.existenciaDisponible, null); // Desconocida != 0
assert.equal(hge.distribucionPotencial, null);

const sinRef = matriz.find(f => f.cluesimb === 'BCIMB000099');
assert.equal(sinRef.almacenReferencia, null);
assert.equal(sinRef.distribucionPotencial, null);
assert.ok(sinRef.observaciones.includes('Pendiente de clasificación'));

console.log('concentrado-segundo-nivel-v2: Etapa 2 y Etapa 3 verificadas correctamente');
