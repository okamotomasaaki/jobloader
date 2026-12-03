import type { APIRoute } from 'astro';
import { fetchAllJobs } from '@/lib/adapters';
import { readManualJobs, readSources } from '@/lib/storage';

export const GET: APIRoute = async ({ url }) => {
  const sourceIdFilter = url.searchParams.get('sourceId')?.trim();
  const [sources, manualJobs] = await Promise.all([readSources(), readManualJobs()]);

  const targetSources = sourceIdFilter
    ? sources.filter((s) => s.id === sourceIdFilter)
    : sources;

  const targetManualJobs = sourceIdFilter
    ? manualJobs.filter((j) => j.sourceId === sourceIdFilter)
    : manualJobs;

  const data = await fetchAllJobs(targetSources, targetManualJobs);

  return new Response(JSON.stringify(data), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
};
