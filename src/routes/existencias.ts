import { instrumentarAbasto } from '../helpers/abasto-perf';
import { Router } from 'express';
import ExistenciasController from '../controllers/existencias.controller';
// Si más adelante proteges con auth: import { requireAuth } from '../auth/requireAuth';

const router = Router();
const controller = new ExistenciasController();

router.post('/init', instrumentarAbasto('existencias', 'inicializacion'), controller.init.bind(controller));     // ?reset=true|false  (default true)
router.post('/batch', instrumentarAbasto('existencias', 'lote'), controller.batch.bind(controller));   // { rows: Row[] }
router.get('/by-unidad', instrumentarAbasto('inventario-unidad', 'lectura'), controller.byUnidad.bind(controller));
router.get('/has-by-unidad', controller.hasByUnidad.bind(controller));
router.get('/by-unidad-full', instrumentarAbasto('inventario-unidad-detalle', 'lectura'), controller.getByUnidadFull.bind(controller));
router.get('/almacenes-full', instrumentarAbasto('inventario-almacenes', 'lectura'), controller.getAlmacenesFull.bind(controller));
router.get('/lectura-consolidada', instrumentarAbasto('inventario-lectura-consolidada', 'lectura'), controller.lecturaConsolidada);
router.get('/snapshot-info', controller.getSnapshotInfo.bind(controller));

export default router;
