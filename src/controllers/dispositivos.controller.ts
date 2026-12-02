import { Request, Response } from 'express';
import DispositivosService from '../services/dispositivos.service';
import { actorAsignacion } from './asignacion-actor';
import { ConflictoAsignacion } from '../services/asignacion-transaccion';
import { EdicionTecnicaDesactualizada, EdicionTecnicaInvalida } from '../services/dispositivo-tecnico';
import { NicInvalida, RevisionNicsDesactualizada } from '../services/dispositivo-nic';

export default class DispositivosController {
  private svc = new DispositivosService();

  list = async (req: Request, res: Response): Promise<void> => {
    try {
      const pageSize = Math.min(Number(req.query.pageSize ?? 20), 100);
      const page = Math.max(Number(req.query.page ?? 1), 1);
      const unidad_medica_id = req.query.unidad_medica_id ? Number(req.query.unidad_medica_id) : null;
      const tipo_dispositivo_id = req.query.tipo_dispositivo_id ? Number(req.query.tipo_dispositivo_id) : null;
      const estado_dispositivo_id = req.query.estado_dispositivo_id ? Number(req.query.estado_dispositivo_id) : null;
      const q = req.query.q ? String(req.query.q) : null;

      const out = await this.svc.listPaged({
        unidad_medica_id, tipo_dispositivo_id, estado_dispositivo_id, q, page, pageSize
      });

      res.json(out);
    } catch (e) {
      console.error(e);
      res.status(500).json({ message: 'Error al listar dispositivos' });
    }
  };

  create = async (req: Request, res: Response): Promise<void> => {
    try {
      res.status(201).json(await this.svc.create(req.body, actorAsignacion(req.user)));
    } catch (e: any) {
      res.status(400).json({ error: e?.message || 'Error al crear dispositivo' });
    }
  };

  byId = async (req: Request, res: Response): Promise<void> => {
    try {
      const out = await this.svc.byId(Number(req.params.id));
      if (!out) {
        res.sendStatus(404);
        return;
      }
      res.json(out);
    } catch {
      res.status(500).json({ message: 'Error al obtener dispositivo' });
    }
  };

  updateBasic = async (req: Request, res: Response): Promise<void> => {
    try {
      const id = Number(req.params.id);
      const { ip, conexion, observaciones, serial, marca, modelo, nics, clear_fields, expected_values, expected_nics_revision } = req.body || {};
      const out = await this.svc.updateBasic({
        id,
        ip: ip ?? null,
        conexion: conexion ?? null,
        observaciones: observaciones ?? null,
        serial: serial ?? null,
        marca: marca ?? null,
        modelo: modelo ?? null,
        nics,
        expected_nics_revision,
        clear_fields,
        expected_values,
      });
      res.json({ ok: true, id: out.id });
    } catch (e: any) {
      if (e instanceof EdicionTecnicaDesactualizada) {
        res.status(409).json({ ok: false, error: e.message, codigo: 'DATOS_TECNICOS_DESACTUALIZADOS', campos: e.campos });
        return;
      }
      if (e instanceof RevisionNicsDesactualizada) {
        res.status(409).json({ ok: false, error: e.message, codigo: 'NICS_DESACTUALIZADAS' });
        return;
      }
      if (e instanceof EdicionTecnicaInvalida || e instanceof NicInvalida) {
        res.status(400).json({ ok: false, error: e.message });
        return;
      }
      const msg = String(e?.message || '');
      if (e?.code === '23505' &&
          (e.constraint === 'dispositivo_nic_mac_norm_uniq' || e.constraint === 'dispositivo_nic_uq_per_device')) {
        res.status(409).json({ ok: false, error: 'La MAC ya está registrada.', codigo: 'MAC_DUPLICADA' });
        return;
      }
      res.status(500).json({ ok: false, error: msg || 'Error al actualizar dispositivo' });
    }
  };

  cambiarAsignacion = async (req: Request, res: Response): Promise<void> => {
    try {
      const id = Number(req.params.id);
      const {
        unidad_medica_id,
        persona_id,
        lugar_especifico,
        estado_dispositivo_id,
        fecha_asignacion,
        asignacion_vigente_esperada_id
      } = req.body || {};

      if (!unidad_medica_id) {
        res.status(400).json({ ok: false, error: 'unidad_medica_id requerido' });
        return;
      }
      if (!persona_id && !lugar_especifico) {
        res.status(400).json({ ok: false, error: 'persona_id o lugar_especifico requerido' });
        return;
      }
      if (asignacion_vigente_esperada_id != null &&
          (!Number.isSafeInteger(asignacion_vigente_esperada_id) || asignacion_vigente_esperada_id <= 0)) {
        res.status(400).json({ ok: false, error: 'Identificador de asignación esperada inválido.' });
        return;
      }
      const out = await this.svc.changeAssignment({
        dispositivo_id: id,
        unidad_medica_id: unidad_medica_id ?? null,
        persona_id: persona_id ?? null,
        lugar_especifico: lugar_especifico ?? null,
        estado_dispositivo_id: estado_dispositivo_id ?? null,
        fecha_asignacion: fecha_asignacion ?? null,
        asignacion_vigente_esperada_id
      }, actorAsignacion(req.user));
      res.json({ ok: true, asignacion_id: out.id });
    } catch (e: any) {
      if (e instanceof ConflictoAsignacion) {
        res.status(409).json({ ok: false, error: e.message, codigo: e.codigo });
        return;
      }
      res.status(500).json({ ok: false, error: e.message });
    }
  };

  agregarMonitor = async (req: Request, res: Response): Promise<void> => {
    try {
      const dispositivo_id = Number(req.params.id);
      const { serial, marca, modelo, es_principal } = req.body || {};
      const out = await this.svc.addMonitor({ dispositivo_id, serial: serial ?? null, marca: marca ?? null, modelo: modelo ?? null, es_principal: !!es_principal });
      res.json({ ok: true, id: out.id });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e.message });
    }
  };

  actualizarMonitor = async (req: Request, res: Response): Promise<void> => {
    try {
      const dispositivo_id = Number(req.params.id);
      const monitor_id = Number(req.params.monitorId);
      const { serial, marca, modelo, es_principal } = req.body || {};
      const out = await this.svc.updateMonitor({ id: monitor_id, dispositivo_id, serial: serial ?? null, marca: marca ?? null, modelo: modelo ?? null, es_principal: !!es_principal });
      res.json({ ok: true, id: out.id });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e.message });
    }
  };

  agregarPeriferico = async (req: Request, res: Response): Promise<void> => {
    try {
      const dispositivo_id = Number(req.params.id);
      const { tipo_id, serial, marca, modelo } = req.body || {};
      if (!tipo_id) {
        res.status(400).json({ ok: false, error: 'tipo requerido' });
        return;
      }
      const out = await this.svc.addPeriferico({
        dispositivo_id,
        tipo_id: Number(tipo_id),
        serial: serial ?? null,
        marca: marca ?? null,
        modelo: modelo ?? null
      });
      res.json({ ok: true, id: out.id });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e.message });
    }
  };

  actualizarPeriferico = async (req: Request, res: Response): Promise<void> => {
    try {
      const dispositivo_id = Number(req.params.id);
      const periferico_id = Number(req.params.perifericoId);
      const { tipo_id, serial, marca, modelo } = req.body || {};
      const out = await this.svc.updatePeriferico({
        id: periferico_id,
        dispositivo_id,
        tipo_id: (tipo_id === undefined ? undefined : Number(tipo_id)),
        serial: serial ?? null,
        marca: marca ?? null,
        modelo: modelo ?? null
      });
      res.json({ ok: true, id: out.id });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e.message });
    }
  };

  eliminarMonitor = async (req: Request, res: Response): Promise<void> => {
    try {
      const dispositivo_id = Number(req.params.id);
      const monitor_id = Number(req.params.monitorId);
      await this.svc.deleteMonitor(dispositivo_id, monitor_id);
      res.json({ ok: true });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e.message || 'No se pudo eliminar el monitor' });
    }
  };

  eliminarPeriferico = async (req: Request, res: Response): Promise<void> => {
    try {
      const dispositivo_id = Number(req.params.id);
      const periferico_id = Number(req.params.perifericoId);
      await this.svc.deletePeriferico(dispositivo_id, periferico_id);
      res.json({ ok: true });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e.message || 'No se pudo eliminar el periférico' });
    }
  };
}
