// Inactivity auto-logout shared by the user app and the admin portal.
// Any pointer/keyboard/scroll/touch activity resets the clock; once the
// timeout elapses with no activity, `onIdle` fires exactly once.

const ACTIVITY_EVENTS = ["mousedown", "mousemove", "keydown", "scroll", "touchstart", "click"] as const;

const CHECK_EVERY_MS = 10_000;

/** Start watching for inactivity. Returns a cleanup function. */
export function watchIdle(timeoutMs: number, onIdle: () => void): () => void {
  let lastActivity = Date.now();
  let fired = false;

  const bump = () => {
    lastActivity = Date.now();
  };
  ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, bump, { passive: true }));

  const interval = window.setInterval(() => {
    if (!fired && Date.now() - lastActivity >= timeoutMs) {
      fired = true;
      onIdle();
    }
  }, CHECK_EVERY_MS);

  return () => {
    window.clearInterval(interval);
    ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, bump));
  };
}
