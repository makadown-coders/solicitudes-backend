import { Request, Response } from 'express';
import ExistenciasService from '../services/existencias.service';

// Mismo conjunto que Existencias y hospitalesData en el frontend.
const HOSPITALES_LECTURA = new Set([
    'BCIMB000010', 'BCIMB000355', 'BCIMB000676', 'BCIMB000734', 'BCIMB001352',
    'BCIMB001422', 'BCIMB001702', 'BCIMB001726', 'BCIMB001796', 'BCIMB000623',
]);

export default class ExistenciasController {
    private svc = new ExistenciasService();

    lecturaConsolidada = async (req: Request, res: Response): Promise<void> => {
        const { hospitales, incluirAlmacenes } = req.query;
        if ((incluirAlmacenes !== 'true' && incluirAlmacenes !== 'false')
            || (hospitales !== undefined && typeof hospitales !== 'string')) {
            res.status(400).json({ error: 'parametros_lectura_consolidada_invalidos' });
            return;
        }

        const claves = typeof hospitales === 'string' ? hospitales.split(',').map(clues => clues.trim().toUpperCase()) : [];
        if (claves.length > HOSPITALES_LECTURA.size
            || new Set(claves).size !== claves.length
            || claves.some(clues => !HOSPITALES_LECTURA.has(clues))) {
            res.status(400).json({ error: 'hospitales_lectura_consolidada_invalidos' });
            return;
        }

        try {
            const resultado = await this.svc.lecturaConsolidada(claves, incluirAlmacenes === 'true');
            if (!res.destroyed) res.json(resultado);
        } catch {
            if (!res.destroyed) res.status(500).json({ error: 'lectura_consolidada_failed' });
        }
    };

    getSnapshotInfo = async (_req: Request, res: Response): Promise<void> => {
        try {
            const snapshot = await this.svc.getSnapshotInfo();
            res.json(snapshot);
        } catch (e: any) {
            res.status(500).json({ error: 'snapshot_info_failed', detail: e?.message });
        }
    };

    init = async (req: Request, res: Response): Promise<void> => {
        try {
            const reset = String(req.query.reset ?? 'true') === 'true';
            const out = await this.svc.init(reset);
            res.json(out);
        } catch (e: any) {
            res.status(500).json({ error: 'init_failed', detail: e?.message });
        }
    };

    batch = async (req: Request, res: Response): Promise<void> => {
        try {
            const rows = req.body?.rows ?? [];
            const out = await this.svc.batch(rows);
            res.json(out);
        } catch (e: any) {
            console.error('Error al insertar batch de existencias');
            console.error(e);
            res.status(500).json({ error: 'batch_failed', detail: e?.message });
        }
    };

    /** NUEVO: GET /api/existencias-temp/by-unidad?cluesimb=... */
    byUnidad = async (req: Request, res: Response): Promise<void> => {
        try {
            const cluesimb = String(req.query.cluesimb || '').trim().toUpperCase();
            if (!cluesimb) {
                res.status(400).json({ error: 'missing_cluesimb' });
                return;
            }

            const rows = await this.svc.getByUnidad(cluesimb);
            res.json({ rows });
        } catch (e: any) {
            res.status(500).json({ error: 'by_unidad_failed', detail: e?.message });
        }
    };

    /** Opcional: saber si hay staging para la unidad */
    hasByUnidad = async (req: Request, res: Response): Promise<void> => {
        try {
            const cluesimb = String(req.query.cluesimb || '').trim().toUpperCase();
            if (!cluesimb) {
                res.status(400).json({ error: 'missing_cluesimb' });
                return;
            }

            const ok = await this.svc.hasForUnidad(cluesimb);
            res.json({ has: ok });
        } catch (e: any) {
            res.status(500).json({ error: 'has_by_unidad_failed', detail: e?.message });
        }
    };

    /** NUEVO: GET /api/existencias-temp/by-unidad-full?cluesimb=... */
    getByUnidadFull = async (req: Request, res: Response): Promise<void> => {
        try {
            const cluesimb = String(req.query.cluesimb || '').trim().toUpperCase();
            if (!cluesimb) {
                res.status(400).json({ error: 'missing_cluesimb' });
                return;
            }

            const rows = await this.svc.getByUnidadFull(cluesimb);
            res.json({ rows });
        } catch (e: any) {
            res.status(500).json({ error: 'get_by_unidad_full_failed', detail: e?.message });
        }
    };

    /** NUEVO: GET /api/existencias-temp/almacenes-full */
    getAlmacenesFull = async (req: Request, res: Response): Promise<void> => {
        try {
            // no necesita parametros 
            const rows = await this.svc.getAlmacenesFull();
            res.json({ rows });
        } catch (e: any) {
            res.status(500).json({ error: 'almacenes_full_failed', detail: e?.message });
        }
    };
}
