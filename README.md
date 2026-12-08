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
- **アクセス制限（WAF / HTTP 403等）の安全なハンドリングとエラー通知**:
  - Findy Freelance（`freelance.findy-code.io`）やレバテックフリーランスのように CloudFront WAF によるアクセス制限や通信エラーで取得に失敗した媒体がある場合、不正な回避は行わず、画面上部に取得失敗の詳細（媒体名・HTTPステータス・エラー内容）を10秒間表示して自動で閉じます。
  - 外部リンクから直接閲覧できるほか、「手動案件を登録 / JSONインポート」から手元でメモ・取り込みして他の自動取得案件と同じ一覧で検索・絞り込みが可能です。
- **募集終了案件の自動除外**: HTML の終了バッジ（`.closedLabel` や「募集終了」「受付終了」「掲載終了」等）や JSON ステータス（`is_closed` / `status: "closed"` 等）を持つ募集終了案件を自動で除外して表示します。
- **登録からの経過日数・週出勤回数・勤務地の表示**: 各案件カードの右肩に登録日からの経過日数バッジ（`本日（0日）` / `◯日経過`）を鮮度別の色分けで表示するとともに、カード内に **週出勤回数**（例: `週5日`）と **勤務地**（例: `東京都千代田区 / 東京`）を表示します。一覧カードに含まれない項目は、表示領域に入った案件から `/api/job-dates` 経由で詳細ページ（`JobPosting.datePosted`・`週出勤回数`・`勤務地` 等）を1回の通信で遅延補完・キャッシュします。
- **リアルタイム絞り込み・並び替え**: おすすめ（低単価・炎上／単純作業・レガシー固定・出社必須／客先常駐・情報不足・60日以上放置などのクソ案件を自動除外してスコア順に抽出）・金額順・登録順・媒体順・フロントエンド寄り・完全フルリモート（各昇順／降順切替対応）によるソートおよびキーワード・媒体・タグ絞り込みに対応。選択した並び替え条件と昇順／降順は `localStorage` に自動保存され、再読み込み時にも前回の選択を復元します。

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
