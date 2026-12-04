import {
  db,
  doc,
  getDoc,
  setDoc,
  addDoc,
  collection,
  serverTimestamp,
  uploadFileToStorage,
  formatCOP
} from './firebase-config.js';

export const BANK_OPTIONS = [
  { id: 'nequi', label: 'Nequi', icon: '💜', color: '#7C3AED' },
  { id: 'daviplata', label: 'Daviplata', icon: '❤️', color: '#DC2626' },
  { id: 'bancolombia', label: 'Bancolombia', icon: '💛', color: '#CA8A04' },
  { id: 'bre_b', label: 'Llave Bre-B', icon: '⚡', color: '#0284C7' },
  { id: 'banco_bogota', label: 'Banco de Bogotá', icon: '🏦', color: '#1D4ED8' },
  { id: 'davivienda', label: 'Davivienda', icon: '🏛️', color: '#B91C1C' },
  { id: 'efectivo', label: 'Efectivo / Caja', icon: '💵', color: '#059669' }
];

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Obtiene las cuentas bancarias oficiales configuradas por el SuperAdmin para recargas
 */
export async function fetchPlatformPaymentMethods() {
  try {
    const snap = await getDoc(doc(db, 'configuracion_plataforma', 'medios_pago'));
    if (snap.exists() && Array.isArray(snap.data().cuentas)) {
      return snap.data().cuentas;
    }
  } catch (err) {
    console.warn('No se pudieron leer medios de pago globales:', err.message);
  }
  return [];
}

/**
 * Renderiza el gestor de Bancos / Cuentas de Pago propios de la Empresa o Restaurante
 */
export function renderCompanyBankAccountsManager(container, { bancos = [], onChange }) {
  if (!container) return;

  const list = Array.isArray(bancos) ? [...bancos] : [];

  const draw = () => {
    container.innerHTML = `
      <div class="border border-slate-200 rounded-2xl p-4 bg-slate-50 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-extrabold text-slate-900">Bancos y Medios de Pago</h3>
            <p class="text-xs text-slate-500">Cuentas donde tus clientes transfieren directamente.</p>
          </div>
          <button id="cp-btn-add-bank" type="button" class="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold">+ Agregar Banco / Cuenta</button>
        </div>

        <div id="cp-bank-form-wrap" class="hidden bg-white border border-slate-200 rounded-xl p-3.5 space-y-3 text-xs">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label class="block font-bold text-slate-600 mb-1">Banco o Billetera</label>
              <select id="cp-bank-entidad" class="w-full px-3 py-2 rounded-lg border border-slate-200 font-bold">
                ${BANK_OPTIONS.map((b) => `<option value="${b.label}">${b.icon} ${b.label}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="block font-bold text-slate-600 mb-1">Tipo de Cuenta</label>
              <select id="cp-bank-tipo" class="w-full px-3 py-2 rounded-lg border border-slate-200 font-bold">
                <option value="Billetera Digital">Billetera Digital</option>
                <option value="Cuenta de Ahorros">Cuenta de Ahorros</option>
                <option value="Cuenta Corriente">Cuenta Corriente</option>
                <option value="Llave Bre-B">Llave Bre-B</option>
                <option value="Efectivo">Efectivo contra entrega</option>
              </select>
            </div>
            <div>
              <label class="block font-bold text-slate-600 mb-1">Número de Cuenta / Celular / Llave</label>
              <input id="cp-bank-num" type="text" placeholder="Ej: 300 123 4567 o 123-456789-00" class="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono font-bold" />
            </div>
            <div>
              <label class="block font-bold text-slate-600 mb-1">Titular y CC / NIT</label>
              <input id="cp-bank-titular" type="text" placeholder="Ej: Juan Pérez • CC 1121..." class="w-full px-3 py-2 rounded-lg border border-slate-200" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button id="cp-btn-cancel-bank" type="button" class="px-3 py-1.5 rounded-lg bg-slate-100 font-bold">Cancelar</button>
            <button id="cp-btn-save-bank" type="button" class="px-4 py-1.5 rounded-lg bg-slate-900 text-white font-extrabold">Añadir Cuenta</button>
          </div>
        </div>

        <div class="space-y-2">
          ${list.length === 0 ? '<p class="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-3">Aún no has agregado cuentas bancarias. Haz clic en "+ Agregar Banco / Cuenta".</p>' : list.map((bk, idx) => `
            <div class="p-3 rounded-xl bg-white border border-slate-200 flex items-center justify-between gap-2 text-xs">
              <div>
                <p class="font-extrabold text-slate-900">${escapeHtml(bk.entidad)} <span class="font-normal text-slate-500">(${escapeHtml(bk.tipo)})</span></p>
                <p class="font-mono font-bold text-blue-700">${escapeHtml(bk.numero)}</p>
                ${bk.titular ? `<p class="text-[11px] text-slate-500">Titular: ${escapeHtml(bk.titular)}</p>` : ''}
              </div>
              <button type="button" data-cp-del-bank="${idx}" class="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold">Quitar</button>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    const formWrap = container.querySelector('#cp-bank-form-wrap');
    container.querySelector('#cp-btn-add-bank').addEventListener('click', () => formWrap.classList.toggle('hidden'));
    container.querySelector('#cp-btn-cancel-bank').addEventListener('click', () => formWrap.classList.add('hidden'));

    container.querySelector('#cp-btn-save-bank').addEventListener('click', () => {
      const entidad = container.querySelector('#cp-bank-entidad').value;
      const tipo = container.querySelector('#cp-bank-tipo').value;
      const numero = container.querySelector('#cp-bank-num').value.trim();
      const titular = container.querySelector('#cp-bank-titular').value.trim();
      if (!numero) {
        if (window.showToast) window.showToast('Escribe el número de cuenta, celular o llave.', 'warning');
        return;
      }
      list.push({ id: `bk_${Date.now()}`, entidad, tipo, numero, titular });
      if (typeof onChange === 'function') onChange([...list]);
      draw();
    });

    container.querySelectorAll('[data-cp-del-bank]').forEach((b) => {
      b.addEventListener('click', () => {
        list.splice(Number(b.dataset.cpDelBank), 1);
        if (typeof onChange === 'function') onChange([...list]);
        draw();
      });
    });
  };

  draw();
}

/**
 * Abre el modal informativo de Recarga para la Empresa:
 * - Muestra las cuentas bancarias donde transferir al SuperAdmin/Cajero.
 * - Registra la solicitud de recarga con comprobante en estado 'pendiente'.
 * - NO suma saldo automáticamente; el saldo se incrementa estrictamente cuando el SuperAdmin o Cajero lo aprueban.
 */
export async function openEmpresaRechargeModal({ empresaId, empresaNombre, saldoActual, openModalFn, closeModalFn }) {
  const platformAccounts = await fetchPlatformPaymentMethods();
  let selectedMethod = platformAccounts[0]?.entidad || BANK_OPTIONS[0].label;

  openModalFn(`
    <div class="p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3">
        <div>
          <h3 class="text-base font-extrabold text-slate-900">Recargar Saldo de Plataforma</h3>
          <p class="text-xs text-slate-500">${escapeHtml(empresaNombre)} &bull; Saldo actual: <strong class="font-mono text-slate-900">${formatCOP(saldoActual)}</strong></p>
        </div>
        <button data-close-emp-modal class="text-slate-400 text-xl font-bold">&times;</button>
      </div>

      <div class="bg-blue-50 border border-blue-200 rounded-xl p-3 text-xs text-blue-900">
        <p class="font-bold">Información de recarga:</p>
        <p class="mt-0.5">Realiza tu transferencia a las cuentas oficiales de soporte/caja. Al enviar este formulario, tu comprobante pasará a verificación y el saldo se acreditará inmediatamente en tu panel.</p>
      </div>

      <form id="cp-form-recharge" class="space-y-4 text-xs">
        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1.5">1. Medio de Pago Utilizado</label>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            ${BANK_OPTIONS.slice(0, 4).concat([BANK_OPTIONS[6]]).map((m) => `
              <button type="button" data-cp-method="${m.label}" class="cp-method-btn p-2.5 rounded-xl border-2 text-center font-extrabold transition ${m.label === selectedMethod ? 'border-blue-600 bg-blue-50 text-blue-900' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}">
                <span class="block text-lg">${m.icon}</span>
                <span>${m.label}</span>
              </button>
            `).join('')}
          </div>
        </div>

        <div id="cp-dest-account-box" class="bg-slate-900 text-white rounded-xl p-3.5 space-y-1"></div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">2. Monto Transferido (COP)</label>
            <input id="cp-rec-monto" type="number" min="1000" step="500" required value="20000" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono font-bold text-sm" />
            <div class="flex flex-wrap gap-1.5 mt-1.5">
              ${[10000, 20000, 50000, 100000].map((v) => `
                <button type="button" data-cp-amt="${v}" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 font-mono font-bold text-[11px]">${formatCOP(v)}</button>
              `).join('')}
            </div>
          </div>

          <div>
            <label class="block font-bold uppercase text-slate-500 mb-1">3. Banco / Billetera desde donde pagaste</label>
            <input id="cp-rec-banco-origen" type="text" required placeholder="Ej: Mi Nequi 312..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold" />
          </div>
        </div>

        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1">4. Número de Aprobación / Referencia del Comprobante</label>
          <input id="cp-rec-ref" type="text" required placeholder="Ej: M12345678 o pago entregado en caja" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
        </div>

        <div>
          <label class="block font-bold uppercase text-slate-500 mb-1">5. Adjuntar Comprobante de Pago (Opcional)</label>
          <input id="cp-rec-file" type="file" accept="image/*" class="w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-slate-900 file:text-white file:font-bold" />
        </div>

        <button id="cp-btn-submit-rec" type="submit" class="w-full py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-sm shadow">
          Enviar Comprobante para Acreditación
        </button>
      </form>
    </div>
  `);

  const modalRoot = document.getElementById('emp-modal-card');
  const destBox = modalRoot.querySelector('#cp-dest-account-box');

  const renderDestAccount = () => {
    const match = platformAccounts.find((a) => String(a.entidad).toLowerCase() === selectedMethod.toLowerCase()) || platformAccounts[0];
    if (match) {
      destBox.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <div>
            <p class="text-[10px] uppercase text-emerald-400 font-bold">Cuenta Destino Oficial (${escapeHtml(match.entidad)})</p>
            <p class="font-mono text-sm font-extrabold">${escapeHtml(match.numero)}</p>
            <p class="text-[11px] text-slate-300">${escapeHtml(match.tipo || '')} ${match.titular ? `• ${escapeHtml(match.titular)}` : ''}</p>
          </div>
          <button id="cp-copy-dest" type="button" class="px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-bold">Copiar</button>
        </div>
      `;
      destBox.querySelector('#cp-copy-dest')?.addEventListener('click', async () => {
        await navigator.clipboard.writeText(match.numero);
        if (window.showToast) window.showToast('Número de cuenta copiado.', 'success');
      });
    } else {
      destBox.innerHTML = `
        <p class="text-[10px] uppercase text-amber-300 font-bold">Medio seleccionado: ${escapeHtml(selectedMethod)}</p>
        <p class="text-[11px] text-slate-300">Transfiere a la cuenta oficial de soporte por ${escapeHtml(selectedMethod)} e ingresa el comprobante abajo.</p>
      `;
    }
  };

  renderDestAccount();

  modalRoot.querySelectorAll('[data-cp-method]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedMethod = btn.dataset.cpMethod;
      modalRoot.querySelectorAll('[data-cp-method]').forEach((b) => {
        b.className = b.dataset.cpMethod === selectedMethod
          ? 'cp-method-btn p-2.5 rounded-xl border-2 text-center font-extrabold transition border-blue-600 bg-blue-50 text-blue-900'
          : 'cp-method-btn p-2.5 rounded-xl border-2 text-center font-extrabold transition border-slate-200 bg-white text-slate-700 hover:bg-slate-50';
      });
      renderDestAccount();
    });
  });

  modalRoot.querySelectorAll('[data-cp-amt]').forEach((b) => {
    b.addEventListener('click', () => {
      modalRoot.querySelector('#cp-rec-monto').value = b.dataset.cpAmt;
    });
  });

  modalRoot.querySelector('#cp-form-recharge').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = modalRoot.querySelector('#cp-btn-submit-rec');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Enviando comprobante...';

    try {
      const monto = Math.max(1000, Number(modalRoot.querySelector('#cp-rec-monto').value || 0));
      const bancoOrigen = modalRoot.querySelector('#cp-rec-banco-origen').value.trim();
      const refTexto = modalRoot.querySelector('#cp-rec-ref').value.trim();
      const file = modalRoot.querySelector('#cp-rec-file').files[0];

      let comprobanteUrl = '';
      if (file) {
        comprobanteUrl = await uploadFileToStorage(file, `empresas/${empresaId}/recargas/comp_${Date.now()}`);
      }

      // Se guarda como solicitud PENDIENTE para revisión del SuperAdmin o Cajero
      await addDoc(collection(db, 'empresas', empresaId, 'solicitudes_recarga'), {
        empresaId,
        empresaNombre,
        medioPago: selectedMethod,
        bancoOrigen,
        monto,
        referencia: refTexto,
        comprobanteUrl,
        estado: 'pendiente',
        creadoEn: serverTimestamp()
      });

      closeModalFn();
      if (window.showToast) {
        window.showToast(`Solicitud de recarga por ${formatCOP(monto)} enviada. Tu saldo se actualizará una vez sea verificado el pago.`, 'info');
      }
    } catch (err) {
      if (window.showToast) window.showToast(err.message || 'Error enviando solicitud.', 'error');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Enviar Comprobante para Acreditación';
    }
  });
}

/**
 * Guarda las cuentas bancarias globales de la Plataforma (usado desde SuperAdmin)
 */
export async function savePlatformPaymentMethods(cuentas = []) {
  await setDoc(doc(db, 'configuracion_plataforma', 'medios_pago'), {
    cuentas,
    actualizadoEn: serverTimestamp()
  }, { merge: true });
}
