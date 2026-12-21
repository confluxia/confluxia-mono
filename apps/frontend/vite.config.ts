import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^buffer$/, replacement: fileURLToPath(import.meta.resolve('buffer/index.js')) },
      { find: /^events$/, replacement: fileURLToPath(import.meta.resolve('events/events.js')) },
    ],
  },
  server: {
    proxy: { '/api': 'http://127.0.0.1' },
    host: '127.0.0.1',
    watch: { ignored: ['**/.yarn/**'] },
  },
})
