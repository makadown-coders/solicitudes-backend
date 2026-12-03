const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { once } = require('node:events');
const { obtenerPeriodoActual } = require('../dist/helpers/periodo-solicitud');
const rutas = require('../dist/routes/solicitudes').default;
const NecesidadesPrimerNivelService = require('../dist/services/necesidades-primer-nivel.service').default;

test('devuelve Mes AAAA y cambia en medianoche de Tijuana en horario de verano', () => {
  assert.equal(obtenerPeriodoActual(new Date('2026-09-01T06:59:59Z')), 'Agosto 2026');
  assert.equal(obtenerPeriodoActual(new Date('2026-09-01T07:00:00Z')), 'Septiembre 2026');
});

test('conserva diciembre durante las primeras horas UTC del año nuevo', () => {
  assert.equal(obtenerPeriodoActual(new Date('2027-01-01T07:59:59Z')), 'Diciembre 2026');
  assert.equal(obtenerPeriodoActual(new Date('2027-01-01T08:00:00Z')), 'Enero 2027');
});

test('Express devuelve el periodo calculado y no permite cachearlo', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T07:59:59Z') });
  const app = express();
  app.use('/api/solicitudes', rutas);
  const servidor = app.listen(0, '127.0.0.1');
  try {
    await once(servidor, 'listening');
    const origen = `http://127.0.0.1:${servidor.address().port}`;
    const respuesta = await fetch(`${origen}/api/solicitudes/segundo-nivel/periodo-actual`);
    assert.equal(respuesta.status, 200);
    assert.equal(respuesta.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await respuesta.json(), { periodo: 'Diciembre 2026' });
  } finally {
    await new Promise((resolve, reject) => servidor.close(error => error ? reject(error) : resolve()));
  }
});

test('Wishlist conserva el periodo declarado y usa el mes de Tijuana si llega vacío', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T07:59:59Z') });
  const servicio = new NecesidadesPrimerNivelService(undefined, undefined, undefined, {
    getEffectiveFlags: async () => ({}),
  });
  servicio.validarClavesPermitidas = async () => {};
  servicio.obtenerUnidadPrimerNivel = async () => ({ nombre_de_unidad: 'Centro de prueba' });
  servicio.obtenerArticulos = async () => [{ clave: '010.000.0022.00' }];
  servicio.obtenerAnalisisOperativo = async () => [];
  const entrada = { cluesimb: 'BCIMB000010', articulos: [{ clave: '010.000.0022.00', cantidad: 1 }] };
  assert.equal((await servicio.prepararSolicitud({ ...entrada, periodo: ' 01-15 NOVIEMBRE 2026 ' })).periodo, '01-15 NOVIEMBRE 2026');
  assert.equal((await servicio.prepararSolicitud({ ...entrada, periodo: ' ' })).periodo, 'Diciembre 2026');
});
