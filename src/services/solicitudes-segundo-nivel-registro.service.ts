import { createHash } from 'node:crypto';
import { pool } from '../db/pool';
import { obtenerPeriodoActual } from '../helpers/periodo-solicitud';
import FeatureFlagsService from './featureFlags.service';
import UniversosAbastoService from './universos-abasto.service';

const ORIGEN = 'SOLICITUDES_V2' as const;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export class ErrorRegistroV2 extends Error {
  constructor(readonly status: number, readonly code: string, mensaje: string) { super(mensaje); }
}

function normalizar(input: unknown) {
  if (!input || typeof input !== 'object') throw new ErrorRegistroV2(400, 'CAPTURA_INVALIDA', 'Captura inválida.');
  const { operacionId, unidadId, cluesimb, capturista, articulos } = input as Record<string, unknown>;
  const clues = typeof cluesimb === 'string' ? cluesimb.trim().toUpperCase() : '';
  if (typeof operacionId !== 'string' || !UUID.test(operacionId)
    || typeof unidadId !== 'number' || !Number.isInteger(unidadId) || unidadId < 1 || unidadId > 2147483647
    || !/^[A-Z]{5}[0-9]{6}$/.test(clues)
    || (capturista != null && (typeof capturista !== 'string' || capturista.trim().length > 255))
    || !Array.isArray(articulos)) {
    throw new ErrorRegistroV2(400, 'CAPTURA_INVALIDA', 'Revisa la operación, la identificación y los artículos.');
  }
  const positivos = new Map<string, number>();
  for (const item of articulos) {
    const clave = typeof item?.clave === 'string' ? item.clave.trim().toUpperCase() : '';
    const cantidad: unknown = item?.cantidad;
    if (!/^[0-9]+(?:\.[0-9]+)*$/.test(clave) || clave.length > 50
      || typeof cantidad !== 'number' || !Number.isInteger(cantidad) || cantidad < 1 || cantidad > 99999) {
      throw new ErrorRegistroV2(400, 'ARTICULO_INVALIDO', 'Una clave o cantidad tiene un formato inválido.');
    }
    if (positivos.has(clave)) throw new ErrorRegistroV2(400, 'CLAVE_DUPLICADA', `Clave duplicada: ${clave}.`);
    if (/^080[.][0-9]{3}[.][0-9]{4}[.]00$|^080[0-9]{7}00$/.test(clave)) {
      throw new ErrorRegistroV2(400, 'CLAVE_INVALIDA', `La clave ${clave} tiene un sufijo .00 inválido.`);
    }
    positivos.set(clave, cantidad);
  }
  if (!positivos.size) throw new ErrorRegistroV2(400, 'CAPTURA_VACIA', 'Captura al menos una cantidad positiva.');
  return {
    version: 1, origen: ORIGEN, operacionId: operacionId.toLowerCase(), unidadId, cluesimb: clues,
    capturista: typeof capturista === 'string' ? capturista.trim() || null : null,
    articulos: [...positivos].sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1),
  };
}

interface RegistroGuardado {
  folio: string;
  periodo: string;
  totalRenglones: number;
  totalPiezas: string;
  hash: string;
}

export default class SolicitudesSegundoNivelRegistroService {
  constructor(
    private readonly db = pool,
    private readonly flags = new FeatureFlagsService(),
    private readonly catalogo = new UniversosAbastoService(),
    private readonly obtenerPeriodo = obtenerPeriodoActual,
  ) {}

  async registrar(input: unknown) {
    const captura = normalizar(input);
    const { operacionId, unidadId, cluesimb, capturista, articulos } = captura;
    const salt = process.env.SOLICITUDES_HASH_SALT;
    if (!salt) throw new Error('Falta la configuración institucional del hash de solicitudes.');
    const hash = createHash('sha256').update(`${JSON.stringify(captura)}|${salt}`, 'utf8').digest('hex');
    const cliente = await this.db.connect();
    const respuesta = (registro: RegistroGuardado, reutilizada: boolean) => ({
      folio: registro.folio, operacionId, estado: 'REGISTRADA' as const, origen: ORIGEN,
      unidadId, cluesimb, periodo: registro.periodo, tipoPedido: 'Ordinario' as const,
      totalRenglones: registro.totalRenglones, totalPiezas: Number(registro.totalPiezas), reutilizada,
    });
    const buscarOperacion = async () => {
      const { rows: [previo] } = await cliente.query<RegistroGuardado>(`
        SELECT b.id::text AS folio, b.periodo_texto AS periodo, b.payload_hash AS hash,
               b.total_renglones AS "totalRenglones", b.total_piezas::text AS "totalPiezas"
        FROM public.solicitud_segundo_nivel_contexto v
        JOIN public.solicitud_bitacora b ON b.id = v.solicitud_id
        WHERE v.operacion_id = $1::uuid
      `, [operacionId]);
      if (previo && previo.hash !== hash) {
        throw new ErrorRegistroV2(409, 'OPERACION_EN_CONFLICTO', 'La operación ya se registró con otro contenido.');
      }
      return previo;
    };
    try {
      await cliente.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      // Serializa el mismo UUID incluso entre procesos. La restricción UNIQUE sigue siendo la garantía persistente.
      await cliente.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [operacionId]);
      const { rows: unidades } = await cliente.query<{ id: number }>(`
        SELECT u.id FROM public.unidad_medica u
        WHERE UPPER(TRIM(u.cluesimb)) = $1
        FOR SHARE OF u
      `, [cluesimb]);
      if (unidades.length !== 1 || unidades[0].id !== unidadId) {
        throw new ErrorRegistroV2(403, 'UNIDAD_NO_AUTORIZADA', 'El ID y la CLUES no identifican a la misma unidad.');
      }
      // La evaluación comprueba unidad activa, Segundo Nivel, universo y cierre global.
      if (!await this.flags.recepcionSolicitudesV2Habilitada(cluesimb, cliente)) {
        throw new ErrorRegistroV2(409, 'RECEPCION_CERRADA', 'La recepción de Solicitudes V2 está cerrada para esta unidad.');
      }
      const previo = await buscarOperacion();
      if (previo) {
        await cliente.query('COMMIT');
        return respuesta(previo, true);
      }

      const renglones = new Map<string, {
        cantidad: number; tipo: string | null; pertenece: boolean; cpm: string | null;
      }>();
      for (const [clave, cantidad] of articulos) {
        const ficha = await this.catalogo.resolverFichaV2(unidadId, clave, cliente);
        if (ficha.estado !== 'IDENTIFICADA' || (ficha.perteneceUniverso && !ficha.universoActivo)) {
          throw new ErrorRegistroV2(422, 'CLAVE_POR_REVISAR', `Clave por revisar: ${clave}.`);
        }
        if (renglones.has(ficha.clave)) {
          throw new ErrorRegistroV2(400, 'CLAVE_DUPLICADA', `Clave canónica duplicada: ${ficha.clave}.`);
        }
        renglones.set(ficha.clave, {
          cantidad, tipo: ficha.tipoInsumo, pertenece: ficha.perteneceUniverso, cpm: ficha.cpm,
        });
      }
      const periodo = this.obtenerPeriodo();
      const valores = [...renglones.values()];
      const tipos = [...new Set(valores.flatMap(r => r.tipo ? [r.tipo] : []))].sort();
      const totalPiezas = valores.reduce((total, renglon) => total + renglon.cantidad, 0);
      await cliente.query('SAVEPOINT alta_v2');
      const { rows: [registro] } = await cliente.query<RegistroGuardado>(`
        INSERT INTO public.solicitud_bitacora
          (cluesimb, periodo_texto, tipo_pedido, tipos_insumo, total_renglones, total_piezas, payload_hash)
        VALUES ($1, $2, 'Ordinario', $3::text[], $4, $5, $6)
        ON CONFLICT (cluesimb, created_day, payload_hash) DO NOTHING
        RETURNING id::text AS folio, periodo_texto AS periodo, payload_hash AS hash,
                  total_renglones AS "totalRenglones", total_piezas::text AS "totalPiezas"
      `, [cluesimb, periodo, tipos, renglones.size, totalPiezas, hash]);
      const contexto = registro && await cliente.query(`
        INSERT INTO public.solicitud_segundo_nivel_contexto
          (solicitud_id, unidad_medica_id, operacion_id, capturista, origen)
        VALUES ($1::uuid, $2, $3::uuid, $4, 'SOLICITUDES_V2')
        ON CONFLICT (operacion_id) DO NOTHING
      `, [registro.folio, unidadId, operacionId, capturista]);
      if (!registro || !contexto?.rowCount) {
        // Quita la cabecera tentativa si la operación la ganó otro escritor.
        await cliente.query('ROLLBACK TO SAVEPOINT alta_v2');
        const ganador = await buscarOperacion();
        if (!ganador) {
          throw new ErrorRegistroV2(409, 'COLISION_BITACORA', 'El registro coincide con otra entrada de bitácora.');
        }
        await cliente.query('COMMIT');
        return respuesta(ganador, true);
      }
      const detalle = await cliente.query(`
        WITH entrada AS (
          SELECT * FROM unnest($2::text[], $3::integer[], $4::text[], $5::boolean[], $6::numeric[])
            AS t(clave, cantidad, tipo, pertenece, cpm)
        ), insertados AS (
          INSERT INTO public.solicitud_bitacora_detalle (solicitud_id, clave, cantidad)
          SELECT $1::uuid, clave, cantidad FROM entrada
          RETURNING id, clave
        )
        INSERT INTO public.solicitud_segundo_nivel_detalle_contexto
          (detalle_id, clasificacion_insumo, pertenece_universo, cpm_al_registro)
        SELECT d.id, e.tipo, e.pertenece, e.cpm FROM insertados d JOIN entrada e USING (clave)
      `, [registro.folio, [...renglones.keys()], valores.map(r => r.cantidad), valores.map(r => r.tipo),
        valores.map(r => r.pertenece), valores.map(r => r.cpm)]);
      if (detalle.rowCount !== renglones.size) throw new Error('No se registró todo el contexto del detalle V2.');
      await cliente.query('COMMIT');
      return respuesta(registro, false);
    } catch (error) {
      await cliente.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      cliente.release();
    }
  }
}
