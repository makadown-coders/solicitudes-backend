const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const MARCA = 'SOLICITUDES_V2_ENSAYO_DESECHABLE';
let etapa = 'validación del destino';
const unidadId = 2147000000;
const cluesimb = 'ZZZZZ000001';
const fichas = new Map([
  ['010.999.9001', { tipoInsumo: 'Medicamento', perteneceUniverso: true, cpm: '1.25' }],
  ['060.999.9002', { tipoInsumo: 'Material de curación', perteneceUniverso: false, cpm: '0' }],
  ['160.999.9003', { tipoInsumo: null, perteneceUniverso: false, cpm: null }],
]);

function configurarDestino() {
  if (process.argv[2] !== '--ejecutar-en-base-desechable' || !process.env.V2_PRUEBA_DATABASE_URL) {
    throw new Error('DESTINO_NO_AUTORIZADO');
  }
  const url = new URL(process.env.V2_PRUEBA_DATABASE_URL);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname === '127.0.0.1'
    && url.port && !url.search && !url.hash && /^\/solicitudes_v2_prueba_[a-z0-9_]+$/.test(url.pathname)
    && url.username === 'v2_prueba' && url.password, 'DESTINO_NO_AISLADO');
  return url;
}

async function ejecutar() {
  const url = configurarDestino();
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: url.href, ssl: false, max: 4, connectionTimeoutMillis: 3000,
    statement_timeout: 10000, application_name: 'solicitudes-v2-ensayo-aislado' });
  try {
    etapa = 'comprobación de marca, esquema y datos sintéticos';
    const { rows: [destino] } = await pool.query(`
      SELECT current_database() AS base, current_user AS usuario,
             shobj_description(oid, 'pg_database') AS marca
      FROM pg_database WHERE datname = current_database()
    `);
    assert.deepEqual(destino, { base: url.pathname.slice(1), usuario: 'v2_prueba', marca: MARCA }, 'BASE_SIN_MARCA');
    const contar = async () => (await pool.query(`
      SELECT (SELECT count(*)::int FROM public.solicitud_bitacora) AS cabeceras,
             (SELECT count(*)::int FROM public.solicitud_bitacora_detalle) AS detalles,
             (SELECT count(*)::int FROM public.solicitud_segundo_nivel_contexto) AS contextos,
             (SELECT count(*)::int FROM public.solicitud_segundo_nivel_detalle_contexto) AS contextos_detalle
    `)).rows[0];
    assert.deepEqual(await contar(), { cabeceras: 0, detalles: 0, contextos: 0, contextos_detalle: 0 }, 'BASE_NO_VACIA');
    const { rows: unidades } = await pool.query(`
      SELECT id, cluesimb, nivel_atencion, activo FROM public.unidad_medica ORDER BY id
    `);
    assert.deepEqual(unidades, [{ id: unidadId, cluesimb, nivel_atencion: 'SEGUNDO NIVEL', activo: true }], 'UNIDAD_NO_SINTETICA');

    const Servicio = require('../dist/services/solicitudes-segundo-nivel-registro.service').default;
    const { obtenerPeriodoActual } = require('../dist/helpers/periodo-solicitud');
    process.env.SOLICITUDES_HASH_SALT = randomUUID();
    const flags = { recepcionSolicitudesV2Habilitada: async clues => clues === cluesimb };
    const catalogo = { resolverFichaV2: async (id, clave) => {
      const ficha = id === unidadId ? fichas.get(clave) : undefined;
      return ficha ? { clave, estado: 'IDENTIFICADA', universoActivo: ficha.perteneceUniverso, ...ficha }
        : { estado: 'NO_IDENTIFICADA' };
    } };
    const servicio = new Servicio(pool, flags, catalogo);
    const captura = { unidadId, cluesimb, operacionId: randomUUID(), capturista: 'CAPTURA SINTÉTICA',
      articulos: [...fichas.keys()].map((clave, i) => ({ clave, cantidad: i + 1 })) };
    const periodoAntes = obtenerPeriodoActual();
    etapa = 'registro concurrente y reintentos';
    const [primero, concurrente] = await Promise.all([
      servicio.registrar(captura), servicio.registrar(captura),
    ]);
    assert.equal(primero.folio, concurrente.folio);
    assert.deepEqual([primero.reutilizada, concurrente.reutilizada].sort(), [false, true]);
    assert.ok([periodoAntes, obtenerPeriodoActual()].includes(primero.periodo));
    assert.equal((await servicio.registrar(captura)).folio, primero.folio);
    await assert.rejects(servicio.registrar({ ...captura, capturista: 'OTRO TEXTO' }), { code: 'OPERACION_EN_CONFLICTO' });
    await assert.rejects(servicio.registrar({ ...captura, cluesimb: 'ZZZZZ000002' }), { code: 'UNIDAD_NO_AUTORIZADA' });

    etapa = 'verificación de las cuatro tablas';
    const { rows } = await pool.query(`
      SELECT b.id::text AS folio, b.cluesimb, b.periodo_texto AS periodo, b.tipo_pedido,
             b.total_renglones, b.total_piezas::text AS total_piezas, v.unidad_medica_id,
             v.operacion_id::text AS operacion_id, v.capturista, v.origen,
             d.clave, d.cantidad::int AS cantidad, x.pertenece_universo, x.clasificacion_insumo,
             trim_scale(x.cpm_al_registro)::text AS cpm
      FROM public.solicitud_bitacora b
      JOIN public.solicitud_segundo_nivel_contexto v ON v.solicitud_id = b.id
      JOIN public.solicitud_bitacora_detalle d ON d.solicitud_id = b.id
      JOIN public.solicitud_segundo_nivel_detalle_contexto x ON x.detalle_id = d.id
      WHERE v.operacion_id = $1::uuid ORDER BY d.clave
    `, [captura.operacionId]);
    const esperado = captura.articulos.map(({ clave, cantidad }) => ({
      folio: primero.folio, cluesimb, periodo: primero.periodo, tipo_pedido: 'Ordinario',
      total_renglones: 3, total_piezas: '6', unidad_medica_id: unidadId,
      operacion_id: captura.operacionId, capturista: captura.capturista, origen: 'SOLICITUDES_V2',
      clave, cantidad, pertenece_universo: fichas.get(clave).perteneceUniverso,
      clasificacion_insumo: fichas.get(clave).tipoInsumo, cpm: fichas.get(clave).cpm,
    }));
    assert.deepEqual(rows, esperado);
    const conteo = { cabeceras: 1, detalles: 3, contextos: 1, contextos_detalle: 3 };
    assert.deepEqual(await contar(), conteo);

    // Inyecta un fallo real del CHECK de detalle después de insertar cabecera y contexto.
    const poolConFallo = { async connect() {
      const cliente = await pool.connect();
      return {
        query(sql, parametros) {
          if (sql.trimStart().startsWith('WITH entrada AS')) {
            const copia = [...parametros];
            copia[2] = copia[2].map(() => -1);
            return cliente.query(sql, copia);
          }
          return cliente.query(sql, parametros);
        },
        release: () => cliente.release(),
      };
    } };
    const capturaFallo = { ...captura, operacionId: randomUUID() };
    etapa = 'fallo de detalle y rollback';
    await assert.rejects(new Servicio(poolConFallo, flags, catalogo).registrar(capturaFallo), { code: '23514' });
    assert.deepEqual(await contar(), conteo, 'ROLLBACK_INCOMPLETO');
    console.log(JSON.stringify({ resultado: 'ENSAYO_OK', folio: primero.folio, operacionId: captura.operacionId,
      operacionRevertida: capturaFallo.operacionId, conteo }));
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  ejecutar().catch(error => {
    const codigo = /^[A-Z0-9_]+$/.test(error?.code ?? '') ? error.code : undefined;
    console.error(`Ensayo detenido en ${etapa}.`, codigo ?? '');
    process.exitCode = 1;
  });
}
