import { instrumentarAbasto } from '../helpers/abasto-perf';
import express from 'express';
import IbOncoController from '../controllers/ib-onco.controller';

const router = express.Router();
const controller = new IbOncoController();

router.get('/actualizar', instrumentarAbasto('ib-onco', 'actualizacion'), controller.actualizarSaciaOnco.bind(controller));

export default router;
