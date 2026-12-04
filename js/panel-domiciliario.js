import {
  db,
  doc,
  getDoc,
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
  logoutCurrentUser,
  formatCOP,
  applyCompanyManifest,
  registerDeviceFCMToken
} from './firebase-config.js';
import { showBrandInvoiceModal } from './invoice-generator.js';

let rootEl = null;
let currentContext = null;
let empresaId = null;
let driverId = null;

const unsubs = [];
let autoAcceptTimer = null;
let autoAcceptBusy = false;

// Bucle persistente de vibración y tono hasta tocar "Ya vi el domicilio"
let alertLoopTimer = null;
let alertPedidoId = null;
let alertAudioCtx = null;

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


function getDriverBankDetails(dr) {
  return dr?.datosPago || {
    metodo: dr?.metodoPago || 'Nequi',
    entidad: dr?.entidadPago || 'Nequi',
    numeroCuenta: dr?.cuentaPago || '',
    titular: dr?.nombre || '',
    notaPago: dr?.notaPago || ''
  };
}

const state = {
  empresa: null,
  driver: null,
  orders: [],
  vales: [],
  activeTab: 'turno',
  cortePeriodo: 'dia'
};

export async function initDomiciliarioPanel(container, context) {
  rootEl = container;
  currentContext = context;
  empresaId = context.empresaId || context.profile?.empresaId;
  driverId = context.profile?.domiciliarioId || context.user?.uid;

  if (!empresaId || !driverId) {
    window.showToast('No se encontró la sesión del domiciliario.', 'error');
    return;
  }

  state.empresa = context.empresaData || null;
  if (state.empresa) applyCompanyManifest(state.empresa);
  renderShell();
  bindEvents();
  startRealtimeListeners();
  startAutoAcceptLoop();
}

export function destroyDomiciliarioPanel() {
  stopDomicilioAlertLoop();
  stopAutoAcceptLoop();
  cleanupListeners();
}

function stopAutoAcceptLoop() {
  if (autoAcceptTimer) {
    clearInterval(autoAcceptTimer);
    autoAcceptTimer = null;
  }
}

function cleanupListeners() {
  while (unsubs.length) {
    const fn = unsubs.pop();
    if (typeof fn === 'function') fn();
  }
}

function unlockAlertAudio() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx && !alertAudioCtx) {
      alertAudioCtx = new AudioCtx();
    }
    if (alertAudioCtx && alertAudioCtx.state === 'suspended') {
      alertAudioCtx.resume();
    }
  } catch (e) {
    console.warn('No se pudo inicializar AudioContext:', e);
  }
}

function playAlertPulse() {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate([500, 150, 500, 150, 500]);
  }
  try {
    if (!alertAudioCtx || alertAudioCtx.state !== 'running') return;
    const now = alertAudioCtx.currentTime;
    [0, 0.22, 0.44].forEach((offset, idx) => {
      const osc = alertAudioCtx.createOscillator();
      const gain = alertAudioCtx.createGain();
      osc.type = 'sawtooth';
      const freq = idx === 0 ? 920 : (idx === 1 ? 1240 : 1480);
      osc.frequency.setValueAtTime(freq, now + offset);

      gain.gain.setValueAtTime(0.001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.35, now + offset + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.18);

      osc.connect(gain);
      gain.connect(alertAudioCtx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.2);
    });
  } catch (e) {
    console.warn('Error reproduciendo tono de alerta:', e);
  }
}

function startDomicilioAlertLoop(pedidoId) {
  if (!pedidoId) return;
  if (alertPedidoId === pedidoId && alertLoopTimer) return;
  stopDomicilioAlertLoop();
  alertPedidoId = pedidoId;
  playAlertPulse();
  alertLoopTimer = setInterval(playAlertPulse, 3000);
}

function stopDomicilioAlertLoop() {
  if (alertLoopTimer) {
    clearInterval(alertLoopTimer);
    alertLoopTimer = null;
  }
  alertPedidoId = null;
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(0);
  }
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

function isWithinDriverSchedule(driver, now = new Date()) {
  if (!driver) return true;
  const h = driver.horario || {};
  if (h.activo === false) return true;

  const dayKey = getCurrentDayKey(now);
  const diasDescanso = Array.isArray(driver.diasDescanso) ? driver.diasDescanso : [];
  const diasLaborales = Array.isArray(h.diasLaborales) ? h.diasLaborales : DIAS_SEMANA;

  if (diasDescanso.includes(dayKey) || !diasLaborales.includes(dayKey)) {
    return false;
  }

  const startMin = parseHHMMToMinutes(h.inicio || '06:00', 360);
  const endMin = parseHHMMToMinutes(h.fin || '23:30', 1410);
  const curMin = getCurrentMinutesOfDay(now);

  if (endMin >= startMin) {
    return curMin >= startMin && curMin <= endMin;
  }
  return curMin >= startMin || curMin <= endMin;
}

function escapeHtmlAttr(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

function getBaseDisponible() {
  if (!state.driver) return 0;
  const baseActual = Number(state.driver.baseActual ?? state.driver.baseAsignada ?? 0);
  const descontarBase = state.empresa?.automatizacion?.descontarBaseEnPrestamos !== false;
  if (!descontarBase) return baseActual;

  const descPrestamos = state.vales
    .filter((v) => !v.liquidado && v.tipo === 'prestamo_a_domiciliario' && v.afectaBase === true)
    .reduce((sum, v) => sum + Number(v.monto || 0), 0);

  return Math.max(0, baseActual - descPrestamos);
}

function canAutoTakeOrder(order, driver = state.driver) {
  if (!driver || driver.activo === false) return { ok: false, reason: 'Inactivo' };
  if (driver.estadoTurno !== 'conectado') return { ok: false, reason: 'No conectado' };
  if (driver.pedidoActivoId) return { ok: false, reason: 'Ya tiene pedido activo' };

  const respetarHorario = state.empresa?.automatizacion?.respetarHorarioYDescanso !== false;
  if (respetarHorario && !isWithinDriverSchedule(driver)) {
    return { ok: false, reason: 'Fuera de horario o en día de descanso' };
  }

  const exigirBase = state.empresa?.automatizacion?.exigirBaseMinima === true;
  const reqBase = Number(order.baseRequerida ?? (exigirBase ? (state.empresa?.automatizacion?.baseMinimaRequerida ?? state.empresa?.baseMinimaDomiciliario ?? 0) : 0));
  if (reqBase > 0 && getBaseDisponible() < reqBase) {
    return { ok: false, reason: 'Base insuficiente' };
  }

  return { ok: true, reason: 'Listo para auto-tomar' };
}

function startAutoAcceptLoop() {
  stopAutoAcceptLoop();
  const tick = async () => {
    if (autoAcceptBusy || !empresaId || !driverId || !state.driver) return;
    if (state.empresa?.estado === 'suspendida') return;

    const autoEnabled = state.empresa?.automatizacion?.asignacionAutomatica !== false;
    const driverAutoEnabled = state.driver.autoAceptarPedidos !== false;
    if (!autoEnabled || !driverAutoEnabled) return;

    if (state.driver.estadoTurno !== 'conectado' || state.driver.pedidoActivoId) return;
    if (!canAutoTakeOrder({ baseRequerida: 0 }, state.driver).ok) return;

    const candidate = [...state.orders]
      .filter((o) => !o.domiciliarioId && ['buscando_domiciliario', 'pendiente_asignacion'].includes(o.estado))
      .sort((a, b) => {
        const ta = a.creadoEn?.toMillis ? a.creadoEn.toMillis() : 0;
        const tb = b.creadoEn?.toMillis ? b.creadoEn.toMillis() : 0;
        return ta - tb;
      })
      .find((o) => canAutoTakeOrder(o, state.driver).ok);

    if (!candidate) return;

    autoAcceptBusy = true;
    try {
      const orderRef = doc(db, 'empresas', empresaId, 'pedidos', candidate.id);
      const driverRef = doc(db, 'empresas', empresaId, 'domiciliarios', driverId);
      const finanzasRef = doc(db, 'empresas', empresaId, 'finanzas_privadas', candidate.id);

      const taken = await runTransaction(db, async (tx) => {
        const oSnap = await tx.get(orderRef);
        const dSnap = await tx.get(driverRef);
        if (!oSnap.exists() || !dSnap.exists()) return false;

        const oData = oSnap.data();
        const dData = dSnap.data();
        if (oData.domiciliarioId || !['buscando_domiciliario', 'pendiente_asignacion'].includes(oData.estado)) return false;
        if (dData.activo === false || dData.estadoTurno !== 'conectado' || dData.pedidoActivoId) return false;
        if (!canAutoTakeOrder({ ...oData, id: candidate.id }, { id: dSnap.id, ...dData }).ok) return false;

        const pct = Number(dData.porcentajeComision || state.empresa?.porcentajeDomiciliarioDefault || 75);
        const valorEnvio = Number(oData.valorEnvio || 0);
        const gananciaDomiciliario = Math.round((valorEnvio * pct) / 100);
        const comisionEmpresaValor = valorEnvio - gananciaDomiciliario;
        const prodAdelantados = Number(oData.valorProductosPagadosPorDomiciliario || oData.subtotalProductos || 0);

        tx.update(orderRef, {
          domiciliarioId: driverId,
          domiciliarioNombre: dData.nombre,
          porcentajeDomiciliario: pct,
          gananciaDomiciliario,
          asignacionAutomatica: true,
          vistoPorDomiciliario: false,
          totalPagar: valorEnvio + prodAdelantados,
          estado: 'asignado'
        });

        tx.set(finanzasRef, {
          pedidoId: candidate.id,
          comisionEmpresaPorcentaje: 100 - pct,
          comisionEmpresaValor,
          totalServicio: valorEnvio,
          fecha: serverTimestamp()
        }, { merge: true });

        tx.update(driverRef, {
          estadoTurno: 'en_servicio',
          pedidoActivoId: candidate.id
        });
        return true;
      });

      if (taken && typeof window.showToast === 'function') {
        window.showToast(`Pedido #${candidate.numeroOrden || candidate.id.slice(0, 6)} tomado automáticamente.`, 'success');
      }
    } catch (err) {
      console.error('Error en auto-aceptación:', err);
    } finally {
      autoAcceptBusy = false;
    }
  };

  tick();
  const sec = Number(state.empresa?.automatizacion?.reintentoSegundos || 15);
  autoAcceptTimer = setInterval(tick, Math.max(5000, sec * 1000));
}

function renderShell() {
  const empName = state.empresa?.nombreComercial || 'Agencia de Domicilios';
  const brandColor = state.empresa?.colorPrimario || '#0F172A';

  rootEl.innerHTML = `
    <div class="min-h-screen bg-slate-100 text-slate-900 flex flex-col">
      <header class="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 py-3 shadow-sm">
        <div class="max-w-4xl mx-auto flex items-center justify-between gap-2">
          <div class="flex items-center gap-2.5">
            <div class="w-10 h-10 rounded-xl text-white font-extrabold flex items-center justify-center overflow-hidden" style="background-color: ${brandColor}">
              ${state.empresa?.logoUrl ? `<img src="${state.empresa.logoUrl}" class="w-full h-full object-cover" alt="Logo" />` : (empName.slice(0, 2).toUpperCase())}
            </div>
            <div>
              <h1 class="text-sm sm:text-base font-extrabold text-slate-900 leading-tight">${empName}</h1>
              <p class="text-[11px] text-slate-500">Panel Domiciliario &bull; Villavicencio</p>
            </div>
          </div>

          <div class="flex items-center gap-1.5">
            <button id="dom-btn-alerts" type="button" class="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold transition">Alertas</button>
            <button id="dom-btn-logout" type="button" class="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition">Salir</button>
          </div>
        </div>

        <nav class="max-w-4xl mx-auto flex items-center gap-1.5 mt-3 pt-2.5 border-t border-slate-100 overflow-x-auto">
          ${[
            { id: 'turno', label: 'Turno & Servicio' },
            { id: 'agenda', label: 'Horario, Descanso & Base' },
            { id: 'cortes', label: 'Mis Cortes & Vales' }
          ].map((t) => `
            <button data-dom-tab="${t.id}" class="dom-tab-btn whitespace-nowrap px-3.5 py-1.5 rounded-xl text-xs font-extrabold transition ${t.id === state.activeTab ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}">${t.label}</button>
          `).join('')}
        </nav>
      </header>

      <main id="dom-content" class="max-w-4xl w-full mx-auto px-4 py-5 flex-1"></main>

      <div id="dom-modal-backdrop" class="hidden fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
        <div id="dom-modal-card" class="bg-white rounded-2xl max-w-md w-full shadow-2xl overflow-hidden"></div>
      </div>
    </div>
  `;
}

function bindEvents() {
  rootEl.addEventListener('pointerdown', unlockAlertAudio, { passive: true });

  rootEl.querySelector('#dom-btn-alerts').addEventListener('click', () => {
    unlockAlertAudio();
    playAlertPulse();
    registerDeviceFCMToken(currentContext?.user?.uid || null, null, './firebase-messaging-sw.js').then((diag) => {
      console.log('Diagnóstico alertas domiciliario:', diag);
      if (typeof window.showToast === 'function') {
        window.showToast(diag.reason, diag.ok ? 'success' : 'error');
      }
    });
  });

  rootEl.querySelector('#dom-btn-logout').addEventListener('click', async () => {
    destroyDomiciliarioPanel();
    await logoutCurrentUser();
    window.AppRouter.showAuth();
  });

  rootEl.querySelectorAll('.dom-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      unlockAlertAudio();
      state.activeTab = btn.dataset.domTab;
      rootEl.querySelectorAll('.dom-tab-btn').forEach((b) => {
        b.className = b.dataset.domTab === state.activeTab
          ? 'dom-tab-btn whitespace-nowrap px-3.5 py-1.5 rounded-xl text-xs font-extrabold transition bg-slate-900 text-white'
          : 'dom-tab-btn whitespace-nowrap px-3.5 py-1.5 rounded-xl text-xs font-extrabold transition text-slate-600 hover:bg-slate-100';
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
    applyCompanyManifest(state.empresa);
    if (state.empresa.estado === 'suspendida') {
      destroyDomiciliarioPanel();
      window.AppRouter.showSuspended();
      return;
    }
    startAutoAcceptLoop();
    renderActiveTab();
  }));

  unsubs.push(onSnapshot(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), (snap) => {
    if (!snap.exists()) return;
    state.driver = { id: snap.id, ...snap.data() };
    startAutoAcceptLoop();
    renderActiveTab();
  }));

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'pedidos'), orderBy('creadoEn', 'desc'), limit(150)),
    (snap) => {
      state.orders = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderActiveTab();
    }
  ));

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'prestamos_vales'), where('domiciliarioId', '==', driverId)),
    (snap) => {
      state.vales = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderActiveTab();
    }
  ));
}

function renderActiveTab() {
  const container = rootEl.querySelector('#dom-content');
  if (!container || !state.driver) return;

  if (state.activeTab === 'turno') renderTurnoTab(container);
  else if (state.activeTab === 'agenda') renderAgendaTab(container);
  else if (state.activeTab === 'cortes') renderCortesTab(container);
}

function renderTurnoTab(container) {
  const dr = state.driver;
  const activeOrder = state.orders.find((o) =>
    o.id === dr.pedidoActivoId ||
    (o.domiciliarioId === driverId && !['entregado', 'cancelado', 'rechazado'].includes(o.estado))
  );
  const availableOrders = state.orders.filter((o) =>
    !o.domiciliarioId && ['buscando_domiciliario', 'pendiente_asignacion'].includes(o.estado)
  );
  const inSchedule = isWithinDriverSchedule(dr);
  const baseDisp = getBaseDisponible();
  const autoOn = (state.empresa?.automatizacion?.asignacionAutomatica !== false) && (dr.autoAceptarPedidos !== false);

  const needsAck = Boolean(activeOrder && activeOrder.vistoPorDomiciliario !== true);
  if (needsAck) {
    startDomicilioAlertLoop(activeOrder.id);
  } else {
    stopDomicilioAlertLoop();
  }

  const prodPagadosActual = Number(activeOrder?.valorProductosPagadosPorDomiciliario ?? activeOrder?.subtotalProductos ?? 0);
  const leTocoPagarProd = Boolean(activeOrder?.leTocoPagarProductos || prodPagadosActual > 0);
  const envioActual = Number(activeOrder?.valorEnvio || 0);
  const totalCalculadoActual = envioActual + (leTocoPagarProd ? prodPagadosActual : 0);

  const badgeMap = {
    conectado: { text: 'CONECTADO EN COLA', cls: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
    en_servicio: { text: 'EN SERVICIO', cls: 'bg-blue-100 text-blue-800 border-blue-300' },
    en_pausa: { text: 'EN PAUSA', cls: 'bg-amber-100 text-amber-800 border-amber-300' },
    desconectado: { text: 'DESCONECTADO', cls: 'bg-slate-200 text-slate-700 border-slate-300' }
  };
  const b = badgeMap[dr.estadoTurno] || badgeMap.desconectado;

  container.innerHTML = `
    <div class="space-y-5">
      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-lg font-extrabold text-slate-900">Hola, ${dr.nombre}</h2>
            <p class="text-xs text-slate-500">${dr.vehiculo || 'Moto'} &bull; Placa: <strong>${dr.placa || 'N/A'}</strong> &bull; Base disponible: <strong class="font-mono text-slate-800">${formatCOP(baseDisp)}</strong></p>
            <p class="text-[11px] mt-0.5 font-semibold ${inSchedule ? 'text-emerald-700' : 'text-amber-700'}">
              ${inSchedule ? 'Dentro de tu horario laboral y día activo' : 'Fuera de horario o en día de descanso'}
            </p>
          </div>
          <div class="flex items-center gap-2">
            <button id="dom-btn-datos-pago" type="button" class="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-extrabold transition">💳 Mis Datos de Cobro</button>
            <span class="px-3 py-1 rounded-full text-xs font-extrabold border ${b.cls}">${b.text}</span>
          </div>
        </div>

        ${dr.estadoTurno === 'en_pausa' && dr.motivoPausa ? `
          <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 font-semibold">
            Motivo de pausa: <strong>${dr.motivoPausa}</strong>
          </div>
        ` : ''}

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <button id="dom-btn-connect" ${dr.estadoTurno === 'en_servicio' ? 'disabled' : ''} class="py-3 px-4 rounded-xl font-extrabold text-xs transition ${dr.estadoTurno === 'en_servicio' ? 'bg-slate-100 text-slate-400 cursor-not-allowed' : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm'}">
            ${dr.estadoTurno === 'conectado' ? '✓ Conectado en Cola' : 'Conectar a Cola FIFO'}
          </button>
          <button id="dom-btn-pause" ${dr.estadoTurno === 'en_servicio' ? 'disabled' : ''} class="py-3 px-4 rounded-xl font-extrabold text-xs transition ${dr.estadoTurno === 'en_servicio' ? 'bg-slate-100 text-slate-400 cursor-not-allowed' : 'bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-sm'}">
            Tomar Pausa (Con Motivo)
          </button>
          <button id="dom-btn-disconnect" ${dr.estadoTurno === 'en_servicio' ? 'disabled' : ''} class="py-3 px-4 rounded-xl font-extrabold text-xs transition ${dr.estadoTurno === 'en_servicio' ? 'bg-slate-100 text-slate-400 cursor-not-allowed' : 'bg-slate-900 hover:bg-slate-800 text-white shadow-sm'}">
            Desconectar Turno
          </button>
        </div>

        <label class="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between text-xs cursor-pointer">
          <div>
            <p class="font-extrabold text-slate-900">Auto-aceptar pedidos elegibles automáticamente</p>
            <p class="text-slate-500">${autoOn ? 'Activo: tomará automáticamente pedidos que cumplan tu horario, descanso y base.' : 'Desactivado por gerencia o por ti.'}</p>
          </div>
          <input id="dom-chk-auto-accept" type="checkbox" ${dr.autoAceptarPedidos !== false ? 'checked' : ''} class="w-4 h-4" />
        </label>
      </div>

      ${activeOrder ? `
        <div class="bg-white border-2 ${needsAck ? 'border-rose-500' : 'border-blue-500'} rounded-2xl p-5 shadow-md space-y-4">
          ${needsAck ? `
            <div class="p-4 rounded-2xl bg-rose-600 text-white flex flex-col sm:flex-row items-center justify-between gap-3 shadow-lg animate-pulse">
              <div>
                <p class="text-xs font-extrabold uppercase tracking-wider">🔔 NUEVO DOMICILIO ASIGNADO</p>
                <p class="text-sm font-bold mt-0.5">Vibrando y sonando hasta que confirmes que ya viste el domicilio.</p>
              </div>
              <button id="dom-btn-ya-vi" type="button" class="w-full sm:w-auto px-5 py-3 rounded-xl bg-white text-rose-700 hover:bg-rose-50 text-xs font-black uppercase shadow">
                ✓ Ya vi el domicilio
              </button>
            </div>
          ` : `
            <div class="flex items-center justify-between bg-emerald-50 border border-emerald-200 rounded-xl px-3.5 py-2 text-xs text-emerald-800 font-bold">
              <span>✓ Domicilio confirmado y visto</span>
              <span class="font-mono text-[11px]">#${activeOrder.numeroOrden || activeOrder.id.slice(0, 6)}</span>
            </div>
          `}

          <div class="flex items-center justify-between">
            <div>
              <span class="px-2.5 py-0.5 rounded-md bg-blue-600 text-white text-[11px] font-extrabold uppercase">Servicio Activo</span>
              <h3 class="text-base font-extrabold text-slate-900 mt-1">Pedido #${activeOrder.numeroOrden || activeOrder.id.slice(0, 6)}</h3>
            </div>
            <div class="text-right">
              <p class="text-lg font-extrabold font-mono text-slate-900">${formatCOP(totalCalculadoActual)}</p>
              <p class="text-[11px] text-slate-500">Envío: ${formatCOP(envioActual)} ${leTocoPagarProd ? `+ Prod: ${formatCOP(prodPagadosActual)}` : ''}</p>
              <p class="text-xs font-bold text-emerald-700">Tu ganancia envío: ${formatCOP(activeOrder.gananciaDomiciliario || 0)}</p>
            </div>
          </div>

          <div class="bg-slate-50 rounded-xl p-3.5 space-y-1.5 text-xs border border-slate-200">
            <p><strong>Origen:</strong> ${activeOrder.origen?.textoNormalizado || activeOrder.restauranteNombre || 'N/A'}</p>
            <p><strong>Destino:</strong> ${activeOrder.destino?.textoNormalizado || 'N/A'}</p>
            <p><strong>Cliente:</strong> ${activeOrder.cliente?.telefono || 'N/A'}</p>
            ${activeOrder.nota ? `<p><strong>Nota:</strong> ${activeOrder.nota}</p>` : ''}
            <p><strong>Estado actual:</strong> <span class="uppercase font-extrabold text-blue-700">${activeOrder.estado}</span></p>
          </div>

          <!-- Control de llegada al local / negocio y cobro al cliente -->
          <div class="bg-amber-50/80 border border-amber-200 rounded-xl p-3.5 space-y-3 text-xs">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label class="p-2.5 rounded-xl bg-white border border-amber-200 flex items-center justify-between gap-2 font-bold text-slate-800 cursor-pointer">
                <span>¿Pagaron el pedido en local?</span>
                <input id="dom-chk-pagado-local" type="checkbox" ${activeOrder.pedidoPagadoEnLocal ? 'checked' : ''} class="w-4 h-4" />
              </label>
              <label class="p-2.5 rounded-xl bg-white border border-amber-200 flex items-center justify-between gap-2 font-bold text-slate-800 cursor-pointer">
                <span>¿Recibiste el domicilio?</span>
                <input id="dom-chk-recibido-dom" type="checkbox" ${activeOrder.recibidoPorDomiciliario ? 'checked' : ''} class="w-4 h-4" />
              </label>
            </div>
            <label class="flex items-center justify-between gap-2 font-extrabold text-slate-900 cursor-pointer">
              <span>¿Te tocó pagar el valor general de los productos?</span>
              <input id="dom-chk-pago-prod" type="checkbox" ${leTocoPagarProd ? 'checked' : ''} class="w-4 h-4" />
            </label>
            <div id="dom-wrap-valor-prod" class="${leTocoPagarProd ? '' : 'hidden'} space-y-1.5">
              <label class="block font-bold uppercase text-[11px] text-slate-600">Valor general de los productos (COP)</label>
              <div class="flex gap-2">
                <input id="dom-inp-valor-prod" type="number" min="0" step="500" value="${leTocoPagarProd ? prodPagadosActual : 0}" placeholder="Ej: 45000" class="flex-1 px-3.5 py-2 rounded-xl border border-amber-300 bg-white font-mono font-bold text-sm text-slate-900" />
                <button id="dom-btn-guardar-prod" type="button" class="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-extrabold text-xs">Guardar Valor</button>
              </div>
              <p class="text-[11px] text-slate-600">Se suma al envío para el cobro total (<strong id="dom-lbl-total-prod" class="font-mono">${formatCOP(totalCalculadoActual)}</strong>) y sale en el recibo Gesadmin.</p>
            </div>
          </div>

          <div class="flex flex-wrap gap-2">
            ${['asignado', 'aceptado_domiciliario', 'en_preparacion', 'listo_para_recoger'].includes(activeOrder.estado) ? `
              <button id="dom-btn-en-camino" class="flex-1 py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold transition">
                Marcar En Camino / Recogido
              </button>
            ` : ''}
            ${activeOrder.estado !== 'entregado' ? `
              <button id="dom-btn-entregado" class="flex-1 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold transition">
                ✓ Marcar como Entregado
              </button>
            ` : ''}
            <button id="dom-btn-invoice-active" class="py-3 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-extrabold transition">
              Factura Gesadmin
            </button>
          </div>
        </div>
      ` : `
        <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-extrabold text-slate-900">Pedidos Disponibles para Tomar (${availableOrders.length})</h3>
            <span class="text-xs text-slate-500">${dr.estadoTurno === 'conectado' ? 'En cola FIFO' : 'Conéctate para tomar pedidos'}</span>
          </div>

          ${availableOrders.length === 0 ? `
            <p class="text-xs text-slate-400 text-center py-6 bg-slate-50 rounded-xl">No hay pedidos libres en este momento.</p>
          ` : availableOrders.map((o) => {
            const check = canAutoTakeOrder(o, dr);
            return `
              <div class="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
                <div class="text-xs space-y-1">
                  <p class="font-extrabold text-slate-900">#${o.numeroOrden || o.id.slice(0, 6)} &bull; <span class="font-mono text-emerald-700">${formatCOP(o.totalPagar || 0)}</span></p>
                  <p class="text-slate-600">${o.origen?.textoNormalizado || o.restauranteNombre || 'Origen'} &rarr; ${o.destino?.textoNormalizado || 'Destino'}</p>
                  <p class="text-[11px] font-semibold ${check.ok ? 'text-emerald-700' : 'text-amber-700'}">${check.reason}</p>
                </div>
                <button data-take-order="${o.id}" ${dr.estadoTurno !== 'conectado' || !check.ok ? 'disabled' : ''} class="px-3.5 py-2 rounded-xl text-xs font-extrabold transition ${dr.estadoTurno === 'conectado' && check.ok ? 'bg-emerald-600 hover:bg-emerald-500 text-white' : 'bg-slate-200 text-slate-400 cursor-not-allowed'}">
                  Tomar Pedido
                </button>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;

  container.querySelector('#dom-btn-connect')?.addEventListener('click', async () => {
    unlockAlertAudio();
    await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
      estadoTurno: 'conectado',
      motivoPausa: '',
      colaTimestamp: Date.now()
    });
    window.showToast('Conectado a la cola FIFO.', 'success');
  });

  container.querySelector('#dom-btn-pause')?.addEventListener('click', () => {
    unlockAlertAudio();
    openPauseModal();
  });

  container.querySelector('#dom-btn-disconnect')?.addEventListener('click', async () => {
    stopDomicilioAlertLoop();
    await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
      estadoTurno: 'desconectado',
      motivoPausa: ''
    });
    window.showToast('Turno desconectado.', 'info');
  });

  container.querySelector('#dom-chk-auto-accept')?.addEventListener('change', async (e) => {
    unlockAlertAudio();
    await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
      autoAceptarPedidos: e.target.checked
    });
    window.showToast(e.target.checked ? 'Auto-aceptación activada.' : 'Auto-aceptación desactivada.', 'info');
  });

  container.querySelector('#dom-btn-datos-pago')?.addEventListener('click', () => {
    const curPay = getDriverBankDetails(dr);
    const modal = document.getElementById('modal-factura');
    const area = document.getElementById('modal-factura-print-area');
    if (!modal || !area) return;
    area.innerHTML = `
      <div class="space-y-4 text-xs">
        <h3 class="text-base font-extrabold text-slate-900">Datos de Cobro / Bancarios del Domiciliario</h3>
        <p class="text-slate-500">Se muestran en la cuenta de cobro para que el cliente y el gerente sepan dónde transferir.</p>
        <form id="dom-form-datos-pago" class="space-y-3">
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Medio / Billetera / Banco</label>
            <input id="dp-metodo" type="text" required value="${escapeHtmlAttr(curPay.metodo || 'Nequi')}" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 font-bold" />
          </div>
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Número Celular / Cuenta / Llave Bre-B</label>
            <input id="dp-cuenta" type="text" required value="${escapeHtmlAttr(curPay.numeroCuenta || '')}" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 font-mono font-bold" />
          </div>
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Titular</label>
            <input id="dp-titular" type="text" required value="${escapeHtmlAttr(curPay.titular || dr.nombre || '')}" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 font-bold" />
          </div>
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Nota adicional (opcional)</label>
            <input id="dp-nota" type="text" value="${escapeHtmlAttr(curPay.notaPago || '')}" placeholder="Ej: Enviar captura por el chat del pedido" class="w-full px-3.5 py-2 rounded-xl border border-slate-200" />
          </div>
          <button type="submit" class="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-extrabold">Guardar Datos de Cobro</button>
        </form>
      </div>
    `;
    modal.classList.remove('hidden');
    area.querySelector('#dom-form-datos-pago')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const datosPago = {
        metodo: area.querySelector('#dp-metodo').value.trim(),
        entidad: area.querySelector('#dp-metodo').value.trim(),
        numeroCuenta: area.querySelector('#dp-cuenta').value.trim(),
        titular: area.querySelector('#dp-titular').value.trim(),
        notaPago: area.querySelector('#dp-nota').value.trim()
      };
      await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
        datosPago,
        cuentaPago: datosPago.numeroCuenta
      });
      if (activeOrder) {
        await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', activeOrder.id), {
          datosPagoDomiciliario: datosPago
        });
      }
      modal.classList.add('hidden');
      window.showToast('Datos de cobro guardados.', 'success');
    });
  });

  container.querySelector('#dom-chk-pagado-local')?.addEventListener('change', async (e) => {
    if (!activeOrder) return;
    await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', activeOrder.id), {
      pedidoPagadoEnLocal: Boolean(e.target.checked),
      pagadoEnRestaurante: Boolean(e.target.checked)
    });
  });

  container.querySelector('#dom-chk-recibido-dom')?.addEventListener('change', async (e) => {
    if (!activeOrder) return;
    await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', activeOrder.id), {
      recibidoPorDomiciliario: Boolean(e.target.checked),
      domicilioRecibido: Boolean(e.target.checked)
    });
  });

  container.querySelector('#dom-btn-ya-vi')?.addEventListener('click', async () => {
    if (!activeOrder) return;
    unlockAlertAudio();
    stopDomicilioAlertLoop();
    await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', activeOrder.id), {
      vistoPorDomiciliario: true,
      vistoEn: serverTimestamp()
    });
    window.showToast('Domicilio marcado como visto.', 'success');
  });

  const chkPagoProd = container.querySelector('#dom-chk-pago-prod');
  const wrapValorProd = container.querySelector('#dom-wrap-valor-prod');
  const inpValorProd = container.querySelector('#dom-inp-valor-prod');
  const lblTotalProd = container.querySelector('#dom-lbl-total-prod');

  const syncProdPreview = () => {
    const checked = Boolean(chkPagoProd?.checked);
    wrapValorProd?.classList.toggle('hidden', !checked);
    const val = checked ? Math.max(0, Number(inpValorProd?.value || 0)) : 0;
    if (lblTotalProd) lblTotalProd.textContent = formatCOP(envioActual + val);
    return { checked, val };
  };

  chkPagoProd?.addEventListener('change', async () => {
    const { checked, val } = syncProdPreview();
    if (!activeOrder) return;
    const finalVal = checked ? val : 0;
    await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', activeOrder.id), {
      leTocoPagarProductos: checked,
      valorProductosPagadosPorDomiciliario: finalVal,
      subtotalProductos: finalVal,
      totalPagar: envioActual + finalVal
    });
  });

  inpValorProd?.addEventListener('input', syncProdPreview);

  container.querySelector('#dom-btn-guardar-prod')?.addEventListener('click', async () => {
    if (!activeOrder) return;
    const { checked, val } = syncProdPreview();
    const finalVal = checked ? val : 0;
    await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', activeOrder.id), {
      leTocoPagarProductos: checked && finalVal > 0,
      valorProductosPagadosPorDomiciliario: finalVal,
      subtotalProductos: finalVal,
      totalPagar: envioActual + finalVal
    });
    window.showToast(`Valor de productos actualizado: ${formatCOP(finalVal)}.`, 'success');
  });

  container.querySelector('#dom-btn-en-camino')?.addEventListener('click', async () => {
    if (!activeOrder) return;
    unlockAlertAudio();
    stopDomicilioAlertLoop();
    await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', activeOrder.id), {
      estado: 'en_camino',
      vistoPorDomiciliario: true
    });
    window.showToast('Pedido marcado en camino.', 'success');
  });

  container.querySelector('#dom-btn-entregado')?.addEventListener('click', async () => {
    if (!activeOrder) return;
    unlockAlertAudio();
    stopDomicilioAlertLoop();
    const { checked, val } = syncProdPreview();
    const finalProdVal = checked ? Math.max(0, val) : 0;

    const orderRef = doc(db, 'empresas', empresaId, 'pedidos', activeOrder.id);
    const driverRef = doc(db, 'empresas', empresaId, 'domiciliarios', driverId);

    await runTransaction(db, async (tx) => {
      const oSnap = await tx.get(orderRef);
      if (!oSnap.exists()) return;
      const oData = oSnap.data();
      const envio = Number(oData.valorEnvio || 0);

      tx.update(orderRef, {
        estado: 'entregado',
        vistoPorDomiciliario: true,
        leTocoPagarProductos: finalProdVal > 0,
        valorProductosPagadosPorDomiciliario: finalProdVal,
        subtotalProductos: finalProdVal,
        totalPagar: envio + finalProdVal,
        entregadoEn: serverTimestamp()
      });

      tx.update(driverRef, {
        estadoTurno: 'conectado',
        pedidoActivoId: null,
        colaTimestamp: Date.now()
      });

      if (oData.restauranteId) {
        const restRef = doc(db, 'empresas', empresaId, 'restaurantes', oData.restauranteId);
        const rSnap = await tx.get(restRef);
        if (rSnap.exists()) {
          const rData = rSnap.data();
          const sub = Number(oData.subtotalProductos || finalProdVal || 0);
          tx.update(restRef, {
            saldoPendienteNoche: Number(rData.saldoPendienteNoche || 0) + sub,
            totalVendidoHoy: Number(rData.totalVendidoHoy || 0) + sub
          });
        }
      }
    });

    window.showToast('¡Pedido entregado! Vuelves al final de la cola FIFO.', 'success');
  });

  container.querySelector('#dom-btn-invoice-active')?.addEventListener('click', () => {
    if (!activeOrder) return;
    showBrandInvoiceModal(activeOrder, state.empresa, 'domiciliario');
  });

  container.querySelectorAll('[data-take-order]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      unlockAlertAudio();
      const targetOrder = state.orders.find((o) => o.id === btn.dataset.takeOrder);
      if (!targetOrder) return;

      const orderRef = doc(db, 'empresas', empresaId, 'pedidos', targetOrder.id);
      const driverRef = doc(db, 'empresas', empresaId, 'domiciliarios', driverId);
      const finanzasRef = doc(db, 'empresas', empresaId, 'finanzas_privadas', targetOrder.id);

      const taken = await runTransaction(db, async (tx) => {
        const oSnap = await tx.get(orderRef);
        const dSnap = await tx.get(driverRef);
        if (!oSnap.exists() || !dSnap.exists()) return false;
        const oData = oSnap.data();
        const dData = dSnap.data();
        if (oData.domiciliarioId || dData.estadoTurno !== 'conectado' || dData.pedidoActivoId) return false;

        const pct = Number(dData.porcentajeComision || state.empresa?.porcentajeDomiciliarioDefault || 75);
        const valorEnvio = Number(oData.valorEnvio || 0);
        const gananciaDomiciliario = Math.round((valorEnvio * pct) / 100);
        const comisionEmpresaValor = valorEnvio - gananciaDomiciliario;
        const prodAdelantados = Number(oData.valorProductosPagadosPorDomiciliario || oData.subtotalProductos || 0);

        tx.update(orderRef, {
          domiciliarioId: driverId,
          domiciliarioNombre: dData.nombre,
          porcentajeDomiciliario: pct,
          gananciaDomiciliario,
          vistoPorDomiciliario: false,
          totalPagar: valorEnvio + prodAdelantados,
          estado: 'asignado'
        });

        tx.set(finanzasRef, {
          pedidoId: targetOrder.id,
          comisionEmpresaPorcentaje: 100 - pct,
          comisionEmpresaValor,
          totalServicio: valorEnvio,
          fecha: serverTimestamp()
        }, { merge: true });

        tx.update(driverRef, {
          estadoTurno: 'en_servicio',
          pedidoActivoId: targetOrder.id
        });
        return true;
      });

      if (taken) window.showToast('Pedido asignado a tu ruta.', 'success');
      else window.showToast('Este pedido ya fue tomado por otro domiciliario.', 'warning');
    });
  });
}

function renderAgendaTab(container) {
  const dr = state.driver;
  const h = dr.horario || {};
  const descansoSet = new Set(Array.isArray(dr.diasDescanso) ? dr.diasDescanso : []);
  const baseAsignada = Number(dr.baseActual ?? dr.baseAsignada ?? 0);
  const baseDisp = getBaseDisponible();

  container.innerHTML = `
    <div class="space-y-5">
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <p class="text-[11px] font-bold uppercase text-slate-500">Franja Horaria</p>
          <p class="text-base font-extrabold font-mono text-slate-900 mt-1">${h.activo === false ? 'Libre' : `${h.inicio || '06:00'} - ${h.fin || '23:30'}`}</p>
          <p class="text-[11px] mt-0.5 ${isWithinDriverSchedule(dr) ? 'text-emerald-700 font-bold' : 'text-amber-700 font-bold'}">
            ${isWithinDriverSchedule(dr) ? 'En horario ahora' : 'Fuera de horario / descanso'}
          </p>
        </div>

        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <p class="text-[11px] font-bold uppercase text-slate-500">Días de Descanso</p>
          <p class="text-sm font-extrabold text-slate-900 mt-1">${descansoSet.size > 0 ? Array.from(descansoSet).map((d) => DIAS_LABEL[d] || d).join(', ') : 'Ninguno configurado'}</p>
          <p class="text-[11px] text-slate-500 mt-0.5">Hoy es ${DIAS_LABEL[getCurrentDayKey()]}</p>
        </div>

        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <p class="text-[11px] font-bold uppercase text-slate-500">Base Operativa</p>
          <p class="text-base font-extrabold font-mono text-emerald-700 mt-1">${formatCOP(baseDisp)}</p>
          <p class="text-[11px] text-slate-500 mt-0.5">Base declarada: <span class="font-mono">${formatCOP(baseAsignada)}</span></p>
        </div>
      </div>

      <form id="dom-form-agenda" class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4 text-xs">
        <div>
          <h3 class="text-base font-extrabold text-slate-900">Configurar Mi Horario, Día de Descanso y Base</h3>
          <p class="text-slate-500">Estos datos alimentan el filtro automático de despacho de tu agencia.</p>
        </div>

        <label class="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between cursor-pointer">
          <span class="font-bold text-slate-800">Activar control de horario diario</span>
          <input id="da-h-active" type="checkbox" ${h.activo !== false ? 'checked' : ''} class="w-4 h-4" />
        </label>

        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Hora de Inicio</label>
            <input id="da-inicio" type="time" value="${h.inicio || '06:00'}" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 font-mono font-bold" />
          </div>
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">Hora de Cierre</label>
            <input id="da-fin" type="time" value="${h.fin || '23:30'}" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 font-mono font-bold" />
          </div>
        </div>

        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1.5">Mis Días de Descanso</label>
          <div class="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
            ${DIAS_SEMANA.map((day) => `
              <label class="p-2 rounded-xl border text-center cursor-pointer font-bold ${descansoSet.has(day) ? 'bg-amber-100 border-amber-400 text-amber-950' : 'bg-white border-slate-200 text-slate-700'}">
                <input type="checkbox" name="da-descanso" value="${day}" ${descansoSet.has(day) ? 'checked' : ''} class="hidden" />
                <span>${DIAS_LABEL[day]}</span>
              </label>
            `).join('')}
          </div>
        </div>

        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1">Mi Base Disponible en Efectivo / Nequi (COP)</label>
          <input id="da-base" type="number" min="0" step="1000" value="${baseAsignada}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-sm" />
        </div>

        <button type="submit" class="px-5 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-extrabold transition">
          Guardar Horario, Descanso y Base
        </button>
      </form>
    </div>
  `;

  container.querySelectorAll('input[name="da-descanso"]').forEach((chk) => {
    chk.parentElement.addEventListener('click', () => {
      setTimeout(() => {
        chk.parentElement.className = `p-2 rounded-xl border text-center cursor-pointer font-bold ${chk.checked ? 'bg-amber-100 border-amber-400 text-amber-950' : 'bg-white border-slate-200 text-slate-700'}`;
      }, 0);
    });
  });

  container.querySelector('#dom-form-agenda').addEventListener('submit', async (e) => {
    e.preventDefault();
    const diasDescanso = Array.from(container.querySelectorAll('input[name="da-descanso"]:checked')).map((i) => i.value);
    const diasLaborales = DIAS_SEMANA.filter((d) => !diasDescanso.includes(d));
    const baseVal = Math.max(0, Number(container.querySelector('#da-base').value || 0));

    await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
      horario: {
        activo: container.querySelector('#da-h-active').checked,
        inicio: container.querySelector('#da-inicio').value || '06:00',
        fin: container.querySelector('#da-fin').value || '23:30',
        diasLaborales
      },
      diasDescanso,
      baseAsignada: baseVal,
      baseActual: baseVal
    });

    window.showToast('Horario, días de descanso y base guardados.', 'success');
  });
}

function getPeriodStart(periodo) {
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
  const start = getPeriodStart(state.cortePeriodo);
  const delivered = state.orders.filter((o) => {
    if (o.estado !== 'entregado' || o.domiciliarioId !== driverId) return false;
    const d = o.entregadoEn?.toDate ? o.entregadoEn.toDate() : (o.creadoEn?.toDate ? o.creadoEn.toDate() : new Date());
    return d >= start;
  });

  const pct = Number(state.driver?.porcentajeComision || state.empresa?.porcentajeDomiciliarioDefault || 75);
  const ganado = delivered.reduce((sum, o) => sum + Number(o.gananciaDomiciliario || Math.round((Number(o.valorEnvio || 0) * pct) / 100)), 0);
  const totalProdPagados = delivered.reduce((sum, o) => sum + Number(o.valorProductosPagadosPorDomiciliario || 0), 0);

  const pendingVales = state.vales.filter((v) => !v.liquidado);
  const prestamos = pendingVales.filter((v) => v.tipo === 'prestamo_a_domiciliario').reduce((s, v) => s + Number(v.monto || 0), 0);
  const adelantos = pendingVales.filter((v) => v.tipo === 'adelanto_de_domiciliario').reduce((s, v) => s + Number(v.monto || 0), 0);
  const neto = ganado - prestamos + adelantos;

  container.innerHTML = `
    <div class="space-y-5">
      <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap gap-1.5">
          ${[
            { id: 'dia', label: 'Hoy' },
            { id: 'semana', label: 'Semana' },
            { id: 'quincena', label: 'Quincena' },
            { id: 'mes', label: 'Mes' }
          ].map((p) => `
            <button data-dom-period="${p.id}" class="px-3 py-1.5 rounded-xl text-xs font-extrabold ${state.cortePeriodo === p.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}">${p.label}</button>
          `).join('')}
        </div>
        <button id="dom-btn-adelanto" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold">+ Registrar Adelanto a Gerencia</button>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <p class="text-[11px] font-bold uppercase text-slate-500">Entregas</p>
          <p class="text-xl font-extrabold text-slate-900 mt-1">${delivered.length}</p>
        </div>
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <p class="text-[11px] font-bold uppercase text-emerald-700">Ganado (${pct}%)</p>
          <p class="text-base font-extrabold font-mono text-emerald-700 mt-1">${formatCOP(ganado)}</p>
        </div>
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <p class="text-[11px] font-bold uppercase text-amber-700">Prod. Pagados</p>
          <p class="text-base font-extrabold font-mono text-amber-700 mt-1">${formatCOP(totalProdPagados)}</p>
        </div>
        <div class="bg-slate-900 text-white rounded-2xl p-4 shadow-sm">
          <p class="text-[11px] font-bold uppercase text-slate-400">Neto Estimado</p>
          <p class="text-base font-extrabold font-mono text-emerald-400 mt-1">${formatCOP(neto)}</p>
        </div>
      </div>

      ${prestamos > 0 || adelantos > 0 ? `
        <div class="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>Préstamos pendientes: <strong class="font-mono text-rose-600">-${formatCOP(prestamos)}</strong></span>
          <span>Adelantos a gerencia: <strong class="font-mono text-emerald-700">+${formatCOP(adelantos)}</strong></span>
        </div>
      ` : ''}

      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-2.5">
        <h3 class="text-sm font-extrabold text-slate-900">Entregas del Periodo (${delivered.length})</h3>
        ${delivered.length === 0 ? '<p class="text-xs text-slate-400">Sin entregas en este periodo.</p>' : delivered.map((o) => `
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2 text-xs">
            <div>
              <p class="font-bold text-slate-900">#${o.numeroOrden || o.id.slice(0, 6)} &bull; ${o.destino?.textoNormalizado || ''}</p>
              <p class="text-slate-500">Envío: <span class="font-mono">${formatCOP(o.valorEnvio || 0)}</span> ${Number(o.valorProductosPagadosPorDomiciliario || 0) > 0 ? `&bull; Prod: <span class="font-mono text-amber-700">${formatCOP(o.valorProductosPagadosPorDomiciliario)}</span>` : ''}</p>
            </div>
            <button data-dom-inv="${o.id}" class="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 font-bold hover:bg-slate-100">Factura</button>
          </div>
        `).join('')}
      </div>

      <div class="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-2.5">
        <h3 class="text-sm font-extrabold text-slate-900">Vales y Adelantos (${state.vales.length})</h3>
        ${state.vales.length === 0 ? '<p class="text-xs text-slate-400">Sin registros de vales o adelantos.</p>' : state.vales.map((v) => `
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
            <div>
              <p class="font-bold text-slate-900">${v.tipo === 'adelanto_de_domiciliario' ? 'Adelanto a Gerencia' : 'Préstamo recibido'}</p>
              <p class="text-slate-500">${v.motivo || ''}</p>
            </div>
            <div class="text-right">
              <p class="font-mono font-extrabold">${formatCOP(v.monto)}</p>
              <span class="text-[10px] font-bold ${v.liquidado ? 'text-emerald-600' : 'text-amber-600'}">${v.liquidado ? 'Liquidado' : 'Pendiente'}</span>
            </div>
          </div>
        `).join('')}
      </div>
    </div>
  `;

  container.querySelectorAll('[data-dom-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.cortePeriodo = btn.dataset.domPeriod;
      renderCortesTab(container);
    });
  });

  container.querySelectorAll('[data-dom-inv]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ord = state.orders.find((x) => x.id === btn.dataset.domInv);
      if (ord) showBrandInvoiceModal(ord, state.empresa, 'domiciliario');
    });
  });

  container.querySelector('#dom-btn-adelanto')?.addEventListener('click', openAdelantoModal);
}

function openDomModal(html) {
  const backdrop = rootEl.querySelector('#dom-modal-backdrop');
  const card = rootEl.querySelector('#dom-modal-card');
  card.innerHTML = html;
  backdrop.classList.remove('hidden');
  card.querySelectorAll('[data-close-dom-modal]').forEach((b) => {
    b.addEventListener('click', () => backdrop.classList.add('hidden'));
  });
}

function closeDomModal() {
  rootEl.querySelector('#dom-modal-backdrop').classList.add('hidden');
}

function openPauseModal() {
  openDomModal(`
    <div class="p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <h3 class="text-base font-extrabold text-slate-900">Tomar Pausa</h3>
        <button data-close-dom-modal class="text-slate-400 text-xl font-bold">&times;</button>
      </div>
      <form id="dom-form-pause" class="space-y-3">
        <input id="dp-motivo" type="text" required placeholder="Motivo (Ej: Almuerzo, gasolina, diligencia)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <button type="submit" class="w-full py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold">Pausar Turno</button>
      </form>
    </div>
  `);

  rootEl.querySelector('#dom-form-pause').addEventListener('submit', async (e) => {
    e.preventDefault();
    const motivo = rootEl.querySelector('#dp-motivo').value.trim();
    await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
      estadoTurno: 'en_pausa',
      motivoPausa: motivo
    });
    closeDomModal();
    window.showToast('Turno en pausa.', 'warning');
  });
}

function openAdelantoModal() {
  openDomModal(`
    <div class="p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <h3 class="text-base font-extrabold text-slate-900">Registrar Adelanto a Gerencia</h3>
        <button data-close-dom-modal class="text-slate-400 text-xl font-bold">&times;</button>
      </div>
      <form id="dom-form-adelanto" class="space-y-3">
        <input id="da-monto" type="number" min="1000" step="500" required placeholder="Monto entregado o transferido (COP)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-sm" />
        <input id="da-motivo" type="text" required placeholder="Detalle (Ej: Transferencia Nequi o efectivo)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        <button type="submit" class="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold">Enviar Adelanto</button>
      </form>
    </div>
  `);

  rootEl.querySelector('#dom-form-adelanto').addEventListener('submit', async (e) => {
    e.preventDefault();
    await addDoc(collection(db, 'empresas', empresaId, 'prestamos_vales'), {
      domiciliarioId: driverId,
      domiciliarioNombre: state.driver?.nombre || '',
      tipo: 'adelanto_de_domiciliario',
      afectaBase: false,
      monto: Number(rootEl.querySelector('#da-monto').value),
      motivo: rootEl.querySelector('#da-motivo').value.trim(),
      fecha: serverTimestamp(),
      liquidado: false,
      corteId: null
    });
    closeDomModal();
    window.showToast('Adelanto registrado.', 'success');
  });
}
