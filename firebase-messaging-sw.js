importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyBLYkptDxJp4tVb1XF_cYVvrWlYfdTCKq0",
  authDomain: "ernusolutions.firebaseapp.com",
  projectId: "ernusolutions",
  storageBucket: "ernusolutions.firebasestorage.app",
  messagingSenderId: "210567734443",
  appId: "1:210567734443:web:a61806307bde73250443ee",
  measurementId: "G-5G48V95PSC"
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const title = payload.notification?.title || payload.data?.title || 'Nuevo Servicio Disponible';
  const body = payload.notification?.body || payload.data?.body || 'Revisa tu panel ahora.';
  const tag = payload.data?.tag || 'alerta-operacion';
  const companyIcon = payload.data?.icon || payload.notification?.icon || undefined;

  const notificationOptions = {
    body,
    vibrate: [300, 120, 300, 120, 450],
    requireInteraction: true,
    renotify: true,
    silent: false,
    tag,
    data: {
      url: payload.data?.url || './index.html'
    }
  };

  if (companyIcon) {
    notificationOptions.icon = companyIcon;
    notificationOptions.badge = companyIcon;
  }

  return self.registration.showNotification(title, notificationOptions);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || './index.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsArr) => {
      for (const client of clientsArr) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});
