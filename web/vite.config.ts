// Builds the web interface into web/dist, which the hub serves.
import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// While the interface is being worked on, `vite` serves it and passes everything else to a running hub.
const hub = process.env.GRIMBOX_DEV_HUB ?? 'http://127.0.0.1:8080';
const toHub = Object.fromEntries(['api', 'mcp', 'agent', 'fn', 'oauth', 'approval', '\\.well-known'].map((part) => [`^/${part}/`, { target: hub, ws: ['api', 'agent'].includes(part) }]));

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': resolve(import.meta.dirname, 'src') } },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: { proxy: toHub, allowedHosts: true },
  preview: { proxy: toHub, allowedHosts: true },
});
