import type { Response } from 'express';
import type { RhAuthenticatedRequest } from '../auth/requireRhAccess';
import RhService, { RhHttpError } from '../services/rh.service';
import { RhOrgOcupacionService } from '../services/rh-org-ocupacion.service';
import { RhVacacionesFirmantesService } from '../services/rh-vacaciones-firmantes.service';
import { RhSupervisionDirectaService, RhSupervisionError } from '../services/rh-supervision-directa.service';

function isInvalidNonStringQuery(val: unknown): boolean {
  return val !== undefined && val !== null && typeof val !== 'string';
}

function extractSingleStringQuery(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string') return val;
  return null;
}

function parseUnidadIdParam(rawParam: unknown): number | null {
  if (typeof rawParam !== 'string' || !/^\d+$/.test(rawParam.trim())) {
    return null;
  }
  const parsed = Number(rawParam.trim());
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

function parsePaginationAndSearchQuery(
  query: Record<string, unknown>
): { ok: boolean; q?: string | null; page?: number; pageSize?: number; error?: string } {
  if (
    isInvalidNonStringQuery(query.q) ||
    isInvalidNonStringQuery(query.page) ||
    isInvalidNonStringQuery(query.pageSize)
  ) {
    return { ok: false, error: 'Parámetros de consulta inválidos' };
  }

  const rawPage = extractSingleStringQuery(query.page);
  const rawPageSize = extractSingleStringQuery(query.pageSize);

  let page = 1;
  if (rawPage !== null && rawPage.trim() !== '') {
    const parsedPage = Number(rawPage);
    if (!Number.isInteger(parsedPage) || parsedPage < 1) {
      return { ok: false, error: 'Parámetro page inválido' };
    }
    page = parsedPage;
  }

  let pageSize = 20;
  if (rawPageSize !== null && rawPageSize.trim() !== '') {
    const parsedPageSize = Number(rawPageSize);
    if (!Number.isInteger(parsedPageSize) || parsedPageSize < 1) {
      return { ok: false, error: 'Parámetro pageSize inválido' };
    }
    pageSize = Math.min(parsedPageSize, 100);
  }

  const q = extractSingleStringQuery(query.q)?.trim() || null;
  if (q && q.length > 200) {
    return { ok: false, error: 'Parámetro q excede la longitud permitida' };
  }

  return { ok: true, q, page, pageSize };
}

const ALLOWED_CREATE_ADSCRIPCION_KEYS: ReadonlySet<string> = new Set([
  'persona_id',
  'matricula',
  'puesto',
  'turno',
  'jornada',
  'horario',
  'vigente_desde',
  'vigente_hasta',
]);

const ALLOWED_UPDATE_ADSCRIPCION_KEYS: ReadonlySet<string> = new Set([
  'matricula',
  'puesto',
  'turno',
  'jornada',
  'horario',
  'vigente_desde',
  'vigente_hasta',
  'activo',
  'observaciones',
]);

const ALLOWED_UPDATE_IDENTIFICACION_KEYS: ReadonlySet<string> = new Set([
  'nombres',
  'apellidos',
  'nombre_completo',
  'rfc',
  'curp',
]);

const ALLOWED_CREATE_PERSONA_KEYS: ReadonlySet<string> = new Set([
  'nombres',
  'apellidos',
  'rfc',
  'curp',
  'cargo',
  'correo_principal',
  'unidad_medica_id',
  'fecha_ingreso',
]);

const ALLOWED_UPDATE_PERSONA_ESTADO_KEYS: ReadonlySet<string> = new Set(['activo']);

const ALLOWED_LIST_PERSONAS_QUERY_KEYS: ReadonlySet<string> = new Set([
  'q',
  'page',
  'pageSize',
  'estado',
  'unidadId',
]);

const ALLOWED_UPDATE_PERSONA_GENERAL_KEYS: ReadonlySet<string> = new Set([
  'nombres',
  'apellidos',
  'cargo',
  'correo_principal',
  'unidad_medica_id',
  'curp',
  'rfc',
  'fecha_ingreso',
]);

const ALLOWED_CREATE_COMISION_KEYS: ReadonlySet<string> = new Set([
  'adscripcion_origen_id',
  'unidad_destino_id',
  'area_destino_texto',
  'fecha_inicio',
  'fecha_fin',
  'motivo',
  'oficio_referencia',
  'observaciones',
]);

const ALLOWED_CONCLUIR_COMISION_KEYS: ReadonlySet<string> = new Set([
  'fecha_fin',
  'observaciones',
]);

const ALLOWED_LIST_COMISIONES_QUERY_KEYS: ReadonlySet<string> = new Set([
  'estado',
  'page',
  'pageSize',
]);

const ALLOWED_LIST_VACACIONES_QUERY_KEYS: ReadonlySet<string> = new Set([
  'anio_ciclo',
  'estado',
  'page',
  'pageSize',
]);

const ALLOWED_CREATE_VACACION_KEYS: ReadonlySet<string> = new Set([
  'adscripcion_id',
  'anio_ciclo',
  'periodo_referencia',
  'periodo_id',
  'fechas',
  'es_excepcion_fuera_periodo',
  'justificacion_excepcion',
  'fecha_inicio',
  'fecha_fin',
  'dias_registrados',
  'documento_referencia',
  'observaciones',
]);

const ALLOWED_UPSERT_VACACION_BOLSA_KEYS: ReadonlySet<string> = new Set([
  'dias_asignados',
  'estado_asignacion',
  'justificacion_ajuste',
  'calendario_laboral_codigo',
]);

const ALLOWED_ANULAR_VACACION_KEYS: ReadonlySet<string> = new Set([
  'motivo_anulacion',
]);

const ALLOWED_LIST_ADSCRIPCIONES_PERSONA_QUERY_KEYS: ReadonlySet<string> = new Set([
  'estado',
  'page',
  'pageSize',
]);

const ALLOWED_LOTE_ADSCRIPCIONES_ROOT_KEYS: ReadonlySet<string> = new Set([
  'defaults',
  'items',
]);

export default class RhController {
  private readonly service = new RhService();

  async miContexto(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const queryKeys = Object.keys((req.query ?? {}) as Record<string, unknown>);
    if (queryKeys.length > 0) {
      res.status(400).json({
        error: `Parámetro de consulta no permitido en mi-contexto: ${queryKeys[0]}`,
      });
      return;
    }

    try {
      const result = await this.service.getMiContextoEmpleado(req.user.sub.trim());
      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/mi-contexto');
      res.status(500).json({ error: 'Error interno al consultar el contexto del empleado' });
    }
  }

  async unidadesAutorizadas(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    try {
      const result = await this.service.getUnidadesAutorizadas(req.rhAccess);
      res.status(200).json(result);
    } catch (err) {
      console.error('Error en GET /api/rh/unidades-autorizadas:', err);
      res.status(500).json({ error: 'Error interno al consultar unidades autorizadas de RH' });
    }
  }

  async personalPorUnidad(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    const unidadId = parseUnidadIdParam(req.params?.unidadId);
    if (unidadId === null) {
      res.status(400).json({ error: 'Identificador de unidad de trabajo inválido' });
      return;
    }

    const parsedQuery = parsePaginationAndSearchQuery((req.query ?? {}) as Record<string, unknown>);
    if (!parsedQuery.ok) {
      res.status(400).json({ error: parsedQuery.error });
      return;
    }

    let situacion: 'ACTIVOS' | 'BAJAS' | 'TODOS' | null = null;
    const rawSit = (req.query as Record<string, unknown> | undefined)?.situacion;
    if (rawSit !== undefined && rawSit !== null && rawSit !== '') {
      const normSit = typeof rawSit === 'string' ? rawSit.trim().toUpperCase() : '';
      if (normSit !== 'ACTIVOS' && normSit !== 'BAJAS' && normSit !== 'TODOS') {
        res.status(400).json({ error: 'Parámetro "situacion" inválido (ACTIVOS, BAJAS o TODOS)' });
        return;
      }
      situacion = normSit;
    }

    try {
      const result = await this.service.listPersonalPorUnidad(req.rhAccess, unidadId, {
        q: parsedQuery.q,
        page: parsedQuery.page,
        pageSize: parsedQuery.pageSize,
        situacion,
      });
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/unidades/:unidadId/personal:', err);
      res.status(500).json({ error: 'Error interno al consultar el padrón laboral de la unidad' });
    }
  }

  async personasCandidatasPorUnidad(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    const unidadId = parseUnidadIdParam(req.params?.unidadId);
    if (unidadId === null) {
      res.status(400).json({ error: 'Identificador de unidad de trabajo inválido' });
      return;
    }

    const parsedQuery = parsePaginationAndSearchQuery((req.query ?? {}) as Record<string, unknown>);
    if (!parsedQuery.ok) {
      res.status(400).json({ error: parsedQuery.error });
      return;
    }

    try {
      const result = await this.service.listPersonasCandidatasPorUnidad(req.rhAccess, unidadId, {
        q: parsedQuery.q,
        page: parsedQuery.page,
        pageSize: parsedQuery.pageSize,
      });
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/unidades/:unidadId/personas-candidatas:', err);
      res.status(500).json({ error: 'Error interno al consultar personas candidatas para la unidad' });
    }
  }

  async createAdscripcionPorUnidad(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS') {
      res.status(403).json({
        error: 'Solo el personal operativo con rol RECURSOS_HUMANOS puede registrar adscripciones laborales',
      });
      return;
    }

    const unidadId = parseUnidadIdParam(req.params?.unidadId);
    if (unidadId === null) {
      res.status(400).json({ error: 'Identificador de unidad de trabajo inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    for (const key of Object.keys(body)) {
      if (!ALLOWED_CREATE_ADSCRIPCION_KEYS.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const created = await this.service.createAdscripcionLaboral(
        req.rhAccess,
        unidadId,
        {
          persona_id: body.persona_id,
          matricula: body.matricula,
          puesto: body.puesto,
          turno: body.turno,
          jornada: body.jornada,
          horario: body.horario,
          vigente_desde: body.vigente_desde,
          vigente_hasta: body.vigente_hasta,
        },
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      res.status(201).json(created);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en POST /api/rh/unidades/:unidadId/adscripciones:', err);
      res.status(500).json({ error: 'Error interno al registrar la adscripción laboral' });
    }
  }

  async fichaPersonalPorUnidad(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    const unidadId = parseUnidadIdParam(req.params?.unidadId);
    if (unidadId === null) {
      res.status(400).json({ error: 'Identificador de unidad de trabajo inválido' });
      return;
    }

    const adscripcionId = parseUnidadIdParam(req.params?.adscripcionId);
    if (adscripcionId === null) {
      res.status(400).json({ error: 'Identificador de adscripción laboral inválido' });
      return;
    }

    try {
      const result = await this.service.getFichaPersonalAdscripcion(
        req.rhAccess,
        unidadId,
        adscripcionId
      );
      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/unidades/:unidadId/personal/:adscripcionId:', err);
      res.status(500).json({ error: 'Error interno al consultar la ficha del trabajador' });
    }
  }

  async updateAdscripcionLaboralPorUnidad(
    req: RhAuthenticatedRequest,
    res: Response
  ): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS') {
      res.status(403).json({
        error: 'Solo el personal operativo con rol RECURSOS_HUMANOS puede modificar información laboral',
      });
      return;
    }

    const unidadId = parseUnidadIdParam(req.params?.unidadId);
    if (unidadId === null) {
      res.status(400).json({ error: 'Identificador de unidad de trabajo inválido' });
      return;
    }

    const adscripcionId = parseUnidadIdParam(req.params?.adscripcionId);
    if (adscripcionId === null) {
      res.status(400).json({ error: 'Identificador de adscripción laboral inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    const keys = Object.keys(body);
    if (keys.length === 0) {
      res.status(400).json({
        error: 'Debe especificar al menos una propiedad laboral permitida para actualizar',
      });
      return;
    }

    for (const key of keys) {
      if (!ALLOWED_UPDATE_ADSCRIPCION_KEYS.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const updated = await this.service.updateAdscripcionLaboral(
        req.rhAccess,
        unidadId,
        adscripcionId,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      res.status(200).json(updated);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en PATCH /api/rh/unidades/:unidadId/personal/:adscripcionId/laboral:', err);
      res.status(500).json({ error: 'Error interno al actualizar la información laboral' });
    }
  }

  async revelarIdentificadoresPorUnidad(
    req: RhAuthenticatedRequest,
    res: Response
  ): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para revelar identificadores sensibles',
      });
      return;
    }

    const unidadId = parseUnidadIdParam(req.params?.unidadId);
    if (unidadId === null) {
      res.status(400).json({ error: 'Identificador de unidad de trabajo inválido' });
      return;
    }

    const adscripcionId = parseUnidadIdParam(req.params?.adscripcionId);
    if (adscripcionId === null) {
      res.status(400).json({ error: 'Identificador de adscripción laboral inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido: se requiere un objeto JSON vacío {}' });
      return;
    }

    const keys = Object.keys(body);
    if (keys.length > 0) {
      res.status(400).json({
        error: `Propiedad no permitida en revelación de identificadores: ${keys[0]}`,
      });
      return;
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const revealed = await this.service.revelarIdentificadoresSensiblesAdscripcion(
        req.rhAccess,
        unidadId,
        adscripcionId,
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(revealed);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en POST /api/rh/unidades/:unidadId/personal/:adscripcionId/revelar-identificadores');
      res.status(500).json({ error: 'Error interno al revelar identificadores del trabajador' });
    }
  }

  async updateIdentificacionPersonalPorUnidad(
    req: RhAuthenticatedRequest,
    res: Response
  ): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para modificar datos de identificación personal',
      });
      return;
    }

    const unidadId = parseUnidadIdParam(req.params?.unidadId);
    if (unidadId === null) {
      res.status(400).json({ error: 'Identificador de unidad de trabajo inválido' });
      return;
    }

    const adscripcionId = parseUnidadIdParam(req.params?.adscripcionId);
    if (adscripcionId === null) {
      res.status(400).json({ error: 'Identificador de adscripción laboral inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    const keys = Object.keys(body);
    if (keys.length === 0) {
      res.status(400).json({
        error: 'Debe especificar al menos una propiedad de identificación permitida para actualizar',
      });
      return;
    }

    for (const key of keys) {
      if (!ALLOWED_UPDATE_IDENTIFICACION_KEYS.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const updated = await this.service.updatePersonaIdentificacionAdscripcion(
        req.rhAccess,
        unidadId,
        adscripcionId,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(updated);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en PATCH /api/rh/unidades/:unidadId/personal/:adscripcionId/identificacion');
      res.status(500).json({ error: 'Error interno al actualizar la identificación del trabajador' });
    }
  }

  async createPersona(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para registrar personas en el padrón institucional',
      });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    for (const key of Object.keys(body)) {
      if (!ALLOWED_CREATE_PERSONA_KEYS.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const created = await this.service.createPersonaInstitucional(
        req.rhAccess,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(201).json(created);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en POST /api/rh/personas');
      res.status(500).json({ error: 'Error interno al registrar la persona en el padrón' });
    }
  }

  async updatePersonaEstado(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para modificar el estado administrativo de personas',
      });
      return;
    }

    const personaId = parseUnidadIdParam(req.params?.personaId);
    if (personaId === null) {
      res.status(400).json({ error: 'Identificador de persona inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    const keys = Object.keys(body);
    if (keys.length !== 1 || !ALLOWED_UPDATE_PERSONA_ESTADO_KEYS.has(keys[0])) {
      res.status(400).json({
        error: 'El cuerpo debe contener únicamente la propiedad booleana "activo"',
      });
      return;
    }

    if (typeof body.activo !== 'boolean') {
      res.status(400).json({ error: 'El campo "activo" debe ser un booleano real (true o false)' });
      return;
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const updated = await this.service.updatePersonaEstadoAdministrativo(
        req.rhAccess,
        personaId,
        body.activo,
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(updated);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en PATCH /api/rh/personas/:personaId/estado');
      res.status(500).json({ error: 'Error interno al actualizar el estado administrativo de la persona' });
    }
  }

  async listPersonasPadron(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para consultar el padrón institucional completo',
      });
      return;
    }

    const query = (req.query ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(query)) {
      if (!ALLOWED_LIST_PERSONAS_QUERY_KEYS.has(key)) {
        res.status(400).json({ error: `Parámetro de consulta no permitido: ${key}` });
        return;
      }
    }

    const parsedPagination = parsePaginationAndSearchQuery(query);
    if (!parsedPagination.ok) {
      res.status(400).json({ error: parsedPagination.error });
      return;
    }

    if (isInvalidNonStringQuery(query.estado) || isInvalidNonStringQuery(query.unidadId)) {
      res.status(400).json({ error: 'Parámetros de consulta inválidos' });
      return;
    }

    let estado: 'activas' | 'inactivas' | 'todas' = 'todas';
    const rawEstado = extractSingleStringQuery(query.estado);
    if (rawEstado !== null && rawEstado.trim() !== '') {
      const normEstado = rawEstado.trim().toLowerCase();
      if (normEstado !== 'activas' && normEstado !== 'inactivas' && normEstado !== 'todas') {
        res.status(400).json({
          error: 'El parámetro "estado" debe ser "activas", "inactivas" o "todas"',
        });
        return;
      }
      estado = normEstado;
    }

    let unidadId: number | null = null;
    let sinUnidad = false;
    const rawUnidadId = extractSingleStringQuery(query.unidadId);
    if (rawUnidadId !== null && rawUnidadId.trim() !== '') {
      if (rawUnidadId.trim().toLowerCase() === 'sin_unidad') {
        sinUnidad = true;
      } else {
        const parsedUnidad = parseUnidadIdParam(rawUnidadId);
        if (parsedUnidad === null) {
          res.status(400).json({ error: 'El parámetro "unidadId" debe ser un entero positivo válido o "sin_unidad"' });
          return;
        }
        unidadId = parsedUnidad;
      }
    }

    try {
      const result = await this.service.listPersonasPadronInstitucional(req.rhAccess, {
        q: parsedPagination.q,
        page: parsedPagination.page,
        pageSize: parsedPagination.pageSize,
        estado,
        unidadId,
        sinUnidad,
      });

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/personas');
      res.status(500).json({ error: 'Error interno al consultar el padrón institucional' });
    }
  }

  async updatePersonaGeneral(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para editar datos generales del padrón institucional',
      });
      return;
    }

    const personaId = parseUnidadIdParam(req.params?.personaId);
    if (personaId === null) {
      res.status(400).json({ error: 'Identificador de persona inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    const keys = Object.keys(body);
    if (keys.length === 0) {
      res.status(400).json({
        error:
          'Debe especificar al menos una propiedad general permitida para actualizar (cargo, correo_principal o unidad_medica_id)',
      });
      return;
    }

    for (const key of keys) {
      if (!ALLOWED_UPDATE_PERSONA_GENERAL_KEYS.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const updated = await this.service.updatePersonaGeneralDatos(
        req.rhAccess,
        personaId,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(updated);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en PATCH /api/rh/personas/:personaId/general');
      res.status(500).json({ error: 'Error interno al actualizar datos generales de la persona' });
    }
  }

  async listComisionesPersona(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para consultar comisiones laborales',
      });
      return;
    }

    const personaId = parseUnidadIdParam(req.params?.personaId);
    if (personaId === null) {
      res.status(400).json({ error: 'Identificador de persona inválido' });
      return;
    }

    const query = (req.query ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(query)) {
      if (!ALLOWED_LIST_COMISIONES_QUERY_KEYS.has(key)) {
        res.status(400).json({ error: `Parámetro de consulta no permitido: ${key}` });
        return;
      }
    }

    const parsedPagination = parsePaginationAndSearchQuery(query);
    if (!parsedPagination.ok) {
      res.status(400).json({ error: parsedPagination.error });
      return;
    }

    if (isInvalidNonStringQuery(query.estado)) {
      res.status(400).json({ error: 'Parámetro estado inválido' });
      return;
    }

    let estado: 'todas' | 'vigentes' | 'futuras' | 'concluidas' = 'todas';
    const rawEstado = extractSingleStringQuery(query.estado);
    if (rawEstado !== null && rawEstado.trim() !== '') {
      const norm = rawEstado.trim().toLowerCase();
      if (norm !== 'todas' && norm !== 'vigentes' && norm !== 'futuras' && norm !== 'concluidas') {
        res.status(400).json({
          error: 'El parámetro "estado" debe ser "todas", "vigentes", "futuras" o "concluidas"',
        });
        return;
      }
      estado = norm;
    }

    try {
      const result = await this.service.listComisionesPorPersona(req.rhAccess, personaId, {
        estado,
        page: parsedPagination.page,
        pageSize: parsedPagination.pageSize,
      });

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/personas/:personaId/comisiones');
      res.status(500).json({ error: 'Error interno al consultar las comisiones laborales' });
    }
  }

  async createComisionPersona(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para registrar comisiones laborales',
      });
      return;
    }

    const personaId = parseUnidadIdParam(req.params?.personaId);
    if (personaId === null) {
      res.status(400).json({ error: 'Identificador de persona inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    for (const key of Object.keys(body)) {
      if (!ALLOWED_CREATE_COMISION_KEYS.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const created = await this.service.createComisionLaboral(
        req.rhAccess,
        personaId,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(201).json(created);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en POST /api/rh/personas/:personaId/comisiones');
      res.status(500).json({ error: 'Error interno al registrar la comisión laboral' });
    }
  }

  async concluirComisionPersona(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para concluir comisiones laborales',
      });
      return;
    }

    const personaId = parseUnidadIdParam(req.params?.personaId);
    if (personaId === null) {
      res.status(400).json({ error: 'Identificador de persona inválido' });
      return;
    }

    const comisionId = parseUnidadIdParam(req.params?.comisionId);
    if (comisionId === null) {
      res.status(400).json({ error: 'Identificador de comisión inválido' });
      return;
    }

    const body = req.body ?? {};
    if (typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    for (const key of Object.keys(body)) {
      if (!ALLOWED_CONCLUIR_COMISION_KEYS.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const updated = await this.service.concluirComisionLaboral(
        req.rhAccess,
        personaId,
        comisionId,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(updated);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en PATCH /api/rh/personas/:personaId/comisiones/:comisionId/concluir');
      res.status(500).json({ error: 'Error interno al concluir la comisión laboral' });
    }
  }

  async listVacacionesPersona(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para consultar vacaciones',
      });
      return;
    }

    const personaId = parseUnidadIdParam(req.params?.personaId);
    if (personaId === null) {
      res.status(400).json({ error: 'Identificador de persona inválido' });
      return;
    }

    const queryObj = (req.query ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(queryObj)) {
      if (!ALLOWED_LIST_VACACIONES_QUERY_KEYS.has(key)) {
        res.status(400).json({ error: `Parámetro de consulta no permitido: ${key}` });
        return;
      }
    }

    if (isInvalidNonStringQuery(queryObj.estado) || isInvalidNonStringQuery(queryObj.anio_ciclo)) {
      res.status(400).json({ error: 'Parámetros de consulta inválidos' });
      return;
    }

    const rawEstado = extractSingleStringQuery(queryObj.estado)?.trim().toLowerCase() ?? 'todos';
    if (!['todos', 'registrados', 'anulados'].includes(rawEstado)) {
      res.status(400).json({ error: 'Parámetro estado inválido (permitidos: todos, registrados, anulados)' });
      return;
    }

    let anioCiclo: number | undefined;
    const rawAnio = extractSingleStringQuery(queryObj.anio_ciclo)?.trim() ?? '';
    if (rawAnio !== '') {
      if (!/^\d{4}$/.test(rawAnio)) {
        res.status(400).json({ error: 'Parámetro anio_ciclo inválido' });
        return;
      }
      anioCiclo = Number(rawAnio);
      if (anioCiclo < 1990 || anioCiclo > 2100) {
        res.status(400).json({ error: 'Parámetro anio_ciclo fuera de rango permitido (1990-2100)' });
        return;
      }
    }

    const parsedPagination = parsePaginationAndSearchQuery(queryObj);
    if (!parsedPagination.ok) {
      res.status(400).json({ error: parsedPagination.error });
      return;
    }

    try {
      const result = await this.service.listVacacionesPorPersona(req.rhAccess, personaId, {
        anioCiclo,
        estado: rawEstado as 'todos' | 'registrados' | 'anulados',
        page: parsedPagination.page,
        pageSize: parsedPagination.pageSize,
      });

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/personas/:personaId/vacaciones');
      res.status(500).json({ error: 'Error interno al consultar los registros vacacionales' });
    }
  }

  async createVacacionPersona(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para registrar vacaciones',
      });
      return;
    }

    const personaId = parseUnidadIdParam(req.params?.personaId);
    if (personaId === null) {
      res.status(400).json({ error: 'Identificador de persona inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    for (const key of Object.keys(body)) {
      if (!ALLOWED_CREATE_VACACION_KEYS.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const created = await this.service.createVacacionRegistro(
        req.rhAccess,
        personaId,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(201).json(created);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en POST /api/rh/personas/:personaId/vacaciones');
      res.status(500).json({ error: 'Error interno al registrar el periodo vacacional' });
    }
  }

  async anularVacacionPersona(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para anular registros vacacionales',
      });
      return;
    }

    const personaId = parseUnidadIdParam(req.params?.personaId);
    if (personaId === null) {
      res.status(400).json({ error: 'Identificador de persona inválido' });
      return;
    }

    const registroId = parseUnidadIdParam(req.params?.registroId);
    if (registroId === null) {
      res.status(400).json({ error: 'Identificador de registro vacacional inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    for (const key of Object.keys(body)) {
      if (!ALLOWED_ANULAR_VACACION_KEYS.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const updated = await this.service.anularVacacionRegistro(
        req.rhAccess,
        personaId,
        registroId,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(updated);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en PATCH /api/rh/personas/:personaId/vacaciones/:registroId/anular');
      res.status(500).json({ error: 'Error interno al anular el registro vacacional' });
    }
  }

  async listAdscripcionesPersona(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess) {
      res.status(403).json({ error: 'Permiso insuficiente' });
      return;
    }

    if (req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para consultar las adscripciones laborales por trabajador',
      });
      return;
    }

    const personaId = parseUnidadIdParam(req.params?.personaId);
    if (personaId === null) {
      res.status(400).json({ error: 'Identificador de persona inválido' });
      return;
    }

    const queryObj = (req.query ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(queryObj)) {
      if (!ALLOWED_LIST_ADSCRIPCIONES_PERSONA_QUERY_KEYS.has(key)) {
        res.status(400).json({ error: `Parámetro de consulta no permitido: ${key}` });
        return;
      }
    }

    if (isInvalidNonStringQuery(queryObj.estado)) {
      res.status(400).json({ error: 'Parámetro estado inválido' });
      return;
    }

    const rawEstado = extractSingleStringQuery(queryObj.estado)?.trim().toLowerCase() ?? 'todas';
    if (!['todas', 'vigentes', 'futuras', 'historicas'].includes(rawEstado)) {
      res.status(400).json({
        error: 'Parámetro estado inválido (permitidos: todas, vigentes, futuras, historicas)',
      });
      return;
    }

    const parsedPagination = parsePaginationAndSearchQuery(queryObj);
    if (!parsedPagination.ok) {
      res.status(400).json({ error: parsedPagination.error });
      return;
    }

    try {
      const result = await this.service.listAdscripcionesPorPersona(req.rhAccess, personaId, {
        estado: rawEstado as 'todas' | 'vigentes' | 'futuras' | 'historicas',
        page: parsedPagination.page,
        pageSize: parsedPagination.pageSize,
      });

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/personas/:personaId/adscripciones');
      res.status(500).json({ error: 'Error interno al consultar las adscripciones laborales' });
    }
  }

  async validarLoteAdscripcionesPorUnidad(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess || req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para validar lotes de vinculación laboral',
      });
      return;
    }

    const unidadId = parseUnidadIdParam(req.params?.unidadId);
    if (unidadId === null) {
      res.status(400).json({ error: 'Identificador de unidad de trabajo inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    for (const key of Object.keys(body)) {
      if (!ALLOWED_LOTE_ADSCRIPCIONES_ROOT_KEYS.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const result = await this.service.validarLoteAdscripcionesPorUnidad(
        req.rhAccess,
        unidadId,
        body as Record<string, unknown>
      );
      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en POST /api/rh/unidades/:unidadId/adscripciones/lote/validar');
      res.status(500).json({ error: 'Error interno al validar el lote de adscripciones laborales' });
    }
  }

  async createLoteAdscripcionesPorUnidad(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.rhAccess || req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error:
          'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para ejecutar vinculación múltiple laboral',
      });
      return;
    }

    const unidadId = parseUnidadIdParam(req.params?.unidadId);
    if (unidadId === null) {
      res.status(400).json({ error: 'Identificador de unidad de trabajo inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    for (const key of Object.keys(body)) {
      if (!ALLOWED_LOTE_ADSCRIPCIONES_ROOT_KEYS.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const result = await this.service.createLoteAdscripcionesPorUnidad(
        req.rhAccess,
        unidadId,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en POST /api/rh/unidades/:unidadId/adscripciones/lote');
      res.status(500).json({ error: 'Error interno al procesar el lote de adscripciones laborales' });
    }
  }

  async listVacacionPeriodos(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!req.rhAccess || req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error: 'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para consultar periodos vacacionales',
      });
      return;
    }

    const queryObj = (req.query ?? {}) as Record<string, unknown>;
    const rawAnio = extractSingleStringQuery(queryObj.anio)?.trim() ?? null;
    let anio: number | null = null;
    if (rawAnio) {
      const parsed = Number(rawAnio);
      if (!Number.isInteger(parsed) || parsed < 2000 || parsed > 2100) {
        res.status(400).json({ error: 'Parámetro anio inválido' });
        return;
      }
      anio = parsed;
    }

    try {
      const result = await this.service.listVacacionPeriodos(req.rhAccess, { anio });
      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/vacaciones/periodos');
      res.status(500).json({ error: 'Error interno al consultar los periodos vacacionales' });
    }
  }

  async listVacacionBolsasPersona(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!req.rhAccess || req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error: 'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para consultar bolsas vacacionales',
      });
      return;
    }

    const personaId = parseUnidadIdParam(req.params?.personaId);
    if (personaId === null) {
      res.status(400).json({ error: 'Identificador de persona inválido' });
      return;
    }

    const queryObj = (req.query ?? {}) as Record<string, unknown>;
    const rawAnio = extractSingleStringQuery(queryObj.anio)?.trim() ?? null;
    const rawPeriodoId = extractSingleStringQuery(queryObj.periodoId)?.trim() ?? null;

    let anio: number | null = null;
    if (rawAnio) {
      const parsed = Number(rawAnio);
      if (!Number.isInteger(parsed) || parsed < 2000 || parsed > 2100) {
        res.status(400).json({ error: 'Parámetro anio inválido' });
        return;
      }
      anio = parsed;
    }

    let periodoId: number | null = null;
    if (rawPeriodoId) {
      const parsed = parseUnidadIdParam(rawPeriodoId);
      if (parsed === null) {
        res.status(400).json({ error: 'Parámetro periodoId inválido' });
        return;
      }
      periodoId = parsed;
    }

    try {
      const result = await this.service.listVacacionBolsasPersona(req.rhAccess, personaId, {
        anio,
        periodoId,
      });
      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/personas/:personaId/vacaciones/bolsas');
      res.status(500).json({ error: 'Error interno al consultar las bolsas vacacionales' });
    }
  }

  async upsertVacacionBolsaPersona(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!req.rhAccess || req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error: 'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para administrar bolsas vacacionales',
      });
      return;
    }

    const personaId = parseUnidadIdParam(req.params?.personaId);
    if (personaId === null) {
      res.status(400).json({ error: 'Identificador de persona inválido' });
      return;
    }

    const periodoId = parseUnidadIdParam(req.params?.periodoId);
    if (periodoId === null) {
      res.status(400).json({ error: 'Identificador de periodo vacacional inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }

    for (const key of Object.keys(body)) {
      if (!ALLOWED_UPSERT_VACACION_BOLSA_KEYS.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const userAgent =
        typeof req.get === 'function' ? req.get('User-Agent') ?? null : null;
      const ip = typeof req.ip === 'string' ? req.ip : null;

      const result = await this.service.upsertVacacionBolsaPersona(
        req.rhAccess,
        personaId,
        periodoId,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip,
          userAgent,
        }
      );

      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en PATCH /api/rh/personas/:personaId/vacaciones/bolsas/:periodoId');
      res.status(500).json({ error: 'Error interno al actualizar la bolsa vacacional' });
    }
  }

  async getVacacionKardexPersona(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!req.rhAccess || req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error: 'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para consultar el kardex vacacional',
      });
      return;
    }

    const personaId = parseUnidadIdParam(req.params?.personaId);
    if (personaId === null) {
      res.status(400).json({ error: 'Identificador de persona inválido' });
      return;
    }

    const queryObj = (req.query ?? {}) as Record<string, unknown>;
    const rawPeriodoId = extractSingleStringQuery(queryObj.periodoId)?.trim() ?? null;
    const periodoId = rawPeriodoId ? parseUnidadIdParam(rawPeriodoId) : null;
    if (periodoId === null) {
      res.status(400).json({ error: 'El parámetro periodoId es obligatorio y debe ser un entero positivo' });
      return;
    }

    try {
      const result = await this.service.getVacacionKardexPersona(req.rhAccess, personaId, periodoId);
      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/personas/:personaId/vacaciones/kardex');
      res.status(500).json({ error: 'Error interno al consultar el kardex vacacional' });
    }
  }

  async miVacacionesFirmantes(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    res.set('Cache-Control', 'no-store');
    const userId = req.user?.sub;
    if (typeof userId !== 'string' || !userId.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (Object.keys(req.query ?? {}).length || req.body !== undefined ||
        req.headers?.['transfer-encoding'] || Number(req.headers?.['content-length']) > 0) {
      res.status(400).json({ error: 'La consulta de firmantes no admite parámetros ni cuerpo' });
      return;
    }
    try {
      const resultado = await new RhVacacionesFirmantesService(this.service).consultar(userId);
      res.status(200).json(resultado);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/mi-vacaciones/firmantes');
      res.status(500).json({ error: 'No se pudieron consultar tus firmantes de vacaciones' });
    }
  }

  async miVacacionesFechas(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    res.set('Cache-Control', 'no-store');
    const userId = typeof req.user?.sub === 'string' ? req.user.sub.trim() : '';
    if (!userId) {
      res.status(401).json({ error: 'Sesión no válida' });
      return;
    }
    const query = req.query ?? {};
    if (Object.keys(query).some((key) => key !== 'anio' && key !== 'mes')) {
      res.status(400).json({ error: 'Los únicos parámetros permitidos son "anio" y "mes"' });
      return;
    }
    const { anio: rawAnio, mes: rawMes } = query;
    const anio = typeof rawAnio === 'string' && /^\d+$/.test(rawAnio) ? Number(rawAnio) : NaN;
    const mes = typeof rawMes === 'string' && /^\d+$/.test(rawMes) ? Number(rawMes) : NaN;
    if (!Number.isInteger(anio) || anio < 2020 || anio > 2100 ||
        !Number.isInteger(mes) || mes < 1 || mes > 12) {
      res.status(400).json({ error: 'Indica un año entre 2020 y 2100 y un mes entre 1 y 12' });
      return;
    }
    try {
      const result = await this.service.getMisFechasVacacionales(userId, anio, mes);
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/mi-vacaciones/fechas');
      res.status(500).json({ error: 'No se pudieron consultar tus fechas vacacionales' });
    }
  }

  /**
   * Consulta personal de solo lectura de vacaciones del empleado autenticado (`GET /api/rh/mi-vacaciones`).
   * Nunca acepta identificadores de otra persona; resuelve la identidad únicamente desde `req.user.sub`.
   */
  async miVacaciones(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const queryObj = (req.query ?? {}) as Record<string, unknown>;
    const allowedKeys = new Set(['periodoId']);
    for (const key of Object.keys(queryObj)) {
      if (!allowedKeys.has(key)) {
        res.status(400).json({ error: `Parámetro de consulta no permitido: ${key}` });
        return;
      }
    }

    const rawPeriodoId = extractSingleStringQuery(queryObj.periodoId)?.trim() ?? null;
    let periodoId: number | null = null;
    if (rawPeriodoId) {
      const parsed = parseUnidadIdParam(rawPeriodoId);
      if (parsed === null) {
        res.status(400).json({ error: 'Parámetro periodoId inválido' });
        return;
      }
      periodoId = parsed;
    }

    try {
      const result = await this.service.getMisVacacionesEmpleado(req.user.sub.trim(), periodoId);
      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/mi-vacaciones');
      res.status(500).json({ error: 'Error interno al consultar tus vacaciones' });
    }
  }

  // ===========================================================================
  // RH-ORG-04: Administración visual del organigrama institucional (RH GLOBAL)
  // ===========================================================================

  private readonly ocupaciones = new RhOrgOcupacionService();
  private readonly supervision = new RhSupervisionDirectaService();

  async getSupervisionDirecta(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    await this.atenderSupervisionDirecta(req, res, false);
  }

  async patchSupervisionDirecta(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    await this.atenderSupervisionDirecta(req, res, true);
  }

  private async atenderSupervisionDirecta(
    req: RhAuthenticatedRequest, res: Response, actualizar: boolean
  ): Promise<void> {
    res.set('Cache-Control', 'no-store');
    const operador = req.user?.sub;
    if (typeof operador !== 'string' || !operador.trim()) {
      res.status(401).json({ error: 'Sesión requerida', codigo: 'SESION_REQUERIDA' });
      return;
    }
    if (req.rhAccess?.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({ error: 'Solo RECURSOS_HUMANOS GLOBAL puede administrar supervisión directa', codigo: 'ACCESO_DENEGADO' });
      return;
    }
    try {
      const unidadId = parseUnidadIdParam(req.params.unidadId) ?? NaN;
      const personaId = parseUnidadIdParam(req.params.personaId) ?? NaN;
      const result = actualizar
        ? await this.supervision.actualizar(unidadId, personaId, req.body, {
          userId: operador.trim(), ip: req.ip ?? null, userAgent: req.get('User-Agent') ?? null,
        })
        : await this.supervision.consultar(unidadId, personaId);
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhSupervisionError) {
        res.status(err.status).json({ error: err.message, codigo: err.codigo });
        return;
      }
      const pgError = err as { code?: string; message?: string; routine?: string } | null;
      console.error('Error en /api/rh/unidades/:unidadId/personas/:personaId/supervision-directa', {
        codigo: pgError?.code,
        rutina: pgError?.routine,
      });
      if (pgError?.code === '42P01' && pgError.message?.includes('"public.rh_supervision_directa"')) {
        res.status(503).json({
          error: 'La supervisión directa no está disponible. Falta habilitar su tabla en la base de datos conectada al servidor.',
          codigo: 'SUPERVISION_ESQUEMA_NO_DISPONIBLE',
        });
        return;
      }
      res.status(500).json({ error: 'Error interno al procesar la supervisión directa', codigo: 'ERROR_INTERNO' });
    }
  }

  async getOrganigramaOcupacion(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    await this.atenderOrganigramaOcupacion(req, res, false);
  }

  async patchOrganigramaOcupacion(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    await this.atenderOrganigramaOcupacion(req, res, true);
  }

  private async atenderOrganigramaOcupacion(
    req: RhAuthenticatedRequest, res: Response, actualizar: boolean
  ): Promise<void> {
    res.set('Cache-Control', 'no-store');
    const operador = req.user?.sub;
    if (typeof operador !== 'string' || !operador.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (req.rhAccess?.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({ error: 'Solo RECURSOS_HUMANOS GLOBAL puede administrar ocupaciones' });
      return;
    }
    try {
      const rawId = req.params.puestoId;
      const puestoId = typeof rawId === 'string' && /^\d+$/.test(rawId) ? Number(rawId) : NaN;
      const result = actualizar
        ? await this.ocupaciones.actualizar(puestoId, req.body, {
          userId: operador.trim(),
          ip: req.ip ?? null,
          userAgent: req.get('User-Agent') ?? null,
        })
        : await this.ocupaciones.consultar(puestoId);
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en /api/rh/organigrama/puestos/:puestoId/ocupacion');
      res.status(500).json({ error: 'Error interno al procesar la ocupación del puesto' });
    }
  }

  async listOrganigramaPuestos(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!req.rhAccess || req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error: 'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para consultar el organigrama institucional',
      });
      return;
    }

    try {
      const result = await this.service.listOrganigramaPuestos(req.rhAccess, req.query?.incluirOcupacion === 'true');
      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en GET /api/rh/organigrama/puestos');
      res.status(500).json({ error: 'Error interno al consultar el organigrama institucional' });
    }
  }

  async createOrganigramaPuesto(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!req.rhAccess || req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error: 'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para crear puestos organizacionales',
      });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }
    const allowed = new Set(['puesto_padre_id', 'denominacion', 'codigo_nivel', 'siglas_area', 'orden_visual', 'observaciones']);
    for (const key of Object.keys(body)) {
      if (!allowed.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const result = await this.service.createOrganigramaPuesto(
        req.rhAccess,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip: typeof req.ip === 'string' ? req.ip : null,
          userAgent: typeof req.get === 'function' ? req.get('User-Agent') ?? null : null,
        }
      );
      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en POST /api/rh/organigrama/puestos');
      res.status(500).json({ error: 'Error interno al crear el puesto organizacional' });
    }
  }

  async updateOrganigramaPuesto(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!req.rhAccess || req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error: 'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para editar puestos organizacionales',
      });
      return;
    }

    const puestoId = parseUnidadIdParam(req.params?.puestoId);
    if (puestoId === null) {
      res.status(400).json({ error: 'Identificador de puesto inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }
    const allowed = new Set(['denominacion', 'codigo_nivel', 'siglas_area', 'orden_visual', 'observaciones']);
    for (const key of Object.keys(body)) {
      if (!allowed.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const result = await this.service.updateOrganigramaPuesto(
        req.rhAccess,
        puestoId,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip: typeof req.ip === 'string' ? req.ip : null,
          userAgent: typeof req.get === 'function' ? req.get('User-Agent') ?? null : null,
        }
      );
      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en PATCH /api/rh/organigrama/puestos/:puestoId');
      res.status(500).json({ error: 'Error interno al editar el puesto organizacional' });
    }
  }

  async changeOrganigramaDependencia(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!req.rhAccess || req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error: 'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para cambiar dependencias jerárquicas',
      });
      return;
    }

    const puestoId = parseUnidadIdParam(req.params?.puestoId);
    if (puestoId === null) {
      res.status(400).json({ error: 'Identificador de puesto inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }
    const allowed = new Set(['puesto_padre_id']);
    for (const key of Object.keys(body)) {
      if (!allowed.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const result = await this.service.changeOrganigramaDependencia(
        req.rhAccess,
        puestoId,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip: typeof req.ip === 'string' ? req.ip : null,
          userAgent: typeof req.get === 'function' ? req.get('User-Agent') ?? null : null,
        }
      );
      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en PATCH /api/rh/organigrama/puestos/:puestoId/dependencia');
      res.status(500).json({ error: 'Error interno al cambiar la dependencia del puesto' });
    }
  }

  async updateOrganigramaPuestoEstado(req: RhAuthenticatedRequest, res: Response): Promise<void> {
    if (typeof req.user?.sub !== 'string' || !req.user.sub.trim()) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!req.rhAccess || req.rhAccess.grantedBy !== 'RECURSOS_HUMANOS' || req.rhAccess.scope !== 'GLOBAL') {
      res.status(403).json({
        error: 'Solo el personal con alcance estatal RECURSOS_HUMANOS GLOBAL está autorizado para habilitar o deshabilitar puestos',
      });
      return;
    }

    const puestoId = parseUnidadIdParam(req.params?.puestoId);
    if (puestoId === null) {
      res.status(400).json({ error: 'Identificador de puesto inválido' });
      return;
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Payload inválido' });
      return;
    }
    const allowed = new Set(['activo']);
    for (const key of Object.keys(body)) {
      if (!allowed.has(key)) {
        res.status(400).json({ error: `Propiedad no permitida: ${key}` });
        return;
      }
    }

    try {
      const result = await this.service.updateOrganigramaPuestoEstado(
        req.rhAccess,
        puestoId,
        body as Record<string, unknown>,
        {
          userId: req.user.sub.trim(),
          ip: typeof req.ip === 'string' ? req.ip : null,
          userAgent: typeof req.get === 'function' ? req.get('User-Agent') ?? null : null,
        }
      );
      if (typeof res.set === 'function') {
        res.set('Cache-Control', 'no-store');
      }
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof RhHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Error en PATCH /api/rh/organigrama/puestos/:puestoId/estado');
      res.status(500).json({ error: 'Error interno al actualizar el estado del puesto' });
    }
  }
}
