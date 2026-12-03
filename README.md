# JobLoader

複数のURLから仕事・案件一覧を一元取得・管理するための **Astro 5 (SSR) + TypeScript + Tailwind CSS v4** アプリケーションです。

## 公開URL

- https://jobloaderz.vercel.app/

## 主な機能

- **複数URLの動的管理**: 画面上の「取得元URLを追加」フォーム、または `data/sources.json` から取得元URLをいつでも追加・有効/無効切替・削除できます。
- **複数フォーマット自動判定・全ページ自動巡回（アダプター設計）**:
  - **JSON API** (`src/lib/adapters/jsonAdapter.ts`): `next` / `next_page_url` / `page`・`total_pages` / `total_count` を自動検出し、全ページ取得と全件数表示に対応
  - **RSS 2.0 / Atom フィード** (`src/lib/adapters/rssAdapter.ts`)
  - **HTML ページ** (`src/lib/adapters/htmlAdapter.ts`): カスタムCSSセレクタ / JSON-LD (`JobPosting`) / 汎用カード抽出に対応。`rel="next"` や「次へ」リンクを辿って複数ページを自動巡回し、`全◯件` などの全件数も抽出
  - 登録URLに `page=2` 等が含まれる場合でも、「全ページ自動取得」が有効なら 1ページ目から順に巡回して全件を取得（既定上限 20ページ / 最大 50ページ）
- **アクセス制限（WAF / HTTP 403等）の安全なハンドリング**:
  - Findy Freelance（`freelance.findy-code.io`）のように CloudFront WAF によるアクセス制限や規約上スクレイピングが禁止されているサイトでは、不正な回避を行わずに「アクセス制限 (HTTP 403)」としてステータスを表示します。
  - 外部リンクから直接閲覧できるほか、「手動案件を登録 / JSONインポート」から手元でメモ・取り込みして他の自動取得案件と同じ一覧で検索・絞り込みが可能です。
- **リアルタイム絞り込み・並び替え**: 金額順・登録順・媒体順・フロントエンド寄り・完全フルリモート（各昇順／降順切替対応）によるソートおよびキーワード・媒体・タグ絞り込みに対応。

## 技術スタック

- **フレームワーク**: Astro 5 (`output: 'server'`, `@astrojs/vercel`)
- **言語**: TypeScript
- **スタイリング**: Tailwind CSS v4 (`@tailwindcss/vite`)
- **パーサー**: Cheerio (HTML / XML)

## セットアップと起動

> Node.js v20 以上を推奨します（Volta環境の場合は `volta pin node@20` 推奨）。

```bash
cd d:\git\jobloader
npm install
npm run dev
```

起動後、ブラウザで `http://localhost:4321` にアクセスしてください。

## コマンド一覧

- `npm run dev`: 開発サーバーを起動
- `npm run build`: Vercel 向け本番ビルド (`.vercel/output/`)
- `npm run preview`: ビルド結果のプレビュー
- `npm run check`: Astro / TypeScript 型チェック
- `npm test`: パーサー・アダプターのユニットテストを実行

> **Vercel 環境でのデータ保存について**: 初期の取得元URL（`data/sources.json`）はビルド時に同梱されます。Vercel サーバーレス環境ではプロジェクト配下が読み取り専用のため、画面からの追加・変更は `/tmp` に一時保存されます（恒久的に追加したい場合は `data/sources.json` を編集して再デプロイしてください）。

## 取得元URLの追加方法

1. **Web画面から追加**: 画面右上の「取得元URLを追加」フォームに名前・URL・取得方式（必要に応じてHTML用CSSセレクタ）を入力して登録します。
2. **設定ファイルから追加**: `data/sources.json` に直接オブジェクトを追加して保存します。
3. **サイト専用アダプターの拡張**: `src/lib/adapters/` に専用パーサーを追加し、`src/lib/adapters/index.ts` から呼び出すことで独自構造のサイトにも対応できます。
