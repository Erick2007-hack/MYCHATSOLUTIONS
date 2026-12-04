import { calculateHaversineKm } from './villavicencio-map.js';

/**
 * Configuración base por defecto de tarifas para Villavicencio
 */
export const DEFAULT_TARIFF_CONFIG = {
  baseMinima: 8000,
  kmBaseIncluidos: 2,
  kmAdicional: 2050,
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
 * Redondea al mil más cercano (ej: 10.450 -> 10.000, 10.600 -> 11.000)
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
 * Motor Híbrido de Tarifas:
 * - Tarifa estándar: Mínima ($8.000 COP) + $2.050 / km adicional sobre km base incluidos.
 * - Sectores especiales: Tarifa fija con km incluidos; si la distancia supera los km incluidos,
 *   aplica recargo por km adicional y cobra el MAYOR entre el cálculo del sector y el cálculo por distancia.
 * - Siempre redondeado al mil más cercano.
 */
export function calculateHybridTariff({
  distanciaKm = 0,
  origen = null,
  destino = null,
  tariffConfig = DEFAULT_TARIFF_CONFIG,
  sectorManual = null
}) {
  const baseMinima = Number(tariffConfig?.baseMinima ?? DEFAULT_TARIFF_CONFIG.baseMinima);
  const kmBaseIncluidos = Number(tariffConfig?.kmBaseIncluidos ?? DEFAULT_TARIFF_CONFIG.kmBaseIncluidos);
  const kmAdicional = Number(tariffConfig?.kmAdicional ?? DEFAULT_TARIFF_CONFIG.kmAdicional);
  const sectores = Array.isArray(tariffConfig?.sectoresEspeciales)
    ? tariffConfig.sectoresEspeciales
    : DEFAULT_TARIFF_CONFIG.sectoresEspeciales;

  const dist = Math.max(0, Number(distanciaKm) || 0);

  // 1. Cálculo por distancia estándar
  const kmExtraEstandar = Math.max(0, dist - kmBaseIncluidos);
  const tarifaDistanciaBruta = baseMinima + kmExtraEstandar * kmAdicional;

  // 2. Verificar Sector Especial (manual o detectado por coordenadas/nombre)
  const sector = sectorManual || detectSpecialSector({ origen, destino, sectores });

  if (!sector) {
    const valorFinal = Math.max(baseMinima, roundToNearestThousand(tarifaDistanciaBruta));
    return {
      valorFinal,
      valorBruto: Math.round(tarifaDistanciaBruta),
      distanciaKm: Number(dist.toFixed(2)),
      modoAplicado: 'estandar_distancia',
      sectorDetectado: null,
      detalleCalculo: `Mínima $${baseMinima.toLocaleString('es-CO')} + ${kmExtraEstandar.toFixed(2)} km adic. ($${kmAdicional.toLocaleString('es-CO')}/km)`
    };
  }

  // 3. Cálculo por Sector Especial con recargo si supera los km incluidos
  const tarifaFijaSector = Number(sector.tarifaFija) || baseMinima;
  const kmIncluidosSector = Number(sector.kmIncluidos) || 0;
  const kmExtraSector = Math.max(0, dist - kmIncluidosSector);
  const tarifaSectorBruta = tarifaFijaSector + kmExtraSector * kmAdicional;

  // Cobrar el MAYOR entre el sector y la distancia estándar
  const valorBrutoMayor = Math.max(tarifaSectorBruta, tarifaDistanciaBruta);
  const ganoSector = tarifaSectorBruta >= tarifaDistanciaBruta;
  const valorFinal = Math.max(baseMinima, roundToNearestThousand(valorBrutoMayor));

  return {
    valorFinal,
    valorBruto: Math.round(valorBrutoMayor),
    distanciaKm: Number(dist.toFixed(2)),
    modoAplicado: ganoSector ? 'sector_especial' : 'distancia_supera_sector',
    sectorDetectado: sector,
    detalleCalculo: ganoSector
      ? `Sector ${sector.nombre} ($${tarifaFijaSector.toLocaleString('es-CO')} inc. ${kmIncluidosSector} km) + ${kmExtraSector.toFixed(2)} km adic.`
      : `Recorrido largo (${dist.toFixed(2)} km) supera tarifa base del sector ${sector.nombre}`
  };
}