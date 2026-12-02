import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

const tipos = new Set(['ethernet', 'wifi', 'mgmt', 'bt', 'other']);
const patronMac = /^(?:[a-f0-9]{12}|[a-f0-9]{2}(?:([:-])[a-f0-9]{2})(?:\1[a-f0-9]{2}){4})$/i;

interface NicCampos {
  mac: string;
  iface_name: string | null;
  kind: string | null;
  en_uso: boolean | null;
}

export interface NicPersistida extends NicCampos {
  id: string;
  mac_norm: string;
}

interface NicEntrada extends Partial<NicCampos> {
  id?: string;
}

export class NicInvalida extends Error {}
export class RevisionNicsDesactualizada extends Error {
  constructor() {
    super('Las interfaces de red cambiaron. Consulte el detalle actualizado antes de guardar.');
  }
}

export const CONSULTA_NICS = `
  SELECT id::text AS id, iface_name, kind, mac, mac_norm, en_uso, creado_en
  FROM dispositivo_nic WHERE dispositivo_id = $1
  ORDER BY en_uso DESC, id::bigint
`;

export function revisionNics(nics: NicPersistida[]): string {
  const filas = [...nics].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .map(({ id, mac, mac_norm, iface_name, kind, en_uso }) => [id, mac, mac_norm, iface_name, kind, en_uso]);
  return createHash('sha256').update(JSON.stringify(filas)).digest('hex');
}

function idCanonico(valor: unknown): string {
  const id = typeof valor === 'number' && Number.isSafeInteger(valor) ? String(valor) : valor;
  if (typeof id !== 'string' || !/^[1-9][0-9]{0,18}$/.test(id)
      || (id.length === 19 && id > '9223372036854775807')) {
    throw new NicInvalida('El ID de interfaz debe ser un entero positivo válido.');
  }
  return id;
}

export function validarSolicitudNics(nics: unknown, revision: unknown): NicEntrada[] | null {
  if (nics == null) return null;
  if (!Array.isArray(nics)) throw new NicInvalida('nics debe ser un arreglo o null.');
  if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) {
    throw new NicInvalida('expected_nics_revision debe contener la revisión del detalle.');
  }
  const ids = new Set<string>();
  return nics.map((fila, i) => {
    if (!fila || typeof fila !== 'object' || Array.isArray(fila)) {
      throw new NicInvalida(`Interfaz ${i + 1}: se esperaba un objeto.`);
    }
    const { id, mac, iface_name, kind, en_uso } = fila;
    const clave = id == null ? undefined : idCanonico(id);
    if (clave && ids.has(clave)) throw new NicInvalida('La colección contiene un ID de interfaz repetido.');
    if (clave) ids.add(clave);
    if ((mac !== undefined || !clave) && (typeof mac !== 'string' || !patronMac.test(mac.trim()))) {
      throw new NicInvalida(`Interfaz ${i + 1}: dirección MAC inválida.`);
    }
    if (iface_name != null && typeof iface_name !== 'string') {
      throw new NicInvalida(`Interfaz ${i + 1}: iface_name debe ser texto o null.`);
    }
    if (kind != null && !tipos.has(kind)) throw new NicInvalida(`Interfaz ${i + 1}: kind inválido.`);
    if (en_uso != null && typeof en_uso !== 'boolean') {
      throw new NicInvalida(`Interfaz ${i + 1}: en_uso debe ser booleano o null.`);
    }
    return { id: clave, mac: mac?.trim(), iface_name, kind, en_uso };
  });
}

export function planificarNics(actuales: NicPersistida[], entradas: NicEntrada[]) {
  const porId = new Map(actuales.map((nic) => [nic.id, nic]));
  const porMac = new Map(actuales.map((nic) => [nic.mac_norm, nic.id]));
  const conservadas = new Set<string>();
  const macs = new Set<string>();
  const altas: NicCampos[] = [];
  const cambios: (NicCampos & { id: string })[] = [];
  for (const entrada of entradas) {
    const anterior = entrada.id ? porId.get(entrada.id) : undefined;
    if (entrada.id && !anterior) throw new NicInvalida('Una interfaz indicada no existe o no pertenece a este equipo.');
    const mac = entrada.mac ?? anterior.mac;
    if (!patronMac.test(mac)) throw new NicInvalida('La colección contiene una dirección MAC inválida.');
    const canonica = mac.replace(/[:-]/g, '').toLowerCase();
    if (macs.has(canonica)) throw new NicInvalida('La colección contiene una dirección MAC repetida.');
    macs.add(canonica);
    const titular = porMac.get(canonica);
    if (titular && titular !== entrada.id) {
      throw new NicInvalida('No se puede reasignar una MAC a otra interfaz en el mismo guardado.');
    }
    const nic: NicCampos = {
      mac: anterior?.mac_norm === canonica ? anterior.mac : mac,
      iface_name: entrada.iface_name === undefined ? (anterior?.iface_name ?? null) : entrada.iface_name,
      kind: entrada.kind === undefined ? (anterior ? anterior.kind : 'ethernet') : entrada.kind,
      en_uso: entrada.en_uso === undefined ? (anterior ? anterior.en_uso : false) : entrada.en_uso,
    };
    if (!anterior) altas.push(nic);
    else {
      conservadas.add(anterior.id);
      if (nic.mac !== anterior.mac || nic.iface_name !== anterior.iface_name ||
          nic.kind !== anterior.kind || nic.en_uso !== anterior.en_uso) {
        cambios.push({ id: anterior.id, ...nic });
      }
    }
  }
  return { altas, cambios, bajas: actuales.filter(({ id }) => !conservadas.has(id)).map(({ id }) => id) };
}

export async function aplicarPlanNics(client: PoolClient, dispositivoId: number, plan: ReturnType<typeof planificarNics>) {
  for (const nic of plan.cambios) {
    await client.query(
      'UPDATE dispositivo_nic SET mac=$3, iface_name=$4, kind=$5, en_uso=$6 WHERE dispositivo_id=$1 AND id=$2',
      [dispositivoId, nic.id, nic.mac, nic.iface_name, nic.kind, nic.en_uso],
    );
  }
  for (const nic of plan.altas) {
    await client.query(
      'INSERT INTO dispositivo_nic(dispositivo_id, mac, iface_name, kind, en_uso) VALUES ($1,$2,$3,$4,$5)',
      [dispositivoId, nic.mac, nic.iface_name, nic.kind, nic.en_uso],
    );
  }
  if (plan.bajas.length) {
    await client.query('DELETE FROM dispositivo_nic WHERE dispositivo_id=$1 AND id = ANY($2::bigint[])',
      [dispositivoId, plan.bajas]);
  }
}
