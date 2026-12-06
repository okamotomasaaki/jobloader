import type { APIRoute } from 'astro';
import { extractDetailMetadataFromHtml } from '@/lib/adapters/htmlAdapter';
import { validateExternalUrl } from '@/lib/storage';

const MAX_URLS_PER_REQUEST = 12;
const CONCURRENCY = 4;
const REQUEST_TIMEOUT_MS = 6_000;
const CACHE_TTL_FOUND_MS = 12 * 60 * 60 * 1000;
const CACHE_TTL_MISS_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 2_000;

export interface ResolvedJobDetail {
  publishedAt: string | null;
  weeklyDays: string | null;
  location: string | null;
}

interface CacheEntry {
  detail: ResolvedJobDetail;
  expiresAt: number;
}

const detailCache = new Map<string, CacheEntry>();

const EMPTY_DETAIL: ResolvedJobDetail = {
  publishedAt: null,
  weeklyDays: null,
  location: null,
};

function getCachedDetail(url: string, now: number): ResolvedJobDetail | undefined {
  const entry = detailCache.get(url);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    detailCache.delete(url);
    return undefined;
  }
  return entry.detail;
}

function setCachedDetail(url: string, detail: ResolvedJobDetail, now: number): void {
  if (detailCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = detailCache.keys().next().value;
    if (oldestKey) detailCache.delete(oldestKey);
  }
  const hasAny = Boolean(detail.publishedAt || detail.weeklyDays || detail.location);
  const ttl = hasAny ? CACHE_TTL_FOUND_MS : CACHE_TTL_MISS_MS;
  detailCache.set(url, { detail, expiresAt: now + ttl });
}

async function resolveDetailMetadata(url: string): Promise<ResolvedJobDetail> {
  const now = Date.now();
  const cached = getCachedDetail(url, now);
  if (cached !== undefined) return cached;

  const check = validateExternalUrl(url);
  if (!check.valid || !check.normalized) {
    return EMPTY_DETAIL;
  }

  try {
    const res = await fetch(check.normalized, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        Accept: 'text/html,application/xhtml+xml;q=0.9',
        'User-Agent': 'JobLoader/1.0 (+local-aggregator)',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      setCachedDetail(url, EMPTY_DETAIL, now);
      return EMPTY_DETAIL;
    }

    const html = await res.text();
    const extracted = extractDetailMetadataFromHtml(html);
    const detail: ResolvedJobDetail = {
      publishedAt: extracted.publishedAt ?? null,
      weeklyDays: extracted.weeklyDays ?? null,
      location: extracted.location ?? null,
    };
    setCachedDetail(url, detail, now);
    return detail;
  } catch {
    setCachedDetail(url, EMPTY_DETAIL, now);
    return EMPTY_DETAIL;
  }
}

export const POST: APIRoute = async ({ request }) => {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'JSONボディが不正です。' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  const rawUrls =
    payload && typeof payload === 'object' && Array.isArray((payload as { urls?: unknown }).urls)
      ? ((payload as { urls: unknown[] }).urls.filter((u): u is string => typeof u === 'string'))
      : [];

  const uniqueUrls = Array.from(new Set(rawUrls.map((u) => u.trim()).filter(Boolean))).slice(
    0,
    MAX_URLS_PER_REQUEST
  );

  const dates: Record<string, string | null> = {};
  const details: Record<string, ResolvedJobDetail> = {};
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < uniqueUrls.length) {
      const idx = cursor;
      cursor += 1;
      const targetUrl = uniqueUrls[idx];
      const resolved = await resolveDetailMetadata(targetUrl);
      details[targetUrl] = resolved;
      dates[targetUrl] = resolved.publishedAt;
    }
  }

  const workerCount = Math.min(CONCURRENCY, uniqueUrls.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return new Response(JSON.stringify({ dates, details }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
};
