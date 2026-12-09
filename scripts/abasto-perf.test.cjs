const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const {
  conectarAbasto, consultaAbasto, generarXlsxAbasto, instrumentarAbasto, procesarAbasto,
} = require('../dist/helpers/abasto-perf');

test('la medición está apagada por defecto y aísla peticiones concurrentes', async t => {
  const anterior = process.env.ABASTO_PERF_METRICS;
  t.after(() => {
    if (anterior === undefined) delete process.env.ABASTO_PERF_METRICS;
    else process.env.ABASTO_PERF_METRICS = anterior;
  });
  const logs = t.mock.method(console, 'info', () => {});
  const db = {
    connect: async () => db,
    query: async sql => {
      if (sql === 'fallo simulado') throw new Error('información privada simulada');
      return { rows: [] };
    },
  };

  const ejecutar = (nivel, operacion, eventos, trabajo) => {
    const res = Object.assign(new EventEmitter(), {
      headersSent: true, statusCode: 200, getHeader: () => '123',
    });
    return new Promise((resolve, reject) => {
      instrumentarAbasto(nivel, operacion)(
        { query: { page: '2', formato: 'xlsx', clues: 'CLUES privada simulada' } }, res, () => {
          Promise.resolve().then(trabajo).then(() => {
            eventos.forEach(evento => res.emit(evento));
          }).then(resolve, reject);
        },
      );
    });
  };

  delete process.env.ABASTO_PERF_METRICS;
  await ejecutar(1, 'listado', ['finish'], () => consultaAbasto(db, 'consulta simulada'));
  assert.equal(logs.mock.callCount(), 0);

  process.env.ABASTO_PERF_METRICS = '1';
  await Promise.all([
    ejecutar(1, 'listado', ['finish', 'close'], async () => {
      await consultaAbasto(db, 'consulta simulada');
      await assert.rejects(consultaAbasto(db, 'fallo simulado'));
    }),
    ejecutar(2, 'matriz', ['close', 'finish'], async () => {
      await conectarAbasto(db);
      await consultaAbasto(db, 'BEGIN');
      await consultaAbasto(db, 'consulta simulada');
      await consultaAbasto(db, 'COMMIT');
      assert.equal(procesarAbasto(() => 4), 4);
      assert.equal(await generarXlsxAbasto(async () => 'resultado simulado'), 'resultado simulado');
    }),
  ]);

  assert.equal(logs.mock.callCount(), 2);
  const salida = logs.mock.calls.map(c => c.arguments[0]);
  assert.doesNotMatch(salida.join(' '), /privada|consulta simulada|resultado simulado/);
  const [listado, matriz] = salida.map(JSON.parse).sort((a, b) => a.nivel - b.nivel);
  assert.equal(listado.pagina, 'posterior');
  assert.equal(listado.consultas, 2);
  assert.equal(listado.resultado, 'terminada');
  assert.equal(listado.bytesContenido, 123);
  assert.equal(matriz.resultado, 'interrumpida');
  assert.equal(matriz.formato, 'xlsx');
  assert.equal(matriz.consultas, 1);
  assert.equal(matriz.comandosTransaccion, 2);
  assert.equal(matriz.conexionesExplicitas, 1);
  assert.ok(matriz.etapasMs.xlsx >= 0 && matriz.etapasMs.procesamiento >= 0);
  assert.ok(matriz.memoriaInicio.rss > 0 && matriz.memoriaFin.rss > 0);
});
