import { db, doc, updateDoc, onSnapshot, arrayUnion } from './firebase-config.js';

function escapeHtml(txt) {
  return String(txt || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function mountOrderChatBox(container, options = {}) {
  if (!container) return () => {};

  const {
    empresaId,
    orderId,
    senderRole = 'empresa',
    senderLabel = 'Gerencia'
  } = options;

  if (!empresaId || !orderId) {
    container.innerHTML = '<p class="text-xs text-slate-400 p-3">Chat no disponible.</p>';
    return () => {};
  }

  const chatId = `chat-box-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

  container.innerHTML = `
    <div class="border border-slate-200 rounded-2xl overflow-hidden bg-white flex flex-col h-72">
      <div class="px-3.5 py-2.5 bg-slate-900 text-white text-xs font-extrabold flex items-center justify-between">
        <span>Chat del Pedido</span>
        <span class="text-[10px] text-slate-300 font-normal">${escapeHtml(senderLabel)}</span>
      </div>
      <div id="${chatId}-msgs" class="flex-1 p-3 space-y-2 overflow-y-auto bg-slate-50 text-xs">
        <p class="text-slate-400 text-center py-6">Cargando mensajes...</p>
      </div>
      <form id="${chatId}-form" class="p-2 border-t border-slate-200 bg-white flex gap-1.5">
        <input id="${chatId}-input" type="text" required placeholder="Escribir mensaje..." class="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-xs focus:outline-none focus:border-blue-500" />
        <button type="submit" class="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold">Enviar</button>
      </form>
    </div>
  `;

  const msgsEl = container.querySelector(`#${chatId}-msgs`);
  const formEl = container.querySelector(`#${chatId}-form`);
  const inputEl = container.querySelector(`#${chatId}-input`);

  const orderRef = doc(db, 'empresas', empresaId, 'pedidos', orderId);

  const unsub = onSnapshot(orderRef, (snap) => {
    if (!snap.exists()) return;
    const data = snap.data();
    const mensajes = Array.isArray(data.chatMensajes) ? data.chatMensajes : [];

    if (mensajes.length === 0) {
      msgsEl.innerHTML = '<p class="text-slate-400 text-center py-6">Sin mensajes aún. Escribe el primero.</p>';
      return;
    }

    msgsEl.innerHTML = mensajes.map((m) => {
      const isMine = m.senderRole === senderRole;
      const hora = m.fechaIso ? new Date(m.fechaIso).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' }) : '';
      return `
        <div class="flex flex-col ${isMine ? 'items-end' : 'items-start'}">
          <div class="max-w-[85%] px-3 py-2 rounded-xl ${isMine ? 'bg-blue-600 text-white' : 'bg-white border border-slate-200 text-slate-800'}">
            <p class="text-[10px] font-bold opacity-75 mb-0.5">${escapeHtml(m.senderLabel || m.senderRole)} &bull; ${hora}</p>
            <p class="leading-snug">${escapeHtml(m.texto)}</p>
          </div>
        </div>
      `;
    }).join('');
    msgsEl.scrollTop = msgsEl.scrollHeight;
  });

  formEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    const texto = inputEl.value.trim();
    if (!texto) return;
    inputEl.value = '';
    try {
      await updateDoc(orderRef, {
        chatMensajes: arrayUnion({
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          senderRole,
          senderLabel,
          texto,
          fechaIso: new Date().toISOString()
        })
      });
    } catch (err) {
      if (window.showToast) window.showToast('No se pudo enviar el mensaje.', 'error');
    }
  });

  return () => unsub();
}