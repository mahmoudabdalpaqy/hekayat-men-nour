import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => {
  const demo = mode === 'demo';
  // Filled by configResolved so the asset copy lands in whatever outDir the build uses
  // (dist, dist-demo, dist-standalone).
  let buildOutDir: string | null = null;
  return {
    ...(demo ? { build: { outDir: 'dist-demo' } } : {}),
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        registerType: 'prompt',
        injectRegister: false,
        manifestFilename: 'manifest.webmanifest',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'offline.html',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        injectManifest: {
          globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
          globIgnores: ['**/src/assets/images/**'],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        },
        manifest: {
          id: '/',
          name: 'حكايات من نور',
          short_name: 'حكايات نور',
          description:
            'منصة إسلامية ذكية لإنتاج ومراجعة ونشر القصص الموثقة والإنفوجرافيك والفيديوهات بتقنية الذكاء الاصطناعي.',
          lang: 'ar',
          dir: 'rtl',
          display: 'standalone',
          orientation: 'any',
          start_url: '/',
          scope: '/',
          theme_color: '#0D5C46',
          background_color: '#F8F8F6',
          categories: ['education', 'books', 'productivity'],
          screenshots: [
            { src: '/screenshots/wide.png', sizes: '1280x800', type: 'image/png', form_factor: 'wide', label: 'الرئيسية' },
            { src: '/screenshots/narrow.png', sizes: '390x800', type: 'image/png', form_factor: 'narrow', label: 'الرئيسية' },
          ],
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
            {
              src: '/icon.svg',
              sizes: 'any',
              type: 'image/svg+xml',
              purpose: 'any',
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
          navigateFallback: '/index.html',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        configResolved(config): void {
          buildOutDir = path.resolve(__dirname, config.build.outDir);
        },
        closeBundle(error?: Error): void {
          if (error || !buildOutDir) {
            return;
          }
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.join(buildOutDir, 'src/assets');
          if (fs.existsSync(buildOutDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
        // DEMO build only (`vite build --mode demo`): swap Firebase for local stand-ins. A normal build never does this.
        ...(demo
          ? {
              'firebase/app': path.resolve(__dirname, 'src/demo/app.ts'),
              'firebase/auth': path.resolve(__dirname, 'src/demo/auth.ts'),
              'firebase/firestore': path.resolve(__dirname, 'src/demo/firestore.ts'),
            }
          : {}),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
