import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';

// Unique per build; the app compares it with /version.json to show "Versi baru tersedia".
const buildId = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 8);

const versionFilePlugin = (): Plugin => ({
  name: 'wms-version-file',
  apply: 'build',
  generateBundle() {
    this.emitFile({type: 'asset', fileName: 'version.json', source: JSON.stringify({buildId, builtAt: new Date().toISOString()})});
  },
});

export default defineConfig(({ command }) => {
  return {
    plugins: [react(), tailwindcss(), versionFilePlugin()],
    define: command === 'build' ? {
      'process.env.NODE_ENV': JSON.stringify('production'),
      __APP_BUILD_ID__: JSON.stringify(buildId),
    } : {
      __APP_BUILD_ID__: JSON.stringify('dev'),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      sourcemap: false,
      minify: 'esbuild',
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('@supabase')) return 'vendor-supabase';
              if (id.includes('xlsx')) return 'vendor-xlsx';
              if (id.includes('recharts') || id.includes('d3-')) return 'vendor-charts';
              if (id.includes('html5-qrcode') || id.includes('jsbarcode') || id.includes('qrcode')) return 'vendor-barcode';
              if (id.includes('motion') || id.includes('framer-motion')) return 'vendor-motion';
              if (id.includes('lucide-react')) return 'vendor-icons';
              return 'vendor';
            }
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
