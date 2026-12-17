import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  // Game assets are stored under client/public; Vite otherwise serves only /public.
  publicDir: "client/public",
  plugins: [react(), tailwindcss()],
  server: {
    host: "0.0.0.0",
    port: Number(process.env.E2E_PORT ?? 5173),
    strictPort: true,
    // Disable HMR during browser QA so parallel asset/report generation cannot
    // navigate away from a live test page mid-capture.
    hmr: process.env.E2E_DISABLE_HMR === "true" ? false : undefined,
    // QA screenshots/reports are generated inside the repository while the
    // browser tests run. They are artifacts, not app modules; watching them
    // causes Vite to reload the game in the middle of a Playwright capture.
    watch: {
      ignored: [
        "**/artifacts/**",
        "**/test-results/**",
        "**/test-results-*/**",
        "**/playwright-report/**",
        "**/dist-server/**",
        "**/art-source/**",
        "**/tools/blender/**",
        "**/docs/**",
        "**/client/public/assets/weapons/**",
        "**/*.blend",
        "**/*.glb"
      ]
    }
  },
  build: {
    target: "es2022",
    // Production source maps expose the original client source and add several
    // megabytes to the deployable image. Opt in only for an intentional debug build.
    sourcemap: process.env.VITE_BUILD_SOURCEMAP === "true"
  }
});
