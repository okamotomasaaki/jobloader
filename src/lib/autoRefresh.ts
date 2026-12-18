// 自動リロード（6時間間隔）のスケジュール計算と表示整形を行うユーティリティ

/** 自動再取得の間隔（6時間 = 21,600,000ミリ秒） */
export const AUTO_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * 基準時刻から次回の自動再取得予定時刻（UNIXミリ秒）を算出する
 */
export function getNextAutoRefreshAt(
  baseTimeMs: number,
  intervalMs: number = AUTO_REFRESH_INTERVAL_MS
): number {
  return baseTimeMs + Math.max(1_000, intervalMs);
}

/**
 * 次回の自動再取得までの残りミリ秒を算出する（期限到達済みは 0）
 */
export function getRemainingAutoRefreshMs(
  nextRefreshAt: number,
  nowMs: number = Date.now()
): number {
  return Math.max(0, nextRefreshAt - nowMs);
}

/**
 * 現在時刻が次回の自動再取得予定時刻に達しているかを判定する
 */
export function shouldTriggerAutoRefresh(
  nextRefreshAt: number | null,
  nowMs: number = Date.now()
): boolean {
  if (nextRefreshAt === null || !Number.isFinite(nextRefreshAt)) return false;
  return nowMs >= nextRefreshAt;
}

/**
 * ヘッダーに表示する最終更新時刻と次回自動更新時刻のラベルを整形する
 */
export function formatAutoRefreshStatus(
  fetchedAt: string | null,
  nextRefreshAt: number | null,
  fromCache: boolean = false
): string {
  const parts: string[] = [];

  if (fetchedAt) {
    const parsed = new Date(fetchedAt);
    if (!Number.isNaN(parsed.getTime())) {
      parts.push(`最終更新: ${parsed.toLocaleTimeString('ja-JP')}`);
    }
  }

  if (nextRefreshAt !== null && Number.isFinite(nextRefreshAt)) {
    const nextDate = new Date(nextRefreshAt);
    if (!Number.isNaN(nextDate.getTime())) {
      const nextTime = nextDate.toLocaleTimeString('ja-JP', {
        hour: '2-digit',
        minute: '2-digit',
      });
      parts.push(
        fromCache ? `キャッシュ表示・次回自動更新 ${nextTime}` : `6時間ごと自動更新・次回 ${nextTime}`
      );
    }
  }

  return parts.join('（') + (parts.length === 2 ? '）' : '');
}
