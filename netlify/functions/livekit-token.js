const { AccessToken } = require("livekit-server-sdk");

const tokenAttempts = new Map();

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
};

function respond(statusCode, body) {
  return {
    statusCode,
    headers,
    body: statusCode === 204 ? "" : JSON.stringify(body),
  };
}

exports.handler = async (event) => {
  const allowedOrigin = process.env.LIVEKIT_ALLOWED_ORIGIN;
  const requestOrigin = event.headers?.origin || event.headers?.Origin;

  if (!allowedOrigin || requestOrigin !== allowedOrigin) {
    return respond(403, { error: "Origin tidak diizinkan." });
  }

  headers["Access-Control-Allow-Origin"] = allowedOrigin;

  if (event.httpMethod === "OPTIONS") {
    return respond(204, {});
  }

  if (event.httpMethod !== "POST") {
    return respond(405, { error: "Method tidak didukung." });
  }

  let input;

  try {
    input = JSON.parse(event.body || "{}");
  } catch {
    return respond(400, { error: "Body harus berupa JSON yang valid." });
  }

  const callsign = String(input.callsign || "").trim();
  const riderId = String(input.riderId || "").trim();
  const room = String(input.room || "")
    .trim()
    .toUpperCase();

  if (!callsign || callsign.length > 16) {
    return respond(400, {
      error: "Callsign harus diisi dan maksimal 16 karakter.",
    });
  }

  if (!/^[A-Z0-9_-]{12,32}$/.test(room)) {
    return respond(400, {
      error:
        "Kode rombongan harus 12 sampai 32 karakter huruf, angka, strip, atau underscore.",
    });
  }

  if (!/^rider-[A-Za-z0-9_-]{8,80}$/.test(riderId)) {
    return respond(400, { error: "Identitas rider tidak valid." });
  }

  if (isRateLimited(`${requestOrigin}:${room}`)) {
    return respond(429, { error: "Terlalu banyak permintaan token." });
  }

  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  const serverUrl = process.env.LIVEKIT_URL;

  if (!apiKey || !apiSecret || !serverUrl) {
    return respond(500, { error: "Konfigurasi LiveKit belum lengkap." });
  }

  try {
    const accessToken = new AccessToken(apiKey, apiSecret, {
      identity: riderId,
      name: callsign,
      ttl: 6 * 60 * 60,
    });

    accessToken.addGrant({
      roomJoin: true,
      room,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    return respond(200, {
      token: await accessToken.toJwt(),
      serverUrl,
      identity: riderId,
      room,
    });
  } catch (error) {
    console.error("LiveKit token generation failed:", error.message);
    return respond(500, { error: "Token LiveKit gagal dibuat." });
  }
};

function isRateLimited(key) {
  const now = Date.now();
  const current = tokenAttempts.get(key);

  if (!current || now >= current.resetAt) {
    tokenAttempts.set(key, { count: 1, resetAt: now + 60_000 });
    return false;
  }

  current.count += 1;
  return current.count > 30;
}
