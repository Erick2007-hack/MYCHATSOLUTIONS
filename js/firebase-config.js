import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInAnonymously,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  increment,
  arrayUnion,
  runTransaction
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import {
  getStorage,
  ref as storageRef,
  uploadBytes,
  getDownloadURL
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js';
import { getAnalytics } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-analytics.js';
import {
  getMessaging,
  getToken,
  onMessage,
  isSupported as isMessagingSupported
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging.js';

export const firebaseConfig = {
  apiKey: "AIzaSyBLYkptDxJp4tVb1XF_cYVvrWlYfdTCKq0",
  authDomain: "ernusolutions.firebaseapp.com",
  projectId: "ernusolutions",
  storageBucket: "ernusolutions.firebasestorage.app",
  messagingSenderId: "210567734443",
  appId: "1:210567734443:web:a61806307bde73250443ee",
  measurementId: "G-5G48V95PSC"
};

export const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const storage = getStorage(app);

let analyticsInstance = null;
try {
  analyticsInstance = getAnalytics(app);
} catch (err) {
  console.warn('Analytics omitido en entorno actual:', err);
}
export const analytics = analyticsInstance;

export {
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  increment,
  arrayUnion,
  runTransaction,
  storageRef,
  uploadBytes,
  getDownloadURL
};

export function formatCOP(value) {
  const num = Math.round(Number(value) || 0);
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0
  }).format(num);
}

export function slugify(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

export async function createSecondaryAuthUser(email, password) {
  const secondaryAppName = 'SecondaryProvisioningApp';
  const existing = getApps().find((a) => a.name === secondaryAppName);
  const secondaryApp = existing || initializeApp(firebaseConfig, secondaryAppName);
  const secondaryAuth = getAuth(secondaryApp);

  const cred = await createUserWithEmailAndPassword(secondaryAuth, email, password);
  const createdUid = cred.user.uid;
  await signOut(secondaryAuth);
  return createdUid;
}

export async function uploadFileToStorage(file, path) {
  const ref = storageRef(storage, path);
  await uploadBytes(ref, file);
  return await getDownloadURL(ref);
}

/**
 * Permite que cada empresa suba su propio logo/ícono a Firebase Storage
 * y guarde su URL en Firestore (empresas/{empresaId} y agencias_publicas/{slug}).
 */
export async function uploadCompanyLogo(empresaId, file, agencySlug = null) {
  if (!empresaId) throw new Error('Falta el identificador de la empresa.');
  if (!file || !(file instanceof File)) throw new Error('Selecciona un archivo de imagen válido.');
  if (!file.type || !file.type.startsWith('image/')) {
    throw new Error('El archivo debe ser una imagen (PNG, JPG o WEBP).');
  }

  const maxBytes = 2 * 1024 * 1024;
  if (file.size > maxBytes) {
    throw new Error('La imagen supera el límite de 2 MB.');
  }

  const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
  const storagePath = `empresas/${empresaId}/branding/logo.${ext}`;
  const logoUrl = await uploadFileToStorage(file, storagePath);

  await setDoc(
    doc(db, 'empresas', empresaId),
    {
      logoUrl,
      iconoUrl: logoUrl,
      actualizadoEn: serverTimestamp()
    },
    { merge: true }
  );

  let targetSlug = agencySlug ? slugify(agencySlug) : '';
  if (!targetSlug) {
    const qAg = query(collection(db, 'agencias_publicas'), where('empresaId', '==', empresaId), limit(1));
    const snapAg = await getDocs(qAg);
    if (!snapAg.empty) {
      targetSlug = snapAg.docs[0].id;
    }
  }

  if (targetSlug) {
    await setDoc(
      doc(db, 'agencias_publicas', targetSlug),
      {
        logoUrl,
        iconoUrl: logoUrl,
        actualizadoEn: serverTimestamp()
      },
      { merge: true }
    );
  }

  return logoUrl;
}

/**
 * Aplica dinámicamente el manifiesto PWA, color de tema y título de la empresa activa.
 */
export function applyCompanyManifest(agency = {}) {
  if (typeof document === 'undefined') return;

  const companyName = String(agency.nombreComercial || agency.nombre || 'Plataforma de Domicilios y Mensajería').trim();
  const shortSource = String(agency.codigoCorto || companyName || 'Domicilios').trim();
  const shortName = shortSource.slice(0, 12);
  const themeColor = agency.colorPrimario || '#0F172A';
  const logoUrl = agency.logoUrl || agency.iconoUrl || '';

  document.title = companyName;

  let themeMeta = document.querySelector('meta[name="theme-color"]');
  if (!themeMeta) {
    themeMeta = document.createElement('meta');
    themeMeta.name = 'theme-color';
    document.head.appendChild(themeMeta);
  }
  themeMeta.content = themeColor;

  if (logoUrl) {
    let iconLink = document.querySelector('link[rel="icon"]');
    if (!iconLink) {
      iconLink = document.createElement('link');
      iconLink.rel = 'icon';
      document.head.appendChild(iconLink);
    }
    iconLink.href = logoUrl;
  }

  const icons = logoUrl
    ? [
        { src: logoUrl, sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
        { src: logoUrl, sizes: '512x512', type: 'image/png', purpose: 'any maskable' }
      ]
    : [];

  const manifestObj = {
    name: companyName,
    short_name: shortName,
    description: `Servicios de domicilios y mensajería con ${companyName}.`,
    start_url: './index.html',
    scope: './',
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: '#090D16',
    theme_color: themeColor,
    lang: 'es-CO',
    categories: ['business', 'food', 'navigation'],
    icons
  };

  const blob = new Blob([JSON.stringify(manifestObj)], { type: 'application/manifest+json' });
  const blobUrl = URL.createObjectURL(blob);

  let manifestLink = document.querySelector('link[rel="manifest"]');
  if (!manifestLink) {
    manifestLink = document.createElement('link');
    manifestLink.rel = 'manifest';
    document.head.appendChild(manifestLink);
  }
  manifestLink.href = blobUrl;
}

export async function resolvePublicAgency(codeOrSlug) {
  if (!codeOrSlug) return null;
  const clean = String(codeOrSlug).trim();
  const asSlug = slugify(clean);
  const asUpper = clean.toUpperCase();

  const directSnap = await getDoc(doc(db, 'agencias_publicas', asSlug));
  if (directSnap.exists()) return { id: directSnap.id, ...directSnap.data() };

  const qCode = query(collection(db, 'agencias_publicas'), where('codigoCorto', '==', asUpper), limit(1));
  const codeSnap = await getDocs(qCode);
  if (!codeSnap.empty) {
    const first = codeSnap.docs[0];
    return { id: first.id, ...first.data() };
  }

  const qSlug = query(collection(db, 'agencias_publicas'), where('slug', '==', asSlug), limit(1));
  const slugSnap = await getDocs(qSlug);
  if (!slugSnap.empty) {
    const first = slugSnap.docs[0];
    return { id: first.id, ...first.data() };
  }

  return null;
}

export async function enterAsClientByPhone(rawPhone, agencyCodeOrSlug) {
  const phone = String(rawPhone || '').replace(/\D/g, '');
  if (phone.length < 10) throw new Error('Ingresa un número celular válido de 10 dígitos.');

  const agency = await resolvePublicAgency(agencyCodeOrSlug);
  if (!agency) throw new Error('No se encontró la agencia indicada. Verifica el enlace o código.');
  if (agency.activa === false) throw new Error('Cuenta temporalmente inactiva. Contacte a soporte técnico.');

  applyCompanyManifest(agency);

  if (auth.currentUser && !auth.currentUser.isAnonymous) {
    await signOut(auth);
  }

  let currentUser = auth.currentUser;
  if (!currentUser) {
    const cred = await signInAnonymously(auth);
    currentUser = cred.user;
  }

  const clientRef = doc(db, 'empresas', agency.empresaId, 'clientes', phone);
  let clientProfile = {
    telefono: phone,
    nombre: '',
    uidAnonimo: currentUser.uid,
    historialRecorridos: [],
    actualizadoEn: new Date().toISOString()
  };

  try {
    const snap = await getDoc(clientRef);
    if (snap.exists()) {
      clientProfile = { ...clientProfile, ...snap.data(), uidAnonimo: currentUser.uid };
    }
    await setDoc(clientRef, {
      telefono: phone,
      uidAnonimo: currentUser.uid,
      actualizadoEn: serverTimestamp()
    }, { merge: true });
  } catch (err) {
    console.warn('Perfil de cliente inicializado en sesión local:', err.message);
  }

  localStorage.setItem('client_session_phone', phone);
  localStorage.setItem('client_session_empresa', agency.empresaId);
  localStorage.setItem('last_agency_code', agency.slug || agency.id || '');

  return {
    user: currentUser,
    rol: 'cliente',
    telefono: phone,
    empresaId: agency.empresaId,
    agency,
    clientProfile
  };
}

export async function loginOperationalUser(email, password) {
  const cred = await signInWithEmailAndPassword(auth, email, password);
  const uid = cred.user.uid;

  try {
    const staffSnap = await getDoc(doc(db, 'plataforma_staff', uid));
    if (staffSnap.exists()) {
      const staff = staffSnap.data();
      if (staff.activo === false) {
        await signOut(auth);
        return { suspended: true };
      }
      return { user: cred.user, profile: { ...staff, uid }, rol: staff.rol, empresaId: null, suspended: false };
    }
  } catch {}

  const userSnap = await getDoc(doc(db, 'usuarios', uid));
  if (!userSnap.exists()) {
    await signOut(auth);
    throw new Error('Tu usuario no tiene un perfil operativo asignado.');
  }

  const profile = { ...userSnap.data(), uid };
  if (profile.activo === false) return { suspended: true, user: cred.user, profile };

  let empresaData = null;
  if (profile.empresaId) {
    const empSnap = await getDoc(doc(db, 'empresas', profile.empresaId));
    if (empSnap.exists()) {
      empresaData = { id: empSnap.id, ...empSnap.data() };
      applyCompanyManifest(empresaData);
      if (empresaData.estado === 'suspendida') {
        return { suspended: true, user: cred.user, profile, empresaData };
      }
    }
  }

  return {
    user: cred.user,
    profile,
    rol: profile.rol,
    empresaId: profile.empresaId || null,
    empresaData,
    suspended: false
  };
}

export async function restoreActiveSession(urlAgencySlug = null) {
  const user = await new Promise((resolve) => {
    const unsub = onAuthStateChanged(auth, (u) => {
      unsub();
      resolve(u);
    });
  });

  if (!user) return null;

  if (user.isAnonymous) {
    const phone = localStorage.getItem('client_session_phone');
    const savedAgency = urlAgencySlug || localStorage.getItem('last_agency_code');
    if (!phone || !savedAgency) return null;
    try {
      return await enterAsClientByPhone(phone, savedAgency);
    } catch {
      return null;
    }
  }

  try {
    const staffSnap = await getDoc(doc(db, 'plataforma_staff', user.uid));
    if (staffSnap.exists()) {
      const staff = staffSnap.data();
      if (staff.activo === false) return { suspended: true };
      return { user, profile: { ...staff, uid: user.uid }, rol: staff.rol, empresaId: null, suspended: false };
    }
  } catch {}

  try {
    const userSnap = await getDoc(doc(db, 'usuarios', user.uid));
    if (!userSnap.exists()) return null;
    const profile = { ...userSnap.data(), uid: user.uid };
    if (profile.activo === false) return { suspended: true };

    let empresaData = null;
    if (profile.empresaId) {
      const empSnap = await getDoc(doc(db, 'empresas', profile.empresaId));
      if (empSnap.exists()) {
        empresaData = { id: empSnap.id, ...empSnap.data() };
        applyCompanyManifest(empresaData);
        if (empresaData.estado === 'suspendida') return { suspended: true };
      }
    }

    return {
      user,
      profile,
      rol: profile.rol,
      empresaId: profile.empresaId || null,
      empresaData,
      suspended: false
    };
  } catch {
    return null;
  }
}

export async function logoutCurrentUser() {
  localStorage.removeItem('client_session_phone');
  localStorage.removeItem('client_session_empresa');
  await signOut(auth);
}

/**
 * Desbloquea de forma sincrónica AudioContext y vibración durante el gesto táctil/clic del usuario.
 */
export function unlockMediaGesture() {
  const diag = { audioUnlocked: false, vibrateTriggered: false };
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      if (!window.__appAudioCtx) {
        window.__appAudioCtx = new AudioCtx();
      }
      if (window.__appAudioCtx.state === 'suspended') {
        window.__appAudioCtx.resume();
      }
      diag.audioUnlocked = true;
    }
  } catch (_) {}

  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(35);
      diag.vibrateTriggered = true;
    }
  } catch (_) {}

  return diag;
}

/**
 * Pide permisos directamente en el clic del usuario (sin await previo),
 * registra ./firebase-messaging-sw.js con ruta relativa para GitHub Pages
 * y devuelve el diagnóstico real.
 */
export function registerDeviceFCMToken(uid, vapidKey = null, swPath = './firebase-messaging-sw.js') {
  const gestureDiag = unlockMediaGesture();
  const result = {
    ok: false,
    permission: 'unsupported',
    swRegistered: false,
    swScope: null,
    fcmSupported: false,
    tokenSaved: false,
    token: null,
    registration: null,
    gesture: gestureDiag,
    steps: {
      notificationApi: false,
      secureContext: false,
      permissionPrompt: 'not-run',
      serviceWorker: 'not-run',
      messaging: 'not-run'
    },
    reason: '',
    error: null
  };

  if (typeof window === 'undefined' || !('Notification' in window)) {
    result.steps.notificationApi = false;
    result.reason = 'Este navegador no soporta Notification API.';
    return Promise.resolve(result);
  }
  result.steps.notificationApi = true;

  const isSecure = Boolean(window.isSecureContext) || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  result.steps.secureContext = isSecure;
  if (!isSecure) {
    result.permission = Notification.permission;
    result.reason = 'Contexto no seguro: las notificaciones requieren HTTPS.';
    return Promise.resolve(result);
  }

  if (Notification.permission === 'denied') {
    result.permission = 'denied';
    result.steps.permissionPrompt = 'already-denied';
    result.reason = 'Permiso bloqueado en el navegador. Actívalo desde la configuración del sitio.';
    return Promise.resolve(result);
  }

  const permissionPromise = Notification.permission === 'granted'
    ? Promise.resolve('granted')
    : Notification.requestPermission();

  return permissionPromise
    .then(async (permission) => {
      result.permission = permission;
      result.steps.permissionPrompt = permission;

      if (permission !== 'granted') {
        result.reason = permission === 'denied'
          ? 'El usuario denegó el permiso de notificaciones.'
          : 'El permiso no fue concedido (quedó pendiente o cerrado).';
        return result;
      }

      if ('serviceWorker' in navigator) {
        try {
          const existingReg = await navigator.serviceWorker.getRegistration(swPath);
          const reg = existingReg || await navigator.serviceWorker.register(swPath, { scope: './' });
          result.registration = reg;
          result.swRegistered = Boolean(reg);
          result.swScope = reg?.scope || null;
          result.steps.serviceWorker = 'registered';
        } catch (swErr) {
          result.steps.serviceWorker = 'error';
          result.error = swErr?.message || String(swErr);
          result.reason = `Permiso concedido, pero falló el registro de ${swPath} (${result.error}).`;
          return result;
        }
      } else {
        result.steps.serviceWorker = 'unsupported';
        result.reason = 'Permiso concedido, pero este navegador no soporta Service Workers.';
        return result;
      }

      try {
        const supported = await isMessagingSupported();
        result.fcmSupported = Boolean(supported);
        if (!supported) {
          result.steps.messaging = 'unsupported';
          result.ok = true;
          result.reason = `Service Worker activo (${result.swScope}), sin soporte FCM push en este entorno.`;
          return result;
        }

        result.steps.messaging = 'ready';
        const messaging = getMessaging(app);
        const tokenOptions = { serviceWorkerRegistration: result.registration };
        if (vapidKey) tokenOptions.vapidKey = vapidKey;

        try {
          const token = await getToken(messaging, tokenOptions);
          if (token) {
            result.token = token;
            if (uid) {
              await updateDoc(doc(db, 'usuarios', uid), { fcmTokens: arrayUnion(token) }).catch(() => {});
              result.tokenSaved = true;
            }
          }
        } catch (tokenErr) {
          result.steps.messaging = 'token-error';
          result.error = tokenErr?.message || String(tokenErr);
        }

        if (!window.__firebaseForegroundBound) {
          window.__firebaseForegroundBound = true;
          onMessage(messaging, (payload) => {
            const title = payload.notification?.title || payload.data?.title || 'Nuevo Servicio';
            const body = payload.notification?.body || payload.data?.body || '';
            const icon = payload.data?.icon || payload.notification?.icon || '';
            if (window.AudioAlertManager) window.AudioAlertManager.playChime();
            if (window.showToast) window.showToast(`${title}: ${body}`, 'info');
            if (icon && Notification.permission === 'granted' && result.registration) {
              result.registration.showNotification(title, { body, icon, badge: icon, tag: payload.data?.tag || 'fg-alert' }).catch(() => {});
            }
          });
        }

        result.ok = true;
        result.reason = result.token
          ? `Alertas y token FCM activos (${result.swScope}).`
          : `Alertas y Service Worker activos (${result.swScope})${result.error ? ` — Nota token: ${result.error}` : ''}.`;
        return result;
      } catch (msgErr) {
        result.steps.messaging = 'error';
        result.error = msgErr?.message || String(msgErr);
        result.ok = result.swRegistered;
        result.reason = `Service Worker activo (${result.swScope}), pero falló Messaging: ${result.error}.`;
        return result;
      }
    })
    .catch((err) => {
      result.permission = Notification.permission;
      result.steps.permissionPrompt = 'error';
      result.error = err?.message || String(err);
      result.reason = `No se pudo solicitar el permiso: ${result.error}.`;
      return result;
    });
}
