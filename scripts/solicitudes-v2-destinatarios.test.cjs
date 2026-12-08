const assert = require('node:assert/strict');
const test = require('node:test');
const Destinatarios = require('../dist/services/solicitudes-segundo-nivel-destinatarios.service').default;

test('consulta solo filas activas y normaliza, deduplica y advierte sin exponer las direcciones', async t => {
  const query = t.mock.fn(async sql => {
    assert.match(sql, /FROM public\.solicitud_segundo_nivel_destinatario\s+WHERE activo = true\s+AND btrim\(correo\) <> ''/);
    assert.doesNotMatch(sql, /primer_nivel/i);
    return { rows: [
      ' UNO@example.invalid ', 'uno@EXAMPLE.INVALID', ' dos+alias@example.invalid ',
      'TRES@example.invalid', 'incorrecto', 'otro@example.invalid;extra@example.invalid',
      'Lista <lista@example.invalid>', 'control@example.invalid\r\n',
    ].map(correo => ({ correo })) };
  });
  const aviso = t.mock.method(console, 'warn', () => {});
  const destinatarios = new Destinatarios({ query });
  assert.deepEqual(await destinatarios.obtenerCorreosDestinatarios(),
    ['uno@example.invalid', 'dos+alias@example.invalid', 'tres@example.invalid']);
  assert.equal(query.mock.callCount(), 1);
  assert.equal(aviso.mock.callCount(), 1);
  assert.deepEqual(aviso.mock.calls[0].arguments[1], { invalidos: 4 });
  assert.doesNotMatch(JSON.stringify(aviso.mock.calls[0].arguments), /@/);
});

test('sin filas activas devuelve una lista vacía y un error de consulta se propaga', async () => {
  const vacio = new Destinatarios({ query: async () => ({ rows: [] }) });
  assert.deepEqual(await vacio.obtenerCorreosDestinatarios(), []);
  const error = new Error('Consulta simulada fallida');
  const fallo = new Destinatarios({ query: async () => { throw error; } });
  await assert.rejects(fallo.obtenerCorreosDestinatarios(), e => e === error);
});
