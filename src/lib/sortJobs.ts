import { parsePublishedDate } from './dateElapsed';
import type { JobItem } from './types';

export type SortKey = 'registered' | 'price' | 'source' | 'frontend' | 'fullRemote';
export type SortDirection = 'desc' | 'asc';

export interface SortOptionMeta {
  key: SortKey;
  label: string;
  defaultDirection: SortDirection;
  descLabel: string;
  ascLabel: string;
}

export const SORT_OPTIONS: readonly SortOptionMeta[] = [
  {
    key: 'price',
    label: '金額順',
    defaultDirection: 'desc',
    descLabel: '高い順',
    ascLabel: '安い順',
  },
  {
    key: 'registered',
    label: '登録順',
    defaultDirection: 'desc',
    descLabel: '新しい順',
    ascLabel: '古い順',
  },
  {
    key: 'source',
    label: '媒体順',
    defaultDirection: 'asc',
    descLabel: '降順',
    ascLabel: '昇順',
  },
  {
    key: 'frontend',
    label: 'フロントエンド寄り',
    defaultDirection: 'desc',
    descLabel: 'FE寄り優先',
    ascLabel: '非FE優先',
  },
  {
    key: 'fullRemote',
    label: '完全フルリモート',
    defaultDirection: 'desc',
    descLabel: '完全フルリモート優先',
    ascLabel: '出社・条件付き優先',
  },
] as const;

function normalizeNumericText(raw: string): string {
  return raw
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[，]/g, ',')
    .replace(/[．]/g, '.');
}

/**
 * 単価・報酬文字列を円単位の代表値（レンジの場合は上限値）に正規化して返す。
 * 例: "80〜100万円/月" -> 1000000, "〜750,000円／月" -> 750000
 */
export function parseCompensationYen(compensation?: string): number | null {
  if (!compensation) return null;
  const text = normalizeNumericText(compensation);
  const amounts: number[] = [];

  // 「80〜100万円」のようにレンジ末尾のみに「万円」が付く表記を優先抽出
  const manRangeRe = /([\d,]+(?:\.\d+)?)\s*[〜~～\-–—]\s*([\d,]+(?:\.\d+)?)\s*万円/g;
  for (const m of text.matchAll(manRangeRe)) {
    const n1 = Number.parseFloat(m[1].replace(/,/g, ''));
    const n2 = Number.parseFloat(m[2].replace(/,/g, ''));
    if (Number.isFinite(n1) && n1 > 0) amounts.push(Math.round(n1 * 10_000));
    if (Number.isFinite(n2) && n2 > 0) amounts.push(Math.round(n2 * 10_000));
  }

  // 単体または両端に「万円」が付く表記（例: "〜95万円", "75万円〜85万円"）
  const manSingleRe = /([\d,]+(?:\.\d+)?)\s*万円/g;
  for (const m of text.matchAll(manSingleRe)) {
    const n = Number.parseFloat(m[1].replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) amounts.push(Math.round(n * 10_000));
  }

  // 「万円」以外の「円」表記（例: "〜750,000円／月", "600,000円〜900,000円"）
  const strippedMan = text.replace(/[\d,]+(?:\.\d+)?\s*万円/g, '');
  const yenRe = /([\d,]+)\s*円/g;
  for (const m of strippedMan.matchAll(yenRe)) {
    const n = Number.parseInt(m[1].replace(/,/g, ''), 10);
    if (Number.isFinite(n) && n > 0) amounts.push(n);
  }

  if (amounts.length === 0) return null;
  return Math.max(...amounts);
}

function parseTimestamp(raw?: string): number | null {
  const parsed = parsePublishedDate(raw);
  return parsed ? parsed.getTime() : null;
}

const STRONG_FRONTEND_PATTERNS: RegExp[] = [
  /フロントエンド/i,
  /フロント開発|フロント画面|フロント側/,
  /front[\s-]?end/i,
  /マークアップ|uiエンジニア|ui実装/i,
];

const CORE_FRONTEND_TECH_PATTERNS: RegExp[] = [
  /\breact\b/i,
  /\bnext\.?js\b/i,
  /\bvue(?:\.js)?\b/i,
  /\bnuxt(?:\.js)?\b/i,
  /\btypescript\b/i,
  /\bastro\b/i,
  /\bsvelte\b/i,
  /\bangular\b/i,
  /\btailwind(?:css)?\b/i,
  /\b(?:scss|sass|css3?|html5?)\b/i,
  /\b(?:three\.js|webgl|gsap|storybook|vite|webpack|jquery)\b/i,
];

const SECONDARY_FRONTEND_PATTERNS: RegExp[] = [
  /\bjavascript\b/i,
  /\b(?:spa|ssr|pwa|figma)\b/i,
  /ui\/ux|デザインシステム|画面開発|レスポンシブ|web制作/i,
];

const NON_FRONTEND_STRONG_PATTERNS: RegExp[] = [
  /バックエンド|サーバーサイド|back[\s-]?end|server[\s-]?side/i,
  /インフラ|\bsre\b|\bdba\b|\bdevops\b|\bkubernetes\b|\bterraform\b/i,
  /\b(?:sap|abap|cobol|flutter|swift|kotlin|unity)\b/i,
  /組み込み|ファームウェア|機械学習|データサイエンティスト|\bpmo\b/i,
];

const BACKEND_LANG_PATTERNS: RegExp[] = [
  /\bjava\b(?!script)/i,
  /\b(?:php|laravel|ruby|rails|golang|python|django|spring)\b/i,
  /(?:^|[\s/／,、・])go(?:$|[\s/／,、・])/i,
  /c#|\.net/i,
];

/**
 * 案件がフロントエンド寄りかどうかを数値スコア化する（高いほどフロントエンド寄り）
 */
export function getFrontendScore(item: JobItem): number {
  const titleText = item.title || '';
  const bodyText = [...item.tags, item.description || ''].join(' ');

  let score = 0;

  for (const re of STRONG_FRONTEND_PATTERNS) {
    if (re.test(titleText)) score += 5;
    else if (re.test(bodyText)) score += 3;
  }

  for (const re of CORE_FRONTEND_TECH_PATTERNS) {
    if (re.test(titleText)) score += 3;
    else if (re.test(bodyText)) score += 2;
  }

  for (const re of SECONDARY_FRONTEND_PATTERNS) {
    if (re.test(titleText)) score += 2;
    else if (re.test(bodyText)) score += 1;
  }

  for (const re of NON_FRONTEND_STRONG_PATTERNS) {
    if (re.test(titleText)) score -= 3;
    else if (re.test(bodyText)) score -= 1;
  }

  for (const re of BACKEND_LANG_PATTERNS) {
    if (re.test(titleText)) score -= 2;
    else if (re.test(bodyText)) score -= 1;
  }

  return score;
}

export function isFrontendFocused(item: JobItem): boolean {
  return getFrontendScore(item) >= 4;
}

const FULL_REMOTE_RE = /(完全フルリモート|完全リモート|100%\s*リモート|原則フルリモート|フルリモート|full[\s-]?remote)/i;
const GENERAL_REMOTE_RE = /(リモート|在宅|テレワーク)/i;
const NEGATED_ONSITE_RE = /(原則)?(出社なし|出社不要|常駐なし)/g;
const PARTIAL_OR_ONSITE_RE =
  /(一部リモート|一部出社|週\s*[1-5]\s*回?\s*出社|月\s*[1-9]\s*回?\s*出社|ハイブリッド|出社あり|出社必須|出社前提|フル出社|常駐必須|客先常駐|オンサイト)/i;

/**
 * リモート勤務度を 0〜3 で評価する
 * 3: 完全フルリモート / 2: リモート可・一部出社併用 / 1: 記載なし / 0: 出社・常駐中心
 */
export function getFullRemoteLevel(item: JobItem): 0 | 1 | 2 | 3 {
  const rawText = [item.workStyle || '', item.title || '', ...item.tags, item.description || ''].join(' ');
  const sanitized = rawText.replace(NEGATED_ONSITE_RE, '');

  const hasFullRemote = FULL_REMOTE_RE.test(sanitized);
  const hasGeneralRemote = hasFullRemote || GENERAL_REMOTE_RE.test(sanitized);
  const hasPartialOrOnsite = PARTIAL_OR_ONSITE_RE.test(sanitized);

  if (hasFullRemote && !hasPartialOrOnsite) return 3;
  if (hasGeneralRemote) return 2;
  if (hasPartialOrOnsite) return 0;
  return 1;
}

export function isFullRemote(item: JobItem): boolean {
  return getFullRemoteLevel(item) === 3;
}

export interface SortJobsOptions {
  key: SortKey;
  direction?: SortDirection;
}

/**
 * 案件一覧を指定条件で安定ソートして新しい配列を返す
 */
export function sortJobs(items: readonly JobItem[], options: SortJobsOptions): JobItem[] {
  const meta = SORT_OPTIONS.find((opt) => opt.key === options.key);
  const direction: SortDirection = options.direction ?? meta?.defaultDirection ?? 'desc';
  const dir = direction === 'desc' ? -1 : 1;

  const indexed = items.map((item, index) => ({
    item,
    index,
    price: parseCompensationYen(item.compensation),
    timestamp: parseTimestamp(item.publishedAt),
    frontendScore: getFrontendScore(item),
    remoteLevel: getFullRemoteLevel(item),
  }));

  indexed.sort((a, b) => {
    switch (options.key) {
      case 'price': {
        // 金額不明の案件は昇順・降順にかかわらず末尾へ配置
        if (a.price === null && b.price === null) return a.index - b.index;
        if (a.price === null) return 1;
        if (b.price === null) return -1;
        if (a.price !== b.price) return (a.price - b.price) * dir;
        return a.index - b.index;
      }

      case 'registered': {
        if (a.timestamp !== null && b.timestamp !== null && a.timestamp !== b.timestamp) {
          return (a.timestamp - b.timestamp) * dir;
        }
        // タイムスタンプがない場合は取得元から返却された順序（先頭=新着・最新登録）を使用
        return direction === 'desc' ? a.index - b.index : b.index - a.index;
      }

      case 'source': {
        const cmp = a.item.sourceName.localeCompare(b.item.sourceName, 'ja');
        if (cmp !== 0) return cmp * dir;
        return a.index - b.index;
      }

      case 'frontend': {
        if (a.frontendScore !== b.frontendScore) {
          return (a.frontendScore - b.frontendScore) * dir;
        }
        return a.index - b.index;
      }

      case 'fullRemote': {
        if (a.remoteLevel !== b.remoteLevel) {
          return (a.remoteLevel - b.remoteLevel) * dir;
        }
        return a.index - b.index;
      }
    }
  });

  return indexed.map((entry) => entry.item);
}
