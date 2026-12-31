import { state } from "./state.js";

const BADGE_ACTIVE =
  "text-[10px] font-mono px-2 py-1 rounded-lg bg-amber-500/15 text-amber-400 border border-amber-500/30";
const BADGE_NORMAL =
  "text-[10px] font-mono px-2 py-1 rounded-lg bg-asphalt-800 text-gray-400 border border-asphalt-700";

let wakeLockRequest = null;

export async function requestScreenWakeLock() {
  if (!("wakeLock" in navigator)) return;
  if (state.wakeLock && !state.wakeLock.released) return;
  if (wakeLockRequest || document.visibilityState === "hidden") return;

  const badge = document.getElementById("wakelock-badge");

  wakeLockRequest = (async () => {
    try {
      const lock = await navigator.wakeLock.request("screen");

      if (!state.active || document.visibilityState === "hidden") {
        lock.release().catch(() => {});
        return;
      }

      state.wakeLock = lock;
      badge.textContent = "LAYAR: AKTIF";
      badge.className = BADGE_ACTIVE;
      lock.addEventListener("release", () => {
        const isCurrentLock = state.wakeLock === lock;
        if (isCurrentLock) state.wakeLock = null;

        if (!state.wakeLock) {
          badge.textContent = "LAYAR: NORMAL";
          badge.className = BADGE_NORMAL;
        }

        if (
          isCurrentLock &&
          state.active &&
          document.visibilityState === "visible"
        ) {
          requestScreenWakeLock();
        }
      });
    } catch (err) {
      badge.textContent = "LAYAR: AUTO";
    } finally {
      wakeLockRequest = null;
    }
  })();

  return wakeLockRequest;
}
