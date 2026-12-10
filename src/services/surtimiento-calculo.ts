import { Almacen, Cabecera, Centro, Consulta, Despacho, Detalle, Fila, Informe, SustitucionPotencial } from '../models/solicitudes/primer-nivel/Surtimiento';
import { HomologoEdgeRow } from '../models/homologos/HomologoEdgeRow';

const meses = 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split(' ');
export function mesPedido(texto: string): string | null {
  const t = (texto || '').trim().toLowerCase().replace(/\s+/g,' ');
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(t)) return t;
  const m = /^(?:(\d{1,2})\s*-\s*(\d{1,2}) )?([a-z]+) (?:de )?(\d{4})$/.exec(t);
  if (!m) return null;
  const n = meses.indexOf(m[3])+1;
  if (!n || (m[1] && (+m[1]<1 || +m[1]>+m[2] || +m[2]>new Date(Date.UTC(+m[4],n,0)).getUTCDate()))) return null;
  return m[4]+'-'+String(n).padStart(2,'0');
}

export function rangoUltimos30(corte: string): {desde:string;hasta:string} {
  const fin=new Date(corte+'T00:00:00Z');
  const inicio=new Date(fin); inicio.setUTCDate(inicio.getUTCDate()-29);
  return {desde:inicio.toISOString().slice(0,10),hasta:corte};
}

export function cabeceraElegible(q: Consulta, c: Cabecera): boolean {
  return !!q.ventanaSolicitudes?.desde
    && !!q.ventanaSolicitudes?.hasta
    && c.fecha >= q.ventanaSolicitudes.desde
    && c.fecha <= q.ventanaSolicitudes.hasta;
}

export function conciliar(q: Consulta, corte: string, centros: Centro[], almacenes: Almacen[], cab: Cabecera[], detalle: Detalle[], salidas: Despacho[]): Informe {
  const ventanas = q.ventanas ?? q.zonas.map(zona => ({
    zona,
    desde: q.ventanaSalidas.desde,
    hasta: q.ventanaSalidas.hasta,
    almacenId: almacenes.find(a => a.zonas.includes(zona))?.id,
  }));
  const almacenIds = new Set(ventanas.map(v => v.almacenId).filter((id): id is number => id != null));
  const avisos = new Set<string>();
  const grupos = new Map<string, Cabecera[]>();
  const centrosPorId = new Map(centros.map(u => [u.id, u]));
  const centrosPorClues = new Map(centros.map(u => [u.clues, u]));
  for (const c of cab) {
    if (!cabeceraElegible(q, c)) continue;
    const lista = grupos.get(c.clues) || []; lista.push(c); grupos.set(c.clues, lista);
  }
  const filas = new Map<string, Fila>();
  const cabPorId = new Map<string, string>();
  const cabecerasPorId = new Map(cab.map(c => [c.id, c]));
  const limitacionesTemporales: string[] = [];
  for (const [clues, lista] of grupos) {
    for (const c of lista) cabPorId.set(c.id, clues);
    if (lista.length > 1) avisos.add(clues + ' · ' + lista.length + ' solicitudes acumuladas. Posible reexportación o corrección; se incluyeron todos los registros del periodo.');
    const ciclos = new Set(lista.map(c => (c.periodo || 'Sin periodo').trim().toLowerCase()));
    if (ciclos.size > 1) limitacionesTemporales.push(clues + ' incluye solicitudes de ' + ciclos.size + ' ciclos; las salidas no pueden atribuirse definitivamente a una cabecera.');
  }
  function fila(u: Centro, clave: string): Fila {
    const key = JSON.stringify([u.clues,clave]);
    let f=filas.get(key);
    if (!f) { f={tieneMovimiento:false,solicitudIds:[],solicitudes:[],clues:u.clues,nombre:u.nombre,municipio:u.municipio,jurisdiccion:u.jurisdiccion||'N/D',clave,descripcion:'',solicitado:null,surtido:0,pendiente:null,excedente:null,cobertura:null,relacion:null,estado:''}; filas.set(key,f); }
    return f;
  }
  const conDetalle = new Set<string>();
  for (const d of detalle) {
    const clues = cabPorId.get(d.id);
    if (!clues) continue;
    conDetalle.add(d.id);
    const f = fila(centrosPorClues.get(clues)!, d.clave);
    f.solicitudIds.push(d.id); // El servicio entrega un detalle agregado por cabecera y clave.
    const cabecera=cabecerasPorId.get(d.id);
    if(cabecera) f.solicitudes.push({id:cabecera.id,fecha:cabecera.fecha,periodo:cabecera.periodo,tipo:cabecera.tipo});
    f.solicitado = (f.solicitado ?? 0) + d.cantidad;
    f.descripcion = d.descripcion;
    if (d.invalido || !d.clave) f.estado='Detalle de solicitud por validar';
  }
  for (const [id,clues] of cabPorId) if (!conDetalle.has(id)) avisos.add(clues+' · Pedido sin renglones: '+id);
  const conSalida = new Set<Fila>();
  const observadas = new Set<number>();
  const origenDudoso=new Set<string>();
  const ultimaFecha=new Map<number,string>();
  for (const s of salidas) {
    if (!s.origen) { origenDudoso.add(JSON.stringify([s.destino, s.clave])); avisos.add('Almacén sin identificar · destino ' + (s.destino ?? 'desconocido') + ' · ' + s.dia + ' · ' + s.clave); continue; }
    if (!almacenIds.has(s.origen)) continue;
    if (!s.dia) {
      avisos.add('Salida sin fecha, fuera del cálculo · almacén ' + s.origen + ' · destino ' + (s.destino ?? 'desconocido') + ' · ' + (s.clave || 'sin clave'));
      continue;
    }
    if (s.dia < q.ventanaSalidas.desde || s.dia > q.ventanaSalidas.hasta) continue;
    observadas.add(s.origen);
    if(s.dia>(ultimaFecha.get(s.origen)||'')) ultimaFecha.set(s.origen,s.dia);
    const u=centrosPorId.get(s.destino!);
    if (!u) { if (!s.identificado || s.centro) avisos.add('Destino por validar · ID '+(s.destino??'ausente')+' · almacén '+s.origen+' · '+s.dia+' · '+s.clave); continue; }
    if (!s.clave || !u.unico) {
      avisos.add((!s.clave?'Clave SAS ausente':'CLUES ambigua')+' · destino '+u.id+' · almacén '+s.origen+' · '+s.dia);
      continue;
    }
    const f=fila(u,s.clave);
    f.tieneMovimiento=true;
    if (!f.descripcion) f.descripcion=s.descripcion;
    if (s.invalidas) {
      avisos.add(u.clues+' · '+s.clave+' · '+s.dia+' · almacén '+s.origen+' · cantidades inválidas excluidas: '+s.invalidas);
      f.estado='Cantidad SAS por validar';
    }
    if (s.cantidad !== null && Number.isFinite(s.cantidad)) {
      conSalida.add(f);
      f.surtido+=s.cantidad;
    }
  }
  const faltan = ventanas.some(v => !v.almacenId || !observadas.has(v.almacenId));
  for (const v of ventanas) if (!v.almacenId || !observadas.has(v.almacenId)) avisos.add(v.zona + ' · ' + (v.almacenId ? 'Sin movimientos observados en la ventana' : 'Seleccione el almacén institucional'));
  const parcial = ventanas.some(v => v.hasta > corte || (ultimaFecha.get(v.almacenId!) || '') < v.hasta);
  for (const v of ventanas) if (v.almacenId && observadas.has(v.almacenId)) avisos.add(v.zona + ' · Última salida observada: ' + ultimaFecha.get(v.almacenId) + '. Cierre de carga sin confirmar.');
  const filasPedido: Fila[] = [], sinSolicitud: Fila[] = [];
  for (const f of filas.values()) {
    if (!centrosPorClues.get(f.clues)?.unico) f.estado = 'CLUES ambigua';
    else if (origenDudoso.has(JSON.stringify([centrosPorClues.get(f.clues)?.id, f.clave]))) f.estado = 'Almacén de origen por validar';
    if (f.solicitado === null && !f.estado) f.estado = 'Salida sin solicitud identificada';
    if (!f.estado && f.solicitado === 0) f.estado = 'Solicitud en cero';
    if (!f.estado && f.solicitado !== null && f.solicitado > 0) {
      f.pendiente = Math.max(f.solicitado - f.surtido, 0); f.excedente = Math.max(f.surtido - f.solicitado, 0);
      f.relacion = 100 * f.surtido / f.solicitado; f.cobertura = 100 * Math.min(Math.max(f.surtido, 0), f.solicitado) / f.solicitado;
      f.estado = !conSalida.has(f) ? (parcial ? 'Sin salida registrada al corte · ventana parcial' : 'Sin salida registrada al corte') : f.surtido === 0 ? 'Surtido neto cero' : f.surtido < 0 ? 'Surtido neto negativo' : f.excedente ? 'Excedente' : f.pendiente ? 'Parcial' : 'Cubierta';
    }
    if (faltan && f.cobertura !== null) f.estado += ' · información SAS incompleta';
    if (f.estado.includes('validar') || f.estado === 'CLUES ambigua') avisos.add(f.clues + ' · ' + f.clave + ' · ' + f.estado);
    (f.solicitado === null ? sinSolicitud : filasPedido).push(f);
  }
  return {
    corte,
    ventanaSolicitudes: q.ventanaSolicitudes,
    ventanaSalidas: q.ventanaSalidas,
    zonas: q.zonas,
    solicitudesDesde: q.ventanaSolicitudes.desde,
    solicitudesHasta: q.ventanaSolicitudes.hasta,
    almacenes,
    filas: filasPedido,
    sinSolicitud,
    incidencias: [...avisos],
    limitacionesTemporales,
    ventanas,
    sustituciones: [],
  };
}

export function detectarSustituciones(informe: Informe, relaciones: HomologoEdgeRow[]): SustitucionPotencial[] {
  const faltantes = informe.filas.filter(f => f.pendiente !== null && f.pendiente > 0 && !!f.clave);
  const salidas = new Map<string,Fila>();
  for (const f of informe.sinSolicitud) {
    if (f.clave && Number.isFinite(f.surtido) && f.surtido > 0) {
      salidas.set(JSON.stringify([f.clues,f.clave]),f);
    }
  }

  const directasPorClave = new Map<string, Array<{ candidato: string; factor: number }>>();
  for (const relacion of relaciones) {
    if (relacion.direccion !== 'FORWARD') continue;
    const factor = Number(relacion.factor);
    if (!Number.isFinite(factor) || factor <= 0) continue;
    // El orden de entrada determina la primera relación elegible para un par repetido.
    const directas = directasPorClave.get(relacion.claveConsultada) ?? [];
    directas.push({ candidato: relacion.candidato, factor });
    directasPorClave.set(relacion.claveConsultada, directas);
  }
  const candidatos: Array<{faltante:Fila;salida:Fila;factor:number}> = [];
  const vistos = new Set<string>();
  for (const faltante of faltantes) {
    for (const relacion of directasPorClave.get(faltante.clave) ?? []) {
      const salida = salidas.get(JSON.stringify([faltante.clues,relacion.candidato]));
      if (!salida) continue;
      const id = JSON.stringify([faltante.clues,faltante.clave,relacion.candidato]);
      if (vistos.has(id)) continue;
      vistos.add(id);
      candidatos.push({faltante,salida,factor:relacion.factor});
    }
  }

  const porFaltante = new Map<string,Set<string>>();
  const porSustituta = new Map<string,Set<string>>();
  for (const c of candidatos) {
    const idFaltante=JSON.stringify([c.faltante.clues,c.faltante.clave]);
    const idSustituta=JSON.stringify([c.faltante.clues,c.salida.clave]);
    const sustitutas=porFaltante.get(idFaltante)??new Set<string>(); sustitutas.add(c.salida.clave); porFaltante.set(idFaltante,sustitutas);
    const solicitudes=porSustituta.get(idSustituta)??new Set<string>(); solicitudes.add(c.faltante.clave); porSustituta.set(idSustituta,solicitudes);
  }

  return candidatos.map(({faltante,salida,factor}) => {
    const multiples=(porFaltante.get(JSON.stringify([faltante.clues,faltante.clave]))?.size??0)>1;
    const compartida=(porSustituta.get(JSON.stringify([faltante.clues,salida.clave]))?.size??0)>1;
    const cantidadEquivalente=salida.surtido/factor;
    const estado: SustitucionPotencial['estado'] = multiples && compartida ? 'Múltiples candidatos y sustituta compartida'
      : multiples ? 'Múltiples candidatos'
      : compartida ? 'Sustituta para varios faltantes'
      : 'Relación única';
    return {
      municipio:faltante.municipio,jurisdiccion:faltante.jurisdiccion,nombre:faltante.nombre,clues:faltante.clues,
      claveSolicitada:faltante.clave,descripcionSolicitada:faltante.descripcion,
      pendienteDirecto:faltante.pendiente!,claveSustituta:salida.clave,
      descripcionSas:salida.descripcion,cantidadSustituta:salida.surtido,factor,
      cantidadEquivalente,potencialAplicable:Math.min(faltante.pendiente!,cantidadEquivalente),
      estado,ambigua:multiples||compartida
    };
  }).sort((a,b)=>a.municipio.localeCompare(b.municipio)||a.nombre.localeCompare(b.nombre)||
    a.claveSolicitada.localeCompare(b.claveSolicitada)||a.claveSustituta.localeCompare(b.claveSustituta));
}
