import { calculateHaversineKm } from './villavicencio-map.js';

/**
 * Configuración base por defecto de tarifas y recargos adicionales para Villavicencio
 */
export const DEFAULT_TARIFF_CONFIG = {
  baseMinima: 8000,
  kmBaseIncluidos: 2,
  kmAdicional: 2050,
  valorParadaAdicional: 3000,
  recargoCargaPesada: 4000,
  recargoDiligenciaEspera: 4000,
  sectoresEspeciales: [
    { id: 'porfia', nombre: 'Ciudad Porfía', tarifaFija: 12000, kmIncluidos: 5, lat: 4.0842, lng: -73.6635, radioKm: 2.2 },
    { id: 'lamadrid', nombre: 'La Madrid', tarifaFija: 14000, kmIncluidos: 6, lat: 4.0725, lng: -73.6515, radioKm: 2.0 },
    { id: 'amarilo', nombre: 'Hacienda Rosa Blanca / Amarilo', tarifaFija: 11000, kmIncluidos: 4, lat: 4.1112, lng: -73.6238, radioKm: 1.6 },
    { id: 'catama', nombre: 'Catama / La Reliquia', tarifaFija: 11000, kmIncluidos: 4.5, lat: 4.1220, lng: -73.5910, radioKm: 2.0 },
    { id: 'vanguardia', nombre: 'Vanguardia / Aeropuerto', tarifaFija: 12000, kmIncluidos: 5, lat: 4.1700, lng: -73.6120, radioKm: 2.2 },
    { id: 'barcelona', nombre: 'Unillanos Sede Barcelona', tarifaFija: 18000, kmIncluidos: 8, lat: 4.0744, lng: -73.5835, radioKm: 2.5 }
  ]
};

/**
 * Redondea al mil más cercano
 */
export function roundToNearestThousand(amount) {
  return Math.round(Number(amount || 0) / 1000) * 1000;
}

/**
 * Detecta si un punto de origen o destino cae dentro de un Sector Especial configurado
 */
export function detectSpecialSector({ origen, destino, sectores = [] }) {
  if (!Array.isArray(sectores) || sectores.length === 0) return null;

  const normalize = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const textoOrigen = normalize(origen?.textoNormalizado);
  const textoDestino = normalize(destino?.textoNormalizado);

  let matchedSector = null;

  for (const sector of sectores) {
    const sectorName = normalize(sector.nombre);
    const byText =
      (sectorName && textoOrigen.includes(sectorName)) ||
      (sectorName && textoDestino.includes(sectorName));

    let byRadius = false;
    if (sector.lat && sector.lng) {
      const radio = Number(sector.radioKm) || 1.8;
      if (origen?.coords && calculateHaversineKm(origen.coords, { lat: sector.lat, lng: sector.lng }) <= radio) {
        byRadius = true;
      }
      if (destino?.coords && calculateHaversineKm(destino.coords, { lat: sector.lat, lng: sector.lng }) <= radio) {
        byRadius = true;
      }
    }

    if (byText || byRadius) {
      if (!matchedSector || Number(sector.tarifaFija) > Number(matchedSector.tarifaFija)) {
        matchedSector = sector;
      }
    }
  }

  return matchedSector;
}

/**
 * Motor Híbrido de Tarifas + Recargos Adicionales (Paradas, Carga Pesada y Espera)
 */
export function calculateHybridTariff({
  distanciaKm = 0,
  origen = null,
  destino = null,
  tariffConfig = DEFAULT_TARIFF_CONFIG,
  sectorManual = null,
  extras = {}
}) {
  const baseMinima = Number(tariffConfig?.baseMinima ?? DEFAULT_TARIFF_CONFIG.baseMinima);
  const kmBaseIncluidos = Number(tariffConfig?.kmBaseIncluidos ?? DEFAULT_TARIFF_CONFIG.kmBaseIncluidos);
  const kmAdicional = Number(tariffConfig?.kmAdicional ?? DEFAULT_TARIFF_CONFIG.kmAdicional);
  const valorParadaAdicional = Number(tariffConfig?.valorParadaAdicional ?? DEFAULT_TARIFF_CONFIG.valorParadaAdicional);
  const recargoCargaPesadaCfg = Number(tariffConfig?.recargoCargaPesada ?? DEFAULT_TARIFF_CONFIG.recargoCargaPesada);
  const recargoDiligenciaEsperaCfg = Number(tariffConfig?.recargoDiligenciaEspera ?? DEFAULT_TARIFF_CONFIG.recargoDiligenciaEspera);

  const sectores = Array.isArray(tariffConfig?.sectoresEspeciales)
    ? tariffConfig.sectoresEspeciales
    : DEFAULT_TARIFF_CONFIG.sectoresEspeciales;

  const dist = Math.max(0, Number(distanciaKm) || 0);

  // 1. Cálculo base por distancia
  const kmExtraEstandar = Math.max(0, dist - kmBaseIncluidos);
  const tarifaDistanciaBruta = baseMinima + kmExtraEstandar * kmAdicional;

  // 2. Verificar Sector Especial
  const sector = sectorManual || detectSpecialSector({ origen, destino, sectores });

  let valorRutaBruto = tarifaDistanciaBruta;
  let modoAplicado = 'estandar_distancia';
  let detalleInterno = `Mínima $${baseMinima.toLocaleString('es-CO')} + ${kmExtraEstandar.toFixed(2)} km adic.`;

  if (sector) {
    const tarifaFijaSector = Number(sector.tarifaFija) || baseMinima;
    const kmIncluidosSector = Number(sector.kmIncluidos) || 0;
    const kmExtraSector = Math.max(0, dist - kmIncluidosSector);
    const tarifaSectorBruta = tarifaFijaSector + kmExtraSector * kmAdicional;

    valorRutaBruto = Math.max(tarifaSectorBruta, tarifaDistanciaBruta);
    const ganoSector = tarifaSectorBruta >= tarifaDistanciaBruta;
    modoAplicado = ganoSector ? 'sector_especial' : 'distancia_supera_sector';
    detalleInterno = ganoSector
      ? `Sector ${sector.nombre} ($${tarifaFijaSector.toLocaleString('es-CO')} inc. ${kmIncluidosSector} km) + ${kmExtraSector.toFixed(2)} km adic.`
      : `Recorrido largo (${dist.toFixed(2)} km) supera tarifa del sector ${sector.nombre}`;
  }

  // 3. Recargos adicionales configurables por la empresa
  const paradasCount = Math.max(0, parseInt(extras?.paradasAdicionales || 0, 10) || 0);
  const recargoParadas = paradasCount * valorParadaAdicional;
  const recargoPeso = extras?.cargaPesada ? recargoCargaPesadaCfg : 0;
  const recargoEspera = extras?.diligenciaEspera ? recargoDiligenciaEsperaCfg : 0;
  const totalRecargos = recargoParadas + recargoPeso + recargoEspera;

  const valorBrutoTotal = valorRutaBruto + totalRecargos;
  const valorFinal = Math.max(baseMinima, roundToNearestThousand(valorBrutoTotal));

  return {
    valorFinal,
    valorBruto: Math.round(valorBrutoTotal),
    totalRecargos,
    recargoParadas,
    recargoPeso,
    recargoEspera,
    distanciaKm: Number(dist.toFixed(2)),
    modoAplicado,
    sectorDetectado: sector,
    detalleCalculo: detalleInterno
  };
}