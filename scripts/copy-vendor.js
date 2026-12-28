import { copyFile, mkdir } from "node:fs/promises";

const VENDOR_FILES = {
  "alpine.min.js": "node_modules/alpinejs/dist/cdn.min.js",
  "peerjs.min.js": "node_modules/peerjs/dist/peerjs.min.js",
  "livekit-client.umd.js": "node_modules/livekit-client/dist/livekit-client.umd.js",
};

await mkdir("vendor", { recursive: true });

await Promise.all(
  Object.entries(VENDOR_FILES).map(([fileName, sourcePath]) =>
    copyFile(sourcePath, `vendor/${fileName}`),
  ),
);
