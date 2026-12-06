import type { APIRoute } from 'astro';
import {
  addManualJobs,
  deleteManualJob,
  readSources,
  validateExternalUrl,
} from '@/lib/storage';
import type { JobItem } from '@/lib/types';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function normalizeTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, 12);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[,、/]/)
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, 12);
  }
  return [];
}

export const POST: APIRoute = async ({ request }) => {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const sources = await readSources();

    const defaultSourceId =
      typeof body.sourceId === 'string' && body.sourceId.trim()
        ? body.sourceId.trim()
        : sources[0]?.id || 'manual';

    const resolveSourceMeta = (sid: string) => {
      const found = sources.find((s) => s.id === sid);
      return {
        sourceId: found ? found.id : sid,
        sourceName: found ? found.name : '手動登録',
        fallbackUrl: found ? found.url : 'https://example.com',
      };
    };

    const rawList: unknown[] = Array.isArray(body.items) ? body.items : [body];
    const toCreate: Array<Omit<JobItem, 'id' | 'isManual'>> = [];

    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const title = typeof rec.title === 'string' ? rec.title.trim() : '';
      if (!title) continue;

      const sid = typeof rec.sourceId === 'string' && rec.sourceId.trim() ? rec.sourceId.trim() : defaultSourceId;
      const meta = resolveSourceMeta(sid);

      const rawUrl = typeof rec.url === 'string' ? rec.url.trim() : '';
      let finalUrl = meta.fallbackUrl;
      if (rawUrl) {
        const check = validateExternalUrl(rawUrl);
        if (!check.valid || !check.normalized) {
          return jsonResponse({ error: `URLが不正です: ${rawUrl}` }, 400);
        }
        finalUrl = check.normalized;
      }

      toCreate.push({
        sourceId: meta.sourceId,
        sourceName: meta.sourceName,
        title,
        url: finalUrl,
        company: typeof rec.company === 'string' && rec.company.trim() ? rec.company.trim() : undefined,
        compensation:
          typeof rec.compensation === 'string' && rec.compensation.trim()
            ? rec.compensation.trim()
            : typeof rec.price === 'string' && rec.price.trim()
              ? rec.price.trim()
              : undefined,
        workStyle:
          typeof rec.workStyle === 'string' && rec.workStyle.trim() ? rec.workStyle.trim() : undefined,
        location:
          typeof rec.location === 'string' && rec.location.trim() ? rec.location.trim() : undefined,
        weeklyDays:
          typeof rec.weeklyDays === 'string' && rec.weeklyDays.trim()
            ? rec.weeklyDays.trim()
            : typeof rec.weekly_days === 'string' && rec.weekly_days.trim()
              ? rec.weekly_days.trim()
              : undefined,
        tags: normalizeTags(rec.tags),
        description:
          typeof rec.description === 'string' && rec.description.trim()
            ? rec.description.trim().slice(0, 300)
            : undefined,
        publishedAt:
          typeof rec.publishedAt === 'string' && rec.publishedAt.trim()
            ? rec.publishedAt.trim()
            : new Date().toISOString().slice(0, 10),
      });
    }

    if (toCreate.length === 0) {
      return jsonResponse({ error: '取り込み可能な案件データ（title必須）がありません。' }, 400);
    }

    const created = await addManualJobs(toCreate);
    return jsonResponse({ items: created, count: created.length }, 201);
  } catch {
    return jsonResponse({ error: 'JSONデータの解析に失敗しました。' }, 400);
  }
};

export const DELETE: APIRoute = async ({ url }) => {
  const id = url.searchParams.get('id')?.trim();
  if (!id) {
    return jsonResponse({ error: '削除対象の案件IDを指定してください。' }, 400);
  }

  const deleted = await deleteManualJob(id);
  if (!deleted) {
    return jsonResponse({ error: '指定された手動登録案件が見つかりません。' }, 404);
  }

  return jsonResponse({ deleted: true, id });
};
