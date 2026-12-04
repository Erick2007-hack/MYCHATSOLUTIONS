import { showBrandInvoiceModal } from './invoice-generator.js';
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

function renderBaseShell() {
  const roleLabel = isSuperAdminRole() ? 'SUPERADMIN • Control Maestro' : 'CAJERO DE PLATAFORMA • Caja & Recargas';

  rootEl.innerHTML = `
    <div class="min-h-screen bg-[#090D16] text-slate-100 flex flex-col">
      <!-- Topbar Ejecutiva -->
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
              <p class="text-xs text-slate-400 font-medium">${roleLabel} &bull; ${currentContext?.profile?.nombre || currentContext?.profile?.correo || ''}</p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2.5">
            <button id="sa-btn-sync-billing" type="button" class="px-3.5 py-2.5 rounded-xl bg-[#111827] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs sm:text-sm font-bold transition flex items-center gap-2">
              <span>Conciliar Cobros ($900)</span>
            </button>
            ${isSuperAdminRole() ? `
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

      <!-- Cuerpo Principal -->
      <div class="max-w-7xl w-full mx-auto px-4 sm:px-8 py-6 space-y-6 flex-1">
        <!-- KPIs En Vivo -->
        <div id="sa-kpis-grid" class="grid grid-cols-2 lg:grid-cols-4 gap-4"></div>

        <!-- Tabs Navegación -->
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

          <!-- Buscador y Filtros -->
          <div id="sa-empresas-controls" class="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
            <input id="sa-search-input" type="search" placeholder="Buscar gerente, empresa, código o correo..." class="flex-1 sm:w-72 px-4 py-2.5 rounded-xl bg-[#111827] border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500" />
            <div class="flex items-center gap-1.5 bg-[#111827] p-1 rounded-xl border border-slate-800">
              <button data-sa-filter="todas" class="sa-filter-btn px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-800 text-white">Todas</button>
              <button data-sa-filter="activas" class="sa-filter-btn px-3 py-1.5 rounded-lg text-xs font-bold text-slate-400 hover:text-white">Activas</button>
              <button data-sa-filter="suspendidas" class="sa-filter-btn px-3 py-1.5 rounded-lg text-xs font-bold text-slate-400 hover:text-white">Suspendidas</button>
              <button data-sa-filter="alerta" class="sa-filter-btn px-3 py-1.5 rounded-lg text-xs font-bold text-amber-400 hover:text-amber-300">Cerca del límite</button>
            </div>
          </div>
        </div>

        <!-- Contenido de Pestañas -->
        <div id="sa-view-empresas" class="grid grid-cols-1 lg:grid-cols-2 gap-5"></div>
        <div id="sa-view-cajeros" class="hidden grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"></div>
      </div>

      <!-- Modal Dinámico -->
      <div id="sa-modal-backdrop" class="hidden fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
        <div id="sa-modal-card" class="bg-[#111827] border border-slate-800 rounded-2xl max-w-2xl w-full shadow-2xl overflow-hidden my-auto"></div>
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

function extractClientSummaryFromOrders(orders = []) {
  const clientsMap = new Map();
  orders.forEach((o) => {
    const rawName = (o.clienteNombre || o.cliente?.nombre || o.nombreCliente || '').trim();
    const rawPhone = String(o.clienteTelefono || o.cliente?.telefono || o.telefonoCliente || '').trim();
    const address = (o.destino?.textoNormalizado || o.direccionEntrega || o.direccion || '').trim();
    const key = rawPhone || rawName.toLowerCase();
    if (!key) return;

    if (!clientsMap.has(key)) {
      clientsMap.set(key, {
        nombre: rawName || 'Cliente sin nombre',
        telefono: rawPhone || 'Sin teléfono',
        ultimaDireccion: address || 'Sin dirección',
        pedidosCount: 1,
        ultimoEstado: o.estado || 'pendiente'
      });
    } else {
      const prev = clientsMap.get(key);
      prev.pedidosCount += 1;
      if (address) prev.ultimaDireccion = address;
      prev.ultimoEstado = o.estado || prev.ultimoEstado;
    }
  });

  return Array.from(clientsMap.values()).sort((a, b) => b.pedidosCount - a.pedidosCount);
}

async function loadBillingAndActivityForEmpresas() {
  await Promise.all(
    state.empresas.map(async (emp) => {
      try {
        const billSnap = await getDoc(doc(db, 'empresas', emp.id, 'privado_plataforma', 'billing'));
        const rawBill = billSnap.exists()
          ? billSnap.data()
          : { modoCobro: 'por_pedido', valorPorPedido: 900, limiteSaldoBloqueo: -9000, saldo: 0, pedidosCobradosIds: [] };

        state.billingMap[emp.id] = {
          ...rawBill,
          saldo: rawBill.saldo ?? rawBill.saldoCop ?? 0,
          modoCobro: rawBill.modoCobro || rawBill.modeloCobro || 'por_pedido'
        };

        const [ordersSnap, driversSnap, restSnap] = await Promise.all([
          getDocs(query(collection(db, 'empresas', emp.id, 'pedidos'), orderBy('creadoEn', 'desc'), limit(200))),
          getDocs(collection(db, 'empresas', emp.id, 'domiciliarios')),
          getDocs(collection(db, 'empresas', emp.id, 'restaurantes'))
        ]);

        const orders = ordersSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        const drivers = driversSnap.docs.map((d) => d.data());
        const rests = restSnap.docs.map((d) => d.data());
        const clientesDetectados = extractClientSummaryFromOrders(orders);

        state.activityMap[emp.id] = {
          pedidosRecientes: orders.length,
          entregados: orders.filter((o) => o.estado === 'entregado').length,
          activosAhora: orders.filter((o) => !['entregado', 'cancelado', 'rechazado'].includes(o.estado)).length,
          domiciliariosConectados: drivers.filter((dr) => dr.estadoTurno === 'conectado' || dr.estadoTurno === 'en_servicio').length,
          domiciliariosTotal: drivers.length,
          restaurantesTotal: rests.length,
          clientesTotal: clientesDetectados.length,
          clientesLista: clientesDetectados,
          ultimosPedidos: orders.slice(0, 60)
        };
      } catch (err) {
        console.warn('No se pudo cargar resumen de empresa:', emp.id, err.message);
      }
    })
  );
}

function isNearLimit(emp, billing) {
  if (!billing || emp.estado === 'suspendida') return false;
  if (billing.modoCobro === 'membresia_semanal') {
    const vence = billing.membresiaVence?.toDate ? billing.membresiaVence.toDate() : (billing.membresiaVence ? new Date(billing.membresiaVence) : null);
    if (!vence) return true;
    const diffDays = (vence.getTime() - Date.now()) / (1000 * 60 * 60 * 24);
    return diffDays <= 2;
  }
  return Number(billing.saldo || 0) <= -4500;
}

function renderKPIs() {
  const total = state.empresas.length;
  const activas = state.empresas.filter((e) => e.estado === 'activa').length;
  const suspendidas = state.empresas.filter((e) => e.estado === 'suspendida').length;
  const enAlerta = state.empresas.filter((e) => isNearLimit(e, state.billingMap[e.id])).length;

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
      <p class="text-xs font-bold uppercase tracking-wider text-amber-400">Cerca del Límite</p>
      <p class="text-2xl sm:text-3xl font-extrabold text-amber-400 mt-1">${enAlerta}</p>
      <p class="text-xs text-slate-500 mt-1">Saldo <= -$4.500 o vence <= 2 días</p>
    </div>
    <div class="bg-[#111827] border border-slate-800 rounded-2xl p-4 sm:p-5">
      <p class="text-xs font-bold uppercase tracking-wider text-rose-400">Suspendidas</p>
      <p class="text-2xl sm:text-3xl font-extrabold text-rose-400 mt-1">${suspendidas}</p>
      <p class="text-xs text-slate-500 mt-1">Bloqueadas por saldo o manual</p>
    </div>
  `;
}

function renderEmpresasGrid() {
  const container = rootEl.querySelector('#sa-view-empresas');
  const filtered = state.empresas.filter((emp) => {
    const bill = state.billingMap[emp.id] || {};
    if (state.filterEstado === 'activas' && emp.estado !== 'activa') return false;
    if (state.filterEstado === 'suspendidas' && emp.estado !== 'suspendida') return false;
    if (state.filterEstado === 'alerta' && !isNearLimit(emp, bill)) return false;

    if (state.searchQuery) {
      const hay = `${emp.nombreComercial} ${emp.gerenteNombre} ${emp.gerenteCorreo} ${emp.codigoCorto} ${emp.slug} ${emp.telefono}`.toLowerCase();
      if (!hay.includes(state.searchQuery)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="col-span-full bg-[#111827] border border-slate-800 rounded-2xl p-10 text-center">
        <p class="text-slate-400 font-semibold">No hay gerentes o empresas que coincidan con tu búsqueda o filtro.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = filtered.map((emp) => {
    const bill = state.billingMap[emp.id] || { modoCobro: 'por_pedido', saldo: 0, limiteSaldoBloqueo: -9000 };
    const act = state.activityMap[emp.id] || { activosAhora: 0, entregados: 0, domiciliariosConectados: 0, domiciliariosTotal: 0, restaurantesTotal: 0, clientesTotal: 0 };
    const isSuspended = emp.estado === 'suspendida';
    const nearLimit = isNearLimit(emp, bill);

    const venceDate = bill.membresiaVence?.toDate ? bill.membresiaVence.toDate() : (bill.membresiaVence ? new Date(bill.membresiaVence) : null);
    const diasRestantes = venceDate ? Math.ceil((venceDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24)) : 0;

    const statusBadge = isSuspended
      ? '<span class="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-rose-500/15 text-rose-400 border border-rose-500/30">SUSPENDIDA</span>'
      : nearLimit
        ? '<span class="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-amber-500/15 text-amber-300 border border-amber-500/30">CERCA DEL LÍMITE</span>'
        : '<span class="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">ACTIVA</span>';

    const billingInfoHtml = bill.modoCobro === 'membresia_semanal'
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
        <div class="bg-[#090D16] border border-slate-800 rounded-xl p-3 flex items-center justify-between">
          <div>
            <p class="text-[11px] font-bold uppercase text-blue-400">Modo Por Pedido ($900 COP)</p>
            <p class="text-lg font-extrabold font-mono ${Number(bill.saldo || 0) <= -4500 ? 'text-amber-400' : 'text-emerald-400'}">${formatCOP(bill.saldo || 0)}</p>
          </div>
          <div class="text-right">
            <p class="text-[11px] text-slate-400">Bloqueo automático</p>
            <p class="font-mono text-xs font-bold text-rose-400">-$9.000</p>
          </div>
        </div>
      `;

    return `
      <article class="bg-[#111827] border ${isSuspended ? 'border-rose-500/40' : nearLimit ? 'border-amber-500/40' : 'border-slate-800'} rounded-2xl p-5 flex flex-col gap-4 shadow-xl">
        <div class="flex items-start justify-between gap-3">
          <div class="flex items-center gap-3">
            <div class="w-12 h-12 rounded-xl flex items-center justify-center font-extrabold text-white text-base shadow-md overflow-hidden" style="background-color: ${emp.colorPrimario || '#2563EB'}">
              ${emp.logoUrl ? `<img src="${emp.logoUrl}" alt="" class="w-full h-full object-cover" />` : (emp.nombreComercial || 'AG').slice(0, 2).toUpperCase()}
            </div>
            <div>
              <h3 class="text-base sm:text-lg font-extrabold text-white leading-tight">${emp.nombreComercial}</h3>
              <p class="text-xs text-slate-400 mt-0.5">Gerente: <span class="text-slate-200 font-semibold">${emp.gerenteNombre}</span> &bull; ${emp.gerenteCorreo}</p>
              <div class="flex flex-wrap items-center gap-2 mt-1">
                <span class="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-800 text-slate-300">Código: ${emp.codigoCorto}</span>
                <span class="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-800 text-blue-300">?agencia=${emp.slug}</span>
              </div>
            </div>
          </div>
          ${statusBadge}
        </div>

        ${billingInfoHtml}

        <div class="grid grid-cols-3 gap-2 text-center">
          <div class="bg-[#090D16] border border-slate-800/80 rounded-xl py-2 px-2">
            <p class="text-[11px] text-slate-400">Pedidos Activos</p>
            <p class="text-base font-extrabold text-white">${act.activosAhora} <span class="text-[11px] text-slate-500 font-normal">/ ${act.entregados} ent.</span></p>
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
          <button data-action="recargar" data-id="${emp.id}" class="flex-1 min-w-[130px] py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold transition">
            + Recargar Saldo
          </button>
          <button data-action="renovar" data-id="${emp.id}" class="flex-1 min-w-[150px] py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold transition">
            Renovar Membresía (+7d)
          </button>
          <button data-action="clientes" data-id="${emp.id}" class="py-2.5 px-3 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-300 text-xs font-bold transition">
            Ver Clientes (${act.clientesTotal || 0})
          </button>
          <button data-action="copiar" data-id="${emp.id}" class="py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition">
            Copiar credencial
          </button>
          ${isSuperAdminRole() ? `
            <button data-action="auditar" data-id="${emp.id}" class="py-2.5 px-3 rounded-xl bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/30 text-blue-300 text-xs font-bold transition">
              Auditar Operación
            </button>
            <button data-action="editar" data-id="${emp.id}" class="py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition">
              Editar
            </button>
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
    container.innerHTML = `
      <div class="col-span-full bg-[#111827] border border-slate-800 rounded-2xl p-8 text-center">
        <p class="text-slate-400 font-semibold">No hay cajeros de plataforma registrados aún.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = state.cajeros.map((c) => `
    <div class="bg-[#111827] border border-slate-800 rounded-2xl p-5 flex flex-col justify-between gap-4">
      <div>
        <div class="flex items-center justify-between">
          <h4 class="font-extrabold text-white text-base">${c.nombre}</h4>
          <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold ${c.activo !== false ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'}">
            ${c.activo !== false ? 'Activo' : 'Inactivo'}
          </span>
        </div>
        <p class="text-xs text-slate-400 mt-1">${c.correo}</p>
        <p class="text-[11px] text-slate-500 mt-2">Permisos: Recargas de saldo y renovaciones de membresía.</p>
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

  if (action === 'recargar') {
    openRecargarModal(emp);
  } else if (action === 'renovar') {
    await renovarMembresia7Dias(emp);
  } else if (action === 'clientes') {
    openClientsVisibilityModal(emp);
  } else if (action === 'copiar') {
    await copiarCredencialesEmpresa(emp);
  } else if (action === 'editar') {
    openEmpresaFormModal(emp);
  } else if (action === 'toggle-estado') {
    const nextEstado = emp.estado === 'suspendida' ? 'activa' : 'suspendida';
    await setEmpresaEstado(emp, nextEstado);
  } else if (action === 'auditar') {
    openAuditModal(emp);
  }
}

function openClientsVisibilityModal(emp) {
  const act = state.activityMap[emp.id] || { clientesLista: [], ultimosPedidos: [] };
  const clientes = act.clientesLista || [];
  const pedidos = act.ultimosPedidos || [];
  const bill = state.billingMap[emp.id] || {};
  const cobradosSet = new Set(Array.isArray(bill.pedidosCobradosIds) ? bill.pedidosCobradosIds : []);

  openModal(`
    <div class="p-6 space-y-5 max-h-[85vh] overflow-y-auto">
      <div class="flex items-center justify-between border-b border-slate-800 pb-4">
        <div>
          <span class="text-[11px] font-bold uppercase tracking-wider text-cyan-400">Visibilidad Total de Clientes y Pedidos</span>
          <h3 class="text-lg font-extrabold text-white">${emp.nombreComercial}</h3>
          <p class="text-xs text-slate-400">Clientes: <span class="text-white font-bold">${clientes.length}</span> &bull; Pedidos mostrados: <span class="text-cyan-300 font-bold">${pedidos.length}</span> &bull; Descontados: <span class="text-amber-300 font-bold">${cobradosSet.size}</span></p>
        </div>
        <button data-close-modal class="text-slate-400 hover:text-white text-xl font-bold">&times;</button>
      </div>

      <div class="space-y-2.5">
        <h4 class="text-xs font-bold uppercase text-slate-300">Clientes de la Empresa</h4>
        ${
          clientes.length
            ? clientes.map((cl) => `
              <div class="p-3 rounded-xl bg-[#090D16] border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <p class="font-bold text-white">${cl.nombre}</p>
                  <p class="text-slate-400">Tel: <span class="font-mono text-slate-200">${cl.telefono}</span> &bull; ${cl.ultimaDireccion}</p>
                </div>
                <div class="text-right">
                  <span class="px-2.5 py-1 rounded-lg bg-cyan-500/15 text-cyan-300 font-bold">${cl.pedidosCount} pedido(s)</span>
                  <p class="text-[10px] text-slate-400 mt-1 uppercase">${cl.ultimoEstado}</p>
                </div>
              </div>
            `).join('')
            : '<p class="text-xs text-slate-500 bg-[#090D16] border border-slate-800 rounded-xl p-4">Aún no hay datos de clientes registrados en los pedidos de esta empresa.</p>'
        }
      </div>

      <div class="space-y-2 pt-2 border-t border-slate-800">
        <h4 class="text-xs font-bold uppercase text-slate-300">Detalle de Últimos Pedidos (hasta 60)</h4>
        <div class="space-y-2 max-h-72 overflow-y-auto">
          ${
            pedidos.length
              ? pedidos.map((p) => {
                  const isCharged = cobradosSet.has(p.id);
                  const cliName = p.clienteNombre || p.cliente?.nombre || 'Cliente';
                  const cliPhone = p.clienteTelefono || p.cliente?.telefono || '';
                  const tipoServicio = p.tipoServicio || p.tipoModo || 'servicio';
                  const metodoPago = p.metodoPago || p.formaPago || p.estadoPago || '';
                  const domName = p.domiciliarioNombre || p.domiciliario?.nombre || '';
                  const prodPag = Number(p.valorProductosPagadosPorDomiciliario || 0);
                  const extras = [
                    tipoServicio,
                    metodoPago ? `Pago: ${metodoPago}` : '',
                    domName ? `Dom: ${domName}` : '',
                    prodPag > 0 ? `Prod. dom: ${formatCOP(prodPag)}` : ''
                  ].filter(Boolean).join(' • ');

                  return `
                    <div class="p-2.5 rounded-lg bg-[#090D16] border border-slate-800 flex items-center justify-between gap-2 text-xs">
                      <div class="min-w-0 flex-1">
                        <p class="font-bold text-white">#${p.numeroOrden || p.id.slice(0, 6)} &bull; ${cliName} ${cliPhone ? `<span class="text-slate-400 font-mono">(${cliPhone})</span>` : ''}</p>
                        <p class="text-slate-400 truncate">${p.destino?.textoNormalizado || p.direccionEntrega || ''}</p>
                        <p class="text-[11px] text-cyan-300/90 mt-0.5">${extras}</p>
                      </div>
                      <div class="text-right shrink-0">
                        <span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase ${isCharged ? 'bg-amber-500/15 text-amber-300' : 'bg-slate-800 text-slate-300'}">${isCharged ? 'Descontado' : (p.estado || 'pendiente')}</span>
                        <p class="font-mono text-emerald-400 font-bold mt-0.5">${formatCOP(p.totalPagar || 0)}</p>
                      </div>
                    </div>
                  `;
                }).join('')
              : '<p class="text-xs text-slate-500">Sin pedidos recientes.</p>'
          }
        </div>
      </div>
    </div>
  `);
}

async function setEmpresaEstado(emp, nextEstado) {
  await updateDoc(doc(db, 'empresas', emp.id), { estado: nextEstado });
  if (emp.slug) {
    await updateDoc(doc(db, 'agencias_publicas', emp.slug), { activa: nextEstado === 'activa' });
  }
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
    window.showToast('Credenciales y enlace de agencia copiados al portapapeles.', 'success');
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
    const data = snap.exists() ? snap.data() : { saldo: 0, modoCobro: 'membresia_semanal', valorPorPedido: 900, limiteSaldoBloqueo: -9000 };
    const now = new Date();
    const currentExp = data.membresiaVence?.toDate ? data.membresiaVence.toDate() : (data.membresiaVence ? new Date(data.membresiaVence) : now);
    const baseDate = currentExp > now ? currentExp : now;
    const nextExp = new Date(baseDate.getTime() + 7 * 24 * 60 * 60 * 1000);
    nuevaFechaStr = nextExp.toLocaleDateString('es-CO');

    tx.set(billRef, {
      ...data,
      modoCobro: 'membresia_semanal',
      membresiaVence: nextExp,
      ultimaRecarga: serverTimestamp()
    }, { merge: true });
  });

  await addDoc(movCol, {
    tipo: 'renovacion_membresia_7d',
    monto: 0,
    nota: `Renovación semanal (+7 días hasta ${nuevaFechaStr})`,
    cajeroUid: currentContext.user.uid,
    cajeroNombre: currentContext.profile?.nombre || currentContext.profile?.correo,
    fecha: serverTimestamp()
  });

  if (emp.estado === 'suspendida') {
    await setEmpresaEstado(emp, 'activa');
  }
  await loadBillingAndActivityForEmpresas();
  renderKPIs();
  renderEmpresasGrid();
  window.showToast(`Membresía renovada +7 días (vence ${nuevaFechaStr}).`, 'success');
}

function openModal(htmlContent) {
  const backdrop = rootEl.querySelector('#sa-modal-backdrop');
  const card = rootEl.querySelector('#sa-modal-card');
  card.innerHTML = htmlContent;
  backdrop.classList.remove('hidden');

  card.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', closeModal);
  });
}

function closeModal() {
  if (unsubAuditOrders) { unsubAuditOrders(); unsubAuditOrders = null; }
  if (unsubAuditDrivers) { unsubAuditDrivers(); unsubAuditDrivers = null; }
  rootEl.querySelector('#sa-modal-backdrop').classList.add('hidden');
}

function openRecargarModal(emp) {
  const bill = state.billingMap[emp.id] || { saldo: 0 };
  openModal(`
    <div class="p-6 space-y-5">
      <div class="flex items-center justify-between border-b border-slate-800 pb-4">
        <div>
          <h3 class="text-lg font-extrabold text-white">Recargar Saldo Prepago</h3>
          <p class="text-xs text-slate-400">${emp.nombreComercial} &bull; Saldo actual: <span class="font-mono font-bold text-white">${formatCOP(bill.saldo || 0)}</span></p>
        </div>
        <button data-close-modal class="text-slate-400 hover:text-white text-xl font-bold">&times;</button>
      </div>

      <form id="sa-form-recarga" class="space-y-4">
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
    b.addEventListener('click', () => {
      card.querySelector('#sa-recarga-monto').value = b.dataset.quickAmt;
    });
  });

  card.querySelector('#sa-form-recarga').addEventListener('submit', async (e) => {
    e.preventDefault();
    const monto = Number(card.querySelector('#sa-recarga-monto').value);
    const nota = card.querySelector('#sa-recarga-nota').value.trim();
    if (monto <= 0) return;

    const billRef = doc(db, 'empresas', emp.id, 'privado_plataforma', 'billing');
    let nuevoSaldo = 0;

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(billRef);
      const data = snap.exists() ? snap.data() : { saldo: 0, modoCobro: 'por_pedido', valorPorPedido: 900, limiteSaldoBloqueo: -9000 };
      nuevoSaldo = Number(data.saldo || 0) + monto;
      tx.set(billRef, {
        ...data,
        saldo: nuevoSaldo,
        ultimaRecarga: serverTimestamp()
      }, { merge: true });
    });

    await addDoc(collection(db, 'empresas', emp.id, 'privado_plataforma', 'billing', 'movimientos'), {
      tipo: 'recarga_saldo',
      monto,
      nota,
      cajeroUid: currentContext.user.uid,
      cajeroNombre: currentContext.profile?.nombre || currentContext.profile?.correo,
      fecha: serverTimestamp()
    });

    if (emp.estado === 'suspendida' && nuevoSaldo > -9000) {
      await setEmpresaEstado(emp, 'activa');
    }

    closeModal();
    await loadBillingAndActivityForEmpresas();
    renderKPIs();
    renderEmpresasGrid();
    window.showToast(`Recarga de ${formatCOP(monto)} aplicada. Nuevo saldo: ${formatCOP(nuevoSaldo)}.`, 'success');
  });
}

function openEmpresaFormModal(existingEmp = null) {
  const isEdit = Boolean(existingEmp);
  const bill = existingEmp ? (state.billingMap[existingEmp.id] || {}) : {};

  openModal(`
    <div class="p-6 space-y-5">
      <div class="flex items-center justify-between border-b border-slate-800 pb-4">
        <h3 class="text-lg font-extrabold text-white">${isEdit ? `Editar ${existingEmp.nombreComercial}` : 'Registrar Nuevo Gerente / Empresa'}</h3>
        <button data-close-modal class="text-slate-400 hover:text-white text-xl font-bold">&times;</button>
      </div>

      <form id="sa-form-empresa" class="space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Nombre Comercial de Agencia</label>
            <input id="sa-emp-nombre" type="text" required value="${existingEmp?.nombreComercial || ''}" placeholder="Ej: TIME DOMICILIOS" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm font-semibold" />
          </div>
          <div>
            <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Código Corto de Agencia</label>
            <input id="sa-emp-codigo" type="text" required value="${existingEmp?.codigoCorto || ''}" placeholder="Ej: TIME01" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white font-mono text-sm uppercase" />
          </div>
          <div>
            <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Nombre del Gerente</label>
            <input id="sa-emp-gerente" type="text" required value="${existingEmp?.gerenteNombre || ''}" placeholder="Nombre completo" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm" />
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
              <option value="por_pedido" ${bill.modoCobro !== 'membresia_semanal' ? 'selected' : ''}>Por Pedido ($900 COP / pedido)</option>
              <option value="membresia_semanal" ${bill.modoCobro === 'membresia_semanal' ? 'selected' : ''}>Membresía Semanal (+7 días)</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Color de Marca Blanca</label>
            <input id="sa-emp-color" type="color" value="${existingEmp?.colorPrimario || '#2563EB'}" class="w-full h-10 p-1 rounded-xl bg-[#090D16] border border-slate-700 cursor-pointer" />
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

      if (isEdit) {
        await updateDoc(doc(db, 'empresas', existingEmp.id), {
          nombreComercial,
          codigoCorto,
          gerenteNombre,
          whatsappCentral,
          telefono: whatsappCentral,
          colorPrimario
        });
        await setDoc(doc(db, 'agencias_publicas', existingEmp.slug || slug), {
          empresaId: existingEmp.id,
          slug: existingEmp.slug || slug,
          codigoCorto,
          nombreComercial,
          colorPrimario,
          whatsappCentral,
          activa: existingEmp.estado !== 'suspendida'
        }, { merge: true });
        await setDoc(doc(db, 'empresas', existingEmp.id, 'privado_plataforma', 'billing'), {
          modoCobro
        }, { merge: true });
        window.showToast('Empresa actualizada correctamente.', 'success');
      } else {
        const email = card.querySelector('#sa-emp-email').value.trim();
        const password = card.querySelector('#sa-emp-pass').value;
        const gerenteUid = await createSecondaryAuthUser(email, password);
        const empresaRef = doc(collection(db, 'empresas'));
        const empresaId = empresaRef.id;

        const defaultTariffs = {
          baseMinima: 8000,
          kmBaseIncluidos: 2,
          kmAdicional: 2050,
          sectoresEspeciales: [
            { id: 'porfia', nombre: 'Ciudad Porfía', tarifaFija: 12000, kmIncluidos: 5, lat: 4.0842, lng: -73.6635, radioKm: 2.2 },
            { id: 'lamadrid', nombre: 'La Madrid', tarifaFija: 14000, kmIncluidos: 6, lat: 4.0725, lng: -73.6515, radioKm: 2.0 },
            { id: 'amarilo', nombre: 'Hacienda Rosa Blanca / Amarilo', tarifaFija: 11000, kmIncluidos: 4, lat: 4.1112, lng: -73.6238, radioKm: 1.6 },
            { id: 'catama', nombre: 'Catama / La Reliquia', tarifaFija: 11000, kmIncluidos: 4.5, lat: 4.1220, lng: -73.5910, radioKm: 2.0 }
          ]
        };

        await setDoc(empresaRef, {
          empresaId,
          nombreComercial,
          slug,
          codigoCorto,
          nit: '',
          telefono: whatsappCentral,
          whatsappCentral,
          direccion: 'Villavicencio, Meta',
          logoUrl: '',
          colorPrimario,
          estado: 'activa',
          gerenteUid,
          gerenteNombre,
          gerenteCorreo: email,
          tarifas: defaultTariffs,
          porcentajeDomiciliarioDefault: 75,
          creadoEn: serverTimestamp()
        });

        await setDoc(doc(db, 'usuarios', gerenteUid), {
          uid: gerenteUid,
          correo: email,
          nombre: gerenteNombre,
          telefono: whatsappCentral,
          rol: 'empresa',
          empresaId,
          activo: true,
          fcmTokens: [],
          creadoEn: serverTimestamp()
        });

        await setDoc(doc(db, 'agencias_publicas', slug), {
          empresaId,
          slug,
          codigoCorto,
          nombreComercial,
          logoUrl: '',
          colorPrimario,
          whatsappCentral,
          activa: true,
          tarifas: defaultTariffs
        });

        const next7Days = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        await setDoc(doc(db, 'empresas', empresaId, 'privado_plataforma', 'billing'), {
          modoCobro,
          valorPorPedido: 900,
          limiteSaldoBloqueo: -9000,
          saldo: 0,
          membresiaVence: modoCobro === 'membresia_semanal' ? next7Days : null,
          pedidosCobradosIds: [],
          ultimaRecarga: serverTimestamp()
        });

        state.lastCreatedCredentials[empresaId] = { password };
        window.showToast(`Empresa ${nombreComercial} creada con éxito.`, 'success');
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
        <div>
          <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Nombre Completo</label>
          <input id="sa-caj-nombre" type="text" required placeholder="Nombre del cajero" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm" />
        </div>
        <div>
          <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Correo de Acceso</label>
          <input id="sa-caj-email" type="email" required placeholder="cajero@plataforma.com" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white text-sm" />
        </div>
        <div>
          <label class="block text-xs font-bold uppercase text-slate-400 mb-1">Contraseña</label>
          <input id="sa-caj-pass" type="text" required minlength="6" placeholder="Mínimo 6 caracteres" class="w-full px-3.5 py-2.5 rounded-xl bg-[#090D16] border border-slate-700 text-white font-mono text-sm" />
        </div>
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

      await setDoc(doc(db, 'plataforma_staff', uid), {
        uid,
        nombre,
        correo,
        rol: 'cajero_plataforma',
        activo: true,
        creadoEn: serverTimestamp()
      });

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
          <h3 class="text-lg font-extrabold text-white">Auditoría en Vivo: ${emp.nombreComercial}</h3>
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
      if (snap.empty) {
        el.innerHTML = '<p class="text-slate-500">Sin pedidos registrados aún.</p>';
        return;
      }
      const ordersCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      el.innerHTML = ordersCache.map((p) => {
        const prodPag = Number(p.valorProductosPagadosPorDomiciliario || 0);
        const vistoTxt = p.vistoPorDomiciliario ? 'Visto ✓' : 'Sin ver';
        return `
          <div class="p-2.5 rounded-lg bg-[#111827] border border-slate-800 flex items-center justify-between gap-2">
            <div>
              <p class="font-bold text-white">#${p.numeroOrden || p.id.slice(0, 6)} &bull; ${p.tipoServicio || 'servicio'} <span class="text-[10px] ${p.vistoPorDomiciliario ? 'text-emerald-400' : 'text-amber-400'}">(${vistoTxt})</span></p>
              <p class="text-slate-400 truncate max-w-[210px]">${p.destino?.textoNormalizado || ''}</p>
              ${prodPag > 0 ? `<p class="text-[10px] text-amber-300 font-mono">Prod. pagados dom: ${formatCOP(prodPag)}</p>` : ''}
            </div>
            <div class="text-right space-y-1">
              <span class="px-2 py-0.5 rounded bg-slate-800 text-blue-300 font-bold uppercase text-[10px]">${p.estado}</span>
              <p class="font-mono text-emerald-400 font-bold">${formatCOP(p.totalPagar || 0)}</p>
              <button data-sa-inv="${p.id}" type="button" class="px-2 py-0.5 rounded bg-slate-700 hover:bg-slate-600 text-[10px] font-bold text-white">Factura</button>
            </div>
          </div>
        `;
      }).join('');

      el.querySelectorAll('[data-sa-inv]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const ord = ordersCache.find((x) => x.id === btn.dataset.saInv);
          if (ord) showBrandInvoiceModal(ord, emp, 'superadmin');
        });
      });
    }
  );

  unsubAuditDrivers = onSnapshot(
    query(collection(db, 'empresas', emp.id, 'domiciliarios'), orderBy('colaTimestamp', 'asc')),
    (snap) => {
      const el = rootEl.querySelector('#sa-audit-drivers');
      if (!el) return;
      if (snap.empty) {
        el.innerHTML = '<p class="text-slate-500">Sin domiciliarios registrados.</p>';
        return;
      }
      el.innerHTML = snap.docs.map((d, idx) => {
        const dr = d.data();
        return `
          <div class="p-2.5 rounded-lg bg-[#111827] border border-slate-800 flex items-center justify-between">
            <div>
              <p class="font-bold text-white">${idx + 1}. ${dr.nombre}</p>
              <p class="text-slate-400">${dr.vehiculo || ''} ${dr.motivoPausa ? `• Pausa: ${dr.motivoPausa}` : ''}</p>
            </div>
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
  let totalDiscounted = 0;
  let autoSuspendedCount = 0;

  try {
    for (const emp of state.empresas) {
      const billRef = doc(db, 'empresas', emp.id, 'privado_plataforma', 'billing');
      const billSnap = await getDoc(billRef);
      if (!billSnap.exists()) continue;

      const bill = billSnap.data();
      const modo = bill.modoCobro || bill.modeloCobro || 'por_pedido';
      const saldoActual = Number(bill.saldo ?? bill.saldoCop ?? 0);

      if (modo === 'membresia_semanal') {
        const vence = bill.membresiaVence?.toDate ? bill.membresiaVence.toDate() : (bill.membresiaVence ? new Date(bill.membresiaVence) : null);
        if (vence && vence.getTime() < Date.now() && emp.estado === 'activa') {
          await setEmpresaEstado(emp, 'suspendida');
          autoSuspendedCount++;
        }
        continue;
      }

      const deliveredSnap = await getDocs(
        query(collection(db, 'empresas', emp.id, 'pedidos'), where('estado', '==', 'entregado'))
      );

      const alreadyCharged = new Set(bill.pedidosCobradosIds || []);
      const unchargedIds = deliveredSnap.docs.map((d) => d.id).filter((id) => !alreadyCharged.has(id));

      if (unchargedIds.length > 0) {
        const feePerOrder = Number(bill.valorPorPedido || 900);
        const totalFee = unchargedIds.length * feePerOrder;
        const limitBlock = Number(bill.limiteSaldoBloqueo ?? bill.limiteCreditoNegativo ?? -9000);
        let newBalance = 0;

        await runTransaction(db, async (tx) => {
          const fresh = await tx.get(billRef);
          const freshData = fresh.data();
          const curVal = Number(freshData.saldo ?? freshData.saldoCop ?? saldoActual);
          newBalance = curVal - totalFee;
          const updatedIds = [...(freshData.pedidosCobradosIds || []), ...unchargedIds];
          tx.set(billRef, {
            saldo: newBalance,
            saldoCop: newBalance,
            pedidosCobradosIds: updatedIds
          }, { merge: true });
        });

        await addDoc(collection(db, 'empresas', emp.id, 'privado_plataforma', 'billing', 'movimientos'), {
          tipo: 'cobro_pedidos',
          monto: -totalFee,
          nota: `Descuento automático por ${unchargedIds.length} pedido(s) entregado(s) x $900`,
          cajeroUid: currentContext.user.uid,
          fecha: serverTimestamp()
        });

        totalDiscounted += totalFee;

        if (newBalance <= limitBlock && emp.estado === 'activa') {
          await setEmpresaEstado(emp, 'suspendida');
          autoSuspendedCount++;
        }
      }
    }

    await loadBillingAndActivityForEmpresas();
    renderKPIs();
    renderEmpresasGrid();

    if (showSummaryToast) {
      window.showToast(
        `Conciliación completa: ${formatCOP(totalDiscounted)} descontados. Empresas bloqueadas: ${autoSuspendedCount}.`,
        'info'
      );
    }
  } catch (err) {
    console.error('Error conciliando cobros:', err);
    if (showSummaryToast) window.showToast('Error al conciliar cobros.', 'error');
  } finally {
    state.isReconciling = false;
  }
}
