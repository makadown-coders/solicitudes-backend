const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash } = require('node:crypto');
const actual = require('../dist/services/surtimiento-calculo');
const { detectarSustituciones } = actual;
const { construirDesglose } = require('../dist/services/surtimiento-programatico');

const filaPedido = (clues, clave, pendiente, extra = {}) => ({
  tieneMovimiento: true, solicitudIds: ['SOL-1'], clues, nombre: `Unidad ${clues}`,
  municipio: 'Municipio', clave, descripcion: `Pedido ${clave}`, solicitado: 100,
  surtido: 100 - pendiente, pendiente, excedente: 0, cobertura: 100 - pendiente,
  relacion: 100 - pendiente, estado: 'Parcial', ...extra,
});
const filaSalida = (clues, clave, surtido) => ({
  tieneMovimiento: true, solicitudIds: [], clues, nombre: `Unidad ${clues}`,
  municipio: 'Municipio', clave, descripcion: `SAS ${clave}`, solicitado: null,
  surtido, pendiente: null, excedente: null, cobertura: null, relacion: null,
  estado: 'Salida sin solicitud identificada',
});
const informe = (filas, sinSolicitud) => ({
  corte: '2026-11-19', almacenes: [], filas, sinSolicitud, incidencias: [], ventanas: [], sustituciones: [],
});
const edge = (claveConsultada, candidato, factor, direccion = 'FORWARD') => ({
  claveConsultada, candidato, factor: String(factor), direccion,
});

// Factores 0.5 y 2: equivalente = cantidad sustituta / factor.
{
  const resultado = detectarSustituciones(
    informe([filaPedido('U1', 'A', 100), filaPedido('U1', 'C', 100)],
      [filaSalida('U1', 'B', 50), filaSalida('U1', 'D', 50)]),
    [edge('A', 'B', 0.5), edge('C', 'D', 2)],
  );
  assert.equal(resultado.find(x => x.claveSolicitada === 'A').cantidadEquivalente, 100);
  assert.equal(resultado.find(x => x.claveSolicitada === 'A').potencialAplicable, 100);
  assert.equal(resultado.find(x => x.claveSolicitada === 'C').cantidadEquivalente, 25);
}

// Una relación solamente inversa no participa y una salida de otra CLUES se ignora.
{
  const base = informe([filaPedido('U1', 'A', 80)], [filaSalida('U2', 'B', 80)]);
  assert.equal(detectarSustituciones(base, [edge('A', 'B', 1)]).length, 0);
  base.sinSolicitud = [filaSalida('U1', 'B', 80)];
  assert.equal(detectarSustituciones(base, [edge('A', 'B', 1, 'REVERSE')]).length, 0);
}

// Una sustituta para dos faltantes queda ambigua; no se reparte ni se suma.
{
  const resultado = detectarSustituciones(
    informe([filaPedido('U1', 'A', 80), filaPedido('U1', 'C', 60)], [filaSalida('U1', 'B', 100)]),
    [edge('A', 'B', 1), edge('C', 'B', 2)],
  );
  assert.equal(resultado.length, 2);
  assert.ok(resultado.every(x => x.ambigua && x.estado === 'Sustituta para varios faltantes'));
}

// Dos sustitutas para el mismo faltante se muestran por separado y se marcan como candidatos múltiples.
{
  const resultado = detectarSustituciones(
    informe([filaPedido('U1', 'A', 80)], [filaSalida('U1', 'B', 20), filaSalida('U1', 'C', 30)]),
    [edge('A', 'B', 1), edge('A', 'C', 1)],
  );
  assert.equal(resultado.length, 2);
  assert.ok(resultado.every(x => x.ambigua && x.estado === 'Múltiples candidatos'));
}

// Saldos cero/negativos, factores inválidos y ausencia de relaciones no generan candidatos.
{
  const base = informe([filaPedido('U1', 'A', 80)], [filaSalida('U1', 'B', 0), filaSalida('U1', 'C', -5)]);
  assert.equal(detectarSustituciones(base, [edge('A', 'B', 1), edge('A', 'C', 1)]).length, 0);
  base.sinSolicitud = [filaSalida('U1', 'B', 50)];
  assert.equal(detectarSustituciones(base, [edge('A', 'B', 0), edge('A', 'B', -1)]).length, 0);
  assert.equal(detectarSustituciones(base, []).length, 0);
}

// La detección no muta la conciliación directa.
{
  const base = informe([filaPedido('U1', 'A', 80)], [filaSalida('U1', 'B', 50)]);
  const antes = structuredClone(base.filas);
  detectarSustituciones(base, [edge('A', 'B', 1)]);
  assert.deepEqual(base.filas, antes);
}

// Una clave ya acreditada directamente no entra al conjunto sin solicitud y no se reutiliza.
{
  const base = informe([
    filaPedido('U1', 'A', 80),
    filaPedido('U1', 'B', 0, { solicitado: 50, surtido: 50, cobertura: 100, relacion: 100 }),
  ], []);
  assert.equal(detectarSustituciones(base, [edge('A', 'B', 1)]).length, 0);
}

console.log('surtimiento-sustituciones: 10 verificaciones correctas');

function preparar(calculo) {
  const corte = '2026-11-30';
  const consulta = {
    ventanaSolicitudes: { desde: '2026-10-01', hasta: '2026-10-31' },
    ventanaSalidas: { desde: '2026-11-01', hasta: corte },
    zonas: ['AZT'],
  };
  const centros = ['U1', 'U2'].map((clues, i) => ({
    id: i + 1, clues, nombre: clues, municipio: 'Tijuana', jurisdiccion: 'TIJUANA', unico: true,
  }));
  const almacenes = [{ id: 3, nombre: 'Almacén simulado', zonas: ['AZT'] }];
  const cab = ['U1', 'U2'].map((clues, i) => ({
    id: `F${i}`, clues, fecha: '2026-10-10', periodo: 'Octubre', tipo: 'Ordinario', contexto: true,
  }));
  const renglon = (id, clave) => ({ id, clave, cantidad: 10, invalido: false, descripcion: clave });
  const movimiento = (destino, clave, cantidad, dia = corte) => ({
    dia, origen: 3, destino, clave, cantidad, invalidas: 0, centro: true, identificado: true, descripcion: clave,
  });
  const detalle = [renglon('F0', 'A'), renglon('F1', 'A'), renglon('F0', 'C'), renglon('F0', 'SIN-HOMOLOGO')];
  const salidas = [
    movimiento(1, 'A', -2), movimiento(1, 'C', 3, '2026-11-20'), movimiento(1, 'C', -3),
    movimiento(2, 'A', 2), movimiento(1, 'B', 8), movimiento(1, 'D', 4), movimiento(2, 'B', 5),
  ];
  const relacion = [
    edge('A', 'B', 0), edge('A', 'D', 0.5), edge('A', 'B', 2), edge('A', 'B', 9),
    edge('A', 'B', 2), edge('C', 'B', 1), edge('C', 'D', 1, 'REVERSE'), edge('A', 'SIN-SAS', 1),
  ];
  const construir = (cabeceras, detalles, movimientos, relaciones) => {
    const base = calculo.conciliar(consulta, corte, centros, almacenes, cabeceras, detalles, movimientos);
    base.sustituciones = calculo.detectarSustituciones(base, relaciones);
    return base;
  };
  const mixto = construir(cab, detalle, salidas, relacion);
  mixto.desgloseProgramatico = construirDesglose(mixto.filas, cab, detalle, [
    { solicitudId: 'F0', clave: 'A', cantidad: 10, origen: 'APS', referencia: null, invalido: false },
    { solicitudId: 'F0', clave: 'C', cantidad: 10, origen: 'PROGRAMA_PREVENTIVO', referencia: 'P1', invalido: false },
  ], [
    { clave: 'A', codigo: null, nombre: 'APS', seccion: 'General' },
    { clave: 'C', codigo: 'P1', nombre: 'Programa simulado', seccion: 'General' },
  ]);
  const vacio = construir([], [], [], relacion);
  const cubierto = construir(cab, [renglon('F0', 'A')], [movimiento(1, 'A', 10), movimiento(1, 'B', 7)], relacion);
  const claves = Array.from({ length: 1800 }, (_, i) => i);
  const relacionesGrandes = claves.flatMap(i => [
    edge(`ORIGEN-${i}`, `DESTINO-${i}`, 1),
    edge(`ORIGEN-${i}`, `DESTINO-${(i + 1) % claves.length}`, 2),
  ]);
  const grande = construir(cab, claves.map(i => renglon('F0', `ORIGEN-${i}`)),
    claves.map(i => movimiento(1, `DESTINO-${i}`, 8)), relacionesGrandes);
  return { informes: [vacio, mixto, cubierto, grande], grande, relacionesGrandes };
}

test('conserva el JSON completo y la primera relación elegible de Primer Nivel', () => {
  const { informes, grande, relacionesGrandes } = preparar(actual);
  const [vacio, mixto, cubierto] = informes;
  assert.equal(vacio.sustituciones.length, 0);
  assert.equal(cubierto.sustituciones.length, 0);
  assert.equal(grande.sustituciones.length, 3600);
  assert.equal(mixto.filas.find(f => f.clues === 'U1' && f.clave === 'A').estado, 'Surtido neto negativo');
  assert.equal(mixto.filas.find(f => f.clues === 'U1' && f.clave === 'C').estado, 'Surtido neto cero');
  assert.equal(mixto.sustituciones.find(s => s.clues === 'U1' && s.claveSolicitada === 'A' &&
    s.claveSustituta === 'B').factor, 2);
  assert.ok(mixto.sustituciones.some(s => s.estado === 'Múltiples candidatos y sustituta compartida'));
  assert.deepEqual(new Set(mixto.desgloseProgramatico.map(f => f.vertiente)), new Set(['APS', 'PROGRAMAS_PREVENTIVOS']));
  const digest = createHash('sha256').update(JSON.stringify(informes)).digest('hex');
  assert.equal(digest, '85b23f4a439400e5b995ae2f13a2b923039a7cb058c2f78d71ef2d8ed5452358');

  const ref = process.env.ABASTO_07B_REFERENCIA_GIT;
  if (!ref) return;
  const { execFileSync } = require('node:child_process');
  const { performance } = require('node:perf_hooks');
  const ts = require('typescript');
  const fuente = execFileSync('git', ['show', `${ref}:src/services/surtimiento-calculo.ts`], { encoding: 'utf8' });
  const { outputText } = ts.transpileModule(fuente, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const anterior = {};
  new Function('exports', outputText)(anterior);
  assert.deepEqual(informes, preparar(anterior).informes);

  const medir = (version, muestras) => {
    const inicio = performance.now();
    version.detectarSustituciones(grande, relacionesGrandes);
    muestras.push(performance.now() - inicio);
  };
  const antes = [], despues = [];
  for (let i = 0; i < 27; i++) {
    const orden = [[anterior, antes], [actual, despues]];
    for (const paso of i % 2 ? orden.reverse() : orden) medir(...paso);
    if (i === 5) antes.length = despues.length = 0;
  }
  const resumen = muestras => {
    muestras.sort((a, b) => a - b);
    return { n: muestras.length, minMs: muestras[0], p50Ms: muestras[10], maxMs: muestras.at(-1) };
  };
  console.log(JSON.stringify({ fixture07B: { antes: resumen(antes), despues: resumen(despues) } }));
});
