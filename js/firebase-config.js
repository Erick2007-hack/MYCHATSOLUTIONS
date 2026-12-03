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

// Re-exportar utilidades de Firestore para los módulos de paneles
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

/**
 * Formateador de moneda COP
 */
export function formatCOP(value) {
  const num = Math.round(Number(value) || 0);
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0
  }).format(num);
}

/**
 * Normalizador de texto para slugs, búsquedas y códigos cortos
 */
export function slugify(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

/**
 * Crea un usuario en Firebase Auth usando una app secundaria para no cerrar la sesión del SuperAdmin o Gerente
 */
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

/**
 * Sube un archivo (logo de empresa, foto de plato, etc.) a Firebase Storage
 */
export async function uploadFileToStorage(file, path) {
  const ref = storageRef(storage, path);
  await uploadBytes(ref, file);
  return await getDownloadURL(ref);
}

/**
 * Resuelve la agencia pública para marca blanca por slug o código corto (?agencia= o ?c=)
 */
export async function resolvePublicAgency(codeOrSlug) {
  if (!codeOrSlug) return null;
  const clean = String(codeOrSlug).trim();
  const asSlug = slugify(clean);
  const asUpper = clean.toUpperCase();

  // 1. Buscar directamente por ID/slug en agencias_publicas
  const directSnap = await getDoc(doc(db, 'agencias_publicas', asSlug));
  if (directSnap.exists()) {
    return { id: directSnap.id, ...directSnap.data() };
  }

  // 2. Buscar por código corto (ej: TIME01)
  const qCode = query(collection(db, 'agencias_publicas'), where('codigoCorto', '==', asUpper), limit(1));
  const codeSnap = await getDocs(qCode);
  if (!codeSnap.empty) {
    const first = codeSnap.docs[0];
    return { id: first.id, ...first.data() };
  }

  // 3. Buscar por coincidencia en slug alternativo
  const qSlug = query(collection(db, 'agencias_publicas'), where('slug', '==', asSlug), limit(1));
  const slugSnap = await getDocs(qSlug);
  if (!slugSnap.empty) {
    const first = slugSnap.docs[0];
    return { id: first.id, ...first.data() };
  }

  return null;
}

/**
 * Acceso directo del Cliente únicamente con su número de teléfono (sin contraseña)
 */
export async function enterAsClientByPhone(rawPhone, agencyCodeOrSlug) {
  const phone = String(rawPhone || '').replace(/\D/g, '');
  if (phone.length < 10) {
    throw new Error('Ingresa un número celular válido de 10 dígitos.');
  }

  const agency = await resolvePublicAgency(agencyCodeOrSlug);
  if (!agency) {
    throw new Error('No se encontró la agencia indicada. Verifica el enlace o código.');
  }
  if (agency.activa === false) {
    throw new Error('Cuenta temporalmente inactiva. Contacte a soporte técnico.');
  }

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
      const existingData = snap.data();
      clientProfile = { ...clientProfile, ...existingData, uidAnonimo: currentUser.uid };
    }
    await setDoc(clientRef, {
      telefono: phone,
      uidAnonimo: currentUser.uid,
      actualizadoEn: serverTimestamp()
    }, { merge: true });
  } catch (err) {
    console.warn('Perfil de cliente inicializado en sesión local por cambio de dispositivo:', err.message);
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

/**
 * Inicio de sesión operativo (SuperAdmin, Cajero Plataforma, Empresa/Gerente, Restaurante, Domiciliario)
 */
export async function loginOperationalUser(email, password) {
  const cred = await signInWithEmailAndPassword(auth, email, password);
  const uid = cred.user.uid;

  // 1. Verificar si pertenece al equipo administrativo superior (invisible para los demás roles)
  try {
    const staffSnap = await getDoc(doc(db, 'plataforma_staff', uid));
    if (staffSnap.exists()) {
      const staff = staffSnap.data();
      if (staff.activo === false) {
        await signOut(auth);
        return { suspended: true };
      }
      return {
        user: cred.user,
        profile: { ...staff, uid },
        rol: staff.rol,
        empresaId: null,
        suspended: false
      };
    }
  } catch (err) {
    // Continuar verificación en usuarios operativos
  }

  // 2. Verificar usuario operativo (empresa, restaurante, domiciliario)
  const userSnap = await getDoc(doc(db, 'usuarios', uid));
  if (!userSnap.exists()) {
    await signOut(auth);
    throw new Error('Tu usuario no tiene un perfil operativo asignado.');
  }

  const profile = { ...userSnap.data(), uid };
  if (profile.activo === false) {
    return { suspended: true, user: cred.user, profile };
  }

  // Verificar estado de la empresa (si está suspendida, mostrar mensaje genérico sin mencionar mora ni plataforma)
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

/**
 * Restaura la sesión activa si el usuario ya inició sesión previamente
 */
export async function restoreActiveSession(urlAgencySlug = null) {
  const user = await new Promise((resolve) => {
    const unsub = onAuthStateChanged(auth, (u) => {
      unsub();
      resolve(u);
    });
  });

  if (!user) return null;

  // Caso Cliente Anónimo (por teléfono)
  if (user.isAnonymous) {
    const phone = localStorage.getItem('client_session_phone');
    const savedAgency = urlAgencySlug || localStorage.getItem('last_agency_code');
    if (!phone || !savedAgency) return null;
    try {
      return await enterAsClientByPhone(phone, savedAgency);
    } catch (err) {
      return null;
    }
  }

  // Caso Staff Plataforma
  try {
    const staffSnap = await getDoc(doc(db, 'plataforma_staff', user.uid));
    if (staffSnap.exists()) {
      const staff = staffSnap.data();
      if (staff.activo === false) return { suspended: true };
      return {
        user,
        profile: { ...staff, uid: user.uid },
        rol: staff.rol,
        empresaId: null,
        suspended: false
      };
    }
  } catch (err) {
    // Continuar con colección usuarios
  }

  // Caso Operativo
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
        if (empresaData.estado === 'suspendida') {
          return { suspended: true };
        }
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
  } catch (err) {
    return null;
  }
}

/**
 * Cierra la sesión actual limpia
 */
export async function logoutCurrentUser() {
  localStorage.removeItem('client_session_phone');
  localStorage.removeItem('client_session_empresa');
  await signOut(auth);
}

/**
 * Solicita permisos y registra el token FCM del dispositivo para alertas en segundo plano
 */
export async function registerDeviceFCMToken(uid, vapidKey = null) {
  try {
    const supported = await isMessagingSupported();
    if (!supported || !('Notification' in window)) return null;

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return null;

    const messaging = getMessaging(app);
    const registration = await navigator.serviceWorker.getRegistration('/firebase-messaging-sw.js')
      || await navigator.serviceWorker.getRegistration();

    const tokenOptions = { serviceWorkerRegistration: registration };
    if (vapidKey) tokenOptions.vapidKey = vapidKey;

    const token = await getToken(messaging, tokenOptions);
    if (token && uid) {
      try {
        await updateDoc(doc(db, 'usuarios', uid), {
          fcmTokens: arrayUnion(token)
        });
      } catch (err) {
        console.warn('Token FCM obtenido localmente:', err.message);
      }
    }

    onMessage(messaging, (payload) => {
      const title = payload.notification?.title || 'Nueva notificación';
      const body = payload.notification?.body || '';
      if (window.AudioAlertManager) {
        window.AudioAlertManager.playChime();
      }
      if (window.showToast) {
        window.showToast(`${title}: ${body}`, 'info');
      }
    });

    return token;
  } catch (err) {
    console.warn('FCM no activado en este navegador:', err.message);
    return null;
  }
}
