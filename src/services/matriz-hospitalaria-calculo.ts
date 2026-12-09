export const ALMACENES_MATRIZ = ['AZM', 'AZT', 'AZE'] as const;
export type Almacen = typeof ALMACENES_MATRIZ[number];
export type Jurisdiccion = 'Ensenada' | 'Mexicali' | 'Tijuana';
export type HospitalMatriz = {
  id: number; clues: string; nombre: string; municipio: string;
  jurisdiccion: Jurisdiccion | null; almacen: Almacen | null;
};
export type DemandaMatriz = {
  hospital: HospitalMatriz; clave: string; descripcion: string | null; tipo: string; directa: number;
};
export type SaldoMatriz = { clave: string; almacen: Almacen; saldo: string | number | null };
export type RelacionMatriz = { clave: string; sustituto: string; factor: string };
type Factor = { n: bigint; d: bigint };
type Propuesta = { origen: string; destino: string; faltante: number; factor: string; piezas: number };
type Celda = DemandaMatriz & { cobertura: number | null; faltante: number | null; propuestas: Propuesta[]; notas: string[] };

const normalizar = (s: string) => s.trim().toUpperCase();
const llave = (a: string | number, b: string) => `${a}|${b}`;
const ordenHospital = (a: HospitalMatriz, b: HospitalMatriz) =>
  (a.jurisdiccion ?? '').localeCompare(b.jurisdiccion ?? '', 'es')
  || a.municipio.localeCompare(b.municipio, 'es') || a.nombre.localeCompare(b.nombre, 'es')
  || a.clues.localeCompare(b.clues) || a.id - b.id;

function piezasSeguras(n: number): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('La cantidad de piezas excede la precisión admitida.');
  return n;
}

function factorExacto(texto: string): Factor | null {
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d{1,3}))?$/i.exec(texto.trim());
  if (!m) return null;
  const decimales = m[2] ?? '';
  const escala = decimales.length - Number(m[3] ?? 0);
  const n = BigInt(m[1] + decimales + '0'.repeat(Math.max(0, -escala)));
  const d = BigInt('1' + '0'.repeat(Math.max(0, escala)));
  let a = n, b = d;
  while (b !== BigInt(0)) [a, b] = [b, a % b];
  return { n: n / a, d: d / a };
}

function alcanzable(aristas: Map<string, Set<string>>, desde: string, destino: string): boolean {
  const pendientes = [desde];
  const vistos = new Set<string>();
  while (pendientes.length) {
    const clave = pendientes.pop()!;
    if (clave === destino) return true;
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    pendientes.push(...(aristas.get(clave) ?? []));
  }
  return false;
}

export function calcularMatrizHospitalariaJurisdiccional(
  demandas: DemandaMatriz[], saldos: SaldoMatriz[], relaciones: RelacionMatriz[],
  catalogo: Array<{ clave: string; descripcion: string | null; tipo: string }> = [],
) {
  const saldosPorClave = new Map<string, string | number | null>();
  for (const s of saldos) {
    const key = llave(s.almacen, normalizar(s.clave));
    saldosPorClave.set(key, saldosPorClave.has(key) ? null : s.saldo);
  }
  const fichas = new Map(catalogo.map(ficha => [normalizar(ficha.clave), ficha]));
  const saldo = (almacen: Almacen, clave: string) => {
    const n = saldosPorClave.get(llave(almacen, clave));
    return n != null && Number(n) <= Number.MAX_SAFE_INTEGER ? factorExacto(String(n)) : null;
  };
  const celdas = new Map<string, Celda>();
  for (const demanda of demandas) {
    const clave = normalizar(demanda.clave);
    if (!clave || !demanda.directa) continue;
    piezasSeguras(demanda.directa);
    const key = llave(demanda.hospital.id, clave);
    const previa = celdas.get(key);
    if (previa) previa.directa = piezasSeguras(previa.directa + demanda.directa);
    else celdas.set(key, { ...demanda, clave, cobertura: null, faltante: null, propuestas: [], notas: [] });
  }
  const originales = [...celdas.values()].sort((a, b) => ordenHospital(a.hospital, b.hospital) || a.clave.localeCompare(b.clave));
  const grupos = new Map<string, Celda[]>();
  for (const celda of originales) {
    const { almacen } = celda.hospital;
    if (!almacen) continue;
    const key = llave(almacen, celda.clave);
    const grupo = grupos.get(key) ?? [];
    grupo.push(celda);
    grupos.set(key, grupo);
  }
  const candidatos = new Map<string, Map<string, Factor | null>>();
  const registrar = (origen: string, destino: string, factor: Factor) => {
    const destinos = candidatos.get(origen) ?? new Map<string, Factor | null>();
    const previo = destinos.get(destino);
    if (previo === undefined) destinos.set(destino, factor);
    else if (previo && previo.n * factor.d !== factor.n * previo.d) destinos.set(destino, null);
    candidatos.set(origen, destinos);
  };
  for (const relacion of relaciones) {
    const origen = normalizar(relacion.clave), destino = normalizar(relacion.sustituto);
    const factor = factorExacto(relacion.factor);
    if (!factor || factor.n === BigInt(0) || !origen || !destino || origen === destino) continue;
    registrar(origen, destino, factor);
    registrar(destino, origen, { n: factor.d, d: factor.n });
  }
  const grafos = new Map<Almacen, Map<string, Set<string>>>();
  for (const [, grupo] of [...grupos].sort(([a], [b]) => a.localeCompare(b))) {
    const { clave, hospital: { almacen } } = grupo[0];
    const disponible = saldo(almacen!, clave);
    if (disponible === null) continue;
    const demanda = grupo.reduce((s, c) => s + BigInt(c.directa), BigInt(0));
    const cobertura = disponible.n / disponible.d;
    const repartir = cobertura < demanda ? cobertura : demanda;
    const cuotas = grupo.map((celda, orden) => {
      const ponderada = repartir * BigInt(celda.directa);
      return { celda, orden, base: ponderada / demanda, residuo: ponderada % demanda };
    });
    let resto = Number(repartir - cuotas.reduce((s, c) => s + c.base, BigInt(0)));
    cuotas.sort((a, b) => a.residuo === b.residuo ? a.orden - b.orden : a.residuo > b.residuo ? -1 : 1);
    for (const cuota of cuotas) {
      cuota.celda.cobertura = Number(cuota.base);
      if (resto > 0) {
        cuota.celda.cobertura++;
        resto--;
      }
      cuota.celda.faltante = cuota.celda.directa - cuota.celda.cobertura;
    }
    const faltantes = grupo.filter(c => c.faltante! > 0);
    if (!faltantes.length) continue;
    const opciones: Array<{ destino: string; factor: Factor; cobertura: Factor }> = [];
    for (const [destino, factor] of candidatos.get(clave) ?? []) {
      if (!factor) {
        faltantes.forEach(c => c.notas.push(`Factores contradictorios para ${clave} → ${destino}; revisar.`));
        continue;
      }
      const cantidad = saldo(almacen!, destino);
      if (cantidad && cantidad.n > BigInt(0)) {
        opciones.push({ destino, factor, cobertura: { n: cantidad.n * factor.d, d: cantidad.d * factor.n } });
      }
    }
    opciones.sort((a, b) => {
      const x = a.cobertura.n * b.cobertura.d;
      const y = b.cobertura.n * a.cobertura.d;
      return x === y ? a.destino.localeCompare(b.destino) : x > y ? -1 : 1;
    });
    const grafo = grafos.get(almacen!) ?? new Map<string, Set<string>>();
    grafos.set(almacen!, grafo);
    const opcion = opciones.find(({ destino }) => {
      if (!alcanzable(grafo, destino, clave)) return true;
      faltantes.forEach(c => c.notas.push(`Alternativa ${destino} descartada por ciclo.`));
      return false;
    });
    if (!opcion) continue;
    grafo.set(clave, new Set([opcion.destino]));
    const { n, d } = opcion.factor;
    for (const origen of faltantes) {
      const piezas = piezasSeguras(Number((BigInt(origen.faltante!) * n + d - BigInt(1)) / d));
      const factor = n % d === BigInt(0) ? String(n / d) : `${n}/${d}`;
      const key = llave(origen.hospital.id, opcion.destino);
      const ficha = fichas.get(opcion.destino);
      const destino = celdas.get(key) ?? {
        hospital: origen.hospital, clave: opcion.destino, descripcion: ficha?.descripcion ?? null,
        tipo: ficha?.tipo ?? 'Sin clasificar', directa: 0, cobertura: null, faltante: null, propuestas: [], notas: [],
      };
      destino.propuestas.push({ origen: clave, destino: opcion.destino, faltante: origen.faltante!, factor, piezas });
      celdas.set(key, destino);
      origen.notas.push(`Propuesta a ${opcion.destino}: ${piezas} piezas; faltante ${origen.faltante}; factor ${factor}.`);
    }
  }
  return [...celdas.values()].map(celda => ({
    ...celda,
    sustituta: piezasSeguras(celda.propuestas.reduce((s, p) => s + p.piezas, 0)),
    existencias: Object.fromEntries(ALMACENES_MATRIZ.map(a => {
      const dato = saldosPorClave.get(llave(a, celda.clave));
      return [a, saldo(a, celda.clave) !== null ? Number(dato) : null];
    })) as Record<Almacen, number | null>,
  }));
}
