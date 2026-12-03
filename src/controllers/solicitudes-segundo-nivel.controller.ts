import type { RequestHandler } from 'express';
import SolicitudesSegundoNivelRegistroService, { ErrorRegistroV2 } from '../services/solicitudes-segundo-nivel-registro.service';
import SolicitudesSegundoNivelOrquestacionService from '../services/solicitudes-segundo-nivel-orquestacion.service';

export function crearRegistroSegundoNivel(
  registro: Pick<SolicitudesSegundoNivelRegistroService, 'registrar'>,
  orquestacion: Pick<SolicitudesSegundoNivelOrquestacionService, 'procesar'>,
): RequestHandler {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    let confirmado: Awaited<ReturnType<SolicitudesSegundoNivelRegistroService['registrar']>>;
    try {
      confirmado = await registro.registrar(req.body);
    } catch (error) {
      if (error instanceof ErrorRegistroV2) {
        res.status(error.status).json({ ok: false, code: error.code, error: error.message });
      } else {
        res.status(500).json({ ok: false, code: 'ERROR_REGISTRO_V2', error: 'No se pudo confirmar el registro.' });
      }
      return;
    }

    let posregistro: Awaited<ReturnType<SolicitudesSegundoNivelOrquestacionService['procesar']>> | undefined;
    try {
      posregistro = await orquestacion.procesar(confirmado);
    } catch {
      // El registro ya se confirmó. Un fallo posterior nunca se reporta como fallo del registro.
    }
    const copia = posregistro?.copiaHospital;
    res.status(confirmado.reutilizada ? 200 : 201).json({
      ok: true, ...confirmado, entrega: posregistro?.entrega ?? { estado: 'INCIERTA' },
      archivoHospital: copia ? {
        nombreArchivo: `Solicitud-Segundo-Nivel-${confirmado.folio}.xlsx`, contenidoBase64: copia.toString('base64'),
      } : null,
    });
  };
}
