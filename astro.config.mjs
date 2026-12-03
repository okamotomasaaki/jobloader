import { defineConfig } from 'astro/config';
import vercel from '@astrojs/vercel';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  site: 'https://jobloaderz.vercel.app/',
  output: 'server',
  adapter: vercel({
    // 初期登録データをVercel Functionsへ同梱する
    includeFiles: ['./data/sources.json', './data/manual-jobs.json'],
    maxDuration: 60,
  }),
  vite: {
    plugins: [tailwindcss()],
  },
});
