import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRssFeed } from '../src/lib/adapters/rssAdapter';
import { parseJsonJobs, parseJsonPage } from '../src/lib/adapters/jsonAdapter';
import { parseHtmlJobs, parseHtmlPage } from '../src/lib/adapters/htmlAdapter';
import { fetchSourceJobs } from '../src/lib/adapters/index';
import { validateExternalUrl } from '../src/lib/storage';
import {
  getFrontendScore,
  getFullRemoteLevel,
  parseCompensationYen,
  sortJobs,
} from '../src/lib/sortJobs';
import type { JobItem, JobSource } from '../src/lib/types';

const mockSource: JobSource = {
  id: 'test-src',
  name: 'テストソース',
  url: 'https://example.com/works',
  type: 'auto',
  enabled: true,
  fetchAllPages: true,
  maxPages: 10,
  createdAt: '2026-12-02T00:00:00.000Z',
};

test('validateExternalUrl は公開HTTPS URLを許可しローカルIPを拒否する', () => {
  assert.equal(validateExternalUrl('https://freelance.findy-code.io/works').valid, true);
  assert.equal(validateExternalUrl('http://localhost:3000').valid, false);
  assert.equal(validateExternalUrl('http://127.0.0.1/test').valid, false);
  assert.equal(validateExternalUrl('http://192.168.1.1/').valid, false);
  assert.equal(validateExternalUrl('ftp://example.com/jobs').valid, false);
});

test('parseRssFeed は RSS 2.0 フィードを正しくパースする', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0">
      <channel>
        <title>Job Feed</title>
        <item>
          <title>TypeScript フルリモート案件</title>
          <link>https://example.com/jobs/1</link>
          <description><![CDATA[<p>Astro/Next.js の開発</p>]]></description>
          <category>TypeScript</category>
          <category>フルリモート</category>
          <pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate>
        </item>
      </channel>
    </rss>`;

  const items = parseRssFeed(xml, mockSource);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'TypeScript フルリモート案件');
  assert.equal(items[0].url, 'https://example.com/jobs/1');
  assert.deepEqual(items[0].tags, ['TypeScript', 'フルリモート']);
  assert.equal(items[0].description, 'Astro/Next.js の開発');
});

test('parseJsonJobs / parseJsonPage は JSON API の案件とページネーション・全件数をパースする', () => {
  const json = JSON.stringify({
    total_count: 42,
    current_page: 1,
    total_pages: 3,
    works: [
      {
        title: 'フロントエンドリードエンジニア',
        url: '/works/100',
        company_name: 'サンプル株式会社',
        unit_price: '90〜110万円/月',
        remote_type: 'フルリモート / 週4',
        skills: [{ name: 'TypeScript' }, { name: 'React' }],
      },
    ],
  });

  const items = parseJsonJobs(json, mockSource);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'フロントエンドリードエンジニア');
  assert.equal(items[0].url, 'https://example.com/works/100');
  assert.equal(items[0].company, 'サンプル株式会社');
  assert.equal(items[0].compensation, '90〜110万円/月');
  assert.deepEqual(items[0].tags, ['TypeScript', 'React']);

  const page = parseJsonPage(json, mockSource, 'https://example.com/works?page=1');
  assert.equal(page.totalCount, 42);
  assert.equal(page.nextPageUrl, 'https://example.com/works?page=2');
});

test('parseHtmlJobs / parseHtmlPage は JSON-LD・カスタムCSSセレクタ・次ページ・全件数を抽出する', () => {
  const htmlWithJsonLd = `
    <html><head>
      <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@type": "JobPosting",
          "title": "Next.js 開発案件",
          "url": "https://example.com/jobs/nextjs",
          "hiringOrganization": { "@type": "Organization", "name": "テック合同会社" },
          "skills": "TypeScript, Next.js"
        }
      </script>
    </head><body></body></html>`;

  const ldItems = parseHtmlJobs(htmlWithJsonLd, mockSource);
  assert.equal(ldItems.length, 1);
  assert.equal(ldItems[0].title, 'Next.js 開発案件');
  assert.equal(ldItems[0].company, 'テック合同会社');
  assert.deepEqual(ldItems[0].tags, ['TypeScript', 'Next.js']);

  const htmlCustom = `
    <main>
      <p class="result-count">全 128 件</p>
      <div class="job-card">
        <h2 class="title"><a href="/works/42">Astro サイト構築</a></h2>
        <span class="price">月額 85万円</span>
        <span class="tag">Astro</span>
        <span class="tag">Tailwind</span>
      </div>
      <nav class="pagination"><a rel="next" href="/works?page=2">次へ</a></nav>
    </main>`;

  const customSource: JobSource = {
    ...mockSource,
    selectorConfig: {
      item: '.job-card',
      title: '.title',
      link: 'a',
      price: '.price',
      tags: '.tag',
    },
  };
  const customPage = parseHtmlPage(htmlCustom, customSource, 'https://example.com/works?page=1');
  assert.equal(customPage.items.length, 1);
  assert.equal(customPage.items[0].title, 'Astro サイト構築');
  assert.equal(customPage.items[0].url, 'https://example.com/works/42');
  assert.equal(customPage.items[0].compensation, '月額 85万円');
  assert.deepEqual(customPage.items[0].tags, ['Astro', 'Tailwind']);
  assert.equal(customPage.totalCount, 128);
  assert.equal(customPage.nextPageUrl, 'https://example.com/works?page=2');
});

test('fetchSourceJobs は page=2 指定時でも全ページ自動取得で page=1 から全件巡回する', async () => {
  const visited: string[] = [];
  const pages: Record<string, string> = {
    'https://example.com/works?lang=1&page=1': `
      <main>
        <p>全 3 件</p>
        <article><h2><a href="/works/1">案件1: React 開発</a></h2></article>
        <article><h2><a href="/works/2">案件2: Astro 開発</a></h2></article>
        <a rel="next" href="/works?lang=1&page=2">次へ</a>
      </main>`,
    'https://example.com/works?lang=1&page=2': `
      <main>
        <p>全 3 件</p>
        <article><h2><a href="/works/2">案件2: Astro 開発</a></h2></article>
        <article><h2><a href="/works/3">案件3: Node.js API 開発</a></h2></article>
      </main>`,
  };

  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    visited.push(url);
    const body = pages[url];
    if (!body) {
      return new Response('Not Found', { status: 404 });
    }
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }) as typeof fetch;

  const sourceWithPage2: JobSource = {
    ...mockSource,
    url: 'https://example.com/works?lang=1&page=2',
    fetchAllPages: true,
    maxPages: 10,
  };

  const result = await fetchSourceJobs(sourceWithPage2, {
    fetchImpl: mockFetch,
    pageDelayMs: 0,
  });

  assert.equal(result.status, 'ok');
  assert.deepEqual(visited, [
    'https://example.com/works?lang=1&page=1',
    'https://example.com/works?lang=1&page=2',
  ]);
  assert.equal(result.fetchedPages, 2);
  assert.equal(result.totalCount, 3);
  assert.equal(result.items.length, 3);
  assert.equal(result.hasMorePages, false);
});

test('parseCompensationYen は万円表記・円表記・レンジ表記を円単位に正規化する', () => {
  assert.equal(parseCompensationYen('〜750,000円／月'), 750_000);
  assert.equal(parseCompensationYen('80〜100万円/月'), 1_000_000);
  assert.equal(parseCompensationYen('月額 85.5万円'), 855_000);
  assert.equal(parseCompensationYen('応相談'), null);
});

test('sortJobs は金額順・登録順・媒体順・フロントエンド寄り・完全フルリモートで正しく並び替える', () => {
  const sampleJobs: JobItem[] = [
    {
      id: 'job-be',
      sourceId: 'src-b',
      sourceName: 'Midworks',
      title: 'Java / Spring バックエンド開発',
      url: 'https://example.com/1',
      compensation: '70〜90万円/月',
      workStyle: '一部リモート / 週2出社',
      tags: ['Java', 'Spring', '一部出社'],
      publishedAt: '2026-12-01T09:00:00Z',
    },
    {
      id: 'job-fe',
      sourceId: 'src-a',
      sourceName: 'レバテックフリーランス',
      title: '【TypeScript/Next.js】フロントエンド開発',
      url: 'https://example.com/2',
      compensation: '〜750,000円／月',
      workStyle: 'フルリモート',
      tags: ['React', 'Next.js', 'TypeScript', 'フルリモート'],
      description: '完全フルリモート（出社なし）でReact/Next.jsのUI実装を担当',
      publishedAt: '2026-12-03T09:00:00Z',
    },
    {
      id: 'job-noprice',
      sourceId: 'src-c',
      sourceName: 'Findy Freelance',
      title: 'インフラ SRE / Kubernetes 運用',
      url: 'https://example.com/3',
      compensation: '応相談',
      workStyle: '客先常駐',
      tags: ['AWS', 'Kubernetes'],
      publishedAt: '2026-12-02T09:00:00Z',
    },
  ];

  // 1. 金額順（高い順・金額不明は常に末尾）
  const byPriceDesc = sortJobs(sampleJobs, { key: 'price', direction: 'desc' });
  assert.deepEqual(byPriceDesc.map((j) => j.id), ['job-be', 'job-fe', 'job-noprice']);

  const byPriceAsc = sortJobs(sampleJobs, { key: 'price', direction: 'asc' });
  assert.deepEqual(byPriceAsc.map((j) => j.id), ['job-fe', 'job-be', 'job-noprice']);

  // 2. 登録順（新しい順 / 古い順）
  const byRegDesc = sortJobs(sampleJobs, { key: 'registered', direction: 'desc' });
  assert.deepEqual(byRegDesc.map((j) => j.id), ['job-fe', 'job-noprice', 'job-be']);

  const byRegAsc = sortJobs(sampleJobs, { key: 'registered', direction: 'asc' });
  assert.deepEqual(byRegAsc.map((j) => j.id), ['job-be', 'job-noprice', 'job-fe']);

  // 3. 媒体順（昇順）
  const bySourceAsc = sortJobs(sampleJobs, { key: 'source', direction: 'asc' });
  assert.deepEqual(bySourceAsc.map((j) => j.id), ['job-noprice', 'job-be', 'job-fe']);

  // 4. フロントエンド寄り
  assert.ok(getFrontendScore(sampleJobs[1]) > getFrontendScore(sampleJobs[0]));
  const byFrontend = sortJobs(sampleJobs, { key: 'frontend', direction: 'desc' });
  assert.equal(byFrontend[0].id, 'job-fe');

  // 5. 完全フルリモート（3: 完全フルリモート > 2: 一部リモート > 0: 客先常駐）
  assert.equal(getFullRemoteLevel(sampleJobs[1]), 3);
  assert.equal(getFullRemoteLevel(sampleJobs[0]), 2);
  assert.equal(getFullRemoteLevel(sampleJobs[2]), 0);
  const byFullRemote = sortJobs(sampleJobs, { key: 'fullRemote', direction: 'desc' });
  assert.deepEqual(byFullRemote.map((j) => j.id), ['job-fe', 'job-be', 'job-noprice']);
});
