const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { pool } = require('../dist/db/pool');
const { instrumentarAbasto } = require('../dist/helpers/abasto-perf');
const { analizarSurtimiento2N } = require('../dist/controllers/surtimiento-segundo-nivel.controller');

test('perfila Segundo Nivel sin cambiar SQL, parámetros ni informe', async t => {
  const anterior = process.env.ABASTO_PERF_METRICS;
  t.after(() => {
    if (anterior === undefined) delete process.env.ABASTO_PERF_METRICS;
    else process.env.ABASTO_PERF_METRICS = anterior;
  });
  const eventos = [];
  t.mock.method(console, 'info', linea => eventos.push(JSON.parse(linea)));
  const operaciones = [];
  let modo = 'ambas';
  let fallarCitas = false;
  const clues = 'CLUES-PRIVADA';
  const id = 'FOLIO-PRIVADO';
  const clave = 'CLAVE-PRIVADA';
  const dia = '2026-11-20';
  const sas = (claveSas, cantidad) => ({
    clave: claveSas, dia, origen: 5, destino: 1, cantidad, invalidas: 0, descripcion: 'Descripción privada',
  });
  const cita = (citaId, claveCita, piezas, estatus) => ({
    citaId, ordenSuministro: 'ORDEN-PRIVADA', destino: 1, cluesDestino: clues, clave: claveCita,
    pzasRecibidas: piezas, fechaRecepcionMax: dia, estatus, recibido: true, resolucionUnica: true,
  });
  const query = async (sql, args) => {
    operaciones.push([sql, args]);
    if (sql.includes('AS corte')) return { rows: [{ corte: '2026-12-01' }] };
    if (sql.includes('WITH zonas_institucionales')) return { rows: [{ id: 5, nombre: 'Simulado', zonas: ['AZT'] }] };
    if (sql.includes('WITH base AS')) return { rows: [{ id: 1, clues, nombre: 'Hospital privado',
      municipio: 'Tijuana', jurisdiccion: 'TIJUANA', unico: true }] };
    if (sql.includes('FROM public.solicitud_bitacora b')) return { rows: modo === 'vacio' ? [] : [
      { id, clues, origen: 'SOLICITUDES_V2', fecha: '2026-10-20', tipo: 'Ordinario', periodo: 'Octubre' },
    ] };
    if (sql.includes('solicitud_bitacora_detalle')) {
      assert.deepEqual(args, [[id]]);
      return { rows: [clave, 'CERO', 'NEGATIVO'].map(claveDetalle => ({
        id, clave: claveDetalle, cantidad: 10, invalido: false, descripcion: 'Descripción privada',
      })) };
    }
    if (sql.includes('WITH alias_hosp')) return { rows: ['vacio', 'citas'].includes(modo) ? [] : [
      sas(clave, 2), sas('CERO', 5), sas('CERO', -5), sas('NEGATIVO', -1), sas('SUSTITUTA', 4),
    ] };
    if (sql.includes('FROM public.citas')) {
      if (fallarCitas) throw new Error('Fallo privado SQL');
      return { rows: ['vacio', 'sas'].includes(modo) ? [] : [
        cita(1, clave, 3, 'PARCIAL'), cita(1, clave, 3, 'PARCIAL'), cita(2, clave, 99, 'CANCELADA'),
      ] };
    }
    if (sql.includes('JOIN public.homologos')) return { rows: [
      { claveConsultada: clave, candidato: 'SUSTITUTA', factor: '1', direccion: 'FORWARD' },
    ] };
    return { rows: [] };
  };
  t.mock.method(pool, 'connect', async () => ({
    query, release: () => operaciones.push(['release']),
  }));
  t.mock.method(pool, 'query', query);

  const ejecutar = (interrumpir = false) => new Promise((resolve, reject) => {
    const req = { query: {}, body: {
      ventanaSolicitudes: { desde: '2026-10-01', hasta: '2026-10-31' },
      ventanaSalidas: { desde: '2026-11-01', hasta: '2026-11-30' },
      zonas: ['AZT'],
    } };
    const res = Object.assign(new EventEmitter(), {
      headersSent: false, statusCode: 200, getHeader: () => undefined,
      status(codigo) { this.statusCode = codigo; return this; },
      json(body) { this.body = body; this.headersSent = true; return this; },
    });
    instrumentarAbasto(2, 'conciliacion')(req, res, () => {
      if (interrumpir) res.emit('close');
      analizarSurtimiento2N(req, res).then(() => {
        res.emit('finish');
        res.emit('close');
        resolve({ http: res.statusCode, body: res.body });
      }, reject);
    });
  });

  for (modo of ['ambas', 'sas', 'citas', 'vacio']) {
    delete process.env.ABASTO_PERF_METRICS;
    const conteo = eventos.length;
    const antes = await ejecutar();
    const sqlAntes = operaciones.splice(0);
    assert.equal(eventos.length, conteo);
    process.env.ABASTO_PERF_METRICS = '1';
    const despues = await ejecutar();
    assert.equal(despues.http, 200);
    assert.deepEqual(despues, antes);
    assert.deepEqual(operaciones.splice(0), sqlAntes);
    assert.equal(eventos.length, conteo + 1);
    const evento = eventos.at(-1);
    assert.equal(evento.nivel, 2);
    assert.equal(evento.comandosTransaccion, 2);
    assert.equal(evento.consultas, modo === 'vacio' ? 6 : 8);
    assert.equal(evento.fasesSurtimiento1NMs, undefined);
    const fases = evento.fasesSurtimiento2NMs;
    for (const fase of ['corte', 'almacenes', 'hospitales', 'solicitudesA', 'salidasB', 'citasB',
      'preparacion', 'conciliacion', 'sustituciones', 'respuestaJson']) assert.ok(fases[fase] >= 0, fase);
    assert.equal(evento.bandasSurtimiento2N.registrosCitas, ['vacio', 'sas'].includes(modo) ? '0' : '1-100');
    if (modo === 'vacio') {
      assert.equal(fases.detalleCnis, undefined);
      assert.equal(fases.homologos, undefined);
      assert.equal(evento.bandasSurtimiento2N.faltantes, '0');
    } else {
      assert.ok(fases.detalleCnis >= 0 && fases.homologos >= 0);
      const fila = despues.body.filas.find(f => f.clave === clave);
      assert.equal(fila.surtidoSas, modo === 'citas' ? 0 : 2);
      assert.equal(fila.recibidoCita, modo === 'sas' ? 0 : 3);
      assert.equal(despues.body.sustituciones.length, modo === 'citas' ? 0 : 1);
      if (modo === 'ambas') {
        assert.equal(despues.body.filas.find(f => f.clave === 'CERO').estado, 'Surtido neto cero');
        assert.equal(despues.body.filas.find(f => f.clave === 'NEGATIVO').estado, 'Surtido neto negativo');
        assert.ok(despues.body.incidencias.some(i => i.includes('estatus incompatible')));
      }
    }
  }
  fallarCitas = true;
  assert.equal((await ejecutar()).http, 500);
  assert.deepEqual(operaciones.slice(-2).map(([sql]) => sql), ['ROLLBACK', 'release']);
  assert.ok(eventos.at(-1).fasesSurtimiento2NMs.citasB >= 0);
  await ejecutar(true);
  assert.equal(eventos.at(-1).resultado, 'interrumpida');
  assert.equal(eventos.length, 6);
  assert.doesNotMatch(JSON.stringify(eventos), /CLUES-PRIVADA|FOLIO-PRIVADO|CLAVE-PRIVADA|ORDEN-PRIVADA|privad/i);
});
