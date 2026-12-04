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
import { getMessaging, getToken, onMessage, isSupported as isMessagingSupported } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging.js';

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

export function applyCompanyManifest(empresa) {
  if (!empresa) return;
  if (empresa.nombreComercial) {
    document.title = `${empresa.nombreComercial} | Operación y Domicilios`;
  }
  const color = empresa.colorPrimario || '#0F172A';
  document.documentElement.style.setProperty('--brand-primary', color);
  document.documentElement.style.setProperty('--brand-primary-dark', color);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', color);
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
  localStorage.setItem('last_agency_code', agency.slug);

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

export async function registerDeviceFCMToken(uid, vapidKey = null, swPath = './firebase-messaging-sw.js') {
  const result = { ok: false, permission: 'unsupported', token: null, registration: null, reason: '' };

  if (!('Notification' in window)) {
    result.reason = 'Este navegador no soporta notificaciones web.';
    return result;
  }

  try {
    const permission = Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
    result.permission = permission;

    if (permission !== 'granted') {
      result.reason = permission === 'denied'
        ? 'Permiso bloqueado en el navegador. Actívalo en el candado junto a la URL.'
        : 'Permiso de notificaciones no aceptado.';
      return result;
    }

    let registration = null;
    if ('serviceWorker' in navigator) {
      registration = (await navigator.serviceWorker.getRegistration(swPath))
        || (await navigator.serviceWorker.register(swPath, { scope: './' }))
        || (await navigator.serviceWorker.getRegistration('./'));
      result.registration = registration;
    }

    const supported = await isMessagingSupported();
    if (!supported) {
      result.ok = true;
      result.reason = 'Notificaciones locales activadas.';
      return result;
    }

    const messaging = getMessaging(app);
    const tokenOptions = {};
    if (registration) tokenOptions.serviceWorkerRegistration = registration;
    if (vapidKey) tokenOptions.vapidKey = vapidKey;

    try {
      const token = await getToken(messaging, tokenOptions);
      if (token) {
        result.token = token;
        if (uid) {
          await updateDoc(doc(db, 'usuarios', uid), { fcmTokens: arrayUnion(token) }).catch(() => {});
        }
      }
    } catch (tokenErr) {
      console.warn('Token FCM pendiente de VAPID:', tokenErr.message);
    }

    onMessage(messaging, (payload) => {
      const title = payload.notification?.title || 'Nuevo Servicio';
      const body = payload.notification?.body || '';
      if (window.AudioAlertManager) window.AudioAlertManager.playChime();
      if (window.showToast) window.showToast(`${title}: ${body}`, 'info');
    });

    result.ok = true;
    result.reason = 'Alertas y notificaciones activadas correctamente.';
    return result;
  } catch (err) {
    result.reason = err.message || 'No se pudo activar el servicio de alertas.';
    return result;
  }
}