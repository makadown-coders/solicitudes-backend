import { instrumentarAbasto } from '../helpers/abasto-perf';
import { Router } from 'express';
import CargaMasivaController from '../controllers/cargaMasiva.controller';

const router = Router();
const controller = new CargaMasivaController();

router.post('/entradas/init', instrumentarAbasto('entradas', 'inicializacion'), controller.initEntradas.bind(controller));
router.post('/entradas/batch', instrumentarAbasto('entradas', 'lote'), controller.batchEntradas.bind(controller));

router.post('/traspasos/init', instrumentarAbasto('traspasos', 'inicializacion'), controller.initTraspasos.bind(controller));
router.post('/traspasos/batch', instrumentarAbasto('traspasos', 'lote'), controller.batchTraspasos.bind(controller));

router.post('/salidas/init', instrumentarAbasto('salidas', 'inicializacion'), controller.initSalidas.bind(controller));
router.post('/salidas/batch', instrumentarAbasto('salidas', 'lote'), controller.batchSalidas.bind(controller));

router.post('/inventario-inicial/init',   controller.initInventarioInicial.bind(controller));
router.post('/inventario-inicial/batch',  controller.batchInventarioInicial.bind(controller));

export default router;
