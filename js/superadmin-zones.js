import { db, doc, getDoc, setDoc, serverTimestamp } from './firebase-config.js';
import { createVillavicencioMap, searchVillavicencioAddress, VILLAVICENCIO_CENTER } from './villavicencio-map.js';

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
  const cleanZonas = zonas.map((z) => ({
    id: z.id || `z_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    nombre: String(z.nombre || '').trim(),
    tipo: z.tipo === 'aledano' ? 'aledano' : 'zona',
    lat: Number(z.lat),
    lng: Number(z.lng),
    radioKm: Math.max(0.3, Number(z.radioKm) || 1.2),
    color: z.color || (z.tipo === 'aledano' ? '#F59E0B' : '#2563EB')
  }));

  await setDoc(doc(db, 'configuracion_plataforma', 'zonas_villavicencio'), {
    zonas: cleanZonas,
    actualizadoEn: serverTimestamp()
  }, { merge: true });

  return cleanZonas;
}

export async function openSuperAdminZonesMapModal({ openModal, closeModal, rootEl }) {
  let zonas = await fetchGlobalZonasVillavicencio();
  let selectedCoords = { ...VILLAVICENCIO_CENTER };
  let mapInstance = null;

  const drawModal = () => {
    if (mapInstance) {
      mapInstance.destroy();
      mapInstance = null;
    }

    openModal(`
      <div class="p-6 space-y-4">
        <div class="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <h3 class="text-lg font-extrabold text-white">Sectorización Inicial en Mapa (Villavicencio)</h3>
            <p class="text-xs text-slate-400">Dibuja zonas y sectores aledaños en el mapa. Sin precios (cada empresa define los suyos).</p>
          </div>
          <button id="saz-close-btn" type="button" class="text-slate-400 hover:text-white text-xl font-bold">&times;</button>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="space-y-3">
            <div id="saz-map" class="h-72 rounded-xl overflow-hidden border border-slate-700 bg-slate-950"></div>
            <p id="saz-coords-label" class="text-[11px] font-mono text-blue-300">
              Centro seleccionado: ${selectedCoords.lat.toFixed(5)}, ${selectedCoords.lng.toFixed(5)} (toca el mapa para mover)
            </p>
          </div>

          <div class="space-y-3 text-xs">
            <form id="saz-form" class="bg-[#090D16] border border-slate-800 rounded-xl p-3.5 space-y-2.5">
              <p class="font-extrabold text-white uppercase text-[11px]">Nueva Zona / Aledaño</p>
              <input id="saz-search" type="search" placeholder="Buscar barrio/sector en Villavicencio..." class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white" />
              <div id="saz-search-list" class="hidden bg-[#111827] border border-slate-700 rounded-lg max-h-28 overflow-y-auto divide-y divide-slate-800"></div>

              <input id="saz-nombre" type="text" required placeholder="Nombre exacto (Ej: Ciudad Porfía, Centro, Catama)" class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-bold" />
              <div class="grid grid-cols-2 gap-2">
                <select id="saz-tipo" class="px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-bold">
                  <option value="zona">Zona Urbana</option>
                  <option value="aledano">Sector Aledaño</option>
                </select>
                <input id="saz-radio" type="number" step="0.2" min="0.3" max="8" value="1.4" placeholder="Radio km" class="px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-mono font-bold" />
              </div>
              <button type="submit" class="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-extrabold">
                + Guardar Zona en el Mapa
              </button>
            </form>

            <div class="space-y-1.5 max-h-44 overflow-y-auto">
              ${zonas.length === 0 ? '<p class="text-slate-400 text-center py-3">Sin zonas creadas aún.</p>' : zonas.map((z, idx) => `
                <div class="p-2.5 rounded-lg bg-[#090D16] border border-slate-800 flex items-center justify-between gap-2">
                  <div>
                    <p class="font-bold text-white">${z.nombre} <span class="px-1.5 py-0.5 rounded text-[10px] ${z.tipo === 'aledano' ? 'bg-amber-500/20 text-amber-300' : 'bg-blue-500/20 text-blue-300'}">${z.tipo === 'aledano' ? 'Aledaño' : 'Zona'}</span></p>
                    <p class="text-[10px] text-slate-400 font-mono">Radio: ${z.radioKm} km</p>
                  </div>
                  <button type="button" data-saz-del="${idx}" class="px-2 py-1 rounded bg-rose-500/20 text-rose-300 font-bold">Eliminar</button>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      </div>
    `);

    const card = rootEl.querySelector('#sa-modal-card');
    card.querySelector('#saz-close-btn').addEventListener('click', () => {
      if (mapInstance) { mapInstance.destroy(); mapInstance = null; }
      closeModal();
    });

    setTimeout(() => {
      mapInstance = createVillavicencioMap('saz-map', {
        zoom: 13,
        zones: zonas,
        onMapClick: ({ lat, lng, label }) => {
          selectedCoords = { lat, lng };
          mapInstance.setPointA(lat, lng, label || 'Centro de Zona');
          const lbl = card.querySelector('#saz-coords-label');
          if (lbl) lbl.textContent = `Centro seleccionado: ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
          const nameInput = card.querySelector('#saz-nombre');
          if (nameInput && !nameInput.value.trim()) {
            nameInput.value = label.replace(/^Cerca a\s+/i, '').replace(/,\s*Villavicencio$/i, '');
          }
        }
      });
      if (mapInstance) {
        mapInstance.setPointA(selectedCoords.lat, selectedCoords.lng, 'Punto seleccionado');
      }
    }, 80);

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
            <p class="font-bold">${h.titulo}</p>
          </button>
        `).join('');
        searchList.querySelectorAll('[data-saz-hit]').forEach((b) => {
          b.addEventListener('click', () => {
            const hit = hits[Number(b.dataset.sazHit)];
            selectedCoords = { lat: hit.lat, lng: hit.lng };
            searchList.classList.add('hidden');
            card.querySelector('#saz-nombre').value = hit.titulo.replace(/,\s*Villavicencio$/i, '');
            if (mapInstance) mapInstance.setPointA(hit.lat, hit.lng, hit.titulo);
            const lbl = card.querySelector('#saz-coords-label');
            if (lbl) lbl.textContent = `Centro seleccionado: ${hit.lat.toFixed(5)}, ${hit.lng.toFixed(5)}`;
          });
        });
      }, 250);
    });

    card.querySelector('#saz-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const tipo = card.querySelector('#saz-tipo').value;
      const nuevaZona = {
        id: `zona_${Date.now()}`,
        nombre: card.querySelector('#saz-nombre').value.trim(),
        tipo,
        lat: selectedCoords.lat,
        lng: selectedCoords.lng,
        radioKm: Number(card.querySelector('#saz-radio').value) || 1.2,
        color: tipo === 'aledano' ? '#F59E0B' : '#2563EB'
      };
      zonas = await saveGlobalZonasVillavicencio([...zonas, nuevaZona]);
      window.showToast(`Zona "${nuevaZona.nombre}" guardada en el mapa.`, 'success');
      drawModal();
    });

    card.querySelectorAll('[data-saz-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        const idx = Number(b.dataset.sazDel);
        zonas.splice(idx, 1);
        zonas = await saveGlobalZonasVillavicencio(zonas);
        window.showToast('Zona eliminada.', 'info');
        drawModal();
      });
    });
  };

  drawModal();
}