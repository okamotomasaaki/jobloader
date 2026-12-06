export type ElapsedTone = 'fresh' | 'recent' | 'normal' | 'old';

export interface ElapsedDisplay {
  days: number;
  label: string;
  dateText: string;
  tooltip: string;
  tone: ElapsedTone;
}

const MS_PER_DAY = 86_400_000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * 指定日時を Asia/Tokyo (UTC+9) 基準の「その日の 00:00:00 (仮想UTCエポック)」に変換する
 */
function toJstDayIndex(date: Date): number {
  const jstMs = date.getTime() + JST_OFFSET_MS;
  return Math.floor(jstMs / MS_PER_DAY);
}

/**
 * JST基準で YYYY/MM/DD 文字列へ整形する
 */
export function formatJstDate(date: Date): string {
  const jst = new Date(date.getTime() + JST_OFFSET_MS);
  const y = jst.getUTCFullYear();
  const m = String(jst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(jst.getUTCDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

/**
 * ISO文字列・RSS pubDate・日本語日付・相対表記（○日前 等）を Date に正規化する
 */
export function parsePublishedDate(raw?: string, now: Date = new Date()): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. 日本語の相対表記（例: 今日 / 本日 / 昨日 / 3日前 / 2週間前 / 1ヶ月前 / 5時間前）
  if (/^(今日|本日)$/.test(trimmed)) {
    return new Date(now.getTime());
  }
  if (/^昨日$/.test(trimmed)) {
    return new Date(now.getTime() - MS_PER_DAY);
  }
  const hoursAgo = trimmed.match(/^(\d+)\s*時間前$/);
  if (hoursAgo) {
    const h = Number.parseInt(hoursAgo[1], 10);
    if (Number.isFinite(h) && h >= 0) {
      return new Date(now.getTime() - h * 3_600_000);
    }
  }
  const daysAgo = trimmed.match(/^(\d+)\s*日前$/);
  if (daysAgo) {
    const d = Number.parseInt(daysAgo[1], 10);
    if (Number.isFinite(d) && d >= 0) {
      return new Date(now.getTime() - d * MS_PER_DAY);
    }
  }
  const weeksAgo = trimmed.match(/^(\d+)\s*週間前$/);
  if (weeksAgo) {
    const w = Number.parseInt(weeksAgo[1], 10);
    if (Number.isFinite(w) && w >= 0) {
      return new Date(now.getTime() - w * 7 * MS_PER_DAY);
    }
  }
  const monthsAgo = trimmed.match(/^(\d+)\s*(?:ヶ月|か月|カ月|ケ月)前$/);
  if (monthsAgo) {
    const m = Number.parseInt(monthsAgo[1], 10);
    if (Number.isFinite(m) && m >= 0) {
      return new Date(now.getTime() - m * 30 * MS_PER_DAY);
    }
  }

  // 2. 日付のみ表記（YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD / YYYY年M月D日）は JST 00:00 として扱う
  const dateOnly = trimmed.match(/^(\d{4})\s*[./\-年]\s*(\d{1,2})\s*[./\-月]\s*(\d{1,2})\s*日?$/);
  if (dateOnly) {
    const year = Number.parseInt(dateOnly[1], 10);
    const month = Number.parseInt(dateOnly[2], 10);
    const day = Number.parseInt(dateOnly[3], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const utcMs = Date.UTC(year, month - 1, day) - JST_OFFSET_MS;
      const parsed = new Date(utcMs);
      if (Number.isFinite(parsed.getTime())) {
        return parsed;
      }
    }
  }

  // 3. 標準日時文字列（ISO 8601 / RFC 2822 等）
  const normalized = trimmed.replace(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/, '$1-$2-$3');
  const ts = Date.parse(normalized);
  if (Number.isFinite(ts)) {
    return new Date(ts);
  }

  return null;
}

/**
 * 登録日から現在（JSTカレンダー日基準）までの経過日数を返す
 */
export function getElapsedDays(raw?: string, now: Date = new Date()): number | null {
  const published = parsePublishedDate(raw, now);
  if (!published) return null;

  const diff = toJstDayIndex(now) - toJstDayIndex(published);
  return diff < 0 ? 0 : diff;
}

/**
 * カード右肩に表示する経過日数バッジ情報を生成する
 */
export function formatElapsedDays(raw?: string, now: Date = new Date()): ElapsedDisplay | null {
  const published = parsePublishedDate(raw, now);
  if (!published) return null;

  const days = Math.max(0, toJstDayIndex(now) - toJstDayIndex(published));
  const dateText = formatJstDate(published);
  const label = days === 0 ? '本日（0日）' : `${days}日経過`;
  const tooltip =
    days === 0
      ? `登録日: ${dateText}（本日登録・0日経過）`
      : `登録日: ${dateText}（登録から${days}日経過）`;

  let tone: ElapsedTone;
  if (days <= 3) {
    tone = 'fresh';
  } else if (days <= 14) {
    tone = 'recent';
  } else if (days <= 30) {
    tone = 'normal';
  } else {
    tone = 'old';
  }

  return {
    days,
    label,
    dateText,
    tooltip,
    tone,
  };
}
