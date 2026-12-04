import {
  db,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  addDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  runTransaction,
  createSecondaryAuthUser,
  logoutCurrentUser,
  formatCOP,
  slugify
} from './firebase-config.js';
import {
  BANK_OPTIONS,
  fetchPlatformPaymentMethods,
  savePlatformPaymentMethods
} from './company-payments.js';
import {
  openSuperAdminZonesMapModal,
  fetchGlobalZonasVillavicencio
} from './superadmin-zones.js';
import { EMPTY_TARIFF_CONFIG } from './tariff-engine.js';
import {
  normalizarConfigBilling,
  ejecutarCorteDiarioEmpresa,
  aplicarRecargaManual,
  marcarLiquidacionPagada,
  obtenerHistorialLiquidacionesDiarias,
  obtenerFechaColombia,
  descargarCSVSoporte
} from './billing-engine.js';

let rootEl = null;
let currentContext = null;
let unsubEmpresas = null;
let unsubCajeros = null;
let unsubAuditOrders = null;
let unsubAuditDrivers = null;

const state = {
  empresas: [],
  billingMap: {},
  activityMap: {},
  cajeros: [],
  filterEstado: 'todas',
  searchQuery: '',
  activeTab: 'empresas',
  lastCreatedCredentials: {},
  isReconciling: false
};

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function initSuperAdminPanel(container, context) {
  rootEl = container;
  currentContext = context;
  renderBaseShell();
  bindBaseEvents();
  startRealtimeListeners();
}

function isSuperAdminRole() {
  return currentContext?.rol === 'superadmin';
}

function getNormalizedBilling(empId) {
  return normalizarConfigBilling(state.billingMap[empId] || {});
}

function renderBaseShell() {
  const roleLabel = isSuperAdminRole() ? 'SUPERADMIN • Control Maestro' : 'CAJERO DE PLATAFORMA • Caja & Recargas';

  rootEl.innerHTML = `
    <div class="min-h-screen bg-[#090D16] text-slate-100 flex flex-col">
      <header class="sticky top-0 z-30 bg-[#090D16]/90 backdrop-blur-md border-b border-slate-800/90 px-4 sm:px-8 py-4">
        <div class="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <div class="flex items-center gap-3.5">
            <div class="w-11 h-11 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-700 flex items-center justify-center shadow-lg shadow-blue-900/30 font-extrabold text-lg">
              SA
            </div>
            <div>
              <div class="flex items-center gap-2">
                <h1 class="text-lg sm:text-xl font-extrabold tracking-tight text-white">Centro de Administración</h1>
                <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                  <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span> En vivo
                </span>
              </div>
              <p class="text-xs text-slate-400 font-medium">${roleLabel} &bull; ${escapeHtml(currentContext?.profile?.nombre || currentContext?.profile?.correo || '')}</p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2.5">
            <button id="sa-btn-sync-billing" type="button" class="px-3.5 py-2.5 rounded-xl bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs sm:text-sm font-bold transition">
              Conciliar Cortes Hoy
            </button>
            ${isSuperAdminRole() ? `
              <button id="sa-btn-zones-map" type="button" class="px-3.5 py-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 text-xs sm:text-sm font-bold transition">
                Sectorización Mapa
              </button>
              <button id="sa-btn-payment-methods" type="button" class="px-3.5 py-2.5 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs sm:text-sm font-bold transition">
                Bancos de Recarga
              </button>
              <button id="sa-btn-open-new-cajero" type="button" class="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white text-xs sm:text-sm font-bold transition">
                + Agregar Cajero
              </button>
              <button id="sa-btn-open-new-empresa" type="button" class="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs sm:text-sm font-extrabold shadow-lg shadow-blue-600/25 transition">
                + Registrar Gerente / Empresa
              </button>
            ` : ''}
            <button id="sa-btn-logout" type="button" class="px-3.5 py-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs sm:text-sm font-bold transition">
              Salir
            </button>
          </div>
        </div>
      </header>

      <div class="max-w-7xl w-full mx-auto px-4 sm:px-8 py-6 space-y-6 flex-1">
        <div id="sa-kpis-grid" class="grid grid-cols-2 lg:grid-cols-4 gap-4"></div>

        <div class="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-3">
          <div class="flex items-center gap-2">
            <button data-sa-tab="empresas" class="sa-tab-btn px-4 py-2 rounded-xl text-sm font-bold bg-blue-600 text-white transition">
              Gerentes y Empresas
            </button>
            ${isSuperAdminRole() ? `
              <button data-sa-tab="cajeros" class="sa-tab-btn px-4 py-2 rounded-xl text-sm font-bold bg-[#111827] text-slate-400 hover:text-white border border-slate-800 transition">
                Cajeros de Plataforma
              </button>
            ` : ''}
          </div>

          <div id="sa-empresas-controls" class="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
            <input id="sa-search-input" type="search" placeholder="Buscar gerente, empresa, código o correo..." class="flex-1 sm:w-72 px-4 py-2.5 rounded-xl bg-[#111827] border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500" />
            <div class="flex items-center gap-1.5 bg-[#111827] p-1 rounded-xl border border-slate-800">
              <button data-sa-filter="todas" class="sa-filter-btn px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-800 text-white">Todas</button>
              <button data-sa-filter="activas" class="sa-filter-btn px-3 py-1.5 rounded-lg text-xs font-bold text-slate-400 hover:text-white">Activas</button>
              <button data-sa-filter="mora" class="sa-filter-btn px-3 py-1.5 rounded-lg text-xs font-bold text-amber-400 hover:text-amber-300">Mora / Alerta</button>
              <button data-sa-filter="suspendidas" class="sa-filter-btn px-3 py-1.5 rounded-lg text-xs font-bold text-slate-400 hover:text-white">Suspendidas</button>
            </div>
          </div>
        </div>

        <div id="sa-view-empresas" class="grid grid-cols-1 lg:grid-cols-2 gap-5"></div>
        <div id="sa-view-cajeros" class="hidden grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"></div>
      </div>

      <div id="sa-modal-backdrop" class="hidden fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
        <div id="sa-modal-card" class="bg-[#111827] border border-slate-800 rounded-2xl max-w-3xl w-full shadow-2xl overflow-hidden my-auto"></div>
      </div>
    </div>
  `;
}

function bindBaseEvents() {
  rootEl.querySelector('#sa-btn-logout').addEventListener('click', async () => {
    cleanupListeners();
    await logoutCurrentUser();
    window.AppRouter.showAuth();
  });

  rootEl.querySelector('#sa-btn-sync-billing').addEventListener('click', async () => {
    await reconcileAllCompaniesBilling(true);
  });

  if (isSuperAdminRole()) {
    rootEl.querySelector('#sa-btn-zones-map').addEventListener('click', () => {
      openSuperAdminZonesMapModal({ openModal, closeModal, rootEl });
    });
    rootEl.querySelector('#sa-btn-payment-methods').addEventListener('click', openPlatformPaymentMethodsModal);
    rootEl.querySelector('#sa-btn-open-new-empresa').addEventListener('click', () => openEmpresaFormModal(null));
    rootEl.querySelector('#sa-btn-open-new-cajero').addEventListener('click', () => openCajeroFormModal());
  }

  rootEl.querySelectorAll('.sa-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.saTab;
      rootEl.querySelectorAll('.sa-tab-btn').forEach((b) => {
        b.className = b.dataset.saTab === state.activeTab
          ? 'sa-tab-btn px-4 py-2 rounded-xl text-sm font-bold bg-blue-600 text-white transition'
          : 'sa-tab-btn px-4 py-2 rounded-xl text-sm font-bold bg-[#111827] text-slate-400 hover:text-white border border-slate-800 transition';
      });
      const isEmp = state.activeTab === 'empresas';
      rootEl.querySelector('#sa-view-empresas').classList.toggle('hidden', !isEmp);
      rootEl.querySelector('#sa-empresas-controls').classList.toggle('hidden', !isEmp);
      rootEl.querySelector('#sa-view-cajeros').classList.toggle('hidden', isEmp);
    });
  });

  rootEl.querySelector('#sa-search-input').addEventListener('input', (e) => {
    state.searchQuery = e.target.value.trim().toLowerCase();
    renderEmpresasGrid();
  });

  rootEl.querySelectorAll('.sa-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filterEstado = btn.dataset.saFilter;
      rootEl.querySelectorAll('.sa-filter-btn').forEach((b) => {
        b.className = b.dataset.saFilter === state.filterEstado
          ? 'sa-filter-btn px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-800 text-white'
          : 'sa-filter-btn px-3 py-1.5 rounded-lg text-xs font-bold text-slate-400 hover:text-white';
      });
      renderEmpresasGrid();
    });
  });
}

function cleanupListeners() {
  if (unsubEmpresas) unsubEmpresas();
  if (unsubCajeros) unsubCajeros();
  if (unsubAuditOrders) unsubAuditOrders();
  if (unsubAuditDrivers) unsubAuditDrivers();
}

function startRealtimeListeners() {
  cleanupListeners();

  unsubEmpresas = onSnapshot(query(collection(db, 'empresas'), orderBy('creadoEn', 'desc')), async (snap) => {
    state.empresas = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    await loadBillingAndActivityForEmpresas();
    renderKPIs();
    renderEmpresasGrid();
  }, (err) => {
    console.error('Error leyendo empresas:', err);
    window.showToast('Error cargando empresas en tiempo real.', 'error');
  });

  if (isSuperAdminRole()) {
    unsubCajeros = onSnapshot(
      query(collection(db, 'plataforma_staff'), where('rol', '==', 'cajero_plataforma')),
      (snap) => {
        state.cajeros = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderCajerosGrid();
      }
    );
  }
}

async function loadBillingAndActivityForEmpresas() {
  await Promise.all(
    state.empresas.map(async (emp) => {
      try {
        const billSnap = await getDoc(doc(db, 'empresas', emp.id, 'privado_plataforma', 'billing'));
        state.billingMap[emp.id] = billSnap.exists() ? billSnap.data() : {};

        const [ordersSnap, driversSnap, restSnap] = await Promise.all([
          getDocs(query(collection(db, 'empresas', emp.id, 'pedidos'), limit(80))),
          getDocs(collection(db, 'empresas', emp.id, 'domiciliarios')),
          getDocs(collection(db, 'empresas', emp.id, 'restaurantes'))
        ]);

        const orders = ordersSnap.docs.map((d) => d.data());
        const drivers = driversSnap.docs.map((d) => d.data());
        const rests = restSnap.docs.map((d) => d.data());

        state.activityMap[emp.id] = {
          pedidosRecientes: orders.length,
          entregados: orders.filter((o) => ['entregado', 'novedad_en_sitio'].includes(String(o.estado || '').toLowerCase())).length,
          activosAhora: orders.filter((o) => !['entregado', 'novedad_en_sitio', 'cancelado', 'rechazado', 'borrador'].includes(String(o.estado || '').toLowerCase())).length,
          domiciliariosConectados: drivers.filter((dr) => dr.estadoTurno === 'conectado' || dr.estadoTurno === 'en_servicio').length,
          domiciliariosTotal: drivers.length,
          restaurantesTotal: rests.length
        };
      } catch (err) {
        console.warn('Resumen empresa:', emp.id, err.message);
      }
    })
  );
}

function isNearOrInMora(emp, cfg) {
  if (!cfg || emp.estado === 'suspendida') return false;
  if (emp.bloqueado_por_mora === true || cfg.bloqueado_por_mora === true) return true;
  if (cfg.modalidad === 'membresia_semanal') {
    const vence = cfg.membresiaVence?.toDate ? cfg.membresiaVence.toDate() : (cfg.membresiaVence ? new Date(cfg.membresiaVence) : null);
    if (!vence) return true;
    return ((vence.getTime() - Date.now()) / 86400000) <= 2;
  }
  return cfg.pedidosDeuda >= Math.max(1, cfg.limiteDeudaPedidos - 3);
}

function renderKPIs() {
  const total = state.empresas.length;
  const activas = state.empresas.filter((e) => e.estado === 'activa').length;
  const suspendidas = state.empresas.filter((e) => e.estado === 'suspendida').length;
  const enAlerta = state.empresas.filter((e) => isNearOrInMora(e, getNormalizedBilling(e.id))).length;

  rootEl.querySelector('#sa-kpis-grid').innerHTML = `
    <div class="bg-[#111827] border border-slate-800 rounded-2xl p-4 sm:p-5">
      <p class="text-xs font-bold uppercase tracking-wider text-slate-400">Empresas Registradas</p>
      <p class="text-2xl sm:text-3xl font-extrabold text-white mt-1">${total}</p>
      <p class="text-xs text-slate-500 mt-1">Agencias multi-empresa aisladas</p>
    </div>
    <div class="bg-[#111827] border border-slate-800 rounded-2xl p-4 sm:p-5">
      <p class="text-xs font-bold uppercase tracking-wider text-emerald-400">Operando Activas</p>
      <p class="text-2xl sm:text-3xl font-extrabold text-emerald-400 mt-1">${activas}</p>
      <p class="text-xs text-slate-500 mt-1">Acceso operativo habilitado</p>
    </div>
    <div class="bg-[#111827] border border-slate-800 rounded-2xl p-4 sm:p-5">
      <p class="text-xs font-bold uppercase tracking-wider text-amber-400">Mora / Bloqueo Suave</p>
      <p class="text-2xl sm:text-3xl font-extrabold text-amber-400 mt-1">${enAlerta}</p>
      <p class="text-xs text-slate-500 mt-1">Deuda >= 7 o tope 10 pedidos</p>
    </div>
    <div class="bg-[#111827] border border-slate-800 rounded-2xl p-4 sm:p-5">
      <p class="text-xs font-bold uppercase tracking-wider text-rose-400">Suspendidas</p>
      <p class="text-2xl sm:text-3xl font-extrabold text-rose-400 mt-1">${suspendidas}</p>
      <p class="text-xs text-slate-500 mt-1">Desactivadas manualmente</p>
    </div>
  `;
}

function renderEmpresasGrid() {
  const container = rootEl.querySelector('#sa-view-empresas');
  const filtered = state.empresas.filter((emp) => {
    const cfg = getNormalizedBilling(emp.id);
    if (state.filterEstado === 'activas' && emp.estado !== 'activa') return false;
    if (state.filterEstado === 'suspendidas' && emp.estado !== 'suspendida') return false;
    if (state.filterEstado === 'mora' && !isNearOrInMora(emp, cfg)) return false;

    if (state.searchQuery) {
      const hay = `${emp.nombreComercial} ${emp.gerenteNombre} ${emp.gerenteCorreo} ${emp.codigoCorto} ${emp.slug} ${emp.telefono}`.toLowerCase();
      if (!hay.includes(state.searchQuery)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `<div class="col-span-full bg-[#111827] border border-slate-800 rounded-2xl p-10 text-center"><p class="text-slate-400 font-semibold">No hay gerentes o empresas que coincidan.</p></div>`;
    return;
  }

  container.innerHTML = filtered.map((emp) => {
    const cfg = getNormalizedBilling(emp.id);
    const act = state.activityMap[emp.id] || { activosAhora: 0, entregados: 0, domiciliariosConectados: 0, domiciliariosTotal: 0, restaurantesTotal: 0 };
    const isSuspended = emp.estado === 'suspendida';
    const isBloqueoSuave = !isSuspended && (emp.bloqueado_por_mora === true || cfg.bloqueado_por_mora === true);
    const nearLimit = isNearOrInMora(emp, cfg);

    const venceDate = cfg.membresiaVence?.toDate ? cfg.membresiaVence.toDate() : (cfg.membresiaVence ? new Date(cfg.membresiaVence) : null);
    const diasRestantes = venceDate ? Math.ceil((venceDate.getTime() - Date.now()) / 86400000) : 0;

    const statusBadge = isSuspended
      ? '<span class="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-rose-500/15 text-rose-400 border border-rose-500/30">SUSPENDIDA</span>'
      : isBloqueoSuave
        ? `<span class="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-amber-500/20 text-amber-300 border border-amber-500/40">BLOQUEO MORA (${cfg.pedidosDeuda}/${cfg.limiteDeudaPedidos})</span>`
        : nearLimit
          ? `<span class="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-amber-500/15 text-amber-300 border border-amber-500/30">CERCA LÍMITE (${cfg.pedidosDeuda}/${cfg.limiteDeudaPedidos})</span>`
          : '<span class="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">ACTIVA</span>';

    const billingInfoHtml = cfg.modalidad === 'membresia_semanal'
      ? `
        <div class="bg-[#090D16] border border-slate-800 rounded-xl p-3 flex items-center justify-between">
          <div>
            <p class="text-[11px] font-bold uppercase text-indigo-400">Modo Membresía Semanal</p>
            <p class="text-sm font-bold text-white mt-0.5">${venceDate ? `Vence: ${venceDate.toLocaleDateString('es-CO')} (${diasRestantes} días)` : 'Sin membresía activa'}</p>
          </div>
          <span class="font-mono text-xs px-2 py-1 rounded bg-indigo-500/10 text-indigo-300 border border-indigo-500/20">7 DÍAS</span>
        </div>
      `
      : `
        <div class="bg-[#090D16] border border-slate-800 rounded-xl p-3 flex items-center justify-between gap-2">
          <div>
            <p class="text-[11px] font-bold uppercase text-blue-400">Base: ${formatCOP(cfg.tarifaBase)} &bull; Meta ${cfg.metaVolumen}+: ${formatCOP(cfg.tarifaVolumen)}</p>
            <p class="text-lg font-extrabold font-mono ${cfg.saldoCop < 0 ? 'text-amber-400' : 'text-emerald-400'}">${formatCOP(cfg.saldoCop)}</p>
          </div>
          <div class="text-right">
            <p class="text-[11px] text-slate-400">Deuda (máx ${cfg.limiteDeudaPedidos} ped.)</p>
            <p class="font-mono text-xs font-bold ${cfg.pedidosDeuda >= cfg.limiteDeudaPedidos ? 'text-rose-400' : 'text-slate-200'}">
              ${cfg.pedidosDeuda} / ${cfg.limiteDeudaPedidos} (${formatCOP(cfg.saldoNegativoLimite)})
            </p>
          </div>
        </div>
      `;

    return `
      <article class="bg-[#111827] border ${isSuspended ? 'border-rose-500/40' : isBloqueoSuave ? 'border-amber-500/60' : nearLimit ? 'border-amber-500/30' : 'border-slate-800'} rounded-2xl p-5 flex flex-col gap-4 shadow-xl">
        <div class="flex items-start justify-between gap-3">
          <div class="flex items-center gap-3">
            <div class="w-12 h-12 rounded-xl flex items-center justify-center font-extrabold text-white text-base shadow-md overflow-hidden" style="background-color: ${emp.colorPrimario || '#2563EB'}">
              ${emp.logoUrl ? `<img src="${emp.logoUrl}" alt="" class="w-full h-full object-cover" />` : escapeHtml((emp.nombreComercial || 'AG').slice(0, 2).toUpperCase())}
            </div>
            <div>
              <h3 class="text-base sm:text-lg font-extrabold text-white leading-tight">${escapeHtml(emp.nombreComercial)}</h3>
              <p class="text-xs text-slate-400 mt-0.5">Gerente: <span class="text-slate-200 font-semibold">${escapeHtml(emp.gerenteNombre)}</span> &bull; ${escapeHtml(emp.gerenteCorreo)}</p>
              <div class="flex flex-wrap items-center gap-2 mt-1">
                <span class="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-800 text-slate-300">Código: ${escapeHtml(emp.codigoCorto)}</span>
                <span class="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-800 text-blue-300">?agencia=${escapeHtml(emp.slug)}</span>
              </div>
            </div>
          </div>
          ${statusBadge}
        </div>

        ${billingInfoHtml}

        <div class="grid grid-cols-3 gap-2 text-center">
          <div class="bg-[#090D16] border border-slate-800/80 rounded-xl py-2 px-2">
            <p class="text-[11px] text-slate-400">Pedidos Activos</p>
            <p class="text-base font-extrabold text-white">${act.activosAhora} <span class="text-[11px] text-slate-500 font-normal">/ ${act.entregados} fact.</span></p>
          </div>
          <div class="bg-[#090D16] border border-slate-800/80 rounded-xl py-2 px-2">
            <p class="text-[11px] text-slate-400">Domiciliarios</p>
            <p class="text-base font-extrabold text-emerald-400">${act.domiciliariosConectados} <span class="text-[11px] text-slate-500 font-normal">/ ${act.domiciliariosTotal}</span></p>
          </div>
          <div class="bg-[#090D16] border border-slate-800/80 rounded-xl py-2 px-2">
            <p class="text-[11px] text-slate-400">Restaurantes</p>
            <p class="text-base font-extrabold text-blue-400">${act.restaurantesTotal}</p>
          </div>
        </div>

        <div class="flex flex-wrap gap-2 pt-1">
          <button data-action="recargar" data-id="${emp.id}" class="flex-1 min-w-[125px] py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold transition">+ Recargar Caja</button>
          <button data-action="liquidaciones" data-id="${emp.id}" class="flex-1 min-w-[140px] py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold transition">Liquidaciones & CSV</button>
          <button data-action="renovar" data-id="${emp.id}" class="py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold transition">Membresía +7d</button>
          <button data-action="copiar" data-id="${emp.id}" class="py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition">Credenciales</button>
          ${isSuperAdminRole() ? `
            <button data-action="auditar" data-id="${emp.id}" class="py-2.5 px-3 rounded-xl bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/30 text-blue-300 text-xs font-bold transition">Auditar En Vivo</button>
            <button data-action="editar" data-id="${emp.id}" class="py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition">Editar / Tarifas</button>
            <button data-action="toggle-estado" data-id="${emp.id}" class="py-2.5 px-3 rounded-xl ${isSuspended ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : 'bg-rose-500/15 text-rose-300 border-rose-500/30'} border text-xs font-bold transition">
              ${isSuspended ? 'Activar' : 'Suspender'}
            </button>
          ` : ''}
        </div>
      </article>
    `;
  }).join('');

  container.querySelectorAll('button[data-action]').forEach((btn) => {
    btn.addEventListener('click', () => handleEmpresaAction(btn.dataset.action, btn.dataset.id));
  });
}

function renderCajerosGrid() {
  const container = rootEl.querySelector('#sa-view-cajeros');
  if (!container) return;

  if (state.cajeros.length === 0) {
    container.innerHTML = `<div class="col-span-full bg-[#111827] border border-slate-800 rounded-2xl p-8 text-center"><p class="text-slate-400 font-semibold">No hay cajeros registrados aún.</p></div>`;
    return;
  }

  container.innerHTML = state.cajeros.map((c) => `
    <div class="bg-[#111827] border border-slate-800 rounded-2xl p-5 flex flex-col justify-between gap-4">
      <div>
        <div class="flex items-center justify-between">
          <h4 class="font-extrabold text-white text-base">${escapeHtml(c.nombre)}</h4>
          <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold ${c.activo !== false ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'}">
            ${c.activo !== false ? 'Activo' : 'Inactivo'}
          </span>
        </div>
        <p class="text-xs text-slate-400 mt-1">${escapeHtml(c.correo)}</p>
        <p class="text-[11px] text-slate-500 mt-2">Permisos: Recargas manuales, marcar liquidaciones pagadas y renovaciones.</p>
      </div>
      <button data-cajero-toggle="${c.id}" class="w-full py-2 rounded-xl border text-xs font-bold transition ${c.activo !== false ? 'border-rose-500/30 text-rose-300 hover:bg-rose-500/10' : 'border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10'}">
        ${c.activo !== false ? 'Desactivar Cajero' : 'Activar Cajero'}
      </button>
    </div>
  `).join('');

  container.querySelectorAll('button[data-cajero-toggle]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.cajeroToggle;
      const target = state.cajeros.find((c) => c.id === id);
      if (!target) return;
      await updateDoc(doc(db, 'plataforma_staff', id), { activo: target.activo === false });
      window.showToast('Estado del cajero actualizado.', 'success');
    });
  });
}

async function handleEmpresaAction(action, empresaId) {
  const emp = state.empresas.find((e) => e.id === empresaId);
  if (!emp) return;

  if (action === 'recargar') openRecargarModal(emp);
  else if (action === 'liquidaciones') openLiquidacionesEmpresaModal(emp);
  else if (action === 'renovar') await renovarMembresia7Dias(emp);
  else if (action === 'copiar') await copiarCredencialesEmpresa(emp);
  else if (action === 'editar') openEmpresaFormModal(emp);
  else if (action === 'toggle-estado') await setEmpresaEstado(emp, emp.estado === 'suspendida' ? 'activa' : 'suspendida');
  else if (action === 'auditar') openAuditModal(emp);
}

async function setEmpresaEstado(emp, nextEstado) {
  await updateDoc(doc(db, 'empresas', emp.id), { estado: nextEstado });
  if (emp.slug) await setDoc(doc(db, 'agencias_publicas', emp.slug), { activa: nextEstado === 'activa' }, { merge: true });
  window.showToast(`Empresa ${emp.nombreComercial} marcada como ${nextEstado.toUpperCase()}.`, 'success');
}

async function copiarCredencialesEmpresa(emp) {
  const baseUrl = `${window.location.origin}${window.location.pathname}`;
  const clientLink = `${baseUrl}?agencia=${emp.slug}`;
  const savedPass = state.lastCreatedCredentials[emp.id]?.password;
  const text = [
    `Acceso Operativo - ${emp.nombreComercial}`,
    `Portal: ${baseUrl}`,
    `Usuario / Correo: ${emp.gerenteCorreo}`,
    savedPass ? `Contraseña asignada: ${savedPass}` : `Contraseña: (la asignada en el registro)`,
    `Enlace directo para Clientes (${emp.nombreComercial}): ${clientLink}`,
    `Código corto de agencia: ${emp.codigoCorto}`
  ].join('\n');

  try {
    await navigator.clipboard.writeText(text);
    window.showToast('Credenciales y enlace copiados al portapapeles.', 'success');
  } catch {
    prompt('Copia las credenciales:', text);
  }
}

async function renovarMembresia7Dias(emp) {
  const billRef = doc(db, 'empresas', emp.id, 'privado_plataforma', 'billing');
  const movCol = collection(db, 'empresas', emp.id, 'privado_plataforma', 'billing', 'movimientos');

  let nuevaFechaStr = '';
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(billRef);
    const data = snap.exists() ? snap.data() : {};
    const cfg = normalizarConfigBilling(data);
    const now = new Date();
    const currentExp = data.membresiaVence?.toDate ? data.membresiaVence.toDate() : (data.membresiaVence ? new Date(data.membresiaVence) : now);
    const baseDate = currentExp > now ? currentExp : now;
    const nextExp = new Date(baseDate.getTime() + 7 * 86400000);
    nuevaFechaStr = nextExp.toLocaleDateString('es-CO');

    tx.set(billRef, {
      ...data,
      modeloCobro: 'membresia_semanal',
      modoCobro: 'membresia_semanal',
      tarifaBase: cfg.tarifaBase,
      tarifaVolumen: cfg.tarifaVolumen,
      metaVolumen: cfg.metaVolumen,
      limiteDeudaPedidos: cfg.limiteDeudaPedidos,
      bloqueado_por_mora: false,
      membresiaVence: nextExp,
      ultimaRecarga: serverTimestamp()
    }, { merge: true });
  });

  await updateDoc(doc(db, 'empresas', emp.id), { bloqueado_por_mora: false });
  await addDoc(movCol, {
    tipo: 'renovacion_membresia_7d',
    monto: 0,
    nota: `Renovación semanal (+7 días hasta ${nuevaFechaStr})`,
    cajeroUid: currentContext.user.uid,
    cajeroNombre: currentContext.profile?.nombre || currentContext.profile?.correo,
    fecha: serverTimestamp()
  });

  if (emp.estado === 'suspendida') await setEmpresaEstado(emp, 'activa');
  await loadBillingAndActivityForEmpresas();
  renderKPIs();
  renderEmpresasGrid();
  window.showToast(`Membresía renovada +7 días (vence ${nuevaFechaStr}).`, 'success');
}

function openModal(htmlContent) {
  const backdrop = rootEl.querySelector('#sa-modal-backdrop');
  const card = rootEl.querySelector('#sa-modal-card');
  card.classList.remove('max-w-5xl');
  card.classList.add('max-w-3xl');
  card.innerHTML = htmlContent;
  backdrop.classList.remove('hidden');
  card.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', closeModal));
}

function closeModal() {
  if (unsubAuditOrders) { unsubAuditOrders(); unsubAuditOrders = null; }
  if (unsubAuditDrivers) { unsubAuditDrivers(); unsubAuditDrivers = null; }
  rootEl.querySelector('#sa-modal-backdrop').classList.add('hidden');
}

async function openLiquidacionesEmpresaModal(emp) {
  let historial = await obtenerHistorialLiquidacionesDiarias(emp.id);
  const cfg = getNormalizedBilling(emp.id);
  const hoyStr = obtenerFechaColombia();

  const renderLiqModal = () => {
    openModal(`
      <div class="p-6 space-y-4">
        <div class="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <h3 class="text-lg font-extrabold text-white">Liquidaciones Diarias & CSV &bull; ${escapeHtml(emp.nombreComercial)}</h3>
            <p class="text-xs text-slate-400">
              Base: <strong class="text-white">${formatCOP(cfg.tarifaBase)}</strong> &bull;
              Meta ${cfg.metaVolumen}+: <strong class="text-emerald-400">${formatCOP(cfg.tarifaVolumen)}</strong> &bull;
              Deuda actual: <strong class="${cfg.pedidosDeuda >= cfg.limiteDeudaPedidos ? 'text-rose-400' : 'text-amber-300'}">${cfg.pedidosDeuda}/${cfg.limiteDeudaPedidos} pedidos</strong>
            </p>
          </div>
          <button data-close-modal class="text-slate-400 hover:text-white text-xl font-bold">&times;</button>
        </div>

        <div class="bg-[#090D16] border border-slate-800 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex items-center gap-2">
            <label class="text-slate-400 font-bold">Fecha corte:</label>
            <input id="sal-fecha-corte" type="date" value="${hoyStr}" class="px-2.5 py-1.5 rounded-lg bg-[#111827] border border-slate-700 text-white font-mono" />
          </div>
          <div class="flex flex-wrap gap-2">
            <button id="sal-btn-precorte" type="button" class="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold">Pre-calcular Fecha</button>
            <button id="sal-btn-cerrar-corte" type="button" class="px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-extrabold">Cerrar Corte Definitivo</button>
          </div>
        </div>

        <div class="space-y-2 max-h-96 overflow-y-auto pr-1">
          ${historial.length === 0 ? '<p class="text-xs text-slate-400 text-center py-6">Sin liquidaciones diarias registradas aún. Pulsa "Pre-calcular Fecha" o "Cerrar Corte Definitivo".</p>' : historial.map((ld) => {
            const isPagada = ld.estado === 'PAGADA';
            return `
              <div class="p-3.5 rounded-xl bg-[#090D16] border ${isPagada ? 'border-emerald-500/30' : 'border-slate-800'} flex flex-wrap items-center justify-between gap-3 text-xs">
                <div class="space-y-0.5">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="font-mono font-extrabold text-sm text-white">${ld.fecha}</span>
                    <span class="px-2 py-0.5 rounded font-bold text-[10px] ${isPagada ? 'bg-emerald-500/20 text-emerald-300' : ld.estado === 'CUBIERTO_PREPAGO' ? 'bg-blue-500/20 text-blue-300' : 'bg-amber-500/20 text-amber-300'}">${ld.estado || 'PENDIENTE'}</span>
                    ${ld.cumpleMetaVolumen ? `<span class="px-2 py-0.5 rounded bg-emerald-600 text-white font-extrabold text-[10px]">META ${ld.metaVolumen}+ → ${formatCOP(ld.tarifaAplicada)}</span>` : ''}
                  </div>
                  <p class="text-slate-400">
                    Entregados: <strong class="text-slate-200">${ld.totalEntregados || 0}</strong> &bull;
                    Novedad sitio: <strong class="text-slate-200">${ld.totalNovedadEnSitio || 0}</strong> &bull;
                    No facturables ($0): <strong class="text-slate-400">${ld.totalNoFacturables || 0}</strong>
                  </p>
                  <p class="text-slate-400">
                    Facturables: <strong class="text-white">${ld.totalFacturables || 0}</strong> &times; <span class="font-mono text-blue-300">${formatCOP(ld.tarifaAplicada || 0)}</span>
                    = <strong class="font-mono text-emerald-400 text-sm">${formatCOP(ld.totalAPagar || 0)}</strong>
                  </p>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                  <button data-sal-csv="${ld.id}" type="button" class="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold">Descargar CSV</button>
                  ${!isPagada ? `
                    <button data-sal-pagar="${ld.id}" type="button" class="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold">✓ Marcar Pagada</button>
                  ` : `
                    <span class="text-[11px] text-emerald-400 font-bold">${escapeHtml(ld.medioPago || 'Pagada')}</span>
                  `}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `);

    const card = rootEl.querySelector('#sa-modal-card');

    const runCorteModal = async (cierreDefinitivo) => {
      const f = card.querySelector('#sal-fecha-corte')?.value || hoyStr;
      const res = await ejecutarCorteDiarioEmpresa(emp.id, f, { cierreDefinitivo });
      historial = await obtenerHistorialLiquidacionesDiarias(emp.id);
      await loadBillingAndActivityForEmpresas();
      renderKPIs();
      renderEmpresasGrid();
      window.showToast(`Corte ${f}: ${res.totalFacturables} pedidos → ${formatCOP(res.totalAPagar)}.`, 'success');
      renderLiqModal();
    };

    card.querySelector('#sal-btn-precorte')?.addEventListener('click', () => runCorteModal(false));
    card.querySelector('#sal-btn-cerrar-corte')?.addEventListener('click', () => runCorteModal(true));

    card.querySelectorAll('[data-sal-csv]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ld = historial.find((x) => x.id === btn.dataset.salCsv);
        if (ld) descargarCSVSoporte(ld, emp.nombreComercial);
      });
    });

    card.querySelectorAll('[data-sal-pagar]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ld = historial.find((x) => x.id === btn.dataset.salPagar);
        if (!ld) return;
        const ref = prompt(`Confirmar pago de ${formatCOP(ld.totalAPagar || 0)} (${ld.fecha}). Ingresa referencia o medio (ej: Nequi / Efectivo):`, 'Transferencia / Caja');
        if (ref === null) return;

        const r = await marcarLiquidacionPagada({
          empresaId: emp.id,
          fechaId: ld.id,
          medioPago: ref || 'CAJA',
          referencia: ref || '',
          operadorUid: currentContext.user.uid,
          operadorRol: currentContext.rol
        });

        historial = await obtenerHistorialLiquidacionesDiarias(emp.id);
        await loadBillingAndActivityForEmpresas();
        renderKPIs();
        renderEmpresasGrid();
        window.showToast(
          r.bloqueado_por_mora
            ? 'Liquidación marcada pagada (aún supera tope de deuda).'
            : 'Liquidación marcada PAGADA y empresa desbloqueada.',
          'success'
        );
        renderLiqModal();
      });
    });
  };

  renderLiqModal();
}

async function openPlatformPaymentMethodsModal() {
  let cuentas = await fetchPlatformPaymentMethods();

  const renderModal = () => {
    openModal(`
      <div class="p-6 space-y-4">
        <div class="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <h3 class="text-lg font-extrabold text-white">Bancos y Medios de Recarga</h3>
            <p class="text-xs text-slate-400">Estas cuentas aparecen a las empresas al abrir "Recargar Saldo".</p>
          </div>
          <button data-close-modal class="text-slate-400 hover:text-white text-xl font-bold">&times;</button>
        </div>

        <form id="sa-form-add-bank" class="bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-3 text-xs">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block font-bold uppercase text-slate-400 mb-1">Entidad / Medio</label>
              <select id="sab-entidad" class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-bold">
                ${BANK_OPTIONS.map((b) => `<option value="${b.label}">${b.icon} ${b.label}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="block font-bold uppercase text-slate-400 mb-1">Tipo de Cuenta</label>
              <select id="sab-tipo" class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-bold">
                <option value="Billetera Digital">Billetera Digital</option>
                <option value="Cuenta de Ahorros">Cuenta de Ahorros</option>
                <option value="Cuenta Corriente">Cuenta Corriente</option>
                <option value="Llave Bre-B">Llave Bre-B</option>
              </select>
            </div>
            <div>
              <label class="block font-bold uppercase text-slate-400 mb-1">Número / Llave</label>
              <input id="sab-num" type="text" required placeholder="Ej: 310 555 1234" class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-mono font-bold" />
            </div>
            <div>
              <label class="block font-bold uppercase text-slate-400 mb-1">Titular / CC / NIT</label>
              <input id="sab-titular" type="text" required placeholder="Nombre titular" class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white" />
            </div>
          </div>
          <button type="submit" class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold">+ Agregar Cuenta de Recarga</button>
        </form>

        <div class="space-y-2 max-h-60 overflow-y-auto">
          ${cuentas.length === 0 ? '<p class="text-xs text-slate-400 text-center py-4">Sin cuentas configuradas todavía.</p>' : cuentas.map((c, idx) => `
            <div class="p-3 rounded-xl bg-[#090D16] border border-slate-800 flex items-center justify-between text-xs">
              <div>
                <p class="font-extrabold text-white">${escapeHtml(c.entidad)} <span class="text-slate-400 font-normal">(${escapeHtml(c.tipo)})</span></p>
                <p class="font-mono text-emerald-400 font-bold">${escapeHtml(c.numero)}</p>
                <p class="text-slate-400">${escapeHtml(c.titular)}</p>
              </div>
              <button data-sab-del="${idx}" class="px-2.5 py-1.5 rounded-lg bg-rose-500/15 text-rose-300 font-bold">Eliminar</button>
            </div>
          `).join('')}
        </div>
      </div>
    `);

    const card = rootEl.querySelector('#sa-modal-card');
    card.querySelector('#sa-form-add-bank').addEventListener('submit', async (e) => {
      e.preventDefault();
      cuentas.push({
        id: `plat_bk_${Date.now()}`,
        entidad: card.querySelector('#sab-entidad').value,
        tipo: card.querySelector('#sab-tipo').value,
        numero: card.querySelector('#sab-num').value.trim(),
        titular: card.querySelector('#sab-titular').value.trim()
      });
      await savePlatformPaymentMethods(cuentas);
      window.showToast('Cuenta de recarga guardada.', 'success');
      renderModal();
    });

    card.querySelectorAll('[data-sab-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        cuentas.splice(Number(b.dataset.sabDel), 1);
        await savePlatformPaymentMethods(cuentas);
        window.showToast('Cuenta eliminada.', 'info');
        renderModal();
      });
    });
  };

  renderModal();
}

function openRecargarModal(emp) {
  const cfg = getNormalizedBilling(emp.id);
  openModal(`
    <div class="p-6 space-y-5">
      <div class="flex items-center justify-between border-b border-slate-800 pb-4">
        <div>
          <h3 class="text-lg font-extrabold text-white">Recargar Saldo Prepago en Caja</h3>
          <p class="text-xs text-slate-400">
            ${escapeHtml(emp.nombreComercial)} &bull;
            Saldo actual: <span class="font-mono font-bold text-white">${formatCOP(cfg.saldoCop)}</span> &bull;
            Deuda: <span class="font-mono font-bold text-amber-300">${cfg.pedidosDeuda}/${cfg.limiteDeudaPedidos} pedidos</span>
          </p>
        </div>
        <button data-close-modal class="text-slate-400 hover:text-white text-xl font-bold">&times;</button>
      </div>

      <form id="sa-form-recarga" class="space-y-4">
        <div>
          <label class="block text-xs font-bold uppercase text-slate-400 mb-1.5">Medio de Pago Recibido</label>
          <select id="sa-recarga-medio" class="w-full px-4 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm font-bold">
            ${BANK_OPTIONS.map((b) => `<option value="${b.label}">${b.icon} ${b.label}</option>`).join('')}
          </select>
        </div>

        <div>
          <label class="block text-xs font-bold uppercase text-slate-400 mb-1.5">Monto a Recargar (COP)</label>
          <input id="sa-recarga-monto" type="number" min="1000" step="500" required value="50000" class="w-full px-4 py-3 rounded-xl bg-[#090D16] border border-slate-700 text-white font-mono font-bold text-lg focus:outline-none focus:border-emerald-500" />
          <div class="flex gap-2 mt-2">
            <button type="button" data-quick-amt="20000" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200">$20.000</button>
            <button type="button" data-quick-amt="50000" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200">$50.000</button>
            <button type="button" data-quick-amt="100000" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200">$100.000</button>
          </div>
        </div>

        <div>
          <label class="block text-xs font-bold uppercase text-slate-400 mb-1.5">Referencia / Nota de Caja</label>
          <input id="sa-recarga-nota" type="text" placeholder="Ej: Transferencia Nequi / Efectivo" required class="w-full px-4 py-3 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm focus:outline-none focus:border-emerald-500" />
        </div>

        <div class="flex justify-end gap-3 pt-2">
          <button type="button" data-close-modal class="px-4 py-2.5 rounded-xl bg-slate-800 text-slate-300 text-sm font-bold">Cancelar</button>
          <button type="submit" class="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-extrabold">Confirmar Recarga</button>
        </div>
      </form>
    </div>
  `);

  const card = rootEl.querySelector('#sa-modal-card');
  card.querySelectorAll('[data-quick-amt]').forEach((b) => {
    b.addEventListener('click', () => { card.querySelector('#sa-recarga-monto').value = b.dataset.quickAmt; });
  });

  card.querySelector('#sa-form-recarga').addEventListener('submit', async (e) => {
    e.preventDefault();
    const monto = Number(card.querySelector('#sa-recarga-monto').value);
    const medioPago = card.querySelector('#sa-recarga-medio').value;
    const nota = card.querySelector('#sa-recarga-nota').value.trim();
    if (monto <= 0) return;

    const res = await aplicarRecargaManual({
      empresaId: emp.id,
      monto,
      medioPago,
      nota,
      operadorUid: currentContext.user.uid,
      operadorRol: currentContext.rol
    });

    if (emp.estado === 'suspendida' && !res.bloqueado_por_mora) {
      await setEmpresaEstado(emp, 'activa');
    }

    closeModal();
    await loadBillingAndActivityForEmpresas();
    renderKPIs();
    renderEmpresasGrid();
    window.showToast(
      `Recarga de ${formatCOP(monto)} aplicada. ${res.bloqueado_por_mora ? `Deuda restante: ${res.pedidosDeuda} pedidos.` : 'Empresa desbloqueada.'}`,
      'success'
    );
  });
}

function openEmpresaFormModal(existingEmp = null) {
  const isEdit = Boolean(existingEmp);
  const cfg = existingEmp ? getNormalizedBilling(existingEmp.id) : normalizarConfigBilling({});

  openModal(`
    <div class="p-6 space-y-5">
      <div class="flex items-center justify-between border-b border-slate-800 pb-4">
        <h3 class="text-lg font-extrabold text-white">${isEdit ? `Editar ${escapeHtml(existingEmp.nombreComercial)}` : 'Registrar Nuevo Gerente / Empresa'}</h3>
        <button data-close-modal class="text-slate-400 hover:text-white text-xl font-bold">&times;</button>
      </div>

      <form id="sa-form-empresa" class="space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Nombre Comercial de Agencia</label>
            <input id="sa-emp-nombre" type="text" required value="${escapeHtml(existingEmp?.nombreComercial || '')}" placeholder="Ej: TIME DOMICILIOS" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm font-semibold" />
          </div>
          <div>
            <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Código Corto de Agencia</label>
            <input id="sa-emp-codigo" type="text" required value="${escapeHtml(existingEmp?.codigoCorto || '')}" placeholder="Ej: TIME01" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white font-mono text-sm uppercase" />
          </div>
          <div>
            <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Nombre del Gerente</label>
            <input id="sa-emp-gerente" type="text" required value="${escapeHtml(existingEmp?.gerenteNombre || '')}" placeholder="Nombre completo" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm" />
          </div>
          <div>
            <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Teléfono / WhatsApp Central</label>
            <input id="sa-emp-tel" type="tel" required value="${existingEmp?.whatsappCentral || ''}" placeholder="3001234567" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm" />
          </div>
          ${!isEdit ? `
            <div>
              <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Correo de Acceso (Gerente)</label>
              <input id="sa-emp-email" type="email" required placeholder="gerente@agencia.com" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm" />
            </div>
            <div>
              <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Contraseña Inicial</label>
              <input id="sa-emp-pass" type="text" required minlength="6" placeholder="Mínimo 6 caracteres" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white font-mono text-sm" />
            </div>
          ` : ''}
          <div>
            <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Modalidad de Cobro</label>
            <select id="sa-emp-modo" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm font-semibold">
              <option value="por_pedido" ${cfg.modalidad !== 'membresia_semanal' ? 'selected' : ''}>Por Pedido (prepago / deuda 10 ped.)</option>
              <option value="membresia_semanal" ${cfg.modalidad === 'membresia_semanal' ? 'selected' : ''}>Membresía Semanal (+7 días)</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Color de Marca Blanca</label>
            <input id="sa-emp-color" type="color" value="${existingEmp?.colorPrimario || '#2563EB'}" class="w-full h-10 p-1 rounded-xl bg-[#090D16] border border-slate-700 cursor-pointer" />
          </div>
        </div>

        <div class="bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-3">
          <p class="text-xs font-extrabold uppercase text-blue-400">Tarifa Plataforma & Meta Diaria por Volumen</p>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <label class="block font-bold text-slate-400 mb-1">Tarifa base (COP)</label>
              <input id="sa-emp-tarifa-base" type="number" min="100" step="50" required value="${cfg.tarifaBase}" placeholder="1000 o 1200" class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-mono font-bold" />
            </div>
            <div>
              <label class="block font-bold text-slate-400 mb-1">Tarifa meta 100+ (COP)</label>
              <input id="sa-emp-tarifa-vol" type="number" min="100" step="50" required value="${cfg.tarifaVolumen}" placeholder="900" class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-mono font-bold" />
            </div>
            <div>
              <label class="block font-bold text-slate-400 mb-1">Meta diaria pedidos</label>
              <input id="sa-emp-meta-vol" type="number" min="1" step="1" required value="${cfg.metaVolumen}" placeholder="100" class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-mono font-bold" />
            </div>
            <div>
              <label class="block font-bold text-slate-400 mb-1">Tope deuda pedidos</label>
              <input id="sa-emp-lim-deuda" type="number" min="1" step="1" required value="${cfg.limiteDeudaPedidos}" placeholder="10" class="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-white font-mono font-bold" />
            </div>
          </div>
        </div>

        <div class="flex justify-end gap-3 pt-3 border-t border-slate-800">
          <button type="button" data-close-modal class="px-4 py-2.5 rounded-xl bg-slate-800 text-slate-300 text-sm font-bold">Cancelar</button>
          <button id="sa-btn-save-emp" type="submit" class="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-extrabold">
            ${isEdit ? 'Guardar Cambios' : 'Crear Gerente y Empresa'}
          </button>
        </div>
      </form>
    </div>
  `);

  const card = rootEl.querySelector('#sa-modal-card');
  card.querySelector('#sa-form-empresa').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = card.querySelector('#sa-btn-save-emp');
    btn.disabled = true;
    btn.textContent = 'Guardando...';

    try {
      const nombreComercial = card.querySelector('#sa-emp-nombre').value.trim();
      const codigoCorto = card.querySelector('#sa-emp-codigo').value.trim().toUpperCase().replace(/\s+/g, '');
      const slug = slugify(nombreComercial);
      const gerenteNombre = card.querySelector('#sa-emp-gerente').value.trim();
      const whatsappCentral = card.querySelector('#sa-emp-tel').value.replace(/\D/g, '');
      const modoCobro = card.querySelector('#sa-emp-modo').value;
      const colorPrimario = card.querySelector('#sa-emp-color').value;
      const tarifaBase = Math.max(100, Number(card.querySelector('#sa-emp-tarifa-base').value || 1000));
      const tarifaVolumen = Math.max(100, Number(card.querySelector('#sa-emp-tarifa-vol').value || 900));
      const metaVolumen = Math.max(1, Number(card.querySelector('#sa-emp-meta-vol').value || 100));
      const limiteDeudaPedidos = Math.max(1, Number(card.querySelector('#sa-emp-lim-deuda').value || 10));
      const limiteNeg = -(limiteDeudaPedidos * tarifaBase);

      if (isEdit) {
        await updateDoc(doc(db, 'empresas', existingEmp.id), {
          nombreComercial, codigoCorto, gerenteNombre, whatsappCentral, telefono: whatsappCentral, colorPrimario
        });
        await setDoc(doc(db, 'agencias_publicas', existingEmp.slug || slug), {
          empresaId: existingEmp.id, slug: existingEmp.slug || slug, codigoCorto, nombreComercial, colorPrimario, whatsappCentral, activa: existingEmp.estado !== 'suspendida'
        }, { merge: true });
        await setDoc(doc(db, 'empresas', existingEmp.id, 'privado_plataforma', 'billing'), {
          modeloCobro: modoCobro,
          modoCobro,
          tarifaBase,
          valorPorPedido: tarifaBase,
          tarifaVolumen,
          metaVolumen,
          limiteDeudaPedidos,
          limiteCreditoNegativo: limiteNeg,
          limiteSaldoBloqueo: limiteNeg
        }, { merge: true });
        window.showToast('Empresa y tarifas de plataforma actualizadas.', 'success');
      } else {
        const email = card.querySelector('#sa-emp-email').value.trim();
        const password = card.querySelector('#sa-emp-pass').value;
        const gerenteUid = await createSecondaryAuthUser(email, password);
        const empresaRef = doc(collection(db, 'empresas'));
        const empresaId = empresaRef.id;

        const globalZonas = await fetchGlobalZonasVillavicencio();
        const initialTariffs = {
          ...EMPTY_TARIFF_CONFIG,
          zonas: globalZonas.map((z) => ({ ...z, tarifaBase: null, kmIncluidos: null }))
        };

        await setDoc(empresaRef, {
          empresaId, nombreComercial, slug, codigoCorto, nit: '',
          telefono: whatsappCentral, whatsappCentral, direccion: 'Villavicencio, Meta',
          logoUrl: '', colorPrimario, estado: 'activa', bloqueado_por_mora: false,
          gerenteUid, gerenteNombre, gerenteCorreo: email,
          tarifas: initialTariffs, porcentajeDomiciliarioDefault: 75, creadoEn: serverTimestamp()
        });

        await setDoc(doc(db, 'usuarios', gerenteUid), {
          uid: gerenteUid, correo: email, nombre: gerenteNombre, telefono: whatsappCentral,
          rol: 'empresa', empresaId, activo: true, fcmTokens: [], creadoEn: serverTimestamp()
        });

        await setDoc(doc(db, 'agencias_publicas', slug), {
          empresaId, slug, codigoCorto, nombreComercial, logoUrl: '', colorPrimario,
          whatsappCentral, activa: true, tarifas: initialTariffs
        });

        const next7Days = new Date(Date.now() + 7 * 86400000);
        await setDoc(doc(db, 'empresas', empresaId, 'privado_plataforma', 'billing'), {
          modeloCobro: modoCobro,
          modoCobro,
          tarifaBase,
          valorPorPedido: tarifaBase,
          tarifaVolumen,
          metaVolumen,
          limiteDeudaPedidos,
          limiteCreditoNegativo: limiteNeg,
          limiteSaldoBloqueo: limiteNeg,
          saldoCop: 0,
          saldo: 0,
          pedidosDeuda: 0,
          bloqueado_por_mora: false,
          membresiaVence: modoCobro === 'membresia_semanal' ? next7Days : null,
          ultimaRecarga: serverTimestamp()
        });

        state.lastCreatedCredentials[empresaId] = { password };
        window.showToast(`Empresa ${nombreComercial} creada.`, 'success');
      }

      closeModal();
      await loadBillingAndActivityForEmpresas();
      renderKPIs();
      renderEmpresasGrid();
    } catch (err) {
      window.showToast(err.message || 'Error guardando empresa.', 'error');
      btn.disabled = false;
      btn.textContent = isEdit ? 'Guardar Cambios' : 'Crear Gerente y Empresa';
    }
  });
}

function openCajeroFormModal() {
  openModal(`
    <div class="p-6 space-y-5">
      <div class="flex items-center justify-between border-b border-slate-800 pb-4">
        <h3 class="text-lg font-extrabold text-white">Agregar Cajero de Plataforma</h3>
        <button data-close-modal class="text-slate-400 hover:text-white text-xl font-bold">&times;</button>
      </div>
      <form id="sa-form-cajero" class="space-y-4">
        <div><label class="block text-xs font-bold uppercase text-slate-400 mb-1">Nombre Completo</label><input id="sa-caj-nombre" type="text" required placeholder="Nombre del cajero" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm" /></div>
        <div><label class="block text-xs font-bold uppercase text-slate-400 mb-1">Correo de Acceso</label><input id="sa-caj-email" type="email" required placeholder="cajero@plataforma.com" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm" /></div>
        <div><label class="block text-xs font-bold uppercase text-slate-400 mb-1">Contraseña</label><input id="sa-caj-pass" type="text" required minlength="6" placeholder="Mínimo 6 caracteres" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white font-mono text-sm" /></div>
        <div class="flex justify-end gap-3 pt-2">
          <button type="button" data-close-modal class="px-4 py-2.5 rounded-xl bg-slate-800 text-slate-300 text-sm font-bold">Cancelar</button>
          <button id="sa-btn-save-cajero" type="submit" class="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-extrabold">Crear Cajero</button>
        </div>
      </form>
    </div>
  `);

  const card = rootEl.querySelector('#sa-modal-card');
  card.querySelector('#sa-form-cajero').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = card.querySelector('#sa-btn-save-cajero');
    btn.disabled = true;
    try {
      const nombre = card.querySelector('#sa-caj-nombre').value.trim();
      const correo = card.querySelector('#sa-caj-email').value.trim();
      const pass = card.querySelector('#sa-caj-pass').value;
      const uid = await createSecondaryAuthUser(correo, pass);
      await setDoc(doc(db, 'plataforma_staff', uid), { uid, nombre, correo, rol: 'cajero_plataforma', activo: true, creadoEn: serverTimestamp() });
      closeModal();
      window.showToast('Cajero de plataforma creado correctamente.', 'success');
    } catch (err) {
      window.showToast(err.message || 'Error creando cajero.', 'error');
      btn.disabled = false;
    }
  });
}

function openAuditModal(emp) {
  openModal(`
    <div class="p-6 space-y-5">
      <div class="flex items-center justify-between border-b border-slate-800 pb-4">
        <div>
          <span class="text-[11px] font-bold uppercase tracking-wider text-blue-400">Modo Supervisión Silenciosa</span>
          <h3 class="text-lg font-extrabold text-white">Auditoría en Vivo: ${escapeHtml(emp.nombreComercial)}</h3>
        </div>
        <button data-close-modal class="text-slate-400 hover:text-white text-xl font-bold">&times;</button>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div class="bg-[#090D16] border border-slate-800 rounded-xl p-4">
          <h4 class="text-xs font-bold uppercase text-slate-400 mb-3">Últimos Pedidos en Tiempo Real</h4>
          <div id="sa-audit-orders" class="space-y-2 max-h-72 overflow-y-auto text-xs">Cargando...</div>
        </div>
        <div class="bg-[#090D16] border border-slate-800 rounded-xl p-4">
          <h4 class="text-xs font-bold uppercase text-slate-400 mb-3">Cola y Estado de Domiciliarios</h4>
          <div id="sa-audit-drivers" class="space-y-2 max-h-72 overflow-y-auto text-xs">Cargando...</div>
        </div>
      </div>
    </div>
  `);

  unsubAuditOrders = onSnapshot(
    query(collection(db, 'empresas', emp.id, 'pedidos'), orderBy('creadoEn', 'desc'), limit(20)),
    (snap) => {
      const el = rootEl.querySelector('#sa-audit-orders');
      if (!el) return;
      if (snap.empty) { el.innerHTML = '<p class="text-slate-500">Sin pedidos registrados aún.</p>'; return; }
      el.innerHTML = snap.docs.map((d) => {
        const p = d.data();
        return `
          <div class="p-2.5 rounded-lg bg-[#111827] border border-slate-800 flex items-center justify-between gap-2">
            <div><p class="font-bold text-white">#${p.numeroOrden || d.id.slice(0, 6)} &bull; ${p.tipoServicio || 'servicio'}</p><p class="text-slate-400 truncate max-w-[200px]">${escapeHtml(p.destino?.textoNormalizado || '')}</p></div>
            <div class="text-right"><span class="px-2 py-0.5 rounded bg-slate-800 text-blue-300 font-bold uppercase text-[10px]">${p.estado}</span><p class="font-mono text-emerald-400 font-bold mt-1">${formatCOP(p.totalPagar || 0)}</p></div>
          </div>
        `;
      }).join('');
    }
  );

  unsubAuditDrivers = onSnapshot(
    query(collection(db, 'empresas', emp.id, 'domiciliarios'), orderBy('colaTimestamp', 'asc')),
    (snap) => {
      const el = rootEl.querySelector('#sa-audit-drivers');
      if (!el) return;
      if (snap.empty) { el.innerHTML = '<p class="text-slate-500">Sin domiciliarios registrados.</p>'; return; }
      el.innerHTML = snap.docs.map((d, idx) => {
        const dr = d.data();
        return `
          <div class="p-2.5 rounded-lg bg-[#111827] border border-slate-800 flex items-center justify-between">
            <div><p class="font-bold text-white">${idx + 1}. ${escapeHtml(dr.nombre)}</p><p class="text-slate-400">${escapeHtml(dr.vehiculo || '')} ${dr.motivoPausa ? `• Pausa: ${escapeHtml(dr.motivoPausa)}` : ''}</p></div>
            <span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-slate-800 text-slate-200">${dr.estadoTurno}</span>
          </div>
        `;
      }).join('');
    }
  );
}

async function reconcileAllCompaniesBilling(showSummaryToast = false) {
  if (state.isReconciling) return;
  state.isReconciling = true;
  let totalCortado = 0;
  let totalFacturables = 0;

  try {
    const hoyStr = obtenerFechaColombia();
    const ayerStr = obtenerFechaColombia(new Date(Date.now() - 86400000));

    for (const emp of state.empresas) {
      const cfg = getNormalizedBilling(emp.id);

      if (cfg.modalidad === 'membresia_semanal') {
        const vence = cfg.membresiaVence?.toDate ? cfg.membresiaVence.toDate() : (cfg.membresiaVence ? new Date(cfg.membresiaVence) : null);
        if (vence && vence.getTime() < Date.now() && emp.estado === 'activa') {
          await setEmpresaEstado(emp, 'suspendida');
        }
        continue;
      }

      // Asegura cierre definitivo del día de ayer si quedó abierto y actualiza el pre-corte de hoy
      await ejecutarCorteDiarioEmpresa(emp.id, ayerStr, { cierreDefinitivo: true }).catch(() => {});
      const resHoy = await ejecutarCorteDiarioEmpresa(emp.id, hoyStr, { cierreDefinitivo: false }).catch(() => null);
      if (resHoy) {
        totalFacturables += Number(resHoy.totalFacturables || 0);
        totalCortado += Number(resHoy.totalAPagar || 0);
      }
    }

    await loadBillingAndActivityForEmpresas();
    renderKPIs();
    renderEmpresasGrid();

    if (showSummaryToast) {
      window.showToast(
        `Conciliación completa hoy (${hoyStr}): ${totalFacturables} pedidos facturables (${formatCOP(totalCortado)}).`,
        'info'
      );
    }
  } catch (err) {
    console.error('Error conciliando cortes:', err);
    if (showSummaryToast) window.showToast('Error al conciliar cortes.', 'error');
  } finally {
    state.isReconciling = false;
  }
}
