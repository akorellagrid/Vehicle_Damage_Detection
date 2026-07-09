// Firebase Cloud Messaging service worker — handles push notifications that
// arrive while no tab is focused (foreground messages are handled instead by
// onForegroundPush() in src/app/lib/firebase.ts). Must live at this exact
// root path: FCM's default service-worker scope is "/", and this file can't
// be bundled by Vite since it has to be fetchable as a plain static asset
// before any app JS runs.
//
// Config here is duplicated from src/app/lib/firebase.ts on purpose — service
// workers can't import app modules, and Firebase's web config is public
// (not a secret) so duplicating it carries no risk. Keep the two in sync if
// the Firebase project ever changes.

importScripts("https://www.gstatic.com/firebasejs/12.15.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/12.15.0/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyAxKsm00uAK6h-Som1ivfLp3gBmnhB8i9g",
  authDomain: "crashlens-53856.firebaseapp.com",
  projectId: "crashlens-53856",
  storageBucket: "crashlens-53856.firebasestorage.app",
  messagingSenderId: "259686396239",
  appId: "1:259686396239:web:e418339db8d4f6f2dc553a",
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const title = payload.notification?.title ?? "CrashLens";
  const body = payload.notification?.body ?? "Your AI damage analysis is ready.";
  self.registration.showNotification(title, {
    body,
    icon: "/logo.png",
    data: payload.data,
  });
});

// Clicking the notification focuses/opens the app to the relevant URL.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || "/users";
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.includes(new URL(url, self.location.origin).pathname) && "focus" in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(url);
    }),
  );
});
