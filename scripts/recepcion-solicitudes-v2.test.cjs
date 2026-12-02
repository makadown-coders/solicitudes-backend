const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../dist/db/pool');
const { FeatureFlagsController } = require('../dist/controllers/featureFlags.controller');
const { default: FeatureFlagsService, FLAG_SOLICITUDES_V2 } = require('../dist/services/featureFlags.service');

const fila = (scope, bool) => ({ scope, value_json: { bool } });
const global = bool => fila('global', bool);
const unidad = bool => fila('clues', bool);

for (const [nombre, rows, esperado] of [
  ['global deshabilitado', [global(false)], false],
  ['global habilitado', [global(true)], true],
  ['excepción de cierre por CLUES', [global(true), unidad(false)], false],
  ['excepción habilitada con global abierto', [global(true), unidad(true)], true],
  ['el cierre absoluto prevalece sobre la CLUES', [global(false), unidad(true)], false],
  ['global ausente aunque la excepción esté abierta', [unidad(true)], false],
  ['configuración inexistente o unidad no autorizada', [], false],
  ['valor mal formado', [global('true')], false],
]) {
  test(nombre, async t => {
    t.mock.method(pool, 'query', async (sql, params) => {
      assert.deepEqual(params, ['BCIMB000010', FLAG_SOLICITUDES_V2]);
      assert.match(sql, /\(SELECT count\(\*\) FROM unidad\) = 1/);
      assert.match(sql, /d\.es_segundo_nivel/);
      assert.match(sql, /h\.unidad_medica_id = u\.id AND h\.activo/);
      return { rows };
    });
    assert.equal(await new FeatureFlagsService().recepcionSolicitudesV2Habilitada(' bcimb000010 '), esperado);
  });
}

test('la CLUES inválida se rechaza sin consulta y el fallo de consulta cierra el flag', async t => {
  const consulta = t.mock.method(pool, 'query', async () => { throw new Error('Sin conexión'); });
  t.mock.method(console, 'error', () => {});
  const servicio = new FeatureFlagsService();
  assert.equal(await servicio.recepcionSolicitudesV2Habilitada('NO-VALIDA'), false);
  assert.equal(consulta.mock.callCount(), 0);
  assert.equal(await servicio.recepcionSolicitudesV2Habilitada('BCIMB000010'), false);
  assert.equal(consulta.mock.callCount(), 1);
});

test('el modo V2 del endpoint institucional se limita al Segundo Nivel y omite caché', async t => {
  const consulta = t.mock.method(pool, 'query', async () => ({ rows: [global(true)] }));
  const controlador = new FeatureFlagsController();
  const res = {
    set(nombre, valor) { assert.equal(nombre, 'Cache-Control'); assert.equal(valor, 'no-store'); return this; },
    json(cuerpo) { this.cuerpo = cuerpo; },
  };
  const query = { modo: 'solicitudes-v2', cluesimb: 'BCIMB000010' };
  await controlador.getEffective({ query: { ...query, nivel: 'PRIMER_NIVEL' } }, res);
  assert.equal(res.cuerpo.flags[FLAG_SOLICITUDES_V2], false);
  assert.equal(consulta.mock.callCount(), 0);
  await controlador.getEffective({ query: { ...query, nivel: 'SEGUNDO_NIVEL' } }, res);
  assert.equal(res.cuerpo.flags[FLAG_SOLICITUDES_V2], true);
  assert.equal(consulta.mock.callCount(), 1);
});

test('Wishlist y otros flags conservan la precedencia institucional sin la consulta de V2', async t => {
  const clave = 'PRIMER_NIVEL_WISHLIST_ENABLED';
  t.mock.method(pool, 'query', async (_sql, params) => {
    assert.ok(params.at(-1).includes(clave));
    assert.ok(!params.at(-1).includes(FLAG_SOLICITUDES_V2));
    return { rows: [
      { ...unidad(true), flag_key: clave },
      { ...global(false), flag_key: clave },
      { ...fila('nivel', false), flag_key: clave },
    ] };
  });
  const flags = await new FeatureFlagsService().getEffectiveFlags({ nivel: 'PRIMER_NIVEL', cluesimb: 'BCIMB000010' });
  assert.deepEqual(flags, { [clave]: true });
});
