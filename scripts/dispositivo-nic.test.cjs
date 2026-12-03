const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../dist/db/pool');
const Controller = require('../dist/controllers/dispositivos.controller').default;
const Service = require('../dist/services/dispositivos.service').default;
const { revisionNics } = require('../dist/services/dispositivo-nic');

const primero = {
  id: '9007199254740993', mac: 'aa:bb:cc:dd:ee:01', mac_norm: 'aabbccddee01',
  iface_name: 'eth0', kind: 'ethernet', en_uso: true,
};
const segundo = {
  id: '9007199254740994', mac: 'aa:bb:cc:dd:ee:02', mac_norm: 'aabbccddee02',
  iface_name: null, kind: null, en_uso: null,
};

function fixture(t) {
  let estado = { nics: structuredClone([primero, segundo]), marca: 'Original' };
  let tx;
  let siguiente = 0;
  const queries = [];
  let errorInsert;
  let lecturaDetalle = false;
  const consulta = async (sql, params = []) => {
    sql = sql.replace(/\s+/g, ' ').trim();
    queries.push({ sql, params });
    if (sql.startsWith('BEGIN')) tx = structuredClone(estado);
    else if (sql === 'ROLLBACK') tx = undefined;
    else if (sql === 'COMMIT') { estado = tx; tx = undefined; }
    else if (sql.includes('FOR UPDATE')) return { rowCount: 1, rows: [{ id: 43, unidad_medica_id: 177 }] };
    else if (sql.startsWith('SELECT') && sql.includes('FROM dispositivo_nic WHERE')) return { rows: structuredClone((tx ?? estado).nics) };
    else if (sql.includes('IS NOT DISTINCT FROM')) return { rows: [{ marca: tx.marca === params[1] }] };
    else if (sql.startsWith('UPDATE dispositivo SET marca')) tx.marca = params[1];
    else if (sql.startsWith('UPDATE dispositivo_nic')) {
      const [, id, mac, iface_name, kind, en_uso] = params;
      Object.assign(tx.nics.find((n) => n.id === id),
        { mac, mac_norm: mac.replace(/[:-]/g, '').toLowerCase(), iface_name, kind, en_uso });
    } else if (sql.startsWith('INSERT INTO dispositivo_nic')) {
      if (errorInsert) throw errorInsert;
      const [, mac, iface_name, kind, en_uso] = params;
      tx.nics.push({ id: String(++siguiente), mac, mac_norm: mac.replace(/[:-]/g, '').toLowerCase(), iface_name, kind, en_uso });
    } else if (sql.startsWith('DELETE FROM dispositivo_nic')) {
      tx.nics = tx.nics.filter(({ id }) => !params[1].includes(id));
    } else if (sql.includes('SELECT d.*, u.nombre')) return { rows: [{ id: 43 }], rowCount: 1 };
    else if (sql.includes('SELECT a.*, p.nombre_completo')) return { rows: [{ id: 19 }], rowCount: 1 };
    else if (sql.startsWith('SELECT id, unidad_medica_id FROM asignacion_dispositivo')) return { rows: [] };
    else if (sql.startsWith('INSERT INTO asignacion_dispositivo')) return { rows: [{ id: 22 }] };
    else if (sql.startsWith('WITH base AS')) return { rows: [{ id: 43, total: 1 }] };
    else if (!lecturaDetalle && !/^SELECT .*FROM (monitor|periferico)\b/.test(sql)) throw Error('SQL inesperado: ' + sql);
    return { rows: [] };
  };
  t.mock.method(pool, 'connect', async () => ({ query: consulta, release() {} }));
  t.mock.method(pool, 'query', consulta);
  const controller = new Controller();
  return {
    queries,
    estado: () => estado,
    revision: () => revisionNics(estado.nics),
    escrituras: () => queries.filter(({ sql }) => /^(UPDATE|INSERT|DELETE)/.test(sql)),
    fallar(e) { errorInsert = e; },
    async detalle() { lecturaDetalle = true; return new Service().byId(43); },
    async put(body) {
      const res = { code: 200, status(n) { this.code = n; return this; }, json(b) { this.body = b; } };
      await controller.updateBasic({ params: { id: '43' }, body }, res);
      return res;
    },
  };
}

test('PUT técnico conserva NICs omitidas o null, expected_values y clear_fields', async (t) => {
  const f = fixture(t);
  assert.equal((await f.put({ marca: 'Nueva', expected_values: { marca: 'Original' } })).code, 200);
  assert.equal((await f.put({ nics: null, clear_fields: ['marca'], expected_values: { marca: 'Nueva' } })).code, 200);
  assert.equal(f.estado().marca, null);
  assert.deepEqual(f.estado().nics, [primero, segundo]);
  assert.ok(f.queries.every(({ sql }) => !sql.includes('dispositivo_nic')));
});

test('vaciado exige revisión y elimina la colección con revisión válida', async (t) => {
  const f = fixture(t);
  for (const body of [{ nics: [] }, { nics: [], expected_nics_revision: 'inválida' }, { nics: {} }]) {
    assert.equal((await f.put(body)).code, 400);
  }
  assert.equal(f.queries.length, 0);
  assert.equal((await f.put({ nics: [], expected_nics_revision: f.revision() })).code, 200);
  assert.deepEqual(f.estado().nics, []);
});

test('colección idéntica y MACs equivalentes evitan escrituras', async (t) => {
  const f = fixture(t);
  for (const mac of ['AABBCCDDEE01', 'AA:BB:CC:DD:EE:01', 'AA-BB-CC-DD-EE-01']) {
    assert.equal((await f.put({
      nics: [{ id: primero.id, mac }, { id: segundo.id }], expected_nics_revision: f.revision(),
    })).code, 200);
  }
  assert.equal(f.escrituras().length, 0);
});

test('alta, edición, baja y valores explícitos preservan identidad y defaults', async (t) => {
  const f = fixture(t);
  const res = await f.put({
    nics: [{ id: primero.id, en_uso: false, iface_name: null }, { mac: 'AA-BB-CC-DD-EE-03' }],
    expected_nics_revision: f.revision(),
  });
  assert.equal(res.code, 200);
  assert.deepEqual(f.estado().nics, [
    { ...primero, en_uso: false, iface_name: null },
    { id: '1', mac: 'AA-BB-CC-DD-EE-03', mac_norm: 'aabbccddee03', iface_name: null, en_uso: false, kind: 'ethernet' },
  ]);
  await f.put({ nics: [{ id: primero.id, kind: null, en_uso: null }, { id: 1 }], expected_nics_revision: f.revision() });
  assert.equal(f.estado().nics[0].en_uso, null);
  assert.equal(f.estado().nics[0].kind, null);
});

test('entrada inválida, MAC duplicada, IDs repetidos o ajenos y tipos inválidos no escriben', async (t) => {
  const f = fixture(t);
  for (const nics of [
    [null], [[]], [{ mac: 'aa!!bb!!cc!!dd!!ee!!ff' }],
    [{ mac: 'aa:bb-cc:dd:ee:ff' }], [{ mac: null }],
    [{ id: primero.id, mac: primero.mac }, { mac: 'AA-BB-CC-DD-EE-01' }],
    [{ id: primero.id }, { id: primero.id }], [{ id: '777', mac: primero.mac }],
    [{ id: '778', mac: 'AABBCCDDEE23' }], [{ id: 9007199254740993, mac: primero.mac }],
    [{ id: '9223372036854775808' }], [{ id: primero.id, kind: 'lan' }],
    [{ id: primero.id, en_uso: 'false' }], [{ id: primero.id, iface_name: {} }],
  ]) {
    const res = await f.put({ nics, expected_nics_revision: f.revision(), marca: 'No escribir' });
    assert.equal(res.code, 400, JSON.stringify(nics));
  }
  assert.equal(f.escrituras().length, 0);
});

test('intercambio y reasignación de MAC por otro ID se rechazan sin cambios', async (t) => {
  const f = fixture(t);
  for (const nics of [
    [{ id: primero.id, mac: segundo.mac }, { id: segundo.id, mac: primero.mac }],
    [{ mac: primero.mac }, { id: segundo.id }],
  ]) {
    assert.equal((await f.put({ nics, expected_nics_revision: f.revision() })).code, 400);
  }
  assert.equal(f.escrituras().length, 0);
});

test('dos borradores iguales: el primero guarda y el segundo falla antes de cualquier DML', async (t) => {
  const f = fixture(t);
  const rev = f.revision();
  assert.equal((await f.put({ nics: [{ id: primero.id, iface_name: 'lan' }, { id: segundo.id }], expected_nics_revision: rev })).code, 200);
  assert.equal(f.estado().nics[0].en_uso, true);
  const previo = f.escrituras().length;
  const res = await f.put({ nics: [{ id: primero.id }], expected_nics_revision: rev, marca: 'No escribir' });
  assert.equal(res.code, 409);
  assert.equal(res.body.codigo, 'NICS_DESACTUALIZADAS');
  assert.equal(f.escrituras().length, previo);
  assert.equal(f.estado().marca, 'Original');
  const consultas = f.queries.slice(-4).map(({ sql }) => sql);
  assert.match(consultas[1], /FOR UPDATE/);
  assert.match(consultas[2], /FROM dispositivo_nic/);
  assert.equal(consultas[3], 'ROLLBACK');
});

test('conflicto global revierte NICs y campos técnicos y oculta datos ajenos', async (t) => {
  const f = fixture(t);
  f.fallar(Object.assign(Error('detalle interno'), { code: '23505', constraint: 'dispositivo_nic_mac_norm_uniq' }));
  const res = await f.put({
    nics: [{ id: primero.id, en_uso: false }, { mac: 'AABBCCDDEE03' }],
    expected_nics_revision: f.revision(), marca: 'Revertir',
  });
  assert.equal(res.code, 409);
  assert.deepEqual(res.body, { ok: false, codigo: 'MAC_DUPLICADA', error: 'La MAC ya está registrada.' });
  assert.deepEqual(f.estado(), { marca: 'Original', nics: [primero, segundo] });
  assert.equal(f.queries.at(-1).sql, 'ROLLBACK');
});

test('otra violación de unicidad sigue el manejo general y revierte', async (t) => {
  const f = fixture(t);
  f.fallar(Object.assign(Error('otro índice'), { code: '23505', constraint: 'otro_indice' }));
  const res = await f.put({ nics: [{ mac: 'AABBCCDDEE03' }], expected_nics_revision: f.revision() });
  assert.equal(res.code, 500);
  assert.equal(f.queries.at(-1).sql, 'ROLLBACK');
});

test('GET calcula la revisión de sus propias filas y la revisión ignora el orden', async (t) => {
  const f = fixture(t);
  const d = await f.detalle();
  assert.deepEqual(d.nics, [primero, segundo]);
  assert.equal(d.nics_revision, revisionNics([segundo, primero]));
  assert.equal(d.asignacion_actual.id, 19);
  for (const cambio of [{ mac: 'AABBCCDDEE01' }, { mac_norm: 'otro' }, { en_uso: null }, { iface_name: 'otra' }, { kind: 'wifi' }, { id: '9007199254740995' }]) {
    assert.notEqual(revisionNics([{ ...primero, ...cambio }, segundo]), d.nics_revision);
  }
});

test('regresión: la búsqueda por MAC normalizada sigue presente y la reasignación no toca NICs', async (t) => {
  const f = fixture(t);
  const svc = new Service();
  const page = await svc.listPaged({ q: 'AA:BB:CC:DD:EE:01', page: 1, pageSize: 20 });
  assert.equal(page.total, 1);
  assert.match(f.queries[0].sql, /mac_norm ILIKE.*regexp_replace/);
  assert.equal(f.queries[0].params[2], 'AA:BB:CC:DD:EE:01');
  const movimiento = await svc.changeAssignment({ dispositivo_id: 43, unidad_medica_id: 177 }, 'actor');
  assert.equal(movimiento.id, 22);
  assert.ok(f.escrituras().every(({ sql }) => !sql.includes('dispositivo_nic')));
});
