// クリック済み（閲覧済み）案件のキー正規化と保存データ管理を行うユーティリティ

/** localStorage の保存キー */
export const CLICKED_JOBS_STORAGE_KEY = 'jobloader_clicked_jobs_v1';

/** localStorage に保持する最大件数（古い履歴から順に削除） */
export const CLICKED_JOBS_MAX_ENTRIES = 2_000;

/**
 * 案件URL（無効・空の場合はID）からクリック履歴用の一意キーを生成する
 */
export function getJobClickKey(rawUrl: string, fallbackId?: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed && trimmed !== '#') {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        parsed.hash = '';
        return parsed.toString();
      }
    } catch {
      // 無効URLはフォールバックIDを使用
    }
  }
  const id = fallbackId?.trim();
  return id ? `id:${id}` : '';
}

/**
 * localStorage から読み込んだJSON文字列を安全にパースする
 */
export function parseClickedJobs(raw: string | null): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const cleaned: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (key && typeof value === 'number' && Number.isFinite(value) && value > 0) {
        cleaned[key] = value;
      }
    }
    return cleaned;
  } catch {
    return {};
  }
}

/**
 * 指定キーをクリック済みとして記録し、上限超過時は古い順に削除した新しいマップを返す
 */
export function recordClickedJob(
  current: Record<string, number>,
  key: string,
  nowMs: number = Date.now(),
  maxEntries: number = CLICKED_JOBS_MAX_ENTRIES
): Record<string, number> {
  if (!key) return { ...current };
  const next: Record<string, number> = {
    ...current,
    [key]: nowMs,
  };
  const keys = Object.keys(next);
  if (keys.length > maxEntries) {
    keys.sort((a, b) => next[a] - next[b]);
    for (const oldKey of keys.slice(0, keys.length - maxEntries)) {
      delete next[oldKey];
    }
  }
  return next;
}

/**
 * 指定キーがクリック済みかどうかを判定する
 */
export function isJobClicked(clickedMap: Record<string, number>, key: string): boolean {
  return Boolean(key && typeof clickedMap[key] === 'number');
}
