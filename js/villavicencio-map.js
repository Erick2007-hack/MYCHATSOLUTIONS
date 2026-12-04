/**
 * Módulo Geográfico Exclusivo de Villavicencio, Meta
 * Incluye: Mapa Leaflet delimitado, Directorio Completo de Villavicencio,
 * Normalizador Inteligente de Nomenclatura (CRA 39 5 10, CLL 15 40 22, TV, DG)
 * y Caché Local en IndexedDB + localStorage para velocidad máxima sin fallos.
 */

export const VILLAVICENCIO_CENTER = { lat: 4.1420, lng: -73.6266 };

export const VILLAVICENCIO_BOUNDS = {
  southWest: [4.0450, -73.7350],
  northEast: [4.2350, -73.5050]
};

/**
 * Directorio Representativo de Villavicencio (Comunas, Barrios, Parques, C.C., Clínicas, Universidades, Glorietas y Terminales)
 */
export const VILLAVICENCIO_PLACES = [
  // Centros Comerciales
  { nombre: 'Centro Comercial Viva Villavicencio', tipo: 'Centro Comercial', comuna: 'Comuna 7', lat: 4.1292, lng: -73.6203, aliases: ['viva', 'cc viva', 'exito viva'] },
  { nombre: 'Centro Comercial Primavera Urbana', tipo: 'Centro Comercial', comuna: 'Comuna 7', lat: 4.1342, lng: -73.6197, aliases: ['primavera', 'primavera urbana'] },
  { nombre: 'Centro Comercial Llanocentro', tipo: 'Centro Comercial', comuna: 'Comuna 2', lat: 4.1363, lng: -73.6258, aliases: ['llanocentro'] },
  { nombre: 'Centro Comercial Unicentro Villavicencio', tipo: 'Centro Comercial', comuna: 'Comuna 2', lat: 4.1391, lng: -73.6262, aliases: ['unicentro'] },
  { nombre: 'Centro Comercial Villacentro', tipo: 'Centro Comercial', comuna: 'Comuna 2', lat: 4.1397, lng: -73.6252, aliases: ['villacentro'] },
  { nombre: 'Centro Comercial Único Villavicencio', tipo: 'Centro Comercial', comuna: 'Comuna 5', lat: 4.1346, lng: -73.6062, aliases: ['unico', 'cc unico'] },
  { nombre: 'Centro Comercial Marandúa', tipo: 'Centro Comercial', comuna: 'Comuna 1', lat: 4.1520, lng: -73.6384, aliases: ['marandua'] },
  { nombre: 'Centro Comercial Los Centauros', tipo: 'Centro Comercial', comuna: 'Comuna 1', lat: 4.1518, lng: -73.6368, aliases: ['centauros'] },

  // Parques y Polideportivos
  { nombre: 'Parque Los Libertadores (Centro)', tipo: 'Parque', comuna: 'Comuna 1', lat: 4.1514, lng: -73.6377, aliases: ['libertadores', 'parque principal', 'catedral', 'gobernacion'] },
  { nombre: 'Parque Infantil / Las Banderas', tipo: 'Parque', comuna: 'Comuna 2', lat: 4.1466, lng: -73.6392, aliases: ['parque infantil', 'banderas'] },
  { nombre: 'Parque Los Fundadores', tipo: 'Parque', comuna: 'Comuna 7', lat: 4.1235, lng: -73.6416, aliases: ['fundadores', 'glorieta fundadores'] },
  { nombre: 'Parque de la Vida Cofrem', tipo: 'Parque / Polideportivo', comuna: 'Comuna 2', lat: 4.1381, lng: -73.6225, aliases: ['cofrem', 'parque de la vida'] },
  { nombre: 'Parque Sikuani / Polideportivo', tipo: 'Polideportivo', comuna: 'Comuna 7', lat: 4.1325, lng: -73.6215, aliases: ['sikuani', 'parque sikuani'] },
  { nombre: 'Estadio Bello Horizonte (Rey Pelé) / Villa Olímpica', tipo: 'Polideportivo', comuna: 'Comuna 7', lat: 4.1277, lng: -73.6177, aliases: ['estadio', 'macal', 'villa olimpica', 'bello horizonte'] },
  { nombre: 'Parque Mi Llanura / Guayuriba', tipo: 'Parque', comuna: 'Comuna 3', lat: 4.1483, lng: -73.6305, aliases: ['guayuriba', 'mi llanura'] },
  { nombre: 'Parque Las Malocas', tipo: 'Parque', comuna: 'Comuna 5', lat: 4.1195, lng: -73.5938, aliases: ['malocas', 'catama'] },
  { nombre: 'Bioparque Los Ocarros', tipo: 'Sitio Representativo', comuna: 'Norte', lat: 4.1783, lng: -73.6194, aliases: ['ocarros', 'bioparque'] },

  // Clínicas y Hospitales
  { nombre: 'Hospital Departamental de Villavicencio', tipo: 'Hospital', comuna: 'Comuna 2', lat: 4.1408, lng: -73.6352, aliases: ['hospital departamental', 'hdv', 'barzal'] },
  { nombre: 'Clínica Meta', tipo: 'Clínica', comuna: 'Comuna 2', lat: 4.1400, lng: -73.6345, aliases: ['clinica meta'] },
  { nombre: 'Clínica Martha / Servimédicos', tipo: 'Clínica', comuna: 'Comuna 2', lat: 4.1423, lng: -73.6322, aliases: ['clinica martha', 'servimedicos'] },
  { nombre: 'Clínica Cooperativa de Colombia', tipo: 'Clínica', comuna: 'Comuna 2', lat: 4.1415, lng: -73.6330, aliases: ['clinica cooperativa'] },
  { nombre: 'Clínica Primavera / Medilaser', tipo: 'Clínica', comuna: 'Comuna 7', lat: 4.1348, lng: -73.6221, aliases: ['clinica primavera', 'medilaser'] },

  // Universidades y Colegios
  { nombre: 'Universidad de los Llanos - Sede San Antonio', tipo: 'Universidad', comuna: 'Comuna 2', lat: 4.1489, lng: -73.6382, aliases: ['unillanos san antonio'] },
  { nombre: 'Universidad de los Llanos - Sede Barcelona', tipo: 'Universidad', comuna: 'Corredor Sur', lat: 4.0744, lng: -73.5835, aliases: ['unillanos barcelona', 'barcelona'] },
  { nombre: 'Universidad Santo Tomás (USTA)', tipo: 'Universidad', comuna: 'Comuna 7', lat: 4.1332, lng: -73.6168, aliases: ['santo tomas', 'usta'] },
  { nombre: 'Universidad Cooperativa de Colombia (UCC)', tipo: 'Universidad', comuna: 'Comuna 2', lat: 4.1455, lng: -73.6340, aliases: ['ucc', 'cooperativa'] },
  { nombre: 'Unimeta (Corporación Universitaria del Meta)', tipo: 'Universidad', comuna: 'Comuna 1', lat: 4.1478, lng: -73.6355, aliases: ['unimeta'] },
  { nombre: 'SENA Regional Meta (Anillo Vial)', tipo: 'Institución Educativa', comuna: 'Comuna 7', lat: 4.1286, lng: -73.6152, aliases: ['sena', 'sena meta'] },
  { nombre: 'Colegio INEM Luis López de Mesa', tipo: 'Colegio', comuna: 'Comuna 2', lat: 4.1398, lng: -73.6202, aliases: ['inem'] },
  { nombre: 'Colegio La Salle Villavicencio', tipo: 'Colegio', comuna: 'Comuna 1', lat: 4.1562, lng: -73.6331, aliases: ['la salle', 'colegio salle'] },
  { nombre: 'Colegio Nacionalizado Femenino', tipo: 'Colegio', comuna: 'Comuna 2', lat: 4.1436, lng: -73.6311, aliases: ['femenino'] },

  // Terminales, Aeropuerto, Glorietas y Anillos Viales
  { nombre: 'Terminal de Transportes de Villavicencio', tipo: 'Terminal', comuna: 'Comuna 5', lat: 4.1213, lng: -73.6122, aliases: ['terminal', 'terminal de transportes'] },
  { nombre: 'Aeropuerto Vanguardia', tipo: 'Terminal Aérea', comuna: 'Norte', lat: 4.1679, lng: -73.6138, aliases: ['aeropuerto', 'vanguardia'] },
  { nombre: 'Glorieta La Grama', tipo: 'Glorieta', comuna: 'Comuna 1', lat: 4.1588, lng: -73.6368, aliases: ['la grama', 'glorieta grama'] },
  { nombre: 'Glorieta Postobón / Anillo Vial', tipo: 'Glorieta', comuna: 'Comuna 5', lat: 4.1246, lng: -73.6130, aliases: ['postobon', 'glorieta postobon', 'anillo vial'] },
  { nombre: 'Glorieta Maizaro / Avenida 40', tipo: 'Glorieta', comuna: 'Comuna 2', lat: 4.1406, lng: -73.6295, aliases: ['av 40', 'avenida 40', 'glorieta maizaro'] },
  { nombre: 'Glorieta Séptima Brigada / Catama', tipo: 'Glorieta', comuna: 'Comuna 5', lat: 4.1310, lng: -73.5975, aliases: ['septima brigada', 'glorieta catama'] },

  // Barrios y Sectores Clave (Comunas 1 a 8 + Corredores)
  { nombre: 'Barrio Barzal Alto', tipo: 'Barrio', comuna: 'Comuna 2', lat: 4.1430, lng: -73.6365, aliases: ['barzal alto', 'barzal'] },
  { nombre: 'Barrio Barzal Bajo', tipo: 'Barrio', comuna: 'Comuna 2', lat: 4.1404, lng: -73.6328, aliases: ['barzal bajo'] },
  { nombre: 'Barrio Maizaro', tipo: 'Barrio', comuna: 'Comuna 2', lat: 4.1424, lng: -73.6290, aliases: ['maizaro'] },
  { nombre: 'Barrio El Buque', tipo: 'Barrio', comuna: 'Comuna 2', lat: 4.1368, lng: -73.6325, aliases: ['el buque', 'buque'] },
  { nombre: 'Barrio Siete de Agosto', tipo: 'Barrio', comuna: 'Comuna 2', lat: 4.1355, lng: -73.6345, aliases: ['7 de agosto', 'siete de agosto'] },
  { nombre: 'Barrio La Esperanza', tipo: 'Barrio', comuna: 'Comuna 7', lat: 4.1312, lng: -73.6318, aliases: ['esperanza', 'la esperanza'] },
  { nombre: 'Barrio Caudal Oriental / Occidental', tipo: 'Barrio', comuna: 'Comuna 1', lat: 4.1565, lng: -73.6395, aliases: ['caudal'] },
  { nombre: 'Barrio La Grama', tipo: 'Barrio', comuna: 'Comuna 1', lat: 4.1592, lng: -73.6362, aliases: ['grama'] },
  { nombre: 'Barrio El Emporio', tipo: 'Barrio', comuna: 'Comuna 1', lat: 4.1538, lng: -73.6370, aliases: ['emporio'] },
  { nombre: 'Barrio San Isidro', tipo: 'Barrio', comuna: 'Comuna 3', lat: 4.1470, lng: -73.6288, aliases: ['san isidro'] },
  { nombre: 'Barrio Camoa / El Estero', tipo: 'Barrio', comuna: 'Comuna 4', lat: 4.1390, lng: -73.6115, aliases: ['camoa', 'estero'] },
  { nombre: 'Barrio Popular', tipo: 'Barrio', comuna: 'Comuna 5', lat: 4.1322, lng: -73.6095, aliases: ['popular'] },
  { nombre: 'Barrio Olímpico', tipo: 'Barrio', comuna: 'Comuna 5', lat: 4.1290, lng: -73.6140, aliases: ['olimpico'] },
  { nombre: 'Barrio La Alborada', tipo: 'Barrio', comuna: 'Comuna 7', lat: 4.1252, lng: -73.6288, aliases: ['alborada'] },
  { nombre: 'Barrio Villa Bolívar', tipo: 'Barrio', comuna: 'Comuna 7', lat: 4.1275, lng: -73.6245, aliases: ['villa bolivar'] },
  { nombre: 'Barrio Villa Suárez', tipo: 'Barrio', comuna: 'Comuna 4', lat: 4.1418, lng: -73.6085, aliases: ['villa suarez'] },
  { nombre: 'Barrio Kirpas', tipo: 'Barrio', comuna: 'Comuna 5', lat: 4.1190, lng: -73.6035, aliases: ['kirpas'] },
  { nombre: 'Barrio Catama', tipo: 'Barrio', comuna: 'Comuna 5', lat: 4.1270, lng: -73.5910, aliases: ['catama'] },
  { nombre: 'Barrio La Reliquia', tipo: 'Barrio', comuna: 'Comuna 5', lat: 4.1155, lng: -73.5895, aliases: ['reliquia'] },
  { nombre: 'Ciudad Porfía', tipo: 'Barrio / Sector Especial', comuna: 'Comuna 8', lat: 4.0842, lng: -73.6635, aliases: ['porfia', 'ciudad porfia'] },
  { nombre: 'Barrio La Madrid', tipo: 'Barrio / Sector Especial', comuna: 'Comuna 8', lat: 4.0725, lng: -73.6515, aliases: ['la madrid', 'madrid'] },
  { nombre: 'Hacienda Rosa Blanca / Amarilo', tipo: 'Barrio / Sector Especial', comuna: 'Comuna 7', lat: 4.1112, lng: -73.6238, aliases: ['amarilo', 'rosa blanca', 'hacienda rosa blanca'] },
  { nombre: 'Barrio San Antonio', tipo: 'Barrio', comuna: 'Comuna 8', lat: 4.0955, lng: -73.6495, aliases: ['san antonio', 'montecarlo'] },
  { nombre: 'Barrio Montecarlo', tipo: 'Barrio', comuna: 'Comuna 8', lat: 4.0985, lng: -73.6460, aliases: ['montecarlo'] },
  { nombre: 'Barrio Morichal', tipo: 'Barrio', comuna: 'Comuna 4', lat: 4.1365, lng: -73.6020, aliases: ['morichal'] },
  { nombre: 'Barrio Covisán', tipo: 'Barrio', comuna: 'Comuna 4', lat: 4.1328, lng: -73.5985, aliases: ['covisan'] },
  { nombre: 'Barrio Bosques de Abajam', tipo: 'Barrio', comuna: 'Comuna 5', lat: 4.1220, lng: -73.6005, aliases: ['abajam', 'bosques de abajam'] },
  { nombre: 'Barrio Guayabal', tipo: 'Barrio', comuna: 'Comuna 3', lat: 4.1495, lng: -73.6240, aliases: ['guayabal'] },
  { nombre: 'Barrio Brisas del Guatiquía', tipo: 'Barrio', comuna: 'Comuna 3', lat: 4.1530, lng: -73.6275, aliases: ['guatiquia', 'brisas del guatiquia'] },
  { nombre: 'Barrio El Recreo', tipo: 'Barrio', comuna: 'Comuna 4', lat: 4.1445, lng: -73.6195, aliases: ['recreo', 'el recreo'] },
  { nombre: 'Barrio El Trapiche', tipo: 'Barrio', comuna: 'Comuna 2', lat: 4.1442, lng: -73.6248, aliases: ['trapiche'] },
  { nombre: 'Barrio Jordán', tipo: 'Barrio', comuna: 'Comuna 4', lat: 4.1402, lng: -73.6170, aliases: ['jordan'] },
  { nombre: 'Barrio Pinilla', tipo: 'Barrio', comuna: 'Comuna 5', lat: 4.1288, lng: -73.6068, aliases: ['pinilla'] },
  { nombre: 'Barrio Coralina', tipo: 'Barrio', comuna: 'Comuna 7', lat: 4.1190, lng: -73.6335, aliases: ['coralina'] },
  { nombre: 'Barrio Galán', tipo: 'Barrio', comuna: 'Comuna 1', lat: 4.1552, lng: -73.6425, aliases: ['galan'] },
  { nombre: 'Barrio Mesetas', tipo: 'Barrio', comuna: 'Comuna 1', lat: 4.1525, lng: -73.6435, aliases: ['mesetas'] },
  { nombre: 'Conjunto / Sector Vanguardia', tipo: 'Sector Especial', comuna: 'Norte', lat: 4.1715, lng: -73.6105, aliases: ['vanguardia', 'vereda vanguardia'] }
];

/**
 * Caché local en IndexedDB con respaldo en localStorage para el directorio y búsquedas en Villavicencio
 */
const DB_NAME = 'VillavicencioGeoCacheDB';
const STORE_NAME = 'places_cache';

function openGeoCacheDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB no disponible'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getGeoCache(key) {
  try {
    const db = await openGeoCacheDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result ? req.result.value : null);
      req.onerror = () => resolve(null);
    });
  } catch {
    const raw = localStorage.getItem(`vvc_geo_${key}`);
    return raw ? JSON.parse(raw) : null;
  }
}

async function setGeoCache(key, value) {
  try {
    const db = await openGeoCacheDB();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ key, value, updatedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    try {
      localStorage.setItem(`vvc_geo_${key}`, JSON.stringify(value));
    } catch (err) {
      console.warn('Límite de localStorage alcanzado para caché geográfico.');
    }
  }
}

// Precarga automática del directorio de Villavicencio en caché local
setGeoCache('villavicencio_places_v1', VILLAVICENCIO_PLACES);

/**
 * Normalizador inteligente de nomenclatura vial de Villavicencio
 * Soporta entradas como: "CRA 39 5 10", "Carrera 39 # 5-10", "CLL 15 40 22", "TV 24 12 30", "DG 15 20 10"
 */
export function parseVillavicencioNomenclature(rawInput) {
  const clean = String(rawInput || '')
    .trim()
    .replace(/[#°No\.]/gi, ' ')
    .replace(/[-–]/g, ' ')
    .replace(/\s+/g, ' ');

  const regex = /^(cra|kr|k|carrera|cll|cl|c|calle|tv|transv|transversal|dg|diag|diagonal|av|avenida)\s+(\d+[a-z]?)\s+(\d+[a-z]?)\s+(\d+[a-z]?)(?:\s+(.*))?$/i;
  const match = clean.match(regex);
  if (!match) return null;

  const rawVia = match[1].toLowerCase();
  let tipoVia = 'Calle';
  if (['cra', 'kr', 'k', 'carrera'].includes(rawVia)) tipoVia = 'Carrera';
  else if (['tv', 'transv', 'transversal'].includes(rawVia)) tipoVia = 'Transversal';
  else if (['dg', 'diag', 'diagonal'].includes(rawVia)) tipoVia = 'Diagonal';
  else if (['av', 'avenida'].includes(rawVia)) tipoVia = 'Avenida';

  const viaNum = match[2].toUpperCase();
  const cruceNum = match[3].toUpperCase();
  const placaNum = match[4].toUpperCase();
  const extra = match[5] ? ` (${match[5].trim()})` : '';

  const textoNormalizado = `${tipoVia} ${viaNum} # ${cruceNum} - ${placaNum}${extra}, Villavicencio`;
  const coords = estimateCoordinatesFromNomenclature(tipoVia, parseInt(viaNum, 10), parseInt(cruceNum, 10));

  return {
    esNomenclatura: true,
    tipoVia,
    viaNum,
    cruceNum,
    placaNum,
    textoNormalizado,
    lat: coords.lat,
    lng: coords.lng
  };
}

/**
 * Estimador geográfico de malla vial para Villavicencio cuando se ingresa nomenclatura sin conexión externa
 */
function estimateCoordinatesFromNomenclature(tipoVia, via, cruce) {
  // Referencia aproximada Villavicencio: Centro (Cll 37 / Cra 32) ~ (4.1514, -73.6377)
  // El Buque / Barzal / Esperanza (Cll 15-35 / Cra 33-45) ~ (4.132 - 4.145, -73.620 - -73.640)
  let calleNum = 35;
  let carreraNum = 33;

  if (tipoVia === 'Carrera' || tipoVia === 'Diagonal') {
    carreraNum = isNaN(via) ? 33 : via;
    calleNum = isNaN(cruce) ? 35 : cruce;
  } else {
    calleNum = isNaN(via) ? 35 : via;
    carreraNum = isNaN(cruce) ? 33 : cruce;
  }

  // Modelo lineal ajustado a la cuadrícula urbana de Villavicencio
  const lat = Math.max(4.060, Math.min(4.195, 4.1225 + (calleNum - 15) * 0.00125));
  const lng = Math.max(-73.700, Math.min(-73.540, -73.6370 + (32 - carreraNum) * 0.00115));

  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6))
  };
}

/**
 * Verifica que una coordenada esté dentro de Villavicencio, Meta
 */
export function isInsideVillavicencio(lat, lng) {
  return (
    lat >= VILLAVICENCIO_BOUNDS.southWest[0] &&
    lat <= VILLAVICENCIO_BOUNDS.northEast[0] &&
    lng >= VILLAVICENCIO_BOUNDS.southWest[1] &&
    lng <= VILLAVICENCIO_BOUNDS.northEast[1]
  );
}

/**
 * Buscador con Autocompletado Inteligente exclusivo de Villavicencio (Local + Caché + Nominatim acotado)
 */
export async function searchVillavicencioAddress(queryText, useRemoteFallback = true) {
  const q = String(queryText || '').trim();
  if (!q) return [];

  const results = [];

  // 1. Evaluar si el usuario escribió nomenclatura (ej: CRA 39 5 10)
  const parsed = parseVillavicencioNomenclature(q);
  if (parsed) {
    results.push({
      id: `nom-${parsed.textoNormalizado}`,
      titulo: parsed.textoNormalizado,
      subtitulo: 'Dirección normalizada • Villavicencio, Meta',
      tipo: 'Nomenclatura',
      lat: parsed.lat,
      lng: parsed.lng,
      esExacto: true
    });
  }

  // 2. Buscar en el directorio local en caché (Barrios, Parques, Clínicas, C.C., Universidades, etc.)
  const cachedPlaces = (await getGeoCache('villavicencio_places_v1')) || VILLAVICENCIO_PLACES;
  const qNorm = q.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  const localMatches = cachedPlaces.filter((p) => {
    const nameMatch = p.nombre.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(qNorm);
    const aliasMatch = (p.aliases || []).some((a) => a.toLowerCase().includes(qNorm));
    const typeMatch = p.tipo.toLowerCase().includes(qNorm);
    return nameMatch || aliasMatch || typeMatch;
  }).slice(0, 8);

  localMatches.forEach((m) => {
    results.push({
      id: `local-${m.nombre}`,
      titulo: `${m.nombre}, Villavicencio`,
      subtitulo: `${m.tipo} • ${m.comuna}`,
      tipo: m.tipo,
      lat: m.lat,
      lng: m.lng,
      esExacto: false
    });
  });

  // 3. Búsqueda remota acotada estrictamente a Villavicencio (con caché en IndexedDB)
  if (useRemoteFallback && q.length >= 5 && results.length < 4 && navigator.onLine) {
    const cacheKey = `osm_${qNorm}`;
    let remoteHits = await getGeoCache(cacheKey);
    if (!remoteHits) {
      try {
        const searchStr = encodeURIComponent(`${parsed ? parsed.textoNormalizado : q}, Villavicencio, Meta, Colombia`);
        const viewbox = `${VILLAVICENCIO_BOUNDS.southWest[1]},${VILLAVICENCIO_BOUNDS.northEast[0]},${VILLAVICENCIO_BOUNDS.northEast[1]},${VILLAVICENCIO_BOUNDS.southWest[0]}`;
        const url = `https://nominatim.openstreetmap.org/search?format=json&q=${searchStr}&viewbox=${viewbox}&bounded=1&limit=4&addressdetails=1`;
        const resp = await fetch(url, { headers: { 'Accept-Language': 'es' } });
        if (resp.ok) {
          const json = await resp.json();
          remoteHits = json
            .map((item) => ({
              lat: parseFloat(item.lat),
              lng: parseFloat(item.lon),
              display: item.display_name
            }))
            .filter((item) => isInsideVillavicencio(item.lat, item.lng));
          await setGeoCache(cacheKey, remoteHits);
        }
      } catch (err) {
        remoteHits = [];
      }
    }

    if (Array.isArray(remoteHits)) {
      remoteHits.forEach((r, idx) => {
        results.push({
          id: `osm-${idx}-${r.lat}`,
          titulo: parsed ? parsed.textoNormalizado : r.display.split(',').slice(0, 3).join(', '),
          subtitulo: 'Ubicación verificada • Villavicencio, Meta',
          tipo: 'Mapa',
          lat: r.lat,
          lng: r.lng,
          esExacto: true
        });
      });
    }
  }

  return results;
}

/**
 * Encuentra el barrio o punto de referencia más cercano a unas coordenadas en Villavicencio
 */
export function reverseFindNearestVillavicencioPlace(lat, lng) {
  let closest = VILLAVICENCIO_PLACES[0];
  let minDist = Infinity;

  VILLAVICENCIO_PLACES.forEach((p) => {
    const d = calculateHaversineKm({ lat, lng }, { lat: p.lat, lng: p.lng });
    if (d < minDist) {
      minDist = d;
      closest = p;
    }
  });

  return `Cerca a ${closest.nombre}, Villavicencio`;
}

/**
 * Distancia geodésica Haversine en kilómetros
 */
export function calculateHaversineKm(pointA, pointB) {
  const R = 6371;
  const dLat = ((pointB.lat - pointA.lat) * Math.PI) / 180;
  const dLng = ((pointB.lng - pointA.lng) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((pointA.lat * Math.PI) / 180) *
      Math.cos((pointB.lat * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Calcula distancia real vial y ruta en Villavicencio (OSRM con respaldo vial instantáneo)
 */
export async function calculateVillavicencioRoute(pointA, pointB) {
  const directKm = calculateHaversineKm(pointA, pointB);
  const fallbackRoadKm = Number((directKm * 1.28).toFixed(2));
  const fallbackCoords = [
    [pointA.lat, pointA.lng],
    [pointB.lat, pointB.lng]
  ];

  if (!navigator.onLine || directKm < 0.05) {
    return {
      distanciaKm: Math.max(0.3, fallbackRoadKm),
      geometry: fallbackCoords,
      fuente: 'estimado_vial'
    };
  }

  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${pointA.lng},${pointA.lat};${pointB.lng},${pointB.lat}?overview=full&geometries=geojson`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);

    if (resp.ok) {
      const data = await resp.json();
      if (data.routes && data.routes.length > 0) {
        const route = data.routes[0];
        const coords = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
        return {
          distanciaKm: Number((route.distance / 1000).toFixed(2)),
          geometry: coords,
          fuente: 'ruta_vial_osrm'
        };
      }
    }
  } catch (err) {
    // Respaldo instantáneo si OSRM tarda o no hay conexión
  }

  return {
    distanciaKm: Math.max(0.3, fallbackRoadKm),
    geometry: fallbackCoords,
    fuente: 'estimado_vial'
  };
}

/**
 * Crea un Mapa Interactivo Profesional delimitado exclusivamente a Villavicencio
 */
export function createVillavicencioMap(containerId, options = {}) {
  const container = document.getElementById(containerId);
  if (!container || typeof L === 'undefined') return null;

  const bounds = L.latLngBounds(VILLAVICENCIO_BOUNDS.southWest, VILLAVICENCIO_BOUNDS.northEast);

  const map = L.map(containerId, {
    center: [options.center?.lat || VILLAVICENCIO_CENTER.lat, options.center?.lng || VILLAVICENCIO_CENTER.lng],
    zoom: options.zoom || 14,
    minZoom: 12,
    maxZoom: 19,
    maxBounds: bounds,
    maxBoundsViscosity: 1.0,
    zoomControl: true
  });

  L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; OpenStreetMap &copy; CARTO | Villavicencio',
    maxZoom: 19
  }).addTo(map);

  let markerA = null;
  let markerB = null;
  let routeLayer = null;

  const iconA = L.divIcon({
    className: 'custom-pin-a',
    html: '<div style="width:28px;height:28px;border-radius:50%;background:#0F172A;color:#fff;font-weight:800;font-size:13px;display:flex;align-items:center;justify-content:center;border:3px solid #fff;box-shadow:0 3px 10px rgba(0,0,0,0.35);">A</div>',
    iconSize: [28, 28],
    iconAnchor: [14, 14]
  });

  const iconB = L.divIcon({
    className: 'custom-pin-b',
    html: '<div style="width:28px;height:28px;border-radius:50%;background:#2563EB;color:#fff;font-weight:800;font-size:13px;display:flex;align-items:center;justify-content:center;border:3px solid #fff;box-shadow:0 3px 10px rgba(0,0,0,0.35);">B</div>',
    iconSize: [28, 28],
    iconAnchor: [14, 14]
  });

  function setPointA(lat, lng, label = 'Origen (Punto A)') {
    if (markerA) map.removeLayer(markerA);
    markerA = L.marker([lat, lng], { icon: iconA }).addTo(map).bindPopup(`<strong>${label}</strong>`);
    map.panTo([lat, lng]);
  }

  function setPointB(lat, lng, label = 'Destino (Punto B)') {
    if (markerB) map.removeLayer(markerB);
    markerB = L.marker([lat, lng], { icon: iconB }).addTo(map).bindPopup(`<strong>${label}</strong>`);
    map.panTo([lat, lng]);
  }

  function drawRoute(coordsArray) {
    if (routeLayer) map.removeLayer(routeLayer);
    routeLayer = L.polyline(coordsArray, {
      color: '#2563EB',
      weight: 5,
      opacity: 0.85,
      dashArray: '8, 6'
    }).addTo(map);
    map.fitBounds(routeLayer.getBounds(), { padding: [36, 36] });
  }

  if (typeof options.onMapClick === 'function') {
    map.on('click', (e) => {
      const { lat, lng } = e.latlng;
      if (!isInsideVillavicencio(lat, lng)) {
        if (window.showToast) window.showToast('Selecciona un punto dentro de Villavicencio, Meta.', 'warning');
        return;
      }
      const nearestLabel = reverseFindNearestVillavicencioPlace(lat, lng);
      options.onMapClick({ lat, lng, label: nearestLabel });
    });
  }

  setTimeout(() => map.invalidateSize(), 250);

  return {
    map,
    setPointA,
    setPointB,
    drawRoute,
    invalidate: () => map.invalidateSize(),
    destroy: () => map.remove()
  };
}