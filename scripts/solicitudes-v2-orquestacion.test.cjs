const assert = require('node:assert/strict');
const test = require('node:test');
const XLSX = require('xlsx');
const Lectura = require('../dist/services/solicitudes-segundo-nivel-lectura.service').default;
const Orquestacion = require('../dist/services/solicitudes-segundo-nivel-orquestacion.service').default;
const { generarExcelInstitucionalSegundoNivel } = require('../dist/services/solicitudes-segundo-nivel-excel');

const cabecera = {
  folio: '10000000-0000-4000-8000-000000000001', unidadId: 173,
  operacionId: '10000000-0000-4000-8000-000000000002', cluesimb: 'BCIMB000010',
  hospital: 'Hospital General de Ensenada', periodo: 'Diciembre 2026', capturista: 'Ana',
};
const { hospital, capturista, ...identidad } = cabecera;
const registro = Object.freeze({ ...identidad, estado: 'REGISTRADA', origen: 'SOLICITUDES_V2',
  tipoPedido: 'Ordinario', totalRenglones: 2, totalPiezas: 100006, reutilizada: false });
const articulos = [
  { clave: '010.000.0022.00', cantidad: 7, tipoInsumo: 'Medicamento', perteneceUniverso: true,
    cpm: 0, descripcion: 'Ficha del universo', presentacion: 'Caja' },
  { clave: '160.000.0010', cantidad: 99999, tipoInsumo: 'Material de curación', perteneceUniverso: false,
    cpm: null, descripcion: null, presentacion: null },
];
const entregaId = `SOLICITUDES_V2:${registro.folio}`;

function escenario(t, opciones = {}) {
  const query = t.mock.fn(opciones.query ?? (async () => ({ rows: articulos.map(fila => ({
    ...cabecera, ...fila, cantidad: `${fila.cantidad}.000`, cpm: fila.cpm === null ? null : String(fila.cpm),
  })) })));
  const lector = new Lectura({ query });
  const recuperar = t.mock.method(lector, 'recuperar');
  const generar = t.mock.fn(opciones.generar ?? (async () => Buffer.from('simulado')));
  const enviar = t.mock.fn(opciones.enviar ?? (async () => ({ entregaId, estadoHttp: 202 })));
  return { servicio: new Orquestacion(lector, generar, { enviar }, opciones.generarCopiaHospital), query, recuperar, generar, enviar };
}

test('lleva un registro confirmado hasta el transporte simulado con el folio y el contenido íntegro', async t => {
  const proyeccion = { ...cabecera, articulos };
  const preparar = t.mock.fn(async entrada => ({ ...entrada,
    consultadoEn: '2026-12-02T17:00:00Z', ultimaCargaPorAlmacen: {}, homologos: [], inventarioPorClave: [],
    referencia: { criterio: 'NO_DISPONIBLE', almacen: null },
  }));
  const { servicio, query, recuperar, generar, enviar } = escenario(t, { generar: solicitud =>
    generarExcelInstitucionalSegundoNivel(solicitud, { variante: 'ABASTO', unidadId: solicitud.unidadId,
      lecturaAnalitica: { preparar } }) });
  const resultado = await servicio.procesar(registro);
  assert.equal(resultado.registro, registro);
  assert.deepEqual(resultado.entrega, { estado: 'ACEPTADA_HTTP', entregaId, estadoHttp: 202 });
  assert.deepEqual(recuperar.mock.calls[0].arguments, [registro.folio]);
  assert.equal(query.mock.callCount(), 1);
  const [sql, parametros] = query.mock.calls[0].arguments;
  assert.deepEqual(parametros, [registro.folio]);
  assert.match(sql, /^\s*SELECT\b/);
  for (const tabla of ['solicitud_bitacora', 'solicitud_bitacora_detalle',
    'solicitud_segundo_nivel_contexto', 'solicitud_segundo_nivel_detalle_contexto']) {
    assert.match(sql, new RegExp(`public\\.${tabla}\\b`));
  }
  assert.match(sql, /x\.cpm_al_registro/);
  assert.doesNotMatch(sql, /public\.cpm|\b(INSERT|UPDATE|DELETE|TRUNCATE|COMMIT)\b/i);
  assert.deepEqual(generar.mock.calls[0].arguments, [proyeccion]);
  assert.equal(enviar.mock.callCount(), 1);
  const [entrega] = enviar.mock.calls[0].arguments;
  assert.deepEqual(entrega, { folio: registro.folio, cluesimb: registro.cluesimb, periodo: registro.periodo,
    hospital, capturista, archivo: await generar.mock.calls[0].result, nombreArchivo: `Solicitud-Segundo-Nivel-${registro.folio}.xlsx` });
  assert.deepEqual(preparar.mock.calls[0].arguments, [{ unidadId: registro.unidadId, articulos }]);
  const libro = XLSX.read(entrega.archivo);
  assert.deepEqual(libro.SheetNames, ['Solicitud', 'ANÁLISIS INTERNO']);
  const principal = libro.Sheets.Solicitud;
  assert.deepEqual(['B5', 'B7', 'B8'].map(celda => principal[celda].v), [registro.periodo, registro.folio, capturista]);
  assert.deepEqual([11, 12].map(n => [principal[`A${n}`].v, principal[`D${n}`].v]),
    articulos.map(({ clave, cantidad }) => [clave, cantidad]));
  const analisis = libro.Sheets['ANÁLISIS INTERNO'];
  assert.deepEqual(['E10', 'D11', 'E11'].map(celda => analisis[celda].v), [0, 'Fuera del universo', 'Sin CPM registrado']);
});

test('devuelve únicamente el libro hospitalario al usuario y conserva la copia si el envío falla', async t => {
  const { servicio, enviar } = escenario(t, {
    generarCopiaHospital: solicitud => generarExcelInstitucionalSegundoNivel(solicitud, { variante: 'HOSPITAL' }),
    enviar: async () => { throw { codigo: 'TIMEOUT' }; },
  });
  const primero = await servicio.procesar(registro);
  assert.equal(primero.entrega.estado, 'TIMEOUT');
  assert.deepEqual(XLSX.read(primero.copiaHospital).SheetNames, ['Solicitud']);
  const repetido = await servicio.procesar({ ...registro, reutilizada: true });
  assert.equal(repetido.entrega.estado, 'OMITIDA_REGISTRO_REUTILIZADO');
  assert.deepEqual(XLSX.read(repetido.copiaHospital).SheetNames, ['Solicitud']);
  assert.equal(enviar.mock.callCount(), 1);
});

test('detiene el proceso si falla la lectura, falta el folio o el detalle no coincide', async t => {
  for (const [query, estado] of [
    [async () => { throw new Error('Fallo simulado'); }, 'ERROR_LECTURA'],
    [async () => ({ rows: [] }), 'ERROR_LECTURA'],
    [async () => ({ rows: [{ ...cabecera, ...articulos[0], cantidad: '7', perteneceUniverso: null }] }), 'ERROR_LECTURA'],
    [async () => ({ rows: [{ ...cabecera, ...articulos[0], cantidad: '7', cpm: '0' }] }), 'DATOS_INCONSISTENTES'],
  ]) {
    const { servicio, generar, enviar } = escenario(t, { query });
    assert.deepEqual(await servicio.procesar(registro), { registro, entrega: { estado } });
    assert.equal(generar.mock.callCount(), 0);
    assert.equal(enviar.mock.callCount(), 0);
  }
});

test('separa los fallos de Excel y transporte del registro confirmado y evita reintentos', async t => {
  const sinExcel = escenario(t, { generar: async () => { throw new Error('XLSX simulado'); } });
  assert.deepEqual(await sinExcel.servicio.procesar(registro), { registro, entrega: { estado: 'ERROR_EXCEL' } });
  assert.equal(sinExcel.enviar.mock.callCount(), 0);
  for (const [codigo, estado, estadoHttp] of [
    ['HTTP_RECHAZADO', 'RECHAZADA_HTTP', 400], ['TIMEOUT', 'TIMEOUT'],
    ['RESPUESTA_INCIERTA', 'INCIERTA', 500], ['CONFIGURACION_INVALIDA', 'DESTINO_NO_CONFIGURADO'],
  ]) {
    const intento = escenario(t, { enviar: async () => { throw { codigo, estadoHttp }; } });
    const resultado = await intento.servicio.procesar(registro);
    assert.equal(resultado.registro, registro);
    assert.equal(resultado.entrega.estado, estado);
    assert.equal(resultado.entrega.estadoHttp, estadoHttp);
    assert.equal(intento.enviar.mock.callCount(), 1);
  }
});

test('un reintento de registro por el mismo folio no dispara otra entrega', async t => {
  const { servicio, query, generar, enviar } = escenario(t);
  const primero = await servicio.procesar(registro);
  const reutilizado = Object.freeze({ ...registro, reutilizada: true });
  assert.equal(primero.entrega.entregaId, `SOLICITUDES_V2:${reutilizado.folio}`);
  assert.deepEqual(await servicio.procesar(reutilizado), {
    registro: reutilizado, entrega: { estado: 'OMITIDA_REGISTRO_REUTILIZADO' },
  });
  assert.deepEqual([query, generar, enviar].map(mock => mock.mock.callCount()), [1, 1, 1]);
});
