import {
  db,
  doc,
  setDoc,
  updateDoc,
  addDoc,
  collection,
  serverTimestamp,
  createSecondaryAuthUser,
  formatCOP,
  slugify
} from './firebase-config.js';
import {
  createVillavicencioMap,
  searchVillavicencioAddress,
  calculateVillavicencioRoute,
  VILLAVICENCIO_CENTER
} from './villavicencio-map.js';
import { calculateUnifiedTariff, validateCompanyTariffConfig } from './tariff-engine.js';
import { fetchGlobalZonasVillavicencio } from './superadmin-zones.js';
import { mountLiveGPSViewer } from './gps-tracker.js';
import { mountOrderChatBox } from './order-chat.js';
import { obtenerFechaColombia } from './billing-engine.js';

export function shareAccessWhatsApp({ empresaNombre, phone, name, email, pass = '' }) {
  const cleanPhone = String(phone || '').replace(/\D/g, '');
  const baseUrl = `${window.location.origin}${window.location.pathname}`;
  const msg = [
    `Hola ${name}, aquí tienes tu acceso a ${empresaNombre || 'nuestra plataforma'}:`,
    `Enlace: ${baseUrl}`,
    email ? `Correo: ${email}` : '',
    pass ? `Contraseña: ${pass}` : ''
  ].filter(Boolean).join('\n');
  window.open(`https://wa.me/57${cleanPhone}?text=${encodeURIComponent(msg)}`, '_blank');
}

function displayNumOrEmpty(val) {
  return val === null || val === undefined || val === '' ? '' : String(val);
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Abre el mapa con las zonas/aledaños del SuperAdmin SIN precios predeterminados
 * para que cada empresa configure sus propias tarifas y valide vacíos.
 */
export async function openEmpresaZonesTariffMapModal({ empresaId, empresa, openModal, closeModal, rootEl }) {
  const globalZonas = await fetchGlobalZonasVillavicencio();
  const currentTariffs = empresa?.tarifas || {};
  const existingZonas = Array.isArray(currentTariffs.zonas)
    ? currentTariffs.zonas
    : (Array.isArray(currentTariffs.sectoresEspeciales) ? currentTariffs.sectoresEspeciales : []);

  // Combinar geometrías globales con precios ya guardados por esta empresa (sin inventar precios nuevos)
  const mergedZonas = globalZonas.map((gz) => {
    const match = existingZonas.find(
      (ez) => ez.id === gz.id || String(ez.nombre).toLowerCase() === String(gz.nombre).toLowerCase()
    );
    return {
      ...gz,
      tarifaBase: match && match.tarifaBase !== undefined ? match.tarifaBase : (match?.tarifaFija ?? ''),
      kmIncluidos: match && match.kmIncluidos !== undefined ? match.kmIncluidos : ''
    };
  });

  // Conservar zonas propias adicionales que la empresa tuviera si no están en globales
  existingZonas.forEach((ez) => {
    const exists = mergedZonas.some(
      (mz) => mz.id === ez.id || String(mz.nombre).toLowerCase() === String(ez.nombre).toLowerCase()
    );
    if (!exists) mergedZonas.push(ez);
  });

  let officeCoords = currentTariffs.oficinaCoords || null;
  let mapInst = null;
  let extraPolyLayers = [];

  openModal(`
    <div class="p-5 sm:p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <div>
          <h3 class="text-base sm:text-lg font-extrabold text-slate-900">Mapa de Zonas, Aledaños y Tarifas Propias</h3>
          <p class="text-xs text-slate-500">Define tus propios valores (sin tarifas predeterminadas). Todos los campos obligatorios deben llenarse.</p>
        </div>
        <button id="ezm-close" type="button" class="text-slate-400 hover:text-slate-700 text-2xl font-bold">&times;</button>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div class="space-y-2.5">
          <div class="flex items-center justify-between gap-2 text-xs">
            <span class="font-bold text-slate-700">Toca el mapa para ubicar tu Oficina Central:</span>
            <span id="ezm-office-status" class="font-mono text-[11px] font-bold ${officeCoords ? 'text-amber-700' : 'text-slate-400'}">
              ${officeCoords ? `Oficina: ${officeCoords.lat.toFixed(4)}, ${officeCoords.lng.toFixed(4)}` : 'Oficina sin ubicar'}
            </span>
          </div>
          <div id="ezm-map" class="h-80 lg:h-[420px] rounded-2xl overflow-hidden border border-slate-200"></div>
          <p class="text-[11px] text-slate-500">Azul = Zonas urbanas &bull; Ámbar = Sectores aledaños &bull; 🏢 = Tu oficina.</p>
        </div>

        <form id="ezm-form" class="space-y-3 text-xs max-h-[500px] overflow-y-auto pr-1">
          <div class="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2.5">
            <p class="font-extrabold uppercase text-slate-700">1. Tarifa Normal y Recargos Generales</p>
            <div class="grid grid-cols-2 gap-2.5">
              <div>
                <label class="block font-bold text-slate-600 mb-1">Tarifa normal por distancia (COP) *</label>
                <input id="ezm-tarifa-normal" type="number" min="0" step="100" required value="${displayNumOrEmpty(currentTariffs.tarifaNormal ?? currentTariffs.baseMinima)}" placeholder="Ingresa valor" class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-mono font-bold" />
              </div>
              <div>
                <label class="block font-bold text-slate-600 mb-1">Km incluidos en normal *</label>
                <input id="ezm-km-normales" type="number" min="0.5" step="0.5" required value="${displayNumOrEmpty(currentTariffs.kmNormales ?? currentTariffs.kmBaseIncluidos)}" placeholder="Ej: 2" class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-mono font-bold" />
              </div>
              <div>
                <label class="block font-bold text-slate-600 mb-1">Recargo pequeño desde oficina (COP) *</label>
                <input id="ezm-rec-oficina" type="number" min="0" step="100" required value="${displayNumOrEmpty(currentTariffs.recargoDesdeOficina)}" placeholder="Ingresa valor (0 si no aplica)" class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-mono font-bold" />
              </div>
              <div>
                <label class="block font-bold text-slate-600 mb-1">Adicional si se pasa de normal ($/km) *</label>
                <input id="ezm-adic-km" type="number" min="0" step="50" required value="${displayNumOrEmpty(currentTariffs.adicionalPorKmExcedente ?? currentTariffs.kmAdicional)}" placeholder="Ingresa valor por km" class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-mono font-bold" />
              </div>
            </div>
            <div>
              <label class="block font-bold text-slate-600 mb-1">Km desde oficina sin recargo (Opcional, 0 = siempre aplica)</label>
              <input id="ezm-km-ofic-gratis" type="number" min="0" step="0.5" value="${displayNumOrEmpty(currentTariffs.kmOficinaSinRecargo ?? 0)}" class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-mono font-bold" />
            </div>
          </div>

          <div class="bg-blue-50/60 border border-blue-200 rounded-xl p-3 space-y-2.5">
            <p class="font-extrabold uppercase text-blue-900">2. Tarifa Base por Cada Zona / Aledaño (${mergedZonas.length})</p>
            ${mergedZonas.length === 0 ? `
              <p class="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 font-semibold">
                Aún no hay zonas/aledaños en el mapa. Puedes guardar tus tarifas normales por distancia mientras tanto.
              </p>
            ` : `
              <div class="space-y-2">
                ${mergedZonas.map((z, idx) => `
                  <div id="ezm-zone-row-${idx}" class="bg-white border border-slate-200 rounded-xl p-2.5 space-y-1.5">
                    <div class="flex items-center justify-between">
                      <span class="font-extrabold text-slate-900">${escapeHtml(z.nombre)}</span>
                      <span class="px-2 py-0.5 rounded text-[10px] font-bold ${z.tipo === 'aledano' ? 'bg-amber-100 text-amber-900' : 'bg-blue-100 text-blue-800'}">
                        ${z.tipo === 'aledano' ? 'Aledaño' : 'Zona'} (${z.poligono?.length >= 3 ? `Polígono ~${z.radioKm || 1.4} km` : `${z.radioKm || 1.4} km`})
                      </span>
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                      <div>
                        <label class="block text-[10px] font-bold text-slate-500">Tarifa base zona (COP) *</label>
                        <input data-ezm-zprice="${idx}" type="number" min="0" step="100" required value="${displayNumOrEmpty(z.tarifaBase)}" placeholder="Obligatorio" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono font-bold" />
                      </div>
                      <div>
                        <label class="block text-[10px] font-bold text-slate-500">Km normales zona (Opcional)</label>
                        <input data-ezm-zkm="${idx}" type="number" min="0.5" step="0.5" value="${displayNumOrEmpty(z.kmIncluidos)}" placeholder="Usa normal" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono" />
                      </div>
                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </div>

          <button id="ezm-submit" type="submit" class="w-full py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-sm">
            Validar y Guardar Tarifas Propias
          </button>
        </form>
      </div>
    </div>
  `);

  const card = rootEl.querySelector('#emp-modal-card');
  card.classList.remove('max-w-2xl');
  card.classList.add('max-w-4xl');

  const cleanupMap = () => {
    extraPolyLayers.forEach((l) => { try { l.remove(); } catch {} });
    extraPolyLayers = [];
    if (mapInst) { mapInst.destroy(); mapInst = null; }
    card.classList.remove('max-w-4xl');
    card.classList.add('max-w-2xl');
  };

  card.querySelector('#ezm-close').addEventListener('click', () => {
    cleanupMap();
    closeModal();
  });

  const focusZoneInput = (z) => {
    const idx = mergedZonas.findIndex((m) => m.id === z.id || m.nombre === z.nombre);
    if (idx >= 0) {
      const inp = card.querySelector(`[data-ezm-zprice="${idx}"]`);
      if (inp) { inp.focus(); inp.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    }
  };

  setTimeout(() => {
    mapInst = createVillavicencioMap('ezm-map', {
      zoom: 12,
      zones: mergedZonas,
      officeCoords,
      onZoneClick: focusZoneInput,
      onMapClick: ({ lat, lng, label }) => {
        officeCoords = { lat, lng, textoNormalizado: label };
        mapInst.setOfficeMarker(lat, lng, `Oficina (${label})`);
        const st = card.querySelector('#ezm-office-status');
        if (st) {
          st.textContent = `Oficina: ${lat.toFixed(4)}, ${lng.toFixed(4)}`;
          st.className = 'font-mono text-[11px] font-bold text-amber-700';
        }
        window.showToast('Ubicación de oficina fijada en el mapa.', 'info');
      }
    });

    // Dibuja también polígonos exactos si la instancia Leaflet está expuesta
    const rawMap = mapInst?.map || (typeof mapInst?.getMap === 'function' ? mapInst.getMap() : null);
    const L = window.L;
    if (L && rawMap) {
      mergedZonas.forEach((z) => {
        if (Array.isArray(z.poligono) && z.poligono.length >= 3) {
          const color = z.color || (z.tipo === 'aledano' ? '#F59E0B' : '#2563EB');
          const poly = L.polygon(
            z.poligono.map((p) => [p.lat, p.lng]),
            { color, fillColor: color, fillOpacity: 0.22, weight: 2.5 }
          ).addTo(rawMap);
          poly.bindTooltip(`${escapeHtml(z.nombre)}`, { sticky: true });
          poly.on('click', () => focusZoneInput(z));
          extraPolyLayers.push(poly);
        }
      });
    }
  }, 80);

  card.querySelector('#ezm-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    const rawNormal = card.querySelector('#ezm-tarifa-normal').value.trim();
    const rawKmNormales = card.querySelector('#ezm-km-normales').value.trim();
    const rawRecOficina = card.querySelector('#ezm-rec-oficina').value.trim();
    const rawAdicKm = card.querySelector('#ezm-adic-km').value.trim();
    const rawKmOficGratis = card.querySelector('#ezm-km-ofic-gratis').value.trim();

    if (rawNormal === '' || rawKmNormales === '' || rawRecOficina === '' || rawAdicKm === '') {
      window.showToast('Completa todos los campos obligatorios de tarifa normal, recargo oficina y adicional.', 'error');
      return;
    }

    const updatedZonas = [];
    for (let i = 0; i < mergedZonas.length; i++) {
      const pVal = card.querySelector(`[data-ezm-zprice="${i}"]`)?.value.trim() ?? '';
      const kVal = card.querySelector(`[data-ezm-zkm="${i}"]`)?.value.trim() ?? '';
      if (pVal === '' || Number(pVal) < 0) {
        window.showToast(`Debes llenar la tarifa base de "${mergedZonas[i].nombre}".`, 'error');
        card.querySelector(`[data-ezm-zprice="${i}"]`)?.focus();
        return;
      }
      updatedZonas.push({
        ...mergedZonas[i],
        tarifaBase: Number(pVal),
        kmIncluidos: kVal !== '' ? Number(kVal) : null
      });
    }

    const nextTarifas = {
      ...currentTariffs,
      tarifaNormal: Number(rawNormal),
      kmNormales: Number(rawKmNormales),
      recargoDesdeOficina: Number(rawRecOficina),
      kmOficinaSinRecargo: rawKmOficGratis !== '' ? Number(rawKmOficGratis) : 0,
      adicionalPorKmExcedente: Number(rawAdicKm),
      oficinaCoords: officeCoords,
      zonas: updatedZonas
    };

    const valCheck = validateCompanyTariffConfig(nextTarifas, updatedZonas[0] || null);
    if (!valCheck.valid) {
      window.showToast(valCheck.message, 'error');
      return;
    }

    await updateDoc(doc(db, 'empresas', empresaId), { tarifas: nextTarifas });
    if (empresa?.slug) {
      await setDoc(doc(db, 'agencias_publicas', empresa.slug), { tarifas: nextTarifas }, { merge: true });
    }

    cleanupMap();
    closeModal();
    window.showToast('Tarifas propias y zonas guardadas correctamente.', 'success');
  });
}

export function openShareAgencyLinkModal({ empresa, openModal, rootEl }) {
  const slug = empresa?.slug || slugify(empresa?.nombreComercial || 'agencia');
  const code = empresa?.codigoCorto || slug.toUpperCase();
  const baseUrl = `${window.location.origin}${window.location.pathname}`;
  const clientUrl = `${baseUrl}?agencia=${slug}`;
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(clientUrl)}`;

  openModal(`
    <div class="p-6 space-y-5 text-center">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3 text-left">
        <div>
          <h3 class="text-lg font-extrabold text-slate-900">Enlace Propio & QR para Clientes</h3>
          <p class="text-xs text-slate-500">Al abrir este enlace, tus clientes ven solo tu marca y entran solo con su número celular.</p>
        </div>
        <button data-close-emp-modal class="text-slate-400 hover:text-slate-700 text-xl font-bold">&times;</button>
      </div>
      <img src="${qrUrl}" alt="Código QR de Agencia" class="mx-auto w-48 h-48 rounded-2xl border border-slate-200 p-2 bg-white shadow-sm" />
      <div class="bg-slate-50 border border-slate-200 rounded-xl p-3 text-left">
        <p class="text-[11px] font-bold uppercase text-slate-500">Enlace directo de ${escapeHtml(empresa?.nombreComercial || '')}</p>
        <p class="font-mono text-xs text-blue-700 break-all mt-1">${clientUrl}</p>
        <p class="text-xs text-slate-600 mt-1">Código corto: <strong class="font-mono">${code}</strong></p>
      </div>
      <div class="flex flex-wrap gap-2">
        <button id="emp-copy-client-link" class="flex-1 py-3 rounded-xl bg-slate-900 text-white text-xs font-extrabold hover:bg-slate-800">Copiar Enlace</button>
        <button id="emp-wa-client-link" class="flex-1 py-3 rounded-xl bg-emerald-600 text-white text-xs font-extrabold hover:bg-emerald-500">Compartir por WhatsApp</button>
      </div>
    </div>
  `);

  rootEl.querySelector('#emp-copy-client-link').addEventListener('click', async () => {
    await navigator.clipboard.writeText(clientUrl);
    window.showToast('Enlace propio copiado al portapapeles.', 'success');
  });
  rootEl.querySelector('#emp-wa-client-link').addEventListener('click', () => {
    const text = `¡Pide tus domicilios o mensajería express con ${empresa?.nombreComercial} en segundos! Solo ingresa tu número celular aquí:\n${clientUrl}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
  });
}

export function openReassignModal({ order, domiciliarios, evaluateDriverEligibility, getDriverBaseSaldo, assignOrderToDriver, openModal, closeModal, rootEl }) {
  const candidates = domiciliarios.filter((d) => d.activo !== false);
  openModal(`
    <div class="p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <h3 class="text-base font-extrabold text-slate-900">Asignar / Reasignar Pedido #${order.numeroOrden || order.id.slice(0, 6)}</h3>
        <button data-close-emp-modal class="text-slate-400 text-xl font-bold">&times;</button>
      </div>
      <div class="space-y-2 max-h-80 overflow-y-auto">
        ${candidates.map((d) => {
          const ev = evaluateDriverEligibility(d, order);
          return `
            <button data-pick-driver="${d.id}" class="w-full p-3 rounded-xl border border-slate-200 hover:border-blue-500 hover:bg-blue-50/40 flex items-center justify-between gap-2 text-left transition">
              <div>
                <p class="font-bold text-sm text-slate-900">${escapeHtml(d.nombre)} <span class="text-[11px] font-semibold ${ev.eligible ? 'text-emerald-700' : 'text-amber-700'}">(${ev.reason})</span></p>
                <p class="text-xs text-slate-500">Estado: ${d.estadoTurno} &bull; Base: <span class="font-mono">${formatCOP(getDriverBaseSaldo(d))}</span></p>
              </div>
              <span class="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-xs font-bold">Asignar</span>
            </button>
          `;
        }).join('')}
      </div>
    </div>
  `);

  rootEl.querySelectorAll('[data-pick-driver]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const dr = domiciliarios.find((d) => d.id === btn.dataset.pickDriver);
      if (!dr) return;
      const ok = await assignOrderToDriver(order, dr, { automatic: false });
      closeModal();
      if (ok) window.showToast(`Pedido asignado a ${dr.nombre}.`, 'success');
    });
  });
}

export function openNewValeModal({ empresaId, domiciliarios, openModal, closeModal, rootEl }) {
  openModal(`
    <div class="p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <h3 class="text-base font-extrabold text-slate-900">Registrar Préstamo o Vale</h3>
        <button data-close-emp-modal class="text-slate-400 text-xl font-bold">&times;</button>
      </div>
      <form id="emp-form-vale" class="space-y-4">
        <div>
          <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Domiciliario</label>
          <select id="val-driver" required class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold">
            ${domiciliarios.map((d) => `<option value="${d.id}">${escapeHtml(d.nombre)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Tipo de Movimiento</label>
          <select id="val-tipo" required class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold">
            <option value="prestamo_a_domiciliario">Gerente prestó plata al domiciliario (se descuenta en corte)</option>
            <option value="adelanto_de_domiciliario">Domiciliario adelantó efectivo al gerente (se suma en corte)</option>
          </select>
        </div>
        <label class="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between text-xs cursor-pointer">
          <span class="font-bold text-slate-700">Descontar este préstamo de la base operativa</span>
          <input id="val-afecta-base" type="checkbox" checked class="w-4 h-4" />
        </label>
        <div>
          <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Monto (COP)</label>
          <input id="val-monto" type="number" min="1000" step="500" required class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-base" />
        </div>
        <div>
          <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Motivo / Nota</label>
          <input id="val-motivo" type="text" required placeholder="Ej: Gasolina, repuesto o base" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        </div>
        <button type="submit" class="w-full py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold">Guardar Vale</button>
      </form>
    </div>
  `);

  rootEl.querySelector('#emp-form-vale').addEventListener('submit', async (e) => {
    e.preventDefault();
    const driverId = rootEl.querySelector('#val-driver').value;
    const driver = domiciliarios.find((d) => d.id === driverId);
    const tipo = rootEl.querySelector('#val-tipo').value;
    await addDoc(collection(db, 'empresas', empresaId, 'prestamos_vales'), {
      domiciliarioId: driverId,
      domiciliarioNombre: driver?.nombre || '',
      tipo,
      afectaBase: tipo === 'prestamo_a_domiciliario' && rootEl.querySelector('#val-afecta-base').checked,
      monto: Number(rootEl.querySelector('#val-monto').value),
      motivo: rootEl.querySelector('#val-motivo').value.trim(),
      fecha: serverTimestamp(),
      liquidado: false,
      corteId: null
    });
    closeModal();
    window.showToast('Préstamo / Vale registrado.', 'success');
  });
}

export function openNewRestauranteModal({ empresaId, empresaNombre, openModal, closeModal, rootEl, onCreatedShare }) {
  openModal(`
    <div class="p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <h3 class="text-base font-extrabold text-slate-900">Registrar Restaurante Aliado</h3>
        <button data-close-emp-modal class="text-slate-400 text-xl font-bold">&times;</button>
      </div>
      <form id="emp-form-new-rest" class="space-y-3">
        <input id="nr-nombre" type="text" required placeholder="Nombre del Restaurante" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold" />
        <input id="nr-cat" type="text" required placeholder="Categoría (Ej: Comida Rápida, Asadero)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <input id="nr-dir" type="text" required placeholder="Dirección en Villavicencio (Ej: CRA 39 5 10)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <input id="nr-horario" type="text" value="08:00 AM - 10:00 PM" placeholder="Horario de atención" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <input id="nr-tel" type="tel" required placeholder="Teléfono WhatsApp" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <input id="nr-email" type="email" required placeholder="Correo de acceso" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <input id="nr-pass" type="text" required minlength="6" placeholder="Contraseña inicial (min 6 caracteres)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono text-sm" />
        <button id="nr-submit" type="submit" class="w-full py-3 rounded-xl bg-blue-600 text-white text-xs font-extrabold">Crear Restaurante</button>
      </form>
    </div>
  `);

  rootEl.querySelector('#emp-form-new-rest').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = rootEl.querySelector('#nr-submit');
    btn.disabled = true;
    try {
      const nombre = rootEl.querySelector('#nr-nombre').value.trim();
      const categoria = rootEl.querySelector('#nr-cat').value.trim();
      const rawDir = rootEl.querySelector('#nr-dir').value.trim();
      const horarioAtencion = rootEl.querySelector('#nr-horario').value.trim();
      const telefono = rootEl.querySelector('#nr-tel').value.replace(/\D/g, '');
      const correo = rootEl.querySelector('#nr-email').value.trim();
      const pass = rootEl.querySelector('#nr-pass').value;

      const geoHits = await searchVillavicencioAddress(rawDir, false);
      const firstGeo = geoHits[0] || { titulo: `${rawDir}, Villavicencio`, lat: 4.142, lng: -73.6266 };

      const uid = await createSecondaryAuthUser(correo, pass);
      const restRef = doc(collection(db, 'empresas', empresaId, 'restaurantes'));

      await setDoc(restRef, {
        restauranteId: restRef.id, uid, nombre, categoria, direccion: firstGeo.titulo, horarioAtencion,
        coords: { lat: firstGeo.lat, lng: firstGeo.lng }, telefono, correo, logoUrl: '', bancosPago: [],
        abierto: true, pausadoHasta: null, domiciliosPorPagarAgencia: 0, domiciliosCobradosHoy: 0,
        totalRecaudadoTransferenciaHoy: 0, saldoPendienteNoche: 0, totalVendidoHoy: 0, activo: true
      });

      await setDoc(doc(db, 'usuarios', uid), {
        uid, correo, nombre, telefono, rol: 'restaurante', empresaId, restauranteId: restRef.id, activo: true, fcmTokens: [], creadoEn: serverTimestamp()
      });

      if (typeof onCreatedShare === 'function') onCreatedShare(restRef.id, pass);
      closeModal();
      window.showToast(`Restaurante ${nombre} creado con éxito.`, 'success');
      shareAccessWhatsApp({ empresaNombre, phone: telefono, name: nombre, email: correo, pass });
    } catch (err) {
      window.showToast(err.message || 'Error creando restaurante.', 'error');
      btn.disabled = false;
    }
  });
}

export function openNewDriverModal({ empresaId, empresa, autoCfg, DIAS_SEMANA, DIAS_LABEL, openModal, closeModal, rootEl, onCreatedShare }) {
  const defaultPct = Number(empresa?.porcentajeDomiciliarioDefault || 75);
  const defaultBase = Number(autoCfg.baseMinimaRequerida || 0);
  openModal(`
    <div class="p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <h3 class="text-base font-extrabold text-slate-900">Registrar Domiciliario</h3>
        <button data-close-emp-modal class="text-slate-400 text-xl font-bold">&times;</button>
      </div>
      <form id="emp-form-new-driver" class="space-y-3 text-xs">
        <input id="nd-nombre" type="text" required placeholder="Nombre Completo" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold" />
        <input id="nd-tel" type="tel" required placeholder="Número WhatsApp" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <div class="grid grid-cols-2 gap-3">
          <input id="nd-veh" type="text" required value="Moto" placeholder="Vehículo" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
          <input id="nd-placa" type="text" placeholder="Placa (Ej: ABC12D)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm uppercase" />
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div><label class="block font-bold uppercase text-slate-500 mb-1">% Comisión</label><input id="nd-pct" type="number" min="1" max="99" required value="${defaultPct}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-sm" /></div>
          <div><label class="block font-bold uppercase text-slate-500 mb-1">Base Inicial (COP)</label><input id="nd-base" type="number" min="0" step="1000" value="${defaultBase}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-sm" /></div>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div><label class="block font-bold uppercase text-slate-500 mb-1">Hora Inicio</label><input id="nd-h-ini" type="time" value="06:00" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" /></div>
          <div><label class="block font-bold uppercase text-slate-500 mb-1">Hora Fin</label><input id="nd-h-fin" type="time" value="23:30" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" /></div>
        </div>
        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1">Días de Descanso</label>
          <div class="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
            ${DIAS_SEMANA.map((day) => `<label class="p-2 rounded-xl border border-slate-200 bg-white text-center cursor-pointer font-bold text-slate-700"><input type="checkbox" name="nd-descanso" value="${day}" class="hidden" /><span>${DIAS_LABEL[day]}</span></label>`).join('')}
          </div>
        </div>
        <input id="nd-email" type="email" required placeholder="Correo de acceso" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <input id="nd-pass" type="text" required minlength="6" placeholder="Contraseña inicial (min 6 caracteres)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono text-sm" />
        <button id="nd-submit" type="submit" class="w-full py-3 rounded-xl bg-slate-900 text-white text-xs font-extrabold">Crear Domiciliario</button>
      </form>
    </div>
  `);

  const card = rootEl.querySelector('#emp-modal-card');
  card.querySelectorAll('input[name="nd-descanso"]').forEach((chk) => {
    chk.parentElement.addEventListener('click', () => {
      setTimeout(() => {
        chk.parentElement.className = `p-2 rounded-xl border text-center cursor-pointer font-bold ${chk.checked ? 'bg-amber-100 border-amber-400 text-amber-950' : 'bg-white border-slate-200 text-slate-700'}`;
      }, 0);
    });
  });

  card.querySelector('#emp-form-new-driver').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = card.querySelector('#nd-submit');
    btn.disabled = true;
    try {
      const nombre = card.querySelector('#nd-nombre').value.trim();
      const telefono = card.querySelector('#nd-tel').value.replace(/\D/g, '');
      const vehiculo = card.querySelector('#nd-veh').value.trim();
      const placa = card.querySelector('#nd-placa').value.trim().toUpperCase();
      const porcentajeComision = Number(card.querySelector('#nd-pct').value);
      const baseVal = Math.max(0, Number(card.querySelector('#nd-base').value || 0));
      const hIni = card.querySelector('#nd-h-ini').value || '06:00';
      const hFin = card.querySelector('#nd-h-fin').value || '23:30';
      const diasDescanso = Array.from(card.querySelectorAll('input[name="nd-descanso"]:checked')).map((i) => i.value);
      const diasLaborales = DIAS_SEMANA.filter((d) => !diasDescanso.includes(d));
      const correo = card.querySelector('#nd-email').value.trim();
      const pass = card.querySelector('#nd-pass').value;

      const uid = await createSecondaryAuthUser(correo, pass);
      await setDoc(doc(db, 'empresas', empresaId, 'domiciliarios', uid), {
        domiciliarioId: uid, uid, nombre, telefono, correo, vehiculo, placa,
        estadoTurno: 'desconectado', motivoPausa: '', colaTimestamp: Date.now(),
        porcentajeComision, baseAsignada: baseVal, baseActual: baseVal,
        horario: { activo: true, inicio: hIni, fin: hFin, diasLaborales },
        diasDescanso, pedidoActivoId: null, activo: true
      });

      await setDoc(doc(db, 'usuarios', uid), {
        uid, correo, nombre, telefono, rol: 'domiciliario', empresaId, activo: true, fcmTokens: [], creadoEn: serverTimestamp()
      });

      if (typeof onCreatedShare === 'function') onCreatedShare(uid, pass);
      closeModal();
      window.showToast(`Domiciliario ${nombre} creado.`, 'success');
      shareAccessWhatsApp({ empresaNombre: empresa?.nombreComercial, phone: telefono, name: nombre, email: correo, pass });
    } catch (err) {
      window.showToast(err.message || 'Error creando domiciliario.', 'error');
      btn.disabled = false;
    }
  });
}

export function openDriverScheduleBaseModal({ empresaId, driver, DIAS_SEMANA, DIAS_LABEL, getDriverBaseSaldo, openModal, closeModal, rootEl }) {
  if (!driver) return;
  const h = driver.horario || {};
  const inicioVal = h.inicio || '06:00';
  const finVal = h.fin || '23:30';
  const horarioActivo = h.activo !== false;
  const descansoSet = new Set(Array.isArray(driver.diasDescanso) ? driver.diasDescanso : []);
  const baseActual = Number(driver.baseActual ?? driver.baseAsignada ?? 0);

  openModal(`
    <div class="p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <div>
          <h3 class="text-base font-extrabold text-slate-900">Horario, Descanso & Base &bull; ${escapeHtml(driver.nombre)}</h3>
          <p class="text-xs text-slate-500">Controla cuándo entra en auto-despacho y qué base maneja.</p>
        </div>
        <button data-close-emp-modal class="text-slate-400 text-xl font-bold">&times;</button>
      </div>

      <form id="emp-form-driver-sched" class="space-y-4 text-xs">
        <label class="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between cursor-pointer">
          <span class="font-bold text-slate-800">Aplicar franja horaria diaria</span>
          <input id="ds-h-active" type="checkbox" ${horarioActivo ? 'checked' : ''} class="w-4 h-4" />
        </label>

        <div class="grid grid-cols-2 gap-3">
          <div><label class="block font-bold uppercase text-slate-500 mb-1">Hora Inicio</label><input id="ds-inicio" type="time" value="${inicioVal}" class="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono font-bold" /></div>
          <div><label class="block font-bold uppercase text-slate-500 mb-1">Hora Fin</label><input id="ds-fin" type="time" value="${finVal}" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 font-mono font-bold" /></div>
        </div>

        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1.5">Días de Descanso</label>
          <div class="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
            ${DIAS_SEMANA.map((day) => `<label class="p-2 rounded-xl border text-center cursor-pointer font-bold ${descansoSet.has(day) ? 'bg-amber-100 border-amber-400 text-amber-950' : 'bg-white border-slate-200 text-slate-700'}"><input type="checkbox" name="ds-descanso" value="${day}" ${descansoSet.has(day) ? 'checked' : ''} class="hidden" /><span>${DIAS_LABEL[day]}</span></label>`).join('')}
          </div>
        </div>

        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1">Base Operativa Asignada (COP)</label>
          <input id="ds-base" type="number" min="0" step="1000" value="${baseActual}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-sm" />
          <p class="text-[11px] text-slate-400 mt-1">Base efectiva actual: <strong class="font-mono text-slate-700">${formatCOP(getDriverBaseSaldo(driver))}</strong></p>
        </div>

        <button type="submit" class="w-full py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-extrabold">Guardar Horario, Descanso y Base</button>
      </form>
    </div>
  `);

  const card = rootEl.querySelector('#emp-modal-card');
  card.querySelectorAll('input[name="ds-descanso"]').forEach((chk) => {
    chk.parentElement.addEventListener('click', () => {
      setTimeout(() => {
        chk.parentElement.className = `p-2 rounded-xl border text-center cursor-pointer font-bold ${chk.checked ? 'bg-amber-100 border-amber-400 text-amber-950' : 'bg-white border-slate-200 text-slate-700'}`;
      }, 0);
    });
  });

  card.querySelector('#emp-form-driver-sched').addEventListener('submit', async (e) => {
    e.preventDefault();
    const diasDescanso = Array.from(card.querySelectorAll('input[name="ds-descanso"]:checked')).map((i) => i.value);
    const diasLaborales = DIAS_SEMANA.filter((d) => !diasDescanso.includes(d));
    const baseVal = Math.max(0, Number(card.querySelector('#ds-base').value || 0));

    await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driver.id), {
      horario: { activo: card.querySelector('#ds-h-active').checked, inicio: card.querySelector('#ds-inicio').value || '06:00', fin: card.querySelector('#ds-fin').value || '23:30', diasLaborales },
      diasDescanso, baseAsignada: baseVal, baseActual: baseVal
    });

    closeModal();
    window.showToast(`Horario, descanso y base actualizados para ${driver.nombre}.`, 'success');
  });
}

export function openOrderLiveMonitorModal({ empresaId, empresaNombre, order, openModal, closeModal, rootEl, setActiveLiveCleanup }) {
  if (!order) return;

  openModal(`
    <div class="p-5 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <div>
          <h3 class="text-base font-extrabold text-slate-900">Control en Vivo &bull; Pedido #${order.numeroOrden || order.id.slice(0, 6)}</h3>
          <p class="text-[11px] text-slate-500">GPS del domiciliario, chat del pedido y estado de cobro</p>
        </div>
        <button id="emp-close-live-mon" type="button" class="text-slate-400 hover:text-slate-700 text-xl font-bold">&times;</button>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div id="emp-live-gps-box"></div>
        <div id="emp-live-chat-box"></div>
      </div>
    </div>
  `);

  const gpsEl = rootEl.querySelector('#emp-live-gps-box');
  const chatEl = rootEl.querySelector('#emp-live-chat-box');
  let cleanGps = () => {};
  let cleanChat = () => {};

  if (gpsEl) {
    try {
      const fn = mountLiveGPSViewer(gpsEl, {
        empresaId, orderId: order.id, driverId: order.domiciliarioId || null,
        origenCoords: order.origen?.coords || null, destinoCoords: order.destino?.coords || null, roleLabel: 'Gerencia'
      });
      if (typeof fn === 'function') cleanGps = fn;
    } catch (err) {
      gpsEl.innerHTML = `<p class="text-xs text-rose-600 p-3 bg-rose-50 rounded-xl">GPS no disponible: ${err.message}</p>`;
    }
  }
  if (chatEl) {
    try {
      const fn = mountOrderChatBox(chatEl, { empresaId, orderId: order.id, senderRole: 'empresa', senderLabel: empresaNombre || 'Gerencia' });
      if (typeof fn === 'function') cleanChat = fn;
    } catch (err) {
      chatEl.innerHTML = `<p class="text-xs text-rose-600 p-3 bg-rose-50 rounded-xl">Chat no disponible: ${err.message}</p>`;
    }
  }

  const combinedCleanup = () => { cleanGps(); cleanChat(); };
  setActiveLiveCleanup(combinedCleanup);

  rootEl.querySelector('#emp-close-live-mon')?.addEventListener('click', () => {
    combinedCleanup();
    setActiveLiveCleanup(null);
    closeModal();
  });
}

export function openManualOrderModal({ empresaId, empresa, autoCfg, getEligibleFIFODrivers, assignOrderToDriver, openModal, closeModal, rootEl, prefillOrder = null }) {
  if (empresa?.bloqueado_por_mora === true || empresa?.estado === 'suspendida') {
    window.showToast(
      'Creación de nuevos pedidos pausada por límite de facturación pendiente. Los pedidos activos en curso continúan normalmente.',
      'warning'
    );
    return;
  }

  const prevExtras = prefillOrder?.extrasSeleccionados || {};
  const prevProd = Number(prefillOrder?.valorProductosPagadosPorDomiciliario ?? prefillOrder?.subtotalProductos ?? 0);
  openModal(`
    <div class="p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <h3 class="text-base font-extrabold text-slate-900">${prefillOrder ? 'Repetir Pedido Anterior' : 'Crear Pedido Manual'}</h3>
        <button data-close-emp-modal class="text-slate-400 text-xl font-bold">&times;</button>
      </div>
      <form id="emp-form-manual-order" class="space-y-3">
        <div class="grid grid-cols-2 gap-3">
          <input id="mo-tel" type="tel" required value="${prefillOrder?.cliente?.telefono || ''}" placeholder="Celular Cliente" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold" />
          <select id="mo-tipo" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold">
            <option value="paquete" ${prefillOrder?.tipoServicio === 'paquete' ? 'selected' : ''}>📦 Paquete / Encomienda</option>
            <option value="mercado" ${prefillOrder?.tipoServicio === 'mercado' ? 'selected' : ''}>🛒 Mercado</option>
            <option value="mascotas" ${prefillOrder?.tipoServicio === 'mascotas' ? 'selected' : ''}>🐾 Transporte Mascotas</option>
            <option value="personas" ${prefillOrder?.tipoServicio === 'personas' ? 'selected' : ''}>🏍️ Transporte Personas</option>
            <option value="otros" ${prefillOrder?.tipoServicio === 'otros' ? 'selected' : ''}>🛠️ Otros / Diligencia</option>
          </select>
        </div>
        <input id="mo-origen" type="text" required value="${escapeHtml(prefillOrder?.origen?.textoNormalizado || '')}" placeholder="Punto A / Origen en Villavicencio (Ej: CRA 39 5 10)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <input id="mo-destino" type="text" required value="${escapeHtml(prefillOrder?.destino?.textoNormalizado || '')}" placeholder="Punto B / Destino en Villavicencio (Ej: Viva Villavicencio)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />

        <div class="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2 text-xs">
          <p class="font-extrabold uppercase text-amber-800">Control de Negocio / Restaurante y Cobro</p>
          <label class="flex items-center justify-between font-bold text-slate-800 cursor-pointer"><span>¿Es pedido de negocio / restaurante aliado?</span><input id="mo-es-rest" type="checkbox" ${prefillOrder?.esPedidoRestaurante ? 'checked' : ''} class="w-4 h-4" /></label>
          <label class="flex items-center justify-between font-bold text-slate-800 cursor-pointer"><span>¿Ya pagaron el pedido en el local?</span><input id="mo-pagado-local" type="checkbox" ${prefillOrder?.pedidoPagadoEnLocal ? 'checked' : ''} class="w-4 h-4" /></label>
          <input id="mo-valor-prod" type="number" min="0" step="500" value="${prevProd}" placeholder="Valor productos en COP" class="w-full px-3 py-2 rounded-xl border border-amber-300 bg-white font-mono font-bold text-sm" />
        </div>

        <div class="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2 text-xs">
          <p class="font-extrabold uppercase text-slate-500">Recargos Adicionales (Opcional)</p>
          <div class="flex items-center justify-between"><span class="font-bold">Paradas adicionales:</span><input id="mo-paradas" type="number" min="0" max="10" value="${prevExtras.paradasAdicionales || 0}" class="w-20 px-2 py-1 rounded-lg border border-slate-300 font-mono font-bold text-center" /></div>
          <label class="flex items-center gap-2 font-bold cursor-pointer"><input id="mo-peso" type="checkbox" ${prevExtras.cargaPesada ? 'checked' : ''} /><span>Carga pesada / cajas / bultos grandes</span></label>
          <label class="flex items-center gap-2 font-bold cursor-pointer"><input id="mo-espera" type="checkbox" ${prevExtras.diligenciaEspera ? 'checked' : ''} /><span>Diligencia / compra con espera</span></label>
        </div>

        <input id="mo-nota" type="text" value="${escapeHtml(prefillOrder?.nota || '')}" placeholder="Nota o detalle de la diligencia" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <button type="submit" class="w-full py-3 rounded-xl bg-slate-900 text-white text-xs font-extrabold">Calcular Tarifa y Despachar a Cola FIFO</button>
      </form>
    </div>
  `);

  rootEl.querySelector('#emp-form-manual-order').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rawOrig = rootEl.querySelector('#mo-origen').value.trim();
    const rawDest = rootEl.querySelector('#mo-destino').value.trim();

    const hitA = (await searchVillavicencioAddress(rawOrig, false))[0] || { titulo: `${rawOrig}, Villavicencio`, lat: VILLAVICENCIO_CENTER.lat, lng: VILLAVICENCIO_CENTER.lng };
    const hitB = (await searchVillavicencioAddress(rawDest, false))[0] || { titulo: `${rawDest}, Villavicencio`, lat: 4.132, lng: -73.620 };

    const extras = {
      paradasAdicionales: Number(rootEl.querySelector('#mo-paradas').value || 0),
      cargaPesada: rootEl.querySelector('#mo-peso').checked,
      diligenciaEspera: rootEl.querySelector('#mo-espera').checked
    };

    const route = await calculateVillavicencioRoute({ lat: hitA.lat, lng: hitA.lng }, { lat: hitB.lat, lng: hitB.lng });
    const tariff = calculateUnifiedTariff({
      distanciaKm: route.distanciaKm,
      origen: { textoNormalizado: hitA.titulo, coords: { lat: hitA.lat, lng: hitA.lng } },
      destino: { textoNormalizado: hitB.titulo, coords: { lat: hitB.lat, lng: hitB.lng } },
      tariffConfig: empresa?.tarifas || null,
      extras
    });

    if (!tariff.valid) {
      window.showToast(tariff.error, 'error');
      return;
    }

    const valorProd = Math.max(0, Number(rootEl.querySelector('#mo-valor-prod').value || 0));
    const numeroOrden = `ORD-${String(Date.now()).slice(-6)}`;
    const baseReq = autoCfg.exigirBaseMinima ? Number(autoCfg.baseMinimaRequerida || 0) : 0;
    const totalConProd = Number(tariff.valorFinal || 0) + valorProd;
    const draftOrder = {
      numeroOrden, empresaId, tipoModo: 'privado',
      tipoServicio: rootEl.querySelector('#mo-tipo').value,
      estado: 'buscando_domiciliario',
      facturacionEstado: 'PENDIENTE_LIQUIDAR',
      fechaOperacion: obtenerFechaColombia(),
      vistoPorDomiciliario: false,
      esPedidoRestaurante: Boolean(rootEl.querySelector('#mo-es-rest')?.checked),
      pedidoPagadoEnLocal: Boolean(rootEl.querySelector('#mo-pagado-local')?.checked),
      pagadoEnRestaurante: Boolean(rootEl.querySelector('#mo-pagado-local')?.checked),
      recibidoPorDomiciliario: false,
      leTocoPagarProductos: valorProd > 0,
      valorProductosPagadosPorDomiciliario: valorProd,
      cliente: { telefono: rootEl.querySelector('#mo-tel').value.replace(/\D/g, ''), nombre: 'Cliente Directo', uidAnonimo: null },
      domiciliarioId: null, domiciliarioNombre: null,
      origen: { textoNormalizado: hitA.titulo, coords: { lat: hitA.lat, lng: hitA.lng } },
      destino: { textoNormalizado: hitB.titulo, coords: { lat: hitB.lat, lng: hitB.lng } },
      distanciaKm: route.distanciaKm,
      zonaDetectada: tariff.zonaDetectada?.nombre || null,
      extrasSeleccionados: extras,
      items: [],
      nota: rootEl.querySelector('#mo-nota').value.trim(),
      subtotalProductos: valorProd,
      valorEnvio: tariff.valorFinal,
      totalPagar: totalConProd,
      baseRequerida: baseReq,
      porcentajeDomiciliario: Number(empresa?.porcentajeDomiciliarioDefault || 75),
      gananciaDomiciliario: 0,
      creadoEn: serverTimestamp(),
      estadoPago: 'Transferencia a Gerencia'
    };

    const orderRef = await addDoc(collection(db, 'empresas', empresaId, 'pedidos'), draftOrder);
    const eligible = getEligibleFIFODrivers({ ...draftOrder, id: orderRef.id });
    if (autoCfg.asignacionAutomatica && eligible.length > 0) {
      await assignOrderToDriver({ ...draftOrder, id: orderRef.id }, eligible[0], { automatic: true });
    }

    closeModal();
    window.showToast(`Pedido ${numeroOrden} creado (${formatCOP(totalConProd)}).`, 'success');
  });
}
