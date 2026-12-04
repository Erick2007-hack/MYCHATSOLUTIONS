import { showBrandInvoiceModal } from './invoice-generator.js';
import { openEmpresaRechargeModal, renderCompanyBankAccountsManager } from './company-payments.js';
import {
  shareAccessWhatsApp,
  openShareAgencyLinkModal,
  openReassignModal,
  openNewValeModal,
  openNewRestauranteModal,
  openNewDriverModal,
  openDriverScheduleBaseModal,
  openOrderLiveMonitorModal,
  openManualOrderModal,
  openEmpresaZonesTariffMapModal
} from './empresa-modals.js';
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
  uploadFileToStorage,
  logoutCurrentUser,
  formatCOP,
  applyCompanyManifest,
  registerDeviceFCMToken
} from './firebase-config.js';
import { validateCompanyTariffConfig, getConfiguredZones } from './tariff-engine.js';
import {
  normalizarConfigBilling,
  registrarEstadoFacturacionPedido,
  programarCorteAutomatico2355,
  ejecutarCorteDiarioEmpresa,
  obtenerFechaColombia,
  calcularTarifaDelDia,
  descargarCSVSoporte,
  esEstadoFacturable,
  normalizarEstadoPedido
} from './billing-engine.js';

let rootEl = null;
let currentContext = null;
let empresaId = null;

const unsubs = [];
let autoDispatchTimer = null;
let autoDispatchRunning = false;
let activeLiveCleanup = null;
let stopCorte2355 = null;
const billingSyncInFlight = new Set();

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

const TERMINAL_STATES = ['entregado', 'novedad_en_sitio', 'cancelado', 'rechazado', 'borrador'];

function isTerminalOrder(o) {
  return TERMINAL_STATES.includes(String(o?.estado || '').trim().toLowerCase());
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const state = {
  empresa: null,
  billing: normalizarConfigBilling({}),
  pedidos: [],
  domiciliarios: [],
  restaurantes: [],
  clientes: [],
  vales: [],
  liquidaciones: [],
  liquidacionesDiarias: [],
  activeTab: 'monitor',
  cortePeriodo: 'dia',
  corteDriverId: 'todos',
  lastCreatedUserShare: null
};

function displayNumOrEmpty(val) {
  return val === null || val === undefined || val === '' ? '' : String(val);
}

function isBloqueadoPorMora() {
  return Boolean(state.empresa?.bloqueado_por_mora) || Boolean(state.billing?.bloqueado_por_mora);
}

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

  if (stopCorte2355) stopCorte2355();
  stopCorte2355 = programarCorteAutomatico2355(empresaId, (res) => {
    if (res && !res.yaPagada && typeof window.showToast === 'function') {
      window.showToast(`Corte diario ${res.fecha} actualizado (${res.totalFacturables} pedidos).`, 'info');
    }
  });
}

export function destroyEmpresaPanel() {
  stopAutoDispatchLoop();
  if (stopCorte2355) {
    stopCorte2355();
    stopCorte2355 = null;
  }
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

  if (diasDescanso.includes(dayKey) || !diasLaborales.includes(dayKey)) return false;

  const startMin = parseHHMMToMinutes(horario.inicio || '06:00', 360);
  const endMin = parseHHMMToMinutes(horario.fin || '23:30', 1410);
  const curMin = getCurrentMinutesOfDay(now);

  return endMin >= startMin ? (curMin >= startMin && curMin <= endMin) : (curMin >= startMin || curMin <= endMin);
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
    return { eligible: false, reason: diasDescanso.includes(dayKey) ? 'Día de descanso' : 'Fuera de horario' };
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
      .sort((a, b) => (a.creadoEn?.toMillis ? a.creadoEn.toMillis() : 0) - (b.creadoEn?.toMillis ? b.creadoEn.toMillis() : 0));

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

async function sincronizarPedidoFacturacion(p) {
  if (!empresaId || !p?.id) return;
  const est = normalizarEstadoPedido(p.estadoFacturable || p.estado);
  if (!esEstadoFacturable(est)) return;
  if (p.facturacionEstado === 'PENDIENTE_CORTE' || p.facturacionEstado === 'LIQUIDADO') return;
  if (billingSyncInFlight.has(p.id)) return;

  billingSyncInFlight.add(p.id);
  try {
    await registrarEstadoFacturacionPedido({
      empresaId,
      pedidoId: p.id,
      nuevoEstado: est
    });
  } catch (err) {
    console.warn('Sincronización facturación pendiente:', err.message);
  } finally {
    billingSyncInFlight.delete(p.id);
  }
}

function renderShell() {
  const empName = state.empresa?.nombreComercial || 'Centro de Operaciones';
  const brandColor = state.empresa?.colorPrimario || '#2563EB';
  const autoCfg = getAutoConfig();
  const saldoPlat = Number(state.billing?.saldoCop ?? 0);
  const blocked = isBloqueadoPorMora();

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
                <h1 id="emp-header-title" class="text-base sm:text-lg font-extrabold text-slate-900 leading-tight">${escapeHtml(empName)}</h1>
                <span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">Operación en Vivo</span>
                <button id="emp-quick-toggle-auto" type="button" class="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border transition ${autoCfg.asignacionAutomatica ? 'bg-blue-600 text-white border-blue-600' : 'bg-slate-100 text-slate-600 border-slate-300'}">
                  ${autoCfg.asignacionAutomatica ? '⚡ Auto-Despacho: ON' : '⏸️ Auto-Despacho: OFF'}
                </button>
                <button id="emp-btn-saldo-top" type="button" class="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border transition ${blocked ? 'bg-rose-600 text-white border-rose-600' : saldoPlat < 0 ? 'bg-amber-50 text-amber-800 border-amber-300' : 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'}">
                  Saldo: <span class="font-mono">${formatCOP(saldoPlat)}</span> • Recargar +
                </button>
              </div>
              <p class="text-xs text-slate-500">Gerencia &bull; Villavicencio, Meta</p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button id="emp-btn-alerts" type="button" class="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold shadow-sm transition">Activar Alertas</button>
            <button id="emp-btn-share-link" type="button" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold shadow-sm transition">Enlace & QR Clientes</button>
            <button id="emp-btn-manual-order" type="button" ${blocked ? 'title="Creación pausada por límite de pedidos pendientes de pago"' : ''} class="px-3.5 py-2 rounded-xl text-white text-xs font-extrabold shadow-sm transition ${blocked ? 'bg-slate-400 cursor-not-allowed' : ''}" style="${blocked ? '' : `background-color: ${brandColor}`}">+ Nuevo Pedido</button>
            <button id="emp-btn-repeat-last" type="button" class="px-3.5 py-2 rounded-xl text-white text-xs font-bold transition ${blocked ? 'bg-slate-400 cursor-not-allowed' : 'bg-slate-900 hover:bg-slate-800'}">Repetir Último</button>
            <button id="emp-btn-logout" type="button" class="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition">Salir</button>
          </div>
        </div>

        <nav class="max-w-7xl mx-auto flex items-center gap-1.5 overflow-x-auto pt-3 mt-3 border-t border-slate-100">
          ${[
            { id: 'monitor', label: 'Monitor & Cola FIFO' },
            { id: 'cortes', label: 'Cortes, Vales & Liquidación' },
            { id: 'usuarios', label: 'Restaurantes, Domiciliarios & Clientes' },
            { id: 'tarifas', label: 'Ajustes, Zonas Mapa & Tarifas' },
            { id: 'marca', label: 'Mi Marca, Bancos & Facturación' }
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

function updateHeaderBillingControls() {
  const blocked = isBloqueadoPorMora();
  const saldoPlat = Number(state.billing?.saldoCop ?? 0);
  const topBtn = rootEl.querySelector('#emp-btn-saldo-top');
  const btnNew = rootEl.querySelector('#emp-btn-manual-order');
  const btnRep = rootEl.querySelector('#emp-btn-repeat-last');
  const brandColor = state.empresa?.colorPrimario || '#2563EB';

  if (topBtn) {
    topBtn.className = `px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border transition ${blocked ? 'bg-rose-600 text-white border-rose-600' : saldoPlat < 0 ? 'bg-amber-50 text-amber-800 border-amber-300' : 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'}`;
    const sp = topBtn.querySelector('span');
    if (sp) sp.textContent = formatCOP(saldoPlat);
  }
  if (btnNew) {
    btnNew.className = `px-3.5 py-2 rounded-xl text-white text-xs font-extrabold shadow-sm transition ${blocked ? 'bg-slate-400 cursor-not-allowed' : ''}`;
    btnNew.style.backgroundColor = blocked ? '' : brandColor;
  }
  if (btnRep) {
    btnRep.className = `px-3.5 py-2 rounded-xl text-white text-xs font-bold transition ${blocked ? 'bg-slate-400 cursor-not-allowed' : 'bg-slate-900 hover:bg-slate-800'}`;
  }
}

function bindEvents() {
  rootEl.querySelector('#emp-btn-saldo-top')?.addEventListener('click', () => {
    openEmpresaRechargeModal({
      empresaId,
      empresaNombre: state.empresa?.nombreComercial || 'Mi Agencia',
      saldoActual: Number(state.billing?.saldoCop ?? 0),
      openModalFn: openModal,
      closeModalFn: closeModal
    });
  });

  rootEl.querySelector('#emp-quick-toggle-auto').addEventListener('click', async () => {
    const current = getAutoConfig();
    const nextVal = !current.asignacionAutomatica;
    await updateDoc(doc(db, 'empresas', empresaId), { automatizacion: { ...current, asignacionAutomatica: nextVal } });
    window.showToast(nextVal ? 'Asignación automática activada.' : 'Asignación automática pausada.', nextVal ? 'success' : 'warning');
  });

  rootEl.querySelector('#emp-btn-alerts').addEventListener('click', () => {
    registerDeviceFCMToken(currentContext?.user?.uid || null, null, './firebase-messaging-sw.js').then((diag) => {
      window.showToast(diag.reason || (diag.ok ? 'Alertas activadas.' : 'Error en alertas.'), diag.ok ? 'success' : 'error');
    });
  });

  rootEl.querySelector('#emp-btn-logout').addEventListener('click', async () => {
    destroyEmpresaPanel();
    await logoutCurrentUser();
    window.AppRouter.showAuth();
  });

  rootEl.querySelector('#emp-btn-share-link').addEventListener('click', () => {
    openShareAgencyLinkModal({ empresa: state.empresa, openModal, rootEl });
  });

  rootEl.querySelector('#emp-btn-manual-order').addEventListener('click', () => {
    if (isBloqueadoPorMora()) {
      window.showToast('Creación de nuevos pedidos pausada por límite de 10 pedidos en deuda. Recarga saldo para desbloquear.', 'warning');
      return;
    }
    openManualOrderModal({
      empresaId, empresa: state.empresa, autoCfg: getAutoConfig(), getEligibleFIFODrivers, assignOrderToDriver,
      openModal, closeModal, rootEl, prefillOrder: null
    });
  });

  rootEl.querySelector('#emp-btn-repeat-last').addEventListener('click', () => {
    if (isBloqueadoPorMora()) {
      window.showToast('Creación de nuevos pedidos pausada por límite de 10 pedidos en deuda. Recarga saldo para desbloquear.', 'warning');
      return;
    }
    const lastOrder = state.pedidos[0];
    if (!lastOrder) { window.showToast('Aún no hay pedidos previos para repetir.', 'warning'); return; }
    openManualOrderModal({
      empresaId, empresa: state.empresa, autoCfg: getAutoConfig(), getEligibleFIFODrivers, assignOrderToDriver,
      openModal, closeModal, rootEl, prefillOrder: lastOrder
    });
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
    updateHeaderBillingControls();
    renderAlertsBar();
    if (getAutoConfig().reintentoSegundos !== prevInterval) startAutoDispatchLoop();
    if (state.activeTab === 'tarifas' || state.activeTab === 'marca') renderActiveTab();
  }));

  unsubs.push(onSnapshot(
    doc(db, 'empresas', empresaId, 'privado_plataforma', 'billing'),
    (snap) => {
      state.billing = normalizarConfigBilling(snap.exists() ? snap.data() : {});
      updateHeaderBillingControls();
      renderAlertsBar();
      if (state.activeTab === 'marca' || state.activeTab === 'cortes') renderActiveTab();
    },
    (err) => console.warn('Billing listener:', err.message)
  ));

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'pedidos'), orderBy('creadoEn', 'desc'), limit(250)),
    (snap) => {
      state.pedidos = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      state.pedidos.forEach((p) => {
        if (esEstadoFacturable(p.estadoFacturable || p.estado)) {
          sincronizarPedidoFacturacion(p);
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

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'liquidaciones_diarias'), orderBy('fecha', 'desc'), limit(45)),
    (snap) => {
      state.liquidacionesDiarias = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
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
  if (logoSrc) { logoEl.src = logoSrc; logoEl.classList.remove('hidden'); initEl.classList.add('hidden'); }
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
  } catch {}
  const ts = created instanceof Date && !Number.isNaN(created.getTime()) ? created.getTime() : Date.now();
  return Math.max(0, Math.floor((Date.now() - ts) / 60000));
}

function renderAlertsBar() {
  const bar = rootEl.querySelector('#emp-alerts-bar');
  if (!bar) return;

  const tariffCheck = validateCompanyTariffConfig(state.empresa?.tarifas, null);
  const active = state.pedidos.filter((p) => !isTerminalOrder(p));
  const unassigned = active.filter((p) => !p.domiciliarioId && ['buscando_domiciliario', 'en_preparacion', 'pendiente_restaurante', 'pendiente_asignacion'].includes(p.estado));
  const delayed = active.filter((p) => getOrderAgeMinutes(p) >= 25);
  const blocked = isBloqueadoPorMora();
  const deuda = Number(state.billing?.pedidosDeuda || 0);
  const lim = Number(state.billing?.limiteDeudaPedidos || 10);

  if (tariffCheck.valid && unassigned.length === 0 && delayed.length === 0 && !blocked && deuda < Math.max(1, lim - 3)) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }

  bar.classList.remove('hidden');
  bar.innerHTML = `
    <div class="${blocked ? 'bg-rose-50 border-rose-300' : 'bg-amber-50 border-amber-300'} border rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-2.5 text-xs sm:text-sm font-bold ${blocked ? 'text-rose-950' : 'text-amber-900'}">
        ${blocked ? `<span class="px-2.5 py-1 rounded-lg bg-rose-600 text-white">⛔ Bloqueo operativo suave (${deuda}/${lim} pedidos en mora): Nuevos pedidos pausados. Los domiciliarios terminan los activos en calle.</span>` : ''}
        ${!blocked && deuda >= Math.max(1, lim - 3) ? `<span class="px-2.5 py-1 rounded-lg bg-amber-200 text-amber-950">⚠️ Cupo de deuda: ${deuda}/${lim} pedidos antes de bloqueo de nuevos pedidos.</span>` : ''}
        ${!tariffCheck.valid ? `<span class="px-2.5 py-1 rounded-lg bg-rose-600 text-white">⚠️ Configura tus tarifas propias en "Ajustes, Zonas Mapa & Tarifas"</span>` : ''}
        ${unassigned.length > 0 ? `<span class="px-2.5 py-1 rounded-lg bg-amber-200 text-amber-950">${unassigned.length} pedido(s) sin domiciliario</span>` : ''}
        ${delayed.length > 0 ? `<span class="px-2.5 py-1 rounded-lg bg-rose-600 text-white animate-pulse">${delayed.length} demorado(s) (+25 min)</span>` : ''}
      </div>
      ${blocked || deuda > 0 ? `<button id="emp-alert-btn-recargar" type="button" class="px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold">Recargar / Reportar Pago</button>` : ''}
    </div>
  `;

  bar.querySelector('#emp-alert-btn-recargar')?.addEventListener('click', () => {
    openEmpresaRechargeModal({
      empresaId,
      empresaNombre: state.empresa?.nombreComercial || 'Mi Agencia',
      saldoActual: Number(state.billing?.saldoCop ?? 0),
      openModalFn: openModal,
      closeModalFn: closeModal
    });
  });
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
  return tags.length ? `<div class="flex flex-wrap gap-1 mt-1">${tags.map((t) => `<span class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold">${t}</span>`).join('')}</div>` : '';
}

function formatScheduleBadge(driver) {
  const h = driver.horario || {};
  const diasDescanso = Array.isArray(driver.diasDescanso) ? driver.diasDescanso : [];
  const horarioTexto = h.activo === false ? 'Horario libre' : `${h.inicio || '06:00'} - ${h.fin || '23:30'}`;
  const descansoTexto = diasDescanso.length > 0 ? `Descanso: ${diasDescanso.map((d) => DIAS_LABEL[d] || d).join(', ')}` : 'Sin descanso fijo';
  return `${horarioTexto} &bull; ${descansoTexto}`;
}

function renderMonitorTab(container) {
  const activeOrders = state.pedidos.filter((p) => !isTerminalOrder(p));
  const unassignedOrders = activeOrders.filter((p) => !p.domiciliarioId);
  const hoyStr = obtenerFechaColombia();
  const completedToday = state.pedidos.filter((p) => {
    if (!esEstadoFacturable(p.estadoFacturable || p.estado)) return false;
    const fOp = p.fechaOperacion || (p.entregadoEn?.toDate ? obtenerFechaColombia(p.entregadoEn.toDate()) : (p.creadoEn?.toDate ? obtenerFechaColombia(p.creadoEn.toDate()) : ''));
    return fOp === hoyStr;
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
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm"><p class="text-xs font-bold uppercase text-slate-500">Pedidos Activos</p><p class="text-2xl font-extrabold text-slate-900 mt-1">${activeOrders.length}</p></div>
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm"><p class="text-xs font-bold uppercase text-amber-600">Sin Asignar</p><p class="text-2xl font-extrabold text-amber-600 mt-1">${unassignedOrders.length}</p></div>
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm"><p class="text-xs font-bold uppercase text-emerald-600">Elegibles en Cola</p><p class="text-2xl font-extrabold text-emerald-600 mt-1">${disponiblesFIFO.length} <span class="text-xs text-slate-400 font-semibold">/ ${enServicio.length} en ruta</span></p></div>
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm"><p class="text-xs font-bold uppercase text-blue-600">Facturables Hoy</p><p class="text-2xl font-extrabold text-blue-600 mt-1">${completedToday.length} <span class="text-xs text-slate-400 font-semibold">/ ${state.billing?.metaVolumen || 100} meta</span></p></div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
          <div class="flex items-center justify-between">
            <div><h2 class="text-base font-extrabold text-slate-900">Cola FIFO en Vivo</h2><p class="text-xs text-slate-500">Filtra por turno, horario, descanso y base.</p></div>
            <span class="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-bold">${disponiblesFIFO.length} listos</span>
          </div>

          <div class="space-y-2">
            ${disponiblesFIFO.length === 0 ? '<p class="text-xs text-slate-400 py-3 text-center bg-slate-50 rounded-xl">No hay domiciliarios elegibles en cola ahora.</p>' : disponiblesFIFO.map((dr, idx) => `
              <div class="p-3 rounded-xl border ${idx === 0 ? 'border-emerald-400 bg-emerald-50/50' : 'border-slate-200 bg-slate-50'} flex items-center justify-between gap-2">
                <div>
                  <p class="text-sm font-extrabold text-slate-900">${idx === 0 ? '⭐ #1 ' : `#${idx + 1} `}${escapeHtml(dr.nombre)}</p>
                  <p class="text-[11px] text-slate-500">${dr.vehiculo || 'Moto'} &bull; Base: <strong class="font-mono text-slate-700">${formatCOP(getDriverBaseSaldo(dr))}</strong></p>
                  <p class="text-[10px] text-slate-400">${formatScheduleBadge(dr)}</p>
                </div>
                <div class="flex items-center gap-1">
                  <button data-fifo-action="top" data-id="${dr.id}" class="px-2 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-bold hover:bg-slate-100">▲</button>
                  <button data-fifo-action="bottom" data-id="${dr.id}" class="px-2 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-bold hover:bg-slate-100">▼</button>
                  <button data-fifo-action="out" data-id="${dr.id}" class="px-2 py-1 rounded-lg bg-rose-50 text-rose-600 border border-rose-200 text-[11px] font-bold hover:bg-rose-100">Sacar</button>
                </div>
              </div>
            `).join('')}
          </div>

          ${noElegiblesConectados.length > 0 ? `
            <div class="pt-3 border-t border-slate-100 space-y-2">
              <p class="text-xs font-bold uppercase text-slate-500">Conectados No Elegibles (${noElegiblesConectados.length})</p>
              ${noElegiblesConectados.map(({ driver: dr, evalRes }) => `
                <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2 text-xs">
                  <div><p class="font-bold text-slate-800">${escapeHtml(dr.nombre)}</p><p class="text-[11px] text-amber-700 font-semibold">${evalRes.reason}</p></div>
                  <button data-edit-schedule-driver="${dr.id}" class="px-2 py-1 rounded-lg bg-white border border-slate-300 text-[11px] font-bold hover:bg-slate-100">Horario / Base</button>
                </div>
              `).join('')}
            </div>
          ` : ''}

          ${enServicio.length > 0 ? `
            <div class="pt-3 border-t border-slate-100 space-y-2">
              <p class="text-xs font-bold uppercase text-blue-600">En Servicio (${enServicio.length})</p>
              ${enServicio.map((dr) => `<div class="p-2.5 rounded-xl bg-blue-50/60 border border-blue-200 flex items-center justify-between text-xs"><div><p class="font-bold text-slate-900">${escapeHtml(dr.nombre)}</p><p class="text-slate-500">En ruta con pedido activo</p></div><span class="px-2 py-0.5 rounded bg-blue-600 text-white font-bold text-[10px]">EN RUTA</span></div>`).join('')}
            </div>
          ` : ''}

          ${enPausa.length > 0 ? `
            <div class="pt-3 border-t border-slate-100 space-y-2">
              <p class="text-xs font-bold uppercase text-amber-600">En Pausa (${enPausa.length})</p>
              ${enPausa.map((dr) => `<div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between text-xs"><div><p class="font-bold text-slate-900">${escapeHtml(dr.nombre)}</p><p class="text-amber-800 font-semibold">Motivo: ${escapeHtml(dr.motivoPausa || 'Pausa')}</p></div><button data-fifo-action="resume" data-id="${dr.id}" class="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 font-bold text-[11px]">Reactivar</button></div>`).join('')}
            </div>
          ` : ''}
        </div>

        <div class="lg:col-span-2 space-y-4">
          <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
            <div class="flex items-center justify-between mb-4"><h2 class="text-base font-extrabold text-slate-900">Pedidos en Curso & Sin Asignar</h2><span class="text-xs text-slate-500 font-semibold">${activeOrders.length} activos ahora</span></div>
            <div class="space-y-3">
              ${activeOrders.length === 0 ? '<p class="text-sm text-slate-400 text-center py-8">No hay pedidos activos en este momento.</p>' : activeOrders.map((p) => {
                const ageMin = getOrderAgeMinutes(p);
                const isDelayed = ageMin >= 25;
                const noDriver = !p.domiciliarioId;
                const orderEligible = getEligibleFIFODrivers(p);
                const isFood = p.tipoModo === 'comida' || Boolean(p.restauranteId);
                return `
                  <div class="p-4 rounded-2xl border ${isDelayed ? 'border-rose-400 bg-rose-50/40' : noDriver ? 'border-amber-300 bg-amber-50/30' : 'border-slate-200 bg-white'} space-y-3">
                    <div class="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div class="flex flex-wrap items-center gap-2">
                          <span class="font-mono font-extrabold text-sm text-slate-900">#${p.numeroOrden || p.id.slice(0, 6)}</span>
                          <span class="px-2 py-0.5 rounded-md text-[11px] font-bold uppercase bg-slate-900 text-white">${p.tipoServicio || p.tipoModo}</span>
                          <span class="px-2 py-0.5 rounded-md text-[11px] font-bold uppercase ${noDriver ? 'bg-amber-200 text-amber-950' : 'bg-blue-100 text-blue-800'}">${p.estado}</span>
                          ${isFood ? `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold ${p.pagoAprobadoPorRestaurante ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}">${p.pagoAprobadoPorRestaurante ? '✅ Pago Rest. Aprobado' : '⏳ Pago Rest. Pendiente'}</span>` : ''}
                          ${isDelayed ? `<span class="px-2 py-0.5 rounded-md text-[11px] font-extrabold bg-rose-600 text-white">Demorado ${ageMin} min</span>` : `<span class="text-xs text-slate-400">${ageMin} min</span>`}
                        </div>
                        <p class="text-xs text-slate-600 mt-1.5"><strong>Origen:</strong> ${escapeHtml(p.origen?.textoNormalizado || p.restauranteNombre || '')} &rarr; <strong>Destino:</strong> ${escapeHtml(p.destino?.textoNormalizado || '')}</p>
                        <p class="text-xs text-slate-500 mt-0.5">Cliente: <strong>${p.cliente?.telefono || ''}</strong> ${p.domiciliarioNombre ? `&bull; Domiciliario: <strong class="text-emerald-700">${escapeHtml(p.domiciliarioNombre)}</strong>` : '&bull; <strong class="text-amber-700">Sin domiciliario</strong>'}</p>
                        ${formatExtrasBadges(p.extrasSeleccionados)}
                      </div>
                      <div class="text-right"><p class="text-base font-extrabold text-slate-900 font-mono">${formatCOP(p.totalPagar || 0)}</p><p class="text-[11px] text-slate-500">Envío: ${formatCOP(p.valorEnvio || 0)}</p></div>
                    </div>
                    <div class="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                      ${noDriver && orderEligible.length > 0 ? `<button data-order-action="assign-fifo" data-id="${p.id}" class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold transition">Asignar a #1 (${escapeHtml(orderEligible[0].nombre)})</button>` : ''}
                      <button data-order-action="reassign" data-id="${p.id}" class="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition">${noDriver ? 'Elegir Domiciliario' : 'Reasignar'}</button>
                      <button data-order-action="live" data-id="${p.id}" class="px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-extrabold text-xs">GPS / Chat</button>
                      <button data-order-action="invoice" data-id="${p.id}" class="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold transition">Factura</button>
                      <button data-order-action="cancel" data-id="${p.id}" class="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition ml-auto">Cancelar</button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>

          <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
            <h3 class="text-sm font-extrabold text-slate-900 mb-3">Últimos Servicios Finalizados</h3>
            <div class="space-y-2 max-h-60 overflow-y-auto">
              ${state.pedidos.filter((p) => esEstadoFacturable(p.estadoFacturable || p.estado)).slice(0, 12).map((p) => `
                <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
                  <div>
                    <span class="font-mono font-bold">#${p.numeroOrden || p.id.slice(0, 6)}</span>
                    ${String(p.estado).toLowerCase() === 'novedad_en_sitio' ? '<span class="ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">NOVEDAD SITIO</span>' : ''}
                    <span class="text-slate-600 ml-2">${escapeHtml(p.destino?.textoNormalizado || '')}</span>
                  </div>
                  <div class="flex items-center gap-3"><span class="font-mono font-bold text-emerald-700">${formatCOP(p.totalPagar || 0)}</span><button data-order-action="invoice" data-id="${p.id}" class="px-2.5 py-1 rounded-lg bg-white border border-slate-300 font-bold hover:bg-slate-100">Factura</button></div>
                </div>
              `).join('') || '<p class="text-xs text-slate-400">Sin entregas recientes.</p>'}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-fifo-action]').forEach((btn) => btn.addEventListener('click', () => handleFifoAction(btn.dataset.fifoAction, btn.dataset.id)));
  container.querySelectorAll('[data-edit-schedule-driver]').forEach((btn) => btn.addEventListener('click', () => openDriverScheduleBaseModal({
    empresaId, driver: state.domiciliarios.find((d) => d.id === btn.dataset.editScheduleDriver), DIAS_SEMANA, DIAS_LABEL, getDriverBaseSaldo, openModal, closeModal, rootEl
  })));
  container.querySelectorAll('[data-order-action]').forEach((btn) => btn.addEventListener('click', () => handleOrderAction(btn.dataset.orderAction, btn.dataset.id)));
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

    if (isTerminalOrder(freshOrder)) return false;
    if (opts.automatic && freshOrder.domiciliarioId) return false;

    const freshDriverSnap = await tx.get(newDriverRef);
    if (!freshDriverSnap.exists()) return false;
    const freshDriver = { id: freshDriverSnap.id, ...freshDriverSnap.data() };

    if (opts.automatic && !evaluateDriverEligibility(freshDriver, { ...freshOrder, id: order.id }).eligible) return false;
    if (prevDriverRef) tx.update(prevDriverRef, { estadoTurno: 'conectado', pedidoActivoId: null, colaTimestamp: Date.now() });

    tx.update(orderRef, {
      domiciliarioId: freshDriver.id, domiciliarioNombre: freshDriver.nombre,
      porcentajeDomiciliario: pct, gananciaDomiciliario, asignacionAutomatica: Boolean(opts.automatic),
      estado: ['buscando_domiciliario', 'pendiente_restaurante', 'pendiente_asignacion'].includes(freshOrder.estado) ? 'asignado' : freshOrder.estado
    });

    tx.set(finanzasRef, {
      pedidoId: order.id, comisionEmpresaPorcentaje: 100 - pct, comisionEmpresaValor, totalServicio: valorEnvio, fecha: serverTimestamp()
    }, { merge: true });

    tx.update(newDriverRef, { estadoTurno: 'en_servicio', pedidoActivoId: order.id });
    return true;
  });
}

async function handleOrderAction(action, orderId) {
  const order = state.pedidos.find((p) => p.id === orderId);
  if (!order) return;

  if (action === 'assign-fifo') {
    const first = getEligibleFIFODrivers(order)[0];
    if (!first) { window.showToast('No hay domiciliarios elegibles disponibles.', 'warning'); return; }
    const ok = await assignOrderToDriver(order, first, { automatic: false });
    if (ok) window.showToast(`Pedido asignado a ${first.nombre}.`, 'success');
  } else if (action === 'reassign') {
    openReassignModal({ order, domiciliarios: state.domiciliarios, evaluateDriverEligibility, getDriverBaseSaldo, assignOrderToDriver, openModal, closeModal, rootEl });
  } else if (action === 'cancel') {
    if (!confirm(`¿Seguro que deseas cancelar el pedido #${order.numeroOrden || order.id.slice(0, 6)}? (Costo $0 / No facturable)`)) return;
    await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', order.id), {
      estado: 'cancelado',
      facturacionEstado: 'NO_FACTURABLE',
      costoPlataforma: 0
    });
    if (order.domiciliarioId) {
      await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', order.domiciliarioId), { estadoTurno: 'conectado', pedidoActivoId: null, colaTimestamp: Date.now() });
    }
    await registrarEstadoFacturacionPedido({ empresaId, pedidoId: order.id, nuevoEstado: 'CANCELADO' }).catch(() => {});
    window.showToast('Pedido cancelado ($0 facturable).', 'warning');
  } else if (action === 'live') {
    openOrderLiveMonitorModal({ empresaId, empresaNombre: state.empresa?.nombreComercial, order, openModal, closeModal, rootEl, setActiveLiveCleanup: (fn) => { activeLiveCleanup = fn; } });
  } else if (action === 'invoice') {
    showBrandInvoiceModal(order, state.empresa, 'empresa');
  }
}

function getPeriodStartDate(periodo) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
  if (periodo === 'semana') { const day = start.getDay() || 7; start.setDate(start.getDate() - (day - 1)); }
  else if (periodo === 'quincena') start.setDate(now.getDate() <= 15 ? 1 : 16);
  else if (periodo === 'mes') start.setDate(1);
  return start;
}

function renderCortesTab(container) {
  const startDate = getPeriodStartDate(state.cortePeriodo);
  const deliveredInPeriod = state.pedidos.filter((p) => {
    if (!esEstadoFacturable(p.estadoFacturable || p.estado)) return false;
    const d = p.entregadoEn?.toDate ? p.entregadoEn.toDate() : (p.creadoEn?.toDate ? p.creadoEn.toDate() : new Date());
    return d >= startDate;
  });

  const hoyStr = obtenerFechaColombia();
  const pedidosFacturablesHoy = state.pedidos.filter((p) => {
    if (!esEstadoFacturable(p.estadoFacturable || p.estado)) return false;
    const fOp = p.fechaOperacion || (p.entregadoEn?.toDate ? obtenerFechaColombia(p.entregadoEn.toDate()) : (p.creadoEn?.toDate ? obtenerFechaColombia(p.creadoEn.toDate()) : ''));
    return fOp === hoyStr;
  });
  const calcHoy = calcularTarifaDelDia(pedidosFacturablesHoy.length, state.billing);
  const deudaPed = Number(state.billing?.pedidosDeuda || 0);
  const limPed = Number(state.billing?.limiteDeudaPedidos || 10);

  const driverStats = state.domiciliarios.map((dr) => {
    const orders = deliveredInPeriod.filter((p) => p.domiciliarioId === dr.id);
    const totalServicios = orders.reduce((sum, o) => sum + Number(o.valorEnvio || 0), 0);
    const pct = Number(dr.porcentajeComision || state.empresa?.porcentajeDomiciliarioDefault || 75);
    const ganadoDomiciliario = orders.reduce((sum, o) => sum + Number(o.gananciaDomiciliario || Math.round((Number(o.valorEnvio || 0) * pct) / 100)), 0);
    const comisionAgencia = totalServicios - ganadoDomiciliario;
    const pendingVales = state.vales.filter((v) => v.domiciliarioId === dr.id && !v.liquidado);
    const prestamosADom = pendingVales.filter((v) => v.tipo === 'prestamo_a_domiciliario').reduce((s, v) => s + Number(v.monto || 0), 0);
    const adelantosDeDom = pendingVales.filter((v) => v.tipo === 'adelanto_de_domiciliario').reduce((s, v) => s + Number(v.monto || 0), 0);
    return { driver: dr, orders, pct, totalServicios, ganadoDomiciliario, comisionAgencia, prestamosADom, adelantosDeDom, netoPagarADom: ganadoDomiciliario - prestamosADom + adelantosDeDom, pendingVales, baseDisp: getDriverBaseSaldo(dr) };
  });

  container.innerHTML = `
    <div class="space-y-6">
      <!-- Resumen Diario de Facturación, Meta 100 Pedidos y Exportación CSV -->
      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-base font-extrabold text-slate-900">Liquidación Diaria del Servicio & Soporte Contable</h2>
            <p class="text-xs text-slate-500">Corte automático diario a las 11:55 PM. Si logras ${calcHoy.metaVolumen}+ pedidos facturables hoy, la tarifa baja de ${formatCOP(calcHoy.tarifaBase)} a ${formatCOP(calcHoy.tarifaVolumen)} por pedido.</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button id="emp-btn-precorte-hoy" type="button" class="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold transition">Actualizar Corte Hoy</button>
            <button id="emp-btn-recargar-cortes" type="button" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold transition">Recargar / Reportar Pago</button>
          </div>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200">
            <p class="text-[11px] font-bold uppercase text-slate-500">Facturables Hoy (${hoyStr})</p>
            <p class="text-xl font-extrabold text-slate-900 mt-1">${pedidosFacturablesHoy.length} <span class="text-xs font-semibold text-slate-500">/ ${calcHoy.metaVolumen}</span></p>
            <p class="text-[11px] mt-0.5 ${calcHoy.cumpleMeta ? 'text-emerald-700 font-bold' : 'text-slate-500'}">${calcHoy.cumpleMeta ? `¡Meta cumplida! Tarifa ${formatCOP(calcHoy.tarifaVolumen)}` : `Tarifa actual: ${formatCOP(calcHoy.tarifaBase)}`}</p>
          </div>
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200">
            <p class="text-[11px] font-bold uppercase text-slate-500">Proyección Corte Hoy</p>
            <p class="text-xl font-extrabold font-mono text-blue-700 mt-1">${formatCOP(calcHoy.totalAPagar)}</p>
            <p class="text-[11px] text-slate-500 mt-0.5">Cancelados/Borrador: $0</p>
          </div>
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200">
            <p class="text-[11px] font-bold uppercase text-slate-500">Saldo Prepago</p>
            <p class="text-xl font-extrabold font-mono ${state.billing.saldoCop < 0 ? 'text-rose-600' : 'text-emerald-700'} mt-1">${formatCOP(state.billing.saldoCop)}</p>
            <p class="text-[11px] text-slate-500 mt-0.5">Modalidad: ${state.billing.modalidad === 'membresia_semanal' ? 'Semanal' : 'Por pedido'}</p>
          </div>
          <div class="p-3 rounded-xl ${deudaPed >= limPed ? 'bg-rose-50 border-rose-300' : 'bg-slate-50 border-slate-200'} border">
            <p class="text-[11px] font-bold uppercase ${deudaPed >= limPed ? 'text-rose-700' : 'text-slate-500'}">Límite Deuda Pedidos</p>
            <p class="text-xl font-extrabold font-mono ${deudaPed >= limPed ? 'text-rose-700' : 'text-slate-900'} mt-1">${deudaPed} / ${limPed}</p>
            <p class="text-[11px] ${deudaPed >= limPed ? 'text-rose-700 font-bold' : 'text-slate-500'} mt-0.5">${deudaPed >= limPed ? 'Bloqueo suave activo' : 'Operación habilitada'}</p>
          </div>
        </div>

        <div class="space-y-2">
          <h3 class="text-xs font-extrabold uppercase text-slate-500">Historial de Liquidaciones Diarias (${state.liquidacionesDiarias.length})</h3>
          <div class="space-y-2 max-h-60 overflow-y-auto">
            ${state.liquidacionesDiarias.length === 0 ? '<p class="text-xs text-slate-400">Aún no hay cierres diarios guardados. Pulsa "Actualizar Corte Hoy" para generar el soporte actual.</p>' : state.liquidacionesDiarias.map((ld) => `
              <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <p class="font-extrabold text-slate-900">${ld.fecha} &bull; <span class="font-mono">${ld.totalFacturables || 0}</span> pedidos (${ld.totalEntregados || 0} ent. + ${ld.totalNovedadEnSitio || 0} nov.)</p>
                  <p class="text-slate-500">Tarifa aplicada: <strong class="font-mono">${formatCOP(ld.tarifaAplicada || 0)}</strong> ${ld.cumpleMetaVolumen ? '<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">META 100+</span>' : ''}</p>
                </div>
                <div class="flex items-center gap-2">
                  <div class="text-right mr-1">
                    <p class="font-mono font-extrabold text-slate-900">${formatCOP(ld.totalAPagar || 0)}</p>
                    <span class="text-[10px] font-bold px-2 py-0.5 rounded ${ld.estado === 'PAGADA' || ld.estado === 'CUBIERTO_PREPAGO' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}">${ld.estado || 'PENDIENTE'}</span>
                  </div>
                  <button data-csv-liq="${ld.id}" type="button" class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold">CSV</button>
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      </div>

      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-xs font-bold uppercase text-slate-500 mr-1">Periodo:</span>
          ${[{ id: 'dia', label: 'Día' }, { id: 'semana', label: 'Semana' }, { id: 'quincena', label: 'Quincena' }, { id: 'mes', label: 'Mes' }].map((p) => `<button data-corte-period="${p.id}" class="px-3.5 py-2 rounded-xl text-xs font-extrabold transition ${state.cortePeriodo === p.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}">${p.label}</button>`).join('')}
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <select id="emp-corte-driver-select" class="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-800">
            <option value="todos" ${state.corteDriverId === 'todos' ? 'selected' : ''}>Todos</option>
            ${state.domiciliarios.map((d) => `<option value="${d.id}" ${state.corteDriverId === d.id ? 'selected' : ''}>${escapeHtml(d.nombre)}</option>`).join('')}
          </select>
          <button id="emp-btn-new-vale" type="button" class="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold transition">+ Registrar Préstamo / Vale</button>
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        ${driverStats.filter((s) => state.corteDriverId === 'todos' || s.driver.id === state.corteDriverId).map((s) => `
          <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
            <div class="flex items-start justify-between">
              <div><h3 class="text-base font-extrabold text-slate-900">${escapeHtml(s.driver.nombre)}</h3><p class="text-xs text-slate-500">Comisión: <strong>${s.pct}%</strong> &bull; Base: <strong class="font-mono">${formatCOP(s.baseDisp)}</strong></p></div>
              <button data-liquidar-driver="${s.driver.id}" class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold transition">Liquidar / Cerrar Turno</button>
            </div>
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <div class="bg-slate-50 rounded-xl p-2.5 border border-slate-100"><p class="text-[11px] text-slate-500">Completados</p><p class="text-base font-extrabold text-slate-900">${s.orders.length}</p></div>
              <div class="bg-slate-50 rounded-xl p-2.5 border border-slate-100"><p class="text-[11px] text-slate-500">Servicios</p><p class="text-sm font-extrabold font-mono text-slate-900">${formatCOP(s.totalServicios)}</p></div>
              <div class="bg-emerald-50 rounded-xl p-2.5 border border-emerald-100"><p class="text-[11px] text-emerald-700">Ganó Domic.</p><p class="text-sm font-extrabold font-mono text-emerald-700">${formatCOP(s.ganadoDomiciliario)}</p></div>
              <div class="bg-blue-50 rounded-xl p-2.5 border border-blue-100"><p class="text-[11px] text-blue-700">Margen Agencia</p><p class="text-sm font-extrabold font-mono text-blue-700">${formatCOP(s.comisionAgencia)}</p></div>
            </div>
            <div class="bg-slate-900 text-white rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div><p class="text-slate-400">Préstamos: <span class="text-rose-400 font-mono">-${formatCOP(s.prestamosADom)}</span> &bull; Adelantos: <span class="text-emerald-400 font-mono">+${formatCOP(s.adelantosDeDom)}</span></p></div>
              <div class="text-right"><p class="text-[10px] uppercase text-slate-400">Neto a Pagar</p><p class="text-lg font-extrabold font-mono text-emerald-400">${formatCOP(s.netoPagarADom)}</p></div>
            </div>
            <details class="bg-slate-50 rounded-xl border border-slate-200 p-3">
              <summary class="text-xs font-bold text-slate-700 cursor-pointer">Ver Extracto (${s.orders.length} pedidos)</summary>
              <div class="mt-2 space-y-1.5 max-h-48 overflow-y-auto">${s.orders.map((o) => `<div class="flex justify-between text-[11px] bg-white p-2 rounded-lg border"><span><strong>#${o.numeroOrden || o.id.slice(0, 5)}</strong> ${escapeHtml(o.destino?.textoNormalizado || '')}</span><span class="font-mono font-bold">${formatCOP(o.valorEnvio || 0)}</span></div>`).join('') || '<p class="text-xs text-slate-400">Sin pedidos.</p>'}</div>
            </details>
          </div>
        `).join('')}
      </div>

      <!-- Liquidación Nocturna de Restaurantes -->
      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
        <div><h2 class="text-base font-extrabold text-slate-900">Liquidación Nocturna de Restaurantes</h2><p class="text-xs text-slate-500">Liquida los domicilios cobrados por cada restaurante en sus transferencias.</p></div>
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          ${state.restaurantes.map((r) => {
            const domPorPagar = Number(r.domiciliosPorPagarAgencia ?? r.saldoPendienteNoche ?? 0);
            return `
              <div class="p-4 rounded-xl border border-slate-200 bg-slate-50 flex flex-col justify-between gap-3">
                <div>
                  <h4 class="font-extrabold text-sm text-slate-900">${escapeHtml(r.nombre)}</h4>
                  <p class="text-xs text-slate-500 mt-0.5">Comida vendida hoy: <strong class="font-mono">${formatCOP(r.totalVendidoHoy || 0)}</strong></p>
                  <p class="text-xs text-slate-500">Transferencias aprobadas: <strong class="font-mono">${formatCOP(r.totalRecaudadoTransferenciaHoy || 0)}</strong></p>
                  <p class="text-xs text-rose-700 font-bold mt-1">Domicilios por pagar a Agencia: <strong class="font-mono">${formatCOP(domPorPagar)}</strong></p>
                </div>
                <button data-liquidar-rest="${r.id}" ${domPorPagar <= 0 ? 'disabled' : ''} class="w-full py-2 rounded-xl text-xs font-extrabold transition ${domPorPagar > 0 ? 'bg-slate-900 hover:bg-slate-800 text-white' : 'bg-slate-200 text-slate-400 cursor-not-allowed'}">
                  ${domPorPagar > 0 ? `Liquidar Domicilios (${formatCOP(domPorPagar)})` : 'Saldo Domicilios en $0'}
                </button>
              </div>
            `;
          }).join('') || '<p class="text-xs text-slate-400">Sin restaurantes.</p>'}
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <h3 class="text-sm font-extrabold text-slate-900 mb-3">Préstamos y Vales Recientes</h3>
          <div class="space-y-2 max-h-60 overflow-y-auto">${state.vales.map((v) => `<div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex justify-between text-xs"><div><p class="font-bold">${escapeHtml(v.domiciliarioNombre)}</p><p class="text-slate-500">${escapeHtml(v.motivo || '')}</p></div><div class="text-right"><p class="font-mono font-extrabold">${formatCOP(v.monto)}</p><span class="text-[10px] font-bold ${v.liquidado ? 'text-emerald-600' : 'text-amber-600'}">${v.liquidado ? 'Liquidado' : 'Pendiente'}</span></div></div>`).join('') || '<p class="text-xs text-slate-400">Sin vales.</p>'}</div>
        </div>
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
          <h3 class="text-sm font-extrabold text-slate-900 mb-3">Historial de Liquidaciones Internas</h3>
          <div class="space-y-2 max-h-60 overflow-y-auto">${state.liquidaciones.map((l) => `<div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex justify-between text-xs"><div><p class="font-bold">${escapeHtml(l.objetivoNombre)} <span class="uppercase text-[10px] px-1.5 rounded bg-slate-200">${l.tipo}</span></p><p class="text-slate-500">Periodo: ${l.periodo}</p></div><p class="font-mono font-extrabold text-emerald-700">${formatCOP(l.netoFinal || 0)}</p></div>`).join('') || '<p class="text-xs text-slate-400">Sin liquidaciones.</p>'}</div>
        </div>
      </div>
    </div>
  `;

  container.querySelector('#emp-btn-precorte-hoy')?.addEventListener('click', async () => {
    const res = await ejecutarCorteDiarioEmpresa(empresaId, obtenerFechaColombia(), { cierreDefinitivo: false });
    window.showToast(`Pre-corte actualizado: ${res.totalFacturables} pedidos (${formatCOP(res.totalAPagar)}).`, 'success');
  });

  container.querySelector('#emp-btn-recargar-cortes')?.addEventListener('click', () => {
    openEmpresaRechargeModal({
      empresaId,
      empresaNombre: state.empresa?.nombreComercial || 'Mi Agencia',
      saldoActual: Number(state.billing?.saldoCop ?? 0),
      openModalFn: openModal,
      closeModalFn: closeModal
    });
  });

  container.querySelectorAll('[data-csv-liq]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ld = state.liquidacionesDiarias.find((x) => x.id === btn.dataset.csvLiq);
      if (ld) descargarCSVSoporte(ld, state.empresa?.nombreComercial || 'Agencia');
    });
  });

  container.querySelectorAll('[data-corte-period]').forEach((btn) => btn.addEventListener('click', () => { state.cortePeriodo = btn.dataset.cortePeriod; renderCortesTab(container); }));
  container.querySelector('#emp-corte-driver-select').addEventListener('change', (e) => { state.corteDriverId = e.target.value; renderCortesTab(container); });
  container.querySelector('#emp-btn-new-vale').addEventListener('click', () => openNewValeModal({ empresaId, domiciliarios: state.domiciliarios, openModal, closeModal, rootEl }));

  container.querySelectorAll('[data-liquidar-driver]').forEach((btn) => btn.addEventListener('click', async () => {
    const stat = driverStats.find((s) => s.driver.id === btn.dataset.liquidarDriver);
    if (!stat || !confirm(`¿Liquidar corte de ${stat.driver.nombre} por ${formatCOP(stat.netoPagarADom)}?`)) return;
    const liqRef = await addDoc(collection(db, 'empresas', empresaId, 'liquidaciones'), {
      tipo: 'domiciliario', objetivoId: stat.driver.id, objetivoNombre: stat.driver.nombre, periodo: state.cortePeriodo,
      pedidosCount: stat.orders.length, totalServicios: stat.totalServicios, montoComisionDomiciliario: stat.ganadoDomiciliario,
      cruceVales: stat.adelantosDeDom - stat.prestamosADom, netoFinal: stat.netoPagarADom, fecha: serverTimestamp(), creadoPor: currentContext.user.uid
    });
    for (const v of stat.pendingVales) await updateDoc(doc(db, 'empresas', empresaId, 'prestamos_vales', v.id), { liquidado: true, corteId: liqRef.id });
    window.showToast(`Liquidación registrada para ${stat.driver.nombre}.`, 'success');
  }));

  container.querySelectorAll('[data-liquidar-rest]').forEach((btn) => btn.addEventListener('click', async () => {
    const rest = state.restaurantes.find((r) => r.id === btn.dataset.liquidarRest);
    if (!rest) return;
    const monto = Number(rest.domiciliosPorPagarAgencia ?? rest.saldoPendienteNoche ?? 0);
    if (!confirm(`¿Liquidar domicilios de ${rest.nombre} (${formatCOP(monto)})?`)) return;
    await addDoc(collection(db, 'empresas', empresaId, 'liquidaciones'), {
      tipo: 'restaurante', objetivoId: rest.id, objetivoNombre: rest.nombre, periodo: 'nocturna',
      pedidosCount: 0, totalServicios: Number(rest.totalVendidoHoy || 0), netoFinal: monto, fecha: serverTimestamp(), creadoPor: currentContext.user.uid
    });
    await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', rest.id), {
      domiciliosPorPagarAgencia: 0, domiciliosCobradosHoy: 0, saldoPendienteNoche: 0, totalRecaudadoTransferenciaHoy: 0, totalVendidoHoy: 0
    });
    window.showToast(`Restaurante ${rest.nombre} liquidado. Saldo en $0.`, 'success');
  }));
}

function renderUsuariosTab(container) {
  container.innerHTML = `
    <div class="space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
        <div><h2 class="text-base font-extrabold text-slate-900">Equipo, Aliados y Clientes</h2><p class="text-xs text-slate-500">Configura horarios, días de descanso y base operativa.</p></div>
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
                    <p class="font-extrabold text-sm text-slate-900">${escapeHtml(d.nombre)}</p>
                    <p class="text-xs text-slate-500">${d.telefono} &bull; ${d.vehiculo || 'Moto'} (${d.placa || 'N/A'})</p>
                    <p class="text-xs font-bold text-blue-700 mt-1">Comisión: ${d.porcentajeComision || state.empresa?.porcentajeDomiciliarioDefault || 75}% &bull; Base: <span class="font-mono">${formatCOP(getDriverBaseSaldo(d))}</span></p>
                    <p class="text-[11px] text-slate-500 mt-0.5">${formatScheduleBadge(d)}</p>
                  </div>
                  <div class="text-right space-y-1">
                    <span class="block px-2 py-0.5 rounded text-[10px] font-bold uppercase ${d.activo !== false ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">${d.activo !== false ? 'Activo' : 'Inactivo'}</span>
                    <span class="block px-2 py-0.5 rounded text-[10px] font-bold ${elig.eligible ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-800'}">${elig.reason}</span>
                  </div>
                </div>
                <div class="flex flex-wrap gap-1.5 pt-2 border-t border-slate-200/70">
                  <button data-edit-schedule-driver="${d.id}" class="flex-1 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-500">Horario / Base</button>
                  <button data-toggle-user="domiciliario" data-id="${d.id}" class="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold hover:bg-slate-100">${d.activo !== false ? 'Desactivar' : 'Activar'}</button>
                  <button data-wa-share-driver="${d.id}" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-500">WA</button>
                </div>
              </div>
            `;
          }).join('') || '<p class="text-xs text-slate-400">Sin domiciliarios.</p>'}
        </div>
      </div>

      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
        <h3 class="text-sm font-extrabold text-slate-900">Restaurantes Aliados (${state.restaurantes.length})</h3>
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          ${state.restaurantes.map((r) => `
            <div class="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
              <div class="flex items-start justify-between">
                <div>
                  <p class="font-extrabold text-sm text-slate-900">${escapeHtml(r.nombre)}</p>
                  <p class="text-xs text-slate-500">${escapeHtml(r.categoria || 'Comidas')} &bull; ${r.telefono || ''}</p>
                  <p class="text-[11px] text-blue-700 font-semibold mt-0.5">Cuentas banco: ${(r.bancosPago || []).length} &bull; ${escapeHtml(r.horarioAtencion || 'Horario continuo')}</p>
                </div>
                <span class="px-2.5 py-0.5 rounded text-[10px] font-bold uppercase ${r.activo !== false ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">${r.activo !== false ? 'Activo' : 'Inactivo'}</span>
              </div>
              <div class="flex gap-2 pt-2">
                <button data-toggle-user="restaurante" data-id="${r.id}" class="flex-1 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold hover:bg-slate-100">${r.activo !== false ? 'Desactivar' : 'Activar'}</button>
                <button data-wa-share-rest="${r.id}" class="flex-1 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-500">WhatsApp Acceso</button>
              </div>
            </div>
          `).join('') || '<p class="text-xs text-slate-400">Sin restaurantes.</p>'}
        </div>
      </div>

      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
        <h3 class="text-sm font-extrabold text-slate-900">Clientes por Teléfono (${state.clientes.length})</h3>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-50 text-slate-500 uppercase"><tr><th class="p-2.5">Teléfono</th><th class="p-2.5">Nombre</th><th class="p-2.5">Recorridos Sugeridos</th></tr></thead>
            <tbody class="divide-y divide-slate-100">
              ${state.clientes.map((c) => `<tr><td class="p-2.5 font-mono font-bold">${c.telefono}</td><td class="p-2.5">${escapeHtml(c.nombre || 'Cliente')}</td><td class="p-2.5 text-slate-500">${(c.historialRecorridos || []).length}</td></tr>`).join('') || '<tr><td colspan="3" class="p-4 text-center text-slate-400">Sin clientes aún.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  const saveSharePass = (id, pass) => { state.lastCreatedUserShare = state.lastCreatedUserShare || {}; state.lastCreatedUserShare[id] = pass; };
  container.querySelector('#emp-btn-new-rest').addEventListener('click', () => openNewRestauranteModal({ empresaId, empresaNombre: state.empresa?.nombreComercial, openModal, closeModal, rootEl, onCreatedShare: saveSharePass }));
  container.querySelector('#emp-btn-new-driver').addEventListener('click', () => openNewDriverModal({ empresaId, empresa: state.empresa, autoCfg: getAutoConfig(), DIAS_SEMANA, DIAS_LABEL, openModal, closeModal, rootEl, onCreatedShare: saveSharePass }));
  container.querySelectorAll('[data-edit-schedule-driver]').forEach((btn) => btn.addEventListener('click', () => openDriverScheduleBaseModal({
    empresaId, driver: state.domiciliarios.find((d) => d.id === btn.dataset.editScheduleDriver), DIAS_SEMANA, DIAS_LABEL, getDriverBaseSaldo, openModal, closeModal, rootEl
  })));
  container.querySelectorAll('[data-toggle-user]').forEach((btn) => btn.addEventListener('click', async () => {
    const kind = btn.dataset.toggleUser, id = btn.dataset.id;
    if (kind === 'domiciliario') {
      const d = state.domiciliarios.find((x) => x.id === id), next = d.activo === false;
      await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', id), { activo: next });
      await updateDoc(doc(db, 'usuarios', d.uid || id), { activo: next });
    } else {
      const r = state.restaurantes.find((x) => x.id === id), next = r.activo === false;
      await updateDoc(doc(db, 'empresas', empresaId, 'restaurantes', id), { activo: next });
      if (r.uid) await updateDoc(doc(db, 'usuarios', r.uid), { activo: next });
    }
    window.showToast('Estado de usuario actualizado.', 'success');
  }));
  container.querySelectorAll('[data-wa-share-driver]').forEach((btn) => btn.addEventListener('click', () => {
    const d = state.domiciliarios.find((x) => x.id === btn.dataset.waShareDriver);
    shareAccessWhatsApp({ empresaNombre: state.empresa?.nombreComercial, phone: d.telefono, name: d.nombre, email: d.correo || '', pass: state.lastCreatedUserShare?.[d.id] });
  }));
  container.querySelectorAll('[data-wa-share-rest]').forEach((btn) => btn.addEventListener('click', () => {
    const r = state.restaurantes.find((x) => x.id === btn.dataset.waShareRest);
    shareAccessWhatsApp({ empresaNombre: state.empresa?.nombreComercial, phone: r.telefono, name: r.nombre, email: r.correo || '', pass: state.lastCreatedUserShare?.[r.id] });
  }));
}

function renderTarifasTab(container) {
  const tariffs = state.empresa?.tarifas || {};
  const zonas = getConfiguredZones(tariffs);
  const pctDom = Number(state.empresa?.porcentajeDomiciliarioDefault ?? 75);
  const autoCfg = getAutoConfig();
  const tariffCheck = validateCompanyTariffConfig(tariffs, null);

  container.innerHTML = `
    <div class="space-y-6">
      <div class="bg-gradient-to-r from-slate-900 to-blue-900 text-white rounded-2xl p-5 shadow-md flex flex-wrap items-center justify-between gap-4">
        <div>
          <span class="px-2.5 py-0.5 rounded-full bg-white/15 text-[11px] font-extrabold uppercase">Tarifas Propias por Empresa</span>
          <h2 class="text-base sm:text-lg font-extrabold mt-1">Mapa de Zonas, Aledaños y Oficina</h2>
          <p class="text-xs text-slate-200 mt-0.5">
            ${tariffCheck.valid
              ? `Tarifas configuradas (${zonas.length} zonas/aledaños). Puedes editarlas o ubicar tu oficina en el mapa.`
              : '⚠️ Aún faltan campos obligatorios por llenar. Abre el mapa para poner tus propios precios.'}
          </p>
        </div>
        <button id="emp-btn-open-zones-map" type="button" class="px-5 py-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs sm:text-sm font-extrabold shadow-lg transition">
          🗺️ Abrir Mapa de Zonas y Tarifas
        </button>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form id="emp-form-tarifas" class="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-5">
          <div>
            <h2 class="text-base font-extrabold text-slate-900">Tarifas Generales, Recargos & Comisiones</h2>
            <p class="text-xs text-slate-500">Todos los cálculos usan la fórmula única A → B redondeada a $1.000 COP.</p>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Tarifa normal por distancia (COP) *</label>
              <input id="tar-normal" type="number" min="0" step="100" required value="${displayNumOrEmpty(tariffs.tarifaNormal ?? tariffs.baseMinima)}" placeholder="Ingresa valor" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
            </div>
            <div>
              <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Km incluidos en normal *</label>
              <input id="tar-km-normales" type="number" min="0.5" step="0.5" required value="${displayNumOrEmpty(tariffs.kmNormales ?? tariffs.kmBaseIncluidos)}" placeholder="Ej: 2" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
            </div>
            <div>
              <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Recargo pequeño desde oficina (COP) *</label>
              <input id="tar-rec-oficina" type="number" min="0" step="100" required value="${displayNumOrEmpty(tariffs.recargoDesdeOficina)}" placeholder="Ingresa valor" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
            </div>
            <div>
              <label class="block text-xs font-bold uppercase text-slate-500 mb-1">Adicional por km excedente (COP) *</label>
              <input id="tar-adic-km" type="number" min="0" step="50" required value="${displayNumOrEmpty(tariffs.adicionalPorKmExcedente ?? tariffs.kmAdicional)}" placeholder="Ingresa valor" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
            </div>
          </div>

          <div>
            <label class="block text-xs font-bold uppercase text-slate-500 mb-1">% Domiciliario (Agencia = ${100 - pctDom}%) *</label>
            <input id="tar-pct-dom" type="number" min="1" max="99" required value="${pctDom}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" />
          </div>

          <div class="pt-4 border-t border-slate-100 space-y-3">
            <h3 class="text-xs font-extrabold uppercase tracking-wider text-blue-700">Recargos Adicionales Opcionales</h3>
            <div><label class="block text-xs font-bold text-slate-700 mb-1">Valor por parada adicional (COP)</label><input id="tar-extra-parada" type="number" min="0" step="500" value="${displayNumOrEmpty(tariffs.valorParadaAdicional)}" placeholder="Opcional (ej: 0 o tu valor)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" /></div>
            <div><label class="block text-xs font-bold text-slate-700 mb-1">Recargo por carga pesada / cajas (COP)</label><input id="tar-extra-peso" type="number" min="0" step="500" value="${displayNumOrEmpty(tariffs.recargoCargaPesada)}" placeholder="Opcional" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" /></div>
            <div><label class="block text-xs font-bold text-slate-700 mb-1">Recargo por diligencia / compra con espera (COP)</label><input id="tar-extra-espera" type="number" min="0" step="500" value="${displayNumOrEmpty(tariffs.recargoDiligenciaEspera)}" placeholder="Opcional" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" /></div>
          </div>

          <button type="submit" class="w-full sm:w-auto px-5 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold transition">Validar y Guardar Tarifas</button>
        </form>

        <div class="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4 self-start">
          <div class="flex items-center justify-between">
            <div>
              <h2 class="text-base font-extrabold text-slate-900">Zonas y Aledaños (${zonas.length})</h2>
              <p class="text-xs text-slate-500">Se aplican si Punto A o Punto B cae en la zona.</p>
            </div>
            <button id="emp-btn-zones-list-map" type="button" class="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold">Editar en Mapa</button>
          </div>
          <div class="space-y-2 max-h-96 overflow-y-auto">
            ${zonas.length === 0 ? '<p class="text-xs text-slate-400">No hay zonas cargadas. Abre el mapa para sincronizar las del sistema.</p>' : zonas.map((z) => {
              const p = z.tarifaBase ?? z.tarifaFija;
              const hasPrice = p !== null && p !== undefined && p !== '';
              return `
                <div class="p-3 rounded-xl border ${hasPrice ? 'border-slate-200 bg-slate-50' : 'border-amber-300 bg-amber-50'} flex items-center justify-between text-xs">
                  <div>
                    <p class="font-extrabold text-slate-900">${escapeHtml(z.nombre)} <span class="text-[10px] px-1.5 py-0.5 rounded bg-white border">${z.tipo === 'aledano' ? 'Aledaño' : 'Zona'}</span></p>
                    <p class="text-slate-500">${z.poligono?.length >= 3 ? `Polígono ~${z.radioKm || 1.4} km` : `Radio: ${z.radioKm || 1.4} km`} ${z.kmIncluidos ? `• Incluye ${z.kmIncluidos} km` : ''}</p>
                  </div>
                  <span class="font-mono font-extrabold ${hasPrice ? 'text-emerald-700' : 'text-rose-600'}">
                    ${hasPrice ? formatCOP(p) : 'Falta precio'}
                  </span>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </div>

      <form id="emp-form-automatizacion" class="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div><h2 class="text-base font-extrabold text-slate-900">Automatización Operativa (Despacho, Horario, Descanso & Base)</h2></div>
          <span class="px-3 py-1 rounded-full text-xs font-extrabold ${autoCfg.asignacionAutomatica ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}">${autoCfg.asignacionAutomatica ? 'Motor Automático Activo' : 'Motor Pausado'}</span>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <label class="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between cursor-pointer"><span class="font-extrabold">Asignación automática por cola FIFO</span><input id="auto-enabled" type="checkbox" ${autoCfg.asignacionAutomatica ? 'checked' : ''} class="w-4 h-4" /></label>
          <label class="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between cursor-pointer"><span class="font-extrabold">Respetar horario y días de descanso</span><input id="auto-horario" type="checkbox" ${autoCfg.respetarHorarioYDescanso ? 'checked' : ''} class="w-4 h-4" /></label>
          <label class="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between cursor-pointer"><span class="font-extrabold">Exigir base mínima operativa</span><input id="auto-base-req" type="checkbox" ${autoCfg.exigirBaseMinima ? 'checked' : ''} class="w-4 h-4" /></label>
          <label class="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between cursor-pointer"><span class="font-extrabold">Descontar préstamos de la base</span><input id="auto-base-vales" type="checkbox" ${autoCfg.descontarBaseEnPrestamos ? 'checked' : ''} class="w-4 h-4" /></label>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div><label class="block text-xs font-bold uppercase text-slate-500 mb-1">Base Mínima Requerida (COP)</label><input id="auto-base-monto" type="number" min="0" step="1000" value="${autoCfg.baseMinimaRequerida}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" /></div>
          <div><label class="block text-xs font-bold uppercase text-slate-500 mb-1">Intervalo Auto-Despacho (seg)</label><input id="auto-intervalo" type="number" min="5" max="120" value="${autoCfg.reintentoSegundos}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold" /></div>
        </div>
        <button type="submit" class="px-5 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold transition">Guardar Reglas de Automatización</button>
      </form>
    </div>
  `;

  const openMapZones = () => openEmpresaZonesTariffMapModal({ empresaId, empresa: state.empresa, openModal, closeModal, rootEl });
  container.querySelector('#emp-btn-open-zones-map').addEventListener('click', openMapZones);
  container.querySelector('#emp-btn-zones-list-map').addEventListener('click', openMapZones);

  container.querySelector('#emp-form-tarifas').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rawNorm = container.querySelector('#tar-normal').value.trim();
    const rawKm = container.querySelector('#tar-km-normales').value.trim();
    const rawOfic = container.querySelector('#tar-rec-oficina').value.trim();
    const rawAdic = container.querySelector('#tar-adic-km').value.trim();
    const rawParada = container.querySelector('#tar-extra-parada').value.trim();
    const rawPeso = container.querySelector('#tar-extra-peso').value.trim();
    const rawEspera = container.querySelector('#tar-extra-espera').value.trim();

    if (rawNorm === '' || rawKm === '' || rawOfic === '' || rawAdic === '') {
      window.showToast('Debes llenar tarifa normal, km normales, recargo oficina y adicional por km.', 'error');
      return;
    }

    const updatedTariffs = {
      ...tariffs,
      tarifaNormal: Number(rawNorm),
      kmNormales: Number(rawKm),
      recargoDesdeOficina: Number(rawOfic),
      adicionalPorKmExcedente: Number(rawAdic),
      valorParadaAdicional: rawParada !== '' ? Number(rawParada) : null,
      recargoCargaPesada: rawPeso !== '' ? Number(rawPeso) : null,
      recargoDiligenciaEspera: rawEspera !== '' ? Number(rawEspera) : null
    };

    const val = validateCompanyTariffConfig(updatedTariffs, null);
    if (!val.valid) { window.showToast(val.message, 'error'); return; }

    const newPct = Number(container.querySelector('#tar-pct-dom').value);
    await updateDoc(doc(db, 'empresas', empresaId), { tarifas: updatedTariffs, porcentajeDomiciliarioDefault: newPct });
    if (state.empresa?.slug) await setDoc(doc(db, 'agencias_publicas', state.empresa.slug), { tarifas: updatedTariffs }, { merge: true });
    window.showToast('Tarifas propias validadas y guardadas.', 'success');
  });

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
    await updateDoc(doc(db, 'empresas', empresaId), { automatizacion: nextAuto, baseMinimaDomiciliario: nextAuto.baseMinimaRequerida });
    startAutoDispatchLoop();
    window.showToast('Reglas de automatización guardadas.', 'success');
  });
}

function renderMarcaTab(container) {
  const emp = state.empresa || {};
  container.innerHTML = `
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div class="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-5">
        <div><h2 class="text-base font-extrabold text-slate-900">Identidad de Marca, Horario & Facturación</h2><p class="text-xs text-slate-500">Encabezado de facturas marca blanca y enlace para clientes.</p></div>
        <form id="emp-form-marca" class="space-y-4">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div><label class="block text-xs font-bold uppercase text-slate-500 mb-1">Nombre Comercial</label><input id="mrc-nombre" type="text" required value="${escapeHtml(emp.nombreComercial || '')}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold" /></div>
            <div><label class="block text-xs font-bold uppercase text-slate-500 mb-1">NIT / Identificación</label><input id="mrc-nit" type="text" value="${escapeHtml(emp.nit || '')}" placeholder="Ej: 900.123.456-7" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" /></div>
            <div><label class="block text-xs font-bold uppercase text-slate-500 mb-1">WhatsApp Central</label><input id="mrc-wa" type="tel" required value="${emp.whatsappCentral || ''}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" /></div>
            <div><label class="block text-xs font-bold uppercase text-slate-500 mb-1">Color Corporativo</label><input id="mrc-color" type="color" value="${emp.colorPrimario || '#2563EB'}" class="w-full h-10 p-1 rounded-xl border border-slate-200 cursor-pointer" /></div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div><label class="block text-xs font-bold uppercase text-slate-500 mb-1">Dirección de la Agencia</label><input id="mrc-dir" type="text" value="${escapeHtml(emp.direccion || 'Villavicencio, Meta')}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" /></div>
            <div><label class="block text-xs font-bold uppercase text-slate-500 mb-1">Horario de Atención</label><input id="mrc-horario" type="text" value="${escapeHtml(emp.horarioAtencion || '07:00 AM - 10:30 PM')}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" /></div>
          </div>
          <div><label class="block text-xs font-bold uppercase text-slate-500 mb-1">Subir Logo / Ícono</label><input id="mrc-logo-file" type="file" accept="image/*" class="w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:bg-slate-900 file:text-white file:font-bold" /></div>
          <button id="mrc-btn-save" type="submit" class="px-5 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold transition">Guardar Identidad de Marca</button>
        </form>
      </div>

      <div class="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm self-start space-y-4">
        <div id="emp-bancos-manager"></div>
      </div>
    </div>
  `;

  renderCompanyBankAccountsManager(container.querySelector('#emp-bancos-manager'), {
    bancos: emp.bancosPago || [],
    onChange: async (updatedBancos) => {
      await updateDoc(doc(db, 'empresas', empresaId), { bancosPago: updatedBancos });
      if (emp.slug) await setDoc(doc(db, 'agencias_publicas', emp.slug), { bancosPago: updatedBancos }, { merge: true });
      window.showToast('Cuentas bancarias guardadas.', 'success');
    }
  });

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
        horarioAtencion: container.querySelector('#mrc-horario').value.trim(),
        logoUrl, iconoUrl: logoUrl
      };
      await updateDoc(doc(db, 'empresas', empresaId), updates);
      if (emp.slug) await setDoc(doc(db, 'agencias_publicas', emp.slug), {
        nombreComercial: updates.nombreComercial, whatsappCentral: updates.whatsappCentral, colorPrimario: updates.colorPrimario, horarioAtencion: updates.horarioAtencion, logoUrl, iconoUrl: logoUrl
      }, { merge: true });
      applyCompanyManifest({ ...emp, ...updates });
      window.showToast('Marca, horario y facturación actualizados.', 'success');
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
  card.classList.remove('max-w-4xl');
  card.classList.add('max-w-2xl');
  card.innerHTML = html;
  backdrop.classList.remove('hidden');
  card.querySelectorAll('[data-close-emp-modal]').forEach((b) => b.addEventListener('click', closeModal));
}

function closeModal() {
  if (typeof activeLiveCleanup === 'function') {
    try { activeLiveCleanup(); } catch {}
    activeLiveCleanup = null;
  }
  const backdrop = rootEl.querySelector('#emp-modal-backdrop');
  if (backdrop) backdrop.classList.add('hidden');
}
