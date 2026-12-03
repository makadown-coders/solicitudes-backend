const assert = require('node:assert/strict');
const test = require('node:test');
const { crearHistorialPrimerNivel } = require('../dist/controllers/solicitudes-primer-nivel-historial.controller');

const folio = '00000000-0000-4000-8000-000000000001';
const cluesimb = 'BCIMB000010';

function simular(t, rows) {
  const query = t.mock.fn(async () => ({ rows }));
  const handlers = crearHistorialPrimerNivel({ query });
  return { query, ejecutar: async (accion, queryParams, id) => {
    const res = { codigo: 200, set() { return this; }, status(codigo) { this.codigo = codigo; return this; },
      json(body) { this.body = body; } };
    await handlers[accion]({ query: queryParams, params: { id } }, res);
    return res;
  } };
}

test('lista por CLUES y periodo parametrizados con origen Primer Nivel y orden estable', async t => {
  const items = [{ folio, periodo: 'Diciembre 2026' }, { folio: 'otro', periodo: 'Diciembre 2026' }];
  const { query, ejecutar } = simular(t, [{ unidadValida: true, items, total: 2, periodos: ['Diciembre 2026'] }]);
  const { codigo, body } = await ejecutar('listar', { cluesimb: ' bcimb000010 ', periodo: 'Diciembre 2026', page: '1' });
  assert.equal(codigo, 200);
  assert.deepEqual(body.items, items);
  const [sql, argumentos] = query.mock.calls[0].arguments;
  assert.deepEqual(argumentos, [cluesimb, 'Diciembre 2026', 10, 0]);
  assert.match(sql, /solicitud_primer_nivel_contexto c WHERE c\.solicitud_id = b\.id/);
  assert.match(sql, /u\.es_segundo_nivel = false/);
  assert.match(sql, /periodo = \$2/);
  assert.match(sql, /ORDER BY "fechaRegistro" DESC, folio DESC/);
  assert.match(sql, /LIMIT \$3 OFFSET \$4/);
  assert.equal(body.totalPages, 1);
  assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/);
});

test('calcula páginas y desplaza únicamente el bloque solicitado, con límite de tamaño', async t => {
  const items = [{ folio }, { folio: 'otro' }, { folio: 'último' }];
  const { query, ejecutar } = simular(t, [{ unidadValida: true, items, total: 23, periodos: ['Diciembre 2026'] }]);
  const { body } = await ejecutar('listar', { cluesimb, page: '3', periodo: 'Diciembre 2026' });
  assert.deepEqual(body, { items, page: 3, pageSize: 10, totalPages: 3, total: 23, periodos: ['Diciembre 2026'] });
  assert.deepEqual(query.mock.calls[0].arguments[1], [cluesimb, 'Diciembre 2026', 10, 20]);
  await ejecutar('listar', { cluesimb, page: '2', pageSize: '100' });
  assert.deepEqual(query.mock.calls[1].arguments[1], [cluesimb, null, 50, 50]);
  assert.equal((await ejecutar('listar', { cluesimb, pageSize: '2.5' })).codigo, 400);
  assert.equal(query.mock.callCount(), 2);
});

test('el detalle exige folio y CLUES juntos y devuelve 404 si falta o pertenece a otra unidad', async t => {
  const { query, ejecutar } = simular(t, []);
  assert.equal((await ejecutar('detalle', { cluesimb }, folio)).codigo, 404);
  const [sql, argumentos] = query.mock.calls[0].arguments;
  assert.deepEqual(argumentos, [cluesimb, folio]);
  assert.match(sql, /b\.id = \$2::uuid AND upper\(trim\(b\.cluesimb\)\) = \$1/);
  assert.match(sql, /solicitud_primer_nivel_contexto/);
  assert.match(sql, /d\.cantidad::text AS cantidad/);
  assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|CPM|tmp_existencias)\b/i);
  assert.equal((await ejecutar('detalle', { cluesimb }, 'id-invalido')).codigo, 400);
  assert.equal(query.mock.callCount(), 1);
});

test('conserva cantidades exactas y permite un periodo vacío sin inventar registros', async t => {
  const datos = { folio, articulos: [{ clave: '010.000.0022.00', cantidad: '12345', origenes: ['APS'] }] };
  assert.deepEqual((await simular(t, [datos]).ejecutar('detalle', { cluesimb }, folio)).body, datos);
  const lista = simular(t, [{ unidadValida: true, items: [], periodos: [], total: 0 }]);
  assert.deepEqual((await lista.ejecutar('listar', { cluesimb })).body.items, []);
  lista.query.mock.mockImplementation(async () => { throw new Error('error simulado'); });
  assert.equal((await lista.ejecutar('listar', { cluesimb })).codigo, 500);
});
