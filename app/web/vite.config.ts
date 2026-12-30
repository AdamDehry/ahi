import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { IPHONES, SET, still } from "./scripts/startup.mjs";

// The gateway (Hono) listens on 127.0.0.1:18789 (GATEWAY_PORT, src/config.ts).
// A tunnel to localhost:5173 must be added to allowedHosts below, so this
// dev server must proxy all API + WS traffic to the gateway to stay
// same-origin (cookie auth + zero CORS).
const GATEWAY = `http://127.0.0.1:${process.env.GATEWAY_PORT || 18789}`;

export default defineConfig({
  // Which version this is, said in Settings under Status.
  define: { __BUILT__: JSON.stringify(new Date().toISOString()) },
  plugins: [
    react(),
    // The still an iPhone shows while the app starts, one line for each screen size.
    { name: "startup-stills", transformIndexHtml: () => IPHONES.map((phone) => ({ tag: "link", injectTo: "head" as const, attrs: { rel: "apple-touch-startup-image", href: still(phone), media: `(device-width: ${phone[0]}px) and (device-height: ${phone[1]}px) and (-webkit-device-pixel-ratio: ${phone[2]}) and (orientation: portrait)` } })) },
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: null, // src/main.tsx does it. Not false: that also takes out what lets a release take over an open page
      includeAssets: ["favicon.ico", `${SET}/*.svg`, `${SET}/badge-96.png`, `${SET}/tab-32.png`],
      manifest: {
        name: "AHI",
        short_name: "AHI",
        description: "AHI — the bridge between thought and action.",
        // The phone's own first screen stands on the icon's ground, as the first frame of index.html does.
        // No id is given: it stays the start address, so an installed app is still the same app. The name can be
        // the owner's own (src/app-next/install-name.ts).
        theme_color: "#fffbf1",
        background_color: "#fffbf1",
        display: "standalone",
        // One top bar — installed on the desktop, the window's own controls sit inline in
        // the app's top bar (Window Controls Overlay) instead of a separate title bar above it.
        display_override: ["window-controls-overlay", "standalone"],
        start_url: "/",
        icons: [
          ...["any", "maskable"].flatMap((purpose) => [192, 512].map((px) => ({ src: `/${SET}/icon-${px}.png`, sizes: `${px}x${px}`, type: "image/png", purpose }))),
          { src: `/${SET}/mono-512.png`, sizes: "512x512", type: "image/png", purpose: "monochrome" },
        ],
      },
      workbox: {
        // Never cache API responses — freshness over offline for chat data.
        navigateFallbackDenylist: [/^\/ui\//, /^\/app\//, /^\/api\//],
        // Web Push handlers (Step 8) ride on the generated SW — the file
        // lives in public/ so it deploys beside sw.js at the app root.
        importScripts: ["push-sw.js"],
      },
    }),
  ],
  // `vite preview` serves the production build with the same same-origin proxy (redesign preview
  // on the existing app-dev route). Started on 127.0.0.1 by redesign/preview/start-web.sh.
  preview: {
    port: 5173,
    strictPort: true,
    allowedHosts: ["localhost"],
    proxy: {
      "/ui": { target: GATEWAY, changeOrigin: false, ws: true },
      "/app": { target: GATEWAY, changeOrigin: false },
      "/api": { target: GATEWAY, changeOrigin: false },
    },
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: true,
    allowedHosts: ["localhost"],
    proxy: {
      // Everything same-origin against the real gateway. (The 3d dev
      // sidecar is gone — cutover A3; the backend delta ships with this
      // branch, so a gateway built from it serves every endpoint.)
      "/ui": { target: GATEWAY, changeOrigin: false, ws: true },
      "/app": { target: GATEWAY, changeOrigin: false },
      "/api": { target: GATEWAY, changeOrigin: false },
    },
  },
});
