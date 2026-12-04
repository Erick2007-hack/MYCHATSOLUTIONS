import { formatCOP } from './firebase-config.js';
import { calculateUnifiedTariff, roundToNearestThousand } from './tariff-engine.js';

const SERVICE_LABELS = {
  comida: 'Pedido de Comida / Tienda',
  mercado: 'Servicio de Mercado',
  paquete: 'Paquete / Encomienda Express',
  mascotas: 'Transporte de Mascotas',
  personas: 'Transporte de Personas',
  otros: 'Diligencia / Otros'
};

function formatDateTime(ts) {
  if (!ts) return new Date().toLocaleString('es-CO');
  const dateObj = ts?.toDate ? ts.toDate() : new Date(ts);
  if (Number.isNaN(dateObj.getTime())) return new Date().toLocaleString('es-CO');
  return dateObj.toLocaleString('es-CO', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getExtrasSummaryList(extras) {
  if (!extras) return [];
  const list = [];
  const stops = Number(extras.paradasAdicionales || 0);
  if (stops > 0) list.push(`${stops} parada${stops > 1 ? 's' : ''} adicional${stops > 1 ? 'es' : ''}`);
  if (extras.cargaPesada) list.push('Carga pesada / cajas / bultos grandes');
  if (extras.diligenciaEspera) list.push('Diligencia / compra con espera');
  return list;
}

function resolvePaymentBadgeInfo(order) {
  const isFood = order?.tipoModo === 'comida' || Boolean(order?.restauranteId);
  if (isFood) {
    const approved = order?.pagoAprobadoPorRestaurante === true;
    const includesDelivery = order?.clientePagoDomicilioAlRestaurante !== false;
    if (approved) {
      return {
        label: includesDelivery
          ? 'Pago Aprobado por Restaurante (Productos + Domicilio)'
          : 'Productos Aprobados por Restaurante (Envío contra entrega)',
        colorClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
        cobrarClienteTexto: includesDelivery ? 'No cobrar al cliente ($0)' : `Cobrar solo domicilio (${formatCOP(order?.valorEnvio || 0)})`
      };
    }
    return {
      label: includesDelivery
        ? 'Transferencia al Restaurante (Pendiente aprobación)'
        : 'Transferencia Productos al Restaurante (Pendiente aprobación)',
      colorClass: 'bg-amber-50 text-amber-900 border-amber-200',
      cobrarClienteTexto: 'Verificar aprobación del restaurante'
    };
  }

  return {
    label: order?.estadoPago || 'Transferencia directa a la agencia',
    colorClass: 'bg-slate-100 text-slate-800 border-slate-200',
    cobrarClienteTexto: order?.estadoPago || 'Según indicación de central'
  };
}

/**
 * Resuelve los valores de factura pasando por la función única calculateUnifiedTariff (redondeo a $1.000 COP)
 */
export function resolveInvoiceTariffTotals(order, empresa = {}) {
  const subtotalProductos = Number(order?.subtotalProductos || 0);
  const calc = calculateUnifiedTariff({
    distanciaKm: order?.distanciaKm || 0,
    origen: order?.origen,
    destino: order?.destino,
    tariffConfig: empresa?.tarifas || null,
    extras: order?.extrasSeleccionados || {}
  });

  const savedEnvio = Number(order?.valorEnvio);
  const valorEnvio = Number.isFinite(savedEnvio) && savedEnvio > 0
    ? roundToNearestThousand(savedEnvio)
    : (calc.valid ? calc.valorFinal : 0);

  const totalPagar = subtotalProductos + valorEnvio;
  return {
    subtotalProductos,
    valorEnvio,
    totalPagar,
    calc
  };
}

export function buildInvoiceHTML(order, empresa = {}, viewerRole = 'empresa') {
  const brandName = empresa?.nombreComercial || 'Agencia de Domicilios';
  const brandColor = empresa?.colorPrimario || '#0F172A';
  const brandNit = empresa?.nit ? `NIT / ID: ${escapeHtml(empresa.nit)}` : '';
  const brandAddress = empresa?.direccion || 'Villavicencio, Meta';
  const brandPhone = empresa?.whatsappCentral || empresa?.telefono || '';
  const logoUrl = empresa?.logoUrl || empresa?.iconoUrl || '';
  const initials = brandName
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || 'DE';

  const orderNum = order?.numeroOrden || (order?.id ? order.id.slice(0, 8).toUpperCase() : 'ORD-000');
  const serviceLabel = SERVICE_LABELS[order?.tipoServicio] || SERVICE_LABELS[order?.tipoModo] || 'Servicio de Mensajería';
  const createdAt = formatDateTime(order?.creadoEn);
  const items = Array.isArray(order?.items) ? order.items : [];

  const { subtotalProductos, valorEnvio, totalPagar, calc } = resolveInvoiceTariffTotals(order, empresa);

  const origenTexto = order?.origen?.textoNormalizado || order?.restauranteNombre || 'Origen en Villavicencio';
  const destinoTexto = order?.destino?.textoNormalizado || 'Destino en Villavicencio';
  const distanciaTexto = viewerRole !== 'cliente' && order?.distanciaKm
    ? ` • ${Number(order.distanciaKm).toFixed(2)} km`
    : '';

  const estadoOrden = String(order?.estado || 'confirmado').replace(/_/g, ' ').toUpperCase();
  const paymentInfo = resolvePaymentBadgeInfo({ ...order, valorEnvio });
  const extrasList = getExtrasSummaryList(order?.extrasSeleccionados);
  const bankAccounts = Array.isArray(order?.bancosPagoSnapshot) && order.bancosPagoSnapshot.length > 0
    ? order.bancosPagoSnapshot
    : (Array.isArray(empresa?.bancosPago) ? empresa.bancosPago : []);

  const itemsHtml = items.length > 0
    ? `
      <div class="border-t border-b border-dashed border-slate-300 py-3 my-3">
        <p class="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-2">Detalle de Productos</p>
        <table class="w-full text-xs">
          <thead>
            <tr class="text-slate-400 text-[10px] uppercase border-b border-slate-100">
              <th class="pb-1 text-left">Ítem</th>
              <th class="pb-1 text-center">Cant</th>
              <th class="pb-1 text-right">Valor</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            ${items.map((it) => {
              const qty = Number(it.cantidad || 1);
              const price = Number(it.precio || 0);
              return `
                <tr>
                  <td class="py-1.5 font-semibold text-slate-800">${escapeHtml(it.nombre || 'Producto')}</td>
                  <td class="py-1.5 text-center font-mono">${qty}</td>
                  <td class="py-1.5 text-right font-mono font-bold text-slate-900">${formatCOP(price * qty)}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `
    : `
      <div class="border-t border-b border-dashed border-slate-300 py-3 my-3">
        <p class="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Detalle del Envío / Diligencia</p>
        <p class="text-xs text-slate-800 font-medium">${escapeHtml(order?.nota || serviceLabel)}</p>
      </div>
    `;

  let participantsHtml = '';
  if (viewerRole === 'empresa') {
    participantsHtml = `
      <div class="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 rounded-xl p-2.5 border border-slate-200">
        <div>
          <span class="text-slate-400 block">Cliente</span>
          <strong class="text-slate-800">${escapeHtml(order?.cliente?.nombre || 'Cliente')} (${escapeHtml(order?.cliente?.telefono || 'N/A')})</strong>
        </div>
        <div>
          <span class="text-slate-400 block">Domiciliario Asignado</span>
          <strong class="text-slate-800">${escapeHtml(order?.domiciliarioNombre || 'Por asignar')}</strong>
        </div>
        ${calc.valid ? `<div class="col-span-2 pt-1 border-t border-slate-200 text-[10px] text-slate-600"><strong>Fórmula A→B:</strong> ${escapeHtml(calc.detalleCalculo)}</div>` : ''}
      </div>
    `;
  } else if (viewerRole === 'cliente') {
    participantsHtml = `
      <div class="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 rounded-xl p-2.5 border border-slate-200">
        <div>
          <span class="text-slate-400 block">Línea de Atención</span>
          <strong class="text-slate-800">${escapeHtml(brandPhone || 'Central de Agencia')}</strong>
        </div>
        <div>
          <span class="text-slate-400 block">Domiciliario</span>
          <strong class="text-slate-800">${escapeHtml(order?.domiciliarioNombre || 'En asignación')}</strong>
        </div>
      </div>
    `;
  } else if (viewerRole === 'restaurante') {
    participantsHtml = `
      <div class="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 rounded-xl p-2.5 border border-slate-200">
        <div>
          <span class="text-slate-400 block">Comercio / Restaurante</span>
          <strong class="text-slate-800">${escapeHtml(order?.restauranteNombre || 'Restaurante Aliado')}</strong>
        </div>
        <div>
          <span class="text-slate-400 block">Domiciliario</span>
          <strong class="text-slate-800">${escapeHtml(order?.domiciliarioNombre || 'En asignación')}</strong>
        </div>
      </div>
    `;
  } else if (viewerRole === 'domiciliario') {
    const pct = Number(order?.porcentajeDomiciliario || 0);
    const ganancia = Number(order?.gananciaDomiciliario || 0);
    participantsHtml = `
      <div class="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 rounded-xl p-2.5 border border-slate-200">
        <div>
          <span class="text-slate-400 block">Tu Porcentaje / Ganancia</span>
          <strong class="text-emerald-700 font-mono">${pct > 0 ? `${pct}% • ` : ''}${formatCOP(ganancia)}</strong>
        </div>
        <div>
          <span class="text-slate-400 block">Instrucción de Cobro</span>
          <strong class="text-slate-800">${escapeHtml(paymentInfo.cobrarClienteTexto)}</strong>
        </div>
      </div>
    `;
  }

  return `
    <div class="space-y-4 text-slate-800">
      <div class="flex items-start justify-between gap-3 pb-4 border-b-2" style="border-color: ${brandColor}">
        <div class="flex items-center gap-3">
          <div class="w-14 h-14 rounded-2xl flex items-center justify-center text-white font-extrabold text-lg overflow-hidden shadow-sm shrink-0" style="background-color: ${brandColor}">
            ${logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(brandName)}" class="w-full h-full object-cover" />` : escapeHtml(initials)}
          </div>
          <div>
            <h2 class="text-lg font-extrabold text-slate-900 leading-tight">${escapeHtml(brandName)}</h2>
            ${brandNit ? `<p class="text-[11px] font-semibold text-slate-500">${brandNit}</p>` : ''}
            <p class="text-[11px] text-slate-500">${escapeHtml(brandAddress)}</p>
            ${brandPhone ? `<p class="text-[11px] font-bold text-slate-700">WhatsApp: ${escapeHtml(brandPhone)}</p>` : ''}
          </div>
        </div>
        <div class="text-right shrink-0">
          <span class="inline-block px-2.5 py-1 rounded-lg text-[10px] font-extrabold uppercase text-white" style="background-color: ${brandColor}">Comprobante</span>
          <p class="font-mono font-extrabold text-sm text-slate-900 mt-1">#${escapeHtml(orderNum)}</p>
          <p class="text-[10px] text-slate-500 mt-0.5">${escapeHtml(createdAt)}</p>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span class="px-2.5 py-1 rounded-lg bg-slate-100 font-bold text-slate-800">${escapeHtml(serviceLabel)}</span>
        <span class="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 font-extrabold text-[11px]">${escapeHtml(estadoOrden)}</span>
      </div>

      <div class="bg-slate-50 rounded-xl p-3 border border-slate-200 space-y-2 text-xs">
        <div>
          <span class="text-[10px] font-bold uppercase text-slate-400 block">Punto A (Origen)</span>
          <p class="font-bold text-slate-900">${escapeHtml(origenTexto)}</p>
        </div>
        <div class="border-t border-slate-200 pt-2">
          <span class="text-[10px] font-bold uppercase text-slate-400 block">Punto B (Destino)${escapeHtml(distanciaTexto)}</span>
          <p class="font-bold text-slate-900">${escapeHtml(destinoTexto)}</p>
        </div>
      </div>

      ${extrasList.length > 0 ? `
        <div class="bg-blue-50 border border-blue-200 rounded-xl p-2.5 text-xs">
          <span class="font-bold text-blue-900">Condiciones adicionales del servicio:</span>
          <span class="text-blue-800"> ${escapeHtml(extrasList.join(' • '))}</span>
        </div>
      ` : ''}

      ${participantsHtml}
      ${itemsHtml}

      ${order?.nota && items.length > 0 ? `
        <div class="bg-amber-50 border border-amber-200 rounded-xl p-2.5 text-xs">
          <span class="font-bold text-amber-900">Nota:</span>
          <span class="text-amber-800">${escapeHtml(order.nota)}</span>
        </div>
      ` : ''}

      <div class="space-y-1.5 text-xs pt-1">
        ${subtotalProductos > 0 ? `
          <div class="flex items-center justify-between text-slate-600">
            <span>Subtotal Productos</span>
            <span class="font-mono font-bold text-slate-900">${formatCOP(subtotalProductos)}</span>
          </div>
        ` : ''}
        <div class="flex items-center justify-between text-slate-600">
          <span>Valor del Servicio / Envío</span>
          <span class="font-mono font-bold text-slate-900">${formatCOP(valorEnvio)}</span>
        </div>
        <div class="flex items-center justify-between text-base font-extrabold text-slate-900 pt-2 border-t border-slate-200">
          <span>Total</span>
          <span class="font-mono" style="color: ${brandColor}">${formatCOP(totalPagar)}</span>
        </div>
        <div class="p-2.5 rounded-xl border ${paymentInfo.colorClass} text-[11px] font-bold mt-2">
          <p>${escapeHtml(paymentInfo.label)}</p>
          ${order?.referenciaPago ? `<p class="font-mono mt-0.5 opacity-90">Ref. transferencia: ${escapeHtml(order.referenciaPago)}</p>` : ''}
        </div>
      </div>

      ${viewerRole === 'cliente' && bankAccounts.length > 0 ? `
        <div class="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1.5 text-[11px]">
          <p class="font-extrabold uppercase text-slate-600">Cuentas habilitadas para transferencia</p>
          ${bankAccounts.map((bk) => `
            <div class="flex items-center justify-between bg-white px-2.5 py-1.5 rounded-lg border border-slate-200">
              <span class="font-bold text-slate-800">${escapeHtml(bk.entidad)} (${escapeHtml(bk.tipo || 'Cuenta')})</span>
              <span class="font-mono font-extrabold text-blue-700">${escapeHtml(bk.numero)}</span>
            </div>
          `).join('')}
        </div>
      ` : ''}

      <div class="pt-3 border-t border-slate-100 text-center space-y-2">
        <p class="text-[11px] text-slate-400">Gracias por usar ${escapeHtml(brandName)} &bull; Villavicencio, Meta</p>
        <div class="print:hidden flex justify-center gap-2 pt-1">
          <button id="inv-btn-share-wa" type="button" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold transition">
            Compartir Resumen por WhatsApp
          </button>
        </div>
      </div>
    </div>
  `;
}

export function showBrandInvoiceModal(order, empresaData = {}, viewerRole = 'empresa') {
  const modal = document.getElementById('modal-factura');
  const printArea = document.getElementById('modal-factura-print-area');
  if (!modal || !printArea) return;

  printArea.innerHTML = buildInvoiceHTML(order, empresaData, viewerRole);
  modal.classList.remove('hidden');

  const waBtn = printArea.querySelector('#inv-btn-share-wa');
  if (waBtn) {
    waBtn.addEventListener('click', () => {
      const brandName = empresaData?.nombreComercial || 'Agencia de Domicilios';
      const orderNum = order?.numeroOrden || (order?.id ? order.id.slice(0, 8).toUpperCase() : 'ORD');
      const { totalPagar, valorEnvio } = resolveInvoiceTariffTotals(order, empresaData);
      const paymentInfo = resolvePaymentBadgeInfo({ ...order, valorEnvio });
      const lines = [
        `*${brandName}* - Comprobante #${orderNum}`,
        `Servicio: ${SERVICE_LABELS[order?.tipoServicio] || 'Mensajería Express'}`,
        `Origen: ${order?.origen?.textoNormalizado || order?.restauranteNombre || ''}`,
        `Destino: ${order?.destino?.textoNormalizado || ''}`,
        `Total: ${formatCOP(totalPagar)}`,
        `Pago: ${paymentInfo.label}`,
        `Estado: ${String(order?.estado || '').replace(/_/g, ' ').toUpperCase()}`
      ];
      window.open(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`, '_blank');
    });
  }
}
