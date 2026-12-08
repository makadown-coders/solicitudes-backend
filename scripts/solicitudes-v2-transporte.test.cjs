const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInThisContext } = require('node:vm');
const { resolve } = require('node:path');
const XLSX = require('xlsx');
const { generarExcelInstitucionalSegundoNivel } = require('../dist/services/solicitudes-segundo-nivel-excel');

const SEGUNDO = 'https://segundo.example.invalid/flow';
const WISHLIST = 'https://wishlist.example.invalid/flow?sig=firma-simulada';
const datos = {
  folio: '10000000-0000-4000-8000-000000000001', cluesimb: 'BCIMB000010',
  hospital: 'Hospital General de Ensenada', periodo: 'Diciembre 2026', capturista: 'Ana',
};
const archivo = generarExcelInstitucionalSegundoNivel({
  ...datos,
  articulos: [{ clave: '160.000.0010', cantidad: 18, perteneceUniverso: false,
    descripcion: 'Ficha estatal', presentacion: 'Caja', tipoInsumo: null, cpm: null }],
}, { variante: 'ABASTO', unidadId: 173, lecturaAnalitica: { preparar: async entrada => ({ ...entrada,
  consultadoEn: '2026-12-02T17:00:00Z', ultimaCargaPorAlmacen: {}, homologos: [], inventarioPorClave: [],
  referencia: { criterio: 'NO_DISPONIBLE', almacen: null },
}) } });

function cargarServicio(nombre, axios, env) {
  const archivo = resolve(__dirname, `../dist/services/${nombre}.js`);
  const codigo = readFileSync(archivo, 'utf8');
  const modulo = { exports: {} };
  runInThisContext(`(function (exports, require, process) { ${codigo}\n})`, { filename: archivo })(
    modulo.exports, dependencia => {
      assert.equal(dependencia, 'axios');
      return axios;
    }, { env },
  );
  return new modulo.exports.default();
}

async function escenario(responder, env = { AZURE_SP_WISHLIST_URL: WISHLIST }) {
  const llamadas = [];
  const axios = {
    isAxiosError: error => error?.isAxiosError === true,
    post: async (...args) => {
      llamadas.push(args);
      return responder(...args);
    },
  };
  const solicitud = { ...datos, nombreArchivo: 'Solicitud.xlsx', archivo: await archivo, correos: [] };
  const servicio = cargarServicio('solicitudes-segundo-nivel-transporte.service', axios, env);
  return { servicio, solicitud, llamadas, axios };
}

test('envía al mock el contrato JSON y conserva el XLSX y el identificador por folio', async () => {
  const { servicio, solicitud, llamadas } = await escenario(() => ({ status: 202, data: 'cuerpo ignorado' }));
  solicitud.correos = ['uno@example.invalid', 'dos@example.invalid', 'tres@example.invalid'];
  const entregaId = `SOLICITUDES_V2:${datos.folio}`;
  assert.deepEqual(await servicio.enviar(solicitud), { entregaId, estadoHttp: 202 });
  assert.equal(llamadas.length, 1);
  const [url, payload, opciones] = llamadas[0];
  assert.equal(url, WISHLIST);
  assert.deepEqual(payload, {
    clues: datos.cluesimb, unidad: datos.hospital, nombre: 'Ana',
    periodo: datos.periodo, nombreArchivo: 'Solicitud.xlsx', contenidoBase64: solicitud.archivo.toString('base64'),
    tipoMime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    correos: ['uno@example.invalid', 'dos@example.invalid', 'tres@example.invalid'],
  });
  const xlsx = Buffer.from(payload.contenidoBase64, 'base64');
  assert.deepEqual(xlsx, solicitud.archivo);
  assert.deepEqual(XLSX.read(xlsx).SheetNames, ['Solicitud', 'Análisis operativo']);
  assert.equal(opciones.headers['Content-Type'], 'application/json');
  assert.equal(opciones.timeout, 15000);
  assert.equal(opciones.maxRedirects, 0);
  assert.equal((await servicio.enviar({ ...solicitud, capturista: undefined })).entregaId, entregaId);
  assert.equal(llamadas[1][1].nombre, 'No especificado');
});

test('rechaza la URL compartida ausente sin usar la variable anterior y rechaza archivos inválidos', async () => {
  const sinConfig = await escenario(() => assert.fail('No debe emitir HTTP'), { AZURE_SP_SEGUNDO_NIVEL_URL: SEGUNDO });
  await assert.rejects(sinConfig.servicio.enviar(sinConfig.solicitud), {
    codigo: 'CONFIGURACION_INVALIDA', message: 'Configura una URL HTTPS en AZURE_SP_WISHLIST_URL.',
  });
  assert.equal(sinConfig.llamadas.length, 0);
  const { servicio, solicitud, llamadas } = await escenario(() => assert.fail('No debe emitir HTTP'));
  await assert.rejects(servicio.enviar({ ...solicitud, archivo: Buffer.from('inválido') }), { codigo: 'SOLICITUD_INVALIDA' });
  assert.equal(llamadas.length, 0);
});

test('distingue rechazo, timeout y respuesta incierta, sin reintentos ni exposición del error original', async () => {
  const timeout = () => {
    throw Object.assign(new Error(WISHLIST), { isAxiosError: true, code: 'ECONNABORTED', config: { data: 'BASE64-SIMULADO' } });
  };
  const casos = [
    [() => ({ status: 400 }), 'HTTP_RECHAZADO', 400],
    [() => ({ status: 408 }), 'RESPUESTA_INCIERTA', 408],
    [() => ({ status: 500 }), 'RESPUESTA_INCIERTA', 500],
    [() => ({ status: 302 }), 'RESPUESTA_INCIERTA', 302],
    [() => ({}), 'RESPUESTA_INCIERTA', undefined],
    [() => { throw new Error(WISHLIST); }, 'RESPUESTA_INCIERTA', undefined],
    [timeout, 'TIMEOUT', undefined],
  ];
  for (const [responder, codigo, estadoHttp] of casos) {
    const { servicio, solicitud, llamadas } = await escenario(responder);
    await assert.rejects(servicio.enviar(solicitud), error => {
      assert.equal(error.codigo, codigo);
      assert.equal(error.estadoHttp, estadoHttp);
      assert.equal(error.cause, undefined);
      assert.equal(error.config, undefined);
      assert.doesNotMatch(`${error.stack} ${JSON.stringify(error)}`, /firma-simulada|BASE64-SIMULADO/);
      return true;
    });
    assert.equal(llamadas.length, 1);
  }
});

test('ambos flujos comparten destino y nombres de campos; Wishlist conserva sus destinatarios', async () => {
  const env = { AZURE_SP_SEGUNDO_NIVEL_URL: SEGUNDO, AZURE_SP_WISHLIST_URL: WISHLIST };
  const { servicio, solicitud, llamadas, axios } = await escenario(() => ({ status: 200, data: 'aceptado' }), env);
  await servicio.enviar(solicitud);
  const [destino, segundoNivel] = llamadas[0];
  assert.equal(destino, WISHLIST);
  assert.deepEqual(segundoNivel.correos, []);
  const wishlist = { ...segundoNivel, correos: ['destinatario@example.invalid'] };
  const historiales = cargarServicio('historiales.service', axios, env);
  assert.equal(await historiales.enviarWishlistASharePoint(wishlist), 'aceptado');
  assert.deepEqual(llamadas[1], [WISHLIST, wishlist, { headers: { 'Content-Type': 'application/json' } }]);
});
