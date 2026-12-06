import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: '3dminitoyama',
    compatibilityDate: '2026-12-06',
    entrypoint: './worker/index.ts',
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*'],
    },
  },
});
