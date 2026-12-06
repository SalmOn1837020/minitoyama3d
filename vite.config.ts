import { defineConfig, loadEnv } from 'vite';
import { cloudflare } from '@cloudflare/vite-plugin';
import { z } from 'zod';

const mapboxToken = z.string().regex(/^pk\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/);

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_MAPBOX_ACCESS_TOKEN');
  const token = env.VITE_MAPBOX_ACCESS_TOKEN;
  // Vite が値を配信ファイルへ埋め込む前に公開用トークンか確認する。
  if (token && !mapboxToken.safeParse(token).success) {
    throw new Error('VITE_MAPBOX_ACCESS_TOKEN には pk. で始まる Mapbox の公開トークンを設定してください。');
  }

  return {
    plugins: [cloudflare()],
    server: {
      port: 5173,
      watch: {
        ignored: ['**/data/raw/**'],
      },
    },
  };
});
