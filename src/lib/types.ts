export type SourceType = 'auto' | 'rss' | 'json' | 'html' | 'manual';

export interface HtmlSelectorConfig {
  /** 各案件カードを表すCSSセレクタ */
  item?: string;
  /** タイトル要素のCSSセレクタ */
  title?: string;
  /** 詳細リンク要素のCSSセレクタ */
  link?: string;
  /** 企業名要素のCSSセレクタ */
  company?: string;
  /** 単価・報酬要素のCSSセレクタ */
  price?: string;
  /** タグ・スキル要素のCSSセレクタ */
  tags?: string;
  /** 概要説明要素のCSSセレクタ */
  description?: string;
  /** 登録日・掲載日要素のCSSセレクタ */
  date?: string;
  /** 勤務地要素のCSSセレクタ */
  location?: string;
  /** 週出勤回数・週稼働日数要素のCSSセレクタ */
  weeklyDays?: string;
}

export interface JobSource {
  id: string;
  name: string;
  url: string;
  type: SourceType;
  enabled: boolean;
  /** ページネーションを自動で辿って全件取得するか（既定: true） */
  fetchAllPages?: boolean;
  /** 自動巡回する最大ページ数（既定: 20、上限: 50） */
  maxPages?: number;
  selectorConfig?: HtmlSelectorConfig;
  note?: string;
  createdAt: string;
}

export interface JobItem {
  id: string;
  sourceId: string;
  sourceName: string;
  title: string;
  url: string;
  company?: string;
  compensation?: string;
  workStyle?: string;
  /** 勤務地・エリア・最寄駅 */
  location?: string;
  /** 週出勤回数・週稼働日数（例: 週5日, 週4〜5日） */
  weeklyDays?: string;
  tags: string[];
  description?: string;
  publishedAt?: string;
  isManual?: boolean;
}

export interface ParsedPageResult {
  items: JobItem[];
  nextPageUrl?: string;
  totalCount?: number;
}

export type SourceFetchStatus = 'ok' | 'blocked' | 'manual' | 'error';

export interface SourceFetchResult {
  source: JobSource;
  status: SourceFetchStatus;
  httpStatus?: number;
  message?: string;
  items: JobItem[];
  /** ページ内メタデータ等から抽出した全件数（未検出時は取得件数） */
  totalCount?: number;
  /** 実際に取得したページ数 */
  fetchedPages?: number;
  /** 最大ページ数到達などにより未取得の続きページが残っているか */
  hasMorePages?: boolean;
  fetchedAt: string;
}

export interface JobsApiResponse {
  results: SourceFetchResult[];
  items: JobItem[];
  summary: {
    totalSources: number;
    enabledSources: number;
    totalJobs: number;
    reportedTotalJobs: number;
    okSources: number;
    blockedSources: number;
    errorSources: number;
  };
  fetchedAt: string;
}
