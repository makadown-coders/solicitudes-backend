const assert = require('node:assert/strict');
const { test } = require('node:test');
const { pool } = require('../dist/db/pool');
const Controller = require('../dist/controllers/rh.controller').default;
const router = require('../dist/routes/rh').default;

const sub = '12345678-1234-4234-9234-123456789abc';
const puesto = (id, nivel_jerarquico, activo = true) => ({
  puesto_id: id, nivel_jerarquico, activo, denominacion: `Cargo ${id}`,
});
const raizOcupada = { ...puesto(1, 1), persona_id: 20, estado: 'OCUPADO' };

async function request(options = {}) {
  const res = {
    set(name, value) { this[name] = value; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
  };
  await new Controller().miVacacionesFirmantes({ user: { sub }, query: {}, ...options }, res);
  assert.equal(res['Cache-Control'], 'no-store');
  return res;
}

function base(t, options = {}) {
  const llamadas = [];
  t.mock.method(pool, 'query', () => assert.fail('Consulta fuera de la transacción de solo lectura'));
  t.mock.method(pool, 'connect', async () => ({
    query: async (sql, params) => {
      llamadas.push({ sql, params });
      if (['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
      assert.match(sql, /^SELECT/);
      assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|FOR SHARE|FOR UPDATE)\b/);
      if (sql.includes('FROM public.app_users')) {
        assert.deepEqual(params, [sub]);
        const identidad = options.identidad === undefined
          ? { user_status: 'ACTIVE', persona_id: 12, persona_activo: true } : options.identidad;
        return { rows: identidad ? [identidad] : [], rowCount: identidad ? 1 : 0 };
      }
      if (sql.includes('FROM public.unidad_medica')) {
        assert.deepEqual(params, [177]);
        return { rows: options.unidadInactiva ? [] : [{ id: 177 }] };
      }
      if (sql.includes('AS adscripciones')) {
        assert.equal(params[0], 177);
        assert.match(sql, /al.activo IS TRUE AND al.vigente_desde <= CURRENT_DATE/);
        assert.match(sql, /al.vigente_hasta >= CURRENT_DATE/);
        const id = params[1];
        const info = options.personas?.[id];
        return { rows: info === null ? [] : [{ nombre_completo: `Persona ${id}`, activo: true, adscripciones: 1, ...info }] };
      }
      if (sql.includes('FROM public.rh_org_version')) {
        assert.deepEqual(params, [177]);
        assert.match(sql, /activo IS TRUE AND estado = 'VIGENTE'/);
        return { rows: options.versiones ?? [{ id: 7 }] };
      }
      if (sql.includes('p.puesto_padre_id IS NULL')) {
        assert.deepEqual(params, [7]);
        assert.match(sql, /p.activo IS TRUE/);
        return { rows: options.raices ?? [raizOcupada] };
      }
      if (sql.includes('FROM public.rh_org_ocupacion')) {
        assert.equal(params[0], 7);
        assert.match(sql, /o.estado = 'OCUPADO'/);
        const id = params[1];
        const porDefecto = { 12: [puesto(12, options.nivel ?? 4)], 20: [puesto(1, 1)], 25: [puesto(5, 2)] };
        return { rows: options.puestos?.[id] ?? porDefecto[id] ?? [] };
      }
      if (sql.includes('FROM public.rh_supervision_directa')) {
        assert.equal(params[0], 177);
        const relaciones = options.relaciones ?? { 12: 20, 20: 25 };
        return { rows: Object.hasOwn(relaciones, params[1]) ? [{ persona_supervisora_id: relaciones[params[1]] }] : [] };
      }
      assert.fail(sql);
    },
    release() { llamadas.push({ sql: 'release' }); },
  }));
  return llamadas;
}

const jefaturas = (llamadas) => llamadas.filter(({ sql }) => sql.includes('FROM public.rh_supervision_directa'))
  .map(({ params }) => params[1]);

for (const [nivel, roles, saltos] of [
  [1, [], []],
  [2, ['SOLICITANTE', 'JEFE_MAXIMO'], []],
  [3, ['SOLICITANTE', 'JEFE_DIRECTO'], [12]],
  [4, ['SOLICITANTE', 'JEFE_DIRECTO', 'SEGUNDO_SUPERIOR'], [12, 20]],
  [8, ['SOLICITANTE', 'JEFE_DIRECTO', 'SEGUNDO_SUPERIOR'], [12, 20]],
]) {
  test(`resuelve nivel ${nivel} según la regla, en una transacción de lectura`, async (t) => {
    const llamadas = base(t, { nivel });
    const res = await request();
    assert.equal(res.code, 200);
    assert.equal(res.body.unidad_medica_id, 177);
    assert.equal(res.body.nivel_jerarquico, nivel);
    assert.equal(res.body.estado, nivel === 1 ? 'NO_AUTOMATIZADO' : 'COMPLETO');
    assert.deepEqual(res.body.participantes.map((p) => p.rol_tecnico), roles);
    if (nivel !== 1) {
      assert.deepEqual(res.body.participantes[0], {
        rol_tecnico: 'SOLICITANTE', persona_id: 12, nombre_completo: 'Persona 12', cargo: 'Cargo 12',
      });
      assert.deepEqual(res.body.motivos, []);
    } else {
      assert.deepEqual(res.body.motivos, [{ codigo: 'PENDIENTE_REGLA_NIVEL_1', rol_tecnico: 'SOLICITANTE' }]);
    }
    assert.deepEqual(jefaturas(llamadas), saltos);
    assert.deepEqual(llamadas.slice(-2).map((x) => x.sql), ['COMMIT', 'release']);
  });
}

for (const [nombre, opciones, codigo, rol, ids, saltos] of [
  ['raíz vacante', { nivel: 2, raices: [{ ...raizOcupada, estado: 'VACANTE', persona_id: null }] },
    'RAIZ_VACANTE', 'JEFE_MAXIMO', [12], []],
  ['raíz ambigua', { nivel: 2, raices: [raizOcupada, { ...raizOcupada, puesto_id: 2 }] },
    'RAIZ_AMBIGUA', 'JEFE_MAXIMO', [12], []],
  ['raíz sin asignar', { nivel: 2, raices: [{ ...raizOcupada, estado: null, persona_id: null }] },
    'RAIZ_SIN_ASIGNAR', 'JEFE_MAXIMO', [12], []],
  ['sin raíz de nivel 1', { nivel: 2, raices: [{ ...raizOcupada, nivel_jerarquico: 3 }] },
    'RAIZ_NO_ENCONTRADA', 'JEFE_MAXIMO', [12], []],
  ['sin ocupación', { puestos: { 12: [] } }, 'SIN_OCUPACION', 'SOLICITANTE', [12], []],
  ['ocupación ambigua', { puestos: { 12: [puesto(3, 2), puesto(4, 3)] } },
    'OCUPACION_AMBIGUA', 'SOLICITANTE', [12], []],
  ['puesto inactivo', { puestos: { 12: [puesto(3, 2, false)] } }, 'PUESTO_INACTIVO', 'SOLICITANTE', [12], []],
  ['versión no inequívoca', { versiones: [{ id: 7 }, { id: 8 }] }, 'VERSION_NO_INEQUIVOCA', 'SOLICITANTE', [12], []],
  ['jefatura pendiente', { relaciones: {} }, 'JEFATURA_PENDIENTE', 'JEFE_DIRECTO', [12], [12]],
  ['decisión explícita sin jefe', { relaciones: { 12: null } }, 'SIN_JEFE_ASIGNADO', 'JEFE_DIRECTO', [12], [12]],
  ['segundo superior pendiente', { relaciones: { 12: 20 } }, 'JEFATURA_PENDIENTE', 'SEGUNDO_SUPERIOR', [12, 20], [12, 20]],
  ['supervisor inactivo', { personas: { 20: { activo: false } } }, 'PERSONA_INACTIVA', 'JEFE_DIRECTO', [12], [12]],
  ['supervisor inexistente', { personas: { 20: null } }, 'PERSONA_NO_EXISTE', 'JEFE_DIRECTO', [12], [12]],
  ['supervisor sin adscripción en 177', { personas: { 20: { adscripciones: 0 } } },
    'SIN_ADSCRIPCION_VIGENTE_177', 'JEFE_DIRECTO', [12], [12]],
  ['supervisor con adscripción ambigua', { personas: { 20: { adscripciones: 2 } } },
    'ADSCRIPCION_AMBIGUA_177', 'JEFE_DIRECTO', [12], [12]],
  ['supervisor sin ocupación estructural', { puestos: { 20: [] } }, 'SIN_OCUPACION', 'JEFE_DIRECTO', [12, 20], [12]],
  ['supervisor sin cargo estructural', { puestos: { 20: [{ ...puesto(1, 1), denominacion: '' }] } },
    'CARGO_ESTRUCTURAL_FALTANTE', 'JEFE_DIRECTO', [12, 20], [12]],
  ['autorreferencia', { relaciones: { 12: 12 } }, 'PERSONA_REPETIDA', 'JEFE_DIRECTO', [12], [12]],
  ['cadena repetida', { relaciones: { 12: 20, 20: 12 } }, 'PERSONA_REPETIDA', 'SEGUNDO_SUPERIOR', [12, 20], [12, 20]],
]) {
  test(`devuelve INCOMPLETO en caso de ${nombre} y conserva participantes resueltos`, async (t) => {
    const llamadas = base(t, opciones);
    const res = await request();
    assert.equal(res.code, 200);
    assert.equal(res.body.estado, 'INCOMPLETO');
    assert.deepEqual(res.body.motivos, [{ codigo, rol_tecnico: rol }]);
    assert.deepEqual(res.body.participantes.map((p) => p.persona_id), ids);
    assert.deepEqual(jefaturas(llamadas), saltos);
    if (nombre.includes('sin cargo') || nombre.includes('sin ocupación estructural')) {
      assert.equal(res.body.participantes[1].cargo, null);
    }
  });
}

test('fuera de la unidad 177 no se consultan participantes ajenos', async (t) => {
  const llamadas = base(t, { personas: { 12: { adscripciones: 0 } } });
  assert.equal((await request()).code, 403);
  assert.ok(!llamadas.some(({ sql }) => sql.includes('rh_org_version') || sql.includes('rh_supervision_directa')));
  assert.deepEqual(llamadas.slice(-2).map((x) => x.sql), ['ROLLBACK', 'release']);
});

for (const [identidad, status] of [
  [null, 401],
  [{ user_status: 'INACTIVE', persona_id: 12, persona_activo: true }, 403],
  [{ user_status: 'ACTIVE', persona_id: null, persona_activo: null }, 403],
  [{ user_status: 'ACTIVE', persona_id: 12, persona_activo: false }, 403],
]) {
  test(`aplica identidad de autogestión para ${JSON.stringify(identidad)}`, async (t) => {
    const llamadas = base(t, { identidad });
    assert.equal((await request()).code, status);
    assert.ok(!llamadas.some(({ sql }) => sql.includes('unidad_medica WHERE')));
  });
}

test('solo GET personal autenticado y sin parámetros, cuerpo ni selector de identidad', async (t) => {
  const connect = t.mock.method(pool, 'connect', () => assert.fail('No debe conectar'));
  const rutas = router.stack.filter(({ route }) => route?.path === '/mi-vacaciones/firmantes');
  assert.equal(rutas.length, 1);
  assert.deepEqual(Object.keys(rutas[0].route.methods), ['get']);
  assert.equal(rutas[0].route.stack[0].name, 'requireAuth');
  assert.equal(rutas[0].route.stack.length, 2);
  assert.equal((await request({ user: {} })).code, 401);
  for (const entrada of [
    { query: { persona_id: '25' } }, { query: { unidadId: '178' } }, { body: { personaId: 25 } },
    { headers: { 'content-length': '12' } },
  ]) {
    assert.equal((await request(entrada)).code, 400);
  }
  assert.equal(connect.mock.callCount(), 0);
});

test('un fallo de infraestructura sí devuelve un error HTTP', async (t) => {
  t.mock.method(pool, 'connect', async () => { throw new Error('Fallo simulado de conexión'); });
  t.mock.method(console, 'error', () => {});
  const res = await request();
  assert.equal(res.code, 500);
  assert.equal(res.body.error, 'No se pudieron consultar tus firmantes de vacaciones');
});
