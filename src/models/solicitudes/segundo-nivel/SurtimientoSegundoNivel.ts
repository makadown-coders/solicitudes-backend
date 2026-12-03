export type ZonaAlmacen2N = 'AZM' | 'AZT' | 'AZE';
export interface RangoFechas2N { desde: string; hasta: string }

export interface ConsultaSurtimiento2N {
  ventanaSolicitudes: RangoFechas2N;
  ventanaSalidas: RangoFechas2N;
  zonas: ZonaAlmacen2N[];
}

export interface Almacen2N {
  id: number;
  nombre: string;
  zonas: ZonaAlmacen2N[];
}

export interface Hospital2N {
  id: number;
  clues: string;
  cluessa: string | null;
  nombre: string;
  municipio: string;
  jurisdiccion: string;
  unico: boolean;
}

export interface Cabecera2N {
  id: string;
  origen: string;
  clues: string;
  periodo: string;
  fecha: string;
  tipo: string;
}

export interface Detalle2N {
  id: string;
  clave: string;
  cantidad: number;
  invalido: boolean;
  descripcion: string;
  tipoInsumo: string;
}

export interface SalidaSas2N {
  origen: number | null;
  destino: number | null;
  clave: string;
  cantidad: number | null;
  invalidas: number;
  dia: string | null;
  descripcion: string;
}

export interface RecepcionCita2N {
  citaId: number;
  ordenSuministro: string | null;
  destino: number | null;
  cluesDestino: string;
  clave: string;
  pzasRecibidas: number | null;
  fechaRecepcionMax: string | null;
  estatus: string | null;
  recibido: boolean | null;
  descripcion: string;
  resolucionUnica: boolean;
}

export interface SolicitudTrazabilidad2N {
  id: string;
  fecha: string;
  periodo: string;
  tipo: string;
}

export interface FilaSurtimiento2N {
  tieneMovimientoSas: boolean;
  tieneMovimientoCita: boolean;
  solicitudIds: string[];
  solicitudes: SolicitudTrazabilidad2N[];
  clues: string;
  nombre: string;
  municipio: string;
  jurisdiccion: string;
  clave: string;
  descripcion: string;
  tipoInsumo: string;
  solicitado: number | null;
  surtidoSas: number;
  recibidoCita: number;
  surtidoTotal: number;
  cubierto: number | null;
  pendiente: number | null;
  excedente: number | null;
  cobertura: number | null;
  relacion: number | null;
  estado: string;
}

export interface SustitucionPotencial2N {
  municipio: string;
  jurisdiccion: string;
  nombre: string;
  clues: string;
  claveSolicitada: string;
  descripcionSolicitada: string;
  pendienteDirecto: number;
  claveSustituta: string;
  descripcionSustituta: string;
  fuente: 'SAS' | 'CITAS' | 'SAS + CITAS';
  cantidadSustituta: number;
  factor: number;
  cantidadEquivalente: number;
  potencialAplicable: number;
  estado: 'Relación única' | 'Múltiples candidatos' | 'Sustituta para varios faltantes' | 'Múltiples candidatos y sustituta compartida';
  ambigua: boolean;
}

export interface InformeSurtimiento2N {
  corte: string;
  ventanaSolicitudes: RangoFechas2N;
  ventanaSalidas: RangoFechas2N;
  zonas: ZonaAlmacen2N[];
  almacenes: Almacen2N[];
  filas: FilaSurtimiento2N[];
  sinSolicitud: FilaSurtimiento2N[];
  sustituciones: SustitucionPotencial2N[];
  incidencias: string[];
  limitacionesTemporales: string[];
}
