import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"
import solid from "vite-plugin-solid"

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(here, "../..")

export default defineConfig({
  root: here,
  plugins: [solid()],
  resolve: {
    alias: {
      "@opencode/plugin/gui": path.join(here, "mock-gui.ts"),
      "@opencode/plugin/rpc": path.join(here, "mock-rpc.ts"),
    },
  },
  server: {
    port: 5199,
    strictPort: true,
    fs: { allow: [pkgRoot] },
  },
})
