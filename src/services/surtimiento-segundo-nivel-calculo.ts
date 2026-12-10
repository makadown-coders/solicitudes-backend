import { HomologoEdgeRow } from '../models/homologos/HomologoEdgeRow';
import {
  Almacen2N,
  Cabecera2N,
  ConsultaSurtimiento2N,
  Detalle2N,
  FilaSurtimiento2N,
  Hospital2N,
  InformeSurtimiento2N,
  RecepcionCita2N,
  SalidaSas2N,
  SustitucionPotencial2N,
} from '../models/solicitudes/segundo-nivel/SurtimientoSegundoNivel';

function citaCanceladaOContradictoria(c: RecepcionCita2N): string | null {
  const est = String(c.estatus ?? '').trim().toUpperCase();
  if (est.includes('CANCEL') || est.includes('RECHAZ') || est.includes('ANULAD')) {
    return `Cita ${c.citaId} (${c.ordenSuministro || 'sin orden'}) excluida por estatus incompatible (${c.estatus}).`;
  }
  if (c.recibido === false) {
    return `Cita ${c.citaId} (${c.ordenSuministro || 'sin orden'}) excluida por condición contradictoria (recibido=false con piezas recibidas > 0).`;
  }
  if (!c.resolucionUnica || !c.destino) {
    return `Cita ${c.citaId} (${c.cluesDestino || 'sin CLUES'}) excluida por destino hospitalario ambiguo o no resuelto.`;
  }
  return null;
}

export function conciliarSegundoNivel(
  q: ConsultaSurtimiento2N,
  corte: string,
  hospitales: Hospital2N[],
  almacenes: Almacen2N[],
  cabeceras: Cabecera2N[],
  detalles: Detalle2N[],
  salidasSas: SalidaSas2N[],
  recepcionesCita: RecepcionCita2N[]
): InformeSurtimiento2N {
  const avisos = new Set<string>();
  const limitacionesTemporales: string[] = [];
  const hospPorId = new Map(hospitales.map(h => [h.id, h]));
  const hospPorClues = new Map(hospitales.map(h => [h.clues, h]));
  const almacenIds = new Set(
    q.zonas.map(z => almacenes.find(a => a.zonas.includes(z))?.id).filter((id): id is number => id != null)
  );

  // 1. Solicitudes V2 dentro de Ventana A
  const grupos = new Map<string, Cabecera2N[]>();
  const cabPorId = new Map<string, Cabecera2N>();
  for (const c of cabeceras) {
    if (c.origen !== 'SOLICITUDES_V2') continue;
    if (c.fecha < q.ventanaSolicitudes.desde || c.fecha > q.ventanaSolicitudes.hasta) continue;
    if (!hospPorClues.has(c.clues)) continue;
    const arr = grupos.get(c.clues) ?? [];
    arr.push(c);
    grupos.set(c.clues, arr);
    cabPorId.set(c.id, c);
  }

  for (const [clues, lista] of grupos) {
    if (lista.length > 1) {
      avisos.add(`${clues} · ${lista.length} solicitudes V2 acumuladas en Ventana A. Posible reenvío o corrección; se conservaron todos los registros.`);
    }
    const ciclos = new Set(lista.map(c => (c.periodo || 'Sin periodo').trim().toLowerCase()));
    if (ciclos.size > 1) {
      limitacionesTemporales.push(`${clues} incluye solicitudes de ${ciclos.size} ciclos; el abastecimiento no se atribuye causalmente a un folio específico.`);
    }
  }

  const filas = new Map<string, FilaSurtimiento2N>();
  function getFila(h: Hospital2N, clave: string, tipoInsumo = 'SIN CLASIFICAR'): FilaSurtimiento2N {
    const key = `${h.clues}|${clave}`;
    let f = filas.get(key);
    if (!f) {
      f = {
        tieneMovimientoSas: false,
        tieneMovimientoCita: false,
        solicitudIds: [],
        solicitudes: [],
        clues: h.clues,
        nombre: h.nombre,
        municipio: h.municipio,
        jurisdiccion: h.jurisdiccion || 'SIN JURISDICCION',
        clave,
        descripcion: '',
        tipoInsumo,
        solicitado: null,
        surtidoSas: 0,
        recibidoCita: 0,
        surtidoTotal: 0,
        cubierto: null,
        pendiente: null,
        excedente: null,
        cobertura: null,
        relacion: null,
        estado: '',
      };
      filas.set(key, f);
    }
    return f;
  }

  const conDetalle = new Set<string>();
  for (const d of detalles) {
    const cab = cabPorId.get(d.id);
    if (!cab) continue;
    const h = hospPorClues.get(cab.clues);
    if (!h) continue;
    conDetalle.add(d.id);
    const clave = d.clave.trim().toUpperCase();
    const f = getFila(h, clave, d.tipoInsumo || 'SIN CLASIFICAR');
    f.solicitudIds.push(d.id);
    f.solicitudes.push({ id: cab.id, fecha: cab.fecha, periodo: cab.periodo, tipo: cab.tipo });
    f.solicitado = (f.solicitado ?? 0) + d.cantidad;
    if (!f.descripcion && d.descripcion) f.descripcion = d.descripcion;
    if (d.tipoInsumo && f.tipoInsumo === 'SIN CLASIFICAR') f.tipoInsumo = d.tipoInsumo;
    if (d.invalido || !clave) f.estado = 'Detalle de solicitud por validar';
  }
  for (const [id, cab] of cabPorId) {
    if (!conDetalle.has(id)) avisos.add(`${cab.clues} · Solicitud V2 sin renglones: ${id}`);
  }

  // 2. Salidas SAS dentro de Ventana B (filtradas por zonas seleccionadas)
  const observadasSas = new Set<number>();
  for (const s of salidasSas) {
    if (!s.origen || !almacenIds.has(s.origen)) continue;
    if (!s.dia || s.dia < q.ventanaSalidas.desde || s.dia > q.ventanaSalidas.hasta) continue;
    observadasSas.add(s.origen);
    const h = s.destino ? hospPorId.get(s.destino) : undefined;
    if (!h) continue;
    const clave = s.clave.trim().toUpperCase();
    if (!clave || !h.unico) continue;
    const f = getFila(h, clave);
    f.tieneMovimientoSas = true;
    if (!f.descripcion && s.descripcion) f.descripcion = s.descripcion;
    if (s.invalidas) {
      avisos.add(`${h.clues} · ${clave} · ${s.dia} · almacén ${s.origen} · cantidades SAS inválidas excluidas: ${s.invalidas}`);
      f.estado = 'Cantidad SAS por validar';
    }
    if (s.cantidad !== null && Number.isFinite(s.cantidad)) {
      f.surtidoSas += s.cantidad;
    }
  }
  for (const z of q.zonas) {
    const alm = almacenes.find(a => a.zonas.includes(z));
    if (!alm || !observadasSas.has(alm.id)) {
      avisos.add(`${z} · Sin salidas SAS observadas en Ventana B (${q.ventanaSalidas.desde} a ${q.ventanaSalidas.hasta}).`);
    }
  }

  // 3. Recepciones efectivas de public.citas dentro de Ventana B (independientes del filtro de almacén SAS)
  const citasProcesadas = new Set<number>();
  for (const c of recepcionesCita) {
    if (citasProcesadas.has(c.citaId)) continue;
    citasProcesadas.add(c.citaId);
    if (!c.fechaRecepcionMax || c.fechaRecepcionMax < q.ventanaSalidas.desde || c.fechaRecepcionMax > q.ventanaSalidas.hasta) continue;
    if (c.pzasRecibidas === null || !Number.isFinite(c.pzasRecibidas) || c.pzasRecibidas <= 0) continue;
    const motivoExcl = citaCanceladaOContradictoria(c);
    if (motivoExcl) {
      avisos.add(motivoExcl);
      continue;
    }
    const h = hospPorId.get(c.destino!);
    if (!h || !h.unico) {
      avisos.add(`Cita ${c.citaId} (${c.cluesDestino}) excluida: destino no corresponde a un hospital único.`);
      continue;
    }
    const clave = c.clave.trim().toUpperCase();
    if (!clave) continue;
    const f = getFila(h, clave);
    f.tieneMovimientoCita = true;
    if (!f.descripcion && c.descripcion) f.descripcion = c.descripcion;
    f.recibidoCita += c.pzasRecibidas;
  }

  // 4. Conciliación y cobertura
  const filasPedido: FilaSurtimiento2N[] = [];
  const sinSolicitud: FilaSurtimiento2N[] = [];
  for (const f of filas.values()) {
    f.surtidoTotal = f.surtidoSas + f.recibidoCita;
    if (!hospPorClues.get(f.clues)?.unico) f.estado = 'CLUES ambigua';
    if (f.solicitado === null && !f.estado) f.estado = 'Abastecimiento sin solicitud V2 identificada';
    if (!f.estado && f.solicitado === 0) f.estado = 'Solicitud en cero';
    if (!f.estado && f.solicitado !== null && f.solicitado > 0) {
      f.cubierto = Math.min(f.solicitado, Math.max(f.surtidoTotal, 0));
      f.pendiente = Math.max(f.solicitado - f.cubierto, 0);
      f.excedente = Math.max(f.surtidoTotal - f.solicitado, 0);
      f.cobertura = (100 * f.cubierto) / f.solicitado;
      f.relacion = (100 * f.surtidoTotal) / f.solicitado;
      const sinMov = !f.tieneMovimientoSas && !f.tieneMovimientoCita;
      f.estado = sinMov ? 'Sin abastecimiento registrado al corte'
        : f.surtidoTotal < 0 ? 'Surtido neto negativo'
        : f.surtidoTotal === 0 ? 'Surtido neto cero'
        : f.excedente > 0 ? 'Excedente'
        : f.pendiente > 0 ? 'Parcial'
        : 'Cubierta';
    }
    (f.solicitado === null ? sinSolicitud : filasPedido).push(f);
  }

  const ordenar = (a: FilaSurtimiento2N, b: FilaSurtimiento2N) =>
    a.jurisdiccion.localeCompare(b.jurisdiccion, 'es')
    || a.municipio.localeCompare(b.municipio, 'es')
    || a.nombre.localeCompare(b.nombre, 'es')
    || a.clues.localeCompare(b.clues)
    || a.clave.localeCompare(b.clave);

  filasPedido.sort(ordenar);
  sinSolicitud.sort(ordenar);

  return {
    corte,
    ventanaSolicitudes: q.ventanaSolicitudes,
    ventanaSalidas: q.ventanaSalidas,
    zonas: q.zonas,
    almacenes,
    filas: filasPedido,
    sinSolicitud,
    sustituciones: [],
    incidencias: [...avisos],
    limitacionesTemporales,
  };
}

export function detectarSustituciones2N(
  informe: InformeSurtimiento2N,
  relaciones: HomologoEdgeRow[]
): SustitucionPotencial2N[] {
  const faltantes = informe.filas.filter(f => f.pendiente !== null && f.pendiente > 0 && !!f.clave);
  const disponibles = new Map<string, FilaSurtimiento2N>();
  for (const f of informe.sinSolicitud) {
    if (f.clave && Number.isFinite(f.surtidoTotal) && f.surtidoTotal > 0) {
      disponibles.set(`${f.clues}|${f.clave}`, f);
    }
  }

  const directasPorClave = new Map<string, Array<{ candidato: string; factor: number }>>();
  for (const rel of relaciones) {
    if (rel.direccion !== 'FORWARD') continue;
    const factor = Number(rel.factor);
    if (!Number.isFinite(factor) || factor <= 0) continue;
    // Conservar el orden original para elegir la primera relación de un par repetido.
    const directas = directasPorClave.get(rel.claveConsultada) ?? [];
    directas.push({ candidato: rel.candidato, factor });
    directasPorClave.set(rel.claveConsultada, directas);
  }
  const candidatos: Array<{ faltante: FilaSurtimiento2N; sustituta: FilaSurtimiento2N; factor: number }> = [];
  const vistos = new Set<string>();
  for (const faltante of faltantes) {
    for (const rel of directasPorClave.get(faltante.clave) ?? []) {
      const sustituta = disponibles.get(`${faltante.clues}|${rel.candidato}`);
      if (!sustituta) continue;
      const id = `${faltante.clues}|${faltante.clave}|${rel.candidato}`;
      if (vistos.has(id)) continue;
      vistos.add(id);
      candidatos.push({ faltante, sustituta, factor: rel.factor });
    }
  }

  const porFaltante = new Map<string, Set<string>>();
  const porSustituta = new Map<string, Set<string>>();
  for (const c of candidatos) {
    const idF = `${c.faltante.clues}|${c.faltante.clave}`;
    const idS = `${c.faltante.clues}|${c.sustituta.clave}`;
    porFaltante.set(idF, (porFaltante.get(idF) ?? new Set()).add(c.sustituta.clave));
    porSustituta.set(idS, (porSustituta.get(idS) ?? new Set()).add(c.faltante.clave));
  }

  return candidatos.map(({ faltante, sustituta, factor }) => {
    const multiples = (porFaltante.get(`${faltante.clues}|${faltante.clave}`)?.size ?? 0) > 1;
    const compartida = (porSustituta.get(`${faltante.clues}|${sustituta.clave}`)?.size ?? 0) > 1;
    const cantidadEquivalente = sustituta.surtidoTotal / factor;
    const fuente: SustitucionPotencial2N['fuente'] =
      sustituta.tieneMovimientoSas && sustituta.tieneMovimientoCita ? 'SAS + CITAS'
        : sustituta.tieneMovimientoCita ? 'CITAS'
        : 'SAS';
    const estado: SustitucionPotencial2N['estado'] = multiples && compartida ? 'Múltiples candidatos y sustituta compartida'
      : multiples ? 'Múltiples candidatos'
      : compartida ? 'Sustituta para varios faltantes'
      : 'Relación única';
    return {
      municipio: faltante.municipio,
      jurisdiccion: faltante.jurisdiccion,
      nombre: faltante.nombre,
      clues: faltante.clues,
      claveSolicitada: faltante.clave,
      descripcionSolicitada: faltante.descripcion,
      pendienteDirecto: faltante.pendiente!,
      claveSustituta: sustituta.clave,
      descripcionSustituta: sustituta.descripcion,
      fuente,
      cantidadSustituta: sustituta.surtidoTotal,
      factor,
      cantidadEquivalente,
      potencialAplicable: Math.min(faltante.pendiente!, cantidadEquivalente),
      estado,
      ambigua: multiples || compartida,
    };
  }).sort((a, b) =>
    a.municipio.localeCompare(b.municipio, 'es')
    || a.nombre.localeCompare(b.nombre, 'es')
    || a.claveSolicitada.localeCompare(b.claveSolicitada)
    || a.claveSustituta.localeCompare(b.claveSustituta)
  );
}
