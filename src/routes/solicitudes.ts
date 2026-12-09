// src/routes/solicitudes-config.routes.ts
import { Router } from 'express';
import { instrumentarAbasto } from '../helpers/abasto-perf';
import { SolicitudesController } from '../controllers/solicitudes.controller';
import { NecesidadesPrimerNivelApsController } from '../controllers/necesidades-primer-nivel-aps.controller';
import { NecesidadesPrimerNivelProgramasPreventivosController } from '../controllers/necesidades-primer-nivel-programas-preventivos.controller';
import ConcentradoPrimerNivelController from '../controllers/concentrado-primer-nivel.controller';
import AbastoProgramasNecesidadesController from '../controllers/abasto-programas-necesidades.controller';

import { analizarSurtimiento } from '../controllers/surtimiento-primer-nivel.controller';
import ConcentradoSegundoNivelV2Controller from '../controllers/concentrado-segundo-nivel-v2.controller';
import { analizarSurtimiento2N } from '../controllers/surtimiento-segundo-nivel.controller';
import { obtenerPeriodoActual } from '../helpers/periodo-solicitud';
import { crearHistorialPrimerNivel } from '../controllers/solicitudes-primer-nivel-historial.controller';
import { pool } from '../db/pool';
import { crearRegistroSegundoNivel } from '../controllers/solicitudes-segundo-nivel.controller';
import SolicitudesSegundoNivelRegistroService from '../services/solicitudes-segundo-nivel-registro.service';
import SolicitudesSegundoNivelLecturaService from '../services/solicitudes-segundo-nivel-lectura.service';
import SolicitudesSegundoNivelOrquestacionService from '../services/solicitudes-segundo-nivel-orquestacion.service';
import SolicitudesSegundoNivelTransporteService from '../services/solicitudes-segundo-nivel-transporte.service';
import SolicitudesSegundoNivelDestinatariosService from '../services/solicitudes-segundo-nivel-destinatarios.service';
import SolicitudesSegundoNivelAnalisisService from '../services/solicitudes-segundo-nivel-analisis.service';
import { generarExcelInstitucionalSegundoNivel } from '../services/solicitudes-segundo-nivel-excel';

const r = Router();
const concentradoSegundoNivelV2 = new ConcentradoSegundoNivelV2Controller();
r.get('/segundo-nivel/concentrado', instrumentarAbasto(2, 'listado'), concentradoSegundoNivelV2.consultar);
r.get('/segundo-nivel/concentrado/export', instrumentarAbasto(2, 'exportacion'), concentradoSegundoNivelV2.exportar);
r.get('/segundo-nivel/concentrado/matriz-distribucion', instrumentarAbasto(2, 'matriz'), concentradoSegundoNivelV2.matrizDistribucion);
r.post('/segundo-nivel/surtimiento', instrumentarAbasto(2, 'conciliacion'), analizarSurtimiento2N);
r.get('/segundo-nivel/periodo-actual', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ periodo: obtenerPeriodoActual() });
});
const lecturaAnaliticaV2 = new SolicitudesSegundoNivelAnalisisService(pool);
const orquestacionV2 = new SolicitudesSegundoNivelOrquestacionService(
  new SolicitudesSegundoNivelLecturaService(pool),
  solicitud => generarExcelInstitucionalSegundoNivel(solicitud, { variante: 'ABASTO', unidadId: solicitud.unidadId, lecturaAnalitica: lecturaAnaliticaV2 }),
  new SolicitudesSegundoNivelTransporteService(),
  new SolicitudesSegundoNivelDestinatariosService(pool),
  solicitud => generarExcelInstitucionalSegundoNivel(solicitud, { variante: 'HOSPITAL' }),
);
r.post('/segundo-nivel/registrar', crearRegistroSegundoNivel(new SolicitudesSegundoNivelRegistroService(), orquestacionV2));
r.post('/primer-nivel/surtimiento', instrumentarAbasto(1, 'conciliacion'), analizarSurtimiento);
const c = new SolicitudesController();
const aps = new NecesidadesPrimerNivelApsController();
const preventivos = new NecesidadesPrimerNivelProgramasPreventivosController();
const concentradoPrimerNivel = new ConcentradoPrimerNivelController();
const abastoProgramasNecesidades = new AbastoProgramasNecesidadesController();

r.post('/primer-nivel/enviar', c.postEnviarNecesidadesPrimerNivel.bind(c));
r.post('/primer-nivel/vista-previa-excel', c.postVistaPreviaNecesidadesPrimerNivel.bind(c));
const historialPrimerNivel = crearHistorialPrimerNivel();
r.get('/primer-nivel/historial', historialPrimerNivel.listar);
r.get('/primer-nivel/historial/:id', historialPrimerNivel.detalle);
r.get('/primer-nivel/concentrado', instrumentarAbasto(1, 'listado'), concentradoPrimerNivel.consultar);
r.get('/primer-nivel/concentrado/export', instrumentarAbasto(1, 'exportacion'), concentradoPrimerNivel.exportar);
r.get('/primer-nivel/concentrado/matriz-distribucion', instrumentarAbasto(1, 'matriz'), concentradoPrimerNivel.matrizDistribucion);
r.get('/primer-nivel/abasto-programas/necesidades', abastoProgramasNecesidades.consultar);
r.get('/primer-nivel/aps/estructura', aps.getEstructura.bind(aps));
r.get('/primer-nivel/aps/medicamentos', aps.getMedicamentos.bind(aps));
r.get('/primer-nivel/aps/medicamentos/:codigo', aps.getMedicamento.bind(aps));
r.post('/primer-nivel/aps/resolver', aps.postResolver.bind(aps));
r.get('/primer-nivel/programas-preventivos', preventivos.getProgramas.bind(preventivos));
r.post('/primer-nivel/programas-preventivos/resolver', preventivos.postResolver.bind(preventivos));
r.get('/primer-nivel/programas-preventivos/:codigo', preventivos.getPrograma.bind(preventivos));

// Solo admin en PATCH idealmente (middleware auth)
// r.get('/get-bitacora', c.getBitacora.bind(c));
r.post('/bitacora', c.postCrearBitacora.bind(c));
r.get('/bitacora', c.getBitacora.bind(c));
r.get('/bitacora/:id/detalle', c.getBitacoraDetalle.bind(c));
r.get('/movimientos', c.getMovimientos.bind(c));
r.get('/movimientos/resumen', c.getMovimientosResumen.bind(c));

export default r;
