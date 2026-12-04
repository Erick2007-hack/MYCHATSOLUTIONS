import { db, doc, getDoc, setDoc, serverTimestamp } from './firebase-config.js';
import {
  searchVillavicencioAddress,
  calculateHaversineKm,
  VILLAVICENCIO_CENTER
} from './villavicencio-map.js';

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getZonaDefaultColor(tipo) {
  return tipo === 'aledano' ? '#F59E0B' : '#2563EB';
}

function normalizePolygon(rawPoly) {
  if (!Array.isArray(rawPoly)) return null;
  const pts = rawPoly
    .map((p) => ({ lat: Number(p?.lat), lng: Number(p?.lng) }))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  return pts.length >= 3 ? pts : null;
}

function computePolygonBounds(poligono, fallbackCenter) {
  if (!Array.isArray(poligono) || poligono.length < 3) {
    return { lat: fallbackCenter.lat, lng: fallbackCenter.lng, radioKm: 1.4 };
  }
  const sum = poligono.reduce(
    (acc, p) => ({ lat: acc.lat + p.lat, lng: acc.lng + p.lng }),
    { lat: 0, lng: 0 }
  );
  const center = {
    lat: sum.lat / poligono.length,
    lng: sum.lng / poligono.length
  };
  let maxKm = 0.3;
  for (const p of poligono) {
    const d = calculateHaversineKm(center, p);
    if (d > maxKm) maxKm = d;
  }
  return {
    lat: Number(center.lat.toFixed(6)),
    lng: Number(center.lng.toFixed(6)),
    radioKm: Number(Math.max(0.25, maxKm).toFixed(2))
  };
}

function circleToSquarePolygon(center, radioKm) {
  const latDeg = (radioKm * 0.85) / 111.32;
  const cosLat = Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
  const lngDeg = (radioKm * 0.85) / (111.32 * cosLat);
  return [
    { lat: Number((center.lat + latDeg).toFixed(6)), lng: Number((center.lng - lngDeg).toFixed(6)) }, // NW
    { lat: Number((center.lat + latDeg).toFixed(6)), lng: Number((center.lng + lngDeg).toFixed(6)) }, // NE
    { lat: Number((center.lat - latDeg).toFixed(6)), lng: Number((center.lng + lngDeg).toFixed(6)) }, // SE
    { lat: Number((center.lat - latDeg).toFixed(6)), lng: Number((center.lng - lngDeg).toFixed(6)) }  // SW
  ];
}

function getEdgeHandleCoords(center, radioKm) {
  const cosLat = Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
  const dLng = radioKm / (111.32 * cosLat);
  return {
    lat: center.lat,
    lng: center.lng + dLng
  };
}

export async function fetchGlobalZonasVillavicencio() {
  try {
    const snap = await getDoc(doc(db, 'configuracion_plataforma', 'zonas_villavicencio'));
    if (snap.exists() && Array.isArray(snap.data().zonas)) {
      return snap.data().zonas;
    }
  } catch (err) {
    console.warn('No se pudieron cargar las zonas globales:', err.message);
  }
  return [];
}

export async function saveGlobalZonasVillavicencio(zonas = []) {
  // Se guardan exclusivamente geometrías (sin precios predeterminados)
  const cleanZonas = zonas.map((z) => {
    const tipo = z.tipo === 'aledano' ? 'aledano' : 'zona';
    const poligono = normalizePolygon(z.poligono);
    let lat = Number(z.lat);
    let lng = Number(z.lng);
    let radioKm = Math.max(0.2, Number(z.radioKm) || 1.2);

    if (poligono) {
      const bounds = computePolygonBounds(poligono, { lat, lng });
      lat = bounds.lat;
      lng = bounds.lng;
      radioKm = bounds.radioKm;
    }

    const clean = {
      id: z.id || `z_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      nombre: String(z.nombre || '').trim(),
      tipo,
      forma: poligono ? 'poligono' : 'circulo',
      lat,
      lng,
      radioKm: Number(radioKm.toFixed(2)),
      color: z.color || getZonaDefaultColor(tipo)
    };
    if (poligono) clean.poligono = poligono;
    return clean;
  });

  await setDoc(doc(db, 'configuracion_plataforma', 'zonas_villavicencio'), {
    zonas: cleanZonas,
    actualizadoEn: serverTimestamp()
  }, { merge: true });

  return cleanZonas;
}

export async function openSuperAdminZonesMapModal({ openModal, closeModal, rootEl }) {
  let zonas = await fetchGlobalZonasVillavicencio();
  let editingIndex = -1; // -1 = creando zona nueva

  const draft = {
    nombre: '',
    tipo: 'zona',
    forma: 'circulo', // 'circulo' | 'poligono'
    lat: VILLAVICENCIO_CENTER.lat,
    lng: VILLAVICENCIO_CENTER.lng,
    radioKm: 1.4,
    poligono: null
  };

  let map = null;
  let staticLayerGroup = null;
  let editorLayerGroup = null;

  const setDraftNew = (center = VILLAVICENCIO_CENTER) => {
    editingIndex = -1;
    draft.nombre = '';
    draft.tipo = 'zona';
    draft.forma = 'circulo';
    draft.lat = center.lat;
    draft.lng = center.lng;
    draft.radioKm = 1.4;
    draft.poligono = null;
  };

  const loadZoneIntoDraft = (idx) => {
    const z = zonas[idx];
    if (!z) return;
    editingIndex = idx;
    draft.nombre = z.nombre || '';
    draft.tipo = z.tipo === 'aledano' ? 'aledano' : 'zona';
    const poly = normalizePolygon(z.poligono);
    draft.forma = poly ? 'poligono' : 'circulo';
    draft.lat = Number(z.lat) || VILLAVICENCIO_CENTER.lat;
    draft.lng = Number(z.lng) || VILLAVICENCIO_CENTER.lng;
    draft.radioKm = Math.max(0.2, Number(z.radioKm) || 1.4);
    draft.poligono = poly ? poly.map((p) => ({ ...p })) : null;
  };

  const destroyMap = () => {
    if (map) {
      try { map.remove(); } catch {}
      map = null;
    }
    staticLayerGroup = null;
    editorLayerGroup = null;
  };

  const getModalCard = () => rootEl.querySelector('#sa-modal-card');

  const restoreModalWidth = () => {
    const card = getModalCard();
    if (card) {
      card.classList.remove('max-w-5xl');
      card.classList.add('max-w-3xl');
    }
  };

  const syncSidebarControls = () => {
    const card = getModalCard();
    if (!card) return;
    const lblCoords = card.querySelector('#saz-coords-label');
    const lblRange = card.querySelector('#saz-range-label');
    const rngSlider = card.querySelector('#saz-radio-slider');
    const inpRadio = card.querySelector('#saz-radio');
    const btnToggleShape = card.querySelector('#saz-btn-toggle-shape');
    const shapeHint = card.querySelector('#saz-shape-hint');

    if (lblCoords) {
      lblCoords.textContent = `Centro: ${draft.lat.toFixed(5)}, ${draft.lng.toFixed(5)}`;
    }
    if (lblRange) {
      const metros = Math.round(draft.radioKm * 1000);
      lblRange.textContent = draft.forma === 'poligono'
        ? `Polígono (${draft.poligono?.length || 4} esquinas • ~${draft.radioKm.toFixed(2)} km)`
        : `Radio: ${draft.radioKm.toFixed(2)} km (${metros.toLocaleString('es-CO')} m) • Diámetro: ${(draft.radioKm * 2).toFixed(2)} km`;
    }
    if (rngSlider && document.activeElement !== rngSlider) {
      rngSlider.value = String(draft.radioKm.toFixed(2));
      rngSlider.disabled = draft.forma === 'poligono';
    }
    if (inpRadio && document.activeElement !== inpRadio) {
      inpRadio.value = String(draft.radioKm.toFixed(2));
      inpRadio.disabled = draft.forma === 'poligono';
    }
    if (btnToggleShape) {
      btnToggleShape.textContent = draft.forma === 'poligono'
        ? '◯ Volver a Círculo'
        : '⬠ Cuadrar por Esquinas';
    }
    if (shapeHint) {
      shapeHint.textContent = draft.forma === 'poligono'
        ? 'Arrastra los puntos blancos para cuadrar las esquinas. Toca "+" para añadir otra esquina.'
        : 'Arrastra el pin central para mover la zona, y el pin ↔ del borde (o el control) para ajustar el rango.';
    }
  };

  const renderStaticZonesOnMap = () => {
    const L = window.L;
    if (!L || !map || !staticLayerGroup) return;
    staticLayerGroup.clearLayers();

    zonas.forEach((z, idx) => {
      if (idx === editingIndex) return; // La zona en edición se dibuja en editorLayerGroup
      const color = z.color || getZonaDefaultColor(z.tipo);
      const poly = normalizePolygon(z.poligono);

      const layer = poly
        ? L.polygon(poly.map((p) => [p.lat, p.lng]), {
            color,
            fillColor: color,
            fillOpacity: 0.16,
            weight: 2,
            dashArray: '4,4'
          })
        : L.circle([Number(z.lat), Number(z.lng)], {
            radius: (Number(z.radioKm) || 1.2) * 1000,
            color,
            fillColor: color,
            fillOpacity: 0.16,
            weight: 2,
            dashArray: '4,4'
          });

      layer.bindTooltip(
        `<strong>${escapeHtml(z.nombre)}</strong> (${z.tipo === 'aledano' ? 'Aledaño' : 'Zona'} • ${Number(z.radioKm || 1.2).toFixed(2)} km)<br/><em>Clic para editar/mover</em>`,
        { sticky: true }
      );
      layer.on('click', (ev) => {
        L.DomEvent.stopPropagation(ev);
        loadZoneIntoDraft(idx);
        drawModal(true);
      });
      layer.addTo(staticLayerGroup);
    });
  };

  const renderEditorOverlayOnMap = () => {
    const L = window.L;
    if (!L || !map || !editorLayerGroup) return;
    editorLayerGroup.clearLayers();

    const color = getZonaDefaultColor(draft.tipo);

    if (draft.forma === 'poligono') {
      if (!Array.isArray(draft.poligono) || draft.poligono.length < 3) {
        draft.poligono = circleToSquarePolygon({ lat: draft.lat, lng: draft.lng }, draft.radioKm);
      }

      const bounds = computePolygonBounds(draft.poligono, draft);
      draft.lat = bounds.lat;
      draft.lng = bounds.lng;
      draft.radioKm = bounds.radioKm;

      const polyLayer = L.polygon(
        draft.poligono.map((p) => [p.lat, p.lng]),
        {
          color,
          fillColor: color,
          fillOpacity: 0.30,
          weight: 3
        }
      ).addTo(editorLayerGroup);

      // Pin central para mover todo el polígono de una vez
      let prevCenter = { lat: draft.lat, lng: draft.lng };
      const centerIcon = L.divIcon({
        className: 'saz-center-pin',
        html: `<div style="width:28px;height:28px;border-radius:9999px;background:${color};border:3px solid #fff;box-shadow:0 3px 10px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;color:#fff;font-size:13px;font-weight:900;cursor:move;" title="Arrastra para mover toda la zona">✥</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });

      const centerMarker = L.marker([draft.lat, draft.lng], {
        icon: centerIcon,
        draggable: true
      }).addTo(editorLayerGroup);

      centerMarker.on('drag', (ev) => {
        const cur = ev.target.getLatLng();
        const dLat = cur.lat - prevCenter.lat;
        const dLng = cur.lng - prevCenter.lng;
        prevCenter = { lat: cur.lat, lng: cur.lng };
        draft.poligono = draft.poligono.map((p) => ({ lat: p.lat + dLat, lng: p.lng + dLng }));
        draft.lat = cur.lat;
        draft.lng = cur.lng;
        polyLayer.setLatLngs(draft.poligono.map((p) => [p.lat, p.lng]));
        syncSidebarControls();
      });

      centerMarker.on('dragend', () => {
        renderEditorOverlayOnMap();
        syncSidebarControls();
      });

      // Marcadores de esquinas arrastrables
      draft.poligono.forEach((pt, vIdx) => {
        const vIcon = L.divIcon({
          className: 'saz-vertex-pin',
          html: `<div style="width:18px;height:18px;border-radius:9999px;background:#fff;border:3px solid ${color};box-shadow:0 2px 6px rgba(0,0,0,.45);cursor:grab;"></div>`,
          iconSize: [18, 18],
          iconAnchor: [9, 9]
        });

        const vMarker = L.marker([pt.lat, pt.lng], {
          icon: vIcon,
          draggable: true
        }).addTo(editorLayerGroup);

        vMarker.bindTooltip(
          draft.poligono.length > 3 ? 'Arrastra para cuadrar (clic derecho elimina esquina)' : 'Arrastra para cuadrar esquina',
          { direction: 'top' }
        );

        vMarker.on('drag', (ev) => {
          const pos = ev.target.getLatLng();
          draft.poligono[vIdx] = { lat: Number(pos.lat.toFixed(6)), lng: Number(pos.lng.toFixed(6)) };
          polyLayer.setLatLngs(draft.poligono.map((p) => [p.lat, p.lng]));
          const b = computePolygonBounds(draft.poligono, draft);
          draft.lat = b.lat;
          draft.lng = b.lng;
          draft.radioKm = b.radioKm;
          centerMarker.setLatLng([b.lat, b.lng]);
          prevCenter = { lat: b.lat, lng: b.lng };
          syncSidebarControls();
        });

        vMarker.on('dragend', () => {
          renderEditorOverlayOnMap();
          syncSidebarControls();
        });

        vMarker.on('contextmenu', (ev) => {
          L.DomEvent.stopPropagation(ev);
          if (draft.poligono.length <= 3) return;
          draft.poligono.splice(vIdx, 1);
          renderEditorOverlayOnMap();
          syncSidebarControls();
        });

        // Punto medio "+" para insertar una esquina nueva entre vIdx y el siguiente
        const nextPt = draft.poligono[(vIdx + 1) % draft.poligono.length];
        const midLat = (pt.lat + nextPt.lat) / 2;
        const midLng = (pt.lng + nextPt.lng) / 2;
        const midIcon = L.divIcon({
          className: 'saz-mid-pin',
          html: `<div style="width:16px;height:16px;border-radius:9999px;background:#0F172A;color:#fff;border:2px solid #fff;font-size:11px;line-height:12px;text-align:center;font-weight:900;box-shadow:0 1px 4px rgba(0,0,0,.45);cursor:pointer;" title="Agregar esquina aquí">+</div>`,
          iconSize: [16, 16],
          iconAnchor: [8, 8]
        });

        const midMarker = L.marker([midLat, midLng], { icon: midIcon }).addTo(editorLayerGroup);
        midMarker.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          draft.poligono.splice(vIdx + 1, 0, {
            lat: Number(midLat.toFixed(6)),
            lng: Number(midLng.toFixed(6))
          });
          renderEditorOverlayOnMap();
          syncSidebarControls();
        });
      });
    } else {
      // MODO CÍRCULO INTERACTIVO (Rango sombreado + centro arrastrable + borde arrastrable)
      const circleLayer = L.circle([draft.lat, draft.lng], {
        radius: draft.radioKm * 1000,
        color,
        fillColor: color,
        fillOpacity: 0.28,
        weight: 3
      }).addTo(editorLayerGroup);

      const centerIcon = L.divIcon({
        className: 'saz-center-pin',
        html: `<div style="width:30px;height:30px;border-radius:9999px;background:${color};border:3px solid #fff;box-shadow:0 3px 12px rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;color:#fff;font-size:14px;font-weight:900;cursor:move;" title="Arrastra para mover el centro">✥</div>`,
        iconSize: [30, 30],
        iconAnchor: [15, 15]
      });

      const edgeIcon = L.divIcon({
        className: 'saz-edge-pin',
        html: `<div style="padding:2px 6px;border-radius:9999px;background:#0F172A;color:#fff;border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.5);font-size:11px;font-weight:900;white-space:nowrap;cursor:ew-resize;" title="Arrastra para agrandar o achicar el rango">↔</div>`,
        iconSize: [28, 22],
        iconAnchor: [14, 11]
      });

      const centerMarker = L.marker([draft.lat, draft.lng], {
        icon: centerIcon,
        draggable: true
      }).addTo(editorLayerGroup);

      const edgeCoords = getEdgeHandleCoords(draft, draft.radioKm);
      const edgeMarker = L.marker([edgeCoords.lat, edgeCoords.lng], {
        icon: edgeIcon,
        draggable: true
      }).addTo(editorLayerGroup);

      centerMarker.on('drag', (ev) => {
        const pos = ev.target.getLatLng();
        draft.lat = Number(pos.lat.toFixed(6));
        draft.lng = Number(pos.lng.toFixed(6));
        circleLayer.setLatLng([draft.lat, draft.lng]);
        const nextEdge = getEdgeHandleCoords(draft, draft.radioKm);
        edgeMarker.setLatLng([nextEdge.lat, nextEdge.lng]);
        syncSidebarControls();
      });

      edgeMarker.on('drag', (ev) => {
        const pos = ev.target.getLatLng();
        const distKm = calculateHaversineKm({ lat: draft.lat, lng: draft.lng }, { lat: pos.lat, lng: pos.lng });
        draft.radioKm = Number(Math.max(0.2, Math.min(10, distKm)).toFixed(2));
        circleLayer.setRadius(draft.radioKm * 1000);
        syncSidebarControls();
      });

      edgeMarker.on('dragend', () => {
        const snapped = getEdgeHandleCoords(draft, draft.radioKm);
        edgeMarker.setLatLng([snapped.lat, snapped.lng]);
      });
    }

    syncSidebarControls();
  };

  const initMapIfNeeded = (preserveView = false) => {
    const L = window.L;
    const mapEl = rootEl.querySelector('#saz-map');
    if (!L || !mapEl) return;

    const prevZoom = map ? map.getZoom() : 13;
    const prevCenter = map ? map.getCenter() : null;
    destroyMap();

    map = L.map(mapEl, {
      center: preserveView && prevCenter ? [prevCenter.lat, prevCenter.lng] : [draft.lat, draft.lng],
      zoom: preserveView ? prevZoom : 13,
      zoomControl: true
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap',
      maxZoom: 19
    }).addTo(map);

    staticLayerGroup = L.layerGroup().addTo(map);
    editorLayerGroup = L.layerGroup().addTo(map);

    map.on('click', (ev) => {
      const { lat, lng } = ev.latlng;
      if (draft.forma === 'poligono' && Array.isArray(draft.poligono)) {
        const dLat = lat - draft.lat;
        const dLng = lng - draft.lng;
        draft.poligono = draft.poligono.map((p) => ({ lat: p.lat + dLat, lng: p.lng + dLng }));
      }
      draft.lat = Number(lat.toFixed(6));
      draft.lng = Number(lng.toFixed(6));
      renderEditorOverlayOnMap();
    });

    renderStaticZonesOnMap();
    renderEditorOverlayOnMap();

    setTimeout(() => {
      if (map) map.invalidateSize();
    }, 120);
  };

  const drawModal = (preserveView = false) => {
    const isEditing = editingIndex >= 0 && zonas[editingIndex];
    const prevCenter = map ? map.getCenter() : null;
    const prevZoom = map ? map.getZoom() : 13;
    destroyMap();

    openModal(`
      <div class="p-5 sm:p-6 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <h3 class="text-lg font-extrabold text-white">Sectorización Visual en Mapa (Villavicencio)</h3>
            <p class="text-xs text-slate-400">Observa el área cubierta en tiempo real, arrastra el centro o estira/cuadra el rango. Sin precios predeterminados.</p>
          </div>
          <div class="flex items-center gap-2">
            ${isEditing ? `<button id="saz-btn-new-mode" type="button" class="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold">+ Nueva Zona</button>` : ''}
            <button id="saz-close-btn" type="button" class="text-slate-400 hover:text-white text-2xl font-bold leading-none px-1">&times;</button>
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <!-- MAPA INTERACTIVO GRANDE -->
          <div class="lg:col-span-7 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2 bg-[#090D16] border border-slate-800 rounded-xl px-3 py-2 text-xs">
              <div class="flex items-center gap-2">
                <span class="px-2 py-0.5 rounded font-extrabold ${isEditing ? 'bg-amber-500/20 text-amber-300' : 'bg-blue-500/20 text-blue-300'}">
                  ${isEditing ? `Editando: ${escapeHtml(zonas[editingIndex].nombre)}` : 'Creando Nueva Zona'}
                </span>
                <span id="saz-range-label" class="font-mono text-[11px] text-emerald-400 font-bold"></span>
              </div>
              <button id="saz-btn-toggle-shape" type="button" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white font-bold text-[11px] transition"></button>
            </div>

            <div id="saz-map" class="h-80 sm:h-96 lg:h-[430px] rounded-2xl overflow-hidden border border-slate-700 bg-slate-950"></div>

            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span id="saz-shape-hint"></span>
              <span id="saz-coords-label" class="font-mono text-blue-300"></span>
            </div>
          </div>

          <!-- CONTROLES Y LISTA DE ZONAS -->
          <div class="lg:col-span-5 space-y-3 text-xs">
            <form id="saz-form" class="bg-[#090D16] border border-slate-800 rounded-xl p-3.5 space-y-2.5">
              <div class="flex items-center justify-between">
                <p class="font-extrabold text-white uppercase text-[11px]">
                  ${isEditing ? 'Editar Zona Seleccionada' : 'Nueva Zona / Aledaño'}
                </p>
                <span class="text-[10px] text-slate-400">Azul: Zona &bull; Ámbar: Aledaño</span>
              </div>

              <input id="saz-search" type="search" placeholder="Buscar barrio o glorieta para centrar..." class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white" />
              <div id="saz-search-list" class="hidden bg-[#111827] border border-slate-700 rounded-lg max-h-28 overflow-y-auto divide-y divide-slate-800"></div>

              <input id="saz-nombre" type="text" required value="${escapeHtml(draft.nombre)}" placeholder="Nombre exacto (Ej: Ciudad Porfía, Centro, Catama)" class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-bold" />

              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="block text-[10px] font-bold uppercase text-slate-400 mb-1">Tipo</label>
                  <select id="saz-tipo" class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-bold">
                    <option value="zona" ${draft.tipo === 'zona' ? 'selected' : ''}>Zona Urbana</option>
                    <option value="aledano" ${draft.tipo === 'aledano' ? 'selected' : ''}>Sector Aledaño</option>
                  </select>
                </div>
                <div>
                  <label class="block text-[10px] font-bold uppercase text-slate-400 mb-1">Radio (km)</label>
                  <input id="saz-radio" type="number" step="0.05" min="0.2" max="10" value="${draft.radioKm.toFixed(2)}" class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-mono font-bold" />
                </div>
              </div>

              <div class="space-y-1">
                <div class="flex justify-between text-[10px] text-slate-400">
                  <span>Ajuste rápido de cobertura</span>
                  <span>0.2 km — 10 km</span>
                </div>
                <input id="saz-radio-slider" type="range" min="0.2" max="10" step="0.05" value="${draft.radioKm.toFixed(2)}" class="w-full accent-blue-500 cursor-pointer" />
              </div>

              <button type="submit" class="w-full py-2.5 rounded-xl ${isEditing ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-blue-600 hover:bg-blue-500'} text-white font-extrabold transition">
                ${isEditing ? '✓ Guardar Cambios de esta Zona' : '+ Guardar Nueva Zona en el Mapa'}
              </button>
            </form>

            <div class="bg-[#090D16] border border-slate-800 rounded-xl p-3 space-y-2">
              <div class="flex items-center justify-between">
                <p class="font-extrabold text-slate-200 uppercase text-[11px]">Zonas Guardadas (${zonas.length})</p>
                <span class="text-[10px] text-slate-400">Clic para mover/cuadrar</span>
              </div>
              <div class="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                ${zonas.length === 0 ? '<p class="text-slate-500 text-center py-4">Sin zonas creadas aún.</p>' : zonas.map((z, idx) => `
                  <div class="p-2.5 rounded-lg border transition flex items-center justify-between gap-2 ${idx === editingIndex ? 'bg-blue-950/50 border-blue-500' : 'bg-[#111827] border-slate-800 hover:border-slate-700'}">
                    <button type="button" data-saz-edit="${idx}" class="flex-1 text-left">
                      <p class="font-bold text-white">
                        ${escapeHtml(z.nombre)}
                        <span class="ml-1 px-1.5 py-0.5 rounded text-[10px] ${z.tipo === 'aledano' ? 'bg-amber-500/20 text-amber-300' : 'bg-blue-500/20 text-blue-300'}">
                          ${z.tipo === 'aledano' ? 'Aledaño' : 'Zona'}
                        </span>
                      </p>
                      <p class="text-[10px] text-slate-400 font-mono">
                        ${z.poligono?.length >= 3 ? `Polígono (${z.poligono.length} esq.) • ~${Number(z.radioKm || 1.2).toFixed(2)} km` : `Radio: ${Number(z.radioKm || 1.2).toFixed(2)} km`}
                      </p>
                    </button>
                    <button type="button" data-saz-del="${idx}" class="px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 font-bold">Eliminar</button>
                  </div>
                `).join('')}
              </div>
            </div>
          </div>
        </div>
      </div>
    `);

    const card = getModalCard();
    card.classList.remove('max-w-3xl');
    card.classList.add('max-w-5xl');

    card.querySelector('#saz-close-btn').addEventListener('click', () => {
      destroyMap();
      restoreModalWidth();
      closeModal();
    });

    card.querySelector('#saz-btn-new-mode')?.addEventListener('click', () => {
      const center = map ? map.getCenter() : VILLAVICENCIO_CENTER;
      setDraftNew({ lat: center.lat, lng: center.lng });
      drawModal(true);
    });

    setTimeout(() => {
      initMapIfNeeded(preserveView);
      if (preserveView && prevCenter && map) {
        map.setView(prevCenter, prevZoom, { animate: false });
      } else if (isEditing && map) {
        map.setView([draft.lat, draft.lng], Math.max(13, map.getZoom()));
      }
    }, 60);

    // Toggle Círculo <-> Polígono de esquinas
    card.querySelector('#saz-btn-toggle-shape').addEventListener('click', () => {
      if (draft.forma === 'circulo') {
        draft.forma = 'poligono';
        draft.poligono = circleToSquarePolygon({ lat: draft.lat, lng: draft.lng }, draft.radioKm);
      } else {
        draft.forma = 'circulo';
        draft.poligono = null;
      }
      renderEditorOverlayOnMap();
    });

    // Tipo (Zona / Aledaño) actualiza color en vivo
    card.querySelector('#saz-tipo').addEventListener('change', (e) => {
      draft.tipo = e.target.value === 'aledano' ? 'aledano' : 'zona';
      renderEditorOverlayOnMap();
    });

    // Nombre en vivo
    card.querySelector('#saz-nombre').addEventListener('input', (e) => {
      draft.nombre = e.target.value;
    });

    // Radio numérico + Slider sincronizados en tiempo real con el círculo en el mapa
    const applyRadioChange = (rawVal) => {
      const val = Number(rawVal);
      if (!Number.isFinite(val)) return;
      draft.radioKm = Number(Math.max(0.2, Math.min(10, val)).toFixed(2));
      if (draft.forma === 'circulo') {
        renderEditorOverlayOnMap();
      }
    };

    card.querySelector('#saz-radio-slider').addEventListener('input', (e) => applyRadioChange(e.target.value));
    card.querySelector('#saz-radio').addEventListener('input', (e) => applyRadioChange(e.target.value));

    // Buscador de barrios / direcciones en Villavicencio
    const searchInput = card.querySelector('#saz-search');
    const searchList = card.querySelector('#saz-search-list');
    let timer = null;
    searchInput.addEventListener('input', () => {
      clearTimeout(timer);
      const val = searchInput.value.trim();
      if (val.length < 3) { searchList.classList.add('hidden'); return; }
      timer = setTimeout(async () => {
        const hits = await searchVillavicencioAddress(val, true);
        if (!hits.length) { searchList.classList.add('hidden'); return; }
        searchList.classList.remove('hidden');
        searchList.innerHTML = hits.map((h, i) => `
          <button type="button" data-saz-hit="${i}" class="w-full text-left px-2.5 py-1.5 hover:bg-slate-800 text-white">
            <p class="font-bold">${escapeHtml(h.titulo)}</p>
          </button>
        `).join('');
        searchList.querySelectorAll('[data-saz-hit]').forEach((b) => {
          b.addEventListener('click', () => {
            const hit = hits[Number(b.dataset.sazHit)];
            searchList.classList.add('hidden');
            if (draft.forma === 'poligono' && Array.isArray(draft.poligono)) {
              const dLat = hit.lat - draft.lat;
              const dLng = hit.lng - draft.lng;
              draft.poligono = draft.poligono.map((p) => ({ lat: p.lat + dLat, lng: p.lng + dLng }));
            }
            draft.lat = hit.lat;
            draft.lng = hit.lng;
            const nombreInput = card.querySelector('#saz-nombre');
            if (nombreInput && !nombreInput.value.trim()) {
              draft.nombre = hit.titulo.replace(/,\s*Villavicencio$/i, '');
              nombreInput.value = draft.nombre;
            }
            if (map) map.setView([hit.lat, hit.lng], 14);
            renderEditorOverlayOnMap();
          });
        });
      }, 250);
    });

    // Guardar zona nueva o cambios de zona existente
    card.querySelector('#saz-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const nombre = card.querySelector('#saz-nombre').value.trim();
      if (!nombre) return;

      const tipo = card.querySelector('#saz-tipo').value === 'aledano' ? 'aledano' : 'zona';
      const payload = {
        id: isEditing ? zonas[editingIndex].id : `zona_${Date.now()}`,
        nombre,
        tipo,
        forma: draft.forma,
        lat: draft.lat,
        lng: draft.lng,
        radioKm: draft.radioKm,
        color: getZonaDefaultColor(tipo),
        ...(draft.forma === 'poligono' && draft.poligono ? { poligono: draft.poligono } : {})
      };

      const nextList = [...zonas];
      if (isEditing) nextList[editingIndex] = payload;
      else nextList.push(payload);

      zonas = await saveGlobalZonasVillavicencio(nextList);
      window.showToast(
        isEditing ? `Zona "${nombre}" actualizada.` : `Zona "${nombre}" guardada en el mapa.`,
        'success'
      );
      setDraftNew({ lat: payload.lat, lng: payload.lng });
      drawModal(true);
    });

    // Clic en lista para editar
    card.querySelectorAll('[data-saz-edit]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.sazEdit);
        loadZoneIntoDraft(idx);
        drawModal(false);
      });
    });

    // Eliminar zona
    card.querySelectorAll('[data-saz-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        const idx = Number(b.dataset.sazDel);
        const removed = zonas[idx];
        zonas.splice(idx, 1);
        zonas = await saveGlobalZonasVillavicencio(zonas);
        if (editingIndex === idx) setDraftNew();
        else if (editingIndex > idx) editingIndex--;
        window.showToast(`Zona "${removed?.nombre || ''}" eliminada.`, 'info');
        drawModal(true);
      });
    });
  };

  drawModal(false);
}
