export type ConcentradoSegundoNivelV2Input = {
  desde?: unknown;
  hasta?: unknown;
  jurisdiccion?: unknown;
  municipio?: unknown;
  clues?: unknown;
  search?: unknown;
  clave?: unknown;
  tipoInsumo?: unknown;
  page?: unknown;
  pageSize?: unknown;
  export?: boolean;
};

export type ConcentradoSegundoNivelV2Row = {
  jurisdiccion: string;
  municipio: string;
  unidad: string;
  cluesimb: string;
  clave: string;
  descripcion: string | null;
  presentacion: string | null;
  tipoInsumo: string;
  solicitudes: number;
  piezas: number;
  primeraSolicitud: string;
  ultimaSolicitud: string;
};

export type ConcentradoSegundoNivelV2Response = {
  mode: 'concentrado-segundo-nivel-v2';
  window: {
    desde: string;
    hasta: string;
    dias: number;
    zonaHoraria: 'America/Tijuana';
  };
  page: number;
  pageSize: number;
  total: number;
  truncated?: boolean;
  resumen: {
    hospitales: number;
    solicitudes: number;
    clavesDistintas: number;
    piezas: number;
  };
  filtrosDisponibles: {
    jurisdicciones: string[];
    municipios: string[];
    tiposInsumo: string[];
  };
  data: ConcentradoSegundoNivelV2Row[];
};

export type AlmacenReferencia2N = 'AZM' | 'AZT' | 'AZE' | null;

export type MatrizDistribucionSegundoNivelRow = {
  jurisdiccion: string;
  municipio: string;
  unidad: string;
  cluesimb: string;
  clave: string;
  descripcion: string | null;
  presentacion: string | null;
  tipoInsumo: string;
  solicitudes: number;
  piezas: number;
  almacenReferencia: AlmacenReferencia2N;
  existenciaDisponible: number | null;
  distribucionPotencial: number | null;
  faltanteEstimado: number | null;
  coberturaPotencial: number | null;
  homologoInformativo: {
    clave: string;
    factor: number;
    existenciaReferencia: number | null;
  } | null;
  observaciones: string;
};

export type MatrizDistribucionSegundoNivelResponse = {
  mode: 'matriz-distribucion-segundo-nivel-v2';
  window: {
    desde: string;
    hasta: string;
    dias: number;
    zonaHoraria: 'America/Tijuana';
  };
  generadoEn: string;
  snapshotExistencias: string | null;
  filas: MatrizDistribucionSegundoNivelRow[];
};
