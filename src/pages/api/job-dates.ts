import type { APIRoute } from 'astro';
import { extractPublishedAtFromDetailHtml } from '@/lib/adapters/htmlAdapter';
import { validateExternalUrl } from '@/lib/storage';

const MAX_URLS_PER_REQUEST = 12;
const CONCURRENCY = 4;
const REQUEST_TIMEOUT_MS = 6_000;
const CACHE_TTL_FOUND_MS = 12 * 60 * 60 * 1000;
const CACHE_TTL_MISS_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 2_000;

interface CacheEntry {
  publishedAt: string | null;
  expiresAt: number;
}

const dateCache = new Map<string, CacheEntry>();

function getCachedDate(url: string, now: number): string | null | undefined {
  const entry = dateCache.get(url);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    dateCache.delete(url);
    return undefined;
  }
  return entry.publishedAt;
}

function setCachedDate(url: string, publishedAt: string | null, now: number): void {
  if (dateCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = dateCache.keys().next().value;
    if (oldestKey) dateCache.delete(oldestKey);
  }
  const ttl = publishedAt ? CACHE_TTL_FOUND_MS : CACHE_TTL_MISS_MS;
  dateCache.set(url, { publishedAt, expiresAt: now + ttl });
}

async function resolveDetailDate(url: string): Promise<string | null> {
  const now = Date.now();
  const cached = getCachedDate(url, now);
  if (cached !== undefined) return cached;

  const check = validateExternalUrl(url);
  if (!check.valid || !check.normalized) {
    return null;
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
      setCachedDate(url, null, now);
      return null;
    }

    const html = await res.text();
    const publishedAt = extractPublishedAtFromDetailHtml(html) ?? null;
    setCachedDate(url, publishedAt, now);
    return publishedAt;
  } catch {
    setCachedDate(url, null, now);
    return null;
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
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < uniqueUrls.length) {
      const idx = cursor;
      cursor += 1;
      const targetUrl = uniqueUrls[idx];
      dates[targetUrl] = await resolveDetailDate(targetUrl);
    }
  }

  const workerCount = Math.min(CONCURRENCY, uniqueUrls.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return new Response(JSON.stringify({ dates }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
};
