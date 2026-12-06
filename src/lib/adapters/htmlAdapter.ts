import * as cheerio from 'cheerio';
import type { AnyNode } from 'domhandler';
import crypto from 'node:crypto';
import { isClosedHtmlCard, isClosedJobItem, isClosedJsonRecord } from '../closedJob';
import { parsePublishedDate } from '../dateElapsed';
import type { JobItem, JobSource, ParsedPageResult } from '../types';

function makeId(sourceId: string, url: string, title: string): string {
  const hash = crypto.createHash('sha1').update(`${sourceId}:${url}:${title}`).digest('hex').slice(0, 12);
  return `${sourceId}-${hash}`;
}

function cleanText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function resolveUrl(raw: string | undefined, baseUrl: string): string {
  if (!raw) return baseUrl;
  try {
    return new URL(raw.trim(), baseUrl).toString();
  } catch {
    return baseUrl;
  }
}

function extractPriceFromText(text: string): string | undefined {
  const match = text.match(/(?:月額|単価|報酬|年収)?\s*[¥￥]?[\d,]+(?:\s*[〜~～-]\s*[¥￥]?[\d,]+)?\s*(?:万円|円)/);
  return match ? cleanText(match[0]) : undefined;
}

function extractWorkStyleFromText(text: string): string | undefined {
  const keywords = ['フルリモート', '一部リモート', 'リモート可', '週5', '週4', '週3', '出社'];
  const found = keywords.filter((kw) => text.includes(kw));
  return found.length > 0 ? found.join(' / ') : undefined;
}

const LABELED_DATE_RE =
  /(?:登録日|掲載日|公開日|更新日|投稿日|初回公開日|登録日時)\s*[:：]?\s*(\d{4}\s*[./\-年]\s*\d{1,2}\s*[./\-月]\s*\d{1,2}\s*日?)/;
const BARE_DATE_OR_RELATIVE_RE =
  /(\d{4}\s*[./\-年]\s*\d{1,2}\s*[./\-月]\s*\d{1,2}\s*日?|\d+\s*(?:時間前|日前|週間前|(?:ヶ月|か月|カ月|ケ月)前)|今日|本日|昨日)/;

function normalizeDateCandidate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = cleanText(raw);
  if (!cleaned) return undefined;
  if (parsePublishedDate(cleaned)) {
    return cleaned;
  }
  const match = cleaned.match(BARE_DATE_OR_RELATIVE_RE);
  if (match && parsePublishedDate(match[1])) {
    return cleanText(match[1]);
  }
  return undefined;
}

/**
 * HTML案件カードから登録日・掲載日（publishedAt）を抽出する
 */
function extractDateFromHtmlCard(
  card: cheerio.Cheerio<AnyNode>,
  dateSelector?: string
): string | undefined {
  // 1. カスタムセレクタ指定がある場合
  if (dateSelector) {
    const target = card.find(dateSelector).first();
    const fromAttr = normalizeDateCandidate(target.attr('datetime') || target.attr('content'));
    if (fromAttr) return fromAttr;
    const fromText = normalizeDateCandidate(target.text());
    if (fromText) return fromText;
  }

  // 2. <time> タグ
  const timeEl = card.find('time').first();
  if (timeEl.length > 0) {
    const fromAttr = normalizeDateCandidate(timeEl.attr('datetime'));
    if (fromAttr) return fromAttr;
    const fromText = normalizeDateCandidate(timeEl.text());
    if (fromText) return fromText;
  }

  // 3. 日付系クラス・属性を持つ要素
  const dateSelectors = [
    '[class*="publish"]',
    '[class*="posted"]',
    '[class*="created"]',
    '[class*="updated"]',
    '[class*="date"]',
    '[class*="Date"]',
  ];
  for (const sel of dateSelectors) {
    const found = card.find(sel);
    for (let i = 0; i < Math.min(found.length, 4); i += 1) {
      const node = found.eq(i);
      const fromAttr = normalizeDateCandidate(node.attr('datetime') || node.attr('content'));
      if (fromAttr) return fromAttr;
      const text = cleanText(node.text());
      // 稼働開始時期等の誤抽出を避けるため、短文または明示ラベル付きのみ採用
      if (text.length <= 40 && !/(?:開始|参画|稼働|締切|期限|終了)/.test(text)) {
        const normalized = normalizeDateCandidate(text);
        if (normalized) return normalized;
      }
    }
  }

  // 4. カード本文中の明示的な登録日・掲載日ラベル
  const cardText = cleanText(card.text());
  const labeled = cardText.match(LABELED_DATE_RE);
  if (labeled?.[1]) {
    return cleanText(labeled[1]);
  }

  return undefined;
}

function findDatePostedInJsonLd(node: unknown): string | undefined {
  if (!node || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) {
    for (const entry of node) {
      const hit = findDatePostedInJsonLd(entry);
      if (hit) return hit;
    }
    return undefined;
  }

  const obj = node as Record<string, unknown>;
  const typeVal = obj['@type'];
  const isJob =
    typeVal === 'JobPosting' ||
    (Array.isArray(typeVal) && typeVal.includes('JobPosting'));
  if (isJob && typeof obj.datePosted === 'string' && parsePublishedDate(obj.datePosted)) {
    return obj.datePosted.trim();
  }

  if (obj['@graph']) {
    const hit = findDatePostedInJsonLd(obj['@graph']);
    if (hit) return hit;
  }
  if (Array.isArray(obj.itemListElement)) {
    for (const entry of obj.itemListElement) {
      if (entry && typeof entry === 'object') {
        const inner = (entry as Record<string, unknown>).item ?? entry;
        const hit = findDatePostedInJsonLd(inner);
        if (hit) return hit;
      }
    }
  }
  return undefined;
}

/**
 * 案件詳細ページのHTMLから登録日・掲載日（datePosted 等）を抽出する
 */
export function extractPublishedAtFromDetailHtml(html: string): string | undefined {
  const $ = cheerio.load(html);

  // 1. JSON-LD (schema.org JobPosting.datePosted) を最優先
  let fromJsonLd: string | undefined;
  $('script[type="application/ld+json"]').each((_, el) => {
    if (fromJsonLd) return;
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      fromJsonLd = findDatePostedInJsonLd(parsed);
    } catch {
      // 不正なJSON-LDは無視
    }
  });
  if (fromJsonLd) return fromJsonLd;

  // 2. メタタグ（article:published_time / date 等）
  const metaSelectors = [
    'meta[property="article:published_time"]',
    'meta[name="pubdate"]',
    'meta[name="publish-date"]',
    'meta[name="date"]',
    'meta[property="og:updated_time"]',
  ];
  for (const sel of metaSelectors) {
    const val = normalizeDateCandidate($(sel).attr('content'));
    if (val) return val;
  }

  // 3. <time datetime="...">
  const timeAttr = normalizeDateCandidate($('main time[datetime], article time[datetime], time[datetime]').first().attr('datetime'));
  if (timeAttr) return timeAttr;

  // 4. 本文中の「登録日 / 掲載日 / 公開日 / 更新日」ラベル
  const bodyText = cleanText($('main').text() || $('body').text()).slice(0, 6000);
  const labeled = bodyText.match(LABELED_DATE_RE);
  if (labeled?.[1] && parsePublishedDate(labeled[1])) {
    return cleanText(labeled[1]);
  }

  return undefined;
}

function normalizeFullWidthDigits(text: string): string {
  return text.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

function normalizeWeeklyDays(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = cleanText(normalizeFullWidthDigits(raw))
    .replace(/\s*([〜~～\-–—])\s*/g, '〜')
    .replace(/週\s+(\d)/g, '週$1')
    .replace(/(\d)\s*(日|回)/g, '$1$2');
  if (!cleaned || cleaned.length > 32) return undefined;
  return cleaned;
}

function cleanLocationText(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = cleanText(raw)
    .replace(/^(?:勤務地|最寄駅|最寄り駅|就業場所|勤務場所|エリア)\s*[:：]?\s*/, '')
    .trim();
  if (!cleaned || cleaned === '-' || cleaned === '—' || cleaned === 'なし') return undefined;
  return cleaned.length > 60 ? `${cleaned.slice(0, 60)}…` : cleaned;
}

const WEEKLY_DAYS_LABEL_RE =
  /^(?:週出勤回数|週稼働日数|週稼働|稼働日数|出勤日数|出勤回数|出社回数|出社頻度|週の稼働日数)$/;
const LOCATION_LABEL_RE =
  /^(?:勤務地|最寄駅|最寄り駅|就業場所|勤務場所|勤務エリア|エリア|所在地)$/;
const WEEKLY_DAYS_TEXT_RE =
  /週\s*[1-5０-５](?:\s*[〜~～\-–—]\s*[1-5０-５])?\s*(?:日|回)(?:以上|〜|~|～|程度|可|出社|勤務|稼働)?/;

function extractLabeledFieldFromDom(
  $: cheerio.CheerioAPI,
  scope: cheerio.Cheerio<AnyNode>,
  labelRe: RegExp
): string | undefined {
  let matched: string | undefined;
  scope.find('dt, th').each((_, el) => {
    if (matched) return;
    const node = $(el);
    // 補足説明が入れ子になったラベルも先頭語彙で照合できるよう整形
    const label = cleanText(node.text());
    const primaryLabel = label.split(/\s+/)[0] || label;
    if (!labelRe.test(label) && !labelRe.test(primaryLabel)) return;
    const valueEl = node.next('dd, td');
    if (valueEl.length === 0) return;
    const value = cleanText(valueEl.text());
    if (value) matched = value;
  });
  return matched;
}

function extractLocationFromHtmlCard(
  $: cheerio.CheerioAPI,
  card: cheerio.Cheerio<AnyNode>,
  locationSelector?: string
): string | undefined {
  if (locationSelector) {
    const val = cleanLocationText(card.find(locationSelector).first().text());
    if (val) return val;
  }

  const fromLabel = extractLabeledFieldFromDom($, card, LOCATION_LABEL_RE);
  if (fromLabel) {
    const cleaned = cleanLocationText(fromLabel);
    if (cleaned) return cleaned;
  }

  const locSelectors = ['[class*="location"]', '[class*="station"]', '[class*="area"]'];
  for (const sel of locSelectors) {
    const text = cleanLocationText(card.find(sel).first().text());
    if (text && text.length <= 45) return text;
  }

  return undefined;
}

function extractWeeklyDaysFromHtmlCard(
  $: cheerio.CheerioAPI,
  card: cheerio.Cheerio<AnyNode>,
  weeklyDaysSelector?: string
): string | undefined {
  if (weeklyDaysSelector) {
    const val = normalizeWeeklyDays(card.find(weeklyDaysSelector).first().text());
    if (val) return val;
  }

  const fromLabel = extractLabeledFieldFromDom($, card, WEEKLY_DAYS_LABEL_RE);
  if (fromLabel) {
    const normalized = normalizeWeeklyDays(fromLabel);
    if (normalized) return normalized;
  }

  const text = cleanText(card.text());
  const match = text.match(WEEKLY_DAYS_TEXT_RE);
  if (match?.[0]) {
    return normalizeWeeklyDays(match[0]);
  }

  return undefined;
}

function extractLocationFromJsonLdObject(obj: Record<string, unknown>): string | undefined {
  const jobLoc = obj.jobLocation;
  const firstLoc = Array.isArray(jobLoc) ? jobLoc[0] : jobLoc;
  if (!firstLoc || typeof firstLoc !== 'object') return undefined;
  const locObj = firstLoc as Record<string, unknown>;
  const addr = locObj.address;
  if (typeof addr === 'string') return cleanLocationText(addr);
  if (addr && typeof addr === 'object') {
    const a = addr as Record<string, unknown>;
    const parts = [a.addressRegion, a.addressLocality, a.streetAddress]
      .filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
      .map((v) => v.trim());
    if (parts.length > 0) {
      return cleanLocationText(parts.join(''));
    }
  }
  return undefined;
}

function findJobPostingInJsonLd(node: unknown): Record<string, unknown> | undefined {
  if (!node || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) {
    for (const entry of node) {
      const hit = findJobPostingInJsonLd(entry);
      if (hit) return hit;
    }
    return undefined;
  }

  const obj = node as Record<string, unknown>;
  const typeVal = obj['@type'];
  const isJob =
    typeVal === 'JobPosting' ||
    (Array.isArray(typeVal) && typeVal.includes('JobPosting'));
  if (isJob) return obj;

  if (obj['@graph']) {
    const hit = findJobPostingInJsonLd(obj['@graph']);
    if (hit) return hit;
  }
  if (Array.isArray(obj.itemListElement)) {
    for (const entry of obj.itemListElement) {
      if (entry && typeof entry === 'object') {
        const inner = (entry as Record<string, unknown>).item ?? entry;
        const hit = findJobPostingInJsonLd(inner);
        if (hit) return hit;
      }
    }
  }
  return undefined;
}

export interface DetailPageMetadata {
  publishedAt?: string;
  weeklyDays?: string;
  location?: string;
}

/**
 * 案件詳細ページのHTMLから登録日・週出勤回数・勤務地を一括抽出する
 */
export function extractDetailMetadataFromHtml(html: string): DetailPageMetadata {
  const $ = cheerio.load(html);
  const root = $('main').length > 0 ? $('main').first() : $('body');

  // 1. 登録日（publishedAt）
  const publishedAt = extractPublishedAtFromDetailHtml(html);

  // 2. 週出勤回数・週稼働日数（dt/th ラベル優先）
  const rawWeekly = extractLabeledFieldFromDom($, root, WEEKLY_DAYS_LABEL_RE);
  let weeklyDays = normalizeWeeklyDays(rawWeekly);
  if (!weeklyDays) {
    const summaryText = cleanText(root.text()).slice(0, 4000);
    const weeklyMatch = summaryText.match(
      /(?:週出勤回数|週稼働日数|稼働日数|出勤日数|出社頻度)\s*[:：]?\s*(週\s*[1-5０-５](?:\s*[〜~～\-–—]\s*[1-5０-５])?\s*(?:日|回)(?:以上|〜|~|～)?)/
    );
    if (weeklyMatch?.[1]) {
      weeklyDays = normalizeWeeklyDays(weeklyMatch[1]);
    }
  }

  // 3. 勤務地（dt/th ラベル優先 → JSON-LD JobPosting.jobLocation フォールバック）
  let location = cleanLocationText(extractLabeledFieldFromDom($, root, LOCATION_LABEL_RE));
  if (!location) {
    $('script[type="application/ld+json"]').each((_, el) => {
      if (location) return;
      const raw = $(el).text().trim();
      if (!raw) return;
      try {
        const jobPosting = findJobPostingInJsonLd(JSON.parse(raw));
        if (jobPosting) {
          location = extractLocationFromJsonLdObject(jobPosting);
        }
      } catch {
        // ignore
      }
    });
  }

  return { publishedAt, weeklyDays, location };
}

function parseIntLoose(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const num = Number.parseInt(raw.replace(/,/g, ''), 10);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

/**
 * HTML本文やJSON-LDから「全○件」などの全件数メタデータを抽出
 */
function extractTotalCount($: cheerio.CheerioAPI, jsonLdCount?: number): number | undefined {
  if (typeof jsonLdCount === 'number' && jsonLdCount > 0) {
    return jsonLdCount;
  }

  const candidateText = cleanText(
    $('main, [class*="count"], [class*="total"], [class*="result"], header, h1, h2')
      .slice(0, 20)
      .text()
  );
  const searchPool = candidateText || cleanText($('body').text()).slice(0, 4000);

  const patterns = [
    /全\s*([\d,]+)\s*件/,
    /([\d,]+)\s*件中/,
    /(?:検索結果|該当検索数|該当案件|該当件数|募集案件|案件数)\s*[:：]?\s*([\d,]+)\s*件/,
    /([\d,]+)\s*(?:件の案件|件の仕事|件の求人)/,
    /\b([\d,]+)\s+(?:results|jobs|works|positions)\b/i,
  ];

  for (const pattern of patterns) {
    const match = searchPool.match(pattern);
    const parsed = parseIntLoose(match?.[1]);
    if (parsed !== undefined && parsed > 0) {
      return parsed;
    }
  }

  return undefined;
}

/**
 * ページネーションから「次のページ」のURLを抽出（同一オリジンのみ）
 */
function extractNextPageUrl($: cheerio.CheerioAPI, currentUrl: string): string | undefined {
  let currentParsed: URL;
  try {
    currentParsed = new URL(currentUrl);
  } catch {
    return undefined;
  }

  const acceptSameOrigin = (rawHref: string | undefined): string | undefined => {
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) return undefined;
    try {
      const resolved = new URL(rawHref.trim(), currentUrl);
      if (resolved.origin !== currentParsed.origin) return undefined;
      if (resolved.toString() === currentParsed.toString()) return undefined;
      return resolved.toString();
    } catch {
      return undefined;
    }
  };

  // 1. 標準の rel="next"
  const relNext =
    $('link[rel="next"]').attr('href') ||
    $('a[rel="next"]').first().attr('href');
  const fromRel = acceptSameOrigin(relNext);
  if (fromRel) return fromRel;

  // 2. aria-label / class ベースの次ページリンク
  const currentPageNum = Number.parseInt(currentParsed.searchParams.get('page') || '1', 10);
  const nextPageNum = Number.isFinite(currentPageNum) && currentPageNum >= 1 ? currentPageNum + 1 : 2;

  const isForwardPage = (resolvedUrl: string): boolean => {
    try {
      const u = new URL(resolvedUrl);
      const p = u.searchParams.get('page');
      if (!p) return true;
      const num = Number.parseInt(p, 10);
      return !Number.isFinite(num) || num > (Number.isFinite(currentPageNum) ? currentPageNum : 1);
    } catch {
      return false;
    }
  };

  const nextAttrSelectors = [
    'a[aria-label*="次"]',
    'a[aria-label*="Next" i]',
    'a[title*="次"]',
    'a[title*="Next" i]',
    '.pagination .next a[href]',
    '[class*="pagination"] [class*="next"] a[href]',
    '[class*="pager"] [class*="next"] a[href]',
    'a[class*="next"][href]',
  ];
  for (const sel of nextAttrSelectors) {
    const href = $(sel).first().attr('href');
    const resolved = acceptSameOrigin(href);
    if (resolved && isForwardPage(resolved)) return resolved;
  }

  // 3. ページネーション内リンクのテキスト / page=N+1 パラメータ検出

  let textMatchedUrl: string | undefined;
  let paramMatchedUrl: string | undefined;

  $('nav a[href], [class*="pag"] a[href], a[href*="page="]').each((_, el) => {
    const link = $(el);
    const href = link.attr('href');
    const resolved = acceptSameOrigin(href);
    if (!resolved) return;

    const text = cleanText(link.text());
    if (!textMatchedUrl && /^(次へ|次のページ|次の\d+件|Next|›|»|>)$/i.test(text)) {
      textMatchedUrl = resolved;
      return;
    }

    if (!paramMatchedUrl) {
      try {
        const u = new URL(resolved);
        const pageVal = Number.parseInt(u.searchParams.get('page') || '', 10);
        if (pageVal === nextPageNum && u.pathname === currentParsed.pathname) {
          paramMatchedUrl = resolved;
        }
      } catch {
        // ignore
      }
    }
  });

  return textMatchedUrl || paramMatchedUrl;
}

/**
 * JSON-LD (schema.org JobPosting / ItemList) の構造化データから案件を抽出
 */
function parseJsonLd(
  $: cheerio.CheerioAPI,
  source: JobSource,
  baseUrl: string
): { items: JobItem[]; numberOfItems?: number } {
  const items: JobItem[] = [];
  let numberOfItems: number | undefined;

  const collectJobPosting = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const entry of node) collectJobPosting(entry);
      return;
    }

    const obj = node as Record<string, unknown>;
    if (obj['@graph']) {
      collectJobPosting(obj['@graph']);
    }
    if (obj['@type'] === 'ItemList') {
      if (typeof obj.numberOfItems === 'number' && obj.numberOfItems > 0) {
        numberOfItems = obj.numberOfItems;
      }
      if (Array.isArray(obj.itemListElement)) {
        for (const el of obj.itemListElement) {
          if (el && typeof el === 'object') {
            const itemObj = (el as Record<string, unknown>).item ?? el;
            collectJobPosting(itemObj);
          }
        }
      }
      return;
    }

    const typeVal = obj['@type'];
    const isJob =
      typeVal === 'JobPosting' ||
      (Array.isArray(typeVal) && typeVal.includes('JobPosting'));
    if (!isJob) return;
    if (isClosedJsonRecord(obj)) return;

    const title = typeof obj.title === 'string' ? cleanText(obj.title) : '';
    if (!title) return;

    const rawUrl = typeof obj.url === 'string' ? obj.url : undefined;
    const url = resolveUrl(rawUrl, baseUrl);

    let company: string | undefined;
    if (obj.hiringOrganization && typeof obj.hiringOrganization === 'object') {
      const org = obj.hiringOrganization as Record<string, unknown>;
      if (typeof org.name === 'string') company = cleanText(org.name);
    }

    let compensation: string | undefined;
    if (obj.baseSalary && typeof obj.baseSalary === 'object') {
      const salary = obj.baseSalary as Record<string, unknown>;
      const val = salary.value as Record<string, unknown> | string | number | undefined;
      if (typeof val === 'string' || typeof val === 'number') {
        compensation = String(val);
      } else if (val && typeof val === 'object') {
        const min = val.minValue;
        const max = val.maxValue;
        const currency = typeof salary.currency === 'string' ? salary.currency : '';
        if (min && max) compensation = `${min}〜${max} ${currency}`.trim();
        else if (val.value) compensation = `${val.value} ${currency}`.trim();
      }
    }

    const description =
      typeof obj.description === 'string'
        ? cleanText(cheerio.load(`<div>${obj.description}</div>`)('div').text()).slice(0, 240)
        : undefined;

    const publishedAt = typeof obj.datePosted === 'string' ? obj.datePosted : undefined;
    const location = extractLocationFromJsonLdObject(obj);

    const tags: string[] = [];
    if (typeof obj.skills === 'string') {
      tags.push(...obj.skills.split(/[,、]/).map(cleanText).filter(Boolean));
    } else if (Array.isArray(obj.skills)) {
      for (const s of obj.skills) {
        if (typeof s === 'string' && s.trim()) tags.push(s.trim());
      }
    }
    if (typeof obj.employmentType === 'string' && obj.employmentType.trim()) {
      tags.push(obj.employmentType.trim());
    }

    const item: JobItem = {
      id: makeId(source.id, url, title),
      sourceId: source.id,
      sourceName: source.name,
      title,
      url,
      company,
      compensation,
      workStyle: typeof obj.jobLocationType === 'string' ? obj.jobLocationType : undefined,
      location,
      tags: Array.from(new Set(tags)).slice(0, 10),
      description,
      publishedAt,
    };
    if (!isClosedJobItem(item)) {
      items.push(item);
    }
  };

  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text();
    if (!raw.trim()) return;
    try {
      const parsed = JSON.parse(raw);
      collectJobPosting(parsed);
    } catch {
      // 不正なJSON-LDは無視してフォールバックへ進む
    }
  });

  return { items, numberOfItems };
}

/**
 * HTMLページから仕事一覧・次ページURL・全件数メタデータを抽出する
 * 優先順位: カスタムCSSセレクタ -> JSON-LD構造化データ -> 汎用カード抽出ヒューリスティック
 */
export function parseHtmlPage(
  html: string,
  source: JobSource,
  pageUrl: string = source.url
): ParsedPageResult {
  const $ = cheerio.load(html);
  const nextPageUrl = extractNextPageUrl($, pageUrl);
  const jsonLd = parseJsonLd($, source, pageUrl);
  const totalCount = extractTotalCount($, jsonLd.numberOfItems);

  // 1. カスタムセレクタ指定がある場合
  if (source.selectorConfig?.item) {
    const cfg = source.selectorConfig;
    const items: JobItem[] = [];
    const seen = new Set<string>();
    let matchedAnyCard = false;

    $(cfg.item!).each((_, el) => {
      matchedAnyCard = true;
      const card = $(el);
      // 募集終了ラベル・終了クラスが付与されたカードは除外
      if (isClosedHtmlCard($, card)) return;

      const titleEl = cfg.title ? card.find(cfg.title).first() : card.find('h1, h2, h3, h4, a').first();
      const title = cleanText(titleEl.text());
      if (!title) return;

      const linkEl = cfg.link ? card.find(cfg.link).first() : card.is('a') ? card : card.find('a[href]').first();
      const url = resolveUrl(linkEl.attr('href'), pageUrl);
      const dedupeKey = `${url}::${title}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);

      const company = cfg.company ? cleanText(card.find(cfg.company).first().text()) || undefined : undefined;
      const price = cfg.price
        ? cleanText(card.find(cfg.price).first().text()) || undefined
        : extractPriceFromText(card.text());
      const description = cfg.description
        ? cleanText(card.find(cfg.description).first().text()).slice(0, 240) || undefined
        : undefined;

      const tags: string[] = [];
      if (cfg.tags) {
        card.find(cfg.tags).each((__, tagEl) => {
          const val = cleanText($(tagEl).text());
          if (val && !tags.includes(val)) tags.push(val);
        });
      }

      const publishedAt = extractDateFromHtmlCard(card, cfg.date);
      const location = extractLocationFromHtmlCard($, card, cfg.location);
      const weeklyDays = extractWeeklyDaysFromHtmlCard($, card, cfg.weeklyDays);

      const item: JobItem = {
        id: makeId(source.id, url, title),
        sourceId: source.id,
        sourceName: source.name,
        title,
        url,
        company,
        compensation: price,
        workStyle: extractWorkStyleFromText(card.text()),
        location,
        weeklyDays,
        tags: tags.slice(0, 12),
        description,
        publishedAt,
      };
      if (!isClosedJobItem(item)) {
        items.push(item);
      }
    });

    if (matchedAnyCard) {
      return { items, nextPageUrl, totalCount };
    }
  }

  // 2. JSON-LD (JobPosting) 構造化データ
  if (jsonLd.items.length > 0) {
    return { items: jsonLd.items, nextPageUrl, totalCount };
  }

  // 3. 汎用カード抽出ヒューリスティック（件数上限カットなしで全件抽出）
  const candidateSelectors = [
    'article',
    '[class*="job-card"]',
    '[class*="work-card"]',
    '[class*="project-card"]',
    '[class*="JobCard"]',
    '[class*="WorkCard"]',
    'main li',
  ];

  const items: JobItem[] = [];
  const seen = new Set<string>();

  for (const selector of candidateSelectors) {
    $(selector).each((_, el) => {
      const card = $(el);
      if (isClosedHtmlCard($, card)) return;

      const linkEl = card.is('a[href]') ? card : card.find('a[href]').first();
      const href = linkEl.attr('href');
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;

      const heading = cleanText(card.find('h1, h2, h3, h4').first().text());
      const linkText = cleanText(linkEl.text());
      const title = heading || linkText;
      if (!title || title.length < 4 || title.length > 180) return;

      const url = resolveUrl(href, pageUrl);
      if (seen.has(url)) return;
      seen.add(url);

      const cardText = cleanText(card.text());
      const description = cardText
        .replace(title, '')
        .trim()
        .slice(0, 200);

      const tags: string[] = [];
      card.find('[class*="tag"], [class*="badge"], [class*="skill"], [class*="chip"]').each((__, tEl) => {
        const val = cleanText($(tEl).text());
        if (val && val.length <= 28 && !tags.includes(val)) {
          tags.push(val);
        }
      });

      const publishedAt = extractDateFromHtmlCard(card);
      const location = extractLocationFromHtmlCard($, card);
      const weeklyDays = extractWeeklyDaysFromHtmlCard($, card);

      const item: JobItem = {
        id: makeId(source.id, url, title),
        sourceId: source.id,
        sourceName: source.name,
        title,
        url,
        compensation: extractPriceFromText(cardText),
        workStyle: extractWorkStyleFromText(cardText),
        location,
        weeklyDays,
        tags: tags.slice(0, 10),
        description: description || undefined,
        publishedAt,
      };
      if (!isClosedJobItem(item)) {
        items.push(item);
      }
    });

    if (items.length >= 3) break;
  }

  return { items, nextPageUrl, totalCount };
}

/**
 * 後方互換用: 案件配列のみ返すラッパー
 */
export function parseHtmlJobs(html: string, source: JobSource): JobItem[] {
  return parseHtmlPage(html, source).items;
}
