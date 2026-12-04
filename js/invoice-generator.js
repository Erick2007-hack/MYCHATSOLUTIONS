import { formatCOP } from './firebase-config.js';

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

function resolvePaymentAccount(order, empresa = {}) {
  const domPay = order?.datosPagoDomiciliario || order?.domiciliarioDatosPago || null;
  const hasRestaurant = Boolean(order?.restauranteId || order?.restauranteNombre || order?.esPedidoRestaurante);
  const pagadoEnRestaurante = Boolean(order?.pedidoPagadoEnLocal ?? order?.pagadoEnRestaurante ?? false);
  const leTocoPagarLocal = Boolean(order?.leTocoPagarProductos || Number(order?.valorProductosPagadosPorDomiciliario || 0) > 0);
  const recibidoPorDom = Boolean(order?.recibidoPorDomiciliario ?? order?.domicilioRecibido ?? false);

  let destinatarioCobro = 'Domiciliario asignado';
  let resumenCobro = 'Se paga directamente al domiciliario al recibir el servicio.';

  if (!hasRestaurant) {
    destinatarioCobro = order?.domiciliarioNombre
      ? `Domiciliario (${order.domiciliarioNombre})`
      : 'Domiciliario del servicio';
    resumenCobro = leTocoPagarLocal
      ? 'Pedido directo (sin negocio): se paga al domiciliario el envío más los productos/diligencia pagados por él.'
      : 'Pedido directo (sin negocio): el pago corresponde directamente al domiciliario.';
  } else if (pagadoEnRestaurante && !leTocoPagarLocal) {
    destinatarioCobro = recibidoPorDom
      ? 'Pedido pagado en local / Envío a Domiciliario'
      : 'Verificar pago y envío con Domiciliario';
    resumenCobro = recibidoPorDom
      ? 'El pedido del negocio figura pagado en local; confirma el pago del envío o saldo pendiente con el domiciliario.'
      : 'Pedido de negocio aliado: pendiente confirmar si ya pagaron en el local y si el domiciliario recibió el domicilio.';
  } else {
    destinatarioCobro = order?.domiciliarioNombre
      ? `Domiciliario (${order.domiciliarioNombre})`
      : 'Domiciliario / Negocio';
    resumenCobro = leTocoPagarLocal
      ? 'El domiciliario pagó/adelantó en el local: ten listo el pago total del pedido + envío para el domiciliario.'
      : 'Pedido de negocio aliado: coordina el pago del pedido y el envío con el domiciliario según estado en local.';
  }

  const estadoControlLocal = hasRestaurant
    ? [
        `¿Pagaron el pedido en local?: ${pagadoEnRestaurante ? 'SÍ' : 'NO / POR CONFIRMAR'}`,
        `¿Le tocó pagar al domiciliario?: ${leTocoPagarLocal ? 'SÍ' : 'NO'}`,
        `¿Recibió el domicilio?: ${recibidoPorDom ? 'SÍ' : 'PENDIENTE'}`
      ].join(' • ')
    : `Pedido directo (sin negocio) • Domicilio recibido: ${recibidoPorDom ? 'SÍ' : 'EN PROCESO'}`;

  const bankLines = [];
  if (domPay) {
    if (domPay.metodo || domPay.entidad) {
      bankLines.push(`${domPay.metodo || 'Cuenta'} ${domPay.entidad ? `(${domPay.entidad})` : ''}`.trim());
    }
    if (domPay.numeroCuenta || domPay.llave || domPay.cuenta) {
      bankLines.push(`Número / Cuenta / Llave: ${domPay.numeroCuenta || domPay.llave || domPay.cuenta}`);
    }
    if (domPay.titular) {
      bankLines.push(`Titular: ${domPay.titular}`);
    }
    if (domPay.notaPago) {
      bankLines.push(`Nota: ${domPay.notaPago}`);
    }
  }

  return {
    hasRestaurant,
    pagadoEnRestaurante,
    leTocoPagarLocal,
    recibidoPorDom,
    destinatarioCobro,
    resumenCobro,
    estadoControlLocal,
    bankLines,
    brandFallbackPhone: empresa?.whatsappCentral || empresa?.telefono || ''
  };
}

/**
 * Construye la Cuenta de Cobro / Factura con marca blanca de la Empresa
 * y control de cobro para Domiciliario, Restaurante/Negocio, Gerente y Cliente.
 */
export function buildInvoiceHTML(order, empresa = {}, viewerRole = 'empresa') {
  const brandName = empresa?.nombreComercial || 'Agencia de Domicilios';
  const brandColor = empresa?.colorPrimario || '#0F172A';
  const brandCode = empresa?.codigoCorto || '';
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
  const deliveredAt = order?.entregadoEn ? formatDateTime(order.entregadoEn) : null;
  const items = Array.isArray(order?.items) ? order.items : [];

  const subtotalProductos = Number(order?.subtotalProductos || 0);
  const productosPagadosDom = Number(order?.valorProductosPagadosPorDomiciliario || 0);
  const totalProductos = Math.max(subtotalProductos, productosPagadosDom);
  const valorEnvio = Number(order?.valorEnvio || 0);
  const totalPagar = Number(order?.totalPagar ?? (totalProductos + valorEnvio));

  const origenTexto = order?.origen?.textoNormalizado || order?.restauranteNombre || 'Origen en Villavicencio';
  const destinoTexto = order?.destino?.textoNormalizado || 'Destino en Villavicencio';
  const distanciaTexto = viewerRole !== 'cliente' && order?.distanciaKm
    ? ` • ${Number(order.distanciaKm).toFixed(2)} km`
    : '';

  const estadoOrden = String(order?.estado || 'confirmado').replace(/_/g, ' ').toUpperCase();
  const cobroInfo = resolvePaymentAccount(order, empresa);
  const extrasList = getExtrasSummaryList(order?.extrasSeleccionados);
  const vistoLabel = order?.vistoPorDomiciliario ? 'CONFIRMADO (VISTO)' : 'PENDIENTE DE LECTURA';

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
        <div class="flex items-center justify-between text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">
          <span>Concepto / Diligencia</span>
          <span class="font-mono text-slate-400">REF: ${escapeHtml(orderNum)}</span>
        </div>
        <p class="text-xs text-slate-800 font-medium">${escapeHtml(order?.nota || serviceLabel)}</p>
      </div>
    `;

  let participantsHtml = '';
  if (viewerRole === 'empresa' || viewerRole === 'superadmin') {
    participantsHtml = `
      <div class="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 rounded-xl p-2.5 border border-slate-200">
        <div>
          <span class="text-slate-400 block">Cliente</span>
          <strong class="text-slate-800">${escapeHtml(order?.cliente?.nombre || 'Cliente')}</strong>
        </div>
        <div>
          <span class="text-slate-400 block">Domiciliario Asignado</span>
          <strong class="text-slate-800">${escapeHtml(order?.domiciliarioNombre || 'Por asignar')}</strong>
        </div>
      </div>
    `;
  } else if (viewerRole === 'cliente') {
    participantsHtml = `
      <div class="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 rounded-xl p-2.5 border border-slate-200">
        <div>
          <span class="text-slate-400 block">A Quién Pagar</span>
          <strong class="text-slate-800">${escapeHtml(cobroInfo.destinatarioCobro)}</strong>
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
          <span class="text-slate-400 block">Tu Porcentaje Asignado</span>
          <strong class="text-slate-800">${pct > 0 ? `${pct}% del servicio` : 'Tarifa operativa'}</strong>
        </div>
        <div>
          <span class="text-slate-400 block">Tu Ganancia del Envío</span>
          <strong class="text-emerald-700 font-mono">${formatCOP(ganancia)}</strong>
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
            <div class="flex flex-wrap items-center gap-1.5">
              <h2 class="text-lg font-extrabold text-slate-900 leading-tight">${escapeHtml(brandName)}</h2>
              ${brandCode ? `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px] font-bold">${escapeHtml(brandCode)}</span>` : ''}
            </div>
            ${brandNit ? `<p class="text-[11px] font-semibold text-slate-500">${brandNit}</p>` : ''}
            <p class="text-[11px] text-slate-500">${escapeHtml(brandAddress)}</p>
            ${brandPhone ? `<p class="text-[11px] font-bold text-slate-700">WhatsApp: ${escapeHtml(brandPhone)}</p>` : ''}
          </div>
        </div>
        <div class="text-right shrink-0">
          <span class="inline-block px-2.5 py-1 rounded-lg text-[10px] font-extrabold uppercase text-white" style="background-color: ${brandColor}">CUENTA DE COBRO</span>
          <p class="font-mono font-extrabold text-sm text-slate-900 mt-1">#${escapeHtml(orderNum)}</p>
          <p class="text-[10px] text-slate-500 mt-0.5">Emitido: ${escapeHtml(createdAt)}</p>
          ${deliveredAt ? `<p class="text-[10px] text-emerald-700 font-semibold">Entregado: ${escapeHtml(deliveredAt)}</p>` : ''}
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span class="px-2.5 py-1 rounded-lg bg-slate-100 font-bold text-slate-800">${escapeHtml(serviceLabel)}</span>
        <div class="flex items-center gap-1.5">
          ${viewerRole !== 'cliente' ? `<span class="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 font-bold text-[10px]">Domicilio: ${escapeHtml(vistoLabel)}</span>` : ''}
          <span class="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 font-extrabold text-[11px]">${escapeHtml(estadoOrden)}</span>
        </div>
      </div>

      <div class="bg-slate-50 rounded-xl p-3 border border-slate-200 space-y-2 text-xs">
        <div>
          <span class="text-[10px] font-bold uppercase text-slate-400 block">Punto A (Origen${cobroInfo.hasRestaurant ? ' • Negocio/Restaurante' : ' • Directo'})</span>
          <p class="font-bold text-slate-900">${escapeHtml(origenTexto)}</p>
        </div>
        <div class="border-t border-slate-200 pt-2">
          <span class="text-[10px] font-bold uppercase text-slate-400 block">Punto B (Destino)${escapeHtml(distanciaTexto)}</span>
          <p class="font-bold text-slate-900">${escapeHtml(destinoTexto)}</p>
        </div>
      </div>

      <div class="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-1.5 text-xs">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-extrabold uppercase tracking-wider text-amber-800">Control de Cobro & Pago</span>
          <span class="font-extrabold text-amber-950">${escapeHtml(cobroInfo.destinatarioCobro)}</span>
        </div>
        <p class="text-amber-900 font-semibold">${escapeHtml(cobroInfo.resumenCobro)}</p>
        <p class="text-[11px] text-amber-800 font-bold">${escapeHtml(cobroInfo.estadoControlLocal)}</p>
        ${cobroInfo.bankLines.length > 0 ? `
          <div class="pt-1.5 mt-1.5 border-t border-amber-200/80 text-[11px] text-slate-800 space-y-0.5">
            <p class="font-extrabold uppercase text-[10px] text-slate-500">Datos de Pago del Domiciliario</p>
            ${cobroInfo.bankLines.map((ln) => `<p class="font-semibold">${escapeHtml(ln)}</p>`).join('')}
          </div>
        ` : ''}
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

      <div class="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1.5 text-xs">
        <p class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">Liquidación de Cuenta de Cobro</p>
        <div class="flex items-center justify-between text-slate-600">
          <span>Valor del Servicio / Envío</span>
          <span class="font-mono font-bold text-slate-900">${formatCOP(valorEnvio)}</span>
        </div>
        ${totalProductos > 0 ? `
          <div class="flex items-center justify-between text-slate-700">
            <span>${productosPagadosDom > 0 ? 'Valor Pagado por Domiciliario / Productos' : 'Subtotal Productos'}</span>
            <span class="font-mono font-bold text-slate-900">${formatCOP(totalProductos)}</span>
          </div>
        ` : ''}
        <div class="flex items-center justify-between text-base font-extrabold text-slate-900 pt-2 border-t border-slate-200">
          <span>Total Cuenta de Cobro</span>
          <span class="font-mono" style="color: ${brandColor}">${formatCOP(totalPagar)}</span>
        </div>
        <div class="flex items-center justify-between text-[11px] text-slate-500 pt-1">
          <span>Destinatario del Cobro</span>
          <span class="font-bold text-slate-700">${escapeHtml(cobroInfo.destinatarioCobro)}</span>
        </div>
      </div>

      <div class="pt-3 border-t border-slate-100 text-center space-y-2">
        <p class="text-[11px] text-slate-400">Documento generado por ${escapeHtml(brandName)} &bull; Villavicencio, Meta</p>
        <div class="print:hidden flex flex-wrap justify-center gap-2 pt-1">
          <button id="inv-btn-print" type="button" onclick="window.print()" class="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold transition">
            Imprimir / PDF
          </button>
          <button id="inv-btn-share-wa" type="button" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold transition">
            Compartir Cuenta por WhatsApp
          </button>
        </div>
      </div>
    </div>
  `;
}

/**
 * Abre el modal global de cuenta de cobro / factura (#modal-factura) con la marca blanca de la empresa
 */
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
      const prodVal = Math.max(Number(order?.subtotalProductos || 0), Number(order?.valorProductosPagadosPorDomiciliario || 0));
      const envVal = Number(order?.valorEnvio || 0);
      const total = formatCOP(order?.totalPagar ?? (prodVal + envVal));
      const cobroInfo = resolvePaymentAccount(order, empresaData);
      const lines = [
        `*${brandName}* - Cuenta de Cobro #${orderNum}`,
        `Servicio: ${SERVICE_LABELS[order?.tipoServicio] || 'Mensajería Express'}`,
        `Origen: ${order?.origen?.textoNormalizado || order?.restauranteNombre || ''}`,
        `Destino: ${order?.destino?.textoNormalizado || ''}`,
        `Cobro a: ${cobroInfo.destinatarioCobro}`,
        `Envío: ${formatCOP(envVal)}`,
        prodVal > 0 ? `Productos / Pagado en local: ${formatCOP(prodVal)}` : '',
        `Total a pagar: ${total}`,
        cobroInfo.bankLines.length > 0 ? `Datos de pago: ${cobroInfo.bankLines.join(' | ')}` : '',
        `Estado: ${String(order?.estado || '').replace(/_/g, ' ').toUpperCase()}`
      ].filter(Boolean);
      window.open(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`, '_blank');
    });
  }
}
