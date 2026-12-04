import { db, doc, onSnapshot } from './firebase-config.js';
import { createVillavicencioMap, calculateVillavicencioRoute, VILLAVICENCIO_CENTER } from './villavicencio-map.js';

export function mountLiveGPSViewer(container, options = {}) {
  if (!container) return () => {};

  const {
    empresaId,
    orderId = null,
    driverId: initialDriverId = null,
    origenCoords = null,
    destinoCoords = null,
    roleLabel = 'Monitor'
  } = options;

  const mapId = `gps-live-map-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  let currentDriverId = initialDriverId;
  let unsubOrder = null;
  let unsubDriver = null;
  let mapInst = null;
  let driverMarker = null;

  container.innerHTML = `
    <div class="border border-slate-200 rounded-2xl overflow-hidden bg-slate-50">
      <div class="px-3.5 py-2.5 bg-slate-900 text-white flex items-center justify-between text-xs">
        <span class="font-extrabold">GPS en Vivo &bull; ${roleLabel}</span>
        <span id="${mapId}-status" class="text-[11px] text-emerald-400 font-bold">Conectando...</span>
      </div>
      <div id="${mapId}" class="h-64 w-full"></div>
    </div>
  `;

  const statusEl = container.querySelector(`#${mapId}-status`);

  function updateDriverPin(ubicacion) {
    if (!mapInst?.map || !ubicacion?.lat || !ubicacion?.lng || typeof L === 'undefined') return;
    const { lat, lng, accuracy } = ubicacion;

    if (driverMarker) {
      driverMarker.setLatLng([lat, lng]);
    } else {
      const icon = L.divIcon({
        className: 'live-gps-driver-pin',
        html: '<div style="width:32px;height:32px;border-radius:50%;background:#10B981;color:#fff;font-size:16px;display:flex;align-items:center;justify-content:center;border:3px solid #fff;box-shadow:0 3px 10px rgba(0,0,0,0.4);">🛵</div>',
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      });
      driverMarker = L.marker([lat, lng], { icon }).addTo(mapInst.map).bindPopup('<strong>Domiciliario en ruta</strong>');
    }
    if (statusEl) {
      statusEl.textContent = `GPS activo (±${accuracy || 15}m)`;
    }
  }

  function listenDriver(dId) {
    if (unsubDriver) { unsubDriver(); unsubDriver = null; }
    if (!empresaId || !dId) {
      if (statusEl) statusEl.textContent = 'Sin domiciliario asignado';
      return;
    }
    unsubDriver = onSnapshot(doc(db, 'empresas', empresaId, 'domiciliarios', dId), (snap) => {
      if (!snap.exists()) return;
      const data = snap.data();
      if (data.ubicacionActual?.lat) {
        updateDriverPin(data.ubicacionActual);
      } else if (statusEl) {
        statusEl.textContent = `${data.nombre || 'Domiciliario'} (esperando señal GPS)`;
      }
    });
  }

  setTimeout(async () => {
    mapInst = createVillavicencioMap(mapId, { zoom: 14 });
    if (!mapInst) return;

    const pA = origenCoords?.lat ? origenCoords : VILLAVICENCIO_CENTER;
    const pB = destinoCoords?.lat ? destinoCoords : null;

    if (origenCoords?.lat) mapInst.setPointA(pA.lat, pA.lng, 'Origen (Punto A)');
    if (pB) {
      mapInst.setPointB(pB.lat, pB.lng, 'Destino (Punto B)');
      const route = await calculateVillavicencioRoute(pA, pB);
      mapInst.drawRoute(route.geometry);
    }

    listenDriver(currentDriverId);
  }, 60);

  if (empresaId && orderId) {
    unsubOrder = onSnapshot(doc(db, 'empresas', empresaId, 'pedidos', orderId), (snap) => {
      if (!snap.exists()) return;
      const ord = snap.data();
      if (ord.domiciliarioId && ord.domiciliarioId !== currentDriverId) {
        currentDriverId = ord.domiciliarioId;
        listenDriver(currentDriverId);
      }
    });
  }

  return () => {
    if (unsubOrder) unsubOrder();
    if (unsubDriver) unsubDriver();
    if (mapInst) { mapInst.destroy(); mapInst = null; }
  };
}