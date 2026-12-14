import { defineConfig } from 'vite';

// 本番(GitHub Pages)はリポジトリ名のパス配下。開発サーバーはルートで配信する。
// 音源などは import.meta.env.BASE_URL 経由で解決している。
export default defineConfig(({ command }) => ({ base: command === 'build' ? '/trolley-adventure-game/' : '/' }));
