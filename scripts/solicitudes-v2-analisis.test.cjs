const assert = require('node:assert/strict');
const test = require('node:test');
const Analisis = require('../dist/services/solicitudes-segundo-nivel-analisis.service').default;

const base = '010.000.0022.00';
const estatal = '160.000.0001';
const candidato = '080.235.1098';
const contradictorio = '080.235.1155';
const solicitud = Object.freeze({ unidadId: 173, articulos: Object.freeze([
  Object.freeze({ clave: base, cantidad: 12, tipoInsumo: 'Medicamento', perteneceUniverso: true, cpm: 0 }),
  Object.freeze({ clave: estatal, cantidad: 8, tipoInsumo: null, perteneceUniverso: false, cpm: null }),
]) });

function arista(clave, candidato, factorOriginal, direccion = 'DIRECTA') {
  return { clave, candidato, factorOriginal, direccion, descripcion: 'Ficha institucional', presentacion: 'Caja' };
}

function escenario(t, { referencia = [{ almacen: 'AZE' }], existencias = [], homologos = [] } = {}) {
  const query = t.mock.fn(async (sql, parametros) => {
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|TRUNCATE|COMMIT)\b|public\.cpm|universo_hospital_2027/i);
    if (sql.includes('FROM public.unidad_medica um')) {
      assert.deepEqual(parametros, [173]);
      assert.match(sql, /BCIMB000133.*AZM/);
      assert.match(sql, /SAN QUINTÍN.*AZE/);
      return { rows: referencia };
    }
    if (sql.includes('FROM public.homologos')) {
      assert.deepEqual(parametros, [[base, estatal]]);
      assert.doesNotMatch(sql, /v_solicitud_primer_nivel_clave_excluida/);
      return { rows: homologos };
    }
    assert.match(sql, /FROM public\.tmp_existencias/);
    assert.match(sql, /COUNT\(DISTINCT almacen\) = 1/);
    assert.doesNotMatch(sql, /COALESCE/i);
    if (existencias instanceof Error) throw existencias;
    return { rows: existencias };
  });
  return { servicio: new Analisis({ query }), query };
}

test('lee en lote saldos y fechas por almacén, conserva cero y mantiene la solicitud validada', async t => {
  const fechas = ['2026-12-01T08:00:00.000Z', '2026-12-01T09:00:00.000Z', '2026-12-02T10:00:00.000Z'];
  const { servicio, query } = escenario(t, { existencias: [
    ...['AZM', 'AZT', 'AZE'].map((almacen, i) => ({ clave: base, almacen, existencia: String(i * 10), ultimaCargaObservada: fechas[i] })),
    { clave: estatal, almacen: 'AZE', existencia: '45', ultimaCargaObservada: '2026-12-02T12:00:00Z' },
  ] });
  const resultado = await servicio.preparar(solicitud);
  assert.equal(resultado.articulos, solicitud.articulos);
  assert.deepEqual(resultado.referencia, { criterio: 'GEOGRAFICO_REFERENCIAL', almacen: 'AZE' });
  assert.ok(Number.isFinite(Date.parse(resultado.consultadoEn)));
  assert.deepEqual(resultado.ultimaCargaPorAlmacen, { AZM: fechas[0], AZT: fechas[1], AZE: '2026-12-02T12:00:00.000Z' });
  const [ordinaria, excepcion] = resultado.inventarioPorClave;
  assert.deepEqual(Object.values(ordinaria.almacenes).map(s => s.existencia), [0, 10, 20]);
  assert.deepEqual(ordinaria.almacenes.AZM, { estado: 'DISPONIBLE', existencia: 0, ultimaCargaObservada: fechas[0] });
  assert.deepEqual(excepcion.almacenes.AZT, { estado: 'SIN_REGISTROS', existencia: null, ultimaCargaObservada: null });
  assert.equal(excepcion.almacenes.AZE.existencia, 45);
  assert.equal(query.mock.callCount(), 3);
  assert.deepEqual(query.mock.calls[2].arguments[1], [[base, estatal]]);
});

test('distingue fallo de consulta, sin registros y referencia geográfica desconocida', async t => {
  const fallo = escenario(t, { referencia: [], existencias: new Error('Fallo simulado') });
  const resultado = await fallo.servicio.preparar(solicitud);
  assert.deepEqual(resultado.referencia, { criterio: 'NO_DISPONIBLE', almacen: null });
  assert.deepEqual(resultado.ultimaCargaPorAlmacen, { AZM: null, AZT: null, AZE: null });
  for (const { almacenes } of resultado.inventarioPorClave) for (const saldo of Object.values(almacenes)) {
    assert.deepEqual(saldo, { estado: 'ERROR_CONSULTA', existencia: null, ultimaCargaObservada: null });
  }
  const vacio = await escenario(t).servicio.preparar(solicitud);
  assert.equal(vacio.inventarioPorClave[0].almacenes.AZM.estado, 'SIN_REGISTROS');
});

test('conserva dirección, fusiona equivalentes y separa contradicciones y candidatos compartidos', async t => {
  const { servicio, query } = escenario(t, { homologos: [
    arista(base, candidato, '2'), arista(base, candidato, '2.000'), arista(base, candidato, '0.5', 'INVERSA'),
    arista(estatal, candidato, '4', 'INVERSA'),
    arista(base, contradictorio, '3'), arista(base, contradictorio, '4'),
    arista(base, base, '1'), ...['0', '-1', 'NaN', 'Infinity'].map(factor => arista(base, '080.000.0001', factor)),
  ], existencias: [{ clave: candidato, almacen: 'AZT', existencia: '99', ultimaCargaObservada: null }] });
  const resultado = await servicio.preparar(solicitud);
  const [directa, inversa, conflicto] = resultado.homologos;
  assert.equal(resultado.homologos.length, 3);
  assert.deepEqual(directa.direcciones, ['DIRECTA', 'INVERSA']);
  assert.equal(directa.factoresObservados.length, 1);
  assert.equal(directa.factor, 2);
  assert.equal(directa.presentacion, 'Caja');
  assert.equal(inversa.clave, estatal);
  assert.equal(inversa.factor, 0.25);
  assert.equal(conflicto.estado, 'REVISAR_FACTORES_CONTRADICTORIOS');
  assert.equal(conflicto.factor, null);
  assert.equal(conflicto.factoresObservados.length, 2);
  assert.deepEqual(query.mock.calls[2].arguments[1], [[base, estatal, candidato, contradictorio]]);
  const inventario = resultado.inventarioPorClave.filter(fila => fila.clave === candidato);
  assert.equal(inventario.length, 1);
  assert.equal(inventario[0].almacenes.AZT.existencia, 99);
});
