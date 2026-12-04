// js/panel-superadmin.js
// Módulo de control Super Admin / Panel Admin para logística, aliados, domicilios y facturación Gesadmin

const currencyFormatter = new Intl.NumberFormat('es-CO', {
  style: 'currency',
  currency: 'COP',
  maximumFractionDigits: 0
});

export function formatCOP(value) {
  const numeric = Number(value) || 0;
  return currencyFormatter.format(Math.round(numeric));
}

export function roundToThousand(value) {
  const numeric = Number(value) || 0;
  return Math.round(numeric / 1000) * 1000;
}

export function calculateDeliveryFee({ distanceKm = 0, baseFee = 4000, perKmFee = 1200, minFee = 5000 }) {
  const rawFee = Number(baseFee) + (Number(distanceKm) * Number(perKmFee));
  const clamped = Math.max(Number(minFee), rawFee);
  return roundToThousand(clamped);
}

export function buildGesadminSettlement(order = {}) {
  const isDirectOrder = order.orderType === 'direct' || !order.partnerId;
  const productCost = Number(order.productCost) || 0;
  const paidByCourier = Boolean(order.valorProductosPagadosPorDomiciliario);
  const deliveryFee = roundToThousand(order.deliveryFee || 0);
  const courierCommissionRate = Number(order.courierCommissionRate ?? 0.8);

  const courierAdvanceCredit = paidByCourier ? productCost : 0;
  const courierFreightEarnings = Math.round(deliveryFee * courierCommissionRate);
  const platformEarnings = Math.max(0, deliveryFee - courierFreightEarnings);

  const amountCollectedFromClient = Number(
    order.amountCollectedFromClient ?? (isDirectOrder ? productCost + deliveryFee : deliveryFee)
  );
  const partnerNetDue = isDirectOrder ? 0 : Math.max(0, productCost - (Number(order.partnerDeduction) || 0));

  return {
    orderId: order.id || 'SIN-ID',
    channel: isDirectOrder ? 'DIRECTO (PAGA A DOMICILIARIO)' : 'ALIADO COMERCIAL',
    valorProductosPagadosPorDomiciliario: paidByCourier,
    productCost,
    courierAdvanceCredit,
    deliveryFee,
    courierFreightEarnings,
    platformEarnings,
    amountCollectedFromClient,
    partnerNetDue,
    receiptConfirmed: Boolean(order.receiptConfirmed),
    paymentStatus: order.paymentStatus || (order.receiptConfirmed ? 'CONFIRMADO' : 'PENDIENTE')
  };
}

export function createSuperAdminStore(initialState = {}) {
  const state = {
    orders: Array.isArray(initialState.orders) ? [...initialState.orders] : [],
    couriers: Array.isArray(initialState.couriers) ? [...initialState.couriers] : [],
    partners: Array.isArray(initialState.partners) ? [...initialState.partners] : [],
    alerts: Array.isArray(initialState.alerts) ? [...initialState.alerts] : []
  };

  function getSummary() {
    const settlements = state.orders.map(buildGesadminSettlement);
    const totalDeliveryFees = settlements.reduce((acc, item) => acc + item.deliveryFee, 0);
    const totalCourierEarnings = settlements.reduce((acc, item) => acc + item.courierFreightEarnings, 0);
    const totalPlatformEarnings = settlements.reduce((acc, item) => acc + item.platformEarnings, 0);
    const totalCourierAdvances = settlements.reduce((acc, item) => acc + item.courierAdvanceCredit, 0);
    const totalPartnerDue = settlements.reduce((acc, item) => acc + item.partnerNetDue, 0);
    const pendingReceipts = settlements.filter((item) => !item.receiptConfirmed).length;

    return {
      totalOrders: settlements.length,
      totalDeliveryFees,
      totalCourierEarnings,
      totalPlatformEarnings,
      totalCourierAdvances,
      totalPartnerDue,
      pendingReceipts,
      settlements
    };
  }

  function upsertOrder(orderData) {
    if (!orderData || !orderData.id) {
      throw new Error('El pedido requiere un identificador (id) válido.');
    }
    const existingIndex = state.orders.findIndex((o) => o.id === orderData.id);
    const normalized = {
      ...orderData,
      deliveryFee: orderData.deliveryFee ?? calculateDeliveryFee({ distanceKm: orderData.distanceKm || 0 }),
      updatedAt: new Date().toISOString()
    };

    if (existingIndex >= 0) {
      state.orders[existingIndex] = { ...state.orders[existingIndex], ...normalized };
    } else {
      state.orders.push(normalized);
    }
    return buildGesadminSettlement(normalized);
  }

  function confirmOrderPayment(orderId, { receiptConfirmed = true, paymentMethod = 'Nequi / Efectivo', note = '' } = {}) {
    const index = state.orders.findIndex((o) => o.id === orderId);
    if (index === -1) {
      return null;
    }
    state.orders[index] = {
      ...state.orders[index],
      receiptConfirmed: Boolean(receiptConfirmed),
      paymentStatus: receiptConfirmed ? 'CONFIRMADO' : 'PENDIENTE',
      paymentMethod,
      paymentNote: note,
      confirmedAt: receiptConfirmed ? new Date().toISOString() : null
    };
    return buildGesadminSettlement(state.orders[index]);
  }

  function pushAlert(message, level = 'info') {
    const alert = {
      id: `ALT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      message,
      level,
      createdAt: new Date().toISOString()
    };
    state.alerts.unshift(alert);
    return alert;
  }

  return {
    getState: () => ({
      orders: [...state.orders],
      couriers: [...state.couriers],
      partners: [...state.partners],
      alerts: [...state.alerts]
    }),
    getSummary,
    upsertOrder,
    confirmOrderPayment,
    pushAlert
  };
}

function resolveTargetContainer(containerOrId) {
  if (typeof containerOrId === 'string') {
    const cleanId = containerOrId.replace(/^#/, '');
    return document.getElementById(cleanId) || document.querySelector(containerOrId);
  }
  return containerOrId || null;
}

function ensureSafeContainer(target) {
  const host = target || document.getElementById('superadmin-panel-root') || document.body;
  if (!host) return null;

  // Evita bloquear toda la pantalla si el contenedor recibido es <body> o un overlay a pantalla completa
  if (host === document.body) {
    let box = document.getElementById('superadmin-panel-root');
    if (!box) {
      box = document.createElement('div');
      box.id = 'superadmin-panel-root';
      document.body.appendChild(box);
    }
    return box;
  }

  return host;
}

export function renderSuperAdminDashboard(container, store) {
  const resolved = resolveTargetContainer(container);
  const target = ensureSafeContainer(resolved);
  if (!target) return;

  const activeStore = store || createSuperAdminStore();
  const summary = activeStore.getSummary();
  const state = activeStore.getState();

  // Solo asegura visibilidad del panel sin pisar temas oscuros globales si los hay
  if (target.style.display === 'none') {
    target.style.display = 'block';
  }
  target.style.visibility = 'visible';
  target.style.opacity = '1';

  target.innerHTML = `
    <section class="sa-dashboard" style="font-family: system-ui, -apple-system, sans-serif; padding: 16px; color: #111827; background: #f8fafc; border-radius: 12px; box-sizing: border-box;">
      <header style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:16px;">
        <div>
          <h2 style="margin:0; font-size:1.25rem; color:#111827;">Panel Super Admin — Gesadmin</h2>
          <small style="color:#4b5563;">Control global de pedidos, adelantos de domiciliario y liquidaciones</small>
        </div>
        <span style="background:#e0e7ff; color:#1e3a8a; padding:4px 10px; border-radius:999px; font-size:0.8rem; font-weight:600;">
          Comprobantes pendientes: ${summary.pendingReceipts}
        </span>
      </header>

      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:12px; margin-bottom:20px;">
        <div style="border:1px solid #e5e7eb; border-radius:10px; padding:12px; background:#fff;">
          <div style="font-size:0.75rem; color:#6b7280;">Total Fletes</div>
          <div style="font-size:1.15rem; font-weight:700; color:#111827;">${formatCOP(summary.totalDeliveryFees)}</div>
        </div>
        <div style="border:1px solid #e5e7eb; border-radius:10px; padding:12px; background:#fff;">
          <div style="font-size:0.75rem; color:#6b7280;">Ganancia Domiciliarios</div>
          <div style="font-size:1.15rem; font-weight:700; color:#111827;">${formatCOP(summary.totalCourierEarnings)}</div>
        </div>
        <div style="border:1px solid #e5e7eb; border-radius:10px; padding:12px; background:#fff;">
          <div style="font-size:0.75rem; color:#6b7280;">Adelantos Producto</div>
          <div style="font-size:1.15rem; font-weight:700; color:#111827;">${formatCOP(summary.totalCourierAdvances)}</div>
        </div>
        <div style="border:1px solid #e5e7eb; border-radius:10px; padding:12px; background:#fff;">
          <div style="font-size:0.75rem; color:#6b7280;">Saldo Aliados</div>
          <div style="font-size:1.15rem; font-weight:700; color:#111827;">${formatCOP(summary.totalPartnerDue)}</div>
        </div>
      </div>

      <div style="overflow-x:auto; border:1px solid #e5e7eb; border-radius:10px; background:#fff;">
        <table style="width:100%; border-collapse:collapse; font-size:0.85rem; color:#111827;">
          <thead>
            <tr style="background:#f9fafb; text-align:left; border-bottom:1px solid #e5e7eb;">
              <th style="padding:10px;">Pedido</th>
              <th style="padding:10px;">Tipo</th>
              <th style="padding:10px;">Adelanto Dom.</th>
              <th style="padding:10px;">Flete</th>
              <th style="padding:10px;">Estado Pago</th>
              <th style="padding:10px;">Acción</th>
            </tr>
          </thead>
          <tbody>
            ${
              summary.settlements.length
                ? summary.settlements
                    .map(
                      (row) => `
                <tr style="border-bottom:1px solid #f3f4f6;">
                  <td style="padding:10px; font-weight:600;">${row.orderId}</td>
                  <td style="padding:10px;">${row.channel}</td>
                  <td style="padding:10px;">${row.valorProductosPagadosPorDomiciliario ? formatCOP(row.courierAdvanceCredit) : '$0'}</td>
                  <td style="padding:10px;">${formatCOP(row.deliveryFee)}</td>
                  <td style="padding:10px;">${row.paymentStatus}</td>
                  <td style="padding:10px;">
                    <button
                      type="button"
                      data-confirm-order="${row.orderId}"
                      style="padding:5px 10px; border-radius:6px; border:1px solid #2563eb; background:${row.receiptConfirmed ? '#eff6ff' : '#2563eb'}; color:${row.receiptConfirmed ? '#1d4ed8' : '#fff'}; cursor:pointer;"
                    >
                      ${row.receiptConfirmed ? 'Confirmado' : 'Confirmar pago'}
                    </button>
                  </td>
                </tr>
              `
                    )
                    .join('')
                : `<tr><td colspan="6" style="padding:16px; text-align:center; color:#6b7280;">No hay pedidos registrados todavía (${state.couriers.length} domiciliarios, ${state.partners.length} aliados).</td></tr>`
            }
          </tbody>
        </table>
      </div>
    </section>
  `;

  target.querySelectorAll('[data-confirm-order]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const orderId = btn.getAttribute('data-confirm-order');
      activeStore.confirmOrderPayment(orderId, { receiptConfirmed: true });
      renderSuperAdminDashboard(target, activeStore);
    });
  });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.SuperAdminModule = {
    formatCOP,
    roundToThousand,
    calculateDeliveryFee,
    buildGesadminSettlement,
    createSuperAdminStore,
    renderSuperAdminDashboard
  };

  // Alias por si algún script busca renderPanelAdmin o renderAdminPanel
  window.renderPanelAdmin = renderSuperAdminDashboard;
  window.renderAdminPanel = renderSuperAdminDashboard;
}
