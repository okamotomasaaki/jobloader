import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRssFeed } from '../src/lib/adapters/rssAdapter';
import { parseJsonJobs, parseJsonPage } from '../src/lib/adapters/jsonAdapter';
import {
  extractDetailMetadataFromHtml,
  extractPublishedAtFromDetailHtml,
  parseHtmlJobs,
  parseHtmlPage,
} from '../src/lib/adapters/htmlAdapter';
import { fetchSourceJobs } from '../src/lib/adapters/index';
import { formatElapsedDays, getElapsedDays, parsePublishedDate } from '../src/lib/dateElapsed';
import {
  AUTO_REFRESH_INTERVAL_MS,
  formatAutoRefreshStatus,
  getNextAutoRefreshAt,
  getRemainingAutoRefreshMs,
  shouldTriggerAutoRefresh,
} from '../src/lib/autoRefresh';
import {
  getJobClickKey,
  isJobClicked,
  parseClickedJobs,
  recordClickedJob,
} from '../src/lib/clickedJobs';
import {
  DASHBOARD_CACHE_TTL_MS,
  isDashboardCacheFresh,
  parseDashboardCache,
  serializeDashboardCache,
} from '../src/lib/dashboardCache';
import { validateExternalUrl } from '../src/lib/storage';
import {
  evaluateJobRecommendation,
  getFrontendScore,
  getFullRemoteLevel,
  isBadJob,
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

test('HTML / JSON / RSS アダプターは募集終了案件を自動で除外する', () => {
  // HTML: レバテック形式の .closedLabel や終了クラス付きカードを除外
  const html = `
    <main>
      <article class="projectCard">
        <p class="statusLabel -new">New</p>
        <h3 class="nameGroup"><span class="name">募集中フロントエンド案件</span></h3>
        <a href="/project/detail/1/">詳細を見る</a>
      </article>
      <article class="projectCard">
        <p class="closedLabel">募集終了</p>
        <h3 class="nameGroup"><span class="name">終了したフロントエンド案件</span></h3>
        <a href="/project/detail/2/">詳細を見る</a>
      </article>
      <article class="projectCard is-closed">
        <h3 class="nameGroup"><span class="name">クローズ済み案件</span></h3>
        <a href="/project/detail/3/">詳細を見る</a>
      </article>
    </main>`;

  const levtechLikeSource: JobSource = {
    ...mockSource,
    type: 'html',
    selectorConfig: {
      item: 'article.projectCard',
      title: '.nameGroup .name',
      link: 'a[href*="/project/detail/"]',
    },
  };
  const htmlResult = parseHtmlPage(html, levtechLikeSource, 'https://example.com/project/search/');
  assert.equal(htmlResult.items.length, 1);
  assert.equal(htmlResult.items[0].title, '募集中フロントエンド案件');

  // HTML: 全件終了ページでも汎用フォールバックに落ちず 0 件を返す
  const allClosedHtml = `
    <main>
      <article class="projectCard">
        <p class="closedLabel">募集終了</p>
        <h3 class="nameGroup"><span class="name">終了案件のみ</span></h3>
        <a href="/project/detail/9/">詳細を見る</a>
      </article>
    </main>`;
  const allClosedResult = parseHtmlPage(allClosedHtml, levtechLikeSource, 'https://example.com/project/search/p2/');
  assert.equal(allClosedResult.items.length, 0);

  // JSON: is_closed / status: closed / タイトルに「募集終了」を含む案件を除外
  const json = JSON.stringify({
    works: [
      { title: '募集中TypeScript案件', url: '/works/1', is_closed: false, status: 'open' },
      { title: 'フラグ終了案件', url: '/works/2', is_closed: true },
      { title: 'ステータス終了案件', url: '/works/3', status: 'closed' },
      { title: '【募集終了】テキスト終了案件', url: '/works/4' },
    ],
  });
  const jsonItems = parseJsonJobs(json, mockSource);
  assert.equal(jsonItems.length, 1);
  assert.equal(jsonItems[0].title, '募集中TypeScript案件');

  // RSS: 募集終了を含むアイテムを除外
  const rss = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0">
      <channel>
        <item>
          <title>募集中Next.js案件</title>
          <link>https://example.com/jobs/open</link>
        </item>
        <item>
          <title>【受付終了】古いNext.js案件</title>
          <link>https://example.com/jobs/closed</link>
        </item>
      </channel>
    </rss>`;
  const rssItems = parseRssFeed(rss, mockSource);
  assert.equal(rssItems.length, 1);
  assert.equal(rssItems[0].title, '募集中Next.js案件');
});

test('dateElapsed は JST 基準の経過日数・ラベル・鮮度トーンを正しく計算する', () => {
  // 2026-12-06 15:00:00 JST (= 2026-12-06T06:00:00Z)
  const now = new Date('2026-12-06T06:00:00Z');

  // 当日（UTC 2026-12-05T15:55:52Z は JST 2026-12-06 00:55:52）
  const today = formatElapsedDays('2026-12-05T15:55:52Z', now);
  assert.ok(today);
  assert.equal(today.days, 0);
  assert.equal(today.label, '本日（0日）');
  assert.equal(today.dateText, '2026/12/06');
  assert.equal(today.tone, 'fresh');

  // 19日前（2026-11-17）
  const older = formatElapsedDays('2026-11-17T10:05:37Z', now);
  assert.ok(older);
  assert.equal(older.days, 19);
  assert.equal(older.label, '19日経過');
  assert.equal(older.tone, 'normal');

  // 日本語日付・相対表記
  assert.equal(getElapsedDays('2026年12月4日', now), 2);
  assert.equal(getElapsedDays('2026/11/01', now), 35);
  assert.equal(formatElapsedDays('2026/11/01', now)?.tone, 'old');
  assert.equal(getElapsedDays('5日前', now), 5);
  assert.equal(formatElapsedDays('5日前', now)?.tone, 'recent');
  assert.equal(parsePublishedDate('不正な日付', now), null);
});

test('HTMLカードおよび詳細ページHTMLから登録日（publishedAt / datePosted）を抽出する', () => {
  // 詳細ページ JSON-LD JobPosting.datePosted
  const detailHtml = `
    <html><head>
      <script type="application/ld+json">
        {
          "@context": "http://schema.org/",
          "@type": "JobPosting",
          "title": "React フロントエンド開発",
          "datePosted": "2026-12-05T15:55:52Z"
        }
      </script>
    </head><body></body></html>`;
  assert.equal(extractPublishedAtFromDetailHtml(detailHtml), '2026-12-05T15:55:52Z');

  // 詳細ページ 本文ラベルフォールバック
  const detailLabeledHtml = `<html><body><main><p>掲載日：2026年11月28日</p></main></body></html>`;
  assert.equal(extractPublishedAtFromDetailHtml(detailLabeledHtml), '2026年11月28日');

  // 一覧カード内の <time datetime="..."> を自動抽出
  const listHtml = `
    <main>
      <div class="job-card">
        <time datetime="2026-12-01T00:00:00+09:00">2026/12/01</time>
        <h2 class="title"><a href="/works/77">TypeScript / Astro 開発</a></h2>
      </div>
    </main>`;
  const customSource: JobSource = {
    ...mockSource,
    selectorConfig: {
      item: '.job-card',
      title: '.title',
      link: 'a',
    },
  };
  const parsed = parseHtmlPage(listHtml, customSource, 'https://example.com/works');
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].publishedAt, '2026-12-01T00:00:00+09:00');
});

test('HTML一覧・詳細ページおよびJSONから週出勤回数と勤務地を正しく抽出・正規化する', () => {
  // Midworks形式の一覧カード（dt.-workplace + dd の勤務地、テキスト内の週稼働）
  const midworksCardHtml = `
    <main>
      <div class="p-jobSummaryBoard">
        <h2 class="p-jobSummaryBoard__title"><a href="/projects/18999">React フロントエンド開発</a></h2>
        <p class="p-jobSummaryBoard__salary">60万 〜 95万 円/月</p>
        <dl class="p-jobSummaryBoard__descriptionList">
          <div><dt class="-workplace">勤務地</dt><dd>東京都千代田区 / 東京</dd></div>
          <div><dt>週稼働日数</dt><dd>週４〜５日</dd></div>
        </dl>
      </div>
    </main>`;
  const mwSource: JobSource = {
    ...mockSource,
    selectorConfig: {
      item: '.p-jobSummaryBoard',
      title: '.p-jobSummaryBoard__title a',
      link: '.p-jobSummaryBoard__title a',
      price: '.p-jobSummaryBoard__salary',
      location: '.p-jobSummaryBoard__descriptionList dt.-workplace + dd',
    },
  };
  const mwPage = parseHtmlPage(midworksCardHtml, mwSource, 'https://mid-works.com/projects');
  assert.equal(mwPage.items.length, 1);
  assert.equal(mwPage.items[0].location, '東京都千代田区 / 東京');
  assert.equal(mwPage.items[0].weeklyDays, '週4〜5日');

  // 詳細ページHTML（datePosted + 週出勤回数 + 勤務地を一括抽出）
  const detailHtml = `
    <html>
      <head>
        <script type="application/ld+json">
          {
            "@context": "http://schema.org/",
            "@type": "JobPosting",
            "title": "React 開発",
            "datePosted": "2026-12-05T15:55:52Z"
          }
        </script>
      </head>
      <body>
        <main>
          <dl>
            <dt>週出勤回数</dt><dd>週５日</dd>
            <dt>勤務地</dt><dd>東京都港区 / 虎ノ門</dd>
          </dl>
        </main>
      </body>
    </html>`;
  const meta = extractDetailMetadataFromHtml(detailHtml);
  assert.equal(meta.publishedAt, '2026-12-05T15:55:52Z');
  assert.equal(meta.weeklyDays, '週5日');
  assert.equal(meta.location, '東京都港区 / 虎ノ門');

  // JSON API からの抽出
  const json = JSON.stringify({
    works: [
      {
        title: 'Next.js フロントエンド',
        url: '/works/200',
        location: '東京都渋谷区（渋谷駅）',
        weekly_days: '週4日',
      },
    ],
  });
  const jsonItems = parseJsonJobs(json, mockSource);
  assert.equal(jsonItems.length, 1);
  assert.equal(jsonItems[0].location, '東京都渋谷区（渋谷駅）');
  assert.equal(jsonItems[0].weeklyDays, '週4日');
});

test('おすすめソートはクソ案件を非表示にし、良質な案件をスコア順に並べる', () => {
  const now = new Date('2026-12-07T09:00:00+09:00');
  const jobs: JobItem[] = [
    {
      id: 'good-top',
      sourceId: 'mw',
      sourceName: 'Midworks',
      title: '【TypeScript/Next.js】自社プロダクト フロントエンド新規開発',
      url: 'https://example.com/good-top',
      compensation: '85〜100万円/月',
      workStyle: '完全フルリモート / フレックス',
      tags: ['TypeScript', 'React', 'Next.js', 'フルリモート'],
      description:
        '自社SaaSプロダクトのフロントエンド新規開発およびデザインシステム・アーキテクチャ設計を担当。React/Next.js/TypeScriptを用いた画面設計から技術選定まで裁量を持って進められます。',
      publishedAt: '2026-12-05T10:00:00+09:00',
    },
    {
      id: 'good-mid',
      sourceId: 'mw',
      sourceName: 'Midworks',
      title: 'React Webアプリ機能開発',
      url: 'https://example.com/good-mid',
      compensation: '65〜75万円/月',
      workStyle: 'リモートOK',
      tags: ['React', 'JavaScript'],
      description: '既存サービスのフロントエンド機能開発と画面改修をチームで担当します。',
      publishedAt: '2026-11-25T10:00:00+09:00',
    },
    {
      id: 'good-migration',
      sourceId: 'mw',
      sourceName: 'Midworks',
      title: 'jQueryからReact/TypeScriptへのフロントエンド刷新',
      url: 'https://example.com/good-migration',
      compensation: '75〜85万円/月',
      workStyle: 'フルリモート',
      tags: ['React', 'TypeScript'],
      description: 'レガシーなjQueryのみ画面をReactとTypeScriptへリプレイスするモダン化プロジェクトです。',
      publishedAt: '2026-12-03T10:00:00+09:00',
    },
    {
      id: 'bad-low-price',
      sourceId: 'mw',
      sourceName: 'Midworks',
      title: 'Webサイト更新業務',
      url: 'https://example.com/bad-low',
      compensation: '35〜45万円/月',
      workStyle: 'フルリモート',
      tags: ['HTML', 'CSS'],
      description: 'コーポレートサイトのテキスト更新やバナー差し替えを行います。',
      publishedAt: '2026-12-06T10:00:00+09:00',
    },
    {
      id: 'bad-flame',
      sourceId: 'mw',
      sourceName: 'Midworks',
      title: '急募・炎上プロジェクトの火消し対応',
      url: 'https://example.com/bad-flame',
      compensation: '80万円/月',
      workStyle: 'リモートOK',
      tags: ['React'],
      description: '遅延している炎上案件の深夜対応・休日出勤ありのヘルプ要員を募集します。',
      publishedAt: '2026-12-06T10:00:00+09:00',
    },
    {
      id: 'bad-onsite',
      sourceId: 'mw',
      sourceName: 'Midworks',
      title: 'TypeScript 画面開発（フル出社）',
      url: 'https://example.com/bad-onsite',
      compensation: '80万円/月',
      workStyle: '客先常駐 / フル出社',
      tags: ['TypeScript'],
      description: '客先常駐・出社必須で業務システムの開発を行います。',
      publishedAt: '2026-12-06T10:00:00+09:00',
    },
    {
      id: 'bad-stale',
      sourceId: 'mw',
      sourceName: 'Midworks',
      title: 'Next.js フロントエンド開発',
      url: 'https://example.com/bad-stale',
      compensation: '85万円/月',
      workStyle: 'フルリモート',
      tags: ['Next.js', 'TypeScript'],
      description: 'フロントエンド開発を担当していただきます。',
      publishedAt: '2026-09-01T10:00:00+09:00',
    },
  ];

  // クソ案件の判定
  assert.equal(isBadJob(jobs[0], now), false);
  assert.equal(isBadJob(jobs[2], now), false); // モダン移行案件はクソ案件扱いしない
  assert.equal(isBadJob(jobs[3], now), true);
  assert.equal(isBadJob(jobs[4], now), true);
  assert.equal(isBadJob(jobs[5], now), true);
  assert.equal(isBadJob(jobs[6], now), true);
  assert.ok(evaluateJobRecommendation(jobs[3], now).badReasons.length > 0);

  // おすすめソート時はクソ案件4件が非表示となり、優良案件がスコア順に並ぶ
  const recommended = sortJobs(jobs, { key: 'recommended', direction: 'desc', now });
  assert.deepEqual(
    recommended.map((j) => j.id),
    ['good-top', 'good-migration', 'good-mid']
  );

  // 他ソート（金額順など）では全件がそのまま表示される
  const byPrice = sortJobs(jobs, { key: 'price', direction: 'desc', now });
  assert.equal(byPrice.length, jobs.length);
});

test('autoRefresh ユーティリティは6時間間隔の次回時刻計算・期限判定・表示整形を正しく行う', () => {
  assert.equal(AUTO_REFRESH_INTERVAL_MS, 6 * 60 * 60 * 1000);

  const baseMs = new Date('2026-12-18T06:00:00+09:00').getTime();
  const nextMs = getNextAutoRefreshAt(baseMs);
  assert.equal(nextMs, baseMs + 6 * 60 * 60 * 1000);

  // 期限到達前
  assert.equal(shouldTriggerAutoRefresh(nextMs, baseMs + 359 * 60 * 1000), false);
  assert.equal(getRemainingAutoRefreshMs(nextMs, baseMs + 359 * 60 * 1000), 60 * 1000);

  // 期限到達・超過後
  assert.equal(shouldTriggerAutoRefresh(nextMs, nextMs), true);
  assert.equal(shouldTriggerAutoRefresh(nextMs, nextMs + 5_000), true);
  assert.equal(getRemainingAutoRefreshMs(nextMs, nextMs + 5_000), 0);

  // null や不正値は発火しない
  assert.equal(shouldTriggerAutoRefresh(null, nextMs), false);

  // 表示ラベル整形（通常・キャッシュ表示）
  const status = formatAutoRefreshStatus('2026-12-18T06:00:00+09:00', nextMs);
  assert.match(status, /^最終更新: .+（6時間ごと自動更新・次回 \d{2}:\d{2}）$/);
  const cachedStatus = formatAutoRefreshStatus('2026-12-18T06:00:00+09:00', nextMs, true);
  assert.match(cachedStatus, /^最終更新: .+（キャッシュ表示・次回自動更新 \d{2}:\d{2}）$/);
});

test('clickedJobs ユーティリティはURL正規化・クリック履歴の保存/上限トリム・判定を正しく行う', () => {
  // ハッシュの違いを吸収して同一キーとして扱う
  assert.equal(
    getJobClickKey('https://example.com/jobs/123#section', 'job-1'),
    'https://example.com/jobs/123'
  );
  assert.equal(getJobClickKey('#', 'job-1'), 'id:job-1');
  assert.equal(getJobClickKey('javascript:alert(1)', 'job-2'), 'id:job-2');

  // 破損JSONや不正値の安全なパース
  assert.deepEqual(parseClickedJobs('invalid-json'), {});
  assert.deepEqual(
    parseClickedJobs(JSON.stringify({ ok: 1000, badStr: 'x', badNeg: -1, badZero: 0 })),
    { ok: 1000 }
  );

  // 記録と上限超過時の古い履歴削除
  let map: Record<string, number> = {};
  map = recordClickedJob(map, 'https://example.com/1', 100, 2);
  map = recordClickedJob(map, 'https://example.com/2', 200, 2);
  map = recordClickedJob(map, 'https://example.com/3', 300, 2);
  assert.equal(isJobClicked(map, 'https://example.com/1'), false);
  assert.equal(isJobClicked(map, 'https://example.com/2'), true);
  assert.equal(isJobClicked(map, 'https://example.com/3'), true);
});

test('dashboardCache ユーティリティは6時間TTL判定と重複排除シリアライズ・復元を正しく行う', () => {
  assert.equal(DASHBOARD_CACHE_TTL_MS, 6 * 60 * 60 * 1000);

  const cachedAt = new Date('2026-12-18T06:00:00+09:00').getTime();
  const sampleItem: JobItem = {
    id: 'job-cache-1',
    sourceId: mockSource.id,
    sourceName: mockSource.name,
    title: 'TypeScript / Astro 開発案件',
    url: 'https://example.com/works/1',
    tags: ['TypeScript', 'Astro'],
  };

  const serialized = serializeDashboardCache({
    cachedAt,
    fetchedAt: '2026-12-18T06:00:00+09:00',
    reportedTotalJobs: 10,
    sources: [mockSource],
    results: [
      {
        source: mockSource,
        status: 'ok',
        items: [sampleItem],
        totalCount: 10,
        fetchedAt: '2026-12-18T06:00:00+09:00',
      },
    ],
    items: [sampleItem],
  });

  // 保存JSONでは results[].items が空配列に圧縮されている
  const rawParsed = JSON.parse(serialized) as { results: Array<{ items: unknown[] }> };
  assert.equal(rawParsed.results[0].items.length, 0);

  // 復元時は items から results[].items が再構築される
  const restored = parseDashboardCache(serialized);
  assert.ok(restored);
  assert.equal(restored.items.length, 1);
  assert.equal(restored.results[0].items.length, 1);
  assert.equal(restored.results[0].items[0].id, 'job-cache-1');
  assert.equal(restored.reportedTotalJobs, 10);

  // 6時間未満は有効、6時間以上経過で期限切れ
  assert.equal(isDashboardCacheFresh(restored, cachedAt + 5 * 60 * 60 * 1000 + 59 * 60 * 1000), true);
  assert.equal(isDashboardCacheFresh(restored, cachedAt + 6 * 60 * 60 * 1000), false);
  assert.equal(isDashboardCacheFresh(restored, cachedAt + 7 * 60 * 60 * 1000), false);
  assert.equal(isDashboardCacheFresh(null, cachedAt), false);

  // 破損JSONは安全に null を返す
  assert.equal(parseDashboardCache('broken-json'), null);
});
