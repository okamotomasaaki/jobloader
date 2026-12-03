import type { APIRoute } from 'astro';
import {
  addSource,
  deleteSource,
  readSources,
  updateSource,
  validateExternalUrl,
} from '@/lib/storage';
import type { HtmlSelectorConfig, SourceType } from '@/lib/types';

const ALLOWED_TYPES: SourceType[] = ['auto', 'rss', 'json', 'html', 'manual'];

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function sanitizeSelectorConfig(raw: unknown): HtmlSelectorConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const config: HtmlSelectorConfig = {};
  const keys: Array<keyof HtmlSelectorConfig> = [
    'item',
    'title',
    'link',
    'company',
    'price',
    'tags',
    'description',
  ];

  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      config[key] = val.trim();
    }
  }

  return Object.keys(config).length > 0 ? config : undefined;
}

export const GET: APIRoute = async () => {
  const sources = await readSources();
  return jsonResponse({ sources });
};

export const POST: APIRoute = async ({ request }) => {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    const validation = validateExternalUrl(rawUrl);

    if (!validation.valid || !validation.normalized) {
      return jsonResponse({ error: validation.reason || '有効なURLを指定してください。' }, 400);
    }

    const rawName = typeof body.name === 'string' ? body.name.trim() : '';
    const defaultName = new URL(validation.normalized).hostname;
    const rawType = typeof body.type === 'string' ? body.type : 'auto';
    const type: SourceType = ALLOWED_TYPES.includes(rawType as SourceType)
      ? (rawType as SourceType)
      : 'auto';

    const rawMaxPages =
      typeof body.maxPages === 'number'
        ? body.maxPages
        : typeof body.maxPages === 'string' && /^\d+$/.test(body.maxPages.trim())
          ? Number.parseInt(body.maxPages.trim(), 10)
          : undefined;
    const maxPages =
      rawMaxPages !== undefined ? Math.max(1, Math.min(50, rawMaxPages)) : 20;

    const source = await addSource({
      name: rawName || defaultName,
      url: validation.normalized,
      type,
      enabled: body.enabled !== false,
      fetchAllPages: body.fetchAllPages !== false,
      maxPages,
      selectorConfig: sanitizeSelectorConfig(body.selectorConfig),
      note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined,
    });

    return jsonResponse({ source }, 201);
  } catch {
    return jsonResponse({ error: 'リクエストJSONの解析に失敗しました。' }, 400);
  }
};

export const PATCH: APIRoute = async ({ request }) => {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) {
      return jsonResponse({ error: '更新対象のソースIDを指定してください。' }, 400);
    }

    const patch: Record<string, unknown> = {};
    if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
    if (typeof body.fetchAllPages === 'boolean') patch.fetchAllPages = body.fetchAllPages;
    if (typeof body.maxPages === 'number' && Number.isFinite(body.maxPages)) {
      patch.maxPages = Math.max(1, Math.min(50, Math.floor(body.maxPages)));
    }
    if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim();
    if (typeof body.url === 'string' && body.url.trim()) {
      const validation = validateExternalUrl(body.url);
      if (!validation.valid || !validation.normalized) {
        return jsonResponse({ error: validation.reason || '有効なURLを指定してください。' }, 400);
      }
      patch.url = validation.normalized;
    }
    if (typeof body.type === 'string' && ALLOWED_TYPES.includes(body.type as SourceType)) {
      patch.type = body.type;
    }
    if ('selectorConfig' in body) {
      patch.selectorConfig = sanitizeSelectorConfig(body.selectorConfig);
    }
    if (typeof body.note === 'string') {
      patch.note = body.note.trim() || undefined;
    }

    const updated = await updateSource(id, patch);
    if (!updated) {
      return jsonResponse({ error: '指定されたソースが見つかりません。' }, 404);
    }

    return jsonResponse({ source: updated });
  } catch {
    return jsonResponse({ error: 'リクエストJSONの解析に失敗しました。' }, 400);
  }
};

export const DELETE: APIRoute = async ({ url }) => {
  const id = url.searchParams.get('id')?.trim();
  if (!id) {
    return jsonResponse({ error: '削除対象のソースIDを指定してください。' }, 400);
  }

  const deleted = await deleteSource(id);
  if (!deleted) {
    return jsonResponse({ error: '指定されたソースが見つかりません。' }, 404);
  }

  return jsonResponse({ deleted: true, id });
};
