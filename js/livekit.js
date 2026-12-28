import { RECONNECT_BACKOFF_MS } from "./config.js";
import { state } from "./state.js";
import {
  clearFloorForPeer,
  ensureLiveKitAudioContext,
  getFloorSnapshot,
  initAudioPipeline,
  resetFloorState,
  setForcedTransmission,
  stopAudioDeviceWatch,
  stopVoiceActivityMonitor,
  updateRemoteAudioGating,
} from "./audio.js";
import { broadcastPayload, flushOfflineQueue } from "./broadcast.js";
import { startPeerMaintenance, stopPeerMaintenance } from "./maintenance.js";
import { handleIncomingData } from "./peers.js";
import { clearActiveSession, saveActiveSession } from "./session.js";
import {
  logRadio,
  renderPeersList,
  showToast,
  updateConnectionStatus,
} from "./ui.js";

const LIVEKIT_SDK_URL =
  "https://cdn.jsdelivr.net/npm/livekit-client@2.26.3/dist/livekit-client.umd.min.js";

let liveKitSdkPromise = null;
let liveKitReconnectTimer = null;
let liveKitReconnectAttempt = 0;
let liveKitReconnectOptions = null;

function cancelLiveKitReconnect() {
  if (liveKitReconnectTimer) clearTimeout(liveKitReconnectTimer);
  liveKitReconnectTimer = null;
  liveKitReconnectAttempt = 0;
  liveKitReconnectOptions = null;
}

function scheduleLiveKitReconnect() {
  if (
    !state.active ||
    state.transport !== "livekit" ||
    state.leaving ||
    !liveKitReconnectOptions ||
    liveKitReconnectTimer
  ) {
    return;
  }

  const backoff =
    RECONNECT_BACKOFF_MS[
      Math.min(liveKitReconnectAttempt, RECONNECT_BACKOFF_MS.length - 1)
    ] || 30000;
  liveKitReconnectAttempt += 1;
  liveKitReconnectTimer = setTimeout(() => {
    liveKitReconnectTimer = null;
    if (!state.active || state.leaving) return;
    startLiveKitSession({ ...liveKitReconnectOptions, autoReconnect: true });
  }, backoff);
}

function resetLiveKitConnection(room) {
  if (room && state.livekitRoom && state.livekitRoom !== room) return;

  stopVoiceActivityMonitor();
  state.isTransmitting = false;
  state.isVoiceActive = false;
  state.isForcedTransmitting = false;
  state.isMicrophoneOpen = false;
  state.rawStream?.getAudioTracks().forEach((track) => {
    track.enabled = false;
  });
  state.processedStream?.getAudioTracks().forEach((track) => {
    track.enabled = false;
  });
  state.livekit = null;
  state.livekitRoom = null;
  resetFloorState();
  state.connections.clear();
  state.savedPeers.clear();
  state.dials.clear();
  document.getElementById("remote-audio-container")?.replaceChildren();
  window.dispatchEvent(new CustomEvent("mic-open-change", { detail: false }));
  renderPeersList();
}

function loadLiveKitSdk() {
  if (window.LivekitClient) return Promise.resolve(window.LivekitClient);
  if (liveKitSdkPromise) return liveKitSdkPromise;

  liveKitSdkPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = LIVEKIT_SDK_URL;
    script.async = true;
    script.onload = () => {
      if (window.LivekitClient) {
        resolve(window.LivekitClient);
      } else {
        liveKitSdkPromise = null;
        reject(new Error("LiveKit SDK tidak tersedia."));
      }
    };
    script.onerror = () => {
      script.remove();
      liveKitSdkPromise = null;
      reject(new Error("LiveKit SDK gagal dimuat."));
    };
    document.head.appendChild(script);
  });

  return liveKitSdkPromise;
}

async function requestLiveKitToken(tokenUrl, roomCode) {
  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      callsign: state.callsign,
      riderId: state.myId,
      room: roomCode,
    }),
  });

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error(
      "Endpoint token Netlify mengembalikan response yang tidak valid.",
    );
  }

  if (!response.ok) {
    throw new Error(data.error || `Endpoint token gagal (${response.status}).`);
  }

  if (!data.token || !data.serverUrl || !data.identity) {
    throw new Error("Response token LiveKit tidak lengkap.");
  }

  return data;
}

function publishLiveKitData(room, payload) {
  if (!room?.localParticipant) return;

  const envelope = {
    ...payload,
    sender: state.myId,
    callsign: state.callsign,
  };

  try {
    const data = new TextEncoder().encode(JSON.stringify(envelope));
    Promise.resolve(room.localParticipant.publishData(data)).catch((error) => {
      logRadio(
        `[LIVEKIT] Data gagal dikirim: ${error.message}`,
        "text-red-400",
      );
    });
  } catch (error) {
    logRadio(`[LIVEKIT] Data gagal dikirim: ${error.message}`, "text-red-400");
  }
}

function createLiveKitAdapter(room) {
  return {
    setTransmitting(active) {
      if (!room.localParticipant) return;

      try {
        Promise.resolve(
          room.localParticipant.setMicrophoneEnabled(active),
        ).catch((error) => {
          logRadio(
            `[LIVEKIT] Mikrofon gagal diubah: ${error.message}`,
            "text-red-400",
          );
          showToast("Mikrofon LiveKit gagal diubah.", "alert");
        });
      } catch (error) {
        logRadio(
          `[LIVEKIT] Mikrofon gagal diubah: ${error.message}`,
          "text-red-400",
        );
      }
    },
    send(peerId, payload) {
      publishLiveKitData(room, { ...payload, target: peerId });
    },
    broadcast(payload) {
      publishLiveKitData(room, payload);
    },
  };
}

function ensureLiveKitParticipant(participant) {
  const peerId = participant?.identity;

  if (!peerId || peerId === state.myId) return;

  const existing = state.connections.get(peerId);
  const participantName =
    participant.name && participant.name !== peerId ? participant.name : "";

  if (existing) {
    existing.callsign = participantName || existing.callsign || peerId;
    existing.participant = participant;
  } else {
    state.connections.set(peerId, {
      isLiveKit: true,
      participant,
      callsign: participantName || peerId,
      ping: 0,
      routeType: "LIVEKIT SFU",
      lastPong: Date.now(),
    });
  }

  renderPeersList();
}

function attachLiveKitAudio(track, participant) {
  ensureLiveKitParticipant(participant);

  const peerId = participant.identity;
  document.getElementById(`audio-${peerId}`)?.remove();

  const audioElement = track.attach();
  audioElement.id = `audio-${peerId}`;
  audioElement.autoplay = true;
  audioElement.playsInline = true;
  document.getElementById("remote-audio-container").appendChild(audioElement);

  if (typeof audioElement.setSinkId === "function" && state.outputDeviceId) {
    audioElement.setSinkId(state.outputDeviceId).catch(() => {});
  }

  updateRemoteAudioGating();
}

function removeLiveKitAudio(participant) {
  if (!participant?.identity) return;
  document.getElementById(`audio-${participant.identity}`)?.remove();
}

function handleLiveKitData(payload, participant) {
  try {
    const data = JSON.parse(new TextDecoder().decode(payload));

    if (!data || typeof data !== "object" || Array.isArray(data)) return;
    if (data.target && data.target !== state.myId) return;

    const senderId = participant?.identity || data.sender;

    if (!senderId || senderId === state.myId) return;

    ensureLiveKitParticipant({
      identity: senderId,
      name: data.callsign || senderId,
    });
    handleIncomingData(senderId, { ...data, sender: senderId });
  } catch {
    logRadio("[LIVEKIT] Data tidak valid diabaikan.", "text-amber-400");
  }
}

function handleLiveKitParticipantDisconnected(participant) {
  const peerId = participant.identity;
  const callsign =
    state.connections.get(peerId)?.callsign || participant.name || peerId;
  clearFloorForPeer(peerId);
  state.connections.delete(peerId);
  removeLiveKitAudio(participant);
  renderPeersList();
  updateRemoteAudioGating();
  logRadio(`[LIVEKIT] ${callsign} meninggalkan room.`, "text-amber-400");
}

function registerLiveKitEvents(room, sdk) {
  const { RoomEvent, Track } = sdk;

  room.on(RoomEvent.ParticipantConnected, (participant) => {
    ensureLiveKitParticipant(participant);
    broadcastPayload({
      type: "HELLO",
      callsign: state.callsign,
      peers: [],
      floor: getFloorSnapshot(),
    });
  });

  room.on(
    RoomEvent.ParticipantDisconnected,
    handleLiveKitParticipantDisconnected,
  );

  room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
    if (track.kind === Track.Kind.Audio) attachLiveKitAudio(track, participant);
  });

  room.on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
    removeLiveKitAudio(participant);
    updateRemoteAudioGating();
  });

  room.on(RoomEvent.DataReceived, handleLiveKitData);

  room.on(RoomEvent.ActiveSpeakersChanged, (activeSpeakers) => {
    if (state.livekitRoom !== room) return;
    const activeIds = new Set(
      activeSpeakers.map((participant) => participant.identity),
    );
    state.connections.forEach((info, peerId) => {
      if (info.isLiveKit) info.isTalking = activeIds.has(peerId);
    });
    updateRemoteAudioGating();
    renderPeersList();
  });

  room.on(RoomEvent.Reconnecting, () => {
    if (state.livekitRoom !== room || !state.active) return;
    updateConnectionStatus("LiveKit reconnecting...", "bg-amber-400");
    logRadio("[LIVEKIT] Koneksi room sedang dipulihkan.", "text-amber-400");
  });

  room.on(RoomEvent.Reconnected, () => {
    if (state.livekitRoom !== room || !state.active) return;
    updateConnectionStatus("Online (LiveKit SFU)", "bg-emerald-500");
    room.remoteParticipants.forEach(ensureLiveKitParticipant);
    broadcastPayload({
      type: "HELLO",
      callsign: state.callsign,
      peers: [],
      floor: getFloorSnapshot(),
    });
  });

  room.on(RoomEvent.Disconnected, () => {
    if (
      state.livekitRoom !== room ||
      !state.active ||
      state.transport !== "livekit" ||
      state.leaving
    ) {
      return;
    }

    resetLiveKitConnection(room);
    updateConnectionStatus(
      "LiveKit terputus - menyambung ulang",
      "bg-amber-400",
    );
    logRadio(
      "[LIVEKIT] Koneksi room terputus. Menyambung ulang otomatis.",
      "text-amber-400",
    );
    showToast("Koneksi LiveKit terputus. Menyambung ulang otomatis.", "alert");
    scheduleLiveKitReconnect();
  });
}

export async function startLiveKitSession({
  tokenUrl,
  roomCode,
  autoReconnect = false,
}) {
  if (!state.active || state.transport !== "livekit") return false;

  liveKitReconnectOptions = { tokenUrl, roomCode };
  saveActiveSession();
  if (liveKitReconnectTimer) clearTimeout(liveKitReconnectTimer);
  liveKitReconnectTimer = null;
  updateConnectionStatus("Menyiapkan LiveKit...", "bg-amber-400");

  let room;

  try {
    if (!state.processedStream?.getAudioTracks().length) {
      await initAudioPipeline();
    }
    if (!state.active || state.transport !== "livekit") return false;

    ensureLiveKitAudioContext();
    const sdk = await loadLiveKitSdk();
    const credentials = await requestLiveKitToken(tokenUrl, roomCode);
    room = new sdk.Room();

    state.livekitRoom = room;
    state.myId = credentials.identity;
    state.connections.clear();
    state.savedPeers.clear();
    state.dials.clear();

    registerLiveKitEvents(room, sdk);
    await room.connect(credentials.serverUrl, credentials.token);

    const audioTrack = state.processedStream?.getAudioTracks()[0];
    if (!audioTrack) throw new Error("Track mikrofon tidak tersedia.");
    audioTrack.enabled = false;
    await room.localParticipant.publishTrack(audioTrack, {
      source: sdk.Track.Source.Microphone,
    });
    await room.localParticipant.setMicrophoneEnabled(false);

    state.livekit = createLiveKitAdapter(room);
    state.myId = room.localParticipant.identity;
    document.getElementById("my-peer-id").textContent = roomCode;
    document.getElementById("network-mode-badge").textContent = "LIVEKIT SFU";
    updateConnectionStatus("Online (LiveKit SFU)", "bg-emerald-500");
    logRadio(`[LIVEKIT] Bergabung di room ${roomCode}.`, "text-emerald-400");

    setForcedTransmission(false);
    saveActiveSession();
    liveKitReconnectAttempt = 0;
    startPeerMaintenance();

    room.remoteParticipants.forEach(ensureLiveKitParticipant);
    broadcastPayload({
      type: "HELLO",
      callsign: state.callsign,
      peers: [],
      floor: getFloorSnapshot(),
    });
    flushOfflineQueue();
    return true;
  } catch (error) {
    if (room) {
      resetLiveKitConnection(room);
      try {
        Promise.resolve(room.disconnect()).catch(() => {});
      } catch {}
    } else {
      resetLiveKitConnection();
    }

    if (autoReconnect && state.active && !state.leaving) {
      updateConnectionStatus(
        "LiveKit gagal terhubung - menyambung ulang",
        "bg-amber-400",
      );
      scheduleLiveKitReconnect();
    } else {
      leaveLiveKitSession();
      updateConnectionStatus("LiveKit gagal terhubung", "bg-red-500");
    }

    logRadio(`[LIVEKIT] ${error.message}`, "text-red-400");
    showToast(`LiveKit gagal terhubung: ${error.message}`, "alert");
    return false;
  }
}

export function leaveLiveKitSession() {
  const room = state.livekitRoom;

  cancelLiveKitReconnect();
  state.active = false;
  clearActiveSession();
  resetLiveKitConnection(room);
  state.myId = "";
  stopPeerMaintenance();
  stopAudioDeviceWatch();

  for (const stream of [state.rawStream, state.processedStream]) {
    try {
      stream?.getTracks?.().forEach((track) => track.stop());
    } catch {}
  }
  state.rawStream = null;
  state.processedStream = null;
  state.sourceNode = null;
  state.gainNode = null;
  state.filterNode = null;
  state.voiceActivityAnalyserNode = null;

  if (state.audioCtx) {
    const audioContext = state.audioCtx;
    state.audioCtx = null;
    try {
      Promise.resolve(audioContext.close()).catch(() => {});
    } catch {}
  }

  if (!room) return;

  try {
    Promise.resolve(room.localParticipant.setMicrophoneEnabled(false)).catch(
      () => {},
    );
    Promise.resolve(room.disconnect()).catch(() => {});
  } catch {}
}
