import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react-swc'

// CHATLENS_API=http://127.0.0.1:4180 passes /api on to a ChatLens server (`bun run
// server`), so the dev server shows its library. Without it there is no /api, and the app
// is the upload-only viewer.
const api = process.env.CHATLENS_API

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  base: process.env.BASE_PATH || '/',
  server: api ? { proxy: { '/api': { target: api, changeOrigin: false } } } : undefined,
})
