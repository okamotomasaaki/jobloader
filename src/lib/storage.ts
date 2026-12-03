import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { JobItem, JobSource } from './types';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SOURCES_FILE = path.join(DATA_DIR, 'sources.json');
const MANUAL_JOBS_FILE = path.join(DATA_DIR, 'manual-jobs.json');

const DEFAULT_SOURCES: JobSource[] = [
  {
    id: 'findy-freelance-default',
    name: 'Findy Freelance（条件指定: 言語1/33・フルリモート・週4〜5）',
    url: 'https://freelance.findy-code.io/works?development_language_id=1&development_language_id=33&remote_work_type=4&working_day=5&working_day=4&page=2',
    type: 'auto',
    enabled: true,
    fetchAllPages: true,
    maxPages: 20,
    note: '初期登録URL（WAFにより自動取得がブロックされる場合は外部リンクから確認・手動インポート可能）',
    createdAt: '2026-12-02T00:00:00.000Z',
  },
  {
    id: 'findy-freelance-jobtype1',
    name: 'Findy Freelance（条件指定: 職種1・言語33/1・フルリモート）',
    url: 'https://freelance.findy-code.io/works?job_type_id=1&development_language_id=33&development_language_id=1&page=1&remote_work_type=4',
    type: 'auto',
    enabled: true,
    fetchAllPages: true,
    maxPages: 20,
    note: '追加登録URL（WAFにより自動取得がブロックされる場合は外部リンクから確認・手動インポート可能）',
    createdAt: '2026-12-02T04:28:00.000Z',
  },
  {
    id: 'midworks-fe-fullremote',
    name: 'Midworks（フロントエンド / JS・TS / フルリモート）',
    url: 'https://mid-works.com/projects?occupations%5B%5D=2&skills%5B%5D=82&skills%5B%5D=94&work_styles%5B%5D=3',
    type: 'html',
    enabled: true,
    fetchAllPages: true,
    maxPages: 30,
    selectorConfig: {
      item: '.p-jobSummaryBoard',
      title: '.p-jobSummaryBoard__title a',
      link: '.p-jobSummaryBoard__title a',
      price: '.p-jobSummaryBoard__salary',
      tags: '.-workplace__list__dev li, .p-jobSummaryBoard__hotTagList li',
      description: '.p-jobSummaryBoard__descriptionList',
    },
    note: 'フロントエンドエンジニア・JavaScript/TypeScript・フルリモート条件（1ページ25件・全ページ巡回対応）',
    createdAt: '2026-12-02T06:45:00.000Z',
  },
];

async function ensureDataDir(): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
}

/**
 * 外部取得対象URLの基本的な安全性検証（SSRF防止）
 */
export function validateExternalUrl(rawUrl: string): { valid: boolean; normalized?: string; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: '有効なURL形式ではありません。' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, reason: 'http または https のURLのみ指定できます。' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return { valid: false, reason: 'ローカル・プライベートネットワークのURLは指定できません。' };
  }

  return { valid: true, normalized: parsed.toString() };
}

export async function readSources(): Promise<JobSource[]> {
  await ensureDataDir();
  try {
    const raw = await fs.readFile(SOURCES_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed as JobSource[];
    }
  } catch {
    // 初回アクセス時はデフォルト設定を生成して保存
    await writeSources(DEFAULT_SOURCES);
    return [...DEFAULT_SOURCES];
  }
  return [...DEFAULT_SOURCES];
}

export async function writeSources(sources: JobSource[]): Promise<void> {
  await ensureDataDir();
  await fs.writeFile(SOURCES_FILE, JSON.stringify(sources, null, 2), 'utf-8');
}

export async function addSource(
  input: Omit<JobSource, 'id' | 'createdAt'>
): Promise<JobSource> {
  const sources = await readSources();
  const created: JobSource = {
    ...input,
    id: `src-${crypto.randomBytes(4).toString('hex')}`,
    createdAt: new Date().toISOString(),
  };
  sources.push(created);
  await writeSources(sources);
  return created;
}

export async function updateSource(
  id: string,
  patch: Partial<Omit<JobSource, 'id' | 'createdAt'>>
): Promise<JobSource | null> {
  const sources = await readSources();
  const index = sources.findIndex((s) => s.id === id);
  if (index === -1) return null;

  const updated: JobSource = {
    ...sources[index],
    ...patch,
    id: sources[index].id,
    createdAt: sources[index].createdAt,
  };
  sources[index] = updated;
  await writeSources(sources);
  return updated;
}

export async function deleteSource(id: string): Promise<boolean> {
  const sources = await readSources();
  const next = sources.filter((s) => s.id !== id);
  if (next.length === sources.length) return false;
  await writeSources(next);
  return true;
}

export async function readManualJobs(): Promise<JobItem[]> {
  await ensureDataDir();
  try {
    const raw = await fs.readFile(MANUAL_JOBS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed as JobItem[];
    }
  } catch {
    await writeManualJobs([]);
  }
  return [];
}

export async function writeManualJobs(jobs: JobItem[]): Promise<void> {
  await ensureDataDir();
  await fs.writeFile(MANUAL_JOBS_FILE, JSON.stringify(jobs, null, 2), 'utf-8');
}

export async function addManualJobs(
  items: Array<Omit<JobItem, 'id' | 'isManual'>>
): Promise<JobItem[]> {
  const existing = await readManualJobs();
  const created: JobItem[] = items.map((item) => ({
    ...item,
    id: `manual-${crypto.randomBytes(5).toString('hex')}`,
    tags: Array.isArray(item.tags) ? item.tags.filter(Boolean) : [],
    isManual: true,
  }));
  const next = [...created, ...existing];
  await writeManualJobs(next);
  return created;
}

export async function deleteManualJob(id: string): Promise<boolean> {
  const existing = await readManualJobs();
  const next = existing.filter((j) => j.id !== id);
  if (next.length === existing.length) return false;
  await writeManualJobs(next);
  return true;
}
