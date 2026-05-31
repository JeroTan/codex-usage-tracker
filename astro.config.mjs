import node from "@astrojs/node";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { fileURLToPath } from "node:url";

const srcDir = fileURLToPath(new URL("./src", import.meta.url));

export default defineConfig({
  output: "server",
  adapter: node({
    mode: "standalone"
  }),
  integrations: [react()],
  server: {
    host: "127.0.0.1",
    port: 4321
  },
  vite: {
    plugins: [tailwindcss()],
    resolve: {
      alias: {
        "~": srcDir
      }
    }
  }
});
