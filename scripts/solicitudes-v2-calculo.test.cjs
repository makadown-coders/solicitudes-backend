const assert = require('node:assert/strict');
const test = require('node:test');
const { calcularAnalisisOperativoSegundoNivel } = require('../dist/services/solicitudes-segundo-nivel-calculo');
const calculos = require('../dist/helpers/analisis-operativo-solicitud');

const base = '010.000.0022.00';
const estatal = '160.000.0001';
const candidato = '080.235.1098';
const ausente = { estado: 'SIN_REGISTROS', existencia: null, ultimaCargaObservada: null };
const disponible = existencia => ({ estado: 'DISPONIBLE', existencia, ultimaCargaObservada: null });
const fila = (clave, AZE = ausente, AZM = ausente) => ({ clave, almacenes: { AZM, AZT: ausente, AZE } });

function preparar(inventarioPorClave, homologos = [], referencia = { criterio: 'GEOGRAFICO_REFERENCIAL', almacen: 'AZE' }) {
  return {
    unidadId: 173, inventarioPorClave, homologos, referencia,
    articulos: Object.freeze([
      Object.freeze({ clave: base, cantidad: 10, cpm: 0, tipoInsumo: 'Medicamento', perteneceUniverso: true }),
      Object.freeze({ clave: estatal, cantidad: 8, cpm: null, tipoInsumo: null, perteneceUniverso: false }),
    ]),
    consultadoEn: '2026-12-01T10:00:00Z', ultimaCargaPorAlmacen: { AZM: null, AZT: null, AZE: null },
  };
}

function relacion(clave, factor, direccion = 'DIRECTA', datos = {}) {
  return { clave, candidato, factor, direcciones: [direccion], estado: 'RELACION_POTENCIAL', ...datos };
}

function estimaciones(resultado) {
  return resultado.analisisInterno.map(fila => [fila.surtimientoPotencial, fila.faltanteEstimado, fila.coberturaPotencial]);
}

test('estima coberturas completa y parcial, también para claves estatales excepcionales con CPM ausente', () => {
  const datos = preparar([fila(base, disponible(100)), fila(estatal, disponible(2))]);
  const resultado = calcularAnalisisOperativoSegundoNivel(datos);
  assert.deepEqual(estimaciones(resultado), [[10, 0, 1], [2, 6, 0.25]]);
  assert.equal(resultado.articulos, datos.articulos);
  assert.equal(resultado.analisisInterno[1].perteneceUniverso, false);
  assert.equal(resultado.analisisInterno[1].cpm, null);
});

test('mantiene el cero y deja no disponible el saldo ausente, fallido, negativo o sin referencia', () => {
  const datos = preparar([fila(base, disponible(0)), fila(estatal, ausente, disponible(500))]);
  assert.deepEqual(estimaciones(calcularAnalisisOperativoSegundoNivel(datos)), [[0, 10, 0], [null, null, null]]);
  const sinReferencia = calcularAnalisisOperativoSegundoNivel({ ...datos, referencia: { criterio: 'NO_DISPONIBLE', almacen: null } });
  assert.deepEqual(estimaciones(sinReferencia), [[null, null, null], [null, null, null]]);
  for (const saldo of [{ ...ausente, estado: 'ERROR_CONSULTA' }, disponible(-1), disponible(Infinity)]) {
    const [resultado] = calcularAnalisisOperativoSegundoNivel(preparar([fila(base, saldo)])).analisisInterno;
    assert.equal(resultado.estadoEstimacion, 'NO_DISPONIBLE');
    assert.equal(resultado.faltanteEstimado, null);
  }
});

test('propone cantidades teóricas directas e inversas por clave sin acumular un candidato compartido', () => {
  const datos = preparar([
    fila(base, disponible(5)), fila(estatal, disponible(2)), fila(candidato, ausente, disponible(3)),
  ], [relacion(base, 1.25), relacion(estatal, 0.25, 'INVERSA')]);
  const { sustitucionesPotenciales } = calcularAnalisisOperativoSegundoNivel(datos);
  assert.deepEqual(sustitucionesPotenciales.map(p => [p.clave, p.candidato, p.direcciones[0], p.factor,
    p.faltanteOriginal, p.cantidadTeorica, p.existenciaReferencia, p.almacenes.AZM.existencia]), [
    [base, candidato, 'DIRECTA', 1.25, 5, 7, null, 3],
    [estatal, candidato, 'INVERSA', 0.25, 6, 2, null, 3],
  ]);
});

test('omite propuestas sin faltante conocido, sin saldo positivo o con factores inválidos o contradictorios', () => {
  const saldos = [fila(base, disponible(10)), fila(estatal, disponible(0)), fila(candidato, disponible(3))];
  const homologos = [relacion(base, 1), ...[0, -1, Infinity, NaN, null].map(factor => relacion(estatal, factor)),
    relacion(estatal, 1, 'DIRECTA', { estado: 'REVISAR_FACTORES_CONTRADICTORIOS' })];
  assert.deepEqual(calcularAnalisisOperativoSegundoNivel(preparar(saldos, homologos)).sustitucionesPotenciales, []);
  for (const inventario of [[fila(estatal), fila(candidato, disponible(3))], [fila(estatal, disponible(0)), fila(candidato, disponible(0))]]) {
    assert.deepEqual(calcularAnalisisOperativoSegundoNivel(preparar(inventario, [relacion(estatal, 1)])).sustitucionesPotenciales, []);
  }
});

test('las funciones compartidas conservan las fórmulas de Wishlist, incluidos redondeo y mínimo', () => {
  for (const [cantidad, existencia, factor] of [[10, 12, 2], [10, 3, 0.5], [4, 1, 1 / 3], [1, 0, 1e-10], [3, -2, 1.25]]) {
    const surtimiento = calculos.calcularSurtimientoDirecto(cantidad, existencia);
    const faltante = calculos.calcularFaltanteDirecto(cantidad, surtimiento);
    assert.equal(surtimiento, Math.min(cantidad, existencia));
    assert.equal(faltante, Math.max(cantidad - Math.min(cantidad, existencia), 0));
    if (faltante > 0) assert.equal(calculos.calcularCantidadTeoricaSustituta(faltante, factor),
      Math.max(1, Math.ceil(faltante * factor - 1e-9)));
  }
});
