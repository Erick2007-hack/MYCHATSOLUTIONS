import { calculateHaversineKm } from './villavicencio-map.js';

/**
 * Plantilla vacía de tarifas (SIN precios predeterminados; cada empresa debe llenar los suyos)
 */
export const EMPTY_TARIFF_CONFIG = {
  tarifaNormal: null,
  kmNormales: null,
  recargoDesdeOficina: null,
  kmOficinaSinRecargo: 0,
  adicionalPorKmExcedente: null,
  valorParadaAdicional: null,
  recargoCargaPesada: null,
  recargoDiligenciaEspera: null,
  oficinaCoords: null,
  zonas: []
};

export const DEFAULT_TARIFF_CONFIG = EMPTY_TARIFF_CONFIG;

/**
 * Redondea al múltiplo de $1.000 COP más cercano
 */
export function roundToNearestThousand(amount) {
  return Math.round(Number(amount || 0) / 1000) * 1000;
}

function isValidNumber(val) {
  if (val === '' || val === null || val === undefined) return false;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0;
}

/**
 * Algoritmo Ray-Casting: verifica si una coordenada { lat, lng } cae dentro de un polígono
 */
export function isPointInPolygon(point, polygon) {
  if (!point || !Number.isFinite(Number(point.lat)) || !Number.isFinite(Number(point.lng))) {
    return false;
  }
  if (!Array.isArray(polygon) || polygon.length < 3) return false;

  const x = Number(point.lng);
  const y = Number(point.lat);
  let inside = false;

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = Number(polygon[i]?.lng);
    const yi = Number(polygon[i]?.lat);
    const xj = Number(polygon[j]?.lng);
    const yj = Number(polygon[j]?.lat);
    if (!Number.isFinite(xi) || !Number.isFinite(yi) || !Number.isFinite(xj) || !Number.isFinite(yj)) {
      continue;
    }

    const intersect = ((yi > y) !== (yj > y)) &&
      (x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }

  return inside;
}

/**
 * Obtiene el listado normalizado de zonas / aledaños de la configuración de la empresa
 */
export function getConfiguredZones(tariffConfig = {}) {
  if (Array.isArray(tariffConfig?.zonas) && tariffConfig.zonas.length > 0) {
    return tariffConfig.zonas;
  }
  if (Array.isArray(tariffConfig?.sectoresEspeciales) && tariffConfig.sectoresEspeciales.length > 0) {
    return tariffConfig.sectoresEspeciales;
  }
  return [];
}

/**
 * Detecta si Punto A o Punto B cae dentro de una Zona / Aledaño configurada
 * (soporta polígonos de esquinas exactas, círculos por radioKm y coincidencia textual)
 */
export function detectSpecialSector({ origen, destino, sectores = [], zonas = [] }) {
  const list = zonas.length > 0 ? zonas : sectores;
  if (!Array.isArray(list) || list.length === 0) return null;

  const normalize = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const textoOrigen = normalize(origen?.textoNormalizado);
  const textoDestino = normalize(destino?.textoNormalizado);

  let matched = null;

  for (const zona of list) {
    const zName = normalize(zona.nombre);
    const byText = (zName && textoOrigen.includes(zName)) || (zName && textoDestino.includes(zName));

    let byGeo = false;
    if (Array.isArray(zona.poligono) && zona.poligono.length >= 3) {
      if (origen?.coords && isPointInPolygon(origen.coords, zona.poligono)) byGeo = true;
      if (destino?.coords && isPointInPolygon(destino.coords, zona.poligono)) byGeo = true;
    } else if (zona.lat && zona.lng) {
      const radio = Number(zona.radioKm) || 1.5;
      if (origen?.coords && calculateHaversineKm(origen.coords, { lat: zona.lat, lng: zona.lng }) <= radio) byGeo = true;
      if (destino?.coords && calculateHaversineKm(destino.coords, { lat: zona.lat, lng: zona.lng }) <= radio) byGeo = true;
    }

    if (byText || byGeo) {
      const tarifaZ = Number(zona.tarifaBase ?? zona.tarifaFija ?? 0);
      const matchedTarifa = Number(matched?.tarifaBase ?? matched?.tarifaFija ?? -1);
      if (!matched || tarifaZ > matchedTarifa) {
        matched = zona;
      }
    }
  }

  return matched;
}

/**
 * Valida estrictamente que la empresa haya configurado sus propias tarifas (sin usar valores fijos)
 */
export function validateCompanyTariffConfig(tariffConfig, matchedZone = null) {
  const cfg = tariffConfig || {};
  const missing = [];

  const tarifaNormal = cfg.tarifaNormal ?? cfg.baseMinima;
  const kmNormales = cfg.kmNormales ?? cfg.kmBaseIncluidos;
  const recargoDesdeOficina = cfg.recargoDesdeOficina;
  const adicionalKm = cfg.adicionalPorKmExcedente ?? cfg.kmAdicional;

  if (!isValidNumber(tarifaNormal)) missing.push('Tarifa normal por distancia');
  if (!isValidNumber(kmNormales) || Number(kmNormales) <= 0) missing.push('Km incluidos en trayecto normal');
  if (!isValidNumber(recargoDesdeOficina)) missing.push('Recargo pequeño desde oficina');
  if (!isValidNumber(adicionalKm)) missing.push('Adicional por km excedente / trayecto final');

  if (matchedZone) {
    const zonePrice = matchedZone.tarifaBase ?? matchedZone.tarifaFija;
    if (!isValidNumber(zonePrice)) {
      missing.push(`Tarifa base de la zona/aledaño "${matchedZone.nombre}"`);
    }
  }

  if (missing.length > 0) {
    return {
      valid: false,
      missingFields: missing,
      message: `La empresa debe configurar sus tarifas antes de cotizar: ${missing.join(', ')}.`
    };
  }

  return { valid: true, missingFields: [], message: '' };
}

/**
 * FÓRMULA ÚNICA A → B (Compartida en Cotización, Pedido y Factura):
 * - Distancia Punto A → Punto B + recargo pequeño desde oficina.
 * - Aplica tarifa base de zona/aledaño si Punto A o B está allí, o tarifa normal por distancia.
 * - Suma adicional si supera los km normales / trayecto final (+ recargos opcionales si aplican).
 * - Redondea al múltiplo de $1.000 COP más cercano.
 */
export function calculateUnifiedTariff({
  distanciaKm = 0,
  distanciaOficinaAKm = null,
  origen = null,
  destino = null,
  tariffConfig = null,
  sectorManual = null,
  extras = {}
}) {
  const cfg = tariffConfig || {};
  const zonas = getConfiguredZones(cfg);
  const zonaDetectada = sectorManual || detectSpecialSector({ origen, destino, zonas });

  const validation = validateCompanyTariffConfig(cfg, zonaDetectada);
  if (!validation.valid) {
    return {
      valid: false,
      error: validation.message,
      missingFields: validation.missingFields,
      valorFinal: null,
      valorBruto: null,
      distanciaKm: Number((Number(distanciaKm) || 0).toFixed(2)),
      zonaDetectada,
      modoAplicado: 'sin_tarifas',
      detalleCalculo: validation.message
    };
  }

  const distAB = Math.max(0, Number(distanciaKm) || 0);
  const tarifaNormal = Number(cfg.tarifaNormal ?? cfg.baseMinima);
  const kmNormales = Number(cfg.kmNormales ?? cfg.kmBaseIncluidos);
  const recargoOficinaCfg = Number(cfg.recargoDesdeOficina);
  const kmOficinaSinRecargo = Number(cfg.kmOficinaSinRecargo || 0);
  const adicionalKm = Number(cfg.adicionalPorKmExcedente ?? cfg.kmAdicional);

  // 1. Calcular distancia desde oficina hasta Punto A (si no viene dada y la oficina está ubicada)
  let distOficina = distanciaOficinaAKm;
  if (distOficina === null && cfg.oficinaCoords?.lat && origen?.coords?.lat) {
    distOficina = Number((calculateHaversineKm(cfg.oficinaCoords, origen.coords) * 1.25).toFixed(2));
  }

  // 2. Base aplicada: Zona/Aledaño si A o B está ahí, o Tarifa Normal por distancia
  let baseAplicada = tarifaNormal;
  let kmLimiteNormal = kmNormales;
  let modoAplicado = 'tarifa_normal_distancia';
  let detalleInterno = `Tarifa normal ($${tarifaNormal.toLocaleString('es-CO')} hasta ${kmNormales} km)`;

  if (zonaDetectada) {
    baseAplicada = Number(zonaDetectada.tarifaBase ?? zonaDetectada.tarifaFija);
    kmLimiteNormal = isValidNumber(zonaDetectada.kmIncluidos) && Number(zonaDetectada.kmIncluidos) > 0
      ? Number(zonaDetectada.kmIncluidos)
      : kmNormales;
    modoAplicado = zonaDetectada.tipo === 'aledano' ? 'aledano' : 'zona_sector';
    detalleInterno = `${zonaDetectada.tipo === 'aledano' ? 'Aledaño' : 'Zona'} ${zonaDetectada.nombre} ($${baseAplicada.toLocaleString('es-CO')} hasta ${kmLimiteNormal} km)`;
  }

  // 3. Recargo pequeño desde oficina
  const aplicaRecargoOficina = distOficina === null || distOficina > kmOficinaSinRecargo;
  const recargoOficinaAplicado = aplicaRecargoOficina ? recargoOficinaCfg : 0;

  // 4. Adicional si se pasa de lo normal / trayecto final
  const kmExcedentes = Math.max(0, distAB - kmLimiteNormal);
  const adicionalTrayectoFinal = kmExcedentes * adicionalKm;

  // 5. Extras opcionales configurados por la empresa
  const paradasCount = Math.max(0, parseInt(extras?.paradasAdicionales || 0, 10) || 0);
  const valParada = isValidNumber(cfg.valorParadaAdicional) ? Number(cfg.valorParadaAdicional) : 0;
  const valPeso = isValidNumber(cfg.recargoCargaPesada) ? Number(cfg.recargoCargaPesada) : 0;
  const valEspera = isValidNumber(cfg.recargoDiligenciaEspera) ? Number(cfg.recargoDiligenciaEspera) : 0;

  const recargoParadas = paradasCount * valParada;
  const recargoPeso = extras?.cargaPesada ? valPeso : 0;
  const recargoEspera = extras?.diligenciaEspera ? valEspera : 0;
  const totalRecargosExtras = recargoParadas + recargoPeso + recargoEspera;

  const valorBruto = baseAplicada + recargoOficinaAplicado + adicionalTrayectoFinal + totalRecargosExtras;
  const valorFinal = roundToNearestThousand(valorBruto);

  return {
    valid: true,
    error: null,
    valorFinal,
    valorBruto: Math.round(valorBruto),
    baseAplicada,
    recargoOficinaAplicado,
    kmExcedentes: Number(kmExcedentes.toFixed(2)),
    adicionalTrayectoFinal: Math.round(adicionalTrayectoFinal),
    totalRecargos: totalRecargosExtras,
    recargoParadas,
    recargoPeso,
    recargoEspera,
    distanciaKm: Number(distAB.toFixed(2)),
    distanciaOficinaAKm: distOficina !== null ? Number(Number(distOficina).toFixed(2)) : null,
    modoAplicado,
    zonaDetectada,
    sectorDetectado: zonaDetectada,
    detalleCalculo: `${detalleInterno} + Ofic. $${recargoOficinaAplicado.toLocaleString('es-CO')} + Adic. ${kmExcedentes.toFixed(2)} km ($${Math.round(adicionalTrayectoFinal).toLocaleString('es-CO')})`
  };
}

export const calculateHybridTariff = calculateUnifiedTariff;
