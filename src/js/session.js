import { SESSION_KEY } from "./config.js";
import { state } from "./state.js";

const SESSION_VERSION = 2;

export function saveActiveSession() {
  if (!state.active) return;

  try {
    const sessionData = {
      version: SESSION_VERSION,
      active: true,
      transport: state.transport,
      myId: state.myId,
      callsign: state.callsign,
      livekitRoomCode: state.livekitRoomCode,
      bitrate: state.bitrate,
      windFilterEnabled: state.windFilterEnabled,
      latchMode: state.latchMode,
      speechMode: state.speechMode,
      voiceSensitivity: state.voiceSensitivity,
      peers: Array.from(state.savedPeers),
    };

    localStorage.setItem(SESSION_KEY, JSON.stringify(sessionData));
  } catch (e) {}
}

export function getSavedSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);

    if (!raw) return null;

    const parsed = JSON.parse(raw);

    if (!parsed?.active) return null;

    if (
      parsed.transport === "livekit" &&
      parsed.version !== SESSION_VERSION &&
      parsed.speechMode === "floor"
    ) {
      parsed.speechMode = "voice";
    }

    return parsed;
  } catch (e) {
    return null;
  }
}

export function clearActiveSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch (e) {}
}
