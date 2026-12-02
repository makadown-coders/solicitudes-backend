// src/routes/solicitudes-config.routes.ts
import { Router } from 'express';
import { SolicitudesController } from '../controllers/solicitudes.controller';
import { NecesidadesPrimerNivelApsController } from '../controllers/necesidades-primer-nivel-aps.controller';
import { NecesidadesPrimerNivelProgramasPreventivosController } from '../controllers/necesidades-primer-nivel-programas-preventivos.controller';
import ConcentradoPrimerNivelController from '../controllers/concentrado-primer-nivel.controller';
import AbastoProgramasNecesidadesController from '../controllers/abasto-programas-necesidades.controller';

import { analizarSurtimiento } from '../controllers/surtimiento-primer-nivel.controller';
import { concentradoSegundoNivel } from '../controllers/concentrado-segundo-nivel.controller';
import { obtenerPeriodoActual } from '../helpers/periodo-solicitud';

const r = Router();
r.get('/segundo-nivel/periodo-actual', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ periodo: obtenerPeriodoActual() });
});
r.post('/primer-nivel/surtimiento', analizarSurtimiento);
r.post('/segundo-nivel/concentrado-necesidades', concentradoSegundoNivel);
const c = new SolicitudesController();
const aps = new NecesidadesPrimerNivelApsController();
const preventivos = new NecesidadesPrimerNivelProgramasPreventivosController();
const concentradoPrimerNivel = new ConcentradoPrimerNivelController();
const abastoProgramasNecesidades = new AbastoProgramasNecesidadesController();

r.post('/primer-nivel/enviar', c.postEnviarNecesidadesPrimerNivel.bind(c));
r.post('/primer-nivel/vista-previa-excel', c.postVistaPreviaNecesidadesPrimerNivel.bind(c));
r.get('/primer-nivel/concentrado', concentradoPrimerNivel.consultar);
r.get('/primer-nivel/concentrado/export', concentradoPrimerNivel.exportar);
r.get('/primer-nivel/concentrado/matriz-distribucion', concentradoPrimerNivel.matrizDistribucion);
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
