import {
  db,
  doc,
  updateDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  registerDeviceFCMToken,
  logoutCurrentUser,
  formatCOP
} from './firebase-config.js';
import { mountVillavicencioRouteViewer, VILLAVICENCIO_CENTER } from './villavicencio-map.js';
import { showBrandInvoiceModal } from './invoice-generator.js';

let rootEl = null;
let currentContext = null;
let empresaId = null;
let driverId = null;

const unsubs = [];
let activeMapInstance = null;
let lastAlertedOrderId = null;
let isMutating = false;

const state = {
  empresa: null,
  driverProfile: null,
  pedidos: [],
  domiciliarios: [],
  restaurantes: [],
  misVales: [],
  activeTab: 'mi_ruta',
  cortePeriodo: 'dia',
  highContrastDay: false,
  showMapOnActive: true
};

function getToast() {
  if (typeof window.showToast === 'function') return window.showToast;
  return (msg, type = 'info') => {
    console.log(`[TOAST:${type}]`, msg);
  };
}

function getAudioAlert() {
  if (window.AudioAlertManager && typeof window.AudioAlertManager.playChime === 'function') {
    return window.AudioAlertManager;
  }
  return {
    playChime: (freqs = [880, 1174, 1568]) => {
      try {
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        freqs.forEach((f, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.value = f;
          gain.gain.setValueAtTime(0.07, ctx.currentTime + idx * 0.14);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + idx * 0.14 + 0.25);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(ctx.currentTime + idx * 0.14);
          osc.stop(ctx.currentTime + idx * 0.14 + 0.26);
        });
      } catch (_) {}
    }
  };
}

function getRouter() {
  return window.AppRouter || {
    showAuth: () => { window.location.hash = '#/auth'; },
    showSuspended: () => { window.location.hash = '#/suspendida'; }
  };
}

function toDateObj(val) {
  if (!val) return new Date();
  if (typeof val.toDate === 'function') return val.toDate();
  if (val instanceof Date) return val;
  return new Date(val);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function initDomiciliarioPanel(container, context = {}) {
  const showToast = getToast();
  cleanupListeners();

  rootEl = container;
  currentContext = context || {};
  empresaId = currentContext.empresaId || currentContext.profile?.empresaId || currentContext.user?.empresaId || null;
  driverId = currentContext.profile?.domiciliarioId || currentContext.driverId || currentContext.user?.uid || null;
  state.empresa = currentContext.empresaData || null;
  state.driverProfile = currentContext.profile || null;
  state.activeTab = 'mi_ruta';
  state.cortePeriodo = 'dia';
  lastAlertedOrderId = null;

  if (!rootEl) return;

  if (!empresaId || !driverId) {
    showToast('No se encontró el perfil de domiciliario.', 'error');
    rootEl.innerHTML = `
      <div class="min-h-screen bg-slate-950 text-white flex items-center justify-center p-6">
        <div class="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 text-center space-y-4">
          <h2 class="text-base font-extrabold">Perfil de domiciliario no encontrado</h2>
          <p class="text-xs text-slate-400">No se detectó tu cuenta o empresa asignada.</p>
          <button id="dom-err-logout" type="button" class="px-4 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-extrabold">Cerrar Sesión</button>
        </div>
      </div>
    `;
    rootEl.querySelector('#dom-err-logout')?.addEventListener('click', async () => {
      try { await logoutCurrentUser(); } catch (_) {}
      getRouter().showAuth();
    });
    return;
  }

  renderShell();
  bindEvents();
  renderActiveTab();
  startRealtimeListeners();
  tryUpdateGpsLocation();
}

function cleanupListeners() {
  while (unsubs.length) {
    const fn = unsubs.pop();
    if (typeof fn === 'function') {
      try { fn(); } catch (_) {}
    }
  }
  if (activeMapInstance) {
    try { activeMapInstance.destroy(); } catch (_) {}
    activeMapInstance = null;
  }
  isMutating = false;
}

function tryUpdateGpsLocation() {
  if (!('geolocation' in navigator) || !empresaId || !driverId) return;
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      try {
        await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
          ubicacionActual: {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            actualizadoEn: Date.now()
          }
        });
      } catch (_) {}
    },
    () => {},
    { enableHighAccuracy: false, timeout: 5000 }
  );
}

function renderShell() {
  const isDay = state.highContrastDay;
  const bgClass = isDay ? 'bg-white text-black' : 'bg-slate-950 text-slate-100';
  const headerClass = isDay ? 'bg-slate-100 border-slate-300' : 'bg-slate-900 border-slate-800';
  const brandColor = escapeHtml(state.empresa?.colorPrimario || '#2563EB');

  rootEl.innerHTML = `
    <div id="dom-wrapper" class="min-h-screen ${bgClass} flex flex-col transition-colors duration-200">
      <header class="sticky top-0 z-30 border-b ${headerClass} px-4 py-3.5 shadow-md">
        <div class="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <div class="w-11 h-11 rounded-xl flex items-center justify-center font-extrabold text-white shadow overflow-hidden shrink-0" style="background-color: ${brandColor}">
              ${state.empresa?.logoUrl ? `<img src="${escapeHtml(state.empresa.logoUrl)}" class="w-full h-full object-cover" alt="" />` : 'DM'}
            </div>
            <div>
              <h1 id="dom-driver-name" class="text-base font-extrabold leading-tight">${escapeHtml(state.driverProfile?.nombre || currentContext?.profile?.nombre || 'Domiciliario')}</h1>
              <p class="text-xs opacity-75">${escapeHtml(state.empresa?.nombreComercial || 'Agencia')} &bull; Villavicencio</p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button id="dom-btn-contrast" type="button" class="px-3 py-2 rounded-xl border text-xs font-extrabold ${isDay ? 'bg-slate-900 text-white border-slate-900' : 'bg-amber-400 text-slate-950 border-amber-300'}">
              ${isDay ? 'Modo Noche' : 'Modo Sol (Alto Contraste)'}
            </button>
            <button id="dom-btn-logout" type="button" class="px-3 py-2 rounded-xl bg-rose-600 text-white text-xs font-extrabold">
              Salir
            </button>
          </div>
        </div>

        <div class="max-w-4xl mx-auto grid grid-cols-2 gap-2 mt-3">
          <button id="dom-btn-enable-bg" type="button" class="py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold shadow">
            Activar Sonido y Alerta 2do Plano
          </button>
          <button id="dom-btn-test-tone" type="button" class="py-2.5 px-3 rounded-xl ${isDay ? 'bg-slate-200 text-black' : 'bg-slate-800 text-slate-200'} text-xs font-extrabold">
            Probar Tono / Vibración
          </button>
        </div>

        <nav class="max-w-4xl mx-auto grid grid-cols-3 gap-1.5 mt-3">
          <button data-dom-tab="mi_ruta" type="button" class="dom-tab-btn py-2.5 rounded-xl text-xs font-extrabold ${state.activeTab === 'mi_ruta' ? 'bg-blue-600 text-white' : (isDay ? 'bg-slate-200 text-black' : 'bg-slate-800 text-slate-300')}">Mi Turno & Pedido</button>
          <button data-dom-tab="empresa" type="button" class="dom-tab-btn py-2.5 rounded-xl text-xs font-extrabold ${state.activeTab === 'empresa' ? 'bg-blue-600 text-white' : (isDay ? 'bg-slate-200 text-black' : 'bg-slate-800 text-slate-300')}">Movimiento Empresa</button>
          <button data-dom-tab="cortes" type="button" class="dom-tab-btn py-2.5 rounded-xl text-xs font-extrabold ${state.activeTab === 'cortes' ? 'bg-blue-600 text-white' : (isDay ? 'bg-slate-200 text-black' : 'bg-slate-800 text-slate-300')}">Mis Cortes & Calc.</button>
        </nav>
      </header>

      <div id="dom-tab-content" class="max-w-4xl w-full mx-auto px-4 py-5 flex-1 space-y-5"></div>

      <div id="dom-modal-backdrop" class="hidden fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
        <div id="dom-modal-card" class="bg-slate-900 border border-slate-700 text-white rounded-2xl max-w-md w-full p-6 space-y-4"></div>
      </div>
    </div>
  `;
}

function bindEvents() {
  const showToast = getToast();
  const audioAlert = getAudioAlert();

  rootEl.querySelector('#dom-btn-logout')?.addEventListener('click', async () => {
    cleanupListeners();
    try {
      await logoutCurrentUser();
    } catch (_) {}
    getRouter().showAuth();
  });

  rootEl.querySelector('#dom-btn-contrast')?.addEventListener('click', () => {
    state.highContrastDay = !state.highContrastDay;
    if (activeMapInstance) {
      try { activeMapInstance.destroy(); } catch (_) {}
      activeMapInstance = null;
    }
    renderShell();
    bindEvents();
    renderActiveTab();
  });

  rootEl.querySelector('#dom-btn-enable-bg')?.addEventListener('click', async () => {
    audioAlert.playChime([880, 1318]);
    let token = null;
    if (typeof registerDeviceFCMToken === 'function') {
      try {
        token = await registerDeviceFCMToken(driverId);
      } catch (_) {}
    }
    if (token) {
      showToast('Alertas en segundo plano y pantalla apagada activadas.', 'success');
    } else {
      showToast('Sonido desbloqueado. Acepta permisos de notificación en el navegador.', 'info');
    }
  });

  rootEl.querySelector('#dom-btn-test-tone')?.addEventListener('click', () => {
    audioAlert.playChime([988, 1318, 1568]);
    showToast('Tono y vibración de prueba ejecutados.', 'success');
  });

  rootEl.querySelectorAll('.dom-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.domTab;
      const isDay = state.highContrastDay;
      rootEl.querySelectorAll('.dom-tab-btn').forEach((b) => {
        b.className = b.dataset.domTab === state.activeTab
          ? 'dom-tab-btn py-2.5 rounded-xl text-xs font-extrabold bg-blue-600 text-white'
          : `dom-tab-btn py-2.5 rounded-xl text-xs font-bold ${isDay ? 'bg-slate-200 text-black' : 'bg-slate-800 text-slate-300'}`;
      });
      renderActiveTab();
    });
  });

  const backdrop = rootEl.querySelector('#dom-modal-backdrop');
  backdrop?.addEventListener('click', (e) => {
    if (e.target === backdrop) backdrop.classList.add('hidden');
  });
}

function startRealtimeListeners() {
  const showToast = getToast();
  const audioAlert = getAudioAlert();
  const router = getRouter();

  unsubs.push(onSnapshot(
    doc(db, 'empresas', empresaId),
    (snap) => {
      if (!snap.exists() || !rootEl) return;
      state.empresa = { id: snap.id, ...snap.data() };
      if (state.empresa.estado === 'suspendida') {
        cleanupListeners();
        router.showSuspended();
      }
    },
    (err) => console.warn('[Domiciliario:empresa]', err.message)
  ));

  unsubs.push(onSnapshot(
    doc(db, 'empresas', empresaId, 'domiciliarios', driverId),
    (snap) => {
      if (!snap.exists() || !rootEl) return;
      state.driverProfile = { id: snap.id, ...snap.data() };
      const nameEl = rootEl.querySelector('#dom-driver-name');
      if (nameEl && state.driverProfile.nombre) nameEl.textContent = state.driverProfile.nombre;
      if (state.activeTab === 'mi_ruta' || state.activeTab === 'cortes') renderActiveTab();
    },
    (err) => console.warn('[Domiciliario:perfil]', err.message)
  ));

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'pedidos'), orderBy('creadoEn', 'desc'), limit(200)),
    (snap) => {
      if (!rootEl) return;
      state.pedidos = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

      const myActive = getMyActiveOrder();
      if (myActive && myActive.id !== lastAlertedOrderId) {
        lastAlertedOrderId = myActive.id;
        audioAlert.playChime([880, 1174, 1568, 1975]);
        const code = myActive.numeroOrden || myActive.id.slice(0, 5);
        showToast(`¡Tienes un pedido asignado #${code}!`, 'warning');
      } else if (!myActive) {
        lastAlertedOrderId = null;
      }
      renderActiveTab();
    },
    (err) => console.warn('[Domiciliario:pedidos]', err.message)
  ));

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'domiciliarios'), orderBy('colaTimestamp', 'asc')),
    (snap) => {
      if (!rootEl) return;
      state.domiciliarios = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (state.activeTab === 'mi_ruta' || state.activeTab === 'empresa') renderActiveTab();
    },
    (err) => console.warn('[Domiciliario:cola]', err.message)
  ));

  unsubs.push(onSnapshot(
    collection(db, 'empresas', empresaId, 'restaurantes'),
    (snap) => {
      if (!rootEl) return;
      state.restaurantes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (state.activeTab === 'empresa') renderActiveTab();
    },
    (err) => console.warn('[Domiciliario:restaurantes]', err.message)
  ));

  unsubs.push(onSnapshot(
    query(collection(db, 'empresas', empresaId, 'prestamos_vales'), where('domiciliarioId', '==', driverId)),
    (snap) => {
      if (!rootEl) return;
      state.misVales = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (state.activeTab === 'cortes') renderActiveTab();
    },
    (err) => console.warn('[Domiciliario:vales]', err.message)
  ));
}

function getMyActiveOrder() {
  return state.pedidos.find(
    (p) => p.domiciliarioId === driverId && !['entregado', 'cancelado', 'rechazado'].includes(p.estado)
  );
}

function cardStyle() {
  return state.highContrastDay
    ? 'bg-white border-2 border-black text-black shadow-sm'
    : 'bg-slate-900 border border-slate-800 text-white shadow-xl';
}

function renderActiveTab() {
  const container = rootEl?.querySelector('#dom-tab-content');
  if (!container) return;

  if (activeMapInstance) {
    try { activeMapInstance.destroy(); } catch (_) {}
    activeMapInstance = null;
  }

  if (state.activeTab === 'mi_ruta') renderMiRutaTab(container);
  else if (state.activeTab === 'empresa') renderEmpresaMoveTab(container);
  else if (state.activeTab === 'cortes') renderMisCortesTab(container);
}

function renderMiRutaTab(container) {
  const showToast = getToast();
  const dr = state.driverProfile || { estadoTurno: 'desconectado' };
  const myOrder = getMyActiveOrder();
  const connectedQueue = state.domiciliarios.filter((d) => d.activo !== false && d.estadoTurno === 'conectado');
  const myQueueIndex = connectedQueue.findIndex((d) => d.id === driverId);
  const myQueuePos = myQueueIndex >= 0 ? myQueueIndex + 1 : 0;

  const isConnected = dr.estadoTurno === 'conectado' || dr.estadoTurno === 'en_servicio';
  const isPaused = dr.estadoTurno === 'en_pausa';

  const statusColors = {
    conectado: 'bg-emerald-500 text-slate-950',
    en_servicio: 'bg-blue-500 text-white',
    en_pausa: 'bg-amber-400 text-slate-950',
    desconectado: 'bg-slate-700 text-slate-200'
  };

  container.innerHTML = `
    <div class="space-y-5">
      <div class="${cardStyle()} rounded-2xl p-5 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span class="px-3 py-1 rounded-full text-xs font-extrabold uppercase ${statusColors[dr.estadoTurno] || statusColors.desconectado}">
              ${dr.estadoTurno === 'en_pausa' ? `EN PAUSA: ${escapeHtml(dr.motivoPausa || '')}` : escapeHtml((dr.estadoTurno || 'desconectado').replace(/_/g, ' ').toUpperCase())}
            </span>
            ${myQueuePos > 0 ? `<p class="text-sm font-extrabold mt-2 text-emerald-400">Tu posición en Cola FIFO: #${myQueuePos} de ${connectedQueue.length}</p>` : ''}
          </div>

          <div class="flex flex-wrap gap-2">
            ${isPaused ? `
              <button id="dom-btn-resume" type="button" class="px-5 py-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-sm shadow-lg">
                Reanudar Turno (Ir al final de cola)
              </button>
            ` : `
              <button id="dom-btn-toggle-turn" type="button" class="px-5 py-3.5 rounded-xl font-extrabold text-sm shadow-lg ${isConnected ? 'bg-rose-600 hover:bg-rose-500 text-white' : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'}">
                ${isConnected ? 'Desconectarme' : 'Conectar Turno'}
              </button>
              ${isConnected && !myOrder ? `
                <button id="dom-btn-pause" type="button" class="px-4 py-3.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold text-sm">
                  Solicitar Pausa
                </button>
              ` : ''}
            `}
          </div>
        </div>
      </div>

      ${myOrder ? renderActiveOrderCard(myOrder) : `
        <div class="${cardStyle()} rounded-2xl p-8 text-center space-y-2">
          <p class="text-lg font-extrabold">Sin pedido activo asignado</p>
          <p class="text-xs opacity-75">
            ${isConnected ? 'Estás en la cola FIFO esperando el siguiente servicio en Villavicencio.' : 'Conéctate para entrar a la cola FIFO y recibir pedidos.'}
          </p>
        </div>
      `}
    </div>
  `;

  container.querySelector('#dom-btn-toggle-turn')?.addEventListener('click', async () => {
    if (isMutating) return;
    if (myOrder) {
      showToast('Finaliza tu pedido activo antes de desconectarte.', 'warning');
      return;
    }
    isMutating = true;
    try {
      const nextState = isConnected ? 'desconectado' : 'conectado';
      await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
        estadoTurno: nextState,
        motivoPausa: '',
        colaTimestamp: Date.now()
      });
      if (nextState === 'conectado') tryUpdateGpsLocation();
      showToast(nextState === 'conectado' ? 'Conectado al final de la cola FIFO.' : 'Turno desconectado.', 'info');
    } catch (err) {
      showToast(err.message || 'No se pudo cambiar el estado del turno.', 'error');
    } finally {
      isMutating = false;
    }
  });

  container.querySelector('#dom-btn-pause')?.addEventListener('click', openPauseReasonModal);

  container.querySelector('#dom-btn-resume')?.addEventListener('click', async () => {
    if (isMutating) return;
    isMutating = true;
    try {
      await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
        estadoTurno: 'conectado',
        motivoPausa: '',
        colaTimestamp: Date.now()
      });
      showToast('Turno reanudado. Ingresaste al final de la cola FIFO.', 'success');
    } catch (err) {
      showToast(err.message || 'No se pudo reanudar el turno.', 'error');
    } finally {
      isMutating = false;
    }
  });

  if (myOrder) {
    bindActiveOrderEvents(container, myOrder);
  }
}

function renderActiveOrderCard(o) {
  const pct = Number(o.porcentajeDomiciliario || state.driverProfile?.porcentajeComision || state.empresa?.porcentajeDomiciliarioDefault || 75);
  const valorServicio = Number(o.valorEnvio || 0);
  const miGanancia = Number(o.gananciaDomiciliario || Math.round((valorServicio * pct) / 100));
  const coordsA = o.origen?.coords || VILLAVICENCIO_CENTER;
  const coordsB = o.destino?.coords || VILLAVICENCIO_CENTER;
  const waCentral = encodeURIComponent(String(state.empresa?.whatsappCentral || '').replace(/\D/g, ''));
  const osmDirUrl = `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${coordsA.lat}%2C${coordsA.lng}%3B${coordsB.lat}%2C${coordsB.lng}`;

  return `
    <article class="${cardStyle()} rounded-2xl p-5 space-y-5 border-2 border-blue-500">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <span class="px-3 py-1 rounded-lg bg-blue-600 text-white text-xs font-extrabold uppercase">${escapeHtml(o.tipoServicio || 'Servicio')} &bull; ${escapeHtml(String(o.estado || '').replace(/_/g, ' ').toUpperCase())}</span>
          <h2 class="text-2xl font-extrabold font-mono mt-2">#${escapeHtml(o.numeroOrden || o.id.slice(0, 6))}</h2>
        </div>
        <div class="text-right">
          <p class="text-xs opacity-75">Valor Servicio (${pct}% tuyo)</p>
          <p class="text-xl font-extrabold font-mono text-emerald-400">${formatCOP(valorServicio)}</p>
          <p class="text-xs font-bold text-emerald-300">Tu ganancia: ${formatCOP(miGanancia)}</p>
        </div>
      </div>

      <div class="rounded-xl p-4 space-y-3 ${state.highContrastDay ? 'bg-slate-100 border border-slate-400' : 'bg-slate-950 border border-slate-800'}">
        <div>
          <span class="text-[11px] font-extrabold uppercase text-emerald-500">PUNTO A (ORIGEN / RECOGIDA)</span>
          <p class="text-base font-extrabold mt-0.5">${escapeHtml(o.origen?.textoNormalizado || o.restauranteNombre || 'Origen')}</p>
        </div>
        <div class="border-t ${state.highContrastDay ? 'border-slate-300' : 'border-slate-800'} pt-3">
          <span class="text-[11px] font-extrabold uppercase text-blue-400">PUNTO B (DESTINO / ENTREGA) &bull; ${escapeHtml(o.distanciaKm || '')} km</span>
          <p class="text-base font-extrabold mt-0.5">${escapeHtml(o.destino?.textoNormalizado || '')}</p>
        </div>
      </div>

      <div class="rounded-xl p-3.5 text-sm space-y-1.5 ${state.highContrastDay ? 'bg-amber-50 border border-amber-400' : 'bg-slate-800/70 border border-slate-700'}">
        <p class="font-extrabold">Cliente: ${escapeHtml(o.cliente?.nombre || 'Cliente')} (${escapeHtml(o.cliente?.telefono || '')})</p>
        ${(o.items || []).length > 0 ? `
          <div class="pt-1 space-y-0.5 text-xs">
            ${o.items.map((it) => `<p class="font-bold">&bull; ${escapeHtml(it.cantidad || 1)}x ${escapeHtml(it.nombre)}</p>`).join('')}
          </div>
        ` : ''}
        ${o.nota ? `<p class="text-xs font-bold text-amber-400 pt-1">Nota: ${escapeHtml(o.nota)}</p>` : ''}
        <p class="text-xs font-bold pt-1">Total Pedido: <span class="font-mono">${formatCOP(o.totalPagar || valorServicio)}</span> (${escapeHtml(o.estadoPago || 'Pago a Gerencia')})</p>
      </div>

      <!-- Visor Integrado Leaflet + OpenStreetMap + OSRM (Sin API Keys) -->
      <div class="space-y-2">
        <div class="flex items-center justify-between gap-2">
          <span id="dom-osrm-route-info" class="text-xs font-extrabold text-emerald-400">Calculando ruta real por calle (OSRM)...</span>
          <button id="dom-btn-toggle-map" type="button" class="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold border border-slate-700">
            ${state.showMapOnActive ? 'Ocultar Mapa' : 'Mostrar Mapa'}
          </button>
        </div>
        <div id="dom-active-map" class="${state.showMapOnActive ? 'h-64 rounded-xl overflow-hidden border border-slate-700' : 'hidden'}"></div>
      </div>

      <!-- Botones de Navegación (Sin API Key), Central y Factura -->
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <a href="${osmDirUrl}" target="_blank" rel="noopener noreferrer" class="py-3 px-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold text-center">
          Ruta OpenStreetMap
        </a>
        <a href="https://waze.com/ul?ll=${coordsB.lat},${coordsB.lng}&navigate=yes" target="_blank" rel="noopener noreferrer" class="py-3 px-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-extrabold text-center">
          Abrir Waze
        </a>
        <a href="https://wa.me/57${waCentral}" target="_blank" rel="noopener noreferrer" class="py-3 px-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold text-center">
          Contactar Central
        </a>
        <button id="dom-btn-active-invoice" type="button" class="py-3 px-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-white text-xs font-extrabold">
          Comprobante
        </button>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
        <button data-advance-status="en_origen" type="button" class="py-4 rounded-2xl font-extrabold text-sm shadow-lg ${o.estado === 'en_origen' ? 'bg-amber-400 text-slate-950 ring-4 ring-amber-300/40' : 'bg-amber-500 hover:bg-amber-400 text-slate-950'}">
          1. Llegué al Punto
        </button>
        <button data-advance-status="en_camino" type="button" class="py-4 rounded-2xl font-extrabold text-sm shadow-lg ${o.estado === 'en_camino' ? 'bg-blue-400 text-slate-950 ring-4 ring-blue-300/40' : 'bg-blue-600 hover:bg-blue-500 text-white'}">
          2. Recogido / En Camino
        </button>
        <button data-advance-status="entregado" type="button" class="py-4 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-sm shadow-lg">
          3. Entregado (Fin Cola)
        </button>
      </div>
    </article>
  `;
}

function bindActiveOrderEvents(container, order) {
  const showToast = getToast();

  container.querySelector('#dom-btn-active-invoice')?.addEventListener('click', () => {
    if (typeof showBrandInvoiceModal === 'function') {
      showBrandInvoiceModal(order, state.empresa, 'domiciliario');
    }
  });

  container.querySelector('#dom-btn-toggle-map')?.addEventListener('click', () => {
    state.showMapOnActive = !state.showMapOnActive;
    renderActiveTab();
  });

  if (state.showMapOnActive && typeof mountVillavicencioRouteViewer === 'function') {
    setTimeout(async () => {
      if (!rootEl || state.activeTab !== 'mi_ruta' || !state.showMapOnActive) return;
      try {
        const res = await mountVillavicencioRouteViewer(
          'dom-active-map',
          order.origen,
          order.destino,
          'dom-osrm-route-info'
        );
        if (res?.mapInst) {
          activeMapInstance = res.mapInst;
        }
      } catch (_) {}
    }, 80);
  }

  container.querySelectorAll('[data-advance-status]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (isMutating) return;
      const nextStatus = btn.dataset.advanceStatus;
      isMutating = true;
      btn.disabled = true;

      try {
        if (nextStatus === 'entregado') {
          if (!confirm('¿Confirmar que el pedido fue ENTREGADO? Volverás al final de la cola FIFO.')) {
            btn.disabled = false;
            isMutating = false;
            return;
          }
          await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', order.id), {
            estado: 'entregado',
            entregadoEn: serverTimestamp()
          });
          await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
            estadoTurno: 'conectado',
            pedidoActivoId: null,
            colaTimestamp: Date.now()
          });
          lastAlertedOrderId = null;
          showToast('¡Entrega completada! Pasaste al final de la cola FIFO.', 'success');
        } else {
          const updates = { estado: nextStatus };
          if (nextStatus === 'en_camino') updates.recogidoRestaurante = true;
          await updateDoc(doc(db, 'empresas', empresaId, 'pedidos', order.id), updates);
          await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
            estadoTurno: 'en_servicio',
            pedidoActivoId: order.id
          });
          showToast(`Estado actualizado: ${nextStatus.replace('_', ' ').toUpperCase()}`, 'success');
        }
      } catch (err) {
        showToast(err.message || 'No se pudo actualizar el estado del pedido.', 'error');
        btn.disabled = false;
      } finally {
        isMutating = false;
      }
    });
  });
}

function openPauseReasonModal() {
  const showToast = getToast();
  const backdrop = rootEl.querySelector('#dom-modal-backdrop');
  const card = rootEl.querySelector('#dom-modal-card');
  if (!backdrop || !card) return;

  card.innerHTML = `
    <h3 class="text-lg font-extrabold">Solicitar Pausa de Turno</h3>
    <p class="text-xs text-slate-400">Se notificará automáticamente a la central el motivo exacto:</p>
    <div class="space-y-2.5">
      ${['Almuerzo', 'Falla mecánica', 'Diligencia personal'].map((motivo) => `
        <button data-pause-reason="${escapeHtml(motivo)}" type="button" class="w-full py-3.5 px-4 rounded-xl bg-slate-800 hover:bg-amber-400 hover:text-slate-950 font-extrabold text-sm text-left transition">
          ${escapeHtml(motivo)}
        </button>
      `).join('')}
    </div>
    <button id="dom-close-pause" type="button" class="w-full py-2.5 rounded-xl bg-slate-700 text-xs font-bold">Cancelar</button>
  `;
  backdrop.classList.remove('hidden');

  card.querySelector('#dom-close-pause')?.addEventListener('click', () => backdrop.classList.add('hidden'));
  card.querySelectorAll('[data-pause-reason]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const motivo = btn.dataset.pauseReason;
      try {
        await updateDoc(doc(db, 'empresas', empresaId, 'domiciliarios', driverId), {
          estadoTurno: 'en_pausa',
          motivoPausa: motivo
        });
        backdrop.classList.add('hidden');
        showToast(`Pausa activada (${motivo}).`, 'warning');
      } catch (err) {
        showToast(err.message || 'No se pudo activar la pausa.', 'error');
      }
    });
  });
}

function renderEmpresaMoveTab(container) {
  const activeOrders = state.pedidos.filter((p) => !['entregado', 'cancelado', 'rechazado'].includes(p.estado));
  const queue = state.domiciliarios.filter((d) => d.activo !== false);

  container.innerHTML = `
    <div class="space-y-5">
      <div class="${cardStyle()} rounded-2xl p-5 space-y-3">
        <h2 class="text-base font-extrabold">Cola FIFO & Estado de Compañeros</h2>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          ${queue.map((d, idx) => `
            <div class="p-3 rounded-xl border ${d.id === driverId ? 'border-blue-500 bg-blue-500/10' : (state.highContrastDay ? 'border-slate-300 bg-slate-50' : 'border-slate-800 bg-slate-950')} flex items-center justify-between text-xs">
              <div>
                <p class="font-extrabold">${idx + 1}. ${escapeHtml(d.nombre)} ${d.id === driverId ? '(Tú)' : ''}</p>
                <p class="opacity-70">${escapeHtml(d.vehiculo || 'Moto')} ${d.motivoPausa ? `&bull; ${escapeHtml(d.motivoPausa)}` : ''}</p>
              </div>
              <span class="px-2 py-0.5 rounded font-bold uppercase text-[10px] bg-slate-800 text-white">${escapeHtml(d.estadoTurno)}</span>
            </div>
          `).join('')}
        </div>
      </div>

      <div class="${cardStyle()} rounded-2xl p-5 space-y-3">
        <h2 class="text-base font-extrabold">Pedidos Activos en la Empresa (${activeOrders.length})</h2>
        <div class="space-y-2.5">
          ${activeOrders.length === 0 ? '<p class="text-xs opacity-60">Sin pedidos activos en este momento.</p>' : activeOrders.map((p) => `
            <div class="p-3.5 rounded-xl border ${state.highContrastDay ? 'border-slate-300 bg-slate-50' : 'border-slate-800 bg-slate-950'} flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <p class="font-extrabold">#${escapeHtml(p.numeroOrden || p.id.slice(0, 6))} &bull; ${escapeHtml(p.tipoServicio || 'servicio')} <span class="px-2 py-0.5 rounded bg-blue-600 text-white text-[10px] ml-1 uppercase">${escapeHtml(p.estado)}</span></p>
                <p class="opacity-80 mt-1">${escapeHtml(p.origen?.textoNormalizado || p.restauranteNombre || '')} &rarr; ${escapeHtml(p.destino?.textoNormalizado || '')}</p>
                <p class="opacity-65 mt-0.5">Domiciliario: ${escapeHtml(p.domiciliarioNombre || 'Por asignar')}</p>
              </div>
              <div class="text-right">
                <p class="font-mono font-extrabold text-sm text-emerald-400">${formatCOP(p.valorEnvio || 0)}</p>
                <p class="text-[10px] opacity-65">Valor servicio</p>
              </div>
            </div>
          `).join('')}
        </div>
      </div>

      <div class="${cardStyle()} rounded-2xl p-5 space-y-3">
        <h2 class="text-base font-extrabold">Restaurantes Aliados (${state.restaurantes.length})</h2>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          ${state.restaurantes.map((r) => `
            <div class="p-3 rounded-xl border ${state.highContrastDay ? 'border-slate-300 bg-slate-50' : 'border-slate-800 bg-slate-950'} flex items-center justify-between">
              <div>
                <p class="font-extrabold">${escapeHtml(r.nombre)}</p>
                <p class="opacity-70 truncate max-w-[200px]">${escapeHtml(r.direccion || '')}</p>
              </div>
              <span class="px-2 py-0.5 rounded font-bold ${r.abierto !== false ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'}">
                ${r.abierto !== false ? 'Abierto' : 'Cerrado'}
              </span>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;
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

function renderMisCortesTab(container) {
  const start = getPeriodStart(state.cortePeriodo);
  const myCompleted = state.pedidos.filter((p) => {
    if (p.domiciliarioId !== driverId || p.estado !== 'entregado') return false;
    const d = toDateObj(p.entregadoEn || p.creadoEn);
    return d >= start;
  });

  const pct = Number(state.driverProfile?.porcentajeComision || state.empresa?.porcentajeDomiciliarioDefault || 75);
  const totalServicios = myCompleted.reduce((s, o) => s + Number(o.valorEnvio || 0), 0);
  const miGananciaBruta = myCompleted.reduce((s, o) => s + Number(o.gananciaDomiciliario || Math.round((Number(o.valorEnvio || 0) * pct) / 100)), 0);

  const pendingVales = state.misVales.filter((v) => !v.liquidado);
  const prestamos = pendingVales.filter((v) => v.tipo === 'prestamo_a_domiciliario').reduce((s, v) => s + Number(v.monto || 0), 0);
  const adelantos = pendingVales.filter((v) => v.tipo === 'adelanto_de_domiciliario').reduce((s, v) => s + Number(v.monto || 0), 0);
  const netoEstimado = miGananciaBruta - prestamos + adelantos;

  container.innerHTML = `
    <div class="space-y-5">
      <div class="${cardStyle()} rounded-2xl p-4 flex flex-wrap items-center gap-2">
        ${[
          { id: 'dia', label: 'Hoy' },
          { id: 'semana', label: 'Semana' },
          { id: 'quincena', label: 'Quincena' },
          { id: 'mes', label: 'Mes' }
        ].map((p) => `
          <button data-my-period="${p.id}" type="button" class="flex-1 py-2.5 px-3 rounded-xl text-xs font-extrabold transition ${state.cortePeriodo === p.id ? 'bg-blue-600 text-white' : (state.highContrastDay ? 'bg-slate-200 text-black' : 'bg-slate-800 text-slate-300')}">
            ${p.label}
          </button>
        `).join('')}
      </div>

      <div class="${cardStyle()} rounded-2xl p-5 space-y-4">
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
          <div class="p-3 rounded-xl ${state.highContrastDay ? 'bg-slate-100' : 'bg-slate-950'}">
            <p class="text-[11px] opacity-70">Completados</p>
            <p class="text-xl font-extrabold">${myCompleted.length}</p>
          </div>
          <div class="p-3 rounded-xl ${state.highContrastDay ? 'bg-slate-100' : 'bg-slate-950'}">
            <p class="text-[11px] opacity-70">Valor Servicios</p>
            <p class="text-base font-extrabold font-mono">${formatCOP(totalServicios)}</p>
          </div>
          <div class="p-3 rounded-xl ${state.highContrastDay ? 'bg-slate-100' : 'bg-slate-950'}">
            <p class="text-[11px] opacity-70">Tu Porcentaje</p>
            <p class="text-xl font-extrabold text-blue-400">${pct}%</p>
          </div>
          <div class="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30">
            <p class="text-[11px] text-emerald-400 font-bold">Tu Ganancia</p>
            <p class="text-base font-extrabold font-mono text-emerald-400">${formatCOP(miGananciaBruta)}</p>
          </div>
        </div>

        <div class="p-3.5 rounded-xl bg-blue-600/15 border border-blue-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div>
            <p>Préstamos pendientes: <strong class="font-mono text-rose-400">-${formatCOP(prestamos)}</strong> &bull; Adelantos a central: <strong class="font-mono text-emerald-400">+${formatCOP(adelantos)}</strong></p>
          </div>
          <div class="text-right">
            <span class="text-[10px] uppercase opacity-75 block">Neto a Recibir en Corte</span>
            <strong class="text-lg font-mono font-extrabold text-emerald-400">${formatCOP(netoEstimado)}</strong>
          </div>
        </div>
      </div>

      <div class="${cardStyle()} rounded-2xl p-5 space-y-3">
        <h3 class="text-sm font-extrabold">Calculadora Rápida de Ganancia (${pct}%)</h3>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="text-[11px] opacity-75 block mb-1">Valor del servicio (COP)</label>
            <input id="dom-calc-val" type="number" value="10000" step="1000" class="w-full px-3 py-2.5 rounded-xl border border-slate-700 bg-slate-950 text-white font-mono font-bold text-sm" />
          </div>
          <div>
            <label class="text-[11px] opacity-75 block mb-1">Cantidad de viajes</label>
            <input id="dom-calc-qty" type="number" value="1" min="1" class="w-full px-3 py-2.5 rounded-xl border border-slate-700 bg-slate-950 text-white font-mono font-bold text-sm" />
          </div>
        </div>
        <p class="text-sm font-extrabold">Ganancia estimada: <span id="dom-calc-out" class="font-mono text-emerald-400">${formatCOP(Math.round((10000 * pct) / 100))}</span></p>
      </div>

      <div class="${cardStyle()} rounded-2xl p-5 space-y-3">
        <h3 class="text-sm font-extrabold">Extracto de Servicios Completados (${myCompleted.length})</h3>
        <div class="space-y-2 max-h-72 overflow-y-auto">
          ${myCompleted.length === 0 ? '<p class="text-xs opacity-60">Sin servicios completados en este periodo.</p>' : myCompleted.map((o) => {
            const g = Number(o.gananciaDomiciliario || Math.round((Number(o.valorEnvio || 0) * pct) / 100));
            return `
              <div class="p-3 rounded-xl border ${state.highContrastDay ? 'border-slate-300 bg-slate-50' : 'border-slate-800 bg-slate-950'} flex items-center justify-between gap-2 text-xs">
                <div>
                  <p class="font-extrabold">#${escapeHtml(o.numeroOrden || o.id.slice(0, 6))} &bull; ${escapeHtml(o.destino?.textoNormalizado || '')}</p>
                  <p class="opacity-70">Servicio: ${formatCOP(o.valorEnvio || 0)} &rarr; Ganaste: <strong class="text-emerald-400 font-mono">${formatCOP(g)}</strong></p>
                </div>
                <button data-dom-invoice="${escapeHtml(o.id)}" type="button" class="px-2.5 py-1.5 rounded-lg bg-slate-800 text-white font-bold text-[11px]">Factura</button>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-my-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.cortePeriodo = btn.dataset.myPeriod;
      renderMisCortesTab(container);
    });
  });

  const valInput = container.querySelector('#dom-calc-val');
  const qtyInput = container.querySelector('#dom-calc-qty');
  const outEl = container.querySelector('#dom-calc-out');
  const recalc = () => {
    const total = (Number(valInput.value) || 0) * (Number(qtyInput.value) || 1);
    outEl.textContent = formatCOP(Math.round((total * pct) / 100));
  };
  valInput?.addEventListener('input', recalc);
  qtyInput?.addEventListener('input', recalc);

  container.querySelectorAll('[data-dom-invoice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const order = state.pedidos.find((o) => o.id === btn.dataset.domInvoice);
      if (order && typeof showBrandInvoiceModal === 'function') {
        showBrandInvoiceModal(order, state.empresa, 'domiciliario');
      }
    });
  });
}
