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
  runTransaction,
  serverTimestamp,
  uploadFileToStorage,
  logoutCurrentUser,
  formatCOP
} from './firebase-config.js';
import {
  createVillavicencioMap,
  searchVillavicencioAddress,
  calculateVillavicencioRoute,
  calculateHaversineKm,
  VILLAVICENCIO_CENTER
} from './villavicencio-map.js';
import { calculateUnifiedTariff, getConfiguredZones } from './tariff-engine.js';
import { showBrandInvoiceModal } from './invoice-generator.js';
import { renderCompanyBankAccountsManager } from './company-payments.js';
import {
  obtenerFechaColombia,
  verificarEstadoOperativoEmpresa
} from './billing-engine.js';

let rootEl = null;
let currentContext = null;
let empresaId = null;
let restauranteId = null;

const unsubs = [];
let dispatchInterval = null;
let pauseTimerInterval = null;
let restCreateMap = null;
let knownPendingIds = new Set();
let firstLoadDone = false;

const state = {
  empresa: null,
  restaurante: null,
  productos: [],
  pedidos: [],
  domiciliarios: [],
  activeTab: 'pedidos',
  searchCatalog: '',
  selectedCategory: 'todas',
  newOrder: {
    pickMode: 'B',
    origen: null,
    destino: null,
    tariff: null,
    tel: '',
    nombre: '',
    subtotalProductos: '',
    incluyeDomicilio: true,
    aprobarPagoYa: true,
    nota: ''
  }
};

function isBloqueadoPorMora() {
  return Boolean(state.empresa?.bloqueado_por_mora);
}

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
  if (restCreateMap) { restCreateMap.destroy(); restCreateMap = null; }
  firstLoadDone = false;
  knownPendingIds.clear();
}

function renderShell() {
  const brandColor = state.empresa?.colorPrimario || '#2563EB';
  rootEl.innerHTML = `
    <div class="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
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
            <button id="rest-btn-sound-test" type="button" class="px-3 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-extrabold transition">Activar Alerta</button>
            <button id="rest-btn-pause-15" type="button" class="px-3.5 py-2 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-extrabold transition">Pausar 15 min</button>
            <button id="rest-btn-toggle-open" type="button" class="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold transition">Tienda Abierta</button>
            <button id="rest-btn-logout" type="button" class="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition">Salir</button>
          </div>
        </div>

        <nav class="max-w-6xl mx-auto flex items-center gap-2 pt-3 mt-3 border-t border-slate-100 overflow-x-auto">
          <button data-rest-tab="pedidos" class="rest-tab-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold bg-slate-900 text-white whitespace-nowrap">
            Pedidos en Vivo <span id="rest-badge-pending" class="hidden ml-1.5 px-2 py-0.5 rounded-full bg-rose-500 text-white text-[10px]">0</span>
          </button>
          <button data-rest-tab="crear_pedido" class="rest-tab-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-slate-600 hover:bg-slate-100 whitespace-nowrap">
            + Crear Pedido con Mapa
          </button>
          <button data-rest-tab="menu" class="rest-tab-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-slate-600 hover:bg-slate-100 whitespace-nowrap">
            Menú y Catálogo
          </button>
          <button data-rest-tab="finanzas" class="rest-tab-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-slate-600 hover:bg-slate-100 whitespace-nowrap">
            Ventas, Bancos & Top Platos
          </button>
        </nav>
      </header>

      <div id="rest-mora-banner" class="hidden max-w-6xl w-full mx-auto px-4 sm:px-6 pt-4"></div>
      <div id="rest-pause-banner" class="hidden max-w-6xl w-full mx-auto px-4 sm:px-6 pt-4"></div>
      <div id="rest-tab-content" class="max-w-6xl w-full mx-auto px-4 sm:px-6 py-5 flex-1"></div>

      <div id="rest-modal-backdrop" class="hidden fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
        <div id="rest-modal-card" class="bg-white rounded-2xl max-w-lg w-full shadow-2xl overflow-hidden my-auto"></div>
      </div>
    </div>
  `;
}

function renderMoraBanner() {
  const banner = rootEl?.querySelector('#rest-mora-banner');
  if (!banner) return;
  if (!isBloqueadoPorMora()) {
    banner.classList.add('hidden');
    banner.innerHTML = '';
    return;
  }
  banner.classList.remove('hidden');
  banner.innerHTML = `
    <div class="bg-rose-50 border border-rose-300 rounded-2xl px-4 py-3 text-xs sm:text-sm font-bold text-rose-900">
      ⚠️ Creación de nuevos pedidos pausada temporalmente por límite operativo de la agencia. Los pedidos ya recibidos o en curso continúan su entrega normalmente.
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
    if (rest.pausadoHasta && rest.pausadoHasta > Date.now()) {
      await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), { pausadoHasta: null, abierto: true });
      window.showToast('Tienda reanudada inmediatamente.', 'success');
    } else {
      await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), { pausadoHasta: Date.now() + 15 * 60 * 1000 });
      window.showToast('Tienda pausada por 15 minutos.', 'warning');
    }
  });

  rootEl.querySelector('#rest-btn-toggle-open').addEventListener('click', async () => {
    const currentOpen = state.restaurante?.abierto !== false;
    await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), { abierto: !currentOpen, pausadoHasta: null });
    window.showToast(!currentOpen ? 'Tienda abierta.' : 'Tienda cerrada.', 'info');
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

  unsubs.push(onSnapshot(doc(db, 'empresas', empresaId), (snap) => {
    if (!snap.exists()) return;
    state.empresa = { id: snap.id, ...snap.data() };
    if (state.empresa.estado === 'suspendida' || state.empresa.estado === 'inactiva') {
      cleanupListeners();
      window.AppRouter.showSuspended();
      return;
    }
    const agEl = rootEl.querySelector('#rest-agency-name');
    if (agEl) agEl.textContent = state.empresa.nombreComercial;
    renderMoraBanner();
    if (state.activeTab === 'crear_pedido') recalcNewOrderTariff().then(() => renderActiveTab());
  }));

  unsubs.push(onSnapshot(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), (snap) => {
    if (!snap.exists()) return;
    state.restaurante = { id: snap.id, ...snap.data() };
    if (!state.newOrder.origen) {
      state.newOrder.origen = {
        textoNormalizado: `${state.restaurante.nombre} (${state.restaurante.direccion || 'Villavicencio'})`,
        coords: state.restaurante.coords || VILLAVICENCIO_CENTER
      };
    }
    updateRestaurantHeaderControls();
    if (['finanzas', 'menu'].includes(state.activeTab)) renderActiveTab();
  }));

  unsubs.push(onSnapshot(
    collection(db, 'empresas', empresaId, 'restaurantes', restauranteId, 'productos'),
    (snap) => {
      state.productos = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (state.activeTab === 'menu') renderActiveTab();
    }
  ));

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'pedidos'), where('restauranteId', '==', restauranteId)),
    (snap) => {
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => (b.creadoEn?.toMillis ? b.creadoEn.toMillis() : 0) - (a.creadoEn?.toMillis ? a.creadoEn.toMillis() : 0));
      state.pedidos = list;

      const pendingOrders = list.filter((p) => p.estado === 'pendiente_restaurante');
      const badge = rootEl.querySelector('#rest-badge-pending');
      if (badge) {
        badge.textContent = pendingOrders.length;
        badge.classList.toggle('hidden', pendingOrders.length === 0);
      }

      if (firstLoadDone) {
        const newlyArrived = pendingOrders.filter((p) => !knownPendingIds.has(p.id));
        if (newlyArrived.length > 0) {
          window.AudioAlertManager.playChime([988, 1318, 1568, 1760]);
          window.showToast(`¡Nuevo pedido entrante #${newlyArrived[0].numeroOrden || newlyArrived[0].id.slice(0, 5)}!`, 'warning');
        }
      }
      knownPendingIds = new Set(pendingOrders.map((p) => p.id));
      firstLoadDone = true;

      if (state.activeTab === 'pedidos' || state.activeTab === 'finanzas') renderActiveTab();
    }
  ));

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'domiciliarios'), orderBy('colaTimestamp', 'asc')),
    (snap) => { state.domiciliarios = snap.docs.map((d) => ({ id: d.id, ...d.data() })); }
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
      if (rest.pausadoHasta) updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), { pausadoHasta: null });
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

async function approveOrderTransferPayment(orderId) {
  const orderRef = doc(db, 'empresas', empresaId, 'pedidos', orderId);
  const restRef = doc(db, 'empresas', empresaId, 'restaurantes', restauranteId);
  let resultInfo = { approvedNow: false, incluyeDomicilio: true, envio: 0, subtotal: 0 };

  await runTransaction(db, async (tx) => {
    const [orderSnap, restSnap] = await Promise.all([tx.get(orderRef), tx.get(restRef)]);
    if (!orderSnap.exists() || !restSnap.exists()) return;

    const order = orderSnap.data();
    if (order.pagoAprobadoPorRestaurante === true) return;

    const rest = restSnap.data();
    const subtotal = Number(order.subtotalProductos || 0);
    const envio = Number(order.valorEnvio || 0);
    const incluyeDomicilio = order.clientePagoDomicilioAlRestaurante !== false;
    const totalTransferido = subtotal + (incluyeDomicilio ? envio : 0);
    const domicilioACargoRest = incluyeDomicilio ? envio : 0;

    tx.update(orderRef, {
      pagoAprobadoPorRestaurante: true,
      pagoAprobadoEn: serverTimestamp(),
      pagoAprobadoPorUid: currentContext.user.uid,
      estadoPago: incluyeDomicilio
        ? 'Pagado al Restaurante (Incluye Domicilio)'
        : 'Productos pagados al Restaurante (Envío contra entrega)'
    });

    const newDomPorPagar = Number(rest.domiciliosPorPagarAgencia || 0) + domicilioACargoRest;
    tx.update(restRef, {
      totalVendidoHoy: Number(rest.totalVendidoHoy || 0) + subtotal,
      totalRecaudadoTransferenciaHoy: Number(rest.totalRecaudadoTransferenciaHoy || 0) + totalTransferido,
      domiciliosCobradosHoy: Number(rest.domiciliosCobradosHoy || 0) + domicilioACargoRest,
      domiciliosPorPagarAgencia: newDomPorPagar,
      saldoPendienteNoche: newDomPorPagar
    });

    resultInfo = { approvedNow: true, incluyeDomicilio, envio, subtotal };
  });

  if (resultInfo.approvedNow) {
    window.showToast(
      resultInfo.incluyeDomicilio
        ? `Pago aprobado. Registrado ${formatCOP(resultInfo.subtotal)} en ventas y ${formatCOP(resultInfo.envio)} de domicilio por pagar.`
        : `Pago de productos aprobado (${formatCOP(resultInfo.subtotal)}).`,
      'success'
    );
  }
}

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
    for (const order of candidates) await dispatchFirstAvailableDriver(order, true);
  }, 12000);
}

async function dispatchFirstAvailableDriver(order, isAnticipated = true) {
  const firstDriver = state.domiciliarios.find((d) => d.activo !== false && d.estadoTurno === 'conectado');
  if (!firstDriver) {
    if (!isAnticipated) {
      await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', order.id), { estado: 'buscando_domiciliario', listoParaRecoger: true });
      window.showToast('Pedido listo. Esperando domiciliario libre en cola.', 'warning');
    }
    return false;
  }

  const pct = Number(firstDriver.porcentajeComision || state.empresa?.porcentajeDomiciliarioDefault || 75);
  const valorEnvio = Number(order.valorEnvio || 0);
  const gananciaDomiciliario = Math.round((valorEnvio * pct) / 100);

  await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', order.id), {
    domiciliarioId: firstDriver.id, domiciliarioNombre: firstDriver.nombre,
    porcentajeDomiciliario: pct, gananciaDomiciliario,
    despachoAnticipadoDisparado: isAnticipated,
    estado: order.listoParaRecoger ? 'asignado' : order.estado
  });

  window.showToast(`Despacho anticipado: ${firstDriver.nombre} asignado al pedido #${order.numeroOrden || order.id.slice(0, 5)}.`, 'success');
  return true;
}

function renderActiveTab() {
  const container = rootEl.querySelector('#rest-tab-content');
  if (!container) return;
  if (restCreateMap && state.activeTab !== 'crear_pedido') {
    restCreateMap.destroy();
    restCreateMap = null;
  }

  if (state.activeTab === 'pedidos') renderPedidosTab(container);
  else if (state.activeTab === 'crear_pedido') renderCrearPedidoMapaTab(container);
  else if (state.activeTab === 'menu') renderMenuTab(container);
  else if (state.activeTab === 'finanzas') renderFinanzasTab(container);
}

async function recalcNewOrderTariff() {
  const no = state.newOrder;
  if (!no.origen?.coords || !no.destino?.coords) {
    no.tariff = null;
    return;
  }
  const route = await calculateVillavicencioRoute(no.origen.coords, no.destino.coords);
  const calc = calculateUnifiedTariff({
    distanciaKm: route.distanciaKm,
    origen: no.origen,
    destino: no.destino,
    tariffConfig: state.empresa?.tarifas || null
  });
  no.tariff = { ...calc, geometry: route.geometry, duracionMin: route.duracionMin };
}

function renderCrearPedidoMapaTab(container) {
  const no = state.newOrder;
  const zones = getConfiguredZones(state.empresa?.tarifas);
  const prodVal = Math.max(0, Number(no.subtotalProductos || 0));
  const envioVal = no.tariff?.valid ? no.tariff.valorFinal : 0;
  const totalVal = prodVal + envioVal;
  const blocked = isBloqueadoPorMora();

  container.innerHTML = `
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <form id="rest-form-create-order" class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4 text-xs">
        <div>
          <h2 class="text-base font-extrabold text-slate-900">Crear Pedido con Mapa (Fórmula Única A → B)</h2>
          <p class="text-slate-500">Selecciona Punto A y B, visualiza zonas/aledaños y calcula el envío exacto.</p>
        </div>

        ${blocked ? `
          <div class="p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 font-bold">
            ⚠️ Creación de nuevos pedidos pausada temporalmente por límite operativo de la agencia.
          </div>
        ` : ''}

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Celular del Cliente</label>
            <input id="rco-tel" type="tel" required value="${no.tel}" placeholder="3001234567" class="w-full px-3 py-2.5 rounded-xl border border-slate-200 font-bold" />
          </div>
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Nombre Cliente (Opcional)</label>
            <input id="rco-nombre" type="text" value="${no.nombre}" placeholder="Ej: Laura" class="w-full px-3 py-2.5 rounded-xl border border-slate-200" />
          </div>
        </div>

        <div class="space-y-1.5 relative">
          <label class="block font-bold uppercase text-slate-500">Punto A (Origen / Recogida)</label>
          <input id="rco-orig-input" type="text" required value="${no.origen?.textoNormalizado || ''}" placeholder="Dirección de recogida en Villavicencio" class="w-full px-3 py-2.5 rounded-xl border border-slate-200 font-semibold" />
          <div id="rco-orig-sugg" class="hidden bg-white border border-slate-200 rounded-xl shadow-lg max-h-36 overflow-y-auto divide-y divide-slate-100"></div>
        </div>

        <div class="space-y-1.5 relative">
          <label class="block font-bold uppercase text-slate-500">Punto B (Destino / Entrega)</label>
          <input id="rco-dest-input" type="text" required value="${no.destino?.textoNormalizado || ''}" placeholder="Ej: CRA 39 5 10, Ciudad Porfía, Viva..." class="w-full px-3 py-2.5 rounded-xl border border-slate-200 font-semibold" />
          <div id="rco-dest-sugg" class="hidden bg-white border border-slate-200 rounded-xl shadow-lg max-h-36 overflow-y-auto divide-y divide-slate-100"></div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Valor Productos (COP)</label>
            <input id="rco-prod-val" type="number" min="0" step="500" value="${no.subtotalProductos}" placeholder="Ej: 25000" class="w-full px-3 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-sm" />
          </div>
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Nota del Pedido</label>
            <input id="rco-nota" type="text" value="${no.nota}" placeholder="Ej: Hamburguesa sin cebolla" class="w-full px-3 py-2.5 rounded-xl border border-slate-200" />
          </div>
        </div>

        <div class="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
          <label class="flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
            <input id="rco-incl-dom" type="checkbox" ${no.incluyeDomicilio ? 'checked' : ''} class="w-4 h-4 accent-emerald-600" />
            <span>Cliente pagó Productos + Domicilio por transferencia al restaurante</span>
          </label>
          <label class="flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
            <input id="rco-aprobar-ya" type="checkbox" ${no.aprobarPagoYa ? 'checked' : ''} class="w-4 h-4 accent-emerald-600" />
            <span>Aprobar pago y registrar contabilidad automáticamente al crear</span>
          </label>
        </div>

        ${no.tariff ? (no.tariff.valid ? `
          <div class="bg-slate-900 text-white rounded-2xl p-4 space-y-1.5">
            <div class="flex items-center justify-between">
              <span class="text-slate-300 font-bold">Zona detectada:</span>
              <span class="px-2 py-0.5 rounded bg-blue-600 text-white font-extrabold">${no.tariff.zonaDetectada ? `${no.tariff.zonaDetectada.nombre} (${no.tariff.zonaDetectada.tipo === 'aledano' ? 'Aledaño' : 'Zona'})` : 'Tarifa Normal por Distancia'}</span>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-slate-300">Distancia A &rarr; B:</span>
              <strong class="font-mono">${no.tariff.distanciaKm} km (~${no.tariff.duracionMin || 5} min)</strong>
            </div>
            <p class="text-[11px] text-slate-400">${no.tariff.detalleCalculo}</p>
            <div class="flex items-center justify-between pt-2 border-t border-slate-700 text-sm font-extrabold">
              <span>Envío: <span class="font-mono text-emerald-400">${formatCOP(envioVal)}</span></span>
              <span>Total: <span class="font-mono text-white">${formatCOP(totalVal)}</span></span>
            </div>
          </div>
        ` : `
          <div class="bg-rose-50 border border-rose-300 text-rose-900 rounded-xl p-3 font-bold">
            ⚠️ ${no.tariff.error}
          </div>
        `) : `
          <div class="bg-blue-50 border border-blue-200 text-blue-900 rounded-xl p-3 font-semibold">
            Selecciona el Punto B en el mapa o buscador para calcular zona, distancia y valor.
          </div>
        `}

        <button type="submit" ${blocked || !no.tariff?.valid ? 'disabled' : ''} class="w-full py-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-sm disabled:opacity-40 transition">
          ${blocked ? 'Creación pausada por límite de agencia' : 'Crear y Despachar Pedido'}
        </button>
      </form>

      <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3 self-start">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-extrabold text-slate-900">Mapa Interactivo & Zonas (${zones.length})</h3>
            <p class="text-[11px] text-slate-500">Toca el mapa para fijar el punto seleccionado.</p>
          </div>
          <div class="flex gap-1.5">
            <button type="button" data-rco-pick="A" class="px-3 py-1.5 rounded-lg text-xs font-extrabold ${no.pickMode === 'A' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}">Fijar Punto A</button>
            <button type="button" data-rco-pick="B" class="px-3 py-1.5 rounded-lg text-xs font-extrabold ${no.pickMode === 'B' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'}">Fijar Punto B</button>
          </div>
        </div>
        <div id="rest-create-order-map" class="h-[420px] rounded-xl overflow-hidden border border-slate-200"></div>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-rco-pick]').forEach((b) => {
    b.addEventListener('click', () => {
      state.newOrder.pickMode = b.dataset.rcoPick;
      renderCrearPedidoMapaTab(container);
    });
  });

  const syncFields = () => {
    no.tel = container.querySelector('#rco-tel').value;
    no.nombre = container.querySelector('#rco-nombre').value;
    no.subtotalProductos = container.querySelector('#rco-prod-val').value;
    no.nota = container.querySelector('#rco-nota').value;
    no.incluyeDomicilio = container.querySelector('#rco-incl-dom').checked;
    no.aprobarPagoYa = container.querySelector('#rco-aprobar-ya').checked;
  };

  ['#rco-tel', '#rco-nombre', '#rco-prod-val', '#rco-nota', '#rco-incl-dom', '#rco-aprobar-ya'].forEach((sel) => {
    container.querySelector(sel)?.addEventListener('change', syncFields);
  });

  bindRestAddressSearch(container, '#rco-orig-input', '#rco-orig-sugg', async (hit) => {
    syncFields();
    no.origen = { textoNormalizado: hit.titulo, coords: { lat: hit.lat, lng: hit.lng } };
    await recalcNewOrderTariff();
    renderCrearPedidoMapaTab(container);
  });

  bindRestAddressSearch(container, '#rco-dest-input', '#rco-dest-sugg', async (hit) => {
    syncFields();
    no.destino = { textoNormalizado: hit.titulo, coords: { lat: hit.lat, lng: hit.lng } };
    await recalcNewOrderTariff();
    renderCrearPedidoMapaTab(container);
  });

  setTimeout(() => {
    if (restCreateMap) { restCreateMap.destroy(); restCreateMap = null; }
    restCreateMap = createVillavicencioMap('rest-create-order-map', {
      zoom: 13,
      zones,
      officeCoords: state.empresa?.tarifas?.oficinaCoords || null,
      onMapClick: async ({ lat, lng, label }) => {
        syncFields();
        if (no.pickMode === 'A') {
          no.origen = { textoNormalizado: label, coords: { lat, lng } };
          no.pickMode = 'B';
        } else {
          no.destino = { textoNormalizado: label, coords: { lat, lng } };
        }
        await recalcNewOrderTariff();
        renderCrearPedidoMapaTab(container);
      }
    });

    if (restCreateMap) {
      if (no.origen?.coords) restCreateMap.setPointA(no.origen.coords.lat, no.origen.coords.lng, no.origen.textoNormalizado);
      if (no.destino?.coords) restCreateMap.setPointB(no.destino.coords.lat, no.destino.coords.lng, no.destino.textoNormalizado);
      if (no.tariff?.geometry?.length) restCreateMap.drawRoute(no.tariff.geometry);
    }
  }, 60);

  container.querySelector('#rest-form-create-order').addEventListener('submit', async (e) => {
    e.preventDefault();
    syncFields();

    const statusCheck = await verificarEstadoOperativoEmpresa(empresaId);
    if (!statusCheck.puedeCrearPedidos) {
      if (statusCheck.suspendida) {
        cleanupListeners();
        window.AppRouter.showSuspended();
        return;
      }
      renderMoraBanner();
      window.showToast('Creación de nuevos pedidos pausada temporalmente por límite operativo de la agencia.', 'warning');
      return;
    }

    if (!no.tariff?.valid) {
      window.showToast(no.tariff?.error || 'Falta calcular la tarifa.', 'error');
      return;
    }

    const subtotal = Math.max(0, Number(no.subtotalProductos || 0));
    const envio = no.tariff.valorFinal;
    const numeroOrden = `ORD-${String(Date.now()).slice(-6)}`;

    const orderRef = await addDoc(collection(db, 'empresas', empresaId, 'pedidos'), {
      numeroOrden,
      empresaId,
      tipoModo: 'comida',
      tipoServicio: 'comida',
      estado: 'buscando_domiciliario',
      facturacionEstado: 'PENDIENTE_LIQUIDAR',
      fechaOperacion: obtenerFechaColombia(),
      cliente: {
        telefono: String(no.tel || '').replace(/\D/g, ''),
        nombre: no.nombre.trim() || 'Cliente Restaurante',
        uidAnonimo: null
      },
      restauranteId,
      restauranteNombre: state.restaurante?.nombre || 'Restaurante',
      domiciliarioId: null,
      domiciliarioNombre: null,
      origen: no.origen,
      destino: no.destino,
      distanciaKm: no.tariff.distanciaKm,
      zonaDetectada: no.tariff.zonaDetectada?.nombre || null,
      items: subtotal > 0 ? [{ nombre: 'Pedido creado desde restaurante', cantidad: 1, precio: subtotal }] : [],
      nota: no.nota.trim(),
      subtotalProductos: subtotal,
      valorEnvio: envio,
      totalPagar: subtotal + envio,
      clientePagoDomicilioAlRestaurante: no.incluyeDomicilio,
      pagoAprobadoPorRestaurante: false,
      creadoEn: serverTimestamp(),
      estadoPago: no.incluyeDomicilio
        ? 'Transferencia al Restaurante (Pendiente aprobación)'
        : 'Productos al Restaurante / Envío contra entrega'
    });

    if (no.aprobarPagoYa) {
      await approveOrderTransferPayment(orderRef.id);
    }

    no.destino = null;
    no.tariff = null;
    no.tel = '';
    no.nombre = '';
    no.subtotalProductos = '';
    no.nota = '';
    state.activeTab = 'pedidos';
    rootEl.querySelectorAll('.rest-tab-btn').forEach((b) => {
      b.className = b.dataset.restTab === 'pedidos'
        ? 'rest-tab-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold bg-slate-900 text-white whitespace-nowrap'
        : 'rest-tab-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-slate-600 hover:bg-slate-100 whitespace-nowrap';
    });
    renderActiveTab();
    window.showToast(`Pedido #${numeroOrden} creado y enviado a cola FIFO.`, 'success');
  });
}

function bindRestAddressSearch(container, inputSel, listSel, onSelect) {
  const input = container.querySelector(inputSel);
  const list = container.querySelector(listSel);
  if (!input || !list) return;
  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const val = input.value.trim();
    if (val.length < 3) { list.classList.add('hidden'); return; }
    timer = setTimeout(async () => {
      const hits = await searchVillavicencioAddress(val, true);
      if (!hits.length) { list.classList.add('hidden'); return; }
      list.classList.remove('hidden');
      list.innerHTML = hits.map((h, i) => `
        <button type="button" data-rhit="${i}" class="w-full text-left px-3 py-2 hover:bg-blue-50">
          <p class="font-bold text-slate-900">${h.titulo}</p>
          <p class="text-[10px] text-slate-500">${h.subtitulo}</p>
        </button>
      `).join('');
      list.querySelectorAll('[data-rhit]').forEach((b) => {
        b.addEventListener('click', () => {
          list.classList.add('hidden');
          onSelect(hits[Number(b.dataset.rhit)]);
        });
      });
    }, 250);
  });
}

function renderPaymentSummaryBox(p) {
  const incluyeDom = p.clientePagoDomicilioAlRestaurante !== false;
  const subtotal = Number(p.subtotalProductos || 0);
  const envio = Number(p.valorEnvio || 0);
  const totalTransfer = subtotal + (incluyeDom ? envio : 0);
  const approved = p.pagoAprobadoPorRestaurante === true;

  return `
    <div class="rounded-xl p-3 border text-xs space-y-1.5 ${approved ? 'bg-emerald-50 border-emerald-300 text-emerald-950' : 'bg-amber-50 border-amber-300 text-amber-950'}">
      <div class="flex items-center justify-between gap-2">
        <span class="font-extrabold uppercase">${approved ? '✅ Transferencia Aprobada' : '⏳ Transferencia por Aprobar'}</span>
        <span class="font-mono font-extrabold">${formatCOP(totalTransfer)}</span>
      </div>
      <p>
        ${incluyeDom
          ? `Cliente transfirió <strong>Productos (${formatCOP(subtotal)}) + Domicilio (${formatCOP(envio)})</strong> al restaurante.`
          : `Cliente transfirió <strong>Solo Productos (${formatCOP(subtotal)})</strong>. Domicilio (${formatCOP(envio)}) contra entrega.`}
      </p>
      ${p.referenciaPago ? `<p class="font-mono text-[11px]">Ref: ${p.referenciaPago}</p>` : ''}
      ${!approved ? `
        <button data-approve-payment="${p.id}" type="button" class="w-full mt-1 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold transition">
          Aprobar Pago Transferencia (${formatCOP(totalTransfer)})
        </button>
      ` : ''}
    </div>
  `;
}

function renderPedidosTab(container) {
  const nuevos = state.pedidos.filter((p) => p.estado === 'pendiente_restaurante');
  const enCocina = state.pedidos.filter((p) => ['en_preparacion', 'buscando_domiciliario', 'asignado'].includes(p.estado) && !p.recogidoRestaurante);
  const historial = state.pedidos.filter((p) => ['en_camino', 'entregado', 'novedad_en_sitio', 'rechazado', 'cancelado'].includes(String(p.estado || '').toLowerCase()) || p.recogidoRestaurante).slice(0, 15);

  container.innerHTML = `
    <div class="space-y-6">
      <div class="space-y-3">
        <h2 class="text-base font-extrabold text-slate-900 flex items-center gap-2">
          <span>Nuevos Pedidos por Aceptar</span>
          <span class="px-2.5 py-0.5 rounded-full text-xs font-extrabold ${nuevos.length > 0 ? 'bg-rose-600 text-white animate-pulse' : 'bg-slate-200 text-slate-600'}">${nuevos.length}</span>
        </h2>

        ${nuevos.length === 0 ? `<div class="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-400">No hay pedidos nuevos pendientes.</div>` : `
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

                ${renderPaymentSummaryBox(p)}

                <div class="bg-slate-50 rounded-xl p-3 border border-slate-200 space-y-1.5 text-xs">
                  ${(p.items || []).map((it) => `<div class="flex justify-between font-bold text-slate-800"><span>${it.cantidad}x ${it.nombre}</span><span class="font-mono">${formatCOP((it.precio || 0) * (it.cantidad || 1))}</span></div>`).join('')}
                  ${p.nota ? `<p class="text-amber-800 bg-amber-50 p-2 rounded-lg mt-2 font-semibold">Nota: ${p.nota}</p>` : ''}
                </div>

                <div class="space-y-2">
                  <label class="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                    <input type="checkbox" class="rest-auto-approve-chk w-4 h-4 accent-emerald-600" data-chk-order="${p.id}" ${p.pagoAprobadoPorRestaurante ? 'checked disabled' : 'checked'} />
                    <span>Aprobar pago y registrar contabilidad al aceptar</span>
                  </label>
                  <div class="grid grid-cols-4 gap-2">
                    ${[10, 15, 20, 30].map((min) => `<button data-accept-order="${p.id}" data-minutes="${min}" class="py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-sm shadow-sm transition">${min} min</button>`).join('')}
                  </div>
                  <button data-reject-order="${p.id}" class="w-full py-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition">Rechazar Pedido</button>
                </div>
              </article>
            `).join('')}
          </div>
        `}
      </div>

      <div class="space-y-3">
        <h2 class="text-base font-extrabold text-slate-900">En Cocina / Listos para Recoger (${enCocina.length})</h2>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          ${enCocina.length === 0 ? '<p class="col-span-full bg-white border border-slate-200 rounded-2xl p-6 text-center text-xs text-slate-400">Sin pedidos en preparación.</p>' : enCocina.map((p) => `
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
              ${renderPaymentSummaryBox(p)}
              <div class="text-xs text-slate-700 space-y-1">${(p.items || []).map((it) => `<p class="font-semibold">${it.cantidad}x ${it.nombre}</p>`).join('')}</div>
              <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs flex items-center justify-between">
                ${p.domiciliarioNombre ? `<span class="text-emerald-700 font-bold">Domiciliario: ${p.domiciliarioNombre}</span>` : `<span class="text-blue-700 font-semibold">Despacho anticipado (${p.despachoAnticipadoMin || 6} min antes)</span>`}
              </div>
              ${!p.listoParaRecoger ? `<button data-ready-order="${p.id}" class="w-full py-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-sm transition">Listo para Recoger (Sin Códigos)</button>` : `<div class="py-2.5 text-center rounded-xl bg-emerald-50 text-emerald-700 text-xs font-extrabold border border-emerald-200">Entregar al domiciliario directamente</div>`}
            </article>
          `).join('')}
        </div>
      </div>

      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
        <h3 class="text-sm font-extrabold text-slate-900 mb-3">Historial Reciente de Pedidos</h3>
        <div class="space-y-2">
          ${historial.map((p) => `
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
              <div>
                <span class="font-mono font-bold">#${p.numeroOrden || p.id.slice(0, 6)}</span>
                <span class="ml-2 uppercase font-bold text-slate-600">${p.estado}</span>
                <span class="ml-2 px-2 py-0.5 rounded text-[10px] font-bold ${p.pagoAprobadoPorRestaurante ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'}">
                  ${p.pagoAprobadoPorRestaurante ? 'Pago aprobado' : 'Pago sin aprobar'}
                </span>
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

  container.querySelectorAll('[data-approve-payment]').forEach((btn) => {
    btn.addEventListener('click', () => approveOrderTransferPayment(btn.dataset.approvePayment));
  });

  container.querySelectorAll('[data-accept-order]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const orderId = btn.dataset.acceptOrder;
      const prepMin = Number(btn.dataset.minutes);
      const order = state.pedidos.find((o) => o.id === orderId);
      if (!order) return;

      const autoApproveChk = container.querySelector(`[data-chk-order="${orderId}"]`);
      if (autoApproveChk?.checked && !order.pagoAprobadoPorRestaurante) await approveOrderTransferPayment(orderId);

      const firstDriver = state.domiciliarios.find((d) => d.activo !== false && d.estadoTurno === 'conectado');
      const leadMin = computeDynamicLeadMinutes(firstDriver);
      const waitMin = Math.max(0, prepMin - leadMin);

      await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', orderId), {
        estado: 'en_preparacion',
        tiempoPreparacionMin: prepMin,
        despachoAnticipadoMin: leadMin,
        despachoAnticipadoAt: Date.now() + waitMin * 60 * 1000,
        listoParaRecoger: false
      });

      if (waitMin === 0) await dispatchFirstAvailableDriver(order, true);
      window.showToast(`Pedido aceptado (${prepMin} min).`, 'success');
    });
  });

  container.querySelectorAll('[data-reject-order]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('¿Rechazar este pedido?')) return;
      await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', btn.dataset.rejectOrder), {
        estado: 'rechazado',
        facturacionEstado: 'NO_FACTURABLE',
        costoPlataforma: 0
      });
      window.showToast('Pedido rechazado.', 'warning');
    });
  });

  container.querySelectorAll('[data-ready-order]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const order = state.pedidos.find((o) => o.id === btn.dataset.readyOrder);
      if (!order) return;
      await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', order.id), {
        listoParaRecoger: true, estado: order.domiciliarioId ? 'asignado' : 'buscando_domiciliario'
      });
      if (!order.domiciliarioId) await dispatchFirstAvailableDriver(order, false);
      else window.showToast('Pedido marcado como Listo para Recoger.', 'success');
    });
  });

  container.querySelectorAll('[data-rest-invoice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const order = state.pedidos.find((o) => o.id === btn.dataset.restInvoice);
      if (order) showBrandInvoiceModal(order, state.empresa, 'restaurante');
    });
  });
}

function renderMenuTab(container) {
  const categories = Array.from(new Set([...(state.restaurante?.categoriasMenu || []), ...state.productos.map((p) => p.categoria).filter(Boolean)]));
  const filtered = state.productos.filter((p) => {
    if (state.selectedCategory !== 'todas' && p.categoria !== state.selectedCategory) return false;
    if (state.searchCatalog && !`${p.nombre} ${p.descripcion} ${p.categoria}`.toLowerCase().includes(state.searchCatalog)) return false;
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
        ${filtered.length === 0 ? '<p class="col-span-full bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-400">No hay productos en esta vista.</p>' : filtered.map((p) => `
          <article class="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm flex flex-col justify-between">
            <div>
              <div class="h-36 bg-slate-100 relative overflow-hidden">
                ${p.fotoUrl ? `<img src="${p.fotoUrl}" class="w-full h-full object-cover" alt="${p.nombre}" />` : '<div class="w-full h-full flex items-center justify-center text-slate-400 text-xs font-bold">Sin foto</div>'}
                <div class="absolute top-2 left-2 flex flex-wrap gap-1">${(p.etiquetas || []).map((tag) => `<span class="px-2 py-0.5 rounded-md bg-slate-900/85 text-white text-[10px] font-bold">${tag}</span>`).join('')}</div>
              </div>
              <div class="p-4 space-y-1">
                <div class="flex items-start justify-between gap-2">
                  <div><span class="text-[10px] font-bold uppercase text-blue-600">${p.categoria || 'General'}</span><h4 class="font-extrabold text-sm text-slate-900">${p.nombre}</h4></div>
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

  container.querySelector('#rest-search-menu').addEventListener('input', (e) => { state.searchCatalog = e.target.value.trim().toLowerCase(); renderMenuTab(container); });
  container.querySelector('#rest-filter-cat').addEventListener('change', (e) => { state.selectedCategory = e.target.value; renderMenuTab(container); });
  container.querySelector('#rest-btn-new-cat').addEventListener('click', async () => {
    const name = prompt('Nombre de la nueva categoría:');
    if (!name || !name.trim()) return;
    const currentCats = state.restaurante?.categoriasMenu || [];
    if (!currentCats.includes(name.trim())) {
      await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), { categoriasMenu: [...currentCats, name.trim()] });
      window.showToast('Categoría agregada.', 'success');
    }
  });
  container.querySelector('#rest-btn-new-prod').addEventListener('click', () => openProductModal(null, categories));
  container.querySelectorAll('[data-toggle-prod]').forEach((b) => b.addEventListener('click', async () => {
    const p = state.productos.find((x) => x.id === b.dataset.toggleProd);
    await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId, 'productos', p.id), { disponible: p.disponible === false });
  }));
  container.querySelectorAll('[data-edit-prod]').forEach((b) => b.addEventListener('click', () => openProductModal(state.productos.find((x) => x.id === b.dataset.editProd), categories)));
  container.querySelectorAll('[data-dup-prod]').forEach((b) => b.addEventListener('click', async () => {
    const p = state.productos.find((x) => x.id === b.dataset.dupProd);
    const { id, ...restFields } = p;
    await addDoc(collection(db, 'empresas', empresaId, 'restaurantes', restauranteId, 'productos'), { ...restFields, nombre: `${p.nombre} (Copia)`, disponible: true });
    window.showToast('Producto duplicado.', 'success');
  }));
  container.querySelectorAll('[data-del-prod]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar este producto del menú?')) return;
    await deleteDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId, 'productos', b.dataset.delProd));
    window.showToast('Producto eliminado.', 'info');
  }));
}

function renderFinanzasTab(container) {
  const rest = state.restaurante || {};
  const todayStr = new Date().toDateString();
  const todayOrders = state.pedidos.filter((p) => !['rechazado', 'cancelado'].includes(p.estado) && (p.creadoEn?.toDate ? p.creadoEn.toDate() : new Date()).toDateString() === todayStr);

  const dishCounts = {};
  todayOrders.forEach((o) => (o.items || []).forEach((it) => { dishCounts[it.nombre] = (dishCounts[it.nombre] || 0) + Number(it.cantidad || 1); }));
  const topDishes = Object.entries(dishCounts).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const domiciliosPorPagar = Number(rest.domiciliosPorPagarAgencia ?? rest.saldoPendienteNoche ?? 0);

  container.innerHTML = `
    <div class="space-y-6">
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <p class="text-xs font-bold uppercase text-slate-500">Vendido en Comida (Aprobado)</p>
          <p class="text-2xl font-extrabold font-mono text-slate-900 mt-1">${formatCOP(rest.totalVendidoHoy || 0)}</p>
          <p class="text-[11px] text-slate-400 mt-1">Total transferencias: ${formatCOP(rest.totalRecaudadoTransferenciaHoy || 0)}</p>
        </div>
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <p class="text-xs font-bold uppercase text-rose-600">Domicilios Por Pagar a Agencia</p>
          <p class="text-2xl font-extrabold font-mono text-rose-700 mt-1">${formatCOP(domiciliosPorPagar)}</p>
        </div>
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <p class="text-xs font-bold uppercase text-emerald-600">Pedidos Hoy</p>
          <p class="text-2xl font-extrabold text-emerald-600 mt-1">${todayOrders.length}</p>
        </div>
      </div>

      <div id="rest-bancos-manager"></div>

      <form id="rest-form-horario" class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm flex flex-wrap items-end gap-3 text-xs">
        <div class="flex-1 min-w-[200px]">
          <label class="block font-bold uppercase text-slate-500 mb-1">Horario de Atención del Restaurante</label>
          <input id="rest-horario-txt" type="text" value="${rest.horarioAtencion || '08:00 AM - 10:00 PM'}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-semibold" />
        </div>
        <button type="submit" class="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-extrabold">Guardar Horario</button>
      </form>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <h3 class="text-sm font-extrabold text-slate-900 mb-3">Platos Más Pedidos Hoy</h3>
          <div class="space-y-2">
            ${topDishes.length === 0 ? '<p class="text-xs text-slate-400">Sin ventas hoy todavía.</p>' : topDishes.map(([name, qty], idx) => `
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
                <div><span class="font-mono font-bold">#${p.numeroOrden || p.id.slice(0, 6)}</span><span class="text-slate-500 ml-2">${formatCOP(p.subtotalProductos || 0)}</span></div>
                <button data-fin-invoice="${p.id}" class="px-3 py-1 rounded-lg bg-white border border-slate-300 font-bold hover:bg-slate-100">Ver Factura</button>
              </div>
            `).join('') || '<p class="text-xs text-slate-400">Sin pedidos.</p>'}
          </div>
        </div>
      </div>
    </div>
  `;

  renderCompanyBankAccountsManager(container.querySelector('#rest-bancos-manager'), {
    bancos: rest.bancosPago || [],
    onChange: async (updatedBancos) => {
      await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), { bancosPago: updatedBancos });
      window.showToast('Cuentas bancarias del restaurante guardadas.', 'success');
    }
  });

  container.querySelector('#rest-form-horario').addEventListener('submit', async (e) => {
    e.preventDefault();
    await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', restauranteId), {
      horarioAtencion: container.querySelector('#rest-horario-txt').value.trim()
    });
    window.showToast('Horario del restaurante guardado.', 'success');
  });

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
                <input type="checkbox" value="${t}" class="rp-tag-check" ${tags.has(t) ? 'checked' : ''} /><span>${t}</span>
              </label>
            `).join('')}
          </div>
        </div>
        <div>
          <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Foto del Plato (Opcional)</label>
          <input id="rp-foto" type="file" accept="image/*" class="w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-3 file:rounded-xl file:border-0 file:bg-slate-900 file:text-white file:font-bold" />
        </div>
        <button id="rp-save" type="submit" class="w-full py-3 rounded-xl bg-slate-900 text-white text-xs font-extrabold">${existing ? 'Guardar Cambios' : 'Agregar al Menú'}</button>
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
      if (file) fotoUrl = await uploadFileToStorage(file, `empresas/${empresaId}/restaurantes/${restauranteId}/prod_${Date.now()}`);
      const data = {
        nombre: card.querySelector('#rp-nombre').value.trim(),
        categoria: card.querySelector('#rp-cat').value.trim(),
        precio: Number(card.querySelector('#rp-precio').value),
        descripcion: card.querySelector('#rp-desc').value.trim(),
        etiquetas: Array.from(card.querySelectorAll('.rp-tag-check:checked')).map((c) => c.value),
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
