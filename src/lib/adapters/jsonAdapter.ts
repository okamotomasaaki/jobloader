import crypto from 'node:crypto';
import { isClosedJobItem, isClosedJsonRecord } from '../closedJob';
import type { JobItem, JobSource, ParsedPageResult } from '../types';

function makeId(sourceId: string, url: string, title: string): string {
  const hash = crypto.createHash('sha1').update(`${sourceId}:${url}:${title}`).digest('hex').slice(0, 12);
  return `${sourceId}-${hash}`;
}

function asString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (typeof value === 'number') {
    return String(value);
  }
  return undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return undefined;
}

function extractTags(record: Record<string, unknown>): string[] {
  const candidates = [record.tags, record.skills, record.languages, record.categories, record.keywords];
  const tags: string[] = [];

  for (const cand of candidates) {
    if (Array.isArray(cand)) {
      for (const entry of cand) {
        if (typeof entry === 'string' && entry.trim()) {
          tags.push(entry.trim());
        } else if (entry && typeof entry === 'object') {
          const obj = entry as Record<string, unknown>;
          const label = asString(obj.name) || asString(obj.label) || asString(obj.title);
          if (label) tags.push(label);
        }
      }
    } else if (typeof cand === 'string') {
      for (const part of cand.split(/[,、/]/)) {
        const trimmed = part.trim();
        if (trimmed) tags.push(trimmed);
      }
    }
  }

  return Array.from(new Set(tags)).slice(0, 12);
}

function resolveUrl(raw: string | undefined, baseUrl: string): string {
  if (!raw) return baseUrl;
  try {
    return new URL(raw, baseUrl).toString();
  } catch {
    return baseUrl;
  }
}

function extractRecords(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return payload.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
  }

  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    const arrayKeys = ['items', 'jobs', 'works', 'data', 'results', 'entries', 'posts', 'list'];
    for (const key of arrayKeys) {
      if (Array.isArray(obj[key])) {
        return (obj[key] as unknown[]).filter(
          (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object')
        );
      }
    }
  }

  return [];
}

function extractJsonPagination(
  payload: unknown,
  currentUrl: string
): { nextPageUrl?: string; totalCount?: number } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {};
  }

  const root = payload as Record<string, unknown>;
  const meta =
    (root.meta && typeof root.meta === 'object' ? (root.meta as Record<string, unknown>) : undefined) ||
    (root.pagination && typeof root.pagination === 'object'
      ? (root.pagination as Record<string, unknown>)
      : undefined) ||
    root;
  const links =
    root.links && typeof root.links === 'object' ? (root.links as Record<string, unknown>) : undefined;

  const totalCount =
    asNumber(root.total_count) ??
    asNumber(root.totalCount) ??
    asNumber(root.total) ??
    asNumber(root.total_items) ??
    asNumber(meta.total_count) ??
    asNumber(meta.totalCount) ??
    asNumber(meta.total) ??
    asNumber(meta.count);

  const directNext =
    asString(root.next) ||
    asString(root.next_url) ||
    asString(root.next_page_url) ||
    asString(root.nextPageUrl) ||
    asString(meta.next) ||
    asString(meta.next_url) ||
    asString(meta.next_page_url) ||
    asString(meta.nextPageUrl) ||
    asString(links?.next);

  if (directNext) {
    try {
      const current = new URL(currentUrl);
      const resolved = new URL(directNext, currentUrl);
      if (resolved.origin === current.origin && resolved.toString() !== current.toString()) {
        return { nextPageUrl: resolved.toString(), totalCount };
      }
    } catch {
      // 無効URLは無視
    }
  }

  const currentPage =
    asNumber(root.current_page) ??
    asNumber(root.page) ??
    asNumber(meta.current_page) ??
    asNumber(meta.page);
  const totalPages =
    asNumber(root.total_pages) ??
    asNumber(root.totalPages) ??
    asNumber(root.last_page) ??
    asNumber(meta.total_pages) ??
    asNumber(meta.totalPages) ??
    asNumber(meta.last_page);

  if (currentPage !== undefined && totalPages !== undefined && currentPage < totalPages) {
    try {
      const nextUrl = new URL(currentUrl);
      nextUrl.searchParams.set('page', String(currentPage + 1));
      return { nextPageUrl: nextUrl.toString(), totalCount };
    } catch {
      // ignore
    }
  }

  return { totalCount };
}

/**
 * JSON APIレスポンスから仕事一覧・ページネーション・全件数を抽出する
 */
export function parseJsonPage(
  jsonText: string,
  source: JobSource,
  pageUrl: string = source.url
): ParsedPageResult {
  const parsed = JSON.parse(jsonText) as unknown;
  const records = extractRecords(parsed);
  const { nextPageUrl, totalCount } = extractJsonPagination(parsed, pageUrl);
  const items: JobItem[] = [];

  for (const record of records) {
    if (isClosedJsonRecord(record)) continue;

    const title =
      asString(record.title) ||
      asString(record.name) ||
      asString(record.job_title) ||
      asString(record.position);
    if (!title) continue;

    const rawUrl =
      asString(record.url) ||
      asString(record.link) ||
      asString(record.href) ||
      asString(record.permalink);
    const url = resolveUrl(rawUrl, pageUrl);

    const company =
      asString(record.company) ||
      asString(record.company_name) ||
      asString(record.organization) ||
      (record.company && typeof record.company === 'object'
        ? asString((record.company as Record<string, unknown>).name)
        : undefined);

    const compensation =
      asString(record.compensation) ||
      asString(record.price) ||
      asString(record.unit_price) ||
      asString(record.salary) ||
      asString(record.reward) ||
      asString(record.budget);

    const workStyle =
      asString(record.workStyle) ||
      asString(record.work_style) ||
      asString(record.remote_type);

    const location =
      asString(record.location) ||
      asString(record.work_location) ||
      asString(record.workplace) ||
      asString(record.area) ||
      asString(record.nearest_station) ||
      asString(record.station);

    const weeklyDays =
      asString(record.weeklyDays) ||
      asString(record.weekly_days) ||
      asString(record.work_days) ||
      asString(record.working_days) ||
      asString(record.attendance_days);

    const description = (
      asString(record.description) ||
      asString(record.summary) ||
      asString(record.excerpt) ||
      ''
    ).slice(0, 240);

    const publishedAt =
      asString(record.publishedAt) ||
      asString(record.published_at) ||
      asString(record.created_at) ||
      asString(record.updated_at);

    const item: JobItem = {
      id: makeId(source.id, url, title),
      sourceId: source.id,
      sourceName: source.name,
      title,
      url,
      company,
      compensation,
      workStyle,
      location,
      weeklyDays,
      tags: extractTags(record),
      description: description || undefined,
      publishedAt,
    };
    if (!isClosedJobItem(item)) {
      items.push(item);
    }
  }

  return { items, nextPageUrl, totalCount };
}

/**
 * 後方互換用: 案件配列のみ返すラッパー
 */
export function parseJsonJobs(jsonText: string, source: JobSource): JobItem[] {
  return parseJsonPage(jsonText, source).items;
}
