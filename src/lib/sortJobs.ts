import { getElapsedDays, parsePublishedDate } from './dateElapsed';
import type { JobItem } from './types';

export type SortKey = 'recommended' | 'registered' | 'price' | 'source' | 'frontend' | 'fullRemote';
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
    key: 'recommended',
    label: 'おすすめ',
    defaultDirection: 'desc',
    descLabel: 'おすすめ順',
    ascLabel: 'おすすめ逆順',
  },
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

function extractCompensationAmountsYen(compensation?: string): number[] {
  if (!compensation) return [];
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

  return amounts;
}

/**
 * 単価・報酬文字列を円単位の代表値（レンジの場合は上限値）に正規化して返す。
 * 例: "80〜100万円/月" -> 1000000, "〜750,000円／月" -> 750000
 */
export function parseCompensationYen(compensation?: string): number | null {
  const amounts = extractCompensationAmountsYen(compensation);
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

const BAD_JOB_CRITICAL_RE =
  /(炎上|火消し|デスマーチ|残業多め|深夜対応|休日出勤|テスターのみ|テスト実行のみ|手動テストのみ|単調作業|データ入力|ヘルプデスク|コールセンター|運用監視のみ|監視オペレーター|保守運用のみ|軽微な修正のみ|バグ修正のみ)/i;

const BAD_JOB_LEGACY_RE =
  /(\bie\s*11\b|internet\s*explorer|\bflash\b|actionscript|\bcobol\b|\bvb6\b|\bdreamweaver\b|jqueryのみ)/i;

const MODERN_MIGRATION_RE =
  /(リプレイス|モダン化|刷新|移行|マイグレーション|\breact\b|\bnext\.?js\b|\bvue(?:\.js)?\b|\bnuxt\b|\btypescript\b|\bastro\b)/i;

const MODERN_TECH_BONUS_RE =
  /(\btypescript\b|\breact\b|\bnext\.?js\b|\bvue(?:\.js)?\b|\bnuxt(?:\.js)?\b|\bastro\b|\bsvelte\b|\btailwind(?:css)?\b|\bgraphql\b|\bvite\b|\bstorybook\b)/i;

const GOOD_PHASE_RE =
  /(新規開発|機能開発|自社サービス|自社プロダクト|アーキテクチャ|デザインシステム|リプレイス|刷新|フロントエンド基盤|技術選定)/i;

const FLEXIBLE_WORK_RE = /(フレックス|裁量|週\s*[34]\s*(?:日|回)|フルフレックス)/i;

const OVERLOAD_ROLE_PATTERNS: RegExp[] = [
  /企画|要件定義/,
  /デザイン|uiデザイン|webデザイン/i,
  /フロントエンド|マークアップ|html|css|react|vue/i,
  /バックエンド|サーバーサイド|api開発|インフラ|aws|gcp/i,
  /テスト|qa|品質管理/i,
  /保守運用|運用保守|ヘルプ|顧客対応/,
  /pm|ディレクション|マネジメント|進行管理/i,
];

const BAD_JOB_MIN_PRICE_YEN = 500_000;
const BAD_JOB_STALE_DAYS = 60;

export interface JobRecommendationResult {
  /** おすすめスコア（高いほどおすすめ） */
  score: number;
  /** クソ案件判定（true の場合「おすすめ」ソート時に非表示） */
  isBadJob: boolean;
  /** クソ案件と判定された理由一覧 */
  badReasons: string[];
}

/**
 * 案件内容から「クソ案件ではないか」と「おすすめ度スコア」を総合評価する
 */
export function evaluateJobRecommendation(
  item: JobItem,
  now: Date = new Date()
): JobRecommendationResult {
  const titleText = item.title || '';
  const descText = item.description || '';
  const fullText = [titleText, item.workStyle || '', ...item.tags, descText].join(' ');
  const badReasons: string[] = [];

  const amounts = extractCompensationAmountsYen(item.compensation);
  const maxPrice = amounts.length > 0 ? Math.max(...amounts) : null;
  const minPrice = amounts.length > 0 ? Math.min(...amounts) : null;
  const remoteLevel = getFullRemoteLevel(item);
  const frontendScore = getFrontendScore(item);
  const elapsedDays = getElapsedDays(item.publishedAt, now);

  // 1. 極端な低単価（上限50万円未満）
  if (maxPrice !== null && maxPrice < BAD_JOB_MIN_PRICE_YEN) {
    badReasons.push('低単価（上限50万円未満）');
  }

  // 2. 釣りレンジ単価（下限45万円未満かつ上下差40万円以上・下限が上限の半分未満）
  if (
    minPrice !== null &&
    maxPrice !== null &&
    minPrice < 450_000 &&
    maxPrice - minPrice >= 400_000 &&
    minPrice / maxPrice < 0.5
  ) {
    badReasons.push('単価レンジが極端に広い');
  }

  // 3. 炎上・単純作業・過重労働系キーワード
  if (BAD_JOB_CRITICAL_RE.test(fullText)) {
    badReasons.push('炎上・単純作業・過重条件の記載あり');
  }

  // 4. モダン刷新ではないレガシー環境固定
  if (BAD_JOB_LEGACY_RE.test(fullText) && !MODERN_MIGRATION_RE.test(fullText)) {
    badReasons.push('レガシー環境固定');
  }

  // 5. リモート不可の出社必須・客先常駐
  if (remoteLevel === 0) {
    badReasons.push('出社必須・客先常駐');
  }

  // 6. 単価に対して業務範囲を過度に丸投げしている案件
  const matchedRoleCount = OVERLOAD_ROLE_PATTERNS.filter((re) => re.test(fullText)).length;
  if (matchedRoleCount >= 5 && maxPrice !== null && maxPrice < 750_000) {
    badReasons.push('業務範囲過多（単価不均衡）');
  }

  // 7. 内容が極端に薄く判断できない案件（説明・タグ・単価がすべて欠如）
  if (descText.trim().length < 20 && item.tags.length === 0 && maxPrice === null) {
    badReasons.push('案件内容の情報不足');
  }

  // 8. 登録から60日以上放置されている古い案件
  if (elapsedDays !== null && elapsedDays >= BAD_JOB_STALE_DAYS) {
    badReasons.push('掲載から60日以上経過');
  }

  // --- おすすめスコア算出（0〜100点スケール） ---
  let score = 0;

  // 単価評価（最大 +30）
  if (maxPrice !== null) {
    if (maxPrice >= 900_000) score += 30;
    else if (maxPrice >= 800_000) score += 24;
    else if (maxPrice >= 700_000) score += 18;
    else if (maxPrice >= 600_000) score += 12;
    else if (maxPrice >= 500_000) score += 6;
  }

  // リモート・柔軟な働き方（最大 +25）
  if (remoteLevel === 3) score += 22;
  else if (remoteLevel === 2) score += 11;
  if (FLEXIBLE_WORK_RE.test(fullText)) score += 3;

  // フロントエンド適合度＋モダン技術（最大 +25）
  score += Math.max(-10, Math.min(20, frontendScore * 2));
  if (MODERN_TECH_BONUS_RE.test(fullText)) score += 5;

  // 内容の具体性・開発フェーズ（最大 +12）
  if (descText.trim().length >= 100) score += 5;
  else if (descText.trim().length >= 40) score += 2;
  if (GOOD_PHASE_RE.test(fullText)) score += 7;

  // 新着鮮度（最大 +8 / 古めは減点）
  if (elapsedDays !== null) {
    if (elapsedDays <= 7) score += 8;
    else if (elapsedDays <= 14) score += 5;
    else if (elapsedDays <= 30) score += 2;
    else score -= 5;
  }

  // クソ案件該当時はスコアを減点して視認しやすくする
  if (badReasons.length > 0) {
    score -= badReasons.length * 25;
  }

  const normalizedScore = Math.max(0, Math.min(100, Math.round(score)));

  return {
    score: normalizedScore,
    isBadJob: badReasons.length > 0,
    badReasons,
  };
}

/**
 * 案件がクソ案件（おすすめ非表示対象）かどうかを返す
 */
export function isBadJob(item: JobItem, now: Date = new Date()): boolean {
  return evaluateJobRecommendation(item, now).isBadJob;
}

export interface SortJobsOptions {
  key: SortKey;
  direction?: SortDirection;
  now?: Date;
}

/**
 * 案件一覧を指定条件で安定ソートして新しい配列を返す。
 * key === 'recommended' の場合はクソ案件を自動除外した上でおすすめ順に並び替える。
 */
export function sortJobs(items: readonly JobItem[], options: SortJobsOptions): JobItem[] {
  const meta = SORT_OPTIONS.find((opt) => opt.key === options.key);
  const direction: SortDirection = options.direction ?? meta?.defaultDirection ?? 'desc';
  const dir = direction === 'desc' ? -1 : 1;
  const now = options.now ?? new Date();

  const indexed = items.map((item, index) => {
    const rec = evaluateJobRecommendation(item, now);
    return {
      item,
      index,
      price: parseCompensationYen(item.compensation),
      timestamp: parseTimestamp(item.publishedAt),
      frontendScore: getFrontendScore(item),
      remoteLevel: getFullRemoteLevel(item),
      recommendationScore: rec.score,
      isBad: rec.isBadJob,
    };
  });

  const target =
    options.key === 'recommended' ? indexed.filter((entry) => !entry.isBad) : indexed;

  target.sort((a, b) => {
    switch (options.key) {
      case 'recommended': {
        if (a.recommendationScore !== b.recommendationScore) {
          return (a.recommendationScore - b.recommendationScore) * dir;
        }
        return a.index - b.index;
      }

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

  return target.map((entry) => entry.item);
}
