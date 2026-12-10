const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { before, after, test } = require('node:test');
const express = require('express');

const llamadas = [];
let ejecutar;
const poolPath = require.resolve('../dist/db/pool');
require.cache[poolPath] = {
  id: poolPath, filename: poolPath, loaded: true,
  exports: { pool: { query(sql, params) {
    llamadas.push({ sql, params });
    return ejecutar(sql, params);
  } } },
};
const app = express();
app.use('/api/existencias-temp', require('../dist/routes/existencias').default);
let server, base;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/existencias-temp`;
});
after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

const claves = [
  'BCIMB000623', 'BCIMB000010', 'BCIMB000355', 'BCIMB000676', 'BCIMB001422',
  'BCIMB000734', 'BCIMB001796', 'BCIMB001702', 'BCIMB001352', 'BCIMB001726',
];
const fila = (cluesimb, fuente, existencia) => ({
  cluesimb, fuente, existencia, alias_sas: null, cluessa: null, clave_cnis: '010.000.0101.00',
  lote: 'L1', fecha_caducidad: new Date('2029-01-01T00:00:00Z'),
});
const comun = fila(claves[0], 'SAS', '12');
const datos = [
  comun, { ...comun }, fila(claves[1], 'SALUS', '0'), fila(claves[2], 'FARMACIAS', '-4'),
  { ...fila(claves[3], 'sacia-onco', '7'), lote: null, fecha_caducidad: null },
  fila(claves[4], null, '1'), fila(null, null, '4'),
  fila('ALMACEN-ADICIONAL', 'SAS', '3'), fila('ALMACEN-ADICIONAL', 'SAS', '0'),
  fila('HOSPITAL-NO-SOLICITADO', 'SAS', '3'),
];
const vista = [
  ...[claves[0], claves[0], 'ALMACEN-ADICIONAL'].map(cluesimb => ({ cluesimb, tipo_unidad: 'ALMACENES' })),
  { cluesimb: claves[1], tipo_unidad: 'HOSPITAL' },
  { cluesimb: null, tipo_unidad: 'ALMACENES' },
];

function fixtureSql(sql, params) {
  const almacenes = () => datos.flatMap(row => vista
    .filter(u => row.cluesimb !== null && u.cluesimb === row.cluesimb
      && u.tipo_unidad === 'ALMACENES' && Number(row.existencia) > 0).map(() => row));
  if (/UNION ALL/.test(sql)) {
    assert.match(sql, /t\.cluesimb = ANY\(\$1\)/);
    assert.match(sql, /INNER JOIN public\.v_unidad_medica_detalle vumd ON vumd\.cluesimb = t\.cluesimb/);
    assert.match(sql, /\$2::boolean AND vumd\.tipo_unidad = 'ALMACENES' AND t\.existencia > 0/);
    assert.doesNotMatch(sql, /\b(DISTINCT|GROUP BY|LIMIT|ORDER BY)\b/i);
    const [hospitales, incluir] = params;
    return Promise.resolve({ rows: [
      ...datos.filter(r => hospitales.includes(r.cluesimb)).reverse().map(r => ({ es_almacen: false, ...r })),
      ...(incluir ? almacenes().reverse().map(r => ({ es_almacen: true, ...r })) : []),
    ] });
  }
  if (/WHERE t\.cluesimb = \$1/.test(sql)) return Promise.resolve({ rows: datos.filter(r => r.cluesimb === params[0]) });
  if (/vumd\.tipo_unidad = 'ALMACENES'/.test(sql)) return Promise.resolve({ rows: almacenes() });
  throw new Error('Consulta inesperada');
}

const get = path => fetch(base + path);
const leer = async path => {
  const res = await get(path);
  assert.equal(res.status, 200);
  return res.json();
};
const url = (hospitales, incluirAlmacenes) =>
  '/lectura-consolidada?' + new URLSearchParams({
    ...(hospitales ? { hospitales: hospitales.join(',') } : {}), incluirAlmacenes,
  });
const multiconjunto = rows => rows.map(row => JSON.stringify(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)))).sort();

test('iguala el multiconjunto de las once lecturas existentes y agrupa en el orden solicitado', async () => {
  ejecutar = fixtureSql;
  const antes = llamadas.length;
  const resultado = await leer(url(claves, 'true'));
  assert.equal(llamadas.length - antes, 1);
  assert.deepEqual(llamadas.at(-1).params, [claves, true]);
  assert.deepEqual(resultado.hospitales.map(h => h.cluesimb), claves);
  for (const h of resultado.hospitales) {
    const individual = await leer('/by-unidad-full?cluesimb=' + h.cluesimb);
    assert.deepEqual(multiconjunto(h.rows), multiconjunto(individual.rows));
  }
  const legado = await leer('/almacenes-full');
  assert.deepEqual(multiconjunto(resultado.almacenes.rows), multiconjunto(legado.rows));
  assert.notDeepEqual(resultado.almacenes.rows, legado.rows, 'la equivalencia no depende del orden interno');
  assert.equal(resultado.hospitales[0].rows.length, 2);
  assert.equal(resultado.almacenes.rows.length, 5);
  assert.deepEqual(resultado.hospitales.at(-1).rows, []);
  assert.equal(resultado.hospitales.flatMap(h => h.rows).length, 6);
});

test('solo hospitales, solo almacenes, almacenes vacíos y solicitud vacía', async () => {
  ejecutar = fixtureSql;
  const soloHospitales = await leer(url([claves[1].toLowerCase()], 'false'));
  assert.deepEqual(soloHospitales.hospitales.map(h => [h.cluesimb, h.rows[0].existencia]), [[claves[1], '0']]);
  assert.equal(soloHospitales.almacenes, null);
  const soloAlmacenes = await leer(url(null, 'true'));
  assert.deepEqual(soloAlmacenes.hospitales, []);
  assert.equal(soloAlmacenes.almacenes.rows.length, 5);
  ejecutar = async () => ({ rows: [] });
  assert.deepEqual(await leer(url(null, 'true')), { hospitales: [], almacenes: { rows: [] } });
  const anteriores = llamadas.length;
  assert.deepEqual(await leer(url(null, 'false')), { hospitales: [], almacenes: null });
  assert.equal(llamadas.length, anteriores);
});

test('rechaza parámetros inválidos, repetidos y CLUES fuera de la lista sin consultar', async () => {
  const anteriores = llamadas.length;
  for (const path of [
    '/lectura-consolidada', '/lectura-consolidada?incluirAlmacenes=1',
    '/lectura-consolidada?incluirAlmacenes=false&incluirAlmacenes=true',
    '/lectura-consolidada?incluirAlmacenes=false&hospitales=',
    '/lectura-consolidada?incluirAlmacenes=false&hospitales=%20',
    '/lectura-consolidada?incluirAlmacenes=false&hospitales=' + claves[0] + '&hospitales=' + claves[1],
    url(['BCIMB999999'], 'true'), url(['malformado,'], 'false'),
    url([claves[0], claves[0].toLowerCase()], 'false'), url([...claves, claves[0]], 'false'),
  ]) {
    const res = await get(path);
    assert.equal(res.status, 400, path);
    await res.json();
  }
  assert.equal(llamadas.length, anteriores);
});

test('un fallo SQL no devuelve inventario parcial ni detalles internos', async () => {
  ejecutar = async () => { throw new Error('detalle interno de prueba'); };
  const res = await get(url(claves, 'true'));
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: 'lectura_consolidada_failed' });
});

test('volumen simulado conserva filas y emite métricas sin datos de inventario', async t => {
  const anterior = process.env.ABASTO_PERF_METRICS;
  process.env.ABASTO_PERF_METRICS = '1';
  t.after(() => anterior === undefined ? delete process.env.ABASTO_PERF_METRICS : process.env.ABASTO_PERF_METRICS = anterior);
  const log = t.mock.method(console, 'info', () => {});
  ejecutar = async () => ({ rows: Array.from({ length: 9000 }, () => ({ es_almacen: false, ...comun })) });
  const resultado = await leer(url([claves[0]], 'false'));
  assert.equal(resultado.hospitales[0].rows.length, 9000);
  const raw = log.mock.calls[0].arguments[0];
  const evento = JSON.parse(raw);
  assert.equal(evento.proceso, 'inventario-lectura-consolidada');
  assert.equal(evento.consultas, 1);
  assert.equal(evento.estadoHttp, 200);
  assert.ok(evento.bytesContenido > 0 && evento.memoriaInicio.rss > 0 && evento.memoriaFin.rss > 0);
  assert.ok(evento.totalMs >= evento.sqlMs);
  assert.ok(!raw.includes(claves[0]) && !raw.includes(comun.clave_cnis) && !raw.includes(comun.lote));
});

test('un cliente desconectado registra interrupción y no intenta publicar el resultado tardío', { timeout: 3000 }, async t => {
  const anterior = process.env.ABASTO_PERF_METRICS;
  process.env.ABASTO_PERF_METRICS = '1';
  t.after(() => anterior === undefined ? delete process.env.ABASTO_PERF_METRICS : process.env.ABASTO_PERF_METRICS = anterior);
  let terminar, iniciado, registrar;
  const consultaIniciada = new Promise(resolve => iniciado = resolve);
  const registrado = new Promise(resolve => registrar = resolve);
  t.mock.method(console, 'info', mensaje => registrar(JSON.parse(mensaje)));
  ejecutar = () => new Promise(resolve => { terminar = resolve; iniciado(); });
  const enviar = t.mock.method(app.response, 'json', app.response.json);
  const req = http.get(base + url([claves[0]], 'false'));
  req.on('error', () => {});
  await consultaIniciada;
  req.destroy();
  const evento = await registrado;
  terminar({ rows: [{ es_almacen: false, ...comun }] });
  await new Promise(setImmediate);
  assert.equal(evento.resultado, 'interrumpida');
  assert.equal(evento.consultas, 1);
  assert.equal(enviar.mock.callCount(), 0);
});

test('PERF-11E · volumen y tiempos con driver simulado y HTTP local', async t => {
  const anterior = process.env.ABASTO_PERF_METRICS;
  process.env.ABASTO_PERF_METRICS = '1';
  t.after(() => anterior === undefined ? delete process.env.ABASTO_PERF_METRICS : process.env.ABASTO_PERF_METRICS = anterior);
  let eventos = [];
  t.mock.method(console, 'info', mensaje => eventos.push(JSON.parse(mensaje)));
  const resumen = values => {
    const s = values.slice().sort((a, b) => a - b);
    return [s[0], s[Math.floor(s.length / 2)], s.at(-1)].map(n => Number(n.toFixed(3)));
  };
  for (const n of [1000, 5000, 9000, 18000]) {
    const hospitales = new Map(claves.map(k => [k, []]));
    const alm = [];
    for (let i = 0; i < n; i++) {
      const clues = claves[i % claves.length];
      const row = { ...fila(i % 4 ? clues : 'ALMACEN-' + (i % 3), 'SAS', '12.50'), lote: 'L' + i };
      (i % 4 ? hospitales.get(clues) : alm).push(row);
    }
    const consolidado = [...hospitales.values()].flat().map(r => ({ es_almacen: false, ...r }))
      .concat(alm.map(r => ({ es_almacen: true, ...r })));
    ejecutar = async (sql, params) => ({ rows: sql.includes('UNION ALL') ? consolidado
      : params ? hospitales.get(params[0]) : alm });
    const individual = [...claves.map(k => '/by-unidad-full?cluesimb=' + k), '/almacenes-full'];
    const samples = { individual: [], consolidado: [] };
    for (let i = 0; i < 7; i++) {
      for (const modo of i % 2 ? ['consolidado', 'individual'] : ['individual', 'consolidado']) {
        const paths = modo === 'individual' ? individual : [url(claves, 'true')];
        eventos = [];
        const memoriaInicio = process.memoryUsage().heapUsed;
        const inicio = performance.now();
        const resultados = await Promise.all(paths.map(leer));
        const wallMs = performance.now() - inicio;
        const heapDeltaMiB = (process.memoryUsage().heapUsed - memoriaInicio) / 1048576;
        const cantidad = modo === 'individual' ? resultados.reduce((s, r) => s + r.rows.length, 0)
          : resultados[0].hospitales.reduce((s, r) => s + r.rows.length, resultados[0].almacenes.rows.length);
        assert.equal(cantidad, n);
        const consultas = eventos.reduce((s, e) => s + e.consultas, 0);
        assert.equal(consultas, paths.length);
        if (i >= 2) samples[modo].push({
          wallMs, heapDeltaMiB,
          maxHandlerMs: Math.max(...eventos.map(e => e.totalMs)),
          bytes: eventos.reduce((s, e) => s + e.bytesContenido, 0),
        });
      }
    }
    const informe = Object.fromEntries(Object.entries(samples).map(([modo, medidas]) => [
      modo, Object.fromEntries(Object.keys(medidas[0]).map(k => [k, resumen(medidas.map(m => m[k]))])),
    ]));
    t.diagnostic(`PERF11E_NODE ${n} ${JSON.stringify(informe)}`);
  }
});
