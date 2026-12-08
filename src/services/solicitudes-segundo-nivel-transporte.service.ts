import axios from 'axios';
import type { SolicitudArchivoPrimerNivel } from '../models/solicitudArchivo.model';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const TIMEOUT_MS = 15000;

export interface SolicitudSegundoNivelParaEntrega {
  readonly folio: string;
  readonly cluesimb: string;
  readonly hospital: string;
  readonly capturista?: string | null;
  readonly periodo: string;
  readonly nombreArchivo: string;
  readonly archivo: Buffer;
  readonly correos: string[];
}

type CodigoError = 'CONFIGURACION_INVALIDA' | 'SOLICITUD_INVALIDA' | 'HTTP_RECHAZADO'
  | 'TIMEOUT' | 'RESPUESTA_INCIERTA';

export class ErrorTransporteSegundoNivel extends Error {
  constructor(readonly codigo: CodigoError, mensaje: string, readonly estadoHttp?: number) {
    super(mensaje);
    this.name = 'ErrorTransporteSegundoNivel';
  }
}

export default class SolicitudesSegundoNivelTransporteService {
  constructor(private readonly http: Pick<typeof axios, 'post'> = axios) {}

  async enviar(solicitud: SolicitudSegundoNivelParaEntrega): Promise<{ entregaId: string; estadoHttp: number }> {
    const destino = process.env.AZURE_SP_WISHLIST_URL?.trim();
    if (!destino || !URL.canParse(destino) || new URL(destino).protocol !== 'https:') {
      throw new ErrorTransporteSegundoNivel('CONFIGURACION_INVALIDA',
        'Configura una URL HTTPS en AZURE_SP_WISHLIST_URL.');
    }

    const { folio, cluesimb, hospital, capturista, periodo, nombreArchivo, archivo, correos } = solicitud;
    if (!folio.trim() || !cluesimb.trim() || !hospital.trim() || !periodo.trim()
      || !/^[^/\\\x00-\x1f]+\.xlsx$/i.test(nombreArchivo)
      || !Buffer.isBuffer(archivo) || archivo.length < 4 || archivo.readUInt32LE(0) !== 0x04034b50) {
      throw new ErrorTransporteSegundoNivel('SOLICITUD_INVALIDA', 'La entrega requiere datos institucionales y un archivo XLSX.');
    }

    const entregaId = `SOLICITUDES_V2:${folio.trim()}`;
    const payload: SolicitudArchivoPrimerNivel = {
      clues: cluesimb, unidad: hospital,
      nombre: capturista?.trim() || 'No especificado', periodo, nombreArchivo,
      contenidoBase64: archivo.toString('base64'), tipoMime: XLSX_MIME, correos,
    };

    let estadoHttp: number | undefined;
    try {
      const respuesta = await this.http.post(destino, payload, {
        headers: { 'Content-Type': 'application/json' },
        timeout: TIMEOUT_MS,
        maxRedirects: 0,
        validateStatus: () => true,
      });
      estadoHttp = respuesta?.status;
    } catch (error) {
      // Axios puede adjuntar la URL y el payload a sus errores. Nunca se propagan al llamador.
      const codigo = axios.isAxiosError(error) ? error.code : undefined;
      if (codigo === 'ECONNABORTED' || codigo === 'ETIMEDOUT') {
        throw new ErrorTransporteSegundoNivel('TIMEOUT', 'Se agotó el tiempo de espera. La recepción es incierta.');
      }
      throw new ErrorTransporteSegundoNivel('RESPUESTA_INCIERTA', 'No se pudo confirmar la respuesta HTTP del receptor.');
    }

    if (typeof estadoHttp !== 'number' || !Number.isInteger(estadoHttp)) {
      throw new ErrorTransporteSegundoNivel('RESPUESTA_INCIERTA', 'La respuesta HTTP no contiene un estado válido.');
    }
    if (estadoHttp >= 200 && estadoHttp < 300) return { entregaId, estadoHttp };
    if (estadoHttp >= 400 && estadoHttp < 500 && estadoHttp !== 408) {
      throw new ErrorTransporteSegundoNivel('HTTP_RECHAZADO', 'El receptor rechazó la petición HTTP.', estadoHttp);
    }
    throw new ErrorTransporteSegundoNivel('RESPUESTA_INCIERTA', 'La respuesta HTTP no permite confirmar la recepción.',
      estadoHttp);
  }
}
