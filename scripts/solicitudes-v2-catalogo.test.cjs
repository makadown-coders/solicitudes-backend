const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../dist/db/pool');
const Servicio = require('../dist/services/universos-abasto.service').default;
const Controlador = require('../dist/controllers/universos-abasto.controller').default;

const unidad = { id: 173, cluesimb: 'BCIMB000010', cluessa: null, nombre: 'Hospital de prueba' };

function fila(i) {
  return {
    clave: i === 1 ? '160.000.0001' : `010.000.${String(i).padStart(4, '0')}.00`,
    tipoInsumo: 'Medicamento', activo: true,
    descripcion: i === 2 ? null : 'Descripción de prueba',
    presentacion: i === 2 ? null : 'Caja',
    cpm: i === 0 ? '0' : i === 2 ? null : '21.125',
    correspondenciaArticulo: i !== 2,
  };
}

function medirBytes(objeto) {
  return Buffer.byteLength(JSON.stringify(objeto));
}

for (const cantidad of [0, 4, 1122]) {
  test(`catálogo compacto equivale a la captura paginada para ${cantidad} claves activas`, async t => {
    const universo = [...Array.from({ length: cantidad }, (_, i) => fila(i)),
      ...(cantidad ? [{ ...fila(9999), activo: false }] : [])];
    const activas = universo.filter(f => f.activo).sort((a, b) => a.clave.localeCompare(b.clave));
    const cabecera = { ...unidad, totalClaves: universo.length };
    const consulta = t.mock.method(pool, 'query', async (sql, params) => {
      if (params[1] === unidad.cluesimb) {
        assert.deepEqual(params, [unidad.id, unidad.cluesimb, 10000]);
        assert.match(sql, /WHERE activo LIMIT/);
        assert.match(sql, /WHERE i\.id = \$1 AND i\.activo AND \(SELECT count\(\*\) FROM identidad\) = 1/);
        assert.match(sql, /ORDER BY h\.clave/);
        return { rows: (activas.length ? activas : [{ clave: null }]).map(f => ({
          ...cabecera, totalActivas: activas.length, ...f, coincidenciasArticulo: f.correspondenciaArticulo ? 1 : null,
        })) };
      }
      if (params.length === 1) return { rows: universo.length ? [cabecera] : [] };
      assert.equal(params[3], true);
      return { rows: activas.slice(params[5], params[5] + params[4]).map(f => ({
        ...f, cpm: f.cpm ?? '0', cpmRegistrado: f.cpm !== null, totalRegistros: activas.length,
      })) };
    });
    const servicio = new Servicio();
    const anterior = [];
    const paginas = Math.max(1, Math.ceil(cantidad / 100));
    for (let page = 1; page <= paginas; page++) {
      const unidadActual = await servicio.obtenerUnidad(unidad.id);
      if (!unidadActual) break; // El endpoint anterior responde 404 cuando no hay universo.
      anterior.push({ unidad: unidadActual, ...await servicio.listarClaves(unidad.id, { page, pageSize: 100, activo: true }) });
    }
    const consultasAnteriores = consulta.mock.callCount();
    const compacto = await servicio.obtenerCatalogoV2(unidad.id, unidad.cluesimb);
    assert.equal(compacto.estado, 'OK');
    assert.equal(compacto.catalogo.totalActivas, cantidad);
    assert.deepEqual(compacto.catalogo.unidad, cabecera);
    assert.deepEqual(compacto.catalogo.data, anterior.flatMap(p => p.data).map(f => ({
      ...f, cpm: f.cpmRegistrado ? f.cpm : null,
    })));
    assert.equal(consulta.mock.callCount() - consultasAnteriores, 1);
    assert.equal(consultasAnteriores, cantidad ? paginas * 2 : 1);
    if (cantidad === 1122) t.diagnostic(
      `Fixture sintética sin compresión: ${paginas} páginas / ${consultasAnteriores} SQL / ${anterior.reduce((n, p) => n + medirBytes(p), 0)} B; compacto: 1 respuesta / 1 SQL / ${medirBytes(compacto.catalogo)} B`,
    );
  });
}

test('rechaza un hospital no resuelto, el exceso de filas y las claves o fichas duplicadas', async t => {
  const consulta = t.mock.method(pool, 'query');
  const servicio = new Servicio();
  const cabecera = { ...unidad, totalClaves: 1, totalActivas: 1 };
  const casos = [
    [[], 'UNIDAD_INVALIDA'],
    [[{ ...cabecera, totalActivas: 10001, clave: null }], 'LIMITE'],
    [[{ ...cabecera, ...fila(0), coincidenciasArticulo: 2 }], 'INCONSISTENTE'],
    [[{ ...cabecera, ...fila(0), totalActivas: 2 }, { ...cabecera, ...fila(0) }], 'INCONSISTENTE'],
  ];
  for (const [rows, estado] of casos) {
    consulta.mock.mockImplementationOnce(async () => ({ rows }));
    assert.deepEqual(await servicio.obtenerCatalogoV2(unidad.id, unidad.cluesimb), { estado });
  }
});

test('el controlador valida identidad y límites y jamás envía un catálogo parcial', async () => {
  async function pedir(resultado, cluesimb = unidad.cluesimb) {
    let status = 200;
    const headers = {};
    let body;
    const res = {
      set(k, v) { headers[k] = v; return this; },
      status(v) { status = v; return this; },
      type() { return this; },
      json(v) { body = v; return this; },
      send(v) { body = JSON.parse(v); return this; },
    };
    const ctrl = new Controlador({ async obtenerCatalogoV2(id, clues) {
      assert.deepEqual([id, clues], [unidad.id, unidad.cluesimb]);
      return resultado;
    } });
    await ctrl.obtenerCatalogoV2({ params: { unidadId: '173' }, query: { cluesimb } }, res);
    return { status, headers, body };
  }
  const grande = { unidad, totalActivas: 1, data: [{ ...fila(0), descripcion: 'á'.repeat(4 * 1024 * 1024) }] };
  for (const [resultado, esperado] of [
    [{ estado: 'UNIDAD_INVALIDA' }, 404], [{ estado: 'INCONSISTENTE' }, 409],
    [{ estado: 'LIMITE' }, 413], [{ estado: 'OK', catalogo: grande }, 413],
  ]) {
    const r = await pedir(resultado);
    assert.equal(r.status, esperado);
    assert.deepEqual(Object.keys(r.body), ['error']);
    assert.equal(r.headers['Cache-Control'], 'no-store');
  }
  assert.equal((await pedir(null, 'inválida')).status, 400);
  const catalogo = { unidad, totalActivas: 0, data: [] };
  assert.deepEqual((await pedir({ estado: 'OK', catalogo }, ' bcimb000010 ')).body, catalogo);
});
