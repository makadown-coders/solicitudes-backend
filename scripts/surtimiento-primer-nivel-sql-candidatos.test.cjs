const assert = require('node:assert/strict');
const { test } = require('node:test');
const { conciliar } = require('../dist/services/surtimiento-calculo');

const ventanaA = { desde: '2026-10-01', hasta: '2026-10-31' };
const ventanaB = { desde: '2026-11-01', hasta: '2026-11-30' };
const consulta = { ventanaSolicitudes: ventanaA, ventanaSalidas: ventanaB, zonas: ['AZT'] };
const almacenes = [{ id: 1, nombre: 'Almacén simulado', zonas: ['AZT'] }];
const centros = [
  { id: 20, clues: 'CENTRO-A', nombre: 'Centro A', municipio: 'Tijuana', jurisdiccion: 'TIJUANA', unico: true },
  { id: 21, clues: 'CENTRO-B', nombre: 'Centro B', municipio: 'Tijuana', jurisdiccion: 'TIJUANA', unico: false },
];
const unidades = [{ id: 1 }, { id: 2 }, ...centros, { id: 30, clues: 'OTRO' }, { id: 31, clues: ' ' }];
const vista = [20, 20, 21, 31]; // La vista duplica un destino. EXISTS debe emitir un solo booleano.
const cabeceras = [
  { id: 'f1', clues: 'CENTRO-A', fecha: '2026-10-01', periodo: 'Octubre', tipo: 'Ordinario', contexto: true },
  { id: 'f2', clues: 'CENTRO-A', fecha: '2026-10-31', periodo: 'Octubre', tipo: 'Extraordinario', contexto: false },
];
const normalizar = value => value == null ? null : value.replace(/^ +| +$/g, '').toUpperCase();
const agrupar = (filas, llave) => {
  const grupos = new Map();
  for (const fila of filas) {
    const k = JSON.stringify(llave(fila));
    const grupo = grupos.get(k) ?? [];
    grupo.push(fila);
    grupos.set(k, grupo);
  }
  return grupos.values();
};
const ordenarFilas = filas => [...filas].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const salida = (origen, destino, dia, clave, cantidad, descripcion = 'Ficha SAS', movto = '') =>
  ({ origen, destino, dia, clave, cantidad, descripcion, movto });

test('las ramas SAS disjuntas preservan grupos, signos, destino e incidencias', () => {
  const datos = [
    salida(1, 20, '2026-11-01', ' 010.a ', 7, ' A '),
    salida(1, 20, '2026-11-01', '010.A', -7, 'B'),
    salida(1, 20, '2026-11-01', '010.A', null, 'A'),
    salida(1, 20, '2026-11-30', '010.B', -2, ' ', 'ajuste'),
    salida(1, 20, '2026-11-30', '010.C', 9),
    salida(1, 20, '2026-11-30', '010.D', Infinity),
    salida(1, 21, '2026-11-30', '010.A', 4),
    salida(1, 30, '2026-11-30', '010.A', 4),
    salida(1, 31, '2026-11-30', '010.A', 4),
    salida(1, 99, '2026-11-30', '010.A', 4),
    salida(1, null, '2026-11-30', '010.A', 4),
    salida(1, 20, '2026-11-30', null, 2),
    salida(1, 20, null, '010.A', 4),
    salida(99, 20, '2026-11-30', '010.E', 4),
    salida(null, 20, '2026-11-30', '010.E', 4),
    salida(99, 20, null, 'EXCLUIDA', 4),
    salida(2, 20, '2026-11-30', 'EXCLUIDA', 4),
    salida(1, 20, '2026-10-31', 'EXCLUIDA', 4),
    salida(1, 20, '2026-12-01', 'EXCLUIDA', 4),
  ];
  const porId = new Map(unidades.map(u => [u.id, u]));
  const seleccion = s => s.origen === 1;
  const enB = s => s.dia !== null && s.dia >= ventanaB.desde && s.dia <= ventanaB.hasta;
  const anterior = datos.filter(s =>
    (seleccion(s) || !porId.has(s.origen)) && (enB(s) || (s.dia === null && seleccion(s))));
  const candidata = [
    ...datos.filter(s => seleccion(s) && enB(s)),
    ...datos.filter(s => seleccion(s) && s.dia === null),
    ...datos.filter(s => enB(s) && !porId.has(s.origen) && !seleccion(s)),
  ];
  assert.deepEqual(ordenarFilas(candidata), ordenarFilas(anterior));
  assert.equal(anterior.length, 15);
  assert.equal(new Set(candidata).size, candidata.length);
  const proyectar = (filas, porDestino) => [...agrupar(filas, s =>
    [s.dia, s.origen, s.destino, normalizar(s.clave)])].map(grupo => {
    const s = grupo[0];
    const validas = grupo.filter(x => Number.isFinite(x.cantidad));
    const descripciones = [...new Set(grupo.map(x => x.descripcion.trim()).filter(Boolean))].sort();
    return {
      dia: s.dia, origen: porId.get(s.origen)?.id ?? null, destino: s.destino, clave: normalizar(s.clave),
      cantidad: validas.length ? validas.reduce((n, x) => n + x.cantidad, 0) : null,
      invalidas: grupo.length - validas.length, descripcion: descripciones.join('\n') || null,
      identificado: Boolean(porId.get(s.destino)?.clues?.trim()), centro: porDestino(s.destino),
    };
  });
  const base = ordenarFilas(proyectar(anterior, id => vista.includes(id)));
  const destinosCentro = new Set(vista);
  const nuevo = ordenarFilas(proyectar(candidata, id => destinosCentro.has(id)));
  assert.deepEqual(nuevo, base);
  assert.equal(base.length, 13);
  assert.ok(base.some(f => f.clave === '010.A' && f.dia === ventanaB.desde && f.cantidad === 0 &&
    f.invalidas === 1 && f.descripcion === 'A\nB'));
  assert.equal(base.filter(f => f.clave === '010.E').length, 2); // Origen huérfano y NULL se agrupan antes de resolver ID.
  assert.ok(!base.some(f => f.clave === 'EXCLUIDA'));
  const detalle = ['010.A', '010.B'].map(clave => ({
    id: 'f1', clave, cantidad: 10, descripcion: '', invalido: false,
  }));
  const informe = filas => conciliar(consulta, '2026-12-01', centros, almacenes, cabeceras, detalle, filas);
  assert.deepEqual(informe(nuevo), informe(base));
  assert.ok(informe(base).sinSolicitud.some(f => f.clave === '010.C' && f.surtido === 9));
  assert.ok(informe(base).filas.some(f => f.clave === '010.B' && f.surtido === -2 &&
    f.estado === 'Surtido neto negativo'));
  assert.ok(informe(base).incidencias.some(i => i.includes('CLUES ambigua')));
});

test('CNIS resuelve una ficha por clave distinta y conserva detalle y procedencia por folio', () => {
  const datos = [
    ['f1', ' 010.a ', 5], ['f1', '010.A', 1], ['f2', '010.A', -1],
    ['f1', '010.B', 4], ['f2', '010.B', null], ['f2', '010.C', 7],
    ['f2', null, 2], ['f1', '010.D', 2], ['fuera', '010.A', 99],
  ];
  const fichas = [
    ['010.A', true, 2, 'Activa anterior'], ['010.A', true, 3, 'Activa ganadora'],
    ['010.A', false, 9, 'Inactiva reciente'], [' 010.b ', false, 5, 'Inactiva disponible'],
    ['010.D', true, 7, null], ['010.D', false, 8, 'Descripción de ficha no elegida'],
    [null, true, 10, 'NULL no coincide'],
  ];
  const ids = new Set(cabeceras.map(f => f.id));
  const grupos = [...agrupar(datos.filter(([id]) => ids.has(id)), ([id, clave]) =>
    [id, normalizar(clave)])].map(g => {
    const validas = g.filter(([, , cantidad]) => cantidad !== null);
    return { id: g[0][0], clave: normalizar(g[0][1]),
      cantidad: validas.length ? validas.reduce((suma, [, , cantidad]) => suma + cantidad, 0) : null,
      invalido: g.some(([, , cantidad]) => cantidad === null || cantidad < 0) };
  });
  let resoluciones = 0;
  const resolver = clave => {
    resoluciones++;
    return fichas.filter(f => clave !== null && normalizar(f[0]) === clave)
      .sort((a, b) => Number(b[1]) - Number(a[1]) || b[2] - a[2])[0]?.[3] ?? '';
  };
  const anterior = grupos.map(g => ({ ...g, descripcion: resolver(g.clave) }));
  assert.equal(resoluciones, 7);
  resoluciones = 0;
  const claves = new Set(grupos.map(g => g.clave).filter(c => c !== null));
  const porClave = new Map([...claves].map(clave => [clave, resolver(clave)]));
  const candidata = grupos.map(g => ({ ...g, descripcion: porClave.get(g.clave) ?? '' }));
  assert.equal(resoluciones, 4);
  assert.deepEqual(candidata, anterior);
  assert.equal(candidata.find(f => f.clave === '010.A').descripcion, 'Activa ganadora');
  assert.equal(candidata.find(f => f.clave === '010.B').descripcion, 'Inactiva disponible');
  assert.equal(candidata.find(f => f.clave === '010.D').descripcion, '');
  const informe = detalle => conciliar(consulta, '2026-12-01', centros, almacenes, cabeceras, detalle, []);
  assert.deepEqual(informe(candidata), informe(anterior));
  const grupo = informe(candidata).filas.find(f => f.clave === '010.A');
  assert.deepEqual(grupo.solicitudIds, ['f1', 'f2']);
  assert.equal(grupo.solicitado, 5);
});
