// ダッシュボード取得データのクライアント側キャッシュ（6時間TTL）を管理するユーティリティ

import { AUTO_REFRESH_INTERVAL_MS } from './autoRefresh';
import type { JobItem, JobSource, SourceFetchResult } from './types';

/** localStorage の保存キー */
export const DASHBOARD_CACHE_STORAGE_KEY = 'jobloader_dashboard_cache_v1';

/** キャッシュ有効期間（6時間 = 21,600,000ミリ秒） */
export const DASHBOARD_CACHE_TTL_MS = AUTO_REFRESH_INTERVAL_MS;

const CACHE_SCHEMA_VERSION = 1;

export interface CachedDashboardSnapshot {
  version: number;
  cachedAt: number;
  fetchedAt: string | null;
  reportedTotalJobs: number;
  sources: JobSource[];
  results: SourceFetchResult[];
  items: JobItem[];
}

/**
 * ダッシュボードデータを保存用にシリアライズする
 * results 内の items はトップレベル items と重複するため空配列にして容量を約半分に抑える
 */
export function serializeDashboardCache(
  snapshot: Omit<CachedDashboardSnapshot, 'version'>
): string {
  const compactResults: SourceFetchResult[] = snapshot.results.map((result) => ({
    ...result,
    items: [],
  }));

  const payload: CachedDashboardSnapshot = {
    version: CACHE_SCHEMA_VERSION,
    cachedAt: snapshot.cachedAt,
    fetchedAt: snapshot.fetchedAt,
    reportedTotalJobs: snapshot.reportedTotalJobs,
    sources: snapshot.sources,
    results: compactResults,
    items: snapshot.items,
  };

  return JSON.stringify(payload);
}

/**
 * localStorage から読み込んだキャッシュJSONを安全に復元する
 * 省略された results[].items は items 配列から sourceId ごとに再構築する
 */
export function parseDashboardCache(raw: string | null): CachedDashboardSnapshot | null {
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<CachedDashboardSnapshot> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.version !== CACHE_SCHEMA_VERSION) return null;
    if (typeof parsed.cachedAt !== 'number' || !Number.isFinite(parsed.cachedAt) || parsed.cachedAt <= 0) {
      return null;
    }
    if (!Array.isArray(parsed.sources) || !Array.isArray(parsed.results) || !Array.isArray(parsed.items)) {
      return null;
    }

    const itemsBySourceId = new Map<string, JobItem[]>();
    for (const item of parsed.items) {
      const list = itemsBySourceId.get(item.sourceId);
      if (list) {
        list.push(item);
      } else {
        itemsBySourceId.set(item.sourceId, [item]);
      }
    }

    const hydratedResults: SourceFetchResult[] = parsed.results.map((result) => ({
      ...result,
      items:
        Array.isArray(result.items) && result.items.length > 0
          ? result.items
          : (itemsBySourceId.get(result.source?.id) ?? []),
    }));

    return {
      version: CACHE_SCHEMA_VERSION,
      cachedAt: parsed.cachedAt,
      fetchedAt: typeof parsed.fetchedAt === 'string' ? parsed.fetchedAt : null,
      reportedTotalJobs:
        typeof parsed.reportedTotalJobs === 'number' && Number.isFinite(parsed.reportedTotalJobs)
          ? parsed.reportedTotalJobs
          : parsed.items.length,
      sources: parsed.sources,
      results: hydratedResults,
      items: parsed.items,
    };
  } catch {
    return null;
  }
}

/**
 * キャッシュのタイムスタンプが有効期間内（6時間未満）かを判定する
 * 6時間以上経過している場合や不正な未来時刻の場合は false（再取得対象）を返す
 */
export function isDashboardCacheFresh(
  cache: Pick<CachedDashboardSnapshot, 'cachedAt'> | null,
  nowMs: number = Date.now(),
  ttlMs: number = DASHBOARD_CACHE_TTL_MS
): boolean {
  if (!cache || typeof cache.cachedAt !== 'number' || !Number.isFinite(cache.cachedAt)) {
    return false;
  }
  const ageMs = nowMs - cache.cachedAt;
  return ageMs >= -60_000 && ageMs < ttlMs;
}
