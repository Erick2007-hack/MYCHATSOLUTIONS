import {
  db,
  doc,
  updateDoc,
  addDoc,
  deleteDoc,
  collection,
  query,
  where,
  orderBy,
  onSnapshot,
  serverTimestamp,
  increment,
  uploadFileToStorage,
  logoutCurrentUser,
  formatCOP
} from './firebase-config.js';
import { calculateHaversineKm, VILLAVICENCIO_CENTER } from './villavicencio-map.js';
import { showBrandInvoiceModal } from './invoice-generator.js';

let rootEl = null;
let currentContext = null;
let empresaId = null;
let restauranteId = null;

const unsubs = [];
let dispatchInterval = null;
let pauseTimerInterval = null;
let knownPendingIds = new Set();
let firstLoadDone = false;

const state = {
  empresa: null,
  restaurante: null,
  productos: [],
  pedidos: [],
  domiciliarios: [],
  liquidaciones: [],
  activeTab: 'pedidos',
  searchCatalog: '',
  selectedCategory: 'todas'
};

export async function initRestaurantePanel(container, context) {
  rootEl = container;
  currentContext = context;
  empresaId = context.empresaId || context.profile?.empresaId;
  restauranteId = context.profile?.restauranteId;
  state.empresa = context.empresaData || {};

  if (!empresaId || !restauranteId) {
    window.showToast('No se encontró el restaurante asignado a esta cuenta.', 'error');
    return;
  }

  renderShell();
  bindEvents();
  startRealtimeListeners();
  startDynamicDispatchWatcher();
}

function cleanupListeners() {
  while (unsubs.length) {
    const fn = unsubs.pop();
    if (typeof fn === 'function') fn();
  }
  if (dispatchInterval) clearInterval(dispatchInterval);
  if (pauseTimerInterval) clearInterval(pauseTimerInterval);
  firstLoadDone = false;
  knownPendingIds.clear();
}

function renderShell() {
  const brandColor = state.empresa?.colorPrimario || '#2563EB';
  rootEl.innerHTML = `
    <div class="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <!-- Topbar Estilo Rappi -->
      <header class="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-6 py-3.5 shadow-sm">
        <div class="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <div class="w-11 h-11 rounded-xl text-white font-extrabold flex items-center justify-center shadow-sm overflow-hidden" style="background-color: ${brandColor}">
              ${state.empresa?.logoUrl ? `<img src="${state.empresa.logoUrl}" class="w-full h-full object-cover" alt="Agencia" />` : 'RT'}
            </div>
            <div>
              <h1 id="rest-header-name" class="text-base sm:text-lg font-extrabold text-slate-900 leading-tight">Mi Restaurante</h1>
              <p class="text-xs text-slate-500">Operación directa con <strong id="rest-agency-name">${state.empresa?.nombreComercial || 'Agencia'}</strong></p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button id="rest-btn-sound-test" type="button" class="px-3 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-extrabold transition">
              Activar / Probar Alerta
            </button>
            <button id="rest-btn-pause-15" type="button" class="px-3.5 py-2 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-extrabold transition">
              Pausar 15 min
            </button>
            <button id="rest-btn-toggle-open" type="button" class="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold transition">
              Tienda Abierta
            </button>
            <button id="rest-btn-logout" type="button" class="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition">
              Salir
            </button>
          </div>
        </div>

        <!-- Tabs -->
        <nav class="max-w-6xl mx-auto flex items-center gap-2 pt-3 mt-3 border-t border-slate-100 overflow-x-auto">
          <button data-rest-tab="pedidos" class="rest-tab-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold bg-slate-900 text-white whitespace-nowrap">
            Pedidos en Vivo <span id="rest-badge-pending" class="hidden ml-1.5 px-2 py-0.5 rounded-full bg-rose-500 text-white text-[10px]">0</span>
          </button>
          <button data-rest-tab="menu" class="rest-tab-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-slate-600 hover:bg-slate-100 whitespace-nowrap">
            Menú y Catálogo
          </button>
          <button data-rest-tab="finanzas" class="rest-tab-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-slate-600 hover:bg-slate-100 whitespace-nowrap">
            Ventas, Saldo & Top Platos
          </button>
        </nav>
      </header>

      <!-- Banner Pausa Temporal -->
      <div id="rest-pause-banner" class="hidden max-w-6xl w-full mx-auto px-4 sm:px-6 pt-4"></div>

      <!-- Contenido -->
      <div id="rest-tab-content" class="max-w-6xl w-full mx-auto px-4 sm:px-6 py-5 flex-1"></div>

      <!-- Modal Dinámico -->
      <div id="rest-modal-backdrop" class="hidden fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
        <div id="rest-modal-card" class="bg-white rounded-2xl max-w-lg w-full shadow-2xl overflow-hidden my-auto"></div>
      </div>
    </div>
  `;
}

function bindEvents() {
  rootEl.querySelector('#rest-btn-logout').addEventListener('click', async () => {
    cleanupListeners();
    await logoutCurrentUser();
    window.AppRouter.showAuth();
  });

  rootEl.querySelector('#rest-btn-sound-test').addEventListener('click', () => {
    window.AudioAlertManager.playChime([880, 1174, 1568]);
    window.showToast('Alerta sonora y vibración activadas para nuevos pedidos.', 'success');
  });

  rootEl.querySelector('#rest-btn-pause-15').addEventListener('click', async () => {
    const rest = state.restaurante;
    if (!rest) return;
    const isPausedNow = rest.pausadoHasta && rest.pausadoHasta > Date.now();
    if (isPausedNow) {
      await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), {
        pausadoHasta: null,
        abierto: true
      });
      window.showToast('Tienda reanudada inmediatamente.', 'success');
    } else {
      await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), {
        pausadoHasta: Date.now() + 15 * 60 * 1000
      });
      window.showToast('Tienda pausada por 15 minutos.', 'warning');
    }
  });

  rootEl.querySelector('#rest-btn-toggle-open').addEventListener('click', async () => {
    const currentOpen = state.restaurante?.abierto !== false;
    await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), {
      abierto: !currentOpen,
      pausadoHasta: null
    });
    window.showToast(!currentOpen ? 'Tienda abierta para recibir pedidos.' : 'Tienda cerrada.', 'info');
  });

  rootEl.querySelectorAll('.rest-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.restTab;
      rootEl.querySelectorAll('.rest-tab-btn').forEach((b) => {
        b.className = b.dataset.restTab === state.activeTab
          ? 'rest-tab-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold bg-slate-900 text-white whitespace-nowrap'
          : 'rest-tab-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-slate-600 hover:bg-slate-100 whitespace-nowrap';
      });
      renderActiveTab();
    });
  });
}

function startRealtimeListeners() {
  cleanupListeners();

  // 1. Empresa (bloqueo automático si se suspende)
  unsubs.push(onSnapshot(doc(db, 'empresas', empresaId), (snap) => {
    if (!snap.exists()) return;
    state.empresa = { id: snap.id, ...snap.data() };
    if (state.empresa.estado === 'suspendida') {
      cleanupListeners();
      window.AppRouter.showSuspended();
      return;
    }
    const agEl = rootEl.querySelector('#rest-agency-name');
    if (agEl) agEl.textContent = state.empresa.nombreComercial;
  }));

  // 2. Perfil del Restaurante
  unsubs.push(onSnapshot(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), (snap) => {
    if (!snap.exists()) return;
    state.restaurante = { id: snap.id, ...snap.data() };
    updateRestaurantHeaderControls();
    if (state.activeTab === 'finanzas' || state.activeTab === 'menu') {
      renderActiveTab();
    }
  }));

  // 3. Productos del Menú
  unsubs.push(onSnapshot(
    collection(db, 'empresas', empresaId, 'restaurantes', restauranteId, 'productos'),
    (snap) => {
      state.productos = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (state.activeTab === 'menu') renderActiveTab();
    }
  ));

  // 4. Pedidos del Restaurante en Tiempo Real
  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'pedidos'), where('restauranteId', '==', restauranteId)),
    (snap) => {
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => {
        const ta = a.creadoEn?.toMillis ? a.creadoEn.toMillis() : 0;
        const tb = b.creadoEn?.toMillis ? b.creadoEn.toMillis() : 0;
        return tb - ta;
      });
      state.pedidos = list;

      const pendingOrders = list.filter((p) => p.estado === 'pendiente_restaurante');
      const badge = rootEl.querySelector('#rest-badge-pending');
      if (badge) {
        badge.textContent = pendingOrders.length;
        badge.classList.toggle('hidden', pendingOrders.length === 0);
      }

      // Alerta sonora y visual si entra un nuevo pedido pendiente
      if (firstLoadDone) {
        const newlyArrived = pendingOrders.filter((p) => !knownPendingIds.has(p.id));
        if (newlyArrived.length > 0) {
          window.AudioAlertManager.playChime([988, 1318, 1568, 1760]);
          window.showToast(`¡Nuevo pedido entrante #${newlyArrived[0].numeroOrden || newlyArrived[0].id.slice(0, 5)}!`, 'warning');
        }
      }
      knownPendingIds = new Set(pendingOrders.map((p) => p.id));
      firstLoadDone = true;

      if (state.activeTab === 'pedidos' || state.activeTab === 'finanzas') {
        renderActiveTab();
      }
    }
  ));

  // 5. Cola de Domiciliarios (para Despacho Anticipado Dinámico de 5 a 8 min)
  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'domiciliarios'), orderBy('colaTimestamp', 'asc')),
    (snap) => {
      state.domiciliarios = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }
  ));
}

function updateRestaurantHeaderControls() {
  const rest = state.restaurante;
  if (!rest) return;

  const nameEl = rootEl.querySelector('#rest-header-name');
  const openBtn = rootEl.querySelector('#rest-btn-toggle-open');
  const pauseBtn = rootEl.querySelector('#rest-btn-pause-15');
  const pauseBanner = rootEl.querySelector('#rest-pause-banner');

  if (nameEl) nameEl.textContent = rest.nombre;

  const isOpen = rest.abierto !== false;
  if (openBtn) {
    openBtn.textContent = isOpen ? 'Tienda Abierta' : 'Tienda Cerrada';
    openBtn.className = isOpen
      ? 'px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold transition'
      : 'px-3.5 py-2 rounded-xl bg-rose-600 text-white text-xs font-extrabold transition';
  }

  if (pauseTimerInterval) clearInterval(pauseTimerInterval);

  const renderPauseBanner = () => {
    const remainingMs = (rest.pausadoHasta || 0) - Date.now();
    if (remainingMs > 0) {
      const min = Math.floor(remainingMs / 60000);
      const sec = Math.floor((remainingMs % 60000) / 1000);
      pauseBtn.textContent = 'Reanudar Tienda';
      pauseBanner.classList.remove('hidden');
      pauseBanner.innerHTML = `
        <div class="bg-amber-50 border border-amber-300 rounded-2xl px-4 py-3 flex items-center justify-between text-xs sm:text-sm font-bold text-amber-900">
          <span>Tienda en pausa temporal. Se reanudará en <strong class="font-mono">${min}m ${String(sec).padStart(2, '0')}s</strong></span>
          <button id="rest-banner-resume" class="px-3 py-1.5 rounded-xl bg-amber-900 text-white text-xs font-extrabold">Reanudar Ya</button>
        </div>
      `;
      pauseBanner.querySelector('#rest-banner-resume')?.addEventListener('click', async () => {
        await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), { pausadoHasta: null });
      });
    } else {
      pauseBtn.textContent = 'Pausar 15 min';
      pauseBanner.classList.add('hidden');
      pauseBanner.innerHTML = '';
      if (rest.pausadoHasta) {
        updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), { pausadoHasta: null });
      }
      clearInterval(pauseTimerInterval);
    }
  };

  if (rest.pausadoHasta && rest.pausadoHasta > Date.now()) {
    renderPauseBanner();
    pauseTimerInterval = setInterval(renderPauseBanner, 1000);
  } else {
    pauseBtn.textContent = 'Pausar 15 min';
    pauseBanner.classList.add('hidden');
  }
}

/* ============================================================================
   DESPACHO ANTICIPADO DINÁMICO (5 A 8 MIN ANTES DE TERMINAR PREPARACIÓN)
   ============================================================================ */
function computeDynamicLeadMinutes(driver) {
  const restCoords = state.restaurante?.coords || VILLAVICENCIO_CENTER;
  const driverCoords = driver?.ubicacionActual?.lat ? driver.ubicacionActual : VILLAVICENCIO_CENTER;
  const km = calculateHaversineKm(driverCoords, restCoords);

  if (km >= 2.5) return 8;
  if (km >= 1.5) return 7;
  if (km >= 0.8) return 6;
  return 5;
}

function startDynamicDispatchWatcher() {
  if (dispatchInterval) clearInterval(dispatchInterval);
  dispatchInterval = setInterval(async () => {
    const now = Date.now();
    const candidates = state.pedidos.filter((p) => {
      if (p.estado !== 'en_preparacion' || p.domiciliarioId) return false;
      const targetAt = p.despachoAnticipadoAt?.toMillis ? p.despachoAnticipadoAt.toMillis() : Number(p.despachoAnticipadoAt || 0);
      return targetAt > 0 && now >= targetAt;
    });

    for (const order of candidates) {
      await dispatchFirstAvailableDriver(order, true);
    }
  }, 12000);
}

async function dispatchFirstAvailableDriver(order, isAnticipated = true) {
  const firstDriver = state.domiciliarios.find((d) => d.activo !== false && d.estadoTurno === 'conectado');
  if (!firstDriver) {
    if (!isAnticipated) {
      await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', order.id), {
        estado: 'buscando_domiciliario',
        listoParaRecoger: true
      });
      window.showToast('Pedido listo. Esperando domiciliario libre en cola.', 'warning');
    }
    return false;
  }

  const pct = Number(firstDriver.porcentajeComision || state.empresa?.porcentajeDomiciliarioDefault || 75);
  const valorEnvio = Number(order.valorEnvio || 0);
  const gananciaDomiciliario = Math.round((valorEnvio * pct) / 100);

  await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', order.id), {
    domiciliarioId: firstDriver.id,
    domiciliarioNombre: firstDriver.nombre,
    porcentajeDomiciliario: pct,
    gananciaDomiciliario,
    despachoAnticipadoDisparado: isAnticipated,
    estado: order.listoParaRecoger ? 'asignado' : order.estado
  });

  window.showToast(`Despacho anticipado: ${firstDriver.nombre} asignado al pedido #${order.numeroOrden || order.id.slice(0, 5)}.`, 'success');
  return true;
}

function renderActiveTab() {
  const container = rootEl.querySelector('#rest-tab-content');
  if (!container) return;

  if (state.activeTab === 'pedidos') renderPedidosTab(container);
  else if (state.activeTab === 'menu') renderMenuTab(container);
  else if (state.activeTab === 'finanzas') renderFinanzasTab(container);
}

/* ============================================================================
   TAB 1: FLUJO DE PEDIDOS EN VIVO (SIN CÓDIGOS NI PIN)
   ============================================================================ */
function renderPedidosTab(container) {
  const nuevos = state.pedidos.filter((p) => p.estado === 'pendiente_restaurante');
  const enCocina = state.pedidos.filter((p) => ['en_preparacion', 'buscando_domiciliario', 'asignado'].includes(p.estado) && !p.recogidoRestaurante);
  const historial = state.pedidos.filter((p) => ['en_camino', 'entregado', 'rechazado', 'cancelado'].includes(p.estado) || p.recogidoRestaurante).slice(0, 15);

  container.innerHTML = `
    <div class="space-y-6">
      <!-- Pedidos Entrantes por Aceptar -->
      <div class="space-y-3">
        <h2 class="text-base font-extrabold text-slate-900 flex items-center gap-2">
          <span>Nuevos Pedidos por Aceptar</span>
          <span class="px-2.5 py-0.5 rounded-full text-xs font-extrabold ${nuevos.length > 0 ? 'bg-rose-600 text-white animate-pulse' : 'bg-slate-200 text-slate-600'}">${nuevos.length}</span>
        </h2>

        ${nuevos.length === 0 ? `
          <div class="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-400">
            No hay pedidos nuevos pendientes en este momento.
          </div>
        ` : `
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            ${nuevos.map((p) => `
              <article class="bg-white border-2 border-rose-400 rounded-2xl p-5 shadow-md space-y-4">
                <div class="flex items-start justify-between">
                  <div>
                    <span class="px-2.5 py-1 rounded-lg bg-rose-100 text-rose-800 text-xs font-extrabold uppercase">Nuevo Pedido</span>
                    <h3 class="text-lg font-extrabold text-slate-900 mt-1 font-mono">#${p.numeroOrden || p.id.slice(0, 6)}</h3>
                  </div>
                  <p class="text-lg font-extrabold font-mono text-emerald-700">${formatCOP(p.subtotalProductos || 0)}</p>
                </div>

                <div class="bg-slate-50 rounded-xl p-3 border border-slate-200 space-y-1.5 text-xs">
                  ${(p.items || []).map((it) => `
                    <div class="flex justify-between font-bold text-slate-800">
                      <span>${it.cantidad}x ${it.nombre}</span>
                      <span class="font-mono">${formatCOP((it.precio || 0) * (it.cantidad || 1))}</span>
                    </div>
                  `).join('')}
                  ${p.nota ? `<p class="text-amber-800 bg-amber-50 p-2 rounded-lg mt-2 font-semibold">Nota: ${p.nota}</p>` : ''}
                </div>

                <div class="space-y-2">
                  <p class="text-xs font-bold uppercase text-slate-500">Aceptar y elegir tiempo de preparación:</p>
                  <div class="grid grid-cols-4 gap-2">
                    ${[10, 15, 20, 30].map((min) => `
                      <button data-accept-order="${p.id}" data-minutes="${min}" class="py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-sm shadow-sm transition">
                        ${min} min
                      </button>
                    `).join('')}
                  </div>
                  <button data-reject-order="${p.id}" class="w-full py-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition">
                    Rechazar Pedido
                  </button>
                </div>
              </article>
            `).join('')}
          </div>
        `}
      </div>

      <!-- Pedidos en Preparación (con Despacho Anticipado Dinámico) -->
      <div class="space-y-3">
        <h2 class="text-base font-extrabold text-slate-900">En Cocina / Listos para Recoger (${enCocina.length})</h2>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          ${enCocina.length === 0 ? '<p class="col-span-full bg-white border border-slate-200 rounded-2xl p-6 text-center text-xs text-slate-400">Sin pedidos en preparación.</p>' : enCocina.map((p) => {
            const leadMin = p.despachoAnticipadoMin || 6;
            return `
              <article class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
                <div class="flex items-center justify-between">
                  <div>
                    <span class="font-mono font-extrabold text-base text-slate-900">#${p.numeroOrden || p.id.slice(0, 6)}</span>
                    <span class="ml-2 px-2.5 py-0.5 rounded-lg text-[11px] font-bold uppercase ${p.listoParaRecoger ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'}">
                      ${p.listoParaRecoger ? 'Listo para Recoger' : `Preparando (${p.tiempoPreparacionMin || 15} min)`}
                    </span>
                  </div>
                  <button data-rest-invoice="${p.id}" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold">Factura</button>
                </div>

                <div class="text-xs text-slate-700 space-y-1">
                  ${(p.items || []).map((it) => `<p class="font-semibold">${it.cantidad}x ${it.nombre}</p>`).join('')}
                </div>

                <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs flex items-center justify-between">
                  ${p.domiciliarioNombre
                    ? `<span class="text-emerald-700 font-bold">Domiciliario asignado: ${p.domiciliarioNombre}</span>`
                    : `<span class="text-blue-700 font-semibold">Despacho anticipado programado (${leadMin} min antes)</span>`}
                </div>

                ${!p.listoParaRecoger ? `
                  <button data-ready-order="${p.id}" class="w-full py-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-sm transition">
                    Listo para Recoger (Sin Códigos)
                  </button>
                ` : `
                  <div class="py-2.5 text-center rounded-xl bg-emerald-50 text-emerald-700 text-xs font-extrabold border border-emerald-200">
                    Entregar al domiciliario directamente
                  </div>
                `}
              </article>
            `;
          }).join('')}
        </div>
      </div>

      <!-- Historial Reciente -->
      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
        <h3 class="text-sm font-extrabold text-slate-900 mb-3">Historial Reciente de Pedidos</h3>
        <div class="space-y-2">
          ${historial.map((p) => `
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
              <div>
                <span class="font-mono font-bold">#${p.numeroOrden || p.id.slice(0, 6)}</span>
                <span class="ml-2 uppercase font-bold text-slate-600">${p.estado}</span>
                <span class="ml-2 text-slate-400">${(p.items || []).map((i) => `${i.cantidad}x ${i.nombre}`).join(', ')}</span>
              </div>
              <div class="flex items-center gap-3">
                <span class="font-mono font-extrabold text-slate-900">${formatCOP(p.subtotalProductos || 0)}</span>
                <button data-rest-invoice="${p.id}" class="px-2.5 py-1 rounded-lg bg-white border border-slate-300 font-bold">Factura</button>
              </div>
            </div>
          `).join('') || '<p class="text-xs text-slate-400">Sin pedidos anteriores.</p>'}
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-accept-order]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const orderId = btn.dataset.acceptOrder;
      const prepMin = Number(btn.dataset.minutes);
      const order = state.pedidos.find((o) => o.id === orderId);
      if (!order) return;

      const firstDriver = state.domiciliarios.find((d) => d.activo !== false && d.estadoTurno === 'conectado');
      const leadMin = computeDynamicLeadMinutes(firstDriver); // Entre 5 y 8 min antes
      const waitMin = Math.max(0, prepMin - leadMin);
      const dispatchAt = Date.now() + waitMin * 60 * 1000;

      await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', orderId), {
        estado: 'en_preparacion',
        tiempoPreparacionMin: prepMin,
        despachoAnticipadoMin: leadMin,
        despachoAnticipadoAt: dispatchAt,
        listoParaRecoger: false
      });

      // Incrementar saldo pendiente de noche y ventas del restaurante al aceptar
      const subtotal = Number(order.subtotalProductos || 0);
      await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), {
        totalVendidoHoy: increment(subtotal),
        saldoPendienteNoche: increment(subtotal)
      });

      if (waitMin === 0) {
        await dispatchFirstAvailableDriver(order, true);
      }
      window.showToast(`Pedido aceptado (${prepMin} min). Despacho anticipado en ${waitMin} min.`, 'success');
    });
  });

  container.querySelectorAll('[data-reject-order]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('¿Rechazar este pedido?')) return;
      await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', btn.dataset.rejectOrder), { estado: 'rechazado' });
      window.showToast('Pedido rechazado.', 'warning');
    });
  });

  container.querySelectorAll('[data-ready-order]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const order = state.pedidos.find((o) => o.id === btn.dataset.readyOrder);
      if (!order) return;
      await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', order.id), {
        listoParaRecoger: true,
        estado: order.domiciliarioId ? 'asignado' : 'buscando_domiciliario'
      });
      if (!order.domiciliarioId) {
        await dispatchFirstAvailableDriver(order, false);
      } else {
        window.showToast('Pedido marcado como Listo para Recoger.', 'success');
      }
    });
  });

  container.querySelectorAll('[data-rest-invoice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const order = state.pedidos.find((o) => o.id === btn.dataset.restInvoice);
      if (order) showBrandInvoiceModal(order, state.empresa, 'restaurante');
    });
  });
}

/* ============================================================================
   TAB 2: MENÚ Y CATÁLOGO ESTILO RAPPI
   ============================================================================ */
function renderMenuTab(container) {
  const categories = Array.from(new Set([
    ...(state.restaurante?.categoriasMenu || []),
    ...state.productos.map((p) => p.categoria).filter(Boolean)
  ]));

  const filtered = state.productos.filter((p) => {
    if (state.selectedCategory !== 'todas' && p.categoria !== state.selectedCategory) return false;
    if (state.searchCatalog) {
      const hay = `${p.nombre} ${p.descripcion} ${p.categoria} ${(p.etiquetas || []).join(' ')}`.toLowerCase();
      if (!hay.includes(state.searchCatalog)) return false;
    }
    return true;
  });

  container.innerHTML = `
    <div class="space-y-5">
      <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2 flex-1">
          <input id="rest-search-menu" type="search" value="${state.searchCatalog}" placeholder="Buscar plato rápido..." class="w-full sm:w-64 px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
          <select id="rest-filter-cat" class="px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold bg-white">
            <option value="todas" ${state.selectedCategory === 'todas' ? 'selected' : ''}>Todas las categorías</option>
            ${categories.map((c) => `<option value="${c}" ${state.selectedCategory === c ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
        </div>
        <div class="flex gap-2">
          <button id="rest-btn-new-cat" class="px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-900 text-xs font-extrabold">+ Nueva Categoría</button>
          <button id="rest-btn-new-prod" class="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold">+ Nuevo Producto</button>
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        ${filtered.length === 0 ? '<p class="col-span-full bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-400">No hay productos en esta vista. Agrega tu primer plato.</p>' : filtered.map((p) => `
          <article class="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm flex flex-col justify-between">
            <div>
              <div class="h-36 bg-slate-100 relative overflow-hidden">
                ${p.fotoUrl ? `<img src="${p.fotoUrl}" class="w-full h-full object-cover" alt="${p.nombre}" />` : '<div class="w-full h-full flex items-center justify-center text-slate-400 text-xs font-bold">Sin foto</div>'}
                <div class="absolute top-2 left-2 flex flex-wrap gap-1">
                  ${(p.etiquetas || []).map((tag) => `<span class="px-2 py-0.5 rounded-md bg-slate-900/85 text-white text-[10px] font-bold">${tag}</span>`).join('')}
                </div>
              </div>
              <div class="p-4 space-y-1">
                <div class="flex items-start justify-between gap-2">
                  <div>
                    <span class="text-[10px] font-bold uppercase text-blue-600">${p.categoria || 'General'}</span>
                    <h4 class="font-extrabold text-sm text-slate-900">${p.nombre}</h4>
                  </div>
                  <p class="font-mono font-extrabold text-sm text-slate-900">${formatCOP(p.precio)}</p>
                </div>
                <p class="text-xs text-slate-500 line-clamp-2">${p.descripcion || ''}</p>
              </div>
            </div>

            <div class="p-4 pt-0 space-y-2">
              <button data-toggle-prod="${p.id}" class="w-full py-2 rounded-xl text-xs font-extrabold transition ${p.disponible !== false ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-rose-50 text-rose-700 border border-rose-200'}">
                ${p.disponible !== false ? 'Disponible (Clic para agotar)' : 'Agotado (Clic para activar)'}
              </button>
              <div class="grid grid-cols-3 gap-1.5">
                <button data-edit-prod="${p.id}" class="py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold">Editar</button>
                <button data-dup-prod="${p.id}" class="py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold">Duplicar</button>
                <button data-del-prod="${p.id}" class="py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold">Eliminar</button>
              </div>
            </div>
          </article>
        `).join('')}
      </div>
    </div>
  `;

  container.querySelector('#rest-search-menu').addEventListener('input', (e) => {
    state.searchCatalog = e.target.value.trim().toLowerCase();
    renderMenuTab(container);
  });

  container.querySelector('#rest-filter-cat').addEventListener('change', (e) => {
    state.selectedCategory = e.target.value;
    renderMenuTab(container);
  });

  container.querySelector('#rest-btn-new-cat').addEventListener('click', async () => {
    const name = prompt('Nombre de la nueva categoría (Ej: Hamburguesas, Bebidas, Combos):');
    if (!name || !name.trim()) return;
    const currentCats = state.restaurante?.categoriasMenu || [];
    if (!currentCats.includes(name.trim())) {
      await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), {
        categoriasMenu: [...currentCats, name.trim()]
      });
      window.showToast('Categoría agregada.', 'success');
    }
  });

  container.querySelector('#rest-btn-new-prod').addEventListener('click', () => openProductModal(null, categories));

  container.querySelectorAll('[data-toggle-prod]').forEach((b) => {
    b.addEventListener('click', async () => {
      const p = state.productos.find((x) => x.id === b.dataset.toggleProd);
      await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId, 'productos', p.id), {
        disponible: p.disponible === false
      });
    });
  });

  container.querySelectorAll('[data-edit-prod]').forEach((b) => {
    b.addEventListener('click', () => {
      const p = state.productos.find((x) => x.id === b.dataset.editProd);
      openProductModal(p, categories);
    });
  });

  container.querySelectorAll('[data-dup-prod]').forEach((b) => {
    b.addEventListener('click', async () => {
      const p = state.productos.find((x) => x.id === b.dataset.dupProd);
      const { id, ...restFields } = p;
      await addDoc(collection(db, 'empresas', empresaId, 'restaurantes', restauranteId, 'productos'), {
        ...restFields,
        nombre: `${p.nombre} (Copia)`,
        disponible: true
      });
      window.showToast('Producto duplicado.', 'success');
    });
  });

  container.querySelectorAll('[data-del-prod]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (!confirm('¿Eliminar este producto del menú?')) return;
      await deleteDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId, 'productos', b.dataset.delProd));
      window.showToast('Producto eliminado.', 'info');
    });
  });
}

/* ============================================================================
   TAB 3: VENTAS, SALDO NOCTURNO Y PLATOS MÁS PEDIDOS HOY
   ============================================================================ */
function renderFinanzasTab(container) {
  const rest = state.restaurante || {};
  const todayStr = new Date().toDateString();
  const todayOrders = state.pedidos.filter((p) => {
    if (['rechazado', 'cancelado'].includes(p.estado)) return false;
    const d = p.creadoEn?.toDate ? p.creadoEn.toDate() : new Date();
    return d.toDateString() === todayStr;
  });

  const dishCounts = {};
  todayOrders.forEach((o) => {
    (o.items || []).forEach((it) => {
      dishCounts[it.nombre] = (dishCounts[it.nombre] || 0) + Number(it.cantidad || 1);
    });
  });
  const topDishes = Object.entries(dishCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  container.innerHTML = `
    <div class="space-y-6">
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <p class="text-xs font-bold uppercase text-slate-500">Total Vendido Hoy</p>
          <p class="text-2xl font-extrabold font-mono text-slate-900 mt-1">${formatCOP(rest.totalVendidoHoy || 0)}</p>
        </div>
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <p class="text-xs font-bold uppercase text-blue-600">Saldo Pendiente Noche</p>
          <p class="text-2xl font-extrabold font-mono text-blue-700 mt-1">${formatCOP(rest.saldoPendienteNoche || 0)}</p>
          <p class="text-[11px] text-slate-400 mt-1">Se liquida a $0 en cierre nocturno</p>
        </div>
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <p class="text-xs font-bold uppercase text-emerald-600">Pedidos Hoy</p>
          <p class="text-2xl font-extrabold text-emerald-600 mt-1">${todayOrders.length}</p>
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <h3 class="text-sm font-extrabold text-slate-900 mb-3">Platos Más Pedidos Hoy</h3>
          <div class="space-y-2">
            ${topDishes.length === 0 ? '<p class="text-xs text-slate-400">Sin ventas registradas hoy todavía.</p>' : topDishes.map(([name, qty], idx) => `
              <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
                <span class="font-bold text-slate-800">${idx + 1}. ${name}</span>
                <span class="px-2.5 py-0.5 rounded-lg bg-slate-900 text-white font-mono font-bold">${qty} uds</span>
              </div>
            `).join('')}
          </div>
        </div>

        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <h3 class="text-sm font-extrabold text-slate-900 mb-3">Facturas de Pedidos</h3>
          <div class="space-y-2 max-h-72 overflow-y-auto">
            ${state.pedidos.slice(0, 15).map((p) => `
              <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
                <div>
                  <span class="font-mono font-bold">#${p.numeroOrden || p.id.slice(0, 6)}</span>
                  <span class="text-slate-500 ml-2">${formatCOP(p.subtotalProductos || 0)}</span>
                </div>
                <button data-fin-invoice="${p.id}" class="px-3 py-1 rounded-lg bg-white border border-slate-300 font-bold hover:bg-slate-100">Ver Factura</button>
              </div>
            `).join('') || '<p class="text-xs text-slate-400">Sin pedidos.</p>'}
          </div>
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-fin-invoice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const order = state.pedidos.find((o) => o.id === btn.dataset.finInvoice);
      if (order) showBrandInvoiceModal(order, state.empresa, 'restaurante');
    });
  });
}

function openProductModal(existing = null, categories = []) {
  const backdrop = rootEl.querySelector('#rest-modal-backdrop');
  const card = rootEl.querySelector('#rest-modal-card');
  const tags = new Set(existing?.etiquetas || []);

  card.innerHTML = `
    <div class="p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <h3 class="text-base font-extrabold text-slate-900">${existing ? 'Editar Producto' : 'Nuevo Producto'}</h3>
        <button id="rp-close" class="text-slate-400 text-xl font-bold">&times;</button>
      </div>
      <form id="rp-form" class="space-y-3">
        <input id="rp-nombre" type="text" required value="${existing?.nombre || ''}" placeholder="Nombre del plato" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold" />
        <div class="grid grid-cols-2 gap-3">
          <input id="rp-cat" type="text" required list="rp-cats-list" value="${existing?.categoria || categories[0] || 'Principales'}" placeholder="Categoría" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
          <datalist id="rp-cats-list">${categories.map((c) => `<option value="${c}">`).join('')}</datalist>
          <input id="rp-precio" type="number" min="500" step="500" required value="${existing?.precio || ''}" placeholder="Precio COP" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-sm" />
        </div>
        <textarea id="rp-desc" rows="2" placeholder="Descripción corta..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm">${existing?.descripcion || ''}</textarea>

        <div>
          <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Etiquetas</label>
          <div class="flex flex-wrap gap-2">
            ${['Más vendido', 'Picante', 'Combo'].map((t) => `
              <label class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-bold cursor-pointer">
                <input type="checkbox" value="${t}" class="rp-tag-check" ${tags.has(t) ? 'checked' : ''} />
                <span>${t}</span>
              </label>
            `).join('')}
          </div>
        </div>

        <div>
          <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Foto del Plato (Opcional)</label>
          <input id="rp-foto" type="file" accept="image/*" class="w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-3 file:rounded-xl file:border-0 file:bg-slate-900 file:text-white file:font-bold" />
        </div>

        <button id="rp-save" type="submit" class="w-full py-3 rounded-xl bg-slate-900 text-white text-xs font-extrabold">
          ${existing ? 'Guardar Cambios' : 'Agregar al Menú'}
        </button>
      </form>
    </div>
  `;

  backdrop.classList.remove('hidden');
  card.querySelector('#rp-close').addEventListener('click', () => backdrop.classList.add('hidden'));

  card.querySelector('#rp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = card.querySelector('#rp-save');
    btn.disabled = true;
    btn.textContent = 'Guardando...';

    try {
      let fotoUrl = existing?.fotoUrl || '';
      const file = card.querySelector('#rp-foto').files[0];
      if (file) {
        fotoUrl = await uploadFileToStorage(file, `empresas/${empresaId}/restaurantes/${restauranteId}/prod_${Date.now()}`);
      }

      const selectedTags = Array.from(card.querySelectorAll('.rp-tag-check:checked')).map((c) => c.value);
      const data = {
        nombre: card.querySelector('#rp-nombre').value.trim(),
        categoria: card.querySelector('#rp-cat').value.trim(),
        precio: Number(card.querySelector('#rp-precio').value),
        descripcion: card.querySelector('#rp-desc').value.trim(),
        etiquetas: selectedTags,
        fotoUrl,
        disponible: existing ? existing.disponible !== false : true
      };

      if (existing) {
        await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId, 'productos', existing.id), data);
        window.showToast('Producto actualizado.', 'success');
      } else {
        await addDoc(collection(db, 'empresas', empresaId, 'restaurantes', restauranteId, 'productos'), data);
        window.showToast('Producto agregado al menú.', 'success');
      }
      backdrop.classList.add('hidden');
    } catch (err) {
      window.showToast(err.message || 'Error guardando producto.', 'error');
      btn.disabled = false;
      btn.textContent = 'Guardar';
    }
  });
}