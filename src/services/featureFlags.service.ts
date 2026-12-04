// src/services/featureFlags.service.ts
import { EffectiveFlags, FlagKey, FeatureFlagRow, FlagScope } from '../models/featureFlags';
import { UnidadAllow } from '../models/UnidadAllow';
import { pool } from '../db/pool';
import type { PoolClient } from 'pg';

const KNOWN_FLAGS: FlagKey[] = [
    'SOLO_CPMS',
    'BUSCAR_EXISTENCIA_EN_CLUES',
    'APLICAR_ENCUESTAS',
    'APLICAR_EQUIVALENCIAS',
    'CLUES_EXISTENCIAS_ALLOWLIST',
    'IMPORT_LIMIT_TO_KIT',
    'EDIT_CPMS',
    'PRIMER_NIVEL_WISHLIST_ENABLED',
];

export const FLAG_SOLICITUDES_V2: FlagKey = 'SEGUNDO_NIVEL_SOLICITUDES_V2_ENABLED';

export const FLAG_SOLICITUDES_LEGACY: FlagKey = 'SEGUNDO_NIVEL_SOLICITUDES_LEGACY_ENABLED';

class FeatureFlagsService {
    mergeByPrecedence(rows: FeatureFlagRow[]): EffectiveFlags {
        const out: Record<string, any> = {};
        // ordenamos para que global se escriba primero, luego nivel, luego clues
        const precedence = (r: FeatureFlagRow) => (r.scope === 'global' ? 1 : r.scope === 'nivel' ? 2 : 3);
        rows.sort((a, b) => precedence(a) - precedence(b));
        for (const r of rows) out[r.flag_key] = r.value_json?.bool ?? r.value_json; // si es {"bool":true}, devuelve true
        return out as EffectiveFlags;
    }

    async getEffectiveFlags(params: { cluesimb?: string; nivel?: 'PRIMER_NIVEL' | 'SEGUNDO_NIVEL' }) {
        const { cluesimb, nivel } = params;
        const values: any[] = [];
        const where: string[] = [];

        // global
        where.push(`(scope = 'global')`);

        // nivel
        if (nivel) {
            values.push(nivel);
            where.push(`(scope = 'nivel' AND scope_id = $${values.length})`);
        }

        // clues
        if (cluesimb) {
            values.push(cluesimb);
            where.push(`(scope = 'clues' AND scope_id = $${values.length})`);
        }

        const sql = `
    SELECT flag_key, scope, scope_id, value_json, updated_at
    FROM feature_flags
    WHERE (${where.join(' OR ')})
      AND flag_key = ANY($${values.length + 1}::text[])
  `;
        const soloGlobal = !nivel && !cluesimb;
        values.push(soloGlobal ? [...KNOWN_FLAGS, FLAG_SOLICITUDES_V2, FLAG_SOLICITUDES_LEGACY] : KNOWN_FLAGS);

        const { rows } = await pool.query(sql, values);
        if (!soloGlobal) return this.mergeByPrecedence(rows as FeatureFlagRow[]);
        const flags = this.mergeByPrecedence(rows.filter(row => row.flag_key !== FLAG_SOLICITUDES_V2 && row.flag_key !== FLAG_SOLICITUDES_LEGACY));
        const configuracion = rows.find(row => row.flag_key === FLAG_SOLICITUDES_V2 && row.scope_id === 'global');
        flags[FLAG_SOLICITUDES_V2] = this.valorBooleano(configuracion?.value_json) === true;
        const legacy = rows.find(row => row.flag_key === FLAG_SOLICITUDES_LEGACY && row.scope_id === 'global')
            ?? rows.find(row => row.flag_key === FLAG_SOLICITUDES_LEGACY && row.scope_id === null);
        if (legacy) flags[FLAG_SOLICITUDES_LEGACY] = this.valorBooleano(legacy.value_json);
        return flags;
    }

    async recepcionSolicitudesV2Habilitada(cluesimb: string, transaccion?: PoolClient): Promise<boolean> {
        const clues = cluesimb.trim().toUpperCase();
        if (!/^[A-Z]{5}[0-9]{6}$/.test(clues)) return false;

        try {
            const { rows } = await (transaccion ?? pool).query<Pick<FeatureFlagRow, 'scope' | 'value_json'>>(`
                WITH unidad AS (
                    SELECT id, activo, nivel_atencion
                    FROM public.unidad_medica
                    WHERE upper(trim(cluesimb)) = $1
                )
                SELECT f.scope, f.value_json
                FROM public.feature_flags f
                WHERE f.flag_key = $2
                  AND ((f.scope = 'global' AND f.scope_id = 'global')
                    OR (f.scope = 'clues' AND f.scope_id = $1))
                  AND (SELECT count(*) FROM unidad) = 1
                  AND EXISTS (
                      SELECT FROM unidad u
                      WHERE u.activo AND EXISTS (
                          SELECT FROM public.v_unidad_medica_detalle d
                          WHERE d.id = u.id AND COALESCE(d.es_segundo_nivel,
                              upper(trim(u.nivel_atencion)) = 'SEGUNDO NIVEL')
                      ) AND EXISTS (
                          SELECT FROM abasto.universo_hospital_2027 h
                          WHERE h.unidad_medica_id = u.id AND h.activo
                      )
                  )
                ${transaccion ? 'FOR SHARE OF f' : ''}
            `, [clues, FLAG_SOLICITUDES_V2]);
            const global = rows.find(row => row.scope === 'global');
            if (this.valorBooleano(global?.value_json) !== true) return false;
            const especifica = rows.find(row => row.scope === 'clues');
            return !especifica || this.valorBooleano(especifica.value_json) === true;
        } catch (error) {
            console.error('No fue posible verificar la recepción de Solicitudes V2:', error instanceof Error ? error.message : '');
            return false;
        }
    }

    private valorBooleano(valor: unknown): boolean | undefined {
        const dato = typeof valor === 'object' && valor !== null && 'bool' in valor ? valor.bool : valor;
        return typeof dato === 'boolean' ? dato : undefined;
    }

    async listAllFlags() {
        const { rows } = await pool.query<FeatureFlagRow>(`
    SELECT * FROM feature_flags ORDER BY flag_key, scope, COALESCE(scope_id,'')
  `);
        return rows;
    }

    async upsertFlag(input: {
        flag_key: FlagKey;
        scope: FlagScope;
        scope_id?: string;
        value: any; // boolean, number, string, object…
        updated_by?: string;
    }) {
        const scope_id = input.scope === 'global' ? 'global' : (input.scope_id ?? '').trim();
        const json = typeof input.value === 'boolean' ? { bool: input.value } : input.value;

        const sql = `
    INSERT INTO feature_flags (flag_key, scope, scope_id, value_json, updated_by)
    VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (flag_key, scope, scope_id)
    DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by, updated_at = now()
    RETURNING *;
  `;
        const { rows } = await pool.query(sql, [
            input.flag_key, input.scope, scope_id, json, input.updated_by ?? null
        ]);
        return rows[0] as FeatureFlagRow;
    }

    async listAllowedUnidades(q?: string): Promise<UnidadAllow[]> {
        const params: any[] = [];
        const whereQ = `
    AND (
      $1::text IS NULL
      OR um.cluesimb ILIKE '%'||$1||'%'
      OR uma.alias_dash ILIKE '%'||$1||'%'
      OR um.nombre ILIKE '%'||$1||'%'
    )
  `;
        params.push(q ?? null);

        const sql = `
    WITH allow AS (
      SELECT jsonb_array_elements_text(
               COALESCE(
                 CASE WHEN jsonb_typeof(value_json)='object' THEN (value_json->'list')
                      ELSE value_json
                 END,
                 '[]'::jsonb
               )
             ) AS alias_dash
      FROM feature_flags
      WHERE flag_key='CLUES_EXISTENCIAS_ALLOWLIST' AND scope='global'
    )
    SELECT um.cluesimb, um.nombre, uma.alias_dash
    FROM unidad_medica um
    JOIN unidad_medica_alias uma ON uma.unidad_medica_id = um.id
    JOIN allow a ON a.alias_dash = uma.alias_dash
    WHERE uma.alias_dash IS NOT NULL
    ${whereQ}
    ORDER BY uma.alias_dash, um.nombre
    LIMIT 100;
  `;
        const { rows } = await pool.query(sql, params);
        return rows as UnidadAllow[];
    }
}

export default FeatureFlagsService;
