const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../dist/db/pool');
const Servicio = require('../dist/services/universos-abasto.service').default;
const Controlador = require('../dist/controllers/universos-abasto.controller').default;
const rutas = require('../dist/routes/universos-abasto').default;

const unidadId = 173, cluesimb = 'BCIMB000010';

function ficha(clave, cambios = {}) {
  return {
    clave, claveSolicitada: clave, descripcion: 'Ficha', presentacion: 'Caja', tipoInsumo: 'Medicamento',
    cpm: '0', perteneceUniverso: true, universoActivo: true, correspondenciaArticulo: true,
    estado: 'IDENTIFICADA', ...cambios,
  };
}

test('compara 334 fichas escalares y por lote, con incidencias, excepciones y CPM ausente o cero', async t => {
  const claves = Array.from({ length: 334 }, (_, i) => `160.${String(i).padStart(4, '0')}`);
  const rows = claves.map(clave => ficha(clave));
  Object.assign(rows[1], { perteneceUniverso: false, universoActivo: false, cpm: null, presentacion: null });
  Object.assign(rows[2], { estado: 'AMBIGUA' });
  Object.assign(rows[3], { estado: 'NO_IDENTIFICADA', correspondenciaArticulo: false, cpm: null });
  Object.assign(rows[4], { clave: '160.0004.01' });
  const consulta = t.mock.method(pool, 'query', async (sql, params) => {
    if (params.length === 1) return { rows: [{ id: unidadId }] };
    if (params.length === 2) {
      const { claveSolicitada, ...row } = rows.find(f => f.claveSolicitada === params[1]);
      return { rows: [row] };
    }
    assert.deepEqual(params, [unidadId, cluesimb, claves]);
    assert.match(sql, /upper\(trim\(cluesimb\)\) = \$2/);
    assert.match(sql, /u\.id = \$1 AND u\.activo AND \(SELECT count\(\*\) FROM unidades_clues\) = 1/);
    assert.match(sql, /unnest\(\$3::text\[\]\) WITH ORDINALITY/);
    assert.match(sql, /i\.total > 1 OR f\.total > 1/);
    assert.doesNotMatch(sql, /160\.0000/);
    return { rows };
  });
  const servicio = new Servicio();
  const individuales = [];
  for (const clave of claves) {
    await servicio.obtenerUnidad(unidadId);
    individuales.push(await servicio.consultarClaveExactaV2(unidadId, clave));
  }
  assert.equal(consulta.mock.callCount(), 668);
  const lote = await servicio.verificarClavesV2({ unidadId, cluesimb, claves });
  assert.equal(consulta.mock.callCount(), 669);
  assert.deepEqual(lote.map(f => f.claveSolicitada), claves);
  assert.deepEqual(lote.map(({ claveSolicitada, universoActivo, camposFaltantes, ...f }) => f), individuales);
  assert.equal(lote[0].cpm, 0);
  assert.equal(lote[1].cpm, null);
  assert.equal(lote[1].perteneceUniverso, false);
  assert.deepEqual(lote[1].camposFaltantes, ['presentacion']);
  assert.equal(lote[4].claveSolicitada, '160.0004');
  assert.equal(lote[4].clave, '160.0004.01');
});

test('la ruta de lectura por POST valida el lote y rechaza una identidad sin coincidencia', async t => {
  const ruta = rutas.stack.find(capa => capa.route?.path === '/unidades/:unidadId/verificacion-v2');
  assert.equal(ruta.route.methods.post, true);
  const consultar = t.mock.fn(async () => null);
  const controlador = new Controlador({ verificarClavesV2: consultar });
  async function enviar(claves, datos = {}) {
    let status = 200, body;
    const res = {
      set(k, v) { assert.deepEqual([k, v], ['Cache-Control', 'no-store']); return this; },
      status(v) { status = v; return this; },
      json(v) { body = v; return this; },
    };
    await controlador.verificarClavesV2({ params: { unidadId: '173' }, body: { cluesimb, claves, ...datos } }, res);
    return { status, body };
  }
  for (const claves of [[], Array(501).fill('160.0000'), ['160.0000', ' 160.0000 '], ['texto']]) {
    assert.equal((await enviar(claves)).status, 400);
  }
  assert.equal((await enviar(['160.0000'], { cluesimb: 'inválida' })).status, 400);
  assert.equal(consultar.mock.callCount(), 0);
  assert.equal((await enviar(['160.0000'])).status, 404);
  assert.deepEqual(consultar.mock.calls[0].arguments, [{ unidadId, cluesimb, claves: ['160.0000'] }]);
  consultar.mock.mockImplementationOnce(async () => [ficha('160.0000')]);
  assert.deepEqual(await enviar(['160.0000']), { status: 200, body: { unidadId, cluesimb, data: [ficha('160.0000')] } });
});
