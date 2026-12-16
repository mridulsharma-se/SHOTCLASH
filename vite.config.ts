import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  // Game assets are stored under client/public; Vite otherwise serves only /public.
  publicDir: "client/public",
  plugins: [react(), tailwindcss()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: true
  },
  build: {
    target: "es2022",
    // Production source maps expose the original client source and add several
    // megabytes to the deployable image. Opt in only for an intentional debug build.
    sourcemap: process.env.VITE_BUILD_SOURCEMAP === "true"
  }
});
