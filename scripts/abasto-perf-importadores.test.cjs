const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { pool } = require('../dist/db/pool');
const IbOnco = require('../dist/services/ib-onco.service').default;

test('rutas operativas conservan respuestas y escrituras con métricas activas o apagadas', async t => {
  const anterior = process.env.ABASTO_PERF_METRICS;
  t.after(() => {
    if (anterior === undefined) delete process.env.ABASTO_PERF_METRICS;
    else process.env.ABASTO_PERF_METRICS = anterior;
  });
  const eventos = [];
  t.mock.method(console, 'info', linea => {
    if (linea.startsWith('{')) eventos.push(JSON.parse(linea));
  });
  t.mock.method(console, 'error', () => {});
  const sql = [];
  let falloSql = false;
  let falloOnco = false;
  let unidadVacia = false;
  const consulta = async (sentencia, parametros) => {
    sql.push([sentencia, parametros]);
    if (falloSql && sentencia.includes('INSERT')) throw new Error('secreto de prueba');
    return { rows: [], rowCount: sentencia.includes('INSERT') ? 1 : 0 };
  };
  t.mock.method(pool, 'query', consulta);
  t.mock.method(pool, 'connect', async () => ({ query: consulta, release() {} }));
  t.mock.method(IbOnco.prototype, 'fetchSaciaOncoCsv', async indice => {
    if (falloOnco && indice === 2) throw new Error('secreto de prueba');
    if (unidadVacia && indice === 3) return 'clave,desc,cpm,existencia';
    return 'clave,desc,cpm,existencia\nCLAVE-PRIVADA,desc,1,2';
  });
  const ejecutar = async (archivo, ruta, metodo, body, interrumpir = false) => {
    const router = require(`../dist/routes/${archivo}`).default;
    const { route } = router.stack.find(capa => capa.route?.path === ruta && capa.route.methods[metodo]);
    const [middleware, handler] = route.stack;
    const req = { query: { cluesimb: 'CLUES-PRIVADA', clave_cnis: 'CLAVE-PRIVADA' }, body };
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200, headersSent: false, getHeader: () => undefined,
      status(codigo) { this.statusCode = codigo; return this; },
      json(data) {
        this.body = data;
        this.headersSent = true;
        this.emit('finish');
        this.emit('close');
      },
    });
    await new Promise((resolve, reject) => {
      middleware.handle(req, res, () => {
        if (interrumpir) res.emit('close');
        Promise.resolve(handler.handle(req, res)).then(resolve, reject);
      });
    });
    return { estado: res.statusCode, body: res.body };
  };

  const lote = [{ clave_cnis: 'CLAVE-PRIVADA', existencia: 33 }];
  const casos = [
    ['existencias', '/init', 'post', {}, 'existencias', 'inicializacion', 1],
    ['existencias', '/batch', 'post', { rows: lote }, 'existencias', 'lote', 1],
    ...['entradas', 'salidas', 'traspasos'].flatMap(tipo => [
      ['cargaMasiva', `/${tipo}/init`, 'post', {}, tipo, 'inicializacion', 1],
      ['cargaMasiva', `/${tipo}/batch`, 'post', lote, tipo, 'lote', tipo === 'salidas' ? 3 : 2],
    ]),
    ['citas', '/init', 'post', {}, 'citas', 'inicializacion', 1],
    ['citas', '/batch', 'post', { rows: lote }, 'citas', 'lote', 1],
    ['existencias', '/by-unidad', 'get', {}, 'inventario-unidad', 'lectura', 1],
    ['existencias', '/by-unidad-full', 'get', {}, 'inventario-unidad-detalle', 'lectura', 1],
    ['existencias', '/almacenes-full', 'get', {}, 'inventario-almacenes', 'lectura', 1],
    ['dashboard-estatal', '/claves', 'get', {}, 'catalogo-existencias', 'lectura', 1],
    ['dashboard-estatal', '/resumen-clave', 'get', {}, 'inventario-consolidado', 'lectura', 1],
  ];
  for (const [archivo, ruta, metodo, body, proceso, operacion, consultas] of casos) {
    delete process.env.ABASTO_PERF_METRICS;
    const antes = await ejecutar(archivo, ruta, metodo, structuredClone(body));
    const escrituras = sql.splice(0);
    const previo = eventos.length;
    process.env.ABASTO_PERF_METRICS = '1';
    const despues = await ejecutar(archivo, ruta, metodo, structuredClone(body));
    assert.deepEqual(despues, antes);
    assert.deepEqual(sql.splice(0), escrituras);
    assert.equal(eventos.length, previo + 1);
    assert.equal(eventos.at(-1).proceso, proceso);
    assert.equal(eventos.at(-1).operacion, operacion);
    assert.equal(eventos.at(-1).consultas, consultas);
    if (operacion === 'lote') assert.equal(eventos.at(-1).bandaFilasAceptadas, '1-100');
  }

  const antesOnco = await ejecutar('ib-onco-hidden', '/actualizar', 'get');
  assert.equal(antesOnco.estado, 200);
  assert.equal(sql.filter(([q]) => q === 'COMMIT').length, 4);
  assert.equal(eventos.at(-1).comandosTransaccion, 8);
  for (const etapa of ['httpExterna', 'csv', 'escrituraPostgres']) {
    assert.ok(eventos.at(-1).etapasMs[etapa] >= 0);
  }
  sql.length = 0;
  falloOnco = true;
  unidadVacia = true;
  assert.equal((await ejecutar('ib-onco-hidden', '/actualizar', 'get')).estado, 207);
  assert.equal(sql.filter(([q]) => q === 'COMMIT').length, 3);
  assert.deepEqual(eventos.at(-1).resumenUnidades, {
    confirmadasConFilas: 2, confirmadasSinFilas: 1, fallidas: 1,
  });
  assert.equal(eventos.at(-1).error, 'fallo_en_unidades');
  falloSql = true;
  assert.equal((await ejecutar('existencias', '/batch', 'post', { rows: lote })).estado, 500);
  assert.equal(eventos.at(-1).error, 'servicio');
  assert.equal(eventos.at(-1).bandaFilasAceptadas, undefined);
  const previo = eventos.length;
  await ejecutar('existencias', '/init', 'post', {}, true);
  assert.equal(eventos.length, previo + 1);
  assert.equal(eventos.at(-1).resultado, 'interrumpida');
  assert.doesNotMatch(JSON.stringify(eventos), /CLAVE-PRIVADA|CLUES-PRIVADA|secreto de prueba|BCIMB/);
});
