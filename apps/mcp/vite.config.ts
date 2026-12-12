import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Static files in public/ are served as Worker assets (Vite's default publicDir).
export default defineConfig({
  resolve: { tsconfigPaths: true },
  build: { minify: true },
  // 8788 so it runs beside the API Worker (8787) for local OAuth testing.
  // cors: false leaves preflights to the Worker, as in production.
  server: { port: 8788, strictPort: true, cors: false },
  plugins: [cloudflare()],
});
