import { showBrandInvoiceModal } from './invoice-generator.js';
import { mountLiveGPSViewer } from './gps-tracker.js';
import { mountOrderChatBox } from './order-chat.js';

import {
  db,
  doc,
  setDoc,
  updateDoc,
  addDoc,
  collection,
  query,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  runTransaction,
  createSecondaryAuthUser,
  uploadFileToStorage,
  logoutCurrentUser,
  formatCOP,
  slugify,
  applyCompanyManifest,
  registerDeviceFCMToken
} from './firebase-config.js';
import { searchVillavicencioAddress, calculateVillavicencioRoute } from './villavicencio-map.js';
import { calculateHybridTariff, DEFAULT_TARIFF_CONFIG } from './tariff-engine.js';

let rootEl = null;
let currentContext = null;
let empresaId = null;

const unsubs = [];
let autoDispatchTimer = null;
let autoDispatchRunning = false;

const DIAS_SEMANA = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const DIAS_LABEL = {
  domingo: 'Dom',
  lunes: 'Lun',
  martes: 'Mar',
  miercoles: 'Mié',
  jueves: 'Jue',
  viernes: 'Vie',
  sabado: 'Sáb'
};

const state = {
  empresa: null,
  billing: {
    modeloCobro: 'por_pedido',
    saldoCop: 0,
    valorPorPedido: 900,
    valorSemanal: 25000,
    limiteCreditoNegativo: -9000,
    bloqueadoPorSaldo: false,
    pedidosCobradosIds: []
  },
  pedidos: [],
  domiciliarios: [],
  restaurantes: [],
  clientes: [],
  vales: [],
  liquidaciones: [],
  activeTab: 'monitor',
  cortePeriodo: 'dia',
  corteDriverId: 'todos',
  lastCreatedUserShare: null
};

export async function initEmpresaPanel(container, context) {
  rootEl = container;
  currentContext = context;
  empresaId = context.empresaId || context.profile?.empresaId;

  if (!empresaId) {
    window.showToast('No se encontró la empresa asociada a este usuario.', 'error');
    return;
  }

  state.empresa = context.empresaData || null;
  if (state.empresa) applyCompanyManifest(state.empresa);
  renderShell();
  bindEvents();
  startRealtimeListeners();
  startAutoDispatchLoop();
}

export function destroyEmpresaPanel() {
  stopAutoDispatchLoop();
  cleanupListeners();
}

function stopAutoDispatchLoop() {
  if (autoDispatchTimer) {
    clearInterval(autoDispatchTimer);
    autoDispatchTimer = null;
  }
}

function cleanupListeners() {
  while (unsubs.length) {
    const fn = unsubs.pop();
    if (typeof fn === 'function') fn();
  }
}

function getAutoConfig() {
  const auto = state.empresa?.automatizacion || {};
  return {
    asignacionAutomatica: auto.asignacionAutomatica !== false,
    reintentoSegundos: Number(auto.reintentoSegundos || 15),
    respetarHorarioYDescanso: auto.respetarHorarioYDescanso !== false,
    exigirBaseMinima: auto.exigirBaseMinima === true,
    baseMinimaRequerida: Number(auto.baseMinimaRequerida ?? state.empresa?.baseMinimaDomiciliario ?? 0),
    descontarBaseEnPrestamos: auto.descontarBaseEnPrestamos !== false
  };
}

function getCurrentDayKey(date = new Date()) {
  return DIAS_SEMANA[date.getDay()];
}

function getCurrentMinutesOfDay(date = new Date()) {
  return date.getHours() * 60 + date.getMinutes();
}

function parseHHMMToMinutes(hhmm, fallbackMinutes) {
  if (!hhmm || typeof hhmm !== 'string' || !hhmm.includes(':')) return fallbackMinutes;
  const [h, m] = hhmm.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return fallbackMinutes;
  return h * 60 + m;
}

function isWithinSchedule(driver, now = new Date()) {
  const horario = driver.horario || {};
  if (horario.activo === false) return true;

  const dayKey = getCurrentDayKey(now);
  const diasDescanso = Array.isArray(driver.diasDescanso) ? driver.diasDescanso : [];
  const diasLaborales = Array.isArray(horario.diasLaborales) ? horario.diasLaborales : DIAS_SEMANA;

  if (diasDescanso.includes(dayKey) || !diasLaborales.includes(dayKey)) {
    return false;
  }

  const startMin = parseHHMMToMinutes(horario.inicio || '06:00', 360);
  const endMin = parseHHMMToMinutes(horario.fin || '23:30', 1410);
  const curMin = getCurrentMinutesOfDay(now);

  if (endMin >= startMin) {
    return curMin >= startMin && curMin <= endMin;
  }
  return curMin >= startMin || curMin <= endMin;
}

function getDriverBaseSaldo(driver) {
  const baseActual = Number(driver.baseActual ?? driver.baseAsignada ?? 0);
  const autoCfg = getAutoConfig();
  if (!autoCfg.descontarBaseEnPrestamos) return baseActual;

  const pendingPrestamos = state.vales
    .filter((v) => v.domiciliarioId === driver.id && !v.liquidado && v.tipo === 'prestamo_a_domiciliario' && v.afectaBase === true)
    .reduce((sum, v) => sum + Number(v.monto || 0), 0);

  return Math.max(0, baseActual - pendingPrestamos);
}

function evaluateDriverEligibility(driver, order = null, now = new Date()) {
  if (driver.activo === false) return { eligible: false, reason: 'Inactivo' };
  if (driver.estadoTurno !== 'conectado') return { eligible: false, reason: `Estado ${driver.estadoTurno || 'desconectado'}` };
  if (driver.pedidoActivoId) return { eligible: false, reason: 'Tiene pedido activo' };

  const cfg = getAutoConfig();
  if (cfg.respetarHorarioYDescanso && !isWithinSchedule(driver, now)) {
    const dayKey = getCurrentDayKey(now);
    const diasDescanso = Array.isArray(driver.diasDescanso) ? driver.diasDescanso : [];
    const reason = diasDescanso.includes(dayKey) ? 'Día de descanso' : 'Fuera de horario';
    return { eligible: false, reason };
  }

  const requiredBase = Number(order?.baseRequerida ?? (cfg.exigirBaseMinima ? cfg.baseMinimaRequerida : 0));
  if (requiredBase > 0) {
    const disponibleBase = getDriverBaseSaldo(driver);
    if (disponibleBase < requiredBase) {
      return { eligible: false, reason: `Base insuficiente (${formatCOP(disponibleBase)} / ${formatCOP(requiredBase)})` };
    }
  }

  return { eligible: true, reason: 'Elegible en cola FIFO' };
}

function getEligibleFIFODrivers(order = null) {
  const now = new Date();
  return [...state.domiciliarios]
    .sort((a, b) => Number(a.colaTimestamp || 0) - Number(b.colaTimestamp || 0))
    .filter((d) => evaluateDriverEligibility(d, order, now).eligible);
}

function startAutoDispatchLoop() {
  stopAutoDispatchLoop();
  const runTick = async () => {
    const cfg = getAutoConfig();
    if (!cfg.asignacionAutomatica || autoDispatchRunning || !empresaId) return;
    if (state.empresa?.estado === 'suspendida') return;

    const pendingOrders = [...state.pedidos]
      .filter((p) => !p.domiciliarioId && ['buscando_domiciliario', 'pendiente_asignacion'].includes(p.estado))
      .sort((a, b) => {
        const ta = a.creadoEn?.toMillis ? a.creadoEn.toMillis() : 0;
        const tb = b.creadoEn?.toMillis ? b.creadoEn.toMillis() : 0;
        return ta - tb;
      });

    if (pendingOrders.length === 0) return;

    autoDispatchRunning = true;
    try {
      for (const order of pendingOrders) {
        const eligibleList = getEligibleFIFODrivers(order);
        if (eligibleList.length === 0) break;
        const assigned = await assignOrderToDriver(order, eligibleList[0], { automatic: true });
        if (assigned && typeof window.showToast === 'function') {
          window.showToast(`Auto-asignado #${order.numeroOrden || order.id.slice(0, 6)} a ${eligibleList[0].nombre}`, 'success');
        }
      }
    } catch (err) {
      console.error('Error en auto-despacho FIFO:', err);
    } finally {
      autoDispatchRunning = false;
    }
  };

  runTick();
  const intervalMs = Math.max(5000, Number(getAutoConfig().reintentoSegundos || 15) * 1000);
  autoDispatchTimer = setInterval(runTick, intervalMs);
}

async function cobrarPedidoAPlataforma(orderId, numeroOrden = '') {
  if (!empresaId || !orderId) return;
  const billingRef = doc(db, 'empresas', empresaId, 'privado_plataforma', 'billing');
  const movRef = collection(db, 'empresas', empresaId, 'privado_plataforma', 'billing', 'movimientos');

  let cobrado = false;
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(billingRef);
    const cur = snap.exists() ? snap.data() : {};
    const modelo = cur.modeloCobro || 'por_pedido';
    if (modelo !== 'por_pedido') return;

    const yaCobrado = Array.isArray(cur.pedidosCobradosIds) && cur.pedidosCobradosIds.includes(orderId);
    if (yaCobrado) return;

    const valorPedido = Number(cur.valorPorPedido || 900);
    const saldoActual = Number(cur.saldoCop || 0);
    const limiteNeg = Number(cur.limiteCreditoNegativo ?? -9000);
    const nuevoSaldo = saldoActual - valorPedido;
    const bloqueado = nuevoSaldo <= limiteNeg;
    const idsActualizados = [...(Array.isArray(cur.pedidosCobradosIds) ? cur.pedidosCobradosIds : []), orderId].slice(-300);

    tx.set(billingRef, {
      modeloCobro: 'por_pedido',
      saldoCop: nuevoSaldo,
      valorPorPedido: valorPedido,
      limiteCreditoNegativo: limiteNeg,
      bloqueadoPorSaldo: bloqueado,
      pedidosCobradosIds: idsActualizados,
      actualizadoEn: serverTimestamp()
    }, { merge: true });

    cobrado = true;
  });

  if (cobrado) {
    const valorPedido = Number(state.billing?.valorPorPedido || 900);
    await addDoc(movRef, {
      tipo: 'descuento_pedido',
      pedidoId: orderId,
      numeroOrden: numeroOrden || orderId.slice(0, 8).toUpperCase(),
      monto: -valorPedido,
      creadoEn: serverTimestamp()
    });
  }
}

function openRecargarSaldoModal() {
  const saldoActual = Number(state.billing?.saldoCop || 0);
  openModal(`
    <div class="p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <div>
          <h3 class="text-base font-extrabold text-slate-900">Recargar Saldo de Plataforma</h3>
          <p class="text-xs text-slate-500">Saldo actual: <strong class="font-mono text-slate-800">${formatCOP(saldoActual)}</strong></p>
        </div>
        <button data-close-emp-modal class="text-slate-400 text-xl font-bold">&times;</button>
      </div>
      <form id="emp-form-recarga-saldo" class="space-y-3 text-xs">
        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1">Monto a Recargar (COP)</label>
          <input id="rec-monto" type="number" min="1000" step="500" required value="10000" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-sm" />
        </div>
        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1">Referencia / Comprobante (Nequi / Efectivo)</label>
          <input id="rec-ref" type="text" required placeholder="Ej: Nequi #12345 o pago en caja" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        </div>
        <button type="submit" class="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold">Confirmar y Aplicar Recarga</button>
      </form>
    </div>
  `);

  rootEl.querySelector('#emp-form-recarga-saldo').addEventListener('submit', async (e) => {
    e.preventDefault();
    const monto = Math.max(1000, Number(rootEl.querySelector('#rec-monto').value || 0));
    const refTexto = rootEl.querySelector('#rec-ref').value.trim();
    const billingRef = doc(db, 'empresas', empresaId, 'privado_plataforma', 'billing');
    const movRef = collection(db, 'empresas', empresaId, 'privado_plataforma', 'billing', 'movimientos');

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(billingRef);
      const cur = snap.exists() ? snap.data() : {};
      const limiteNeg = Number(cur.limiteCreditoNegativo ?? -9000);
      const nuevoSaldo = Number(cur.saldoCop || 0) + monto;
      tx.set(billingRef, {
        modeloCobro: cur.modeloCobro || 'por_pedido',
        saldoCop: nuevoSaldo,
        valorPorPedido: Number(cur.valorPorPedido || 900),
        limiteCreditoNegativo: limiteNeg,
        bloqueadoPorSaldo: nuevoSaldo <= limiteNeg,
        actualizadoEn: serverTimestamp()
      }, { merge: true });
    });

    await addDoc(movRef, {
      tipo: 'recarga_empresa',
      monto,
      referencia: refTexto,
      creadoEn: serverTimestamp()
    });

    closeModal();
    window.showToast(`Saldo recargado por ${formatCOP(monto)}.`, 'success');
  });
}

function renderShell() {
  const empName = state.empresa?.nombreComercial || 'Centro de Operaciones';
  const brandColor = state.empresa?.colorPrimario || '#2563EB';
  const autoCfg = getAutoConfig();
  const saldoPlat = Number(state.billing?.saldoCop || 0);

  rootEl.innerHTML = `
    <div class="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header class="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-6 py-3.5 shadow-sm">
        <div class="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <div id="emp-header-logo-wrap" class="w-11 h-11 rounded-xl text-white font-extrabold flex items-center justify-center overflow-hidden shadow-sm" style="background-color: ${brandColor}">
              <span id="emp-header-initials">${empName.slice(0, 2).toUpperCase()}</span>
              <img id="emp-header-logo" src="${state.empresa?.logoUrl || ''}" class="${state.empresa?.logoUrl ? '' : 'hidden'} w-full h-full object-cover" alt="Logo" />
            </div>
            <div>
              <div class="flex flex-wrap items-center gap-2">
                <h1 id="emp-header-title" class="text-base sm:text-lg font-extrabold text-slate-900 leading-tight">${empName}</h1>
                <span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">Operación en Vivo</span>
                <button id="emp-quick-toggle-auto" type="button" class="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border transition ${autoCfg.asignacionAutomatica ? 'bg-blue-600 text-white border-blue-600' : 'bg-slate-100 text-slate-600 border-slate-300'}">
                  ${autoCfg.asignacionAutomatica ? '⚡ Auto-Despacho: ON' : '⏸️ Auto-Despacho: OFF'}
                </button>
                <button id="emp-btn-saldo-top" type="button" class="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border transition ${saldoPlat < 0 ? 'bg-rose-50 text-rose-700 border-rose-300' : 'bg-slate-100 text-slate-800 border-slate-300 hover:bg-slate-200'}">
                  Saldo: <span class="font-mono">${formatCOP(saldoPlat)}</span> +
                </button>
              </div>
              <p class="text-xs text-slate-500">Gerencia &bull; Villavicencio, Meta</p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button id="emp-btn-alerts" type="button" class="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold shadow-sm transition">Activar Alertas</button>
            <button id="emp-btn-share-link" type="button" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold shadow-sm transition">Enlace & QR Clientes</button>
            <button id="emp-btn-manual-order" type="button" class="px-3.5 py-2 rounded-xl text-white text-xs font-extrabold shadow-sm transition" style="background-color: ${brandColor}">+ Nuevo Pedido</button>
            <button id="emp-btn-repeat-last" type="button" class="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition">Repetir Último</button>
            <button id="emp-btn-logout" type="button" class="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition">Salir</button>
          </div>
        </div>

        <nav class="max-w-7xl mx-auto flex items-center gap-1.5 overflow-x-auto pt-3 mt-3 border-t border-slate-100">
          ${[
            { id: 'monitor', label: 'Monitor & Cola FIFO' },
            { id: 'cortes', label: 'Cortes, Vales & Liquidación' },
            { id: 'usuarios', label: 'Restaurantes, Domiciliarios & Clientes' },
            { id: 'tarifas', label: 'Tarifas, Automatización & Reglas' },
            { id: 'marca', label: 'Mi Marca & Facturación' }
          ].map((t) => `
            <button data-emp-tab="${t.id}" class="emp-tab-btn whitespace-nowrap px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition ${t.id === state.activeTab ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}">${t.label}</button>
          `).join('')}
        </nav>
      </header>

      <div id="emp-alerts-bar" class="hidden max-w-7xl w-full mx-auto px-4 sm:px-6 pt-4"></div>
      <div id="emp-tab-content" class="max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 flex-1"></div>

      <div id="emp-modal-backdrop" class="hidden fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
        <div id="emp-modal-card" class="bg-white rounded-2xl max-w-2xl w-full shadow-2xl overflow-hidden my-auto"></div>
      </div>
    </div>
  `;
}

function bindEvents() {
  rootEl.querySelector('#emp-btn-saldo-top')?.addEventListener('click', openRecargarSaldoModal);

  rootEl.querySelector('#emp-quick-toggle-auto').addEventListener('click', async () => {
    const current = getAutoConfig();
    const nextVal = !current.asignacionAutomatica;
    await updateDoc(doc(db, 'empresas', empresaId), {
      automatizacion: { ...current, asignacionAutomatica: nextVal }
    });
    window.showToast(nextVal ? 'Asignación automática activada.' : 'Asignación automática pausada.', nextVal ? 'success' : 'warning');
  });

  rootEl.querySelector('#emp-btn-alerts').addEventListener('click', () => {
    registerDeviceFCMToken(currentContext?.user?.uid || null, null, './firebase-messaging-sw.js').then((diag) => {
      console.log('Diagnóstico alertas empresa:', diag);
      if (typeof window.showToast === 'function') {
        window.showToast(diag.reason, diag.ok ? 'success' : 'error');
      }
    });
  });

  rootEl.querySelector('#emp-btn-logout').addEventListener('click', async () => {
    destroyEmpresaPanel();
    await logoutCurrentUser();
    window.AppRouter.showAuth();
  });

  rootEl.querySelector('#emp-btn-share-link').addEventListener('click', openShareAgencyLinkModal);
  rootEl.querySelector('#emp-btn-manual-order').addEventListener('click', () => openManualOrderModal(null));
  rootEl.querySelector('#emp-btn-repeat-last').addEventListener('click', () => {
    const lastOrder = state.pedidos[0];
    if (!lastOrder) {
      window.showToast('Aún no hay pedidos previos para repetir.', 'warning');
      return;
    }
    openManualOrderModal(lastOrder);
  });

  rootEl.querySelectorAll('.emp-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.empTab;
      rootEl.querySelectorAll('.emp-tab-btn').forEach((b) => {
        b.className = b.dataset.empTab === state.activeTab
          ? 'emp-tab-btn whitespace-nowrap px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition bg-slate-900 text-white'
          : 'emp-tab-btn whitespace-nowrap px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition text-slate-600 hover:bg-slate-100';
      });
      renderActiveTab();
    });
  });
}

function startRealtimeListeners() {
  cleanupListeners();

  unsubs.push(onSnapshot(doc(db, 'empresas', empresaId), (snap) => {
    if (!snap.exists()) return;
    const prevInterval = getAutoConfig().reintentoSegundos;
    state.empresa = { id: snap.id, ...snap.data() };
    applyCompanyManifest(state.empresa);
    if (state.empresa.estado === 'suspendida') {
      destroyEmpresaPanel();
      window.AppRouter.showSuspended();
      return;
    }
    updateHeaderBrand();
    if (getAutoConfig().reintentoSegundos !== prevInterval) {
      startAutoDispatchLoop();
    }
    if (state.activeTab === 'tarifas' || state.activeTab === 'marca') renderActiveTab();
  }));

  unsubs.push(onSnapshot(doc(db, 'empresas', empresaId, 'privado_plataforma', 'billing'), (snap) => {
    if (!snap.exists()) return;
    state.billing = { ...state.billing, ...snap.data() };
    const topBtn = rootEl.querySelector('#emp-btn-saldo-top span');
    if (topBtn) topBtn.textContent = formatCOP(Number(state.billing.saldoCop || 0));
    if (state.activeTab === 'marca' || state.activeTab === 'cortes') renderActiveTab();
  }));

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'pedidos'), orderBy('creadoEn', 'desc'), limit(250)),
    (snap) => {
      state.pedidos = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      state.pedidos.forEach((p) => {
        if (p.estado === 'entregado') {
          cobrarPedidoAPlataforma(p.id, p.numeroOrden || '').catch(() => {});
        }
      });
      renderAlertsBar();
      if (state.activeTab === 'monitor' || state.activeTab === 'cortes') renderActiveTab();
    }
  ));

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'domiciliarios'), orderBy('colaTimestamp', 'asc')),
    (snap) => {
      state.domiciliarios = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (['monitor', 'cortes', 'usuarios'].includes(state.activeTab)) renderActiveTab();
    }
  ));

  unsubs.push(onSnapshot(collection(db, 'empresas', empresaId, 'restaurantes'), (snap) => {
    state.restaurantes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (['cortes', 'usuarios'].includes(state.activeTab)) renderActiveTab();
  }));

  unsubs.push(onSnapshot(collection(db, 'empresas', empresaId, 'clientes'), (snap) => {
    state.clientes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (state.activeTab === 'usuarios') renderActiveTab();
  }));

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'prestamos_vales'), orderBy('fecha', 'desc')),
    (snap) => {
      state.vales = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (state.activeTab === 'cortes' || state.activeTab === 'usuarios') renderActiveTab();
    }
  ));

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'liquidaciones'), orderBy('fecha', 'desc'), limit(60)),
    (snap) => {
      state.liquidaciones = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (state.activeTab === 'cortes') renderActiveTab();
    }
  ));
}

function updateHeaderBrand() {
  const titleEl = rootEl.querySelector('#emp-header-title');
  const logoEl = rootEl.querySelector('#emp-header-logo');
  const initEl = rootEl.querySelector('#emp-header-initials');
  const wrapEl = rootEl.querySelector('#emp-header-logo-wrap');
  const autoBtn = rootEl.querySelector('#emp-quick-toggle-auto');
  if (!titleEl || !state.empresa) return;

  titleEl.textContent = state.empresa.nombreComercial;
  wrapEl.style.backgroundColor = state.empresa.colorPrimario || '#2563EB';
  initEl.textContent = (state.empresa.nombreComercial || 'AG').slice(0, 2).toUpperCase();
  const logoSrc = state.empresa.logoUrl || state.empresa.iconoUrl || '';
  if (logoSrc) {
    logoEl.src = logoSrc;
    logoEl.classList.remove('hidden');
    initEl.classList.add('hidden');
  }

  if (autoBtn) {
    const isOn = getAutoConfig().asignacionAutomatica;
    autoBtn.className = `px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border transition ${isOn ? 'bg-blue-600 text-white border-blue-600' : 'bg-slate-100 text-slate-600 border-slate-300'}`;
    autoBtn.textContent = isOn ? '⚡ Auto-Despacho: ON' : '⏸️ Auto-Despacho: OFF';
  }
}

function getOrderAgeMinutes(order) {
  let created = new Date();
  try {
    if (order?.creadoEn?.toDate) created = order.creadoEn.toDate();
    else if (order?.creadoEn) created = new Date(order.creadoEn);
  } catch (_) {
    created = new Date();
  }
  const ts = created instanceof Date && !Number.isNaN(created.getTime()) ? created.getTime() : Date.now();
  return Math.max(0, Math.floor((Date.now() - ts) / 60000));
}

function renderAlertsBar() {
  const bar = rootEl.querySelector('#emp-alerts-bar');
  if (!bar) return;

  const active = state.pedidos.filter((p) => !['entregado', 'cancelado', 'rechazado'].includes(p.estado));
  const unassigned = active.filter((p) => !p.domiciliarioId && ['buscando_domiciliario', 'en_preparacion', 'pendiente_restaurante', 'pendiente_asignacion'].includes(p.estado));
  const delayed = active.filter((p) => getOrderAgeMinutes(p) >= 25);

  if (unassigned.length === 0 && delayed.length === 0) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }

  bar.classList.remove('hidden');
  bar.innerHTML = `
    <div class="bg-amber-50 border border-amber-300 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-3 text-xs sm:text-sm font-bold text-amber-900">
        ${unassigned.length > 0 ? `<span class="px-2.5 py-1 rounded-lg bg-amber-200 text-amber-950">${unassigned.length} pedido(s) sin domiciliario asignado</span>` : ''}
        ${delayed.length > 0 ? `<span class="px-2.5 py-1 rounded-lg bg-rose-600 text-white animate-pulse">${delayed.length} pedido(s) demorados (+25 min)</span>` : ''}
      </div>
      <span class="text-xs font-semibold text-amber-700">Revisa el Monitor en Vivo abajo</span>
    </div>
  `;
}

function renderActiveTab() {
  const container = rootEl.querySelector('#emp-tab-content');
  if (!container) return;

  if (state.activeTab === 'monitor') renderMonitorTab(container);
  else if (state.activeTab === 'cortes') renderCortesTab(container);
  else if (state.activeTab === 'usuarios') renderUsuariosTab(container);
  else if (state.activeTab === 'tarifas') renderTarifasTab(container);
  else if (state.activeTab === 'marca') renderMarcaTab(container);
}

function formatExtrasBadges(extras) {
  if (!extras) return '';
  const tags = [];
  if (Number(extras.paradasAdicionales || 0) > 0) tags.push(`+${extras.paradasAdicionales} parada(s)`);
  if (extras.cargaPesada) tags.push('Carga pesada');
  if (extras.diligenciaEspera) tags.push('Con espera');
  if (tags.length === 0) return '';
  return `<div class="flex flex-wrap gap-1 mt-1">${tags.map((t) => `<span class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold">${t}</span>`).join('')}</div>`;
}

function formatScheduleBadge(driver) {
  const h = driver.horario || {};
  const diasDescanso = Array.isArray(driver.diasDescanso) ? driver.diasDescanso : [];
  const horarioTexto = h.activo === false ? 'Horario libre' : `${h.inicio || '06:00'} - ${h.fin || '23:30'}`;
  const descansoTexto = diasDescanso.length > 0 ? `Descanso: ${diasDescanso.map((d) => DIAS_LABEL[d] || d).join(', ')}` : 'Sin descanso fijo';
  return `${horarioTexto} &bull; ${descansoTexto}`;
}

function renderMonitorTab(container) {
  const activeOrders = state.pedidos.filter((p) => !['entregado', 'cancelado', 'rechazado'].includes(p.estado));
  const unassignedOrders = activeOrders.filter((p) => !p.domiciliarioId);
  const completedToday = state.pedidos.filter((p) => {
    if (p.estado !== 'entregado') return false;
    const d = p.entregadoEn?.toDate ? p.entregadoEn.toDate() : (p.creadoEn?.toDate ? p.creadoEn.toDate() : new Date());
    return d.toDateString() === new Date().toDateString();
  });

  const disponiblesFIFO = getEligibleFIFODrivers(null);
  const noElegiblesConectados = state.domiciliarios
    .filter((d) => d.activo !== false && d.estadoTurno === 'conectado' && !d.pedidoActivoId)
    .map((d) => ({ driver: d, evalRes: evaluateDriverEligibility(d, null) }))
    .filter((x) => !x.evalRes.eligible);
  const enServicio = state.domiciliarios.filter((d) => d.activo !== false && d.estadoTurno === 'en_servicio');
  const enPausa = state.domiciliarios.filter((d) => d.activo !== false && d.estadoTurno === 'en_pausa');

  container.innerHTML = `
    <div class="space-y-6">
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <p class="text-xs font-bold uppercase text-slate-500">Pedidos Activos</p>
          <p class="text-2xl font-extrabold text-slate-900 mt-1">${activeOrders.length}</p>
        </div>
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <p class="text-xs font-bold uppercase text-amber-600">Sin Asignar</p>
          <p class="text-2xl font-extrabold text-amber-600 mt-1">${unassignedOrders.length}</p>
        </div>
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <p class="text-xs font-bold uppercase text-emerald-600">Elegibles en Cola</p>
          <p class="text-2xl font-extrabold text-emerald-600 mt-1">${disponiblesFIFO.length} <span class="text-xs text-slate-400 font-semibold">/ ${enServicio.length} en ruta</span></p>
        </div>
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <p class="text-xs font-bold uppercase text-blue-600">Completados Hoy</p>
          <p class="text-2xl font-extrabold text-blue-600 mt-1">${completedToday.length}</p>
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
          <div class="flex items-center justify-between">
            <div>
              <h2 class="text-base font-extrabold text-slate-900">Cola FIFO en Vivo</h2>
              <p class="text-xs text-slate-500">Filtra por turno, horario, día de descanso y base.</p>
            </div>
            <span class="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-bold">${disponiblesFIFO.length} listos</span>
          </div>

          <div class="space-y-2">
            ${disponiblesFIFO.length === 0 ? '<p class="text-xs text-slate-400 py-3 text-center bg-slate-50 rounded-xl">No hay domiciliarios elegibles en cola ahora.</p>' : disponiblesFIFO.map((dr, idx) => `
              <div class="p-3 rounded-xl border ${idx === 0 ? 'border-emerald-400 bg-emerald-50/50' : 'border-slate-200 bg-slate-50'} flex items-center justify-between gap-2">
                <div>
                  <p class="text-sm font-extrabold text-slate-900">${idx === 0 ? '⭐ #1 ' : `#${idx + 1} `}${dr.nombre}</p>
                  <p class="text-[11px] text-slate-500">${dr.vehiculo || 'Moto'} &bull; Base: <strong class="font-mono text-slate-700">${formatCOP(getDriverBaseSaldo(dr))}</strong></p>
                  <p class="text-[10px] text-slate-400">${formatScheduleBadge(dr)}</p>
                </div>
                <div class="flex items-center gap-1">
                  <button data-fifo-action="top" data-id="${dr.id}" title="Subir al #1" class="px-2 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-bold hover:bg-slate-100">▲</button>
                  <button data-fifo-action="bottom" data-id="${dr.id}" title="Mover al final" class="px-2 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-bold hover:bg-slate-100">▼</button>
                  <button data-fifo-action="out" data-id="${dr.id}" title="Sacar de cola" class="px-2 py-1 rounded-lg bg-rose-50 text-rose-600 border border-rose-200 text-[11px] font-bold hover:bg-rose-100">Sacar</button>
                </div>
              </div>
            `).join('')}
          </div>

          ${noElegiblesConectados.length > 0 ? `
            <div class="pt-3 border-t border-slate-100 space-y-2">
              <p class="text-xs font-bold uppercase text-slate-500">Conectados No Elegibles (${noElegiblesConectados.length})</p>
              ${noElegiblesConectados.map(({ driver: dr, evalRes }) => `
                <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <p class="font-bold text-slate-800">${dr.nombre}</p>
                    <p class="text-[11px] text-amber-700 font-semibold">${evalRes.reason}</p>
                  </div>
                  <button data-edit-schedule-driver="${dr.id}" class="px-2 py-1 rounded-lg bg-white border border-slate-300 text-[11px] font-bold hover:bg-slate-100">Horario / Base</button>
                </div>
              `).join('')}
            </div>
          ` : ''}

          ${enServicio.length > 0 ? `
            <div class="pt-3 border-t border-slate-100 space-y-2">
              <p class="text-xs font-bold uppercase text-blue-600">En Servicio (${enServicio.length})</p>
              ${enServicio.map((dr) => `
                <div class="p-2.5 rounded-xl bg-blue-50/60 border border-blue-200 flex items-center justify-between text-xs">
                  <div>
                    <p class="font-bold text-slate-900">${dr.nombre}</p>
                    <p class="text-slate-500">En ruta con pedido activo</p>
                  </div>
                  <span class="px-2 py-0.5 rounded bg-blue-600 text-white font-bold text-[10px]">EN RUTA</span>
                </div>
              `).join('')}
            </div>
          ` : ''}

          ${enPausa.length > 0 ? `
            <div class="pt-3 border-t border-slate-100 space-y-2">
              <p class="text-xs font-bold uppercase text-amber-600">En Pausa (${enPausa.length})</p>
              ${enPausa.map((dr) => `
                <div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between text-xs">
                  <div>
                    <p class="font-bold text-slate-900">${dr.nombre}</p>
                    <p class="text-amber-800 font-semibold">Motivo: ${dr.motivoPausa || 'Pausa solicitada'}</p>
                  </div>
                  <button data-fifo-action="resume" data-id="${dr.id}" class="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 font-bold text-[11px]">Reactivar</button>
                </div>
              `).join('')}
            </div>
          ` : ''}
        </div>

        <div class="lg:col-span-2 space-y-4">
          <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
            <div class="flex items-center justify-between mb-4">
              <h2 class="text-base font-extrabold text-slate-900">Pedidos en Curso & Sin Asignar</h2>
              <span class="text-xs text-slate-500 font-semibold">${activeOrders.length} activos ahora</span>
            </div>

            <div class="space-y-3">
              ${activeOrders.length === 0 ? '<p class="text-sm text-slate-400 text-center py-8">No hay pedidos activos en este momento.</p>' : activeOrders.map((p) => {
                const ageMin = getOrderAgeMinutes(p);
                const isDelayed = ageMin >= 25;
                const noDriver = !p.domiciliarioId;
                const orderEligible = getEligibleFIFODrivers(p);
                return `
                  <div class="p-4 rounded-2xl border ${isDelayed ? 'border-rose-400 bg-rose-50/40' : noDriver ? 'border-amber-300 bg-amber-50/30' : 'border-slate-200 bg-white'} space-y-3">
                    <div class="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div class="flex items-center gap-2">
                          <span class="font-mono font-extrabold text-sm text-slate-900">#${p.numeroOrden || p.id.slice(0, 6)}</span>
                          <span class="px-2 py-0.5 rounded-md text-[11px] font-bold uppercase bg-slate-900 text-white">${p.tipoServicio || p.tipoModo}</span>
                          <span class="px-2 py-0.5 rounded-md text-[11px] font-bold uppercase ${noDriver ? 'bg-amber-200 text-amber-950' : 'bg-blue-100 text-blue-800'}">${p.estado}</span>
                          ${isDelayed ? `<span class="px-2 py-0.5 rounded-md text-[11px] font-extrabold bg-rose-600 text-white">Demorado ${ageMin} min</span>` : `<span class="text-xs text-slate-400">${ageMin} min</span>`}
                        </div>
                        <p class="text-xs text-slate-600 mt-1.5">
                          <strong>Origen:</strong> ${p.origen?.textoNormalizado || p.restauranteNombre || 'No definido'} &rarr; <strong>Destino:</strong> ${p.destino?.textoNormalizado || ''}
                        </p>
                        <p class="text-xs text-slate-500 mt-0.5">
                          Cliente: <strong>${p.cliente?.telefono || ''}</strong> ${p.domiciliarioNombre ? `&bull; Domiciliario: <strong class="text-emerald-700">${p.domiciliarioNombre}</strong>` : '&bull; <strong class="text-amber-700">Sin domiciliario</strong>'}
                        </p>
                        ${formatExtrasBadges(p.extrasSeleccionados)}
                      </div>
                      <div class="text-right">
                        <p class="text-base font-extrabold text-slate-900 font-mono">${formatCOP(p.totalPagar || 0)}</p>
                        <p class="text-[11px] text-slate-500">Envío: ${formatCOP(p.valorEnvio || 0)}</p>
                      </div>
                    </div>

                    <div class="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                      ${noDriver && orderEligible.length > 0 ? `
                        <button data-order-action="assign-fifo" data-id="${p.id}" class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold transition">
                          Asignar a #1 (${orderEligible[0].nombre})
                        </button>
                      ` : ''}
                      <button data-order-action="reassign" data-id="${p.id}" class="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition">
                        ${noDriver ? 'Elegir Domiciliario' : 'Reasignar Pedido'}
                      </button>
                      <button data-order-action="live" data-id="${p.id}" class="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-extrabold text-[11px]">GPS / Chat</button><button data-order-action="invoice" data-id="${p.id}" class="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold transition">
                        Ver Factura
                      </button>
                      <button data-order-action="cancel" data-id="${p.id}" class="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition ml-auto">
                        Cancelar Pedido
                      </button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>

          <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
            <h3 class="text-sm font-extrabold text-slate-900 mb-3">Últimos Pedidos Entregados</h3>
            <div class="space-y-2 max-h-60 overflow-y-auto">
              ${state.pedidos.filter((p) => p.estado === 'entregado').slice(0, 10).map((p) => `
                <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
                  <div>
                    <span class="font-mono font-bold">#${p.numeroOrden || p.id.slice(0, 6)}</span>
                    <span class="text-slate-600 ml-2">${p.destino?.textoNormalizado || ''}</span>
                    <span class="text-slate-400 ml-2">(${p.domiciliarioNombre || 'Sin asignar'})</span>
                  </div>
                  <div class="flex items-center gap-3">
                    <span class="font-mono font-bold text-emerald-700">${formatCOP(p.totalPagar || 0)}</span>
                    <button data-order-action="invoice" data-id="${p.id}" class="px-2.5 py-1 rounded-lg bg-white border border-slate-300 font-bold hover:bg-slate-100">Factura</button>
                  </div>
                </div>
              `).join('') || '<p class="text-xs text-slate-400">Sin entregas recientes.</p>'}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-fifo-action]').forEach((btn) => {
    btn.addEventListener('click', () => handleFifoAction(btn.dataset.fifoAction, btn.dataset.id));
  });
  container.querySelectorAll('[data-edit-schedule-driver]').forEach((btn) => {
    btn.addEventListener('click', () => openDriverScheduleBaseModal(btn.dataset.editScheduleDriver));
  });
  container.querySelectorAll('[data-order-action]').forEach((btn) => {
    btn.addEventListener('click', () => handleOrderAction(btn.dataset.orderAction, btn.dataset.id));
  });
}

async function handleFifoAction(action, driverId) {
  const ref = doc(db, 'empresas', empresaId, 'domiciliarios', driverId);
  if (action === 'top') {
    const minTs = state.domiciliarios.reduce((min, d) => Math.min(min, Number(d.colaTimestamp || Date.now())), Date.now());
    await updateDoc(ref, { colaTimestamp: minTs - 1000 });
    window.showToast('Domiciliario movido al #1 de la cola.', 'success');
  } else if (action === 'bottom') {
    await updateDoc(ref, { colaTimestamp: Date.now() });
    window.showToast('Domiciliario movido al final de la cola.', 'info');
  } else if (action === 'out') {
    await updateDoc(ref, { estadoTurno: 'desconectado', motivoPausa: 'Sacado de cola por gerencia' });
    window.showToast('Domiciliario sacado de la cola.', 'warning');
  } else if (action === 'resume') {
    await updateDoc(ref, { estadoTurno: 'conectado', motivoPausa: '', colaTimestamp: Date.now() });
    window.showToast('Domiciliario reactivado al final de la cola.', 'success');
  }
}

async function assignOrderToDriver(order, driver, opts = {}) {
  const orderRef = doc(db, 'empresas', empresaId, 'pedidos', order.id);
  const newDriverRef = doc(db, 'empresas', empresaId, 'domiciliarios', driver.id);
  const prevDriverId = order.domiciliarioId && order.domiciliarioId !== driver.id ? order.domiciliarioId : null;
  const prevDriverRef = prevDriverId ? doc(db, 'empresas', empresaId, 'domiciliarios', prevDriverId) : null;
  const finanzasRef = doc(db, 'empresas', empresaId, 'finanzas_privadas', order.id);

  const pct = Number(driver.porcentajeComision || state.empresa?.porcentajeDomiciliarioDefault || 75);
  const valorEnvio = Number(order.valorEnvio || 0);
  const gananciaDomiciliario = Math.round((valorEnvio * pct) / 100);
  const comisionEmpresaValor = valorEnvio - gananciaDomiciliario;

  return runTransaction(db, async (tx) => {
    const freshOrderSnap = await tx.get(orderRef);
    if (!freshOrderSnap.exists()) return false;
    const freshOrder = freshOrderSnap.data();

    if (['entregado', 'cancelado', 'rechazado'].includes(freshOrder.estado)) return false;
    if (opts.automatic && freshOrder.domiciliarioId) return false;

    const freshDriverSnap = await tx.get(newDriverRef);
    if (!freshDriverSnap.exists()) return false;
    const freshDriver = { id: freshDriverSnap.id, ...freshDriverSnap.data() };

    if (opts.automatic && !evaluateDriverEligibility(freshDriver, { ...freshOrder, id: order.id }).eligible) {
      return false;
    }

    if (prevDriverRef) {
      tx.update(prevDriverRef, {
        estadoTurno: 'conectado',
        pedidoActivoId: null,
        colaTimestamp: Date.now()
      });
    }

    tx.update(orderRef, {
      domiciliarioId: freshDriver.id,
      domiciliarioNombre: freshDriver.nombre,
      porcentajeDomiciliario: pct,
      gananciaDomiciliario,
      asignacionAutomatica: Boolean(opts.automatic),
      estado: ['buscando_domiciliario', 'pendiente_restaurante', 'pendiente_asignacion'].includes(freshOrder.estado)
        ? 'asignado'
        : freshOrder.estado
    });

    tx.set(finanzasRef, {
      pedidoId: order.id,
      comisionEmpresaPorcentaje: 100 - pct,
      comisionEmpresaValor,
      totalServicio: valorEnvio,
      fecha: serverTimestamp()
    }, { merge: true });

    tx.update(newDriverRef, {
      estadoTurno: 'en_servicio',
      pedidoActivoId: order.id
    });

    return true;
  });
}

async function handleOrderAction(action, orderId) {
  const order = state.pedidos.find((p) => p.id === orderId);
  if (!order) return;

  if (action === 'assign-fifo') {
    const eligible = getEligibleFIFODrivers(order);
    const first = eligible[0];
    if (!first) {
      window.showToast('No hay domiciliarios elegibles (turno, horario, descanso o base) disponibles.', 'warning');
      return;
    }
    const ok = await assignOrderToDriver(order, first, { automatic: false });
    if (ok) window.showToast(`Pedido asignado a ${first.nombre}.`, 'success');
  } else if (action === 'reassign') {
    openReassignModal(order);
  } else if (action === 'cancel') {
    if (!confirm(`¿Seguro que deseas cancelar el pedido #${order.numeroOrden || order.id.slice(0, 6)}?`)) return;
    await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', order.id), { estado: 'cancelado' });
    if (order.domiciliarioId) {
      await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', order.domiciliarioId), {
        estadoTurno: 'conectado',
        pedidoActivoId: null,
        colaTimestamp: Date.now()
      });
    }
    window.showToast('Pedido cancelado.', 'warning');
  } else if (action === 'live') {
    openOrderLiveMonitorModal(order);
  } else if (action === 'invoice') {
    showBrandInvoiceModal(order, state.empresa, 'empresa');
  }
}

function getPeriodStartDate(periodo) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
  if (periodo === 'semana') {
    const day = start.getDay() || 7;
    start.setDate(start.getDate() - (day - 1));
  } else if (periodo === 'quincena') {
    start.setDate(now.getDate() <= 15 ? 1 : 16);
  } else if (periodo === 'mes') {
    start.setDate(1);
  }
  return start;
}

function renderCortesTab(container) {
  const startDate = getPeriodStartDate(state.cortePeriodo);
  const deliveredInPeriod = state.pedidos.filter((p) => {
    if (p.estado !== 'entregado') return false;
    const d = p.entregadoEn?.toDate ? p.entregadoEn.toDate() : (p.creadoEn?.toDate ? p.creadoEn.toDate() : new Date());
    return d >= startDate;
  });

  const driverStats = state.domiciliarios.map((dr) => {
    const orders = deliveredInPeriod.filter((p) => p.domiciliarioId === dr.id);
    const totalServicios = orders.reduce((sum, o) => sum + Number(o.valorEnvio || 0), 0);
    const pct = Number(dr.porcentajeComision || state.empresa?.porcentajeDomiciliarioDefault || 75);
    const ganadoDomiciliario = orders.reduce((sum, o) => sum + Number(o.gananciaDomiciliario || Math.round((Number(o.valorEnvio || 0) * pct) / 100)), 0);
    const comisionAgencia = totalServicios - ganadoDomiciliario;

    const pendingVales = state.vales.filter((v) => v.domiciliarioId === dr.id && !v.liquidado);
    const prestamosADom = pendingVales.filter((v) => v.tipo === 'prestamo_a_domiciliario').reduce((s, v) => s + Number(v.monto || 0), 0);
    const adelantosDeDom = pendingVales.filter((v) => v.tipo === 'adelanto_de_domiciliario').reduce((s, v) => s + Number(v.monto || 0), 0);
    const netoPagarADom = ganadoDomiciliario - prestamosADom + adelantosDeDom;
    const baseDisp = getDriverBaseSaldo(dr);

    return { driver: dr, orders, pct, totalServicios, ganadoDomiciliario, comisionAgencia, prestamosADom, adelantosDeDom, netoPagarADom, pendingVales, baseDisp };
  });

  container.innerHTML = `
    <div class="space-y-6">
      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-xs font-bold uppercase text-slate-500 mr-1">Periodo de Corte:</span>
          ${[
            { id: 'dia', label: 'Día (Hoy)' },
            { id: 'semana', label: 'Semana' },
            { id: 'quincena', label: 'Quincena' },
            { id: 'mes', label: 'Mes' }
          ].map((p) => `
            <button data-corte-period="${p.id}" class="px-3.5 py-2 rounded-xl text-xs font-extrabold transition ${state.cortePeriodo === p.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}">${p.label}</button>
          `).join('')}
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <select id="emp-corte-driver-select" class="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-800">
            <option value="todos" ${state.corteDriverId === 'todos' ? 'selected' : ''}>Todos los domiciliarios</option>
            ${state.domiciliarios.map((d) => `<option value="${d.id}" ${state.corteDriverId === d.id ? 'selected' : ''}>${d.nombre}</option>`).join('')}
          </select>
          <button id="emp-btn-new-vale" type="button" class="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold transition">+ Registrar Préstamo / Vale</button>
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        ${driverStats.filter((s) => state.corteDriverId === 'todos' || s.driver.id === state.corteDriverId).map((s) => `
          <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
            <div class="flex items-start justify-between">
              <div>
                <h3 class="text-base font-extrabold text-slate-900">${s.driver.nombre}</h3>
                <p class="text-xs text-slate-500">Comisión: <strong>${s.pct}%</strong> &bull; Base disponible: <strong class="font-mono text-slate-800">${formatCOP(s.baseDisp)}</strong></p>
              </div>
              <button data-liquidar-driver="${s.driver.id}" class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold transition">Liquidar / Cerrar Turno</button>
            </div>

            <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <div class="bg-slate-50 rounded-xl p-2.5 border border-slate-100">
                <p class="text-[11px] text-slate-500">Completados</p>
                <p class="text-base font-extrabold text-slate-900">${s.orders.length}</p>
              </div>
              <div class="bg-slate-50 rounded-xl p-2.5 border border-slate-100">
                <p class="text-[11px] text-slate-500">Servicios</p>
                <p class="text-sm font-extrabold font-mono text-slate-900">${formatCOP(s.totalServicios)}</p>
              </div>
              <div class="bg-emerald-50 rounded-xl p-2.5 border border-emerald-100">
                <p class="text-[11px] text-emerald-700">Ganó Domic.</p>
                <p class="text-sm font-extrabold font-mono text-emerald-700">${formatCOP(s.ganadoDomiciliario)}</p>
              </div>
              <div class="bg-blue-50 rounded-xl p-2.5 border border-blue-100">
                <p class="text-[11px] text-blue-700">Margen Agencia</p>
                <p class="text-sm font-extrabold font-mono text-blue-700">${formatCOP(s.comisionAgencia)}</p>
              </div>
            </div>

            <div class="bg-slate-900 text-white rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <p class="text-slate-400">Préstamos: <span class="text-rose-400 font-mono">-${formatCOP(s.prestamosADom)}</span> &bull; Adelantos a Gerencia: <span class="text-emerald-400 font-mono">+${formatCOP(s.adelantosDeDom)}</span></p>
                <p class="text-[11px] text-slate-400 mt-0.5">Transferencias recibidas directamente por Gerencia</p>
              </div>
              <div class="text-right">
                <p class="text-[10px] uppercase text-slate-400">Neto Final a Pagar</p>
                <p class="text-lg font-extrabold font-mono text-emerald-400">${formatCOP(s.netoPagarADom)}</p>
              </div>
            </div>

            <details class="bg-slate-50 rounded-xl border border-slate-200 p-3">
              <summary class="text-xs font-bold text-slate-700 cursor-pointer">Ver Extracto Detallado (${s.orders.length} pedidos)</summary>
              <div class="mt-2 space-y-1.5 max-h-48 overflow-y-auto">
                ${s.orders.length === 0 ? '<p class="text-xs text-slate-400">Sin pedidos completados en este periodo.</p>' : s.orders.map((o) => `
                  <div class="flex items-center justify-between text-[11px] bg-white p-2 rounded-lg border border-slate-100">
                    <span><strong>#${o.numeroOrden || o.id.slice(0, 5)}</strong> ${o.destino?.textoNormalizado || ''}</span>
                    <span class="font-mono font-bold text-slate-800">${formatCOP(o.valorEnvio || 0)}</span>
                  </div>
                `).join('')}
              </div>
            </details>
          </div>
        `).join('')}
      </div>

      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
        <div>
          <h2 class="text-base font-extrabold text-slate-900">Liquidación Nocturna de Restaurantes</h2>
          <p class="text-xs text-slate-500">Liquida el saldo pendiente de la noche (deja el saldo en $0 y guarda historial).</p>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          ${state.restaurantes.map((r) => `
            <div class="p-4 rounded-xl border border-slate-200 bg-slate-50 flex flex-col justify-between gap-3">
              <div>
                <h4 class="font-extrabold text-sm text-slate-900">${r.nombre}</h4>
                <p class="text-xs text-slate-500 mt-0.5">Vendido hoy: <strong class="font-mono">${formatCOP(r.totalVendidoHoy || 0)}</strong></p>
                <p class="text-xs text-slate-500">Saldo pendiente noche: <strong class="font-mono text-blue-700">${formatCOP(r.saldoPendienteNoche || 0)}</strong></p>
              </div>
              <button data-liquidar-rest="${r.id}" ${(Number(r.saldoPendienteNoche || 0) <= 0) ? 'disabled' : ''} class="w-full py-2 rounded-xl text-xs font-extrabold transition ${Number(r.saldoPendienteNoche || 0) > 0 ? 'bg-slate-900 hover:bg-slate-800 text-white' : 'bg-slate-200 text-slate-400 cursor-not-allowed'}">
                ${Number(r.saldoPendienteNoche || 0) > 0 ? `Liquidar ${formatCOP(r.saldoPendienteNoche)}` : 'Saldo en $0'}
              </button>
            </div>
          `).join('') || '<p class="text-xs text-slate-400">Sin restaurantes registrados.</p>'}
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <h3 class="text-sm font-extrabold text-slate-900 mb-3">Préstamos y Vales Recientes</h3>
          <div class="space-y-2 max-h-60 overflow-y-auto">
            ${state.vales.map((v) => `
              <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
                <div>
                  <p class="font-bold text-slate-900">${v.domiciliarioNombre} &bull; <span class="${v.tipo === 'prestamo_a_domiciliario' ? 'text-rose-600' : 'text-emerald-600'}">${v.tipo === 'prestamo_a_domiciliario' ? 'Préstamo a Domiciliario' : 'Adelanto a Gerencia'}</span></p>
                  <p class="text-slate-500">${v.motivo || ''}${v.afectaBase ? ' &bull; Afecta base' : ''}</p>
                </div>
                <div class="text-right">
                  <p class="font-mono font-extrabold">${formatCOP(v.monto)}</p>
                  <span class="text-[10px] font-bold ${v.liquidado ? 'text-emerald-600' : 'text-amber-600'}">${v.liquidado ? 'Liquidado' : 'Pendiente'}</span>
                </div>
              </div>
            `).join('') || '<p class="text-xs text-slate-400">Sin vales registrados.</p>'}
          </div>
        </div>

        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <h3 class="text-sm font-extrabold text-slate-900 mb-3">Historial de Liquidaciones</h3>
          <div class="space-y-2 max-h-60 overflow-y-auto">
            ${state.liquidaciones.map((l) => `
              <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
                <div>
                  <p class="font-bold text-slate-900">${l.objetivoNombre} <span class="uppercase text-[10px] px-1.5 py-0.5 rounded bg-slate-200">${l.tipo}</span></p>
                  <p class="text-slate-500">Periodo: ${l.periodo} &bull; Pedidos: ${l.pedidosCount || 0}</p>
                </div>
                <p class="font-mono font-extrabold text-emerald-700">${formatCOP(l.netoFinal || 0)}</p>
              </div>
            `).join('') || '<p class="text-xs text-slate-400">Sin liquidaciones registradas.</p>'}
          </div>
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-corte-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.cortePeriodo = btn.dataset.cortePeriod;
      renderCortesTab(container);
    });
  });

  container.querySelector('#emp-corte-driver-select').addEventListener('change', (e) => {
    state.corteDriverId = e.target.value;
    renderCortesTab(container);
  });

  container.querySelector('#emp-btn-new-vale').addEventListener('click', openNewValeModal);

  container.querySelectorAll('[data-liquidar-driver]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const stat = driverStats.find((s) => s.driver.id === btn.dataset.liquidarDriver);
      if (!stat) return;
      if (!confirm(`¿Liquidar corte (${state.cortePeriodo}) de ${stat.driver.nombre} por ${formatCOP(stat.netoPagarADom)} y cruzar sus vales pendientes?`)) return;

      const liqRef = await addDoc(collection(db, 'empresas', empresaId, 'liquidaciones'), {
        tipo: 'domiciliario',
        objetivoId: stat.driver.id,
        objetivoNombre: stat.driver.nombre,
        periodo: state.cortePeriodo,
        pedidosCount: stat.orders.length,
        totalServicios: stat.totalServicios,
        montoComisionDomiciliario: stat.ganadoDomiciliario,
        cruceVales: stat.adelantosDeDom - stat.prestamosADom,
        netoFinal: stat.netoPagarADom,
        fecha: serverTimestamp(),
        creadoPor: currentContext.user.uid
      });

      for (const v of stat.pendingVales) {
        await updateDoc(doc(db, 'empresas', empresaId, 'prestamos_vales', v.id), {
          liquidado: true,
          corteId: liqRef.id
        });
      }
      window.showToast(`Liquidación registrada para ${stat.driver.nombre}.`, 'success');
    });
  });

  container.querySelectorAll('[data-liquidar-rest]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rest = state.restaurantes.find((r) => r.id === btn.dataset.liquidarRest);
      if (!rest) return;
      const monto = Number(rest.saldoPendienteNoche || 0);
      if (!confirm(`¿Liquidar saldo nocturno de ${rest.nombre} (${formatCOP(monto)}) y dejar su saldo en $0?`)) return;

      await addDoc(collection(db, 'empresas', empresaId, 'liquidaciones'), {
        tipo: 'restaurante',
        objetivoId: rest.id,
        objetivoNombre: rest.nombre,
        periodo: 'nocturna',
        pedidosCount: 0,
        totalServicios: Number(rest.totalVendidoHoy || 0),
        netoFinal: monto,
        fecha: serverTimestamp(),
        creadoPor: currentContext.user.uid
      });

      await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', rest.id), {
        saldoPendienteNoche: 0,
        totalVendidoHoy: 0
      });
      window.showToast(`Restaurante ${rest.nombre} liquidado. Saldo en $0.`, 'success');
    });
  });
}

function renderUsuariosTab(container) {
  container.innerHTML = `
    <div class="space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
        <div>
          <h2 class="text-base font-extrabold text-slate-900">Equipo, Aliados y Clientes</h2>
          <p class="text-xs text-slate-500">Configura horarios, días de descanso y base operativa por domiciliario.</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button id="emp-btn-new-rest" class="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold transition">+ Nuevo Restaurante</button>
          <button id="emp-btn-new-driver" class="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold transition">+ Nuevo Domiciliario</button>
        </div>
      </div>

      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
        <h3 class="text-sm font-extrabold text-slate-900">Domiciliarios (${state.domiciliarios.length})</h3>
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          ${state.domiciliarios.map((d) => {
            const elig = evaluateDriverEligibility(d, null);
            return `
              <div class="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2.5">
                <div class="flex items-start justify-between gap-2">
                  <div>
                    <p class="font-extrabold text-sm text-slate-900">${d.nombre}</p>
                    <p class="text-xs text-slate-500">${d.telefono} &bull; ${d.vehiculo || 'Moto'} (${d.placa || 'N/A'})</p>
                    <p class="text-xs font-bold text-blue-700 mt-1">Comisión: ${d.porcentajeComision || state.empresa?.porcentajeDomiciliarioDefault || 75}% &bull; Base: <span class="font-mono">${formatCOP(getDriverBaseSaldo(d))}</span></p>
                    <p class="text-[11px] text-slate-500 mt-0.5">${formatScheduleBadge(d)}</p>
                  </div>
                  <div class="text-right space-y-1">
                    <span class="block px-2 py-0.5 rounded text-[10px] font-bold uppercase ${d.activo !== false ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">
                      ${d.activo !== false ? 'Activo' : 'Inactivo'}
                    </span>
                    <span class="block px-2 py-0.5 rounded text-[10px] font-bold ${elig.eligible ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-800'}">
                      ${elig.reason}
                    </span>
                  </div>
                </div>
                <div class="flex flex-wrap gap-1.5 pt-2 border-t border-slate-200/70">
                  <button data-edit-schedule-driver="${d.id}" class="flex-1 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-500">Horario / Base</button>
                  <button data-toggle-user="domiciliario" data-id="${d.id}" class="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold hover:bg-slate-100">${d.activo !== false ? 'Desactivar' : 'Activar'}</button>
                  <button data-wa-share-driver="${d.id}" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-500">WA</button>
                </div>
              </div>
            `;
          }).join('') || '<p class="text-xs text-slate-400">Sin domiciliarios aún.</p>'}
        </div>
      </div>

      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
        <h3 class="text-sm font-extrabold text-slate-900">Restaurantes Aliados (${state.restaurantes.length})</h3>
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          ${state.restaurantes.map((r) => `
            <div class="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
              <div class="flex items-start justify-between">
                <div>
                  <p class="font-extrabold text-sm text-slate-900">${r.nombre}</p>
                  <p class="text-xs text-slate-500">${r.categoria || 'Comidas'} &bull; ${r.telefono || ''}</p>
                  <p class="text-[11px] text-slate-500 truncate max-w-[210px]">${r.direccion || ''}</p>
                </div>
                <span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase ${r.activo !== false ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">
                  ${r.activo !== false ? 'Activo' : 'Inactivo'}
                </span>
              </div>
              <div class="flex gap-2 pt-2">
                <button data-toggle-user="restaurante" data-id="${r.id}" class="flex-1 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold hover:bg-slate-100">${r.activo !== false ? 'Desactivar' : 'Activar'}</button>
                <button data-wa-share-rest="${r.id}" class="flex-1 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-500">WhatsApp Acceso</button>
              </div>
            </div>
          `).join('') || '<p class="text-xs text-slate-400">Sin restaurantes aún.</p>'}
        </div>
      </div>

      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
        <h3 class="text-sm font-extrabold text-slate-900">Clientes por Teléfono (${state.clientes.length})</h3>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-50 text-slate-500 uppercase">
              <tr>
                <th class="p-2.5">Teléfono</th>
                <th class="p-2.5">Nombre</th>
                <th class="p-2.5">Recorridos Sugeridos Guardados</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${state.clientes.map((c) => `
                <tr>
                  <td class="p-2.5 font-mono font-bold text-slate-900">${c.telefono}</td>
                  <td class="p-2.5">${c.nombre || 'Cliente'}</td>
                  <td class="p-2.5 text-slate-500">${(c.historialRecorridos || []).length} recorrido(s)</td>
                </tr>
              `).join('') || '<tr><td colspan="3" class="p-4 text-center text-slate-400">Los clientes aparecerán aquí automáticamente al ingresar con su teléfono.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  container.querySelector('#emp-btn-new-rest').addEventListener('click', openNewRestauranteModal);
  container.querySelector('#emp-btn-new-driver').addEventListener('click', openNewDriverModal);

  container.querySelectorAll('[data-edit-schedule-driver]').forEach((btn) => {
    btn.addEventListener('click', () => openDriverScheduleBaseModal(btn.dataset.editScheduleDriver));
  });

  container.querySelectorAll('[data-toggle-user]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const kind = btn.dataset.toggleUser;
      const id = btn.dataset.id;
      if (kind === 'domiciliario') {
        const d = state.domiciliarios.find((x) => x.id === id);
        const next = d.activo === false;
        await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', id), { activo: next });
        await updateDoc(doc(db, 'usuarios', d.uid || id), { activo: next });
      } else {
        const r = state.restaurantes.find((x) => x.id === id);
        const next = r.activo === false;
        await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', id), { activo: next });
        if (r.uid) await updateDoc(doc(db, 'usuarios', r.uid), { activo: next });
      }
      window.showToast('Estado de usuario actualizado.', 'success');
    });
  });

  container.querySelectorAll('[data-wa-share-driver]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const d = state.domiciliarios.find((x) => x.id === btn.dataset.waShareDriver);
      shareAccessWhatsApp(d.telefono, d.nombre, d.correo || '', state.lastCreatedUserShare?.[d.id]);
    });
  });

  container.querySelectorAll('[data-wa-share-rest]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const r = state.restaurantes.find((x) => x.id === btn.dataset.waShareRest);
      shareAccessWhatsApp(r.telefono, r.nombre, r.correo || '', state.lastCreatedUserShare?.[r.id]);
    });
  });
}

function shareAccessWhatsApp(phone, name, email, pass = '') {
  const cleanPhone = String(phone || '').replace(/\D/g, '');
  const baseUrl = `${window.location.origin}${window.location.pathname}`;
  const msg = [
    `Hola ${name}, aquí tienes tu acceso a ${state.empresa?.nombreComercial || 'nuestra plataforma'}:`,
    `Enlace: ${baseUrl}`,
    email ? `Correo: ${email}` : '',
    pass ? `Contraseña: ${pass}` : ''
  ].filter(Boolean).join('\n');
  window.open(`https://wa.me/57${cleanPhone}?text=${encodeURIComponent(msg)}`, '_blank');
}

function renderTarifasTab(container) {
  const tariffs = state.empresa?.tarifas || DEFAULT_TARIFF_CONFIG;
  const sectores = Array.isArray(tariffs.sectoresEspeciales) ? tariffs.sectoresEspeciales : [];
  const pctDom = Number(state.empresa?.porcentajeDomiciliarioDefault ?? 75);
  const autoCfg = getAutoConfig();

  container.innerHTML = `
    <div class="space-y-6">
      <form id="emp-form-automatizacion" class="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 class="text-base font-extrabold text-slate-900">Automatización Operativa (Despacho, Horario, Descanso & Base)</h2>
            <p class="text-xs text-slate-500">Automatiza la asignación FIFO y controla disponibilidad sin intervención manual.</p>
          </div>
          <span class="px-3 py-1 rounded-full text-xs font-extrabold ${autoCfg.asignacionAutomatica ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}">
            ${autoCfg.asignacionAutomatica ? 'Motor Automático Activo' : 'Motor Pausado'}
          </span>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <label class="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <p class="font-extrabold text-slate-900">Asignación automática por cola FIFO</p>
              <p class="text-slate-500">Asigna automáticamente pedidos sin domiciliario al #1 elegible.</p>
            </div>
            <input id="auto-enabled" type="checkbox" ${autoCfg.asignacionAutomatica ? 'checked' : ''} class="w-4 h-4" />
          </label>

          <label class="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <p class="font-extrabold text-slate-900">Respetar horario y días de descanso</p>
              <p class="text-slate-500">Omite domiciliarios en día de descanso o fuera de su franja.</p>
            </div>
            <input id="auto-horario" type="checkbox" ${autoCfg.respetarHorarioYDescanso ? 'checked' : ''} class="w-4 h-4" />
          </label>

          <label class="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <p class="font-extrabold text-slate-900">Exigir base mínima operativa</p>
              <p class="text-slate-500">Solo asigna si el domiciliario tiene base suficiente para vueltas/compras.</p>
            </div>
            <input id="auto-base-req" type="checkbox" ${autoCfg.exigirBaseMinima ? 'checked' : ''} class="w-4 h-4" />
          </label>

          <label class="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <p class="font-extrabold text-slate-900">Descontar préstamos marcados de la base</p>
              <p class="text-slate-500">Reduce la base disponible si el vale afecta base.</p>
            </div>
            <input id="auto-base-vales" type="checkbox" ${autoCfg.descontarBaseEnPrestamos ? 'checked' : ''} class="w-4 h-4" />
          </label>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Base Mínima Requerida por Defecto (COP)</label>
            <input id="auto-base-monto" type="number" min="0" step="1000" value="${autoCfg.baseMinimaRequerida}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
          </div>
          <div>
            <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Intervalo de Reintento Auto-Despacho (seg)</label>
            <input id="auto-intervalo" type="number" min="5" max="120" value="${autoCfg.reintentoSegundos}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
          </div>
        </div>

        <button type="submit" class="px-5 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold transition">
          Guardar Reglas de Automatización
        </button>
      </form>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form id="emp-form-tarifas" class="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-5">
          <div>
            <h2 class="text-base font-extrabold text-slate-900">Motor de Tarifas, Recargos & Comisiones</h2>
            <p class="text-xs text-slate-500">Configuración interna de tu agencia (nunca visible para el cliente).</p>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Tarifa Mínima Base (COP)</label>
              <input id="tar-base" type="number" required value="${tariffs.baseMinima ?? 8000}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
            </div>
            <div>
              <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Km incluidos en mínima</label>
              <input id="tar-km-base" type="number" step="0.5" required value="${tariffs.kmBaseIncluidos ?? 2}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
            </div>
            <div>
              <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Valor Km Adicional (COP)</label>
              <input id="tar-km-adic" type="number" required value="${tariffs.kmAdicional ?? 2050}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
            </div>
            <div>
              <label class="block text-xs font-bold uppercase text-slate-500 mb-1">% Domiciliario (Agencia = ${100 - pctDom}%)</label>
              <input id="tar-pct-dom" type="number" min="1" max="99" required value="${pctDom}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
            </div>
          </div>

          <div class="pt-4 border-t border-slate-100 space-y-3">
            <h3 class="text-xs font-extrabold uppercase tracking-wider text-blue-700">Recargos Adicionales Configurables</h3>
            <div class="grid grid-cols-1 gap-3">
              <div>
                <label class="block text-xs font-bold text-slate-700 mb-1">Valor por parada adicional (multi-parada) (COP)</label>
                <input id="tar-extra-parada" type="number" min="0" step="500" required value="${tariffs.valorParadaAdicional ?? 3000}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
              </div>
              <div>
                <label class="block text-xs font-bold text-slate-700 mb-1">Recargo por carga pesada / cajas / bultos grandes (COP)</label>
                <input id="tar-extra-peso" type="number" min="0" step="500" required value="${tariffs.recargoCargaPesada ?? 4000}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
              </div>
              <div>
                <label class="block text-xs font-bold text-slate-700 mb-1">Recargo por diligencia / compra con espera (COP)</label>
                <input id="tar-extra-espera" type="number" min="0" step="500" required value="${tariffs.recargoDiligenciaEspera ?? 4000}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
              </div>
            </div>
          </div>

          <button type="submit" class="w-full sm:w-auto px-5 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold transition">
            Guardar Tarifas, Recargos y Comisiones
          </button>
        </form>

        <div class="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4 self-start">
          <div class="flex items-center justify-between">
            <div>
              <h2 class="text-base font-extrabold text-slate-900">Sectores Especiales de Villavicencio</h2>
              <p class="text-xs text-slate-500">Cobra el mayor entre tarifa del sector y distancia.</p>
            </div>
            <button id="emp-btn-add-sector" class="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold">+ Nuevo Sector</button>
          </div>

          <div class="space-y-2.5 max-h-96 overflow-y-auto">
            ${sectores.map((sec, idx) => `
              <div class="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-2">
                <div>
                  <p class="font-extrabold text-sm text-slate-900">${sec.nombre}</p>
                  <p class="text-xs text-slate-500">Fija: <strong class="font-mono">${formatCOP(sec.tarifaFija)}</strong> &bull; Incluye <strong>${sec.kmIncluidos} km</strong></p>
                </div>
                <div class="flex items-center gap-1.5">
                  <button data-dup-sector="${idx}" class="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-bold hover:bg-slate-100">Duplicar</button>
                  <button data-del-sector="${idx}" class="px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-600 border border-rose-200 text-xs font-bold hover:bg-rose-100">Eliminar</button>
                </div>
              </div>
            `).join('') || '<p class="text-xs text-slate-400">No hay sectores especiales configurados.</p>'}
          </div>
        </div>
      </div>
    </div>
  `;

  container.querySelector('#emp-form-automatizacion').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nextAuto = {
      asignacionAutomatica: container.querySelector('#auto-enabled').checked,
      respetarHorarioYDescanso: container.querySelector('#auto-horario').checked,
      exigirBaseMinima: container.querySelector('#auto-base-req').checked,
      descontarBaseEnPrestamos: container.querySelector('#auto-base-vales').checked,
      baseMinimaRequerida: Math.max(0, Number(container.querySelector('#auto-base-monto').value || 0)),
      reintentoSegundos: Math.min(120, Math.max(5, Number(container.querySelector('#auto-intervalo').value || 15)))
    };

    await updateDoc(doc(db, 'empresas', empresaId), {
      automatizacion: nextAuto,
      baseMinimaDomiciliario: nextAuto.baseMinimaRequerida
    });
    startAutoDispatchLoop();
    window.showToast('Reglas de automatización guardadas.', 'success');
  });

  container.querySelector('#emp-form-tarifas').addEventListener('submit', async (e) => {
    e.preventDefault();
    const updatedTariffs = {
      ...tariffs,
      baseMinima: Number(container.querySelector('#tar-base').value),
      kmBaseIncluidos: Number(container.querySelector('#tar-km-base').value),
      kmAdicional: Number(container.querySelector('#tar-km-adic').value),
      valorParadaAdicional: Number(container.querySelector('#tar-extra-parada').value),
      recargoCargaPesada: Number(container.querySelector('#tar-extra-peso').value),
      recargoDiligenciaEspera: Number(container.querySelector('#tar-extra-espera').value)
    };
    const newPct = Number(container.querySelector('#tar-pct-dom').value);

    await updateDoc(doc(db, 'empresas', empresaId), {
      tarifas: updatedTariffs,
      porcentajeDomiciliarioDefault: newPct
    });
    if (state.empresa?.slug) {
      await updateDoc(doc(db, 'agencias_publicas', state.empresa.slug), { tarifas: updatedTariffs });
    }
    window.showToast('Tarifas y recargos adicionales guardados.', 'success');
  });

  container.querySelector('#emp-btn-add-sector').addEventListener('click', openNewSectorModal);

  container.querySelectorAll('[data-dup-sector]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.dupSector);
      const copy = { ...sectores[idx], id: `sec_${Date.now()}`, nombre: `${sectores[idx].nombre} (Copia)` };
      const updatedTariffs = { ...tariffs, sectoresEspeciales: [...sectores, copy] };
      await updateDoc(doc(db, 'empresas', empresaId), { tarifas: updatedTariffs });
      if (state.empresa?.slug) await updateDoc(doc(db, 'agencias_publicas', state.empresa.slug), { tarifas: updatedTariffs });
      window.showToast('Sector duplicado en un clic.', 'success');
    });
  });

  container.querySelectorAll('[data-del-sector]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.delSector);
      const updatedTariffs = { ...tariffs, sectoresEspeciales: sectores.filter((_, i) => i !== idx) };
      await updateDoc(doc(db, 'empresas', empresaId), { tarifas: updatedTariffs });
      if (state.empresa?.slug) await updateDoc(doc(db, 'agencias_publicas', state.empresa.slug), { tarifas: updatedTariffs });
      window.showToast('Sector eliminado.', 'info');
    });
  });
}

function openDriverScheduleBaseModal(driverId) {
  const driver = state.domiciliarios.find((d) => d.id === driverId);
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
          <h3 class="text-base font-extrabold text-slate-900">Horario, Descanso & Base &bull; ${driver.nombre}</h3>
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
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Hora Inicio</label>
            <input id="ds-inicio" type="time" value="${inicioVal}" class="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono font-bold" />
          </div>
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Hora Fin</label>
            <input id="ds-fin" type="time" value="${finVal}" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 font-mono font-bold" />
          </div>
        </div>

        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1.5">Días de Descanso (no se asigna en estos días)</label>
          <div class="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
            ${DIAS_SEMANA.map((day) => `
              <label class="p-2 rounded-xl border text-center cursor-pointer font-bold ${descansoSet.has(day) ? 'bg-amber-100 border-amber-400 text-amber-950' : 'bg-white border-slate-200 text-slate-700'}">
                <input type="checkbox" name="ds-descanso" value="${day}" ${descansoSet.has(day) ? 'checked' : ''} class="hidden" />
                <span>${DIAS_LABEL[day]}</span>
              </label>
            `).join('')}
          </div>
        </div>

        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1">Base Operativa Asignada (COP)</label>
          <input id="ds-base" type="number" min="0" step="1000" value="${baseActual}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-sm" />
          <p class="text-[11px] text-slate-400 mt-1">Base efectiva actual (tras descuentos de préstamos): <strong class="font-mono text-slate-700">${formatCOP(getDriverBaseSaldo(driver))}</strong></p>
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

    await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
      horario: {
        activo: card.querySelector('#ds-h-active').checked,
        inicio: card.querySelector('#ds-inicio').value || '06:00',
        fin: card.querySelector('#ds-fin').value || '23:30',
        diasLaborales
      },
      diasDescanso,
      baseAsignada: baseVal,
      baseActual: baseVal
    });

    closeModal();
    window.showToast(`Horario, descanso y base actualizados para ${driver.nombre}.`, 'success');
  });
}

function renderMarcaTab(container) {
  const emp = state.empresa || {};
  container.innerHTML = `
    <div class="max-w-2xl bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-5">
      <div>
        <h2 class="text-base font-extrabold text-slate-900">Identidad de Marca y Facturación</h2>
        <p class="text-xs text-slate-500">Estos datos y tu logo encabezan automáticamente todas las facturas y el enlace propio para tus clientes.</p>
      </div>

      <form id="emp-form-marca" class="space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Nombre Comercial</label>
            <input id="mrc-nombre" type="text" required value="${emp.nombreComercial || ''}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold" />
          </div>
          <div>
            <label class="block text-xs font-bold uppercase text-slate-500 mb-1">NIT / Identificación</label>
            <input id="mrc-nit" type="text" value="${emp.nit || ''}" placeholder="Ej: 900.123.456-7" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
          </div>
          <div>
            <label class="block text-xs font-bold uppercase text-slate-500 mb-1">WhatsApp Central</label>
            <input id="mrc-wa" type="tel" required value="${emp.whatsappCentral || ''}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
          </div>
          <div>
            <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Color Corporativo</label>
            <input id="mrc-color" type="color" value="${emp.colorPrimario || '#2563EB'}" class="w-full h-10 p-1 rounded-xl border border-slate-200 cursor-pointer" />
          </div>
        </div>

        <div>
          <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Dirección de la Agencia</label>
          <input id="mrc-dir" type="text" value="${emp.direccion || 'Villavicencio, Meta'}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        </div>

        <div>
          <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Subir Logo / Ícono de Empresa (PNG / JPG / WEBP)</label>
          <input id="mrc-logo-file" type="file" accept="image/*" class="w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:bg-slate-900 file:text-white file:font-bold" />
        </div>

        <button id="mrc-btn-save" type="submit" class="px-5 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold transition">Guardar Identidad de Marca</button>
      </form>
    </div>
  `;

  container.querySelector('#emp-form-marca').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = container.querySelector('#mrc-btn-save');
    btn.disabled = true;
    btn.textContent = 'Guardando...';

    try {
      let logoUrl = emp.logoUrl || emp.iconoUrl || '';
      const file = container.querySelector('#mrc-logo-file').files[0];
      if (file) logoUrl = await uploadFileToStorage(file, `empresas/${empresaId}/branding/logo_${Date.now()}`);

      const updates = {
        nombreComercial: container.querySelector('#mrc-nombre').value.trim(),
        nit: container.querySelector('#mrc-nit').value.trim(),
        whatsappCentral: container.querySelector('#mrc-wa').value.replace(/\D/g, ''),
        telefono: container.querySelector('#mrc-wa').value.replace(/\D/g, ''),
        colorPrimario: container.querySelector('#mrc-color').value,
        direccion: container.querySelector('#mrc-dir').value.trim(),
        logoUrl,
        iconoUrl: logoUrl
      };

      await updateDoc(doc(db, 'empresas', empresaId), updates);
      if (emp.slug) {
        await setDoc(doc(db, 'agencias_publicas', emp.slug), {
          nombreComercial: updates.nombreComercial,
          whatsappCentral: updates.whatsappCentral,
          colorPrimario: updates.colorPrimario,
          logoUrl,
          iconoUrl: logoUrl
        }, { merge: true });
      }
      applyCompanyManifest({ ...emp, ...updates });
      window.showToast('Marca y facturación actualizadas.', 'success');
    } catch (err) {
      window.showToast(err.message || 'Error guardando marca.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Guardar Identidad de Marca';
    }
  });
}

function openModal(html) {
  const backdrop = rootEl.querySelector('#emp-modal-backdrop');
  const card = rootEl.querySelector('#emp-modal-card');
  card.innerHTML = html;
  backdrop.classList.remove('hidden');
  card.querySelectorAll('[data-close-emp-modal]').forEach((b) => {
    b.addEventListener('click', closeModal);
  });
}

function closeModal() {
  if (typeof activeLiveCleanup === 'function') {
    try { activeLiveCleanup(); } catch (_) {}
    activeLiveCleanup = null;
  }
  const backdrop = rootEl.querySelector('#emp-modal-backdrop');
  if (backdrop) backdrop.classList.add('hidden');
}

function openShareAgencyLinkModal() {
  const slug = state.empresa?.slug || slugify(state.empresa?.nombreComercial || 'agencia');
  const code = state.empresa?.codigoCorto || slug.toUpperCase();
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
        <p class="text-[11px] font-bold uppercase text-slate-500">Enlace directo de ${state.empresa?.nombreComercial}</p>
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
    const text = `¡Pide tus domicilios o mensajería express con ${state.empresa?.nombreComercial} en segundos! Solo ingresa tu número celular aquí:
${clientUrl}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
  });
}

function openReassignModal(order) {
  const candidates = state.domiciliarios.filter((d) => d.activo !== false);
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
                <p class="font-bold text-sm text-slate-900">${d.nombre} <span class="text-[11px] font-semibold ${ev.eligible ? 'text-emerald-700' : 'text-amber-700'}">(${ev.reason})</span></p>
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
      const dr = state.domiciliarios.find((d) => d.id === btn.dataset.pickDriver);
      if (!dr) return;
      const ok = await assignOrderToDriver(order, dr, { automatic: false });
      closeModal();
      if (ok) window.showToast(`Pedido asignado a ${dr.nombre}.`, 'success');
    });
  });
}

function openNewValeModal() {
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
            ${state.domiciliarios.map((d) => `<option value="${d.id}">${d.nombre}</option>`).join('')}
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
    const driver = state.domiciliarios.find((d) => d.id === driverId);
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

function openNewRestauranteModal() {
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
      const telefono = rootEl.querySelector('#nr-tel').value.replace(/\D/g, '');
      const correo = rootEl.querySelector('#nr-email').value.trim();
      const pass = rootEl.querySelector('#nr-pass').value;

      const geoHits = await searchVillavicencioAddress(rawDir, false);
      const firstGeo = geoHits[0] || { titulo: `${rawDir}, Villavicencio`, lat: 4.142, lng: -73.6266 };

      const uid = await createSecondaryAuthUser(correo, pass);
      const restRef = doc(collection(db, 'empresas', empresaId, 'restaurantes'));

      await setDoc(restRef, {
        restauranteId: restRef.id,
        uid,
        nombre,
        categoria,
        direccion: firstGeo.titulo,
        coords: { lat: firstGeo.lat, lng: firstGeo.lng },
        telefono,
        correo,
        logoUrl: '',
        abierto: true,
        pausadoHasta: null,
        saldoPendienteNoche: 0,
        totalVendidoHoy: 0,
        activo: true
      });

      await setDoc(doc(db, 'usuarios', uid), {
        uid,
        correo,
        nombre,
        telefono,
        rol: 'restaurante',
        empresaId,
        restauranteId: restRef.id,
        activo: true,
        fcmTokens: [],
        creadoEn: serverTimestamp()
      });

      state.lastCreatedUserShare = state.lastCreatedUserShare || {};
      state.lastCreatedUserShare[restRef.id] = pass;

      closeModal();
      window.showToast(`Restaurante ${nombre} creado con éxito.`, 'success');
      shareAccessWhatsApp(telefono, nombre, correo, pass);
    } catch (err) {
      window.showToast(err.message || 'Error creando restaurante.', 'error');
      btn.disabled = false;
    }
  });
}

function openNewDriverModal() {
  const defaultPct = Number(state.empresa?.porcentajeDomiciliarioDefault || 75);
  const defaultBase = Number(getAutoConfig().baseMinimaRequerida || 0);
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
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">% Comisión</label>
            <input id="nd-pct" type="number" min="1" max="99" required value="${defaultPct}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-sm" />
          </div>
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Base Inicial (COP)</label>
            <input id="nd-base" type="number" min="0" step="1000" value="${defaultBase}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-sm" />
          </div>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Hora Inicio</label>
            <input id="nd-h-ini" type="time" value="06:00" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 font-mono font-bold" />
          </div>
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Hora Fin</label>
            <input id="nd-h-fin" type="time" value="23:30" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 font-mono font-bold" />
          </div>
        </div>
        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1">Días de Descanso</label>
          <div class="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
            ${DIAS_SEMANA.map((day) => `
              <label class="p-2 rounded-xl border border-slate-200 bg-white text-center cursor-pointer font-bold text-slate-700">
                <input type="checkbox" name="nd-descanso" value="${day}" class="hidden" />
                <span>${DIAS_LABEL[day]}</span>
              </label>
            `).join('')}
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
        domiciliarioId: uid,
        uid,
        nombre,
        telefono,
        correo,
        vehiculo,
        placa,
        estadoTurno: 'desconectado',
        motivoPausa: '',
        colaTimestamp: Date.now(),
        porcentajeComision,
        baseAsignada: baseVal,
        baseActual: baseVal,
        horario: {
          activo: true,
          inicio: hIni,
          fin: hFin,
          diasLaborales
        },
        diasDescanso,
        pedidoActivoId: null,
        activo: true
      });

      await setDoc(doc(db, 'usuarios', uid), {
        uid,
        correo,
        nombre,
        telefono,
        rol: 'domiciliario',
        empresaId,
        activo: true,
        fcmTokens: [],
        creadoEn: serverTimestamp()
      });

      state.lastCreatedUserShare = state.lastCreatedUserShare || {};
      state.lastCreatedUserShare[uid] = pass;

      closeModal();
      window.showToast(`Domiciliario ${nombre} creado.`, 'success');
      shareAccessWhatsApp(telefono, nombre, correo, pass);
    } catch (err) {
      window.showToast(err.message || 'Error creando domiciliario.', 'error');
      btn.disabled = false;
    }
  });
}

function openNewSectorModal() {
  openModal(`
    <div class="p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <h3 class="text-base font-extrabold text-slate-900">Agregar Sector Especial en Villavicencio</h3>
        <button data-close-emp-modal class="text-slate-400 text-xl font-bold">&times;</button>
      </div>
      <form id="emp-form-sector" class="space-y-3">
        <input id="sec-nombre" type="text" required placeholder="Nombre del barrio o sector (Ej: Ciudad Porfía)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold" />
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs font-bold text-slate-500 mb-1">Tarifa Fija (COP)</label>
            <input id="sec-tarifa" type="number" required value="12000" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono text-sm font-bold" />
          </div>
          <div>
            <label class="block text-xs font-bold text-slate-500 mb-1">Km Incluidos</label>
            <input id="sec-km" type="number" step="0.5" required value="5" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono text-sm font-bold" />
          </div>
        </div>
        <button type="submit" class="w-full py-3 rounded-xl bg-blue-600 text-white text-xs font-extrabold">Guardar Sector</button>
      </form>
    </div>
  `);

  rootEl.querySelector('#emp-form-sector').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nombre = rootEl.querySelector('#sec-nombre').value.trim();
    const tarifaFija = Number(rootEl.querySelector('#sec-tarifa').value);
    const kmIncluidos = Number(rootEl.querySelector('#sec-km').value);
    const geo = (await searchVillavicencioAddress(nombre, false))[0] || { lat: 4.142, lng: -73.6266 };

    const tariffs = state.empresa?.tarifas || DEFAULT_TARIFF_CONFIG;
    const updatedTariffs = {
      ...tariffs,
      sectoresEspeciales: [
        ...(tariffs.sectoresEspeciales || []),
        { id: `sec_${Date.now()}`, nombre, tarifaFija, kmIncluidos, lat: geo.lat, lng: geo.lng, radioKm: 2.0 }
      ]
    };
    await updateDoc(doc(db, 'empresas', empresaId), { tarifas: updatedTariffs });
    if (state.empresa?.slug) await updateDoc(doc(db, 'agencias_publicas', state.empresa.slug), { tarifas: updatedTariffs });
    closeModal();
    window.showToast('Sector especial agregado.', 'success');
  });
}


let activeLiveCleanup = null;

function openOrderLiveMonitorModal(order) {
  if (!order) return;
  if (typeof activeLiveCleanup === 'function') {
    try { activeLiveCleanup(); } catch (_) {}
    activeLiveCleanup = null;
  }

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
        empresaId,
        orderId: order.id,
        driverId: order.domiciliarioId || null,
        origenCoords: order.origen?.coords || null,
        destinoCoords: order.destino?.coords || null,
        roleLabel: 'Gerencia'
      });
      if (typeof fn === 'function') cleanGps = fn;
    } catch (err) {
      gpsEl.innerHTML = `<p class="text-xs text-rose-600 p-3 bg-rose-50 rounded-xl">GPS no disponible: ${err.message}</p>`;
    }
  }
  if (chatEl) {
    try {
      const fn = mountOrderChatBox(chatEl, {
        empresaId,
        orderId: order.id,
        senderRole: 'empresa',
        senderLabel: state.empresa?.nombreComercial || 'Gerencia'
      });
      if (typeof fn === 'function') cleanChat = fn;
    } catch (err) {
      chatEl.innerHTML = `<p class="text-xs text-rose-600 p-3 bg-rose-50 rounded-xl">Chat no disponible: ${err.message}</p>`;
    }
  }

  activeLiveCleanup = () => {
    cleanGps();
    cleanChat();
  };

  rootEl.querySelector('#emp-close-live-mon')?.addEventListener('click', () => {
    if (activeLiveCleanup) {
      activeLiveCleanup();
      activeLiveCleanup = null;
    }
    closeModal();
  });
}

function openManualOrderModal(prefillOrder = null) {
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
        <input id="mo-origen" type="text" required value="${prefillOrder?.origen?.textoNormalizado || ''}" placeholder="Punto A / Origen en Villavicencio (Ej: CRA 39 5 10)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <input id="mo-destino" type="text" required value="${prefillOrder?.destino?.textoNormalizado || ''}" placeholder="Punto B / Destino en Villavicencio (Ej: Viva Villavicencio)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />

        <div class="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2 text-xs">
          <p class="font-extrabold uppercase text-amber-800">Control de Negocio / Restaurante y Cobro</p>
          <label class="flex items-center justify-between font-bold text-slate-800 cursor-pointer">
            <span>¿Es pedido de negocio / restaurante aliado?</span>
            <input id="mo-es-rest" type="checkbox" ${prefillOrder?.esPedidoRestaurante ? 'checked' : ''} class="w-4 h-4" />
          </label>
          <label class="flex items-center justify-between font-bold text-slate-800 cursor-pointer">
            <span>¿Ya pagaron el pedido en el local?</span>
            <input id="mo-pagado-local" type="checkbox" ${prefillOrder?.pedidoPagadoEnLocal ? 'checked' : ''} class="w-4 h-4" />
          </label>
          <input id="mo-valor-prod" type="number" min="0" step="500" value="${prevProd}" placeholder="Valor general de productos en COP (Ej: 35000)" class="w-full px-3 py-2 rounded-xl border border-amber-300 bg-white font-mono font-bold text-sm" />
        </div>

        <div class="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2 text-xs">
          <p class="font-extrabold uppercase text-slate-500">Recargos Adicionales (Opcional)</p>
          <div class="flex items-center justify-between">
            <span class="font-bold">Paradas adicionales:</span>
            <input id="mo-paradas" type="number" min="0" max="10" value="${prevExtras.paradasAdicionales || 0}" class="w-20 px-2 py-1 rounded-lg border border-slate-300 font-mono font-bold text-center" />
          </div>
          <label class="flex items-center gap-2 font-bold cursor-pointer">
            <input id="mo-peso" type="checkbox" ${prevExtras.cargaPesada ? 'checked' : ''} />
            <span>Carga pesada / cajas / bultos grandes</span>
          </label>
          <label class="flex items-center gap-2 font-bold cursor-pointer">
            <input id="mo-espera" type="checkbox" ${prevExtras.diligenciaEspera ? 'checked' : ''} />
            <span>Diligencia / compra con espera</span>
          </label>
        </div>

        <input id="mo-nota" type="text" value="${prefillOrder?.nota || ''}" placeholder="Nota o detalle de la diligencia" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <button type="submit" class="w-full py-3 rounded-xl bg-slate-900 text-white text-xs font-extrabold">Calcular Tarifa y Despachar a Cola FIFO</button>
      </form>
    </div>
  `);

  rootEl.querySelector('#emp-form-manual-order').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rawOrig = rootEl.querySelector('#mo-origen').value.trim();
    const rawDest = rootEl.querySelector('#mo-destino').value.trim();

    const hitA = (await searchVillavicencioAddress(rawOrig, false))[0] || { titulo: `${rawOrig}, Villavicencio`, lat: 4.142, lng: -73.6266 };
    const hitB = (await searchVillavicencioAddress(rawDest, false))[0] || { titulo: `${rawDest}, Villavicencio`, lat: 4.132, lng: -73.620 };

    const extras = {
      paradasAdicionales: Number(rootEl.querySelector('#mo-paradas').value || 0),
      cargaPesada: rootEl.querySelector('#mo-peso').checked,
      diligenciaEspera: rootEl.querySelector('#mo-espera').checked
    };

    const route = await calculateVillavicencioRoute({ lat: hitA.lat, lng: hitA.lng }, { lat: hitB.lat, lng: hitB.lng });
    const tariff = calculateHybridTariff({
      distanciaKm: route.distanciaKm,
      origen: { textoNormalizado: hitA.titulo, coords: { lat: hitA.lat, lng: hitA.lng } },
      destino: { textoNormalizado: hitB.titulo, coords: { lat: hitB.lat, lng: hitB.lng } },
      tariffConfig: state.empresa?.tarifas || DEFAULT_TARIFF_CONFIG,
      extras
    });

    const valorProd = Math.max(0, Number(rootEl.querySelector('#mo-valor-prod').value || 0));
    const numeroOrden = `ORD-${String(Date.now()).slice(-6)}`;
    const baseReq = getAutoConfig().exigirBaseMinima ? Number(getAutoConfig().baseMinimaRequerida || 0) : 0;
    const totalConProd = Number(tariff.valorFinal || 0) + valorProd;
    const draftOrder = {
      numeroOrden,
      empresaId,
      tipoModo: 'privado',
      tipoServicio: rootEl.querySelector('#mo-tipo').value,
      estado: 'buscando_domiciliario',
      vistoPorDomiciliario: false,
      esPedidoRestaurante: Boolean(rootEl.querySelector('#mo-es-rest')?.checked),
      pedidoPagadoEnLocal: Boolean(rootEl.querySelector('#mo-pagado-local')?.checked),
      pagadoEnRestaurante: Boolean(rootEl.querySelector('#mo-pagado-local')?.checked),
      recibidoPorDomiciliario: false,
      leTocoPagarProductos: valorProd > 0,
      valorProductosPagadosPorDomiciliario: valorProd,
      cliente: {
        telefono: rootEl.querySelector('#mo-tel').value.replace(/\D/g, ''),
        nombre: 'Cliente Directo',
        uidAnonimo: null
      },
      domiciliarioId: null,
      domiciliarioNombre: null,
      origen: { textoNormalizado: hitA.titulo, coords: { lat: hitA.lat, lng: hitA.lng } },
      destino: { textoNormalizado: hitB.titulo, coords: { lat: hitB.lat, lng: hitB.lng } },
      distanciaKm: route.distanciaKm,
      extrasSeleccionados: extras,
      items: [],
      nota: rootEl.querySelector('#mo-nota').value.trim(),
      subtotalProductos: valorProd,
      valorEnvio: tariff.valorFinal,
      totalPagar: totalConProd,
      baseRequerida: baseReq,
      porcentajeDomiciliario: Number(state.empresa?.porcentajeDomiciliarioDefault || 75),
      gananciaDomiciliario: 0,
      creadoEn: serverTimestamp(),
      estadoPago: 'Transferencia a Gerencia'
    };

    const orderRef = await addDoc(collection(db, 'empresas', empresaId, 'pedidos'), draftOrder);
    const eligible = getEligibleFIFODrivers({ ...draftOrder, id: orderRef.id });
    if (getAutoConfig().asignacionAutomatica && eligible.length > 0) {
      await assignOrderToDriver({ ...draftOrder, id: orderRef.id }, eligible[0], { automatic: true });
    }

    closeModal();
    window.showToast(`Pedido ${numeroOrden} creado (${formatCOP(totalConProd)}).`, 'success');
  });
}
