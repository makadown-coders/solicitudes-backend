import type SolicitudesSegundoNivelLecturaService from './solicitudes-segundo-nivel-lectura.service';
import type { SolicitudSegundoNivelRecuperada } from './solicitudes-segundo-nivel-lectura.service';
import type SolicitudesSegundoNivelRegistroService from './solicitudes-segundo-nivel-registro.service';
import type SolicitudesSegundoNivelTransporteService from './solicitudes-segundo-nivel-transporte.service';
import type SolicitudesSegundoNivelDestinatariosService from './solicitudes-segundo-nivel-destinatarios.service';

type RegistroConfirmado = Awaited<ReturnType<SolicitudesSegundoNivelRegistroService['registrar']>>;

type ResultadoEntrega =
  | { estado: 'OMITIDA_REGISTRO_REUTILIZADO' }
  | { estado: 'ERROR_LECTURA' | 'DATOS_INCONSISTENTES' | 'ERROR_EXCEL' | 'ERROR_CONFIGURACION_DESTINATARIOS' }
  | { estado: 'ACEPTADA_HTTP'; entregaId: string; estadoHttp: number }
  | { estado: 'RECHAZADA_HTTP' | 'TIMEOUT' | 'INCIERTA' | 'DESTINO_NO_CONFIGURADO' | 'ERROR_PREPARACION_TRANSPORTE'; estadoHttp?: number };

export default class SolicitudesSegundoNivelOrquestacionService {
  constructor(
    private readonly lectura: Pick<SolicitudesSegundoNivelLecturaService, 'recuperar'>,
    private readonly generarExcel: (solicitud: SolicitudSegundoNivelRecuperada) => Promise<Buffer>,
    private readonly transporte: Pick<SolicitudesSegundoNivelTransporteService, 'enviar'>,
    private readonly destinatarios: Pick<SolicitudesSegundoNivelDestinatariosService, 'obtenerCorreosDestinatarios'>,
    private readonly generarCopiaHospital?: (solicitud: SolicitudSegundoNivelRecuperada) => Promise<Buffer>,
  ) {}

  async procesar(registro: RegistroConfirmado) {
    let copiaHospital: Buffer | undefined;
    const resultado = (entrega: ResultadoEntrega) => ({ registro, entrega, ...(copiaHospital ? { copiaHospital } : {}) });
    const { folio, periodo, cluesimb, unidadId, operacionId, totalRenglones, totalPiezas } = registro;
    if (registro.reutilizada && !this.generarCopiaHospital) return resultado({ estado: 'OMITIDA_REGISTRO_REUTILIZADO' });

    let solicitud: Awaited<ReturnType<SolicitudesSegundoNivelLecturaService['recuperar']>>;
    try {
      solicitud = await this.lectura.recuperar(folio);
    } catch {
      return resultado({ estado: 'ERROR_LECTURA' });
    }
    if (!solicitud) return resultado({ estado: 'ERROR_LECTURA' });
    const { articulos } = solicitud;
    if (solicitud.folio !== folio || solicitud.periodo !== periodo || !periodo?.trim()
      || solicitud.cluesimb !== cluesimb || solicitud.unidadId !== unidadId || solicitud.operacionId !== operacionId
      || !solicitud.hospital?.trim() || articulos.length !== totalRenglones || !articulos.length
      || articulos.some(({ clave, cantidad }) => !clave || !Number.isSafeInteger(cantidad) || cantidad < 1)
      || new Set(articulos.map(({ clave }) => clave)).size !== totalRenglones
      || articulos.reduce((suma, { cantidad }) => suma + cantidad, 0) !== totalPiezas) {
      return resultado({ estado: 'DATOS_INCONSISTENTES' });
    }

    if (this.generarCopiaHospital) {
      try {
        copiaHospital = await this.generarCopiaHospital(solicitud);
      } catch {
        // La copia del hospital y la entrega de Abasto tienen resultados independientes.
      }
    }
    if (registro.reutilizada) return resultado({ estado: 'OMITIDA_REGISTRO_REUTILIZADO' });

    let archivo: Buffer;
    try {
      archivo = await this.generarExcel(solicitud);
    } catch {
      return resultado({ estado: 'ERROR_EXCEL' });
    }

    let correos: string[];
    try {
      correos = await this.destinatarios.obtenerCorreosDestinatarios();
    } catch {
      return resultado({ estado: 'ERROR_CONFIGURACION_DESTINATARIOS' });
    }

    try {
      const { entregaId, estadoHttp } = await this.transporte.enviar({
        folio, cluesimb, periodo, hospital: solicitud.hospital, capturista: solicitud.capturista,
        archivo, nombreArchivo: `Solicitud-Segundo-Nivel-${folio}.xlsx`, correos,
      });
      return resultado({ estado: 'ACEPTADA_HTTP', entregaId, estadoHttp });
    } catch (error) {
      const fallo = error as { codigo?: string; estadoHttp?: number } | null;
      switch (fallo?.codigo) {
        case 'HTTP_RECHAZADO': return resultado({ estado: 'RECHAZADA_HTTP', estadoHttp: fallo.estadoHttp });
        case 'TIMEOUT': return resultado({ estado: 'TIMEOUT' });
        case 'CONFIGURACION_INVALIDA': return resultado({ estado: 'DESTINO_NO_CONFIGURADO' });
        case 'SOLICITUD_INVALIDA': return resultado({ estado: 'ERROR_PREPARACION_TRANSPORTE' });
        default: return resultado({ estado: 'INCIERTA', estadoHttp: fallo?.estadoHttp });
      }
    }
  }
}
