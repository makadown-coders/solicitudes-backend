import type { PoolClient } from 'pg';
import { pool } from '../db/pool';
import RhService, { RhHttpError } from './rh.service';

const unidad = 177;
type Consulta = Pick<PoolClient, 'query'>;
type Rol = 'SOLICITANTE' | 'JEFE_MAXIMO' | 'JEFE_DIRECTO' | 'SEGUNDO_SUPERIOR';
type Motivo = 'VERSION_NO_INEQUIVOCA' | 'PENDIENTE_REGLA_NIVEL_1' | 'NIVEL_INVALIDO'
  | 'SIN_OCUPACION' | 'OCUPACION_AMBIGUA' | 'PUESTO_INACTIVO' | 'CARGO_ESTRUCTURAL_FALTANTE'
  | 'RAIZ_NO_ENCONTRADA' | 'RAIZ_AMBIGUA' | 'RAIZ_VACANTE' | 'RAIZ_SIN_ASIGNAR'
  | 'JEFATURA_PENDIENTE' | 'SIN_JEFE_ASIGNADO' | 'PERSONA_REPETIDA'
  | 'PERSONA_NO_EXISTE' | 'PERSONA_INACTIVA' | 'SIN_ADSCRIPCION_VIGENTE_177'
  | 'ADSCRIPCION_AMBIGUA_177' | 'NOMBRE_FALTANTE';

interface Participante {
  rol_tecnico: Rol;
  persona_id: number;
  nombre_completo: string | null;
  cargo: string | null;
}

interface Resolucion {
  unidad_medica_id: number;
  estado: 'COMPLETO' | 'INCOMPLETO' | 'NO_AUTOMATIZADO';
  nivel_jerarquico: number | null;
  participantes: Participante[];
  motivos: { codigo: Motivo; rol_tecnico: Rol }[];
}

interface Persona {
  nombre_completo: string | null;
  activo: boolean;
  adscripciones: number;
}

interface Puesto {
  puesto_id: number;
  denominacion: string;
  nivel_jerarquico: number;
  activo: boolean;
}

async function leerPersona(db: Consulta, id: number): Promise<Persona | undefined> {
  const { rows } = await db.query<Persona>(
    `SELECT p.nombre_completo, p.activo,
            (SELECT count(*)::integer FROM public.rh_adscripcion_laboral al
              WHERE al.persona_id = p.id AND al.unidad_medica_id = $1
                AND al.activo IS TRUE AND al.vigente_desde <= CURRENT_DATE
                AND (al.vigente_hasta IS NULL OR al.vigente_hasta >= CURRENT_DATE)) AS adscripciones
       FROM public.persona p WHERE p.id = $2`,
    [unidad, id]
  );
  return rows[0];
}

async function leerOcupaciones(db: Consulta, version: number, id: number): Promise<Puesto[]> {
  const { rows } = await db.query<Puesto>(
    `SELECT p.id AS puesto_id, p.denominacion, p.nivel_jerarquico, p.activo
       FROM public.rh_org_ocupacion o
       JOIN public.rh_org_puesto p ON p.id = o.puesto_id
      WHERE p.version_id = $1 AND o.persona_id = $2 AND o.estado = 'OCUPADO'
      LIMIT 2`,
    [version, id]
  );
  return rows;
}

function motivoOcupacion(puestos: Puesto[]): Motivo | null {
  if (!puestos.length) return 'SIN_OCUPACION';
  if (puestos.length > 1) return 'OCUPACION_AMBIGUA';
  return puestos[0].activo ? null : 'PUESTO_INACTIVO';
}

export class RhVacacionesFirmantesService {
  constructor(private readonly rh: RhService) {}

  async consultar(userId: string): Promise<Resolucion> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const personaId = await this.rh.resolverPersonaVacaciones(userId, client);
      const resultado = await this.resolver(client, personaId);
      await client.query('COMMIT');
      return resultado;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  private async resolver(db: Consulta, personaId: number): Promise<Resolucion> {
    const { rows: unidades } = await db.query(
      'SELECT id FROM public.unidad_medica WHERE id = $1 AND activo IS TRUE', [unidad]
    );
    const persona = await leerPersona(db, personaId);
    if (!unidades.length || persona?.activo !== true || persona.adscripciones !== 1) {
      throw new RhHttpError(403, 'Se requiere una adscripción activa y vigente inequívoca en Coordinación Estatal');
    }
    const resultado: Resolucion = {
      unidad_medica_id: unidad, estado: 'INCOMPLETO', nivel_jerarquico: null,
      participantes: [], motivos: [],
    };
    const solicitante: Participante = {
      rol_tecnico: 'SOLICITANTE', persona_id: personaId, nombre_completo: persona.nombre_completo?.trim() || null, cargo: null,
    };
    const { rows: versiones } = await db.query<{ id: number }>(
      `SELECT id FROM public.rh_org_version
        WHERE unidad_medica_id = $1 AND activo IS TRUE AND estado = 'VIGENTE' LIMIT 2`,
      [unidad]
    );
    if (versiones.length !== 1) {
      resultado.participantes.push(solicitante);
      resultado.motivos.push({ codigo: 'VERSION_NO_INEQUIVOCA', rol_tecnico: 'SOLICITANTE' });
      return resultado;
    }

    const version = versiones[0].id;
    const puestos = await leerOcupaciones(db, version, personaId);
    const problema = motivoOcupacion(puestos);
    if (problema) {
      resultado.participantes.push(solicitante);
      resultado.motivos.push({ codigo: problema, rol_tecnico: 'SOLICITANTE' });
      return resultado;
    }
    const puesto = puestos[0];
    const nivel = puesto.nivel_jerarquico;
    resultado.nivel_jerarquico = nivel;
    if (nivel === 1) {
      resultado.estado = 'NO_AUTOMATIZADO';
      resultado.motivos.push({ codigo: 'PENDIENTE_REGLA_NIVEL_1', rol_tecnico: 'SOLICITANTE' });
      return resultado;
    }

    solicitante.cargo = puesto.denominacion?.trim() || null;
    resultado.participantes.push(solicitante);
    if (!solicitante.nombre_completo) resultado.motivos.push({ codigo: 'NOMBRE_FALTANTE', rol_tecnico: 'SOLICITANTE' });
    if (!solicitante.cargo) resultado.motivos.push({ codigo: 'CARGO_ESTRUCTURAL_FALTANTE', rol_tecnico: 'SOLICITANTE' });
    if (!Number.isInteger(nivel) || nivel < 2 || nivel > 10) {
      resultado.motivos.push({ codigo: 'NIVEL_INVALIDO', rol_tecnico: 'SOLICITANTE' });
      return resultado;
    }

    if (nivel === 2) {
      await this.resolverRaiz(db, version, resultado);
    } else {
      const jefe = await this.resolverJefatura(db, version, resultado, personaId, 'JEFE_DIRECTO');
      if (nivel >= 4 && jefe !== null) {
        await this.resolverJefatura(db, version, resultado, jefe, 'SEGUNDO_SUPERIOR');
      }
    }
    if (!resultado.motivos.length) resultado.estado = 'COMPLETO';
    return resultado;
  }

  private async resolverRaiz(db: Consulta, version: number, resultado: Resolucion): Promise<void> {
    const { rows } = await db.query<Puesto & { persona_id: number | null; estado: string | null }>(
      `SELECT p.id AS puesto_id, p.denominacion, p.nivel_jerarquico, p.activo, o.persona_id, o.estado
         FROM public.rh_org_puesto p
         LEFT JOIN public.rh_org_ocupacion o ON o.puesto_id = p.id
        WHERE p.version_id = $1 AND p.activo IS TRUE AND p.puesto_padre_id IS NULL
        LIMIT 2`,
      [version]
    );
    const [raiz] = rows;
    const codigo = rows.length > 1 ? 'RAIZ_AMBIGUA'
      : raiz?.nivel_jerarquico !== 1 ? 'RAIZ_NO_ENCONTRADA'
      : raiz.estado === 'VACANTE' ? 'RAIZ_VACANTE'
      : raiz.estado !== 'OCUPADO' || raiz.persona_id === null ? 'RAIZ_SIN_ASIGNAR' : null;
    if (codigo !== null) {
      resultado.motivos.push({ codigo, rol_tecnico: 'JEFE_MAXIMO' });
      return;
    }
    await this.agregarFirmante(db, version, resultado, raiz.persona_id!, 'JEFE_MAXIMO');
  }

  private async resolverJefatura(
    db: Consulta, version: number, resultado: Resolucion, personaId: number, rol: Rol
  ): Promise<number | null> {
    const { rows: [relacion] } = await db.query<{ persona_supervisora_id: number | null }>(
      `SELECT persona_supervisora_id FROM public.rh_supervision_directa
        WHERE unidad_medica_id = $1 AND persona_supervisada_id = $2`,
      [unidad, personaId]
    );
    if (!relacion || relacion.persona_supervisora_id === null) {
      resultado.motivos.push({ codigo: relacion ? 'SIN_JEFE_ASIGNADO' : 'JEFATURA_PENDIENTE', rol_tecnico: rol });
      return null;
    }
    return await this.agregarFirmante(db, version, resultado, relacion.persona_supervisora_id, rol)
      ? relacion.persona_supervisora_id : null;
  }

  private async agregarFirmante(
    db: Consulta, version: number, resultado: Resolucion, id: number, rol: Rol
  ): Promise<boolean> {
    if (resultado.participantes.some((p) => p.persona_id === id)) {
      resultado.motivos.push({ codigo: 'PERSONA_REPETIDA', rol_tecnico: rol });
      return false;
    }
    const persona = await leerPersona(db, id);
    const codigo = !persona ? 'PERSONA_NO_EXISTE' : !persona.activo ? 'PERSONA_INACTIVA'
      : persona.adscripciones === 0 ? 'SIN_ADSCRIPCION_VIGENTE_177'
      : persona.adscripciones !== 1 ? 'ADSCRIPCION_AMBIGUA_177' : null;
    if (codigo !== null) {
      resultado.motivos.push({ codigo, rol_tecnico: rol });
      return false;
    }
    const puestos = await leerOcupaciones(db, version, id);
    const problema = motivoOcupacion(puestos);
    const cargo = problema ? null : puestos[0].denominacion?.trim() || null;
    const nombre = persona!.nombre_completo?.trim() || null;
    resultado.participantes.push({ rol_tecnico: rol, persona_id: id, nombre_completo: nombre, cargo });
    if (!nombre) resultado.motivos.push({ codigo: 'NOMBRE_FALTANTE', rol_tecnico: rol });
    if (!cargo) resultado.motivos.push({ codigo: problema ?? 'CARGO_ESTRUCTURAL_FALTANTE', rol_tecnico: rol });
    return Boolean(nombre && cargo);
  }
}
