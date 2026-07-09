// Firebase Cloud Messaging (browser push) — client init + token/permission
// handling. Sending happens server-side (backend/app/services/push_service.py);
// this module only ever requests permission, registers this browser's token,
// and listens for messages that arrive while the tab is open.
//
// The config below is Firebase's public web-app identifier — safe to embed in
// client code (Firebase enforces security via its own rules, not by hiding
// this). The VAPID key is project-specific and comes from an env var since it
// isn't set yet for every dev — see .env / .env.example.

import { initializeApp, type FirebaseApp } from "firebase/app";
import { getMessaging, getToken, isSupported, onMessage, type Messaging } from "firebase/messaging";

const firebaseConfig = {
  apiKey: "AIzaSyAxKsm00uAK6h-Som1ivfLp3gBmnhB8i9g",
  authDomain: "crashlens-53856.firebaseapp.com",
  projectId: "crashlens-53856",
  storageBucket: "crashlens-53856.firebasestorage.app",
  messagingSenderId: "259686396239",
  appId: "1:259686396239:web:e418339db8d4f6f2dc553a",
};

const VAPID_KEY = import.meta.env.VITE_FIREBASE_VAPID_KEY as string | undefined;

let app: FirebaseApp | null = null;
let messaging: Messaging | null = null;

function getApp(): FirebaseApp {
  if (!app) app = initializeApp(firebaseConfig);
  return app;
}

async function getMessagingInstance(): Promise<Messaging | null> {
  if (messaging) return messaging;
  if (!(await isSupported())) return null; // Safari/older browsers, or non-HTTPS
  messaging = getMessaging(getApp());
  return messaging;
}

/**
 * Request browser notification permission and return this device's FCM
 * registration token, or null if permission was denied, the browser doesn't
 * support push, or VITE_FIREBASE_VAPID_KEY isn't configured yet.
 */
export async function requestPushToken(): Promise<string | null> {
  if (!VAPID_KEY) {
    console.warn("[push] VITE_FIREBASE_VAPID_KEY is not set — see frontend/.env.example.");
    return null;
  }

  const msg = await getMessagingInstance();
  if (!msg) return null;

  const permission = await Notification.requestPermission();
  if (permission !== "granted") return null;

  try {
    const registration = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
    return await getToken(msg, { vapidKey: VAPID_KEY, serviceWorkerRegistration: registration });
  } catch (err) {
    console.error("[push] Failed to get FCM token:", err);
    return null;
  }
}

/** Current permission state, without prompting the user. */
export function pushPermissionState(): NotificationPermission | "unsupported" {
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.permission;
}

/**
 * Listen for pushes that arrive while this tab is open (foreground).
 * Background pushes are handled by public/firebase-messaging-sw.js instead.
 * Returns an unsubscribe function.
 */
export async function onForegroundPush(
  handler: (payload: { title?: string; body?: string; data?: Record<string, string> }) => void,
): Promise<() => void> {
  const msg = await getMessagingInstance();
  if (!msg) return () => {};
  return onMessage(msg, (payload) => {
    handler({
      title: payload.notification?.title,
      body: payload.notification?.body,
      data: payload.data,
    });
  });
}
