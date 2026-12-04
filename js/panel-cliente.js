import {
  db,
  doc,
  getDocs,
  setDoc,
  addDoc,
  collection,
  query,
  where,
  onSnapshot,
  serverTimestamp,
  logoutCurrentUser,
  formatCOP
} from './firebase-config.js';
import {
  createVillavicencioMap,
  searchVillavicencioAddress,
  calculateVillavicencioRoute,
  VILLAVICENCIO_CENTER
} from './villavicencio-map.js';
import { calculateUnifiedTariff } from './tariff-engine.js';
import { showBrandInvoiceModal } from './invoice-generator.js';
import {
  obtenerFechaColombia,
  verificarEstadoOperativoEmpresa
} from './billing-engine.js';

let rootEl = null;
let currentContext = null;
let empresaId = null;
let clientPhone = null;

const unsubs = [];
let foodMap = null;
let privateMap = null;

const state = {
  agency: null,
  empresaBloqueadoMora: false,
  clientProfile: null,
  restaurantes: [],
  productosByRest: {},
  misPedidos: [],
  historialRecorridos: [],
  mode: 'comida',
  selectedRestId: null,
  cart: [],
  foodDestino: null,
  foodTariff: null,
  foodPagoIncluyeDomicilio: true,
  foodRefPago: '',
  foodSearchRest: '',
  foodSearchDish: '',
  privateServiceType: 'paquete',
  privatePointMode: 'B',
  privateOrigen: null,
  privateDestino: null,
  privateExtras: { paradasAdicionales: 0, cargaPesada: false, diligenciaEspera: false },
  privateTariff: null,
  privateRefPago: '',
  aiRecommendation: null,
  aiPromptText: '',
  showActiveTrackingView: false
};

const PRIVATE_SERVICES = [
  { id: 'mercado', icon: '🛒', label: 'Mercado', desc: 'Compras o mandados' },
  { id: 'paquete', icon: '📦', label: 'Paquete / Encomienda', desc: 'Sobres, cajas o llaves' },
  { id: 'mascotas', icon: '🐾', label: 'Transporte de Mascotas', desc: 'Traslado seguro' },
  { id: 'personas', icon: '🏍️', label: 'Transporte de Personas', desc: 'Viaje rápido en moto' },
  { id: 'otros', icon: '🛠️', label: 'Otros / Diligencia', desc: 'Vueltas o pagos express' }
];

function isNewOrdersPaused() {
  return Boolean(state.empresaBloqueadoMora) || Boolean(state.agency?.bloqueado_por_mora);
}

function isTerminalOrderState(estado = '') {
  return ['entregado', 'novedad_en_sitio', 'cancelado', 'rechazado', 'borrador'].includes(
    String(estado || '').trim().toLowerCase()
  );
}

function resetClientState() {
  state.empresaBloqueadoMora = false;
  state.restaurantes = [];
  state.productosByRest = {};
  state.misPedidos = [];
  state.historialRecorridos = [];
  state.mode = 'comida';
  state.selectedRestId = null;
  state.cart = [];
  state.foodDestino = null;
  state.foodTariff = null;
  state.foodPagoIncluyeDomicilio = true;
  state.foodRefPago = '';
  state.foodSearchRest = '';
  state.foodSearchDish = '';
  state.privateServiceType = 'paquete';
  state.privatePointMode = 'B';
  state.privateOrigen = null;
  state.privateDestino = null;
  state.privateExtras = { paradasAdicionales: 0, cargaPesada: false, diligenciaEspera: false };
  state.privateTariff = null;
  state.privateRefPago = '';
  state.aiRecommendation = null;
  state.aiPromptText = '';
  state.showActiveTrackingView = false;
}

export async function initClientePanel(container, context) {
  resetClientState();
  rootEl = container;
  currentContext = context;
  empresaId = context.empresaId || context.agency?.empresaId;
  clientPhone = context.telefono;
  state.agency = context.agency || {};
  state.clientProfile = context.clientProfile || { telefono: clientPhone };

  loadLocalHistoryFallback();
  renderShell();
  bindShellEvents();
  startRealtimeListeners();
  await loadRestaurantsCatalog();
}

function cleanupListeners() {
  while (unsubs.length) {
    const fn = unsubs.pop();
    if (typeof fn === 'function') fn();
  }
  destroyMaps();
}

function destroyMaps() {
  if (foodMap) { foodMap.destroy(); foodMap = null; }
  if (privateMap) { privateMap.destroy(); privateMap = null; }
}

function loadLocalHistoryFallback() {
  const remoteHist = Array.isArray(state.clientProfile?.historialRecorridos) ? state.clientProfile.historialRecorridos : [];
  let localHist = [];
  try {
    localHist = JSON.parse(localStorage.getItem(`hist_routes_${empresaId}_${clientPhone}`) || '[]');
  } catch {
    localHist = [];
  }
  const merged = [...remoteHist, ...localHist];
  const unique = [];
  const seen = new Set();
  for (const item of merged) {
    const key = `${item.origenTexto || ''}|${item.destinoTexto || ''}`;
    if (!seen.has(key) && item.destinoTexto) {
      seen.add(key);
      unique.push(item);
    }
  }
  state.historialRecorridos = unique.slice(0, 10);
}

function isRestOpen(r) {
  if (!r || r.activo === false || r.abierto === false) return false;
  if (r.pausadoHasta && Number(r.pausadoHasta) > Date.now()) return false;
  return true;
}

function renderShell() {
  const brand = state.agency || {};
  const brandColor = brand.colorPrimario || '#2563EB';
  const brandName = brand.nombreComercial || 'Domicilios Express';
  const waCentral = brand.whatsappCentral || '';

  rootEl.innerHTML = `
    <div class="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header class="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 py-3 shadow-sm">
        <div class="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-xl text-white font-extrabold flex items-center justify-center overflow-hidden shadow-sm" style="background-color: ${brandColor}">
              ${brand.logoUrl ? `<img src="${brand.logoUrl}" class="w-full h-full object-cover" alt="${brandName}" />` : brandName.slice(0, 2).toUpperCase()}
            </div>
            <div>
              <h1 class="text-sm sm:text-base font-extrabold text-slate-900 leading-tight">${brandName}</h1>
              <p class="text-[11px] text-slate-500 font-semibold">Cliente: <span class="font-mono text-slate-800">+57 ${clientPhone}</span> &bull; Villavicencio</p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            ${waCentral ? `<a href="https://wa.me/57${waCentral}" target="_blank" class="px-3 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 text-xs font-extrabold transition">Ayuda / WhatsApp</a>` : ''}
            <button id="cli-btn-tracking-tab" type="button" class="px-3 py-2 rounded-xl bg-slate-900 text-white text-xs font-extrabold transition">
              Mis Pedidos (<span id="cli-orders-count">0</span>)
            </button>
            <button id="cli-btn-logout" type="button" class="px-3 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs font-extrabold transition">
              Salir / Cerrar sesión
            </button>
          </div>
        </div>
      </header>

      <div class="max-w-5xl w-full mx-auto px-4 py-5 space-y-5 flex-1">
        <div id="cli-paused-orders-banner" class="hidden"></div>
        <div id="cli-live-order-banner" class="hidden"></div>

        <section class="bg-gradient-to-r from-slate-900 to-slate-800 text-white rounded-2xl p-4 sm:p-5 shadow-lg space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-blue-500/20 text-blue-300 border border-blue-400/30">Asistente Inteligente</span>
              <h2 class="text-sm sm:text-base font-extrabold mt-1">¿Qué quieres pedir o hacer hoy en Villavicencio?</h2>
            </div>
            <button id="cli-btn-repeat-last" type="button" class="hidden px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold transition">
              Repetir Último Pedido
            </button>
          </div>

          <form id="cli-ai-form" class="flex gap-2">
            <input id="cli-ai-input" type="text" value="${state.aiPromptText}" placeholder='Ej: "quiero algo rápido para almorzar", "mandar un sobre y recoger un mercado"...' class="flex-1 px-3.5 py-2.5 rounded-xl bg-slate-950/70 border border-slate-700 text-xs sm:text-sm text-white placeholder-slate-400 focus:outline-none focus:border-blue-400" />
            <button type="submit" class="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold whitespace-nowrap transition">Sugerir</button>
          </form>

          <div class="flex flex-wrap gap-1.5">
            ${[
              'Quiero algo rápido para almorzar',
              'Necesito mandar un sobre urgente',
              'Quiero hacer un mercado',
              'Llevar a mi mascota'
            ].map((chip) => `<button type="button" data-ai-chip="${chip}" class="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-slate-200 transition">${chip}</button>`).join('')}
          </div>

          <div id="cli-ai-result" class="hidden bg-white/10 border border-white/15 rounded-xl p-3.5 text-xs space-y-2"></div>
        </section>

        <div class="grid grid-cols-2 gap-2 bg-white p-1.5 rounded-2xl border border-slate-200 shadow-sm">
          <button data-cli-mode="comida" class="py-3 px-4 rounded-xl text-xs sm:text-sm font-extrabold transition flex items-center justify-center gap-2 ${state.mode === 'comida' ? 'text-white shadow-md' : 'text-slate-600 hover:bg-slate-50'}" style="${state.mode === 'comida' ? `background-color: ${brandColor}` : ''}">
            <span>🍔 Comida / Restaurantes</span>
          </button>
          <button data-cli-mode="privado" class="py-3 px-4 rounded-xl text-xs sm:text-sm font-extrabold transition flex items-center justify-center gap-2 ${state.mode === 'privado' ? 'text-white shadow-md' : 'text-slate-600 hover:bg-slate-50'}" style="${state.mode === 'privado' ? `background-color: ${brandColor}` : ''}">
            <span>📦 Mensajería & Servicios</span>
          </button>
        </div>

        <div id="cli-main-view"></div>
      </div>
    </div>
  `;
}

function renderPausedBanner() {
  const el = rootEl?.querySelector('#cli-paused-orders-banner');
  if (!el) return;
  if (!isNewOrdersPaused()) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  el.classList.remove('hidden');
  el.innerHTML = `
    <div class="bg-amber-50 border border-amber-300 rounded-2xl px-4 py-3 text-xs sm:text-sm font-bold text-amber-900">
      Recepción de nuevos pedidos temporalmente pausada. Si ya tienes un pedido en curso, su entrega continúa normalmente.
    </div>
  `;
}

function bindShellEvents() {
  rootEl.querySelector('#cli-btn-logout').addEventListener('click', async () => {
    cleanupListeners();
    resetClientState();
    localStorage.removeItem('last_client_phone');
    const phoneInput = document.getElementById('input-cliente-telefono');
    if (phoneInput) phoneInput.value = '';
    await logoutCurrentUser();
    window.AppState.currentUser = null;
    window.AppState.currentRole = null;
    window.AppRouter.showAuth();
    window.showToast('Sesión cerrada correctamente.', 'info');
  });

  rootEl.querySelector('#cli-btn-tracking-tab').addEventListener('click', () => {
    state.showActiveTrackingView = !state.showActiveTrackingView;
    renderMainView();
  });

  rootEl.querySelector('#cli-btn-repeat-last').addEventListener('click', () => {
    if (state.misPedidos[0]) repeatOrderIntoState(state.misPedidos[0]);
  });

  rootEl.querySelector('#cli-ai-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const txt = rootEl.querySelector('#cli-ai-input').value.trim();
    state.aiPromptText = txt;
    runSmartAssistant(txt);
  });

  rootEl.querySelectorAll('[data-ai-chip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const txt = btn.dataset.aiChip;
      rootEl.querySelector('#cli-ai-input').value = txt;
      state.aiPromptText = txt;
      runSmartAssistant(txt);
    });
  });

  rootEl.querySelectorAll('[data-cli-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.showActiveTrackingView = false;
      state.mode = btn.dataset.cliMode;
      updateModeButtonsUI();
      renderMainView();
    });
  });
}

function updateModeButtonsUI() {
  const brandColor = state.agency?.colorPrimario || '#2563EB';
  rootEl.querySelectorAll('[data-cli-mode]').forEach((btn) => {
    const active = btn.dataset.cliMode === state.mode;
    btn.className = `py-3 px-4 rounded-xl text-xs sm:text-sm font-extrabold transition flex items-center justify-center gap-2 ${active ? 'text-white shadow-md' : 'text-slate-600 hover:bg-slate-50'}`;
    btn.style.backgroundColor = active ? brandColor : '';
  });
}

function startRealtimeListeners() {
  cleanupListeners();

  if (state.agency?.slug) {
    unsubs.push(onSnapshot(doc(db, 'agencias_publicas', state.agency.slug), (snap) => {
      if (!snap.exists()) return;
      state.agency = { id: snap.id, ...snap.data() };
      if (state.agency.activa === false) {
        cleanupListeners();
        window.AppRouter.showSuspended();
        return;
      }
      renderPausedBanner();
    }));
  }

  if (empresaId) {
    unsubs.push(onSnapshot(doc(db, 'empresas', empresaId), (snap) => {
      if (!snap.exists()) return;
      const emp = snap.data() || {};
      if (emp.estado === 'suspendida' || emp.estado === 'inactiva') {
        cleanupListeners();
        window.AppRouter.showSuspended();
        return;
      }
      state.empresaBloqueadoMora = emp.bloqueado_por_mora === true;
      renderPausedBanner();
      if (!state.showActiveTrackingView) renderMainView();
    }));
  }

  unsubs.push(onSnapshot(collection(db, 'empresas', empresaId, 'restaurantes'), (snap) => {
    state.restaurantes = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => r.activo !== false);
    if (state.mode === 'comida' && !state.showActiveTrackingView) renderMainView();
  }));

  if (currentContext.user?.uid) {
    unsubs.push(onSnapshot(
      query(collection(db, 'empresas', empresaId, 'pedidos'), where('cliente.uidAnonimo', '==', currentContext.user.uid)),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        list.sort((a, b) => (b.creadoEn?.toMillis ? b.creadoEn.toMillis() : 0) - (a.creadoEn?.toMillis ? a.creadoEn.toMillis() : 0));
        state.misPedidos = list;
        const countEl = rootEl.querySelector('#cli-orders-count');
        if (countEl) countEl.textContent = list.length;
        const repeatBtn = rootEl.querySelector('#cli-btn-repeat-last');
        if (repeatBtn) repeatBtn.classList.toggle('hidden', list.length === 0);
        renderLiveOrderBanner();
        if (state.showActiveTrackingView) renderMainView();
      }
    ));
  }
}

async function loadRestaurantsCatalog() {
  const restSnap = await getDocs(collection(db, 'empresas', empresaId, 'restaurantes'));
  state.restaurantes = restSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => r.activo !== false);
  await Promise.all(
    state.restaurantes.map(async (r) => {
      const prodSnap = await getDocs(collection(db, 'empresas', empresaId, 'restaurantes', r.id, 'productos'));
      state.productosByRest[r.id] = prodSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((p) => p.disponible !== false);
    })
  );
  renderMainView();
}

function runSmartAssistant(promptText) {
  const q = String(promptText || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const box = rootEl.querySelector('#cli-ai-result');
  if (!box) return;

  let rec = null;
  const lastRoute = state.historialRecorridos[0] || null;
  const pastDishes = state.misPedidos.flatMap((o) => (o.items || []).map((i) => i.nombre));

  if (/mercado|supermercado|compras|tienda/.test(q)) {
    rec = { type: 'privado', serviceType: 'mercado', title: 'Recomendación: Servicio Privado de 🛒 Mercado', reason: 'Ideal para compras o mandados directos en Villavicencio sin pasar por restaurantes.', suggestedRoute: lastRoute };
  } else if (/mascota|perro|gato|veterinari/.test(q)) {
    rec = { type: 'privado', serviceType: 'mascotas', title: 'Recomendación: 🐾 Transporte de Mascotas', reason: 'Traslado seguro punto a punto para tu mascota en Villavicencio.', suggestedRoute: lastRoute };
  } else if (/llevame|ir a|pasajero|persona|moto|transporte/.test(q) && !/comida|paquete/.test(q)) {
    rec = { type: 'privado', serviceType: 'personas', title: 'Recomendación: 🏍️ Transporte de Personas', reason: 'Viaje rápido con un mensajero disponible.', suggestedRoute: lastRoute };
  } else if (/sobre|paquete|llave|caja|enviar|mandar|recoger|documento|encomienda/.test(q)) {
    rec = { type: 'privado', serviceType: 'paquete', title: 'Recomendación: 📦 Paquete / Encomienda Express', reason: 'La opción más rápida para enviar documentos, sobres o paquetes.', suggestedRoute: lastRoute };
  } else if (/diligencia|vuelta|banco|pago|otro|hacer tal cosa/.test(q)) {
    rec = { type: 'privado', serviceType: 'otros', title: 'Recomendación: 🛠️ Otros / Diligencia Express', reason: 'Escribe en la nota qué gestión necesitas y te asignamos un mensajero al instante.', suggestedRoute: lastRoute };
  }

  if (!rec) {
    const openRests = state.restaurantes.filter((r) => isRestOpen(r));
    let bestRest = openRests[0] || state.restaurantes[0];
    let bestDish = null;

    for (const r of openRests) {
      const prods = state.productosByRest[r.id] || [];
      const found = prods.find((p) => {
        const text = `${p.nombre} ${p.descripcion} ${p.categoria}`.toLowerCase();
        return q.split(/\s+/).some((w) => w.length >= 4 && text.includes(w));
      });
      if (found) { bestRest = r; bestDish = found; break; }
      if (!bestDish) bestDish = prods.find((p) => (p.etiquetas || []).includes('Más vendido')) || prods[0];
    }

    if (bestRest) {
      const historyNote = pastDishes.length > 0 ? `Según tu historial (ej. ${pastDishes[0]}), ` : '';
      rec = {
        type: 'comida', restaurante: bestRest, dish: bestDish,
        title: bestDish ? `Te sugerimos: ${bestDish.nombre} (${bestRest.nombre})` : `Te sugerimos: ${bestRest.nombre}`,
        reason: `${historyNote}es una excelente opción abierta ahora en Villavicencio.`,
        suggestedRoute: lastRoute
      };
    } else {
      rec = { type: 'privado', serviceType: 'otros', title: 'Recomendación: 🛠️ Diligencia / Encargo Directo', reason: 'Solicita cualquier compra o encargo directo con nuestros mensajeros.', suggestedRoute: lastRoute };
    }
  }

  state.aiRecommendation = rec;
  box.classList.remove('hidden');
  box.innerHTML = `
    <p class="font-extrabold text-sm text-emerald-300">${rec.title}</p>
    <p class="text-slate-200 leading-relaxed">${rec.reason}</p>
    ${rec.suggestedRoute ? `<p class="text-[11px] text-blue-300">Dirección sugerida de tu historial: ${rec.suggestedRoute.destinoTexto}</p>` : ''}
    <button id="cli-ai-apply" type="button" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs transition">Aplicar Recomendación al Instante</button>
  `;

  box.querySelector('#cli-ai-apply').addEventListener('click', () => {
    state.showActiveTrackingView = false;
    if (rec.type === 'privado') {
      state.mode = 'privado';
      state.privateServiceType = rec.serviceType || 'paquete';
      if (rec.suggestedRoute) {
        state.privateOrigen = rec.suggestedRoute.origenTexto ? { textoNormalizado: rec.suggestedRoute.origenTexto, coords: rec.suggestedRoute.origenCoords || VILLAVICENCIO_CENTER } : state.privateOrigen;
        state.privateDestino = { textoNormalizado: rec.suggestedRoute.destinoTexto, coords: rec.suggestedRoute.destinoCoords || VILLAVICENCIO_CENTER };
      }
    } else {
      state.mode = 'comida';
      if (rec.restaurante) {
        state.selectedRestId = rec.restaurante.id;
        if (rec.dish) state.cart = [{ producto: rec.dish, cantidad: 1 }];
      }
      if (rec.suggestedRoute) state.foodDestino = { textoNormalizado: rec.suggestedRoute.destinoTexto, coords: rec.suggestedRoute.destinoCoords || VILLAVICENCIO_CENTER };
    }
    updateModeButtonsUI();
    renderMainView();
    window.showToast('Recomendación aplicada.', 'success');
  });
}

function getStepIndex(estado = '') {
  const est = String(estado || '').toLowerCase();
  if (['pendiente_restaurante', 'buscando_domiciliario'].includes(est)) return 1;
  if (['en_preparacion', 'asignado', 'en_origen'].includes(est)) return 2;
  if (est === 'en_camino') return 3;
  if (['entregado', 'novedad_en_sitio'].includes(est)) return 4;
  return 1;
}

function renderTrackingStepper(order) {
  const step = getStepIndex(order.estado);
  const finalLabel = String(order.estado || '').toLowerCase() === 'novedad_en_sitio' ? 'Finalizado' : 'Entregado';
  const steps = ['Recibido', 'En preparación', 'En camino', finalLabel];
  const pct = (step / 4) * 100;
  return `
    <div class="space-y-2">
      <div class="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden">
        <div class="h-full bg-emerald-500 transition-all duration-500 ${step < 4 ? 'animate-pulse' : ''}" style="width: ${pct}%"></div>
      </div>
      <div class="grid grid-cols-4 text-[10px] sm:text-xs font-bold text-center">
        ${steps.map((lbl, idx) => `<span class="${idx + 1 <= step ? 'text-emerald-700' : 'text-slate-400'}">${lbl}</span>`).join('')}
      </div>
    </div>
  `;
}

function renderLiveOrderBanner() {
  const banner = rootEl.querySelector('#cli-live-order-banner');
  if (!banner) return;
  const active = state.misPedidos.find((p) => !isTerminalOrderState(p.estado));
  if (!active) { banner.classList.add('hidden'); banner.innerHTML = ''; return; }

  const payTag = active.tipoModo === 'comida'
    ? (active.pagoAprobadoPorRestaurante ? '✅ Pago aprobado por restaurante' : '⏳ Pago pendiente de aprobación en restaurante')
    : (active.estadoPago || '');

  banner.classList.remove('hidden');
  banner.innerHTML = `
    <div class="bg-white border-2 border-emerald-500 rounded-2xl p-4 shadow-md space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span class="text-[11px] font-extrabold uppercase text-emerald-700">Pedido en Vivo #${active.numeroOrden || active.id.slice(0, 6)}</span>
          <p class="text-xs text-slate-600">${active.domiciliarioNombre ? `Domiciliario: <strong>${active.domiciliarioNombre}</strong>` : 'Asignando domiciliario...'}</p>
          ${payTag ? `<p class="text-[11px] font-bold text-blue-700 mt-0.5">${payTag}</p>` : ''}
        </div>
        <div class="flex items-center gap-2">
          <span class="font-mono font-extrabold text-sm text-slate-900">${formatCOP(active.totalPagar || 0)}</span>
          <button id="cli-banner-invoice" class="px-3 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-bold">Factura</button>
        </div>
      </div>
      ${renderTrackingStepper(active)}
    </div>
  `;
  banner.querySelector('#cli-banner-invoice').addEventListener('click', () => showBrandInvoiceModal(active, state.agency, 'cliente'));
}

function renderMainView() {
  const mainEl = rootEl.querySelector('#cli-main-view');
  if (!mainEl) return;
  destroyMaps();
  if (state.showActiveTrackingView) renderMyOrdersView(mainEl);
  else if (state.mode === 'comida') renderComidaMode(mainEl);
  else renderPrivadoMode(mainEl);
}

function renderBankTransferBox(bancos = [], titleText = 'Cuentas para Transferencia') {
  if (!Array.isArray(bancos) || bancos.length === 0) {
    return `<div class="bg-amber-50 border border-amber-200 rounded-xl p-2.5 text-[11px] text-amber-900 font-semibold">Transferencia directa según indicaciones del comercio / central.</div>`;
  }
  return `
    <div class="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3 space-y-2">
      <p class="text-[11px] font-extrabold uppercase text-emerald-900">${titleText}</p>
      <div class="space-y-1.5">
        ${bancos.map((bk) => `
          <div class="bg-white border border-emerald-200 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2 text-xs">
            <div>
              <p class="font-extrabold text-slate-900">${bk.entidad} <span class="font-normal text-slate-500">(${bk.tipo || 'Cuenta'})</span></p>
              <p class="font-mono font-bold text-blue-700">${bk.numero}</p>
              ${bk.titular ? `<p class="text-[10px] text-slate-500">${bk.titular}</p>` : ''}
            </div>
            <button type="button" data-copy-bank-num="${bk.numero}" class="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[10px] font-bold">Copiar</button>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function bindCopyBankButtons(container) {
  container.querySelectorAll('[data-copy-bank-num]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await navigator.clipboard.writeText(btn.dataset.copyBankNum);
      window.showToast('Número de cuenta copiado.', 'success');
    });
  });
}

function renderComidaMode(container) {
  const selectedRest = state.restaurantes.find((r) => r.id === state.selectedRestId) || null;
  const brandColor = state.agency?.colorPrimario || '#2563EB';
  const pastDishSet = new Set(state.misPedidos.flatMap((o) => (o.items || []).map((i) => i.nombre)));
  const ordersPaused = isNewOrdersPaused();

  if (!selectedRest) {
    const filteredRests = state.restaurantes.filter((r) => `${r.nombre} ${r.categoria}`.toLowerCase().includes(state.foodSearchRest));
    container.innerHTML = `
      <div class="space-y-4">
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
          <div><h2 class="text-base font-extrabold text-slate-900">Restaurantes Disponibles</h2><p class="text-xs text-slate-500">Elige un comercio para ver su menú al instante.</p></div>
          <input id="cli-search-rest" type="search" value="${state.foodSearchRest}" placeholder="Buscar restaurante o comida..." class="w-full sm:w-64 px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          ${filteredRests.length === 0 ? '<p class="col-span-full bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-400">No hay restaurantes disponibles.</p>' : filteredRests.map((r) => {
            const open = isRestOpen(r);
            return `
              <article data-open-rest="${r.id}" class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm hover:shadow-md transition cursor-pointer flex flex-col justify-between gap-3 ${!open ? 'opacity-65' : ''}">
                <div class="flex items-start justify-between gap-2">
                  <div>
                    <span class="text-[10px] font-bold uppercase text-blue-600">${r.categoria || 'Comidas'}</span>
                    <h3 class="text-base font-extrabold text-slate-900">${r.nombre}</h3>
                    <p class="text-xs text-slate-500 mt-0.5">${r.direccion || 'Villavicencio'}</p>
                    ${r.horarioAtencion ? `<p class="text-[10px] text-slate-400 mt-0.5">Horario: ${r.horarioAtencion}</p>` : ''}
                  </div>
                  <span class="px-2.5 py-1 rounded-full text-[10px] font-extrabold ${open ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">${open ? 'Abierto' : 'Cerrado / Pausa'}</span>
                </div>
                <button type="button" class="w-full py-2.5 rounded-xl text-white text-xs font-extrabold" style="background-color: ${brandColor}">Ver Menú</button>
              </article>
            `;
          }).join('')}
        </div>
      </div>
    `;

    container.querySelector('#cli-search-rest').addEventListener('input', (e) => { state.foodSearchRest = e.target.value.trim().toLowerCase(); renderComidaMode(container); });
    container.querySelectorAll('[data-open-rest]').forEach((el) => el.addEventListener('click', () => {
      if (state.selectedRestId !== el.dataset.openRest) state.cart = [];
      state.selectedRestId = el.dataset.openRest;
      renderComidaMode(container);
    }));
    return;
  }

  const prods = (state.productosByRest[selectedRest.id] || []).filter((p) => `${p.nombre} ${p.categoria} ${p.descripcion}`.toLowerCase().includes(state.foodSearchDish));
  const subtotal = state.cart.reduce((s, item) => s + Number(item.producto.precio) * item.cantidad, 0);
  const tariffValid = state.foodTariff?.valid === true;
  const envio = tariffValid ? state.foodTariff.valorFinal : 0;
  const restBancos = Array.isArray(selectedRest.bancosPago) && selectedRest.bancosPago.length > 0 ? selectedRest.bancosPago : (state.agency?.bancosPago || []);
  const transferAmount = subtotal + (state.foodPagoIncluyeDomicilio ? envio : 0);

  container.innerHTML = `
    <div class="space-y-5">
      <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-3">
          <button id="cli-back-rests" class="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-extrabold">&larr; Restaurantes</button>
          <div><h2 class="text-base font-extrabold text-slate-900">${selectedRest.nombre}</h2><p class="text-xs text-slate-500">${selectedRest.direccion || ''}</p></div>
        </div>
        <input id="cli-search-dish" type="search" value="${state.foodSearchDish}" placeholder="Buscar plato..." class="w-full sm:w-56 px-3.5 py-2 rounded-xl border border-slate-200 text-sm" />
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div class="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3.5 self-start">
          ${prods.length === 0 ? '<p class="col-span-full bg-white border border-slate-200 rounded-2xl p-6 text-center text-xs text-slate-400">Sin platos disponibles.</p>' : prods.map((p) => {
            const inCart = state.cart.find((c) => c.producto.id === p.id);
            const recommended = pastDishSet.has(p.nombre);
            return `
              <div class="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm flex flex-col justify-between">
                <div>
                  ${p.fotoUrl ? `<img src="${p.fotoUrl}" class="w-full h-32 object-cover" alt="${p.nombre}" />` : ''}
                  <div class="p-3.5 space-y-1">
                    <div class="flex flex-wrap gap-1">
                      ${recommended ? '<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-extrabold">Recomendado para ti</span>' : ''}
                      ${(p.etiquetas || []).map((t) => `<span class="px-2 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold">${t}</span>`).join('')}
                    </div>
                    <h4 class="font-extrabold text-sm text-slate-900">${p.nombre}</h4>
                    <p class="text-xs text-slate-500 line-clamp-2">${p.descripcion || ''}</p>
                    <p class="font-mono font-extrabold text-sm text-slate-900 pt-1">${formatCOP(p.precio)}</p>
                  </div>
                </div>
                <div class="p-3.5 pt-0">
                  ${inCart ? `
                    <div class="flex items-center justify-between bg-slate-100 rounded-xl p-1">
                      <button data-cart-dec="${p.id}" class="w-9 h-9 rounded-lg bg-white font-extrabold shadow-sm">-</button>
                      <span class="font-mono font-extrabold text-sm">${inCart.cantidad}</span>
                      <button data-cart-inc="${p.id}" class="w-9 h-9 rounded-lg bg-white font-extrabold shadow-sm">+</button>
                    </div>
                  ` : `<button data-cart-add="${p.id}" class="w-full py-2.5 rounded-xl text-white text-xs font-extrabold" style="background-color: ${brandColor}">Agregar</button>`}
                </div>
              </div>
            `;
          }).join('')}
        </div>

        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-4 self-start">
          <h3 class="text-base font-extrabold text-slate-900">Tu Carrito (${state.cart.reduce((s, c) => s + c.cantidad, 0)})</h3>
          ${state.cart.length === 0 ? '<p class="text-xs text-slate-400">Agrega productos del menú.</p>' : `
            <div class="space-y-2 max-h-40 overflow-y-auto">
              ${state.cart.map((c) => `<div class="flex items-center justify-between text-xs bg-slate-50 p-2 rounded-xl"><span class="font-bold">${c.cantidad}x ${c.producto.nombre}</span><span class="font-mono font-bold">${formatCOP(c.producto.precio * c.cantidad)}</span></div>`).join('')}
            </div>
          `}

          ${renderSuggestedHistoryChips('food')}

          <div class="space-y-2">
            <label class="block text-xs font-bold uppercase text-slate-500">Tu dirección en Villavicencio</label>
            <div class="flex gap-1.5">
              <input id="cli-food-addr-input" type="text" value="${state.foodDestino?.textoNormalizado || ''}" placeholder="Ej: CRA 39 5 10 o barrio..." class="flex-1 px-3 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold" />
              ${state.foodDestino ? `<button id="cli-copy-food-addr" type="button" class="px-2.5 rounded-xl bg-slate-100 text-[11px] font-bold">Copiar</button>` : ''}
            </div>
            <div id="cli-food-suggestions" class="hidden bg-white border border-slate-200 rounded-xl shadow-lg max-h-40 overflow-y-auto divide-y divide-slate-100 text-xs"></div>
            <div id="cli-food-map" class="h-44 rounded-xl overflow-hidden border border-slate-200"></div>
          </div>

          <input id="cli-food-note" type="text" placeholder="Nota para restaurante/domiciliario (opcional)" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs" />

          ${renderBankTransferBox(restBancos, `Transferir a ${selectedRest.nombre}`)}

          <div class="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2 text-xs">
            <p class="font-extrabold text-slate-700">¿Qué incluyes en tu transferencia al restaurante?</p>
            <label class="flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
              <input type="radio" name="cli-food-pay-opt" value="total" ${state.foodPagoIncluyeDomicilio ? 'checked' : ''} />
              <span>Productos + Domicilio completo (${tariffValid ? formatCOP(subtotal + envio) : formatCOP(subtotal)})</span>
            </label>
            <label class="flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
              <input type="radio" name="cli-food-pay-opt" value="solo_prod" ${!state.foodPagoIncluyeDomicilio ? 'checked' : ''} />
              <span>Solo Productos (${formatCOP(subtotal)}) y domicilio contra entrega</span>
            </label>
            <input id="cli-food-ref-pago" type="text" value="${state.foodRefPago}" placeholder="Referencia del comprobante (opcional)" class="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs" />
          </div>

          ${state.foodTariff && !tariffValid ? `
            <div class="bg-amber-50 border border-amber-300 text-amber-900 rounded-xl p-3 text-xs font-bold">
              Servicio temporalmente no disponible para cotización automática. Contacta por WhatsApp.
            </div>
          ` : ''}

          <div class="bg-slate-50 rounded-xl p-3 border border-slate-200 space-y-1 text-xs">
            <div class="flex justify-between"><span>Productos:</span><strong class="font-mono">${formatCOP(subtotal)}</strong></div>
            <div class="flex justify-between"><span>Valor del envío:</span><strong class="font-mono">${tariffValid ? formatCOP(envio) : 'Elige tu dirección'}</strong></div>
            <div class="flex justify-between text-sm font-extrabold pt-1 border-t border-slate-200">
              <span>Total a transferir ahora:</span><span class="font-mono" style="color: ${brandColor}">${formatCOP(transferAmount)}</span>
            </div>
          </div>

          <button id="cli-confirm-food-order" ${ordersPaused || state.cart.length === 0 || !state.foodDestino || !tariffValid ? 'disabled' : ''} class="w-full py-3.5 rounded-xl text-white font-extrabold text-sm transition disabled:opacity-40" style="background-color: ${brandColor}">
            ${ordersPaused ? 'Pedidos pausados temporalmente' : 'Confirmar Pedido'}
          </button>
        </div>
      </div>
    </div>
  `;

  bindCopyBankButtons(container);
  container.querySelector('#cli-back-rests').addEventListener('click', () => { state.selectedRestId = null; renderComidaMode(container); });
  container.querySelector('#cli-search-dish').addEventListener('input', (e) => { state.foodSearchDish = e.target.value.trim().toLowerCase(); renderComidaMode(container); });
  container.querySelectorAll('input[name="cli-food-pay-opt"]').forEach((r) => r.addEventListener('change', (e) => { state.foodPagoIncluyeDomicilio = e.target.value === 'total'; renderComidaMode(container); }));
  container.querySelector('#cli-food-ref-pago').addEventListener('input', (e) => { state.foodRefPago = e.target.value; });

  container.querySelectorAll('[data-cart-add]').forEach((b) => b.addEventListener('click', () => {
    const prod = prods.find((x) => x.id === b.dataset.cartAdd);
    if (prod) state.cart.push({ producto: prod, cantidad: 1 });
    renderComidaMode(container);
  }));
  container.querySelectorAll('[data-cart-inc]').forEach((b) => b.addEventListener('click', () => {
    const item = state.cart.find((c) => c.producto.id === b.dataset.cartInc);
    if (item) item.cantidad += 1;
    renderComidaMode(container);
  }));
  container.querySelectorAll('[data-cart-dec]').forEach((b) => b.addEventListener('click', () => {
    const idx = state.cart.findIndex((c) => c.producto.id === b.dataset.cartDec);
    if (idx >= 0) { if (state.cart[idx].cantidad > 1) state.cart[idx].cantidad -= 1; else state.cart.splice(idx, 1); }
    renderComidaMode(container);
  }));
  container.querySelector('#cli-copy-food-addr')?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(state.foodDestino.textoNormalizado);
    window.showToast('Dirección copiada.', 'success');
  });

  bindHistorySuggestionChips(container, 'food', selectedRest);
  setupAddressAutocomplete(container, '#cli-food-addr-input', '#cli-food-suggestions', async (hit) => {
    state.foodDestino = { textoNormalizado: hit.titulo, coords: { lat: hit.lat, lng: hit.lng } };
    await recalcFoodTariff(selectedRest);
    renderComidaMode(container);
  });

  setTimeout(async () => {
    foodMap = createVillavicencioMap('cli-food-map', {
      zoom: 14,
      onMapClick: async ({ lat, lng, label }) => {
        state.foodDestino = { textoNormalizado: label, coords: { lat, lng } };
        await recalcFoodTariff(selectedRest);
        renderComidaMode(container);
      }
    });
    if (foodMap) {
      const restCoords = selectedRest.coords || VILLAVICENCIO_CENTER;
      foodMap.setPointA(restCoords.lat, restCoords.lng, selectedRest.nombre);
      if (state.foodDestino) {
        foodMap.setPointB(state.foodDestino.coords.lat, state.foodDestino.coords.lng, state.foodDestino.textoNormalizado);
        const route = await calculateVillavicencioRoute(restCoords, state.foodDestino.coords);
        foodMap.drawRoute(route.geometry);
      }
    }
  }, 60);

  container.querySelector('#cli-confirm-food-order').addEventListener('click', async () => {
    if (!state.foodTariff?.valid) return;
    await submitOrderToFirestore({
      tipoModo: 'comida',
      tipoServicio: 'comida',
      restaurante: selectedRest,
      origen: { textoNormalizado: `${selectedRest.nombre} (${selectedRest.direccion || 'Villavicencio'})`, coords: selectedRest.coords || VILLAVICENCIO_CENTER },
      destino: state.foodDestino,
      distanciaKm: state.foodTariff.distanciaKm,
      extrasSeleccionados: null,
      items: state.cart.map((c) => ({ id: c.producto.id, nombre: c.producto.nombre, cantidad: c.cantidad, precio: c.producto.precio })),
      nota: container.querySelector('#cli-food-note').value.trim(),
      subtotalProductos: subtotal,
      valorEnvio: envio,
      totalPagar: subtotal + envio,
      clientePagoDomicilioAlRestaurante: state.foodPagoIncluyeDomicilio,
      pagoAprobadoPorRestaurante: false,
      referenciaPago: state.foodRefPago.trim(),
      bancosPagoSnapshot: restBancos,
      estadoPago: state.foodPagoIncluyeDomicilio
        ? 'Transferencia al Restaurante (Pendiente aprobación)'
        : 'Productos al Restaurante / Envío contra entrega (Pendiente aprobación)'
    });
  });
}

async function recalcFoodTariff(rest) {
  if (!state.foodDestino) return;
  const origCoords = rest?.coords || VILLAVICENCIO_CENTER;
  const route = await calculateVillavicencioRoute(origCoords, state.foodDestino.coords);
  state.foodTariff = calculateUnifiedTariff({
    distanciaKm: route.distanciaKm,
    origen: { textoNormalizado: rest?.direccion || '', coords: origCoords },
    destino: state.foodDestino,
    tariffConfig: state.agency?.tarifas || null
  });
}

function renderPrivadoMode(container) {
  const brandColor = state.agency?.colorPrimario || '#2563EB';
  const extras = state.privateExtras;
  const agencyBancos = Array.isArray(state.agency?.bancosPago) ? state.agency.bancosPago : [];
  const tariffValid = state.privateTariff?.valid === true;
  const ordersPaused = isNewOrdersPaused();

  container.innerHTML = `
    <div class="space-y-5">
      <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3">
        <h2 class="text-base font-extrabold text-slate-900">Elige tu Servicio Express</h2>
        <div class="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
          ${PRIVATE_SERVICES.map((sv) => {
            const active = state.privateServiceType === sv.id;
            return `
              <button data-priv-type="${sv.id}" class="p-3 rounded-2xl border-2 text-left transition ${active ? 'border-blue-600 bg-blue-50/70 shadow-sm' : 'border-slate-200 bg-white hover:bg-slate-50'}">
                <span class="text-2xl block mb-1">${sv.icon}</span>
                <p class="font-extrabold text-xs text-slate-900 leading-tight">${sv.label}</p>
                <p class="text-[10px] text-slate-500 mt-0.5">${sv.desc}</p>
              </button>
            `;
          }).join('')}
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-4">
          ${renderSuggestedHistoryChips('privado')}

          <div class="space-y-1.5">
            <label class="block text-xs font-extrabold uppercase text-slate-600">Punto A (Recogida en Villavicencio)</label>
            <div class="flex gap-1.5">
              <input id="cli-priv-a-input" type="text" value="${state.privateOrigen?.textoNormalizado || ''}" placeholder="Ej: CRA 39 5 10, Parque Libertadores..." class="flex-1 px-3 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold" />
              ${state.privateOrigen ? `<button id="cli-copy-a" type="button" class="px-2.5 rounded-xl bg-slate-100 text-[11px] font-bold">Copiar</button>` : ''}
            </div>
            <div id="cli-priv-a-sugg" class="hidden bg-white border border-slate-200 rounded-xl shadow-lg max-h-36 overflow-y-auto divide-y divide-slate-100 text-xs"></div>
          </div>

          <div class="space-y-1.5">
            <label class="block text-xs font-extrabold uppercase text-slate-600">Punto B (Entrega en Villavicencio)</label>
            <div class="flex gap-1.5">
              <input id="cli-priv-b-input" type="text" value="${state.privateDestino?.textoNormalizado || ''}" placeholder="Ej: Viva Villavicencio, CLL 15 40 22..." class="flex-1 px-3 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold" />
              ${state.privateDestino ? `<button id="cli-copy-b" type="button" class="px-2.5 rounded-xl bg-slate-100 text-[11px] font-bold">Copiar</button>` : ''}
            </div>
            <div id="cli-priv-b-sugg" class="hidden bg-white border border-slate-200 rounded-xl shadow-lg max-h-36 overflow-y-auto divide-y divide-slate-100 text-xs"></div>
          </div>

          <div class="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2.5">
            <p class="text-[11px] font-extrabold uppercase text-slate-600">Opciones adicionales del servicio</p>
            <div class="flex items-center justify-between text-xs">
              <span class="font-bold text-slate-800">Paradas adicionales</span>
              <div class="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-1.5 py-1">
                <button id="cli-stops-dec" type="button" class="w-7 h-7 rounded-lg bg-slate-100 font-extrabold">-</button>
                <span class="font-mono font-extrabold w-5 text-center">${extras.paradasAdicionales}</span>
                <button id="cli-stops-inc" type="button" class="w-7 h-7 rounded-lg bg-slate-100 font-extrabold">+</button>
              </div>
            </div>
            <label class="flex items-center gap-2.5 text-xs font-bold text-slate-800 cursor-pointer">
              <input id="cli-extra-peso" type="checkbox" ${extras.cargaPesada ? 'checked' : ''} class="w-4 h-4 rounded accent-blue-600" />
              <span>Carga pesada / cajas / bultos grandes</span>
            </label>
            <label class="flex items-center gap-2.5 text-xs font-bold text-slate-800 cursor-pointer">
              <input id="cli-extra-espera" type="checkbox" ${extras.diligenciaEspera ? 'checked' : ''} class="w-4 h-4 rounded accent-blue-600" />
              <span>Diligencia / compra con espera</span>
            </label>
          </div>

          ${agencyBancos.length > 0 ? renderBankTransferBox(agencyBancos, `Cuentas de ${state.agency?.nombreComercial || 'la agencia'}`) : ''}

          <div class="space-y-2">
            <input id="cli-priv-note" type="text" placeholder="Nota corta / Qué enviamos o hacemos" class="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs" />
            <input id="cli-priv-ref-pago" type="text" value="${state.privateRefPago}" placeholder="Referencia de transferencia (si ya transferiste)" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs" />
          </div>

          ${state.privateTariff && !tariffValid ? `
            <div class="bg-amber-50 border border-amber-300 text-amber-900 rounded-xl p-3 text-xs font-bold">
              Servicio temporalmente no cotizable. Contacta a la agencia por WhatsApp.
            </div>
          ` : ''}

          <div class="bg-slate-900 text-white rounded-2xl p-4 flex items-center justify-between">
            <div>
              <p class="text-[11px] text-slate-400 uppercase font-bold">Valor del Servicio</p>
              <p class="text-xs text-slate-300 mt-0.5">${tariffValid ? 'Servicio cotizado listo para confirmar' : 'Define Punto A y Punto B'}</p>
            </div>
            <p class="text-2xl font-extrabold font-mono text-emerald-400">${tariffValid ? formatCOP(state.privateTariff.valorFinal) : '$0'}</p>
          </div>

          <button id="cli-confirm-priv-order" ${ordersPaused || !state.privateOrigen || !state.privateDestino || !tariffValid ? 'disabled' : ''} class="w-full py-4 rounded-xl text-white font-extrabold text-sm transition disabled:opacity-40" style="background-color: ${brandColor}">
            ${ordersPaused ? 'Pedidos pausados temporalmente' : 'Confirmar Servicio Express'}
          </button>
        </div>

        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-extrabold text-slate-700">Toca el mapa de Villavicencio para fijar:</span>
            <div class="flex gap-1">
              <button data-map-pick="A" class="px-3 py-1 rounded-lg text-xs font-extrabold ${state.privatePointMode === 'A' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}">Punto A</button>
              <button data-map-pick="B" class="px-3 py-1 rounded-lg text-xs font-extrabold ${state.privatePointMode === 'B' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'}">Punto B</button>
            </div>
          </div>
          <div id="cli-priv-map" class="h-80 rounded-xl overflow-hidden border border-slate-200"></div>
        </div>
      </div>
    </div>
  `;

  bindCopyBankButtons(container);
  container.querySelectorAll('[data-priv-type]').forEach((b) => b.addEventListener('click', () => { state.privateServiceType = b.dataset.privType; renderPrivadoMode(container); }));
  container.querySelectorAll('[data-map-pick]').forEach((b) => b.addEventListener('click', () => { state.privatePointMode = b.dataset.mapPick; renderPrivadoMode(container); }));
  container.querySelector('#cli-priv-ref-pago').addEventListener('input', (e) => { state.privateRefPago = e.target.value; });

  container.querySelector('#cli-stops-dec').addEventListener('click', async () => {
    if (state.privateExtras.paradasAdicionales > 0) { state.privateExtras.paradasAdicionales -= 1; await recalcPrivateTariff(); renderPrivadoMode(container); }
  });
  container.querySelector('#cli-stops-inc').addEventListener('click', async () => {
    if (state.privateExtras.paradasAdicionales < 10) { state.privateExtras.paradasAdicionales += 1; await recalcPrivateTariff(); renderPrivadoMode(container); }
  });
  container.querySelector('#cli-extra-peso').addEventListener('change', async (e) => { state.privateExtras.cargaPesada = e.target.checked; await recalcPrivateTariff(); renderPrivadoMode(container); });
  container.querySelector('#cli-extra-espera').addEventListener('change', async (e) => { state.privateExtras.diligenciaEspera = e.target.checked; await recalcPrivateTariff(); renderPrivadoMode(container); });

  container.querySelector('#cli-copy-a')?.addEventListener('click', async () => { await navigator.clipboard.writeText(state.privateOrigen.textoNormalizado); window.showToast('Origen copiado.', 'success'); });
  container.querySelector('#cli-copy-b')?.addEventListener('click', async () => { await navigator.clipboard.writeText(state.privateDestino.textoNormalizado); window.showToast('Destino copiado.', 'success'); });

  bindHistorySuggestionChips(container, 'privado');
  setupAddressAutocomplete(container, '#cli-priv-a-input', '#cli-priv-a-sugg', async (hit) => {
    state.privateOrigen = { textoNormalizado: hit.titulo, coords: { lat: hit.lat, lng: hit.lng } };
    await recalcPrivateTariff();
    renderPrivadoMode(container);
  });
  setupAddressAutocomplete(container, '#cli-priv-b-input', '#cli-priv-b-sugg', async (hit) => {
    state.privateDestino = { textoNormalizado: hit.titulo, coords: { lat: hit.lat, lng: hit.lng } };
    await recalcPrivateTariff();
    renderPrivadoMode(container);
  });

  setTimeout(async () => {
    privateMap = createVillavicencioMap('cli-priv-map', {
      zoom: 13,
      onMapClick: async ({ lat, lng, label }) => {
        if (state.privatePointMode === 'A') { state.privateOrigen = { textoNormalizado: label, coords: { lat, lng } }; state.privatePointMode = 'B'; }
        else state.privateDestino = { textoNormalizado: label, coords: { lat, lng } };
        await recalcPrivateTariff();
        renderPrivadoMode(container);
      }
    });
    if (privateMap) {
      if (state.privateOrigen) privateMap.setPointA(state.privateOrigen.coords.lat, state.privateOrigen.coords.lng, state.privateOrigen.textoNormalizado);
      if (state.privateDestino) privateMap.setPointB(state.privateDestino.coords.lat, state.privateDestino.coords.lng, state.privateDestino.textoNormalizado);
      if (state.privateOrigen && state.privateDestino) {
        const route = await calculateVillavicencioRoute(state.privateOrigen.coords, state.privateDestino.coords);
        privateMap.drawRoute(route.geometry);
      }
    }
  }, 60);

  container.querySelector('#cli-confirm-priv-order').addEventListener('click', async () => {
    if (!state.privateTariff?.valid) return;
    await submitOrderToFirestore({
      tipoModo: 'privado',
      tipoServicio: state.privateServiceType,
      restaurante: null,
      origen: state.privateOrigen,
      destino: state.privateDestino,
      distanciaKm: state.privateTariff.distanciaKm,
      extrasSeleccionados: { ...state.privateExtras },
      items: [],
      nota: container.querySelector('#cli-priv-note').value.trim(),
      subtotalProductos: 0,
      valorEnvio: state.privateTariff.valorFinal,
      totalPagar: state.privateTariff.valorFinal,
      referenciaPago: state.privateRefPago.trim(),
      bancosPagoSnapshot: agencyBancos,
      estadoPago: state.privateRefPago.trim() ? 'Transferencia enviada a la agencia' : 'Transferencia directa a la agencia'
    });
  });
}

async function recalcPrivateTariff() {
  if (!state.privateOrigen || !state.privateDestino) return;
  const route = await calculateVillavicencioRoute(state.privateOrigen.coords, state.privateDestino.coords);
  state.privateTariff = calculateUnifiedTariff({
    distanciaKm: route.distanciaKm,
    origen: state.privateOrigen,
    destino: state.privateDestino,
    tariffConfig: state.agency?.tarifas || null,
    extras: state.privateExtras
  });
}

function renderSuggestedHistoryChips(modeTag) {
  if (state.historialRecorridos.length === 0) return '';
  return `
    <div class="bg-blue-50/70 border border-blue-200 rounded-xl p-2.5 space-y-1.5">
      <p class="text-[11px] font-extrabold text-blue-900">Recorridos sugeridos de tu historial (toca para usar o escribe uno nuevo):</p>
      <div class="flex flex-wrap gap-1.5">
        ${state.historialRecorridos.slice(0, 4).map((h, idx) => `<button type="button" data-hist-pick="${modeTag}-${idx}" class="px-2.5 py-1 rounded-lg bg-white hover:bg-blue-100 border border-blue-200 text-[11px] font-bold text-slate-800 truncate max-w-[230px]">${h.destinoTexto}</button>`).join('')}
      </div>
    </div>
  `;
}

function bindHistorySuggestionChips(container, modeTag, rest = null) {
  container.querySelectorAll(`[data-hist-pick^="${modeTag}-"]`).forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.histPick.split('-')[1]);
      const item = state.historialRecorridos[idx];
      if (!item) return;
      if (modeTag === 'food') {
        state.foodDestino = { textoNormalizado: item.destinoTexto, coords: item.destinoCoords || VILLAVICENCIO_CENTER };
        await recalcFoodTariff(rest);
        renderComidaMode(container);
      } else {
        if (item.origenTexto) state.privateOrigen = { textoNormalizado: item.origenTexto, coords: item.origenCoords || VILLAVICENCIO_CENTER };
        state.privateDestino = { textoNormalizado: item.destinoTexto, coords: item.destinoCoords || VILLAVICENCIO_CENTER };
        await recalcPrivateTariff();
        renderPrivadoMode(container);
      }
      window.showToast('Ubicación sugerida aplicada.', 'info');
    });
  });
}

function setupAddressAutocomplete(container, inputSel, listSel, onSelect) {
  const input = container.querySelector(inputSel);
  const list = container.querySelector(listSel);
  if (!input || !list) return;
  let debounce = null;
  input.addEventListener('input', () => {
    clearTimeout(debounce);
    const val = input.value.trim();
    if (val.length < 3) { list.classList.add('hidden'); return; }
    debounce = setTimeout(async () => {
      const hits = await searchVillavicencioAddress(val, true);
      if (hits.length === 0) { list.classList.add('hidden'); return; }
      list.classList.remove('hidden');
      list.innerHTML = hits.map((h, i) => `<button type="button" data-hit-idx="${i}" class="w-full text-left px-3 py-2 hover:bg-blue-50"><p class="font-bold text-slate-900">${h.titulo}</p><p class="text-[10px] text-slate-500">${h.subtitulo}</p></button>`).join('');
      list.querySelectorAll('[data-hit-idx]').forEach((b) => b.addEventListener('click', () => {
        const hit = hits[Number(b.dataset.hitIdx)];
        list.classList.add('hidden');
        onSelect(hit);
      }));
    }, 260);
  });
}

async function submitOrderToFirestore(payload) {
  const statusCheck = await verificarEstadoOperativoEmpresa(empresaId);
  if (!statusCheck.puedeCrearPedidos) {
    if (statusCheck.suspendida) {
      cleanupListeners();
      window.AppRouter.showSuspended();
      return;
    }
    state.empresaBloqueadoMora = true;
    renderPausedBanner();
    renderMainView();
    window.showToast('Recepción de nuevos pedidos temporalmente pausada. Intenta más tarde.', 'warning');
    return;
  }

  const numeroOrden = `ORD-${String(Date.now()).slice(-6)}`;
  const initialState = payload.tipoModo === 'comida' ? 'pendiente_restaurante' : 'buscando_domiciliario';

  await addDoc(collection(db, 'empresas', empresaId, 'pedidos'), {
    numeroOrden,
    empresaId,
    tipoModo: payload.tipoModo,
    tipoServicio: payload.tipoServicio,
    estado: initialState,
    facturacionEstado: 'PENDIENTE_LIQUIDAR',
    fechaOperacion: obtenerFechaColombia(),
    clienteUid: currentContext.user.uid,
    cliente: { telefono: clientPhone, nombre: state.clientProfile?.nombre || `Cliente ${clientPhone.slice(-4)}`, uidAnonimo: currentContext.user.uid },
    restauranteId: payload.restaurante?.id || null,
    restauranteNombre: payload.restaurante?.nombre || null,
    domiciliarioId: null,
    domiciliarioNombre: null,
    origen: payload.origen,
    destino: payload.destino,
    distanciaKm: payload.distanciaKm,
    extrasSeleccionados: payload.extrasSeleccionados || null,
    items: payload.items,
    nota: payload.nota,
    subtotalProductos: payload.subtotalProductos,
    valorEnvio: payload.valorEnvio,
    totalPagar: payload.totalPagar,
    clientePagoDomicilioAlRestaurante: payload.clientePagoDomicilioAlRestaurante ?? false,
    pagoAprobadoPorRestaurante: payload.pagoAprobadoPorRestaurante ?? false,
    referenciaPago: payload.referenciaPago || '',
    bancosPagoSnapshot: payload.bancosPagoSnapshot || [],
    creadoEn: serverTimestamp(),
    estadoPago: payload.estadoPago
  });

  const newRoute = {
    origenTexto: payload.origen?.textoNormalizado || '', origenCoords: payload.origen?.coords || VILLAVICENCIO_CENTER,
    destinoTexto: payload.destino?.textoNormalizado || '', destinoCoords: payload.destino?.coords || VILLAVICENCIO_CENTER,
    tipo: payload.tipoServicio, fecha: new Date().toISOString()
  };

  state.historialRecorridos = [newRoute, ...state.historialRecorridos.filter((h) => h.destinoTexto !== newRoute.destinoTexto)].slice(0, 10);
  localStorage.setItem(`hist_routes_${empresaId}_${clientPhone}`, JSON.stringify(state.historialRecorridos));

  try {
    await setDoc(doc(db, 'empresas', empresaId, 'clientes', clientPhone), {
      telefono: clientPhone, uidAnonimo: currentContext.user.uid, historialRecorridos: state.historialRecorridos, actualizadoEn: serverTimestamp()
    }, { merge: true });
  } catch {}

  state.cart = [];
  state.foodRefPago = '';
  state.privateRefPago = '';
  state.showActiveTrackingView = true;
  renderMainView();
  window.showToast(`¡Pedido #${numeroOrden} confirmado!`, 'success');
}

function repeatOrderIntoState(order) {
  state.showActiveTrackingView = false;
  if (order.tipoModo === 'comida' && order.restauranteId) {
    state.mode = 'comida';
    state.selectedRestId = order.restauranteId;
    const restProds = state.productosByRest[order.restauranteId] || [];
    state.cart = (order.items || []).map((it) => {
      const match = restProds.find((p) => p.id === it.id || p.nombre === it.nombre);
      return match ? { producto: match, cantidad: it.cantidad || 1 } : null;
    }).filter(Boolean);
    state.foodDestino = order.destino || null;
  } else {
    state.mode = 'privado';
    state.privateServiceType = order.tipoServicio || 'paquete';
    state.privateOrigen = order.origen || null;
    state.privateDestino = order.destino || null;
    state.privateExtras = order.extrasSeleccionados ? { ...order.extrasSeleccionados } : { paradasAdicionales: 0, cargaPesada: false, diligenciaEspera: false };
    recalcPrivateTariff().then(() => renderMainView());
  }
  updateModeButtonsUI();
  renderMainView();
  window.showToast('Último pedido cargado.', 'info');
}

function renderMyOrdersView(container) {
  container.innerHTML = `
    <div class="space-y-4">
      <div class="flex items-center justify-between">
        <h2 class="text-base font-extrabold text-slate-900">Mis Pedidos & Seguimiento (${state.misPedidos.length})</h2>
        <button id="cli-close-tracking" class="px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-extrabold">Hacer Nuevo Pedido</button>
      </div>

      ${state.misPedidos.length === 0 ? '<p class="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-400">Aún no tienes pedidos en esta sesión.</p>' : state.misPedidos.map((o) => `
        <article class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div>
              <span class="font-mono font-extrabold text-sm text-slate-900">#${o.numeroOrden || o.id.slice(0, 6)}</span>
              <span class="ml-2 px-2 py-0.5 rounded bg-slate-100 text-[11px] font-bold uppercase">${o.tipoServicio}</span>
              <p class="text-xs text-slate-600 mt-1">${o.origen?.textoNormalizado || o.restauranteNombre || ''} &rarr; ${o.destino?.textoNormalizado || ''}</p>
              ${o.domiciliarioNombre ? `<p class="text-xs text-emerald-700 font-bold mt-0.5">Domiciliario: ${o.domiciliarioNombre}</p>` : ''}
              <p class="text-[11px] font-semibold text-blue-700 mt-0.5">${o.estadoPago || ''}</p>
            </div>
            <div class="text-right">
              <p class="font-mono font-extrabold text-base text-slate-900">${formatCOP(o.totalPagar || 0)}</p>
              <div class="flex gap-1.5 mt-1">
                <button data-cli-repeat="${o.id}" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold">Repetir</button>
                <button data-cli-invoice="${o.id}" class="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-xs font-bold">Factura</button>
              </div>
            </div>
          </div>
          ${!['cancelado', 'rechazado'].includes(String(o.estado || '').toLowerCase()) ? renderTrackingStepper(o) : `<p class="text-xs font-bold text-rose-600 uppercase">Estado: ${o.estado}</p>`}
        </article>
      `).join('')}
    </div>
  `;

  container.querySelector('#cli-close-tracking').addEventListener('click', () => { state.showActiveTrackingView = false; renderMainView(); });
  container.querySelectorAll('[data-cli-invoice]').forEach((b) => b.addEventListener('click', () => {
    const ord = state.misPedidos.find((x) => x.id === b.dataset.cliInvoice);
    if (ord) showBrandInvoiceModal(ord, state.agency, 'cliente');
  }));
  container.querySelectorAll('[data-cli-repeat]').forEach((b) => b.addEventListener('click', () => {
    const ord = state.misPedidos.find((x) => x.id === b.dataset.cliRepeat);
    if (ord) repeatOrderIntoState(ord);
  }));
}
