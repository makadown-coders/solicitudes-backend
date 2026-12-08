const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../dist/db/pool');
const ArticulosController = require('../dist/controllers/articulos.controller').default;
const Preventivos = require('../dist/services/necesidades-primer-nivel-programas-preventivos.service').default;
const Aps = require('../dist/services/necesidades-primer-nivel-aps.service').default;

test('Wishlist omite el conteo, conservando los filtros, orden y compatibilidad del endpoint CNIS', async t => {
  const fila = { clave: '160.0001', descripcion: 'Ficha', presentacion: 'Caja', nombre: 'Ficha', descripcion_cnis: 'Texto', categoria: 'Material' };
  const consulta = t.mock.method(pool, 'query', async (sql, terminos) => {
    assert.ok(Array.isArray(terminos));
    assert.match(sql, /i\.activo = true/);
    assert.match(sql, /i\.cpm_elegible = true/);
    assert.match(sql, /NOT LIKE '002%'/);
    assert.match(sql, /v_solicitud_primer_nivel_clave_excluida/);
    if (/SELECT COUNT/.test(sql)) return { rows: [{ count: terminos[0] === 'ausente' ? 0 : 1 }] };
    assert.match(sql, /i\.clave.*ILIKE/s);
    assert.match(sql, /i\.descripcion.*ILIKE/s);
    assert.match(sql, /ORDER BY i\.clave ASC NULLS LAST\s+LIMIT 100/);
    return { rows: terminos[0] === 'ausente' ? [] : [fila] };
  });
  const controlador = new ArticulosController();
  const buscar = async query => {
    let datos;
    await controlador.buscarArticulosNecesidadesPrimerNivel({ query }, { json: body => { datos = body; } });
    return datos;
  };
  for (const q of ['160.0001', 'Ficha texto', 'ausente']) {
    const inicio = consulta.mock.callCount();
    const anterior = await buscar({ q });
    assert.equal(consulta.mock.callCount() - inicio, 2);
    const compacto = await buscar({ q, incluirTotal: 'false' });
    assert.equal(consulta.mock.callCount() - inicio, 3);
    const { total, ...resultados } = anterior;
    assert.equal(total, q === 'ausente' ? 0 : 1);
    assert.deepEqual(compacto, resultados);
    if (q === '160.0001') t.diagnostic(`JSON sintético sin comprimir: ${Buffer.byteLength(JSON.stringify(anterior))} → ${Buffer.byteLength(JSON.stringify(compacto))} bytes`);
  }
});

test('detalle de programa resuelve elegibilidad, insumos y secciones en una sentencia y conserva el contrato', async t => {
  const insumos = [{ clave: '160.0001', nombre: 'Ficha', descripcion: 'Texto', presentacion: 'Caja', orden: 1, obligatorio: false }];
  const secciones = [
    { seccion_codigo: 'S1', seccion_nombre: 'Primera', seccion_descripcion: null, seccion_orden: 1, clave: '160.0001' },
    { seccion_codigo: 'S2', seccion_nombre: 'Segunda', seccion_descripcion: 'Texto', seccion_orden: 2, clave: '160.0001' },
  ];
  const consulta = t.mock.method(pool, 'query', async (sql, parametros) => {
    const [codigo, clues] = parametros;
    assert.equal(clues, 'BCIMB000010');
    assert.match(sql, /upper\(trim\(cluesimb\)\).*\$2/i);
    assert.match(sql, /p\.codigo = \$1/);
    assert.match(sql, /programa_unidad/);
    assert.match(sql, /v_solicitud_primer_nivel_clave_excluida/);
    assert.match(sql, /json_agg\(i ORDER BY i\.orden, i\.clave\) FROM insumos i/);
    assert.match(sql, /FROM secciones s/);
    return { rows: codigo === 'A' ? [{ id: 1, codigo, nombre: 'Programa', descripcion: null, insumos, secciones }] : [] };
  });
  const servicio = new Preventivos();
  assert.deepEqual(await servicio.obtenerDetalle(' a ', ' bcimb000010 '), {
    codigo: 'A', nombre: 'Programa', descripcion: null, insumos,
    secciones: [
      { codigo: 'S1', nombre: 'Primera', descripcion: null, orden: 1, insumos },
      { codigo: 'S2', nombre: 'Segunda', descripcion: 'Texto', orden: 2, insumos },
    ],
  });
  assert.equal(consulta.mock.callCount(), 1);
  assert.equal(await servicio.obtenerDetalle('B', 'BCIMB000010'), null);
  assert.equal(consulta.mock.callCount(), 2);
});

test('el listado APS sigue contando el total en su segunda consulta', async t => {
  const consulta = t.mock.method(pool, 'query', async sql => ({
    rows: /SELECT COUNT\(DISTINCT m.id\)/.test(sql) ? [{ total: 7 }] : [],
  }));
  assert.deepEqual(await new Aps().listarMedicamentos({ q: 'prueba' }), {
    items: [], total: 7, page: 1, pageSize: 30,
  });
  assert.equal(consulta.mock.callCount(), 2);
});
