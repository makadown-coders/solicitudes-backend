const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const test = require('node:test');
const { pool } = require('../dist/db/pool');
const Servicio = require('../dist/services/solicitudes-segundo-nivel-registro.service').default;
const rutas = require('../dist/routes/solicitudes').default;

const base = {
  operacionId: '5fea3b0d-69a6-44fd-9dcc-fadef0f2ef49', unidadId: 173,
  cluesimb: 'BCIMB000010', capturista: ' Ana ',
  articulos: [
    { clave: '160.000.0010', cantidad: 18 },
    { clave: '010.000.0180.00', cantidad: 10 },
    { clave: '060.000.0180', cantidad: 2 },
  ],
};

const testsConSalt = new WeakSet();
function escenario(t, opciones = {}) {
  if (!testsConSalt.has(t)) {
    testsConSalt.add(t);
    const anterior = process.env.SOLICITUDES_HASH_SALT;
    process.env.SOLICITUDES_HASH_SALT = 'valor-solo-de-prueba';
    t.after(() => {
      if (anterior === undefined) delete process.env.SOLICITUDES_HASH_SALT;
      else process.env.SOLICITUDES_HASH_SALT = anterior;
    });
  }
  const operaciones = new Map();
  const locks = new Map();
  const llamadas = [];
  let periodo = 'Diciembre 2026';
  const db = {
    async connect() {
      let liberar;
      let registro;
      let contexto;
      let detalle;
      return {
        async query(sql, params) {
          const q = sql.trim();
          llamadas.push({ q, params });
          if (q.startsWith('BEGIN') || q.startsWith('SAVEPOINT')) return { rows: [] };
          if (q.includes('pg_advisory_xact_lock')) {
            const previa = locks.get(params[0]);
            const actual = new Promise(resolve => { liberar = resolve; });
            locks.set(params[0], actual);
            await previa;
            return { rows: [] };
          }
          if (q.startsWith('SELECT u.id')) return { rows: opciones.unidades ?? [{ id: 173 }] };
          if (q.startsWith('SELECT b.id')) return { rows: [operaciones.get(params[0])].filter(Boolean) };
          if (q.startsWith('INSERT INTO public.solicitud_bitacora')) {
            assert.match(q, /ON CONFLICT \(cluesimb, created_day, payload_hash\) DO NOTHING/);
            assert.match(q, /'Ordinario'/);
            registro = {
              folio: randomUUID(), periodo: params[1], totalRenglones: params[3],
              totalPiezas: String(params[4]), hash: params[5],
            };
            return { rows: [registro] };
          }
          if (q.startsWith('INSERT INTO public.solicitud_segundo_nivel_contexto')) {
            assert.match(q, /ON CONFLICT \(operacion_id\) DO NOTHING/);
            assert.match(q, /'SOLICITUDES_V2'/);
            contexto = { folio: params[0], unidad: params[1], operacion: params[2], capturista: params[3] };
            if (opciones.colisionContexto) {
              operaciones.set(contexto.operacion, { ...registro, folio: 'folio-ganador' });
              return { rowCount: 0 };
            }
            return { rowCount: 1 };
          }
          if (q.startsWith('WITH entrada')) {
            assert.match(q, /INSERT INTO public\.solicitud_bitacora_detalle/);
            assert.match(q, /INSERT INTO public\.solicitud_segundo_nivel_detalle_contexto/);
            if (opciones.fallaDetalle) throw new Error('Error simulado al insertar detalle');
            detalle = params;
            return { rowCount: params[1].length };
          }
          if (q === 'COMMIT') {
            if (contexto) operaciones.set(contexto.operacion, { ...registro, contexto, detalle });
            liberar?.();
            return { rows: [] };
          }
          if (q.startsWith('ROLLBACK')) {
            registro = contexto = detalle = undefined;
            if (q === 'ROLLBACK') liberar?.();
            return { rows: [] };
          }
          throw new Error(`Consulta imprevista: ${q}`);
        },
        release() {},
      };
    },
  };
  const flags = { recepcionSolicitudesV2Habilitada: async () => opciones.flag ?? true };
  const catalogo = {
    async resolverFichaV2(_unidad, clave) {
      const estatal = clave.startsWith('160.');
      const excepcional = clave.startsWith('060.');
      return {
        clave: opciones.alias?.[clave] ?? clave, estado: opciones.estado ?? 'IDENTIFICADA',
        tipoInsumo: estatal ? null : 'Material de curación',
        perteneceUniverso: !estatal && !excepcional, universoActivo: !estatal && !excepcional,
        cpm: estatal ? null : excepcional ? '0' : '0.123456789123456789',
      };
    },
  };
  return {
    servicio: new Servicio(db, flags, catalogo, () => periodo),
    operaciones, llamadas, cambiarMes(nuevo) { periodo = nuevo; },
  };
}

test('registra las cuatro tablas y conserva excepcional, estatal y CPM nulo, cero o decimal', async t => {
  const e = escenario(t);
  const resultado = await e.servicio.registrar({
    ...base, periodo: 'ignorado', tipoPedido: 'Extraordinario',
    articulos: base.articulos.map(a => ({ ...a, cpm: 999, perteneceUniverso: true })),
  });
  const registro = e.operaciones.get(base.operacionId);
  assert.equal(resultado.folio, registro.folio);
  assert.equal(resultado.origen, 'SOLICITUDES_V2');
  assert.equal(resultado.periodo, 'Diciembre 2026');
  assert.equal(resultado.tipoPedido, 'Ordinario');
  assert.equal(resultado.totalPiezas, 30);
  assert.equal(registro.contexto.capturista, 'Ana');
  assert.deepEqual(registro.detalle.slice(1), [
    ['010.000.0180.00', '060.000.0180', '160.000.0010'],
    [10, 2, 18], ['Material de curación', 'Material de curación', null],
    [true, false, false], ['0.123456789123456789', '0', null],
  ]);
  assert.equal(e.llamadas.some(({ q }) => q.includes('solicitud_primer_nivel_contexto')), false);
});

test('reintenta sin cambios tras cambio de mes, rechaza contenido distinto y separa operaciones por hash', async t => {
  const e = escenario(t);
  const primero = await e.servicio.registrar(base);
  e.cambiarMes('Enero 2027');
  const reintento = await e.servicio.registrar({ ...base, articulos: [...base.articulos].reverse() });
  assert.deepEqual(reintento, { ...primero, reutilizada: true });
  await assert.rejects(e.servicio.registrar({ ...base, capturista: 'Otra persona' }),
    { status: 409, code: 'OPERACION_EN_CONFLICTO' });
  const segunda = await e.servicio.registrar({ ...base, operacionId: randomUUID() });
  assert.notEqual(segunda.folio, primero.folio);
  assert.equal(segunda.periodo, 'Enero 2027');
  assert.equal(new Set([...e.operaciones.values()].map(r => r.hash)).size, 2);
});

test('dos peticiones simultáneas reciben el mismo folio y sólo una inserta detalle', async t => {
  const e = escenario(t);
  const [a, b] = await Promise.all([e.servicio.registrar(base), e.servicio.registrar(base)]);
  assert.equal(a.folio, b.folio);
  assert.equal([a, b].filter(r => r.reutilizada).length, 1);
  assert.equal(e.llamadas.filter(({ q }) => q.startsWith('WITH entrada')).length, 1);
});

test('el hash en el mismo día se distingue de la bitácora histórica y de otra operación V2', async t => {
  const e = escenario(t);
  const otra = { ...base, operacionId: randomUUID() };
  await e.servicio.registrar(base);
  await e.servicio.registrar(otra);
  const historico = {
    cluesimb: base.cluesimb, tipoPedido: 'Ordinario', tiposInsumo: ['Material de curación'],
    periodo: 'Diciembre 2026', articulos: [...base.articulos].sort((a, b) => a.clave.localeCompare(b.clave)),
  };
  const hashHistorico = createHash('sha256')
    .update(JSON.stringify(historico) + '|valor-solo-de-prueba', 'utf8').digest('hex');
  const hashes = [hashHistorico, ...[...e.operaciones.values()].map(registro => registro.hash)];
  assert.equal(new Set(hashes).size, 3);
});

test('la unicidad de operacion_id permite recuperar al ganador sin dejar cabecera provisional', async t => {
  const e = escenario(t, { colisionContexto: true });
  const resultado = await e.servicio.registrar(base);
  assert.equal(resultado.folio, 'folio-ganador');
  assert.equal(resultado.reutilizada, true);
  assert.ok(e.llamadas.some(({ q }) => q === 'ROLLBACK TO SAVEPOINT alta_v2'));
  assert.ok(!e.llamadas.some(({ q }) => q.startsWith('WITH entrada')));
});

test('rechaza FLAG cerrado, identidad inconsistente y claves sin ficha o ambiguas antes de escribir', async t => {
  for (const [opciones, code] of [
    [{ flag: false }, 'RECEPCION_CERRADA'], [{ unidades: [{ id: 41 }] }, 'UNIDAD_NO_AUTORIZADA'],
    [{ estado: 'NO_IDENTIFICADA' }, 'CLAVE_POR_REVISAR'], [{ estado: 'AMBIGUA' }, 'CLAVE_POR_REVISAR'],
  ]) {
    const e = escenario(t, opciones);
    await assert.rejects(e.servicio.registrar(base), { code });
    assert.ok(!e.llamadas.some(({ q }) => q.includes('INSERT INTO')));
    assert.ok(e.llamadas.some(({ q }) => q === 'ROLLBACK'));
  }
});

test('rechaza cero, fracciones, fuera de rango, duplicados y CLUES con formato inválido', async t => {
  const e = escenario(t);
  for (const cantidad of [0, -1, 1.5, 100000, '10']) {
    await assert.rejects(e.servicio.registrar({ ...base, articulos: [{ clave: '160.000.0010', cantidad }] }),
      { code: 'ARTICULO_INVALIDO' });
  }
  const a = base.articulos[0];
  await assert.rejects(e.servicio.registrar({ ...base, articulos: [a, a] }), { code: 'CLAVE_DUPLICADA' });
  await assert.rejects(e.servicio.registrar({ ...base, cluesimb: 'inválida' }), { code: 'CAPTURA_INVALIDA' });
  assert.deepEqual(e.llamadas, []);

  const alias = escenario(t, { alias: { '1600000010': a.clave } });
  await assert.rejects(alias.servicio.registrar({ ...base, articulos: [a, { ...a, clave: '1600000010' }] }),
    { code: 'CLAVE_DUPLICADA' });
  assert.ok(!alias.llamadas.some(({ q }) => q.includes('INSERT INTO')));
});

test('un error de inserción revierte toda la transacción', async t => {
  const e = escenario(t, { fallaDetalle: true });
  await assert.rejects(e.servicio.registrar(base), /Error simulado/);
  assert.equal(e.operaciones.size, 0);
  assert.equal(e.llamadas.at(-1).q, 'ROLLBACK');
  assert.ok(!e.llamadas.some(({ q }) => q === 'COMMIT'));
});

test('el endpoint utiliza el registro institucional sin credenciales adicionales y distingue 201, 200 y 409', async t => {
  const Orquestacion = require('../dist/services/solicitudes-segundo-nivel-orquestacion.service').default;
  const e = escenario(t);
  const conectarReal = t.mock.method(pool, 'connect', () => { throw new Error('No debe conectarse'); });
  const registrarOriginal = Servicio.prototype.registrar;
  t.mock.method(Servicio.prototype, 'registrar', function (...args) {
    assert.equal(args.length, 1);
    return registrarOriginal.apply(e.servicio, args);
  });
  const procesar = t.mock.method(Orquestacion.prototype, 'procesar', async registro => ({
    registro, entrega: { estado: registro.reutilizada ? 'OMITIDA_REGISTRO_REUTILIZADO' : 'ACEPTADA_HTTP' },
    copiaHospital: Buffer.from('hospital'),
  }));
  const ruta = rutas.stack.find(c => c.route?.path === '/segundo-nivel/registrar').route;
  assert.equal(ruta.stack.length, 1);
  const handler = ruta.stack.find(c => c.method === 'post').handle;
  async function post(body) {
    const res = { set() { return this; }, status(code) { this.code = code; return this; }, json(json) { this.body = json; } };
    await handler({ body }, res);
    return res;
  }
  const primero = await post(base);
  assert.equal(primero.code, 201);
  assert.equal(primero.body.estado, 'REGISTRADA');
  assert.equal(primero.body.entrega.estado, 'ACEPTADA_HTTP');
  assert.equal(Buffer.from(primero.body.archivoHospital.contenidoBase64, 'base64').toString(), 'hospital');

  const reintento = await post(base);
  assert.equal(reintento.code, 200);
  assert.equal(reintento.body.folio, primero.body.folio);
  assert.equal(reintento.body.entrega.estado, 'OMITIDA_REGISTRO_REUTILIZADO');
  assert.equal((await post({ ...base, capturista: 'Cambio' })).code, 409);
  assert.equal((await post({ ...base, unidadId: 999 })).code, 403);
  assert.equal(procesar.mock.callCount(), 2);
  assert.equal(conectarReal.mock.callCount(), 0);

  procesar.mock.mockImplementation(async () => { throw new Error('Fallo posterior'); });
  const pendiente = await post({ ...base, operacionId: randomUUID() });
  assert.equal(pendiente.code, 201);
  assert.equal(pendiente.body.estado, 'REGISTRADA');
  assert.equal(pendiente.body.entrega.estado, 'INCIERTA');
  assert.equal(pendiente.body.archivoHospital, null);
});

test('FLAG cerrado corta la ruta sin escrituras ni entrega', async t => {
  const { crearRegistroSegundoNivel } = require('../dist/controllers/solicitudes-segundo-nivel.controller');
  const e = escenario(t, { flag: false });
  const procesar = t.mock.fn();
  const handler = crearRegistroSegundoNivel(e.servicio, { procesar });
  await handler({ body: base }, {
    set() { return this; },
    status(status) { assert.equal(status, 409); return this; },
    json(body) { assert.equal(body.code, 'RECEPCION_CERRADA'); },
  });
  assert.ok(!e.llamadas.some(({ q }) => q.includes('INSERT INTO')));
  assert.equal(procesar.mock.callCount(), 0);
});

test('el cierre global prevalece y la evaluación del FLAG falla cerrada', async t => {
  const FeatureFlags = require('../dist/services/featureFlags.service').default;
  const flags = new FeatureFlags();
  const globalAbierto = { scope: 'global', value_json: { bool: true } };
  const globalCerrado = { scope: 'global', value_json: false };
  const cluesAbierta = { scope: 'clues', value_json: true };
  for (const [rows, esperado] of [
    [[], false], [[cluesAbierta], false], [[globalCerrado, cluesAbierta], false],
    [[globalAbierto], true], [[globalAbierto, { scope: 'clues', value_json: false }], false],
  ]) {
    assert.equal(await flags.recepcionSolicitudesV2Habilitada(base.cluesimb, { query: async () => ({ rows }) }), esperado);
  }
  t.mock.method(console, 'error', () => undefined);
  assert.equal(await flags.recepcionSolicitudesV2Habilitada(base.cluesimb, { query: async () => { throw new Error('Fallo simulado'); } }), false);
});
