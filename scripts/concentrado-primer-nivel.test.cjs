const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../dist/db/pool');
const Controller = require('../dist/controllers/concentrado-primer-nivel.controller').default;

const centros = [
  { cluesimb: 'CENTRO-A', unidad: 'Centro A', jurisdiccion: 'TIJUANA' },
  { cluesimb: 'CENTRO-B', unidad: 'Centro B', jurisdiccion: 'ENSENADA' },
  { cluesimb: 'CENTRO-C', unidad: 'Centro C', jurisdiccion: 'TIJUANA' },
];
const folios = [
  { id: 'a1', centro: 0, dia: '2026-11-01', detalle: [['010.A', 999], ['DETALLE OMITIDO', 99]] },
  { id: 'a2', centro: 0, dia: '2026-11-02', detalle: [] },
  { id: 'b1', centro: 1, dia: '2026-11-03', detalle: [['010.A', 3], ['SIN FICHA', 1]] },
  { id: 'b2', centro: 1, dia: '2026-11-04', detalle: [] },
];
const contexto = [
  ['a1', '010.A', 'APS', ' aps-1 ', 2], ['a1', '010.A', 'APS', 'APS-1', 4],
  ['a2', ' 010.a ', 'APS', 'APS-1', 5], ['a2', '010.A', 'PROGRAMA_PREVENTIVO', 'PP-1', 7],
  ['b2', '060.B', 'PROGRAMA_PREVENTIVO', 'NO CONFIGURADO', 6], ['b2', '060.B', 'CLAVE', null, 1],
];
const fichas = [
  { clave: '010.A', nombre: 'Insumo', descripcion: 'Ficha    principal', categoria: 'A', activo: true },
  { clave: ' 010.a ', nombre: 'Insumo', descripcion: 'Ficha principal', categoria: 'B', activo: true },
  { clave: '010.A', nombre: 'Otra ficha', descripcion: 'Descripción alternativa', categoria: 'C', activo: true },
  { clave: '010.A', nombre: 'Inactiva', activo: false },
  { clave: '060.B', nombre: 'Material', descripcion: 'Ficha única', activo: true },
  { clave: 'SIN USO', nombre: 'Fuera de demanda', activo: true },
];
const aps = [{ codigo: 'APS-1', etiqueta: 'Referencia APS' }];
const programas = [{ codigo: 'PP-1', etiqueta: 'Programa A' }];
const norm = s => s?.trim().toUpperCase() ?? null;
const distinto = (rows, campo) => new Set(rows.map(r => r[campo]).filter(v => v != null)).size;
const suma = rows => rows.reduce((total, row) => total + row.piezas, 0);
const agrupar = (rows, campos) => {
  const grupos = new Map();
  for (const row of rows) {
    const key = JSON.stringify(campos.map(c => row[c]));
    if (!grupos.has(key)) grupos.set(key, []);
    grupos.get(key).push(row);
  }
  return Array.from(grupos.values());
};

// Modelo de las dos relaciones de enriquecimiento. No ejecuta SQL.
function simular(optimizada, { origen = '', referencia = '', search = '', offset = 0, limite = 25,
  sinPeriodo = false, referenciasAps = aps } = {}) {
  const periodo = sinPeriodo ? [] : folios;
  const elegible = c => (!origen || c.origen === origen) && (!referencia || c.referencia === referencia);
  const capturas = periodo.flatMap(f => {
    const actual = contexto.filter(c => c[0] === f.id);
    const filas = actual.length ? actual : f.detalle.map(([clave, piezas]) => [f.id, clave, 'CLAVE', null, piezas]);
    return filas.map(([id, clave, origenCaptura, ref, piezas]) => ({
      ...centros[f.centro], id, dia: f.dia, origen: origenCaptura, referencia: norm(ref) || null,
      clave: norm(clave), piezas, historica: !actual.length,
    }));
  });
  let normalizaciones = 0;
  const preparar = f => {
    normalizaciones++;
    return { nombre: f.nombre?.trim() || null, descripcion: f.descripcion?.trim().replace(/\s+/g, ' ') || null,
      categoria: f.categoria?.trim() || null };
  };
  const seleccionadas = optimizada ? capturas.filter(elegible) : capturas;
  const claves = new Set(seleccionadas.map(c => c.clave));
  const preparadas = optimizada
    ? fichas.filter(f => f.activo && claves.has(norm(f.clave))).map(f => ({ clave: norm(f.clave), ficha: preparar(f) }))
    : [];
  const enriquecidas = seleccionadas.flatMap(c => {
    const coinciden = optimizada ? preparadas.filter(f => f.clave === c.clave).map(f => f.ficha)
      : fichas.filter(f => f.activo && norm(f.clave) === c.clave).map(preparar);
    const referencias = (c.origen === 'APS' ? referenciasAps : c.origen === 'PROGRAMA_PREVENTIVO' ? programas : [])
      .filter(r => r.codigo === c.referencia);
    return (coinciden.length ? coinciden : [{ nombre: null, descripcion: null, categoria: null }]).flatMap(ficha =>
      (referencias.length ? referencias : [{}]).map(ref => ({
        ...c, ...ficha,
        etiqueta_referencia: ref.etiqueta || (c.origen === 'CLAVE'
          ? c.historica ? 'Captura histórica por clave' : 'Captura por clave CNIS'
          : c.referencia) || 'Referencia no disponible',
      })));
  });
  const filas = enriquecidas.filter(c => elegible(c) && (!search || [
    c.cluesimb, c.unidad, c.clave, c.nombre, c.descripcion, c.referencia, c.etiqueta_referencia,
  ].some(s => norm(s)?.includes(search))));
  const campos = ['cluesimb', 'unidad', 'jurisdiccion', 'clave', 'nombre', 'descripcion',
    'origen', 'referencia', 'etiqueta_referencia'];
  const extraer = (row, keys) => Object.fromEntries(keys.map(k => [k, row[k]]));
  const detalle = agrupar(filas, campos).map(g => {
    const dias = g.map(c => c.dia).sort();
    return { ...extraer(g[0], campos), categoria: g.map(c => c.categoria).filter(Boolean).sort().at(-1) ?? null,
      piezas: suma(g), solicitudes: distinto(g, 'id'), primera_solicitud: dias[0], ultima_solicitud: dias.at(-1) };
  }).sort((a, b) => b.piezas - a.piezas || b.ultima_solicitud.localeCompare(a.ultima_solicitud)
    || a.unidad.localeCompare(b.unidad) || a.clave.localeCompare(b.clave));
  const estadisticas = (rows, clavesGrupo) => agrupar(rows, clavesGrupo).map(g => ({
    ...extraer(g[0], clavesGrupo), solicitudes: distinto(g, 'id'),
    unidades: distinto(g, 'cluesimb'), claves: distinto(g, 'clave'), piezas: suma(g),
  }));
  const unidades_sin_solicitud = centros.filter((_, i) => !periodo.some(f => f.centro === i))
    .map(c => ({ ...c, solicitudes: 0, ultima_solicitud: null }));
  return { normalizaciones, resultado: {
    total: detalle.length, data: detalle.slice(offset, offset + limite),
    resumen: { piezas: suma(filas), solicitudes: distinto(filas, 'id'), clavesDistintas: distinto(filas, 'clave'),
      unidadesParticipantes: distinto(filas, 'cluesimb'), unidadesUniverso: centros.length,
      unidadesSinSolicitud: unidades_sin_solicitud.length },
    origenes: estadisticas(filas, ['origen']).sort((a, b) => b.piezas - a.piezas),
    referencias: estadisticas(filas.filter(f => f.origen !== 'CLAVE' && f.referencia),
      ['origen', 'referencia', 'etiqueta_referencia']),
    unidades_sin_solicitud,
  } };
}

test('conserva el multiconjunto, indicadores y páginas, incluyendo las duplicaciones vigentes', () => {
  for (const escenario of [{}, { sinPeriodo: true }, { offset: 2, limite: 2 },
    { offset: 99, limite: 2 }, { origen: 'APS', referencia: 'APS-1', search: 'ALTERNATIVA' },
    { origen: 'PROGRAMA_PREVENTIVO', search: 'PROGRAMA A' }, { limite: 50000 },
    { referenciasAps: [...aps, ...aps] }]) {
    assert.deepEqual(simular(true, escenario).resultado, simular(false, escenario).resultado);
  }
  const anterior = simular(false);
  const nueva = simular(true);
  assert.equal(anterior.normalizaciones, 17);
  assert.equal(nueva.normalizaciones, 4);
  const { data, resumen, unidades_sin_solicitud } = nueva.resultado;
  assert.equal(data.find(f => f.origen === 'APS' && f.nombre === 'Insumo').piezas, 22);
  assert.equal(data.find(f => f.origen === 'APS' && f.nombre === 'Otra ficha').piezas, 11);
  assert.equal(data.find(f => f.clave === 'SIN FICHA').piezas, 1);
  assert.ok(!data.some(f => f.clave === 'DETALLE OMITIDO'));
  assert.equal(resumen.solicitudes, 4);
  assert.equal(resumen.unidadesParticipantes, 2);
  assert.equal(unidades_sin_solicitud[0].cluesimb, 'CENTRO-C');
});

test('listado y exportación conservan una sentencia y el contrato que consume Excel', async t => {
  let nueva = false;
  const db = t.mock.method(pool, 'query', async (sql, args) => {
    assert.match(sql, /claves_seleccionadas AS \(\s*SELECT DISTINCT clave FROM capturas_seleccionadas/);
    assert.match(sql, /fichas AS MATERIALIZED/);
    assert.match(sql, /LEFT JOIN fichas i ON i.clave = c.clave/);
    assert.match(sql, /WHERE NOT EXISTS \(\s*SELECT 1\s*FROM public.solicitud_primer_nivel_contexto/);
    assert.match(sql, /LIMIT \$7 OFFSET \$8/);
    assert.equal((sql.match(/REGEXP_REPLACE\(TRIM\(i.descripcion\)/g) ?? []).length, 1);
    return { rows: [simular(nueva, { origen: args[3], referencia: args[4], search: args[5],
      limite: args[6], offset: args[7] }).resultado] };
  });
  const controller = new Controller();
  const ejecutar = async (metodo, query) => {
    let respuesta;
    await controller[metodo]({ query }, { json: body => { respuesta = body; } });
    return respuesta;
  };
  for (const [metodo, query] of [
    ['consultar', { page: '1', pageSize: '2' }], ['consultar', { page: '2', pageSize: '2' }],
    ['consultar', { page: '99', pageSize: '2' }],
    ['exportar', {}], ['exportar', { origen: 'APS', referencia: 'aps-1', search: 'alternativa' }],
  ]) {
    nueva = false;
    const anterior = await ejecutar(metodo, query);
    nueva = true;
    const actual = await ejecutar(metodo, query);
    assert.deepEqual(actual, anterior);
    if (metodo === 'exportar') assert.equal(actual.pageSize, 50000);
  }
  assert.equal(db.mock.callCount(), 10);
});
