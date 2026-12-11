import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Spotify rejects `localhost` redirect URIs; only loopback IP literals may use http.
// Serve on 127.0.0.1 so the page origin matches the registered redirect URI.
export default defineConfig({
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
})
