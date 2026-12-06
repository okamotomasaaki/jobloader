import type { JobItem, JobSource, JobsApiResponse, SourceFetchResult, SourceType } from '@/lib/types';
import { formatElapsedDays, type ElapsedTone } from '@/lib/dateElapsed';
import {
  SORT_OPTIONS,
  isFrontendFocused,
  isFullRemote,
  sortJobs,
  type SortDirection,
  type SortKey,
} from '@/lib/sortJobs';

interface DashboardState {
  sources: JobSource[];
  results: SourceFetchResult[];
  items: JobItem[];
  reportedTotalJobs: number;
  loading: boolean;
  keyword: string;
  selectedSourceId: string;
  selectedTag: string;
  sortKey: SortKey;
  sortDirection: SortDirection;
  fetchedAt: string | null;
}

const state: DashboardState = {
  sources: [],
  results: [],
  items: [],
  reportedTotalJobs: 0,
  loading: false,
  keyword: '',
  selectedSourceId: 'all',
  selectedTag: '',
  sortKey: 'registered',
  sortDirection: 'desc',
  fetchedAt: null,
};

function safeHref(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // 無効URLはフォールバック
  }
  return '#';
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function getStatusBadge(result?: SourceFetchResult, enabled?: boolean): { label: string; cls: string } {
  if (enabled === false) {
    return { label: '無効', cls: 'bg-slate-800 text-slate-400 border-slate-700' };
  }
  if (!result) {
    return { label: '未取得', cls: 'bg-slate-800 text-slate-300 border-slate-700' };
  }
  switch (result.status) {
    case 'ok': {
      const countText =
        result.totalCount && result.totalCount > result.items.length
          ? `${result.items.length}件 / 全${result.totalCount}件`
          : `全${result.totalCount ?? result.items.length}件`;
      const pageText =
        result.fetchedPages && result.fetchedPages > 1 ? `・${result.fetchedPages}P` : '';
      return {
        label: `取得成功 (${countText}${pageText})`,
        cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      };
    }
    case 'blocked':
      return {
        label: `アクセス制限 (HTTP ${result.httpStatus ?? 403})`,
        cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      };
    case 'manual':
      return {
        label: `手動管理 (${result.items.length}件)`,
        cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
      };
    case 'error':
      return {
        label: '取得エラー',
        cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
      };
  }
}

function showToast(message: string, kind: 'info' | 'error' = 'info'): void {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.className = `fixed bottom-5 right-5 z-50 rounded-xl border px-4 py-3 text-sm font-medium shadow-xl transition-all ${
    kind === 'error'
      ? 'border-rose-500/40 bg-rose-950/95 text-rose-200'
      : 'border-indigo-500/40 bg-slate-900/95 text-slate-100'
  }`;
  toast.classList.remove('hidden');
  window.setTimeout(() => {
    toast.classList.add('hidden');
  }, 4000);
}

function renderSummary(): void {
  const totalSourcesEl = document.getElementById('stat-sources');
  const totalJobsEl = document.getElementById('stat-jobs');
  const okEl = document.getElementById('stat-ok');
  const blockedEl = document.getElementById('stat-blocked');
  const updatedEl = document.getElementById('last-updated');

  if (totalSourcesEl) totalSourcesEl.textContent = String(state.sources.length);
  if (totalJobsEl) {
    totalJobsEl.textContent =
      state.reportedTotalJobs > state.items.length
        ? `${state.items.length} / ${state.reportedTotalJobs}`
        : String(state.items.length);
  }
  if (okEl) {
    okEl.textContent = String(state.results.filter((r) => r.status === 'ok' || r.status === 'manual').length);
  }
  if (blockedEl) {
    blockedEl.textContent = String(state.results.filter((r) => r.status === 'blocked' || r.status === 'error').length);
  }
  if (updatedEl && state.fetchedAt) {
    updatedEl.textContent = `最終更新: ${new Date(state.fetchedAt).toLocaleTimeString('ja-JP')}`;
  }
}

function renderSourceSelects(): void {
  const filterSelect = document.getElementById('filter-source') as HTMLSelectElement | null;
  const importSelect = document.getElementById('import-source-id') as HTMLSelectElement | null;

  if (filterSelect) {
    const prev = state.selectedSourceId;
    filterSelect.innerHTML = '';
    const allOpt = el('option', undefined, `すべてのURL (${state.items.length}件)`);
    allOpt.value = 'all';
    filterSelect.appendChild(allOpt);

    for (const src of state.sources) {
      const count = state.items.filter((i) => i.sourceId === src.id).length;
      const opt = el('option', undefined, `${src.name} (${count}件)`);
      opt.value = src.id;
      filterSelect.appendChild(opt);
    }
    filterSelect.value = state.sources.some((s) => s.id === prev) ? prev : 'all';
  }

  if (importSelect) {
    const prev = importSelect.value;
    importSelect.innerHTML = '';
    for (const src of state.sources) {
      const opt = el('option', undefined, src.name);
      opt.value = src.id;
      importSelect.appendChild(opt);
    }
    const manualOpt = el('option', undefined, 'その他（手動登録）');
    manualOpt.value = 'manual';
    importSelect.appendChild(manualOpt);
    if (prev) importSelect.value = prev;
  }
}

function renderSourcesList(): void {
  const container = document.getElementById('sources-list');
  if (!container) return;
  container.innerHTML = '';

  if (state.sources.length === 0) {
    container.appendChild(
      el('p', 'text-sm text-slate-400 py-4 text-center', '登録されているURLがありません。「URLを追加」から追加してください。')
    );
    return;
  }

  const resultMap = new Map(state.results.map((r) => [r.source.id, r]));

  for (const source of state.sources) {
    const result = resultMap.get(source.id);
    const badge = getStatusBadge(result, source.enabled);

    const card = el(
      'div',
      'rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex flex-col gap-2.5 transition hover:border-slate-700'
    );

    const topRow = el('div', 'flex flex-wrap items-start justify-between gap-2');
    const titleWrap = el('div', 'min-w-0 flex-1');
    const nameRow = el('div', 'flex flex-wrap items-center gap-2');
    nameRow.appendChild(el('h3', 'font-semibold text-slate-100 text-sm', source.name));
    nameRow.appendChild(
      el('span', `inline-flex items-center rounded-full border px-2 py-0.5 text-[0.6875rem] font-medium ${badge.cls}`, badge.label)
    );
    nameRow.appendChild(
      el(
        'span',
        'inline-flex items-center rounded-md bg-slate-800 px-1.5 py-0.5 text-[0.6875rem] text-slate-400 uppercase',
        source.type
      )
    );
    titleWrap.appendChild(nameRow);

    const urlLink = el(
      'a',
      'mt-1 block truncate text-xs text-indigo-400 hover:text-indigo-300 hover:underline',
      source.url
    );
    urlLink.href = safeHref(source.url);
    urlLink.target = '_blank';
    urlLink.rel = 'noopener noreferrer';
    titleWrap.appendChild(urlLink);
    topRow.appendChild(titleWrap);

    const actions = el('div', 'flex items-center gap-2 shrink-0');

    const openBtn = el(
      'a',
      'rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700 transition',
      '開く ↗'
    );
    openBtn.href = safeHref(source.url);
    openBtn.target = '_blank';
    openBtn.rel = 'noopener noreferrer';
    actions.appendChild(openBtn);

    const toggleBtn = el(
      'button',
      `rounded-lg border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
        source.enabled
          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
          : 'border-slate-700 bg-slate-800 text-slate-400 hover:bg-slate-700'
      }`,
      source.enabled ? '有効' : '無効'
    );
    toggleBtn.type = 'button';
    toggleBtn.addEventListener('click', () => handleToggleSource(source));
    actions.appendChild(toggleBtn);

    const delBtn = el(
      'button',
      'rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/20 transition cursor-pointer',
      '削除'
    );
    delBtn.type = 'button';
    delBtn.addEventListener('click', () => handleDeleteSource(source));
    actions.appendChild(delBtn);

    topRow.appendChild(actions);
    card.appendChild(topRow);

    if (result?.message) {
      const msgBox = el(
        'div',
        `rounded-lg px-3 py-2 text-xs leading-relaxed ${
          result.status === 'blocked'
            ? 'bg-amber-950/50 border border-amber-500/25 text-amber-200'
            : result.status === 'error'
              ? 'bg-rose-950/50 border border-rose-500/25 text-rose-200'
              : 'bg-slate-800/70 border border-slate-700 text-slate-300'
        }`,
        result.message
      );
      card.appendChild(msgBox);
    }

    container.appendChild(card);
  }
}

function renderTagChips(): void {
  const container = document.getElementById('tag-chips');
  if (!container) return;
  container.innerHTML = '';

  const counts = new Map<string, number>();
  for (const item of state.items) {
    for (const tag of item.tags) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }

  const topTags = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14);

  if (topTags.length === 0) return;

  for (const [tag, count] of topTags) {
    const active = state.selectedTag === tag;
    const btn = el(
      'button',
      `rounded-full border px-2.5 py-1 text-xs transition cursor-pointer ${
        active
          ? 'border-indigo-400 bg-indigo-500/25 text-indigo-200'
          : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600'
      }`,
      `#${tag} (${count})`
    );
    btn.type = 'button';
    btn.addEventListener('click', () => {
      state.selectedTag = state.selectedTag === tag ? '' : tag;
      renderTagChips();
      renderJobs();
    });
    container.appendChild(btn);
  }
}

function getFilteredItems(): JobItem[] {
  const kw = state.keyword.trim().toLowerCase();
  return state.items.filter((item) => {
    if (state.selectedSourceId !== 'all' && item.sourceId !== state.selectedSourceId) {
      return false;
    }
    if (state.selectedTag && !item.tags.includes(state.selectedTag)) {
      return false;
    }
    if (kw) {
      const haystack = [
        item.title,
        item.company || '',
        item.compensation || '',
        item.workStyle || '',
        item.description || '',
        item.sourceName,
        ...item.tags,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(kw)) return false;
    }
    return true;
  });
}

function createCompensationBadge(compensation: string): HTMLSpanElement {
  const badge = el(
    'span',
    'inline-flex flex-wrap items-baseline rounded-lg bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-1 text-xs font-semibold text-emerald-300'
  );
  // 数字部分のみ4pt大きく表示（0.75rem=9pt に対し +4pt ≒ 1.0833rem、PCのremスケーリングにも連動）
  const parts = compensation.split(/([\d,]+(?:\.\d+)?)/g);
  for (const part of parts) {
    if (!part) continue;
    if (/^[\d,]+(?:\.\d+)?$/.test(part)) {
      badge.appendChild(el('span', 'text-[1.0833rem] font-bold leading-none', part));
    } else {
      badge.appendChild(document.createTextNode(part));
    }
  }
  return badge;
}

const DATE_CACHE_KEY = 'jobloader_published_dates_v1';
const DATE_CACHE_FOUND_TTL_MS = 12 * 60 * 60 * 1000;
const DATE_CACHE_MISS_TTL_MS = 30 * 60 * 1000;
const DATE_CACHE_MAX_ENTRIES = 1_000;
const DATE_BATCH_SIZE = 10;

interface LocalDateCacheEntry {
  v: string | null;
  exp: number;
}

let dateCacheMem: Record<string, LocalDateCacheEntry> | null = null;
let dateObserver: IntersectionObserver | null = null;
const pendingDateQueue = new Set<string>();
const inFlightDateUrls = new Set<string>();
let dateFlushTimer: number | null = null;

function loadDateCache(): Record<string, LocalDateCacheEntry> {
  if (dateCacheMem) return dateCacheMem;
  const now = Date.now();
  const cleaned: Record<string, LocalDateCacheEntry> = {};
  try {
    const raw = window.localStorage.getItem(DATE_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, LocalDateCacheEntry>;
      if (parsed && typeof parsed === 'object') {
        for (const [k, entry] of Object.entries(parsed)) {
          if (entry && typeof entry.exp === 'number' && entry.exp > now) {
            cleaned[k] = entry;
          }
        }
      }
    }
  } catch {
    // localStorage 利用不可時はメモリのみ使用
  }
  dateCacheMem = cleaned;
  return cleaned;
}

function getCachedPublishedAt(url: string): string | null | undefined {
  const cache = loadDateCache();
  const entry = cache[url];
  if (!entry) return undefined;
  if (entry.exp <= Date.now()) {
    delete cache[url];
    return undefined;
  }
  return entry.v;
}

function saveCachedPublishedDates(updates: Record<string, string | null>): void {
  const cache = loadDateCache();
  const now = Date.now();
  for (const [url, value] of Object.entries(updates)) {
    cache[url] = {
      v: value,
      exp: now + (value ? DATE_CACHE_FOUND_TTL_MS : DATE_CACHE_MISS_TTL_MS),
    };
  }
  const keys = Object.keys(cache);
  if (keys.length > DATE_CACHE_MAX_ENTRIES) {
    keys.sort((a, b) => cache[a].exp - cache[b].exp);
    for (const oldKey of keys.slice(0, keys.length - DATE_CACHE_MAX_ENTRIES)) {
      delete cache[oldKey];
    }
  }
  try {
    window.localStorage.setItem(DATE_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // 容量超過等は無視
  }
}

function getElapsedBadgeClasses(tone: ElapsedTone | 'loading' | 'unknown'): string {
  const base =
    'shrink-0 inline-flex items-center rounded-full border px-2.5 py-0.5 text-[0.6875rem] font-semibold tracking-tight whitespace-nowrap';
  switch (tone) {
    case 'fresh':
      return `${base} border-emerald-500/35 bg-emerald-500/15 text-emerald-300`;
    case 'recent':
      return `${base} border-sky-500/35 bg-sky-500/15 text-sky-300`;
    case 'normal':
      return `${base} border-slate-700 bg-slate-800/90 text-slate-300`;
    case 'old':
      return `${base} border-amber-500/30 bg-amber-500/10 text-amber-300`;
    case 'loading':
    case 'unknown':
      return `${base} border-slate-800 bg-slate-900/90 text-slate-500 font-medium`;
  }
}

function applyElapsedBadgeState(
  badge: HTMLSpanElement,
  publishedAt: string | null | undefined,
  isPending: boolean
): void {
  if (publishedAt) {
    const info = formatElapsedDays(publishedAt);
    if (info) {
      badge.className = getElapsedBadgeClasses(info.tone);
      badge.textContent = info.label;
      badge.title = info.tooltip;
      return;
    }
  }

  if (isPending) {
    badge.className = getElapsedBadgeClasses('loading');
    badge.textContent = '経過日確認中…';
    badge.title = '公開元ページから登録日を取得しています';
    return;
  }

  badge.className = getElapsedBadgeClasses('unknown');
  badge.textContent = '登録日不明';
  badge.title = '公開元ページに登録日の記載がありません';
}

function updateDomBadgesForUrl(url: string, publishedAt: string | null): void {
  const badges = document.querySelectorAll<HTMLSpanElement>('[data-job-date-url]');
  for (const badge of badges) {
    if (badge.dataset.jobDateUrl === url) {
      applyElapsedBadgeState(badge, publishedAt, false);
    }
  }
}

async function flushPendingDates(): Promise<void> {
  dateFlushTimer = null;
  if (pendingDateQueue.size === 0) return;

  const batch: string[] = [];
  for (const url of pendingDateQueue) {
    if (batch.length >= DATE_BATCH_SIZE) break;
    pendingDateQueue.delete(url);
    if (inFlightDateUrls.has(url)) continue;
    const cached = getCachedPublishedAt(url);
    if (cached !== undefined) {
      updateDomBadgesForUrl(url, cached);
      continue;
    }
    inFlightDateUrls.add(url);
    batch.push(url);
  }

  if (pendingDateQueue.size > 0) {
    scheduleDateFlush(120);
  }
  if (batch.length === 0) return;

  try {
    const res = await fetch('/api/job-dates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: batch }),
    });
    if (!res.ok) {
      for (const url of batch) {
        updateDomBadgesForUrl(url, null);
      }
      return;
    }

    const data = (await res.json()) as { dates?: Record<string, string | null> };
    const dates = data.dates ?? {};
    saveCachedPublishedDates(dates);

    for (const url of batch) {
      const resolved = dates[url] ?? null;
      if (resolved) {
        for (const item of state.items) {
          if (safeHref(item.url) === url && !item.publishedAt) {
            item.publishedAt = resolved;
          }
        }
      }
      updateDomBadgesForUrl(url, resolved);
    }
  } catch {
    for (const url of batch) {
      updateDomBadgesForUrl(url, null);
    }
  } finally {
    for (const url of batch) {
      inFlightDateUrls.delete(url);
    }
  }
}

function scheduleDateFlush(delayMs: number = 60): void {
  if (dateFlushTimer !== null) return;
  dateFlushTimer = window.setTimeout(() => {
    void flushPendingDates();
  }, delayMs);
}

function queueDateLookup(url: string): void {
  if (!url || url === '#') return;
  if (inFlightDateUrls.has(url)) return;
  const cached = getCachedPublishedAt(url);
  if (cached !== undefined) {
    updateDomBadgesForUrl(url, cached);
    return;
  }
  pendingDateQueue.add(url);
  scheduleDateFlush(60);
}

function renderSortControls(): void {
  const buttons = document.querySelectorAll<HTMLButtonElement>('#sort-buttons [data-sort-key]');
  for (const btn of buttons) {
    const key = btn.dataset.sortKey as SortKey | undefined;
    const active = key === state.sortKey;
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.className = active
      ? 'sort-pill rounded-xl border border-indigo-400 bg-indigo-500/20 px-3 py-1.5 text-xs font-semibold text-indigo-200 transition cursor-pointer'
      : 'sort-pill rounded-xl border border-slate-700 bg-slate-950/80 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-500 hover:text-white cursor-pointer';
  }

  const dirBtn = document.getElementById('btn-sort-direction');
  const meta = SORT_OPTIONS.find((opt) => opt.key === state.sortKey);
  if (dirBtn && meta) {
    const arrow = state.sortDirection === 'desc' ? '↓' : '↑';
    const label = state.sortDirection === 'desc' ? meta.descLabel : meta.ascLabel;
    dirBtn.textContent = `${arrow} ${label}`;
  }
}

function renderJobs(): void {
  const container = document.getElementById('jobs-grid');
  const countLabel = document.getElementById('filtered-count');
  const visibleCountLabel = document.getElementById('visible-jobs-count');
  if (!container) return;

  if (dateObserver) {
    dateObserver.disconnect();
    dateObserver = null;
  }

  container.innerHTML = '';

  if (state.loading) {
    for (let i = 0; i < 6; i++) {
      const skel = el('div', 'h-44 rounded-2xl border border-slate-800 bg-slate-900/60 animate-pulse p-5');
      container.appendChild(skel);
    }
    if (countLabel) countLabel.textContent = '取得中...';
    if (visibleCountLabel) visibleCountLabel.textContent = '取得中...';
    return;
  }

  const filtered = sortJobs(getFilteredItems(), {
    key: state.sortKey,
    direction: state.sortDirection,
  });
  const countText = `${filtered.length} 件表示（全 ${state.items.length} 件）`;
  if (countLabel) {
    countLabel.textContent = countText;
  }
  if (visibleCountLabel) {
    visibleCountLabel.textContent =
      filtered.length === state.items.length
        ? `${filtered.length} 件`
        : countText;
  }

  if (filtered.length === 0) {
    const empty = el(
      'div',
      'col-span-full rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center'
    );
    empty.appendChild(el('p', 'text-base font-semibold text-slate-200', '表示できる案件がありません'));
    empty.appendChild(
      el(
        'p',
        'mt-2 text-sm text-slate-400 max-w-xl mx-auto leading-relaxed',
        '表示条件に一致する案件が見つかりませんでした。「最新データを取得」を押して再読み込みするか、取得元URL（data/sources.json）の設定をご確認ください。'
      )
    );
    container.appendChild(empty);
    return;
  }

  if (typeof IntersectionObserver !== 'undefined') {
    dateObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const target = entry.target as HTMLElement;
          const url = target.dataset.observeDateUrl;
          dateObserver?.unobserve(target);
          if (url) {
            queueDateLookup(url);
          }
        }
      },
      { rootMargin: '250px 0px' }
    );
  }

  for (const item of filtered) {
    const href = safeHref(item.url);
    const card = el(
      'article',
      'relative group flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-sm transition hover:border-indigo-500/50 hover:bg-slate-900 cursor-pointer'
    );

    const top = el('div');

    // カード最上段: 左に単価・稼働バッジ、右肩に「登録からの経過日数」バッジを常時表示
    const headerRow = el('div', 'mb-2.5 flex items-start justify-between gap-2');
    const infoRow = el('div', 'flex min-w-0 flex-1 flex-wrap items-center gap-2');
    if (item.compensation) {
      infoRow.appendChild(createCompensationBadge(item.compensation));
    }
    if (item.workStyle) {
      infoRow.appendChild(
        el(
          'span',
          'inline-flex items-center rounded-lg bg-slate-800 border border-slate-700 px-2.5 py-1 text-xs text-slate-300',
          item.workStyle
        )
      );
    }
    headerRow.appendChild(infoRow);

    const cachedDate = !item.publishedAt && href !== '#' ? getCachedPublishedAt(href) : undefined;
    const effectivePublishedAt = item.publishedAt ?? (cachedDate ?? undefined);
    const needsLookup = !effectivePublishedAt && cachedDate === undefined && href !== '#';

    const elapsedBadge = el('span');
    if (href !== '#') {
      elapsedBadge.dataset.jobDateUrl = href;
    }
    applyElapsedBadgeState(elapsedBadge, effectivePublishedAt, needsLookup);
    headerRow.appendChild(elapsedBadge);
    top.appendChild(headerRow);

    if (needsLookup) {
      if (dateObserver) {
        card.dataset.observeDateUrl = href;
        dateObserver.observe(card);
      } else {
        queueDateLookup(href);
      }
    }

    const metaRow = el('div', 'flex flex-wrap items-center justify-between gap-2 mb-2.5');
    const badgeWrap = el('div', 'flex flex-wrap items-center gap-1.5');
    badgeWrap.appendChild(
      el(
        'span',
        'inline-flex items-center rounded-md bg-indigo-500/15 border border-indigo-500/25 px-2 py-0.5 text-[0.6875rem] font-medium text-indigo-300',
        item.sourceName
      )
    );
    if (item.isManual) {
      badgeWrap.appendChild(
        el(
          'span',
          'inline-flex items-center rounded-md bg-sky-500/15 border border-sky-500/25 px-2 py-0.5 text-[0.6875rem] font-medium text-sky-300',
          '手動登録'
        )
      );
    }
    if (isFrontendFocused(item)) {
      badgeWrap.appendChild(
        el(
          'span',
          'inline-flex items-center rounded-md bg-violet-500/15 border border-violet-500/25 px-2 py-0.5 text-[0.6875rem] font-medium text-violet-300',
          'FE寄り'
        )
      );
    }
    if (isFullRemote(item)) {
      badgeWrap.appendChild(
        el(
          'span',
          'inline-flex items-center rounded-md bg-teal-500/15 border border-teal-500/25 px-2 py-0.5 text-[0.6875rem] font-medium text-teal-300',
          '完全フルリモート'
        )
      );
    }
    metaRow.appendChild(badgeWrap);
    top.appendChild(metaRow);

    // ストレッチリンク（after:inset-0）によりパネル全体をクリック・中クリック対応にする
    const titleLink = el(
      'a',
      "block text-base font-bold leading-snug text-slate-100 group-hover:text-indigo-300 transition line-clamp-2 focus:outline-none focus-visible:text-indigo-300 after:content-[''] after:absolute after:inset-0 after:z-0 after:rounded-2xl",
      item.title
    );
    titleLink.href = href;
    titleLink.target = '_blank';
    titleLink.rel = 'noopener noreferrer';
    top.appendChild(titleLink);

    if (item.company) {
      top.appendChild(el('p', 'mt-1.5 text-xs font-medium text-slate-400', item.company));
    }

    if (item.description) {
      top.appendChild(
        el('p', 'mt-3 text-xs leading-relaxed text-slate-400 line-clamp-3', item.description)
      );
    }

    card.appendChild(top);

    const footer = el('div', 'mt-4 pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2');
    const tagsWrap = el('div', 'flex flex-wrap gap-1.5');
    for (const tag of item.tags.slice(0, 6)) {
      tagsWrap.appendChild(
        el('span', 'rounded-md bg-slate-800/90 px-2 py-0.5 text-[0.6875rem] text-slate-300', `#${tag}`)
      );
    }
    footer.appendChild(tagsWrap);

    const actionWrap = el('div', 'flex items-center gap-2 ml-auto');
    if (item.isManual) {
      const removeBtn = el(
        'button',
        'relative z-10 text-xs text-rose-400 hover:text-rose-300 cursor-pointer',
        '削除'
      );
      removeBtn.type = 'button';
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void handleDeleteManualJob(item.id);
      });
      actionWrap.appendChild(removeBtn);
    }

    actionWrap.appendChild(
      el(
        'span',
        'text-xs font-medium text-indigo-400 group-hover:text-indigo-300 transition',
        '詳細を見る ↗'
      )
    );
    footer.appendChild(actionWrap);

    card.appendChild(footer);
    container.appendChild(card);
  }
}

async function loadAll(): Promise<void> {
  state.loading = true;
  renderJobs();

  try {
    const [srcRes, jobsRes] = await Promise.all([
      fetch('/api/sources', { cache: 'no-store' }),
      fetch('/api/jobs', { cache: 'no-store' }),
    ]);

    if (srcRes.ok) {
      const srcJson = (await srcRes.json()) as { sources: JobSource[] };
      state.sources = srcJson.sources || [];
    }

    if (jobsRes.ok) {
      const jobsJson = (await jobsRes.json()) as JobsApiResponse;
      state.results = jobsJson.results || [];
      state.items = (jobsJson.items || []).map((item) => {
        if (item.publishedAt) return item;
        const cached = getCachedPublishedAt(safeHref(item.url));
        return cached ? { ...item, publishedAt: cached } : item;
      });
      state.reportedTotalJobs = jobsJson.summary?.reportedTotalJobs ?? state.items.length;
      state.fetchedAt = jobsJson.fetchedAt;
    }
  } catch (err) {
    console.error(err);
    showToast('データの取得に失敗しました。', 'error');
  } finally {
    state.loading = false;
    renderSummary();
    renderSourceSelects();
    renderSourcesList();
    renderTagChips();
    renderJobs();
  }
}

async function handleAddSource(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const fd = new FormData(form);

  const payload = {
    name: String(fd.get('name') || '').trim(),
    url: String(fd.get('url') || '').trim(),
    type: String(fd.get('type') || 'auto') as SourceType,
    fetchAllPages: fd.get('fetchAllPages') === 'on',
    maxPages: Number.parseInt(String(fd.get('maxPages') || '20'), 10) || 20,
    selectorConfig: {
      item: String(fd.get('selectorItem') || '').trim(),
      title: String(fd.get('selectorTitle') || '').trim(),
      link: String(fd.get('selectorLink') || '').trim(),
      company: String(fd.get('selectorCompany') || '').trim(),
      price: String(fd.get('selectorPrice') || '').trim(),
      tags: String(fd.get('selectorTags') || '').trim(),
    },
  };

  const res = await fetch('/api/sources', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const data = (await res.json()) as { error?: string };
  if (!res.ok) {
    showToast(data.error || 'URLの追加に失敗しました。', 'error');
    return;
  }

  form.reset();
  showToast('取得元URLを追加しました。');
  await loadAll();
}

async function handleToggleSource(source: JobSource): Promise<void> {
  const res = await fetch('/api/sources', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: source.id, enabled: !source.enabled }),
  });

  if (!res.ok) {
    showToast('状態の更新に失敗しました。', 'error');
    return;
  }
  await loadAll();
}

async function handleDeleteSource(source: JobSource): Promise<void> {
  if (!window.confirm(`「${source.name}」を登録URLから削除しますか？`)) return;
  const res = await fetch(`/api/sources?id=${encodeURIComponent(source.id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    showToast('URLの削除に失敗しました。', 'error');
    return;
  }
  showToast('登録URLを削除しました。');
  await loadAll();
}

async function handleImportSingle(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const fd = new FormData(form);

  const payload = {
    sourceId: String(fd.get('sourceId') || 'manual'),
    title: String(fd.get('title') || '').trim(),
    url: String(fd.get('url') || '').trim(),
    company: String(fd.get('company') || '').trim(),
    compensation: String(fd.get('compensation') || '').trim(),
    workStyle: String(fd.get('workStyle') || '').trim(),
    tags: String(fd.get('tags') || '').trim(),
    description: String(fd.get('description') || '').trim(),
  };

  const res = await fetch('/api/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { error?: string };
  if (!res.ok) {
    showToast(data.error || '登録に失敗しました。', 'error');
    return;
  }

  form.reset();
  document.getElementById('import-modal')?.classList.add('hidden');
  showToast('案件を手動登録しました。');
  await loadAll();
}

async function handleImportBulkJson(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const fd = new FormData(form);
  const sourceId = String(fd.get('bulkSourceId') || 'manual');
  const rawJson = String(fd.get('jsonText') || '').trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    showToast('JSONの構文が正しくありません。', 'error');
    return;
  }

  const items = Array.isArray(parsed) ? parsed : [parsed];
  const res = await fetch('/api/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceId, items }),
  });

  const data = (await res.json()) as { error?: string; count?: number };
  if (!res.ok) {
    showToast(data.error || '一括インポートに失敗しました。', 'error');
    return;
  }

  form.reset();
  document.getElementById('import-modal')?.classList.add('hidden');
  showToast(`${data.count ?? 0} 件の案件をインポートしました。`);
  await loadAll();
}

async function handleDeleteManualJob(id: string): Promise<void> {
  const res = await fetch(`/api/import?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    showToast('削除に失敗しました。', 'error');
    return;
  }
  showToast('手動登録案件を削除しました。');
  await loadAll();
}

function init(): void {
  document.getElementById('btn-refresh')?.addEventListener('click', () => loadAll());

  document.getElementById('add-source-form')?.addEventListener('submit', (e) => {
    void handleAddSource(e as SubmitEvent);
  });

  document.getElementById('search-keyword')?.addEventListener('input', (e) => {
    state.keyword = (e.currentTarget as HTMLInputElement).value;
    renderJobs();
  });

  document.getElementById('filter-source')?.addEventListener('change', (e) => {
    state.selectedSourceId = (e.currentTarget as HTMLSelectElement).value;
    renderJobs();
  });

  document.getElementById('sort-buttons')?.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-sort-key]');
    const nextKey = target?.dataset.sortKey as SortKey | undefined;
    if (!nextKey) return;

    if (state.sortKey === nextKey) {
      state.sortDirection = state.sortDirection === 'desc' ? 'asc' : 'desc';
    } else {
      const meta = SORT_OPTIONS.find((opt) => opt.key === nextKey);
      state.sortKey = nextKey;
      state.sortDirection = meta?.defaultDirection ?? 'desc';
    }
    renderSortControls();
    renderJobs();
  });

  document.getElementById('btn-sort-direction')?.addEventListener('click', () => {
    state.sortDirection = state.sortDirection === 'desc' ? 'asc' : 'desc';
    renderSortControls();
    renderJobs();
  });

  renderSortControls();

  const modal = document.getElementById('import-modal');
  document.getElementById('btn-open-import')?.addEventListener('click', () => {
    modal?.classList.remove('hidden');
  });
  document.getElementById('btn-close-import')?.addEventListener('click', () => {
    modal?.classList.add('hidden');
  });
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.add('hidden');
  });

  const tabSingle = document.getElementById('tab-single');
  const tabBulk = document.getElementById('tab-bulk');
  const formSingle = document.getElementById('import-single-form');
  const formBulk = document.getElementById('import-bulk-form');

  tabSingle?.addEventListener('click', () => {
    formSingle?.classList.remove('hidden');
    formBulk?.classList.add('hidden');
    tabSingle.className = 'flex-1 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white cursor-pointer';
    if (tabBulk) tabBulk.className = 'flex-1 rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-700 cursor-pointer';
  });

  tabBulk?.addEventListener('click', () => {
    formBulk?.classList.remove('hidden');
    formSingle?.classList.add('hidden');
    tabBulk.className = 'flex-1 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white cursor-pointer';
    if (tabSingle) tabSingle.className = 'flex-1 rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-700 cursor-pointer';
  });

  formSingle?.addEventListener('submit', (e) => {
    void handleImportSingle(e as SubmitEvent);
  });

  formBulk?.addEventListener('submit', (e) => {
    void handleImportBulkJson(e as SubmitEvent);
  });

  void loadAll();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
