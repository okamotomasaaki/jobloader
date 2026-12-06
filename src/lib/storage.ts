import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { JobItem, JobSource } from './types';

// ローカル実行時のデータ保存先（読み取り元としても使用）
const DATA_DIR = path.resolve(process.cwd(), 'data');
const SOURCES_FILE = path.join(DATA_DIR, 'sources.json');
const MANUAL_JOBS_FILE = path.join(DATA_DIR, 'manual-jobs.json');

// Vercel等のサーバーレス環境向け一時保存先（/tmp 配下）
const RUNTIME_DATA_DIR = path.join(os.tmpdir(), 'jobloader-data');
const RUNTIME_SOURCES_FILE = path.join(RUNTIME_DATA_DIR, 'sources.json');
const RUNTIME_MANUAL_JOBS_FILE = path.join(RUNTIME_DATA_DIR, 'manual-jobs.json');

function isReadOnlyRuntime(): boolean {
  return Boolean(process.env.VERCEL);
}

function isReadOnlyFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EROFS' || code === 'EACCES' || code === 'EPERM';
}

const DEFAULT_SOURCES: JobSource[] = [
  {
    id: 'levtech-fe-fullremote',
    name: 'レバテックフリーランス（フロントエンド / JS・TS / フルリモート）',
    url: 'https://freelance.levtech.jp/project/search/?order=3&remote[]=1&sala=7&occ[]=6&skill[]=4&skill[]=42&skill[]=39&skill[]=38&skill[]=50&skill[]=15&skill[]=58&show_public_only=1',
    type: 'html',
    enabled: true,
    fetchAllPages: true,
    maxPages: 10,
    selectorConfig: {
      item: 'article.projectCard',
      title: '.nameGroup .name',
      link: 'a[href*="/project/detail/"]',
      price: '.summaryList .item:first-child .summaryText',
      tags: '.featureList .featureLabel',
      description: '.tableGroup',
    },
    note: 'フロントエンドエンジニア・JavaScript/TypeScript/HTML/CSS・フルリモート条件・終了案件を除く（1ページ40件・ページ巡回対応）',
    createdAt: '2026-12-03T13:35:00.000Z',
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
      location: '.p-jobSummaryBoard__descriptionList dt.-workplace + dd',
      tags: '.-workplace__list__dev li, .p-jobSummaryBoard__hotTagList li',
      description: '.p-jobSummaryBoard__descriptionList',
    },
    note: 'フロントエンドエンジニア・JavaScript/TypeScript・フルリモート条件（1ページ25件・全ページ巡回対応）',
    createdAt: '2026-12-02T06:45:00.000Z',
  },
];

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

async function readJsonArray<T>(filePath: string): Promise<T[] | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed as T[];
    }
  } catch {
    // ファイル未存在・パース不可時はフォールバック
  }
  return null;
}

async function writeJsonWithFallback(
  localPath: string,
  runtimePath: string,
  payload: unknown
): Promise<void> {
  const json = JSON.stringify(payload, null, 2);
  if (isReadOnlyRuntime()) {
    await ensureDir(RUNTIME_DATA_DIR);
    await fs.writeFile(runtimePath, json, 'utf-8');
    return;
  }

  try {
    await ensureDir(DATA_DIR);
    await fs.writeFile(localPath, json, 'utf-8');
  } catch (error) {
    if (!isReadOnlyFsError(error)) {
      throw error;
    }
    await ensureDir(RUNTIME_DATA_DIR);
    await fs.writeFile(runtimePath, json, 'utf-8');
  }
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
  if (isReadOnlyRuntime()) {
    const runtime = await readJsonArray<JobSource>(RUNTIME_SOURCES_FILE);
    if (runtime) return runtime;
  }

  const bundled = await readJsonArray<JobSource>(SOURCES_FILE);
  if (bundled) return bundled;

  // 初回アクセス時はデフォルト設定を返却（書き込み可能環境では初期ファイルを作成）
  const fallback = [...DEFAULT_SOURCES];
  try {
    await writeSources(fallback);
  } catch {
    // 読み取り専用環境でもデフォルト設定で動作継続する
  }
  return fallback;
}

export async function writeSources(sources: JobSource[]): Promise<void> {
  await writeJsonWithFallback(SOURCES_FILE, RUNTIME_SOURCES_FILE, sources);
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
  if (isReadOnlyRuntime()) {
    const runtime = await readJsonArray<JobItem>(RUNTIME_MANUAL_JOBS_FILE);
    if (runtime) return runtime;
  }

  const bundled = await readJsonArray<JobItem>(MANUAL_JOBS_FILE);
  if (bundled) return bundled;

  try {
    await writeManualJobs([]);
  } catch {
    // 読み取り専用環境でも空配列で動作継続する
  }
  return [];
}

export async function writeManualJobs(jobs: JobItem[]): Promise<void> {
  await writeJsonWithFallback(MANUAL_JOBS_FILE, RUNTIME_MANUAL_JOBS_FILE, jobs);
}

export async function addManualJobs(
  items: Array<Omit<JobItem, 'id' | 'isManual'>>
): Promise<JobItem[]> {
  const existing = await readManualJobs();
  const nowIso = new Date().toISOString();
  const created: JobItem[] = items.map((item) => ({
    ...item,
    id: `manual-${crypto.randomBytes(5).toString('hex')}`,
    tags: Array.isArray(item.tags) ? item.tags.filter(Boolean) : [],
    publishedAt: item.publishedAt || nowIso,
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
