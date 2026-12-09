import { defineConfig } from 'vite'

// A third build for the offline React runtime loaded once by the authenticated host and inlined into sandboxed
// JSX/TSX Mini-App srcdoc iframes (opaque iframes cannot send session cookies on <script src>).
export default defineConfig({
  publicDir: false,
  define: {
    'process.env.NODE_ENV': JSON.stringify('production')
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    copyPublicDir: false,
    lib: {
      entry: 'src/miniapp-runtime/reactRuntime.ts',
      name: 'zumiMiniAppReact',
      formats: ['iife'],
      fileName: () => 'miniapp-react.js'
    }
  }
})
