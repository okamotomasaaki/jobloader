import { isClosedJobItem } from '../closedJob';
import { validateExternalUrl } from '../storage';
import type { JobItem, JobSource, JobsApiResponse, SourceFetchResult } from '../types';
import { parseHtmlPage } from './htmlAdapter';
import { parseJsonPage } from './jsonAdapter';
import { parseRssFeed } from './rssAdapter';

const REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_PAGES = 20;
const HARD_MAX_PAGES = 50;
const DEFAULT_PAGE_DELAY_MS = 200;

export interface FetchSourceOptions {
  fetchImpl?: typeof fetch;
  pageDelayMs?: number;
}

function normalizeStartUrl(rawUrl: string, fetchAllPages: boolean): string {
  if (!fetchAllPages) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const pageParam = parsed.searchParams.get('page');
    if (pageParam && Number.parseInt(pageParam, 10) > 1) {
      parsed.searchParams.set('page', '1');
      return parsed.toString();
    }
  } catch {
    // ignore
  }
  return rawUrl;
}

function clampMaxPages(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_PAGES;
  return Math.max(1, Math.min(HARD_MAX_PAGES, Math.floor(value)));
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 単一の登録URLから仕事一覧を取得する。
 * fetchAllPages が有効（既定）の場合はページネーションを辿り、全件（最大 maxPages ページ）と全件数を取得する。
 * アクセス制御（401/403/429 等）や規約上の制限を回避・突破せず、
 * ブロック時は明示的に status: 'blocked' を返却する。
 */
export async function fetchSourceJobs(
  source: JobSource,
  options: FetchSourceOptions = {}
): Promise<SourceFetchResult> {
  const fetchedAt = new Date().toISOString();
  const fetchImpl = options.fetchImpl ?? fetch;
  const pageDelayMs = options.pageDelayMs ?? DEFAULT_PAGE_DELAY_MS;

  if (source.type === 'manual') {
    return {
      source,
      status: 'manual',
      message: '手動管理モードに設定されています（自動取得は行いません）。',
      items: [],
      totalCount: 0,
      fetchedPages: 0,
      hasMorePages: false,
      fetchedAt,
    };
  }

  const fetchAllPages = source.fetchAllPages !== false;
  const maxPages = fetchAllPages ? clampMaxPages(source.maxPages) : 1;

  const initialValidation = validateExternalUrl(source.url);
  if (!initialValidation.valid || !initialValidation.normalized) {
    return {
      source,
      status: 'error',
      message: initialValidation.reason || 'URLが不正です。',
      items: [],
      fetchedAt,
    };
  }

  let currentUrl: string | undefined = normalizeStartUrl(initialValidation.normalized, fetchAllPages);
  const visitedUrls = new Set<string>();
  const seenItemKeys = new Set<string>();
  const collectedItems: JobItem[] = [];

  let fetchedPages = 0;
  let detectedTotalCount: number | undefined;
  let lastHttpStatus: number | undefined;
  let partialNotice: string | undefined;
  let hasMorePages = false;

  try {
    while (currentUrl && fetchedPages < maxPages) {
      if (visitedUrls.has(currentUrl)) break;
      visitedUrls.add(currentUrl);

      const pageCheck = validateExternalUrl(currentUrl);
      if (!pageCheck.valid || !pageCheck.normalized) break;

      if (fetchedPages > 0) {
        await sleep(pageDelayMs);
      }

      const response = await fetchImpl(pageCheck.normalized, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          Accept: 'application/json, application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.9',
          'User-Agent': 'JobLoader/1.0 (+local-aggregator)',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      lastHttpStatus = response.status;

      if (response.status === 401 || response.status === 403 || response.status === 429) {
        if (fetchedPages === 0) {
          return {
            source,
            status: 'blocked',
            httpStatus: response.status,
            message: `HTTP ${response.status}（アクセス制限・WAF等）により自動取得がブロックされました。外部リンクから直接閲覧するか、手動インポート機能をご利用ください。`,
            items: [],
            fetchedPages: 0,
            fetchedAt,
          };
        }
        partialNotice = `${fetchedPages + 1}ページ目でアクセス制限（HTTP ${response.status}）を受けたため取得を中断しました。`;
        hasMorePages = true;
        break;
      }

      if (!response.ok) {
        if (fetchedPages === 0) {
          return {
            source,
            status: 'error',
            httpStatus: response.status,
            message: `HTTP ${response.status} ${response.statusText} で取得に失敗しました。`,
            items: [],
            fetchedPages: 0,
            fetchedAt,
          };
        }
        partialNotice = `${fetchedPages + 1}ページ目の取得に失敗したため（HTTP ${response.status}）、取得済み分のみ表示しています。`;
        hasMorePages = true;
        break;
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const body = await response.text();
      const trimmed = body.trim();
      fetchedPages += 1;

      let pageItems: JobItem[] = [];
      let nextPageUrl: string | undefined;

      if (
        source.type === 'json' ||
        (source.type === 'auto' &&
          (contentType.includes('application/json') || trimmed.startsWith('{') || trimmed.startsWith('[')))
      ) {
        const parsed = parseJsonPage(body, source, pageCheck.normalized);
        pageItems = parsed.items;
        nextPageUrl = parsed.nextPageUrl;
        if (detectedTotalCount === undefined && parsed.totalCount !== undefined) {
          detectedTotalCount = parsed.totalCount;
        }
      } else if (
        source.type === 'rss' ||
        (source.type === 'auto' &&
          (contentType.includes('xml') ||
            contentType.includes('rss') ||
            contentType.includes('atom') ||
            /^<\?xml|<rss|<feed/i.test(trimmed)))
      ) {
        pageItems = parseRssFeed(body, source);
        nextPageUrl = undefined;
      } else {
        const parsed = parseHtmlPage(body, source, pageCheck.normalized);
        pageItems = parsed.items;
        nextPageUrl = parsed.nextPageUrl;
        if (detectedTotalCount === undefined && parsed.totalCount !== undefined) {
          detectedTotalCount = parsed.totalCount;
        }
      }

      let addedOnThisPage = 0;
      for (const item of pageItems) {
        if (isClosedJobItem(item)) continue;
        const dedupeKey = `${item.url}::${item.title}`;
        if (seenItemKeys.has(dedupeKey)) continue;
        seenItemKeys.add(dedupeKey);
        collectedItems.push(item);
        addedOnThisPage += 1;
      }

      if (!fetchAllPages || !nextPageUrl || visitedUrls.has(nextPageUrl)) {
        if (!fetchAllPages && nextPageUrl) {
          hasMorePages = true;
        }
        break;
      }

      // ページ送りしても新規アイテムが0件だった場合は無限巡回を避けて終了
      if (addedOnThisPage === 0) {
        break;
      }

      if (fetchedPages >= maxPages) {
        hasMorePages = true;
        partialNotice = `上限ページ数（${maxPages}ページ）に到達したため取得を終了しました。`;
        break;
      }

      currentUrl = nextPageUrl;
    }

    const totalCount =
      detectedTotalCount !== undefined
        ? Math.max(detectedTotalCount, collectedItems.length)
        : collectedItems.length;

    let message = partialNotice;
    if (!message && collectedItems.length === 0) {
      message =
        'ページは取得できましたが、案件要素を検出できませんでした（CSSセレクタ指定をお試しください）。';
    }

    return {
      source,
      status: 'ok',
      httpStatus: lastHttpStatus,
      message,
      items: collectedItems,
      totalCount,
      fetchedPages,
      hasMorePages,
      fetchedAt,
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : '不明な通信エラーが発生しました。';
    if (collectedItems.length > 0) {
      return {
        source,
        status: 'ok',
        httpStatus: lastHttpStatus,
        message: `${fetchedPages}ページまで取得後、通信エラーにより中断しました: ${errorMessage}`,
        items: collectedItems,
        totalCount: detectedTotalCount ?? collectedItems.length,
        fetchedPages,
        hasMorePages: true,
        fetchedAt,
      };
    }

    return {
      source,
      status: 'error',
      message: `取得中にエラーが発生しました: ${errorMessage}`,
      items: [],
      fetchedPages,
      fetchedAt,
    };
  }
}

/**
 * すべての有効なURLから並列取得し、手動インポート案件とマージして返す
 */
export async function fetchAllJobs(
  sources: JobSource[],
  manualJobs: JobItem[]
): Promise<JobsApiResponse> {
  const fetchedAt = new Date().toISOString();
  const enabledSources = sources.filter((s) => s.enabled);

  const results = await Promise.all(
    enabledSources.map(async (source) => {
      const result = await fetchSourceJobs(source);
      const sourceManualItems = manualJobs.filter((j) => j.sourceId === source.id);
      if (sourceManualItems.length > 0) {
        const mergedItems = [...sourceManualItems, ...result.items];
        return {
          ...result,
          items: mergedItems,
          totalCount: Math.max(result.totalCount ?? 0, mergedItems.length),
        };
      }
      return result;
    })
  );

  // 削除済みソースや未紐付けの手動登録案件も失われないよう合算
  const enabledIds = new Set(enabledSources.map((s) => s.id));
  const orphanManualJobs = manualJobs.filter((j) => !enabledIds.has(j.sourceId));

  const allItems = [
    ...results.flatMap((r) => r.items),
    ...orphanManualJobs,
  ];

  const reportedTotalJobs =
    results.reduce((sum, r) => sum + Math.max(r.totalCount ?? 0, r.items.length), 0) +
    orphanManualJobs.length;

  return {
    results,
    items: allItems,
    summary: {
      totalSources: sources.length,
      enabledSources: enabledSources.length,
      totalJobs: allItems.length,
      reportedTotalJobs,
      okSources: results.filter((r) => r.status === 'ok').length,
      blockedSources: results.filter((r) => r.status === 'blocked').length,
      errorSources: results.filter((r) => r.status === 'error').length,
    },
    fetchedAt,
  };
}
