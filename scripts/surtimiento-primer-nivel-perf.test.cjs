const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { pool } = require('../dist/db/pool');
const { instrumentarAbasto, consultaAbasto } = require('../dist/helpers/abasto-perf');
const { analizarSurtimiento } = require('../dist/controllers/surtimiento-primer-nivel.controller');

test('perfila conciliación 1N sin cambiar SQL, parámetros ni JSON', async t => {
  const anterior = process.env.ABASTO_PERF_METRICS;
  t.after(() => {
    if (anterior === undefined) delete process.env.ABASTO_PERF_METRICS;
    else process.env.ABASTO_PERF_METRICS = anterior;
  });
  const eventos = [];
  t.mock.method(console, 'info', linea => eventos.push(JSON.parse(linea)));
  const operaciones = [];
  let vacio = false;
  let fallo = false;
  const clave = 'CLAVE-PRIVADA';
  const clues = 'CLUES-PRIVADA';
  const cab = Array.from({ length: 2001 }, (_, i) => ({
    id: `FOLIO-PRIVADO-${i}`, clues, periodo: 'Noviembre 2026',
    fecha: '2026-11-05', tipo: 'Ordinario', contexto: false,
  }));
  const detalle = cab.map(c => ({ id: c.id, clave, cantidad: 2, invalido: false, descripcion: 'Texto privado' }));
  const rango = { desde: '2026-11-01', hasta: '2026-11-30' };
  const consultar = async (sql, args) => {
    operaciones.push([sql, args]);
    if (sql.includes('AS corte')) return { rows: [{ corte: '2026-12-01' }] };
    if (sql.includes('WITH zonas_institucionales')) return { rows: [{ id: 5, nombre: 'Almacén simulado', zonas: ['AZT'] }] };
    if (sql.includes('WITH catalogo AS')) return { rows: [{
      id: 1, clues, nombre: 'Centro privado', municipio: 'Tijuana', jurisdiccion: 'TIJUANA', unico: true,
    }] };
    if (sql.includes('FROM public.solicitud_bitacora b')) return { rows: vacio ? [] : cab };
    if (sql.includes('FROM public.solicitud_bitacora_detalle')) {
      assert.deepEqual(args, [vacio ? [] : cab.map(c => c.id)]);
      return { rows: vacio ? [] : detalle };
    }
    if (sql.includes('FROM public.salida s')) {
      if (fallo) throw new Error('Mensaje privado de SQL');
      return { rows: vacio ? [] : [{
        dia: '2026-11-30', origen: 5, destino: 1, clave, cantidad: -4, invalidas: 0,
      }] };
    }
    if (sql.includes('JOIN public.homologos')) {
      return { rows: [{ claveConsultada: clave, candidato: 'SUSTITUTA-PRIVADA', factor: '1', direccion: 'FORWARD' }] };
    }
    return { rows: [] };
  };
  t.mock.method(pool, 'connect', async () => ({
    query: consultar, release: () => operaciones.push(['release']),
  }));
  t.mock.method(pool, 'query', consultar);

  const ejecutar = (handler = analizarSurtimiento, interrumpir = false) => new Promise((resolve, reject) => {
    const req = { query: {}, body: { ventanaSolicitudes: rango, ventanaSalidas: rango, zonas: ['AZT'] } };
    const res = Object.assign(new EventEmitter(), {
      headersSent: false, statusCode: 200, getHeader: () => undefined,
      status(codigo) { this.statusCode = codigo; return this; },
      json(body) { this.body = body; this.headersSent = true; return this; },
    });
    instrumentarAbasto(1, 'conciliacion')(req, res, () => {
      if (interrumpir) res.emit('close');
      Promise.resolve(handler(req, res)).then(() => {
        res.emit('finish');
        res.emit('close');
        resolve({ http: res.statusCode, body: res.body });
      }, reject);
    });
  });

  delete process.env.ABASTO_PERF_METRICS;
  const antes = await ejecutar();
  const sqlAntes = operaciones.splice(0);
  assert.equal(eventos.length, 0);
  process.env.ABASTO_PERF_METRICS = '1';
  const despues = await ejecutar();
  assert.equal(despues.http, 200);
  assert.deepEqual(despues, antes);
  assert.deepEqual(operaciones.splice(0), sqlAntes);
  const evento = eventos.at(-1);
  assert.equal(eventos.length, 1);
  assert.equal(evento.consultas, 9);
  assert.equal(evento.comandosTransaccion, 2);
  for (const fase of ['corte', 'almacenes', 'centros', 'solicitudesA', 'detalleCnis', 'salidasB',
    'contextoProgramatico', 'catalogoProgramatico', 'homologos', 'preparacion', 'conciliacion',
    'desgloseProgramatico', 'sustituciones', 'respuestaJson']) {
    assert.ok(evento.fasesSurtimiento1NMs[fase] >= 0, fase);
  }
  assert.equal(evento.bandasSurtimiento1N.cabeceras, '2001+');
  assert.equal(evento.bandasSurtimiento1N.gruposSas, '1-100');

  vacio = true;
  assert.equal((await ejecutar()).http, 200);
  assert.equal(eventos.at(-1).consultas, 6);
  assert.equal(eventos.at(-1).bandasSurtimiento1N.cabeceras, '0');
  assert.equal(eventos.at(-1).fasesSurtimiento1NMs.homologos, undefined);
  fallo = true;
  assert.equal((await ejecutar()).http, 500);
  assert.ok(eventos.at(-1).fasesSurtimiento1NMs.salidasB >= 0);
  assert.deepEqual(operaciones.slice(-2).map(([sql]) => sql), ['ROLLBACK', 'release']);
  await ejecutar(analizarSurtimiento, true);
  assert.equal(eventos.at(-1).resultado, 'interrumpida');
  assert.equal(eventos.length, 4);

  await ejecutar(async (_req, res) => {
    await Promise.all([
      consultaAbasto(pool, 'simulada A', [], 'solicitudesA'),
      consultaAbasto(pool, 'simulada B', [], 'salidasB'),
    ]);
    res.json({});
  });
  assert.equal(eventos.at(-1).consultas, 2);
  const { fasesSurtimiento1NMs, sqlMs } = eventos.at(-1);
  assert.equal(sqlMs, fasesSurtimiento1NMs.solicitudesA + fasesSurtimiento1NMs.salidasB);
  assert.doesNotMatch(JSON.stringify(eventos), /CLUES-PRIVADA|FOLIO-PRIVADO|CLAVE-PRIVADA|Texto privado|Mensaje privado/);
});
