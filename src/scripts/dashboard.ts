import type { JobItem, JobSource, JobsApiResponse, SourceFetchResult, SourceType } from '@/lib/types';
import {
  AUTO_REFRESH_INTERVAL_MS,
  formatAutoRefreshStatus,
  getNextAutoRefreshAt,
  getRemainingAutoRefreshMs,
  shouldTriggerAutoRefresh,
} from '@/lib/autoRefresh';
import {
  CLICKED_JOBS_STORAGE_KEY,
  getJobClickKey,
  isJobClicked,
  parseClickedJobs,
  recordClickedJob,
} from '@/lib/clickedJobs';
import {
  DASHBOARD_CACHE_STORAGE_KEY,
  DASHBOARD_CACHE_TTL_MS,
  isDashboardCacheFresh,
  parseDashboardCache,
  serializeDashboardCache,
  type CachedDashboardSnapshot,
} from '@/lib/dashboardCache';
import { formatElapsedDays, type ElapsedTone } from '@/lib/dateElapsed';
import {
  SORT_OPTIONS,
  evaluateJobRecommendation,
  getFullRemoteLevel,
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
  loadedFromCache: boolean;
}

const SORT_PREF_KEY = 'jobloader_sort_pref_v1';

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
  loadedFromCache: false,
};

function isValidSortKey(value: unknown): value is SortKey {
  return typeof value === 'string' && SORT_OPTIONS.some((opt) => opt.key === value);
}

function isValidSortDirection(value: unknown): value is SortDirection {
  return value === 'asc' || value === 'desc';
}

function loadSortPreference(): { sortKey: SortKey; sortDirection: SortDirection } {
  try {
    const raw = window.localStorage.getItem(SORT_PREF_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { key?: unknown; direction?: unknown };
      if (isValidSortKey(parsed.key)) {
        const meta = SORT_OPTIONS.find((opt) => opt.key === parsed.key);
        const sortDirection = isValidSortDirection(parsed.direction)
          ? parsed.direction
          : (meta?.defaultDirection ?? 'desc');
        return { sortKey: parsed.key, sortDirection };
      }
    }
  } catch {
    // localStorage 利用不可・破損時は既定値を使用
  }
  return { sortKey: 'registered', sortDirection: 'desc' };
}

function saveSortPreference(sortKey: SortKey, sortDirection: SortDirection): void {
  try {
    window.localStorage.setItem(
      SORT_PREF_KEY,
      JSON.stringify({ key: sortKey, direction: sortDirection })
    );
  } catch {
    // プライベートモード・容量超過等は無視
  }
}

let clickedJobsMem: Record<string, number> | null = null;

function loadClickedJobs(): Record<string, number> {
  if (clickedJobsMem) return clickedJobsMem;
  try {
    clickedJobsMem = parseClickedJobs(window.localStorage.getItem(CLICKED_JOBS_STORAGE_KEY));
  } catch {
    clickedJobsMem = {};
  }
  return clickedJobsMem;
}

function saveClickedJobs(map: Record<string, number>): void {
  clickedJobsMem = map;
  try {
    window.localStorage.setItem(CLICKED_JOBS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // プライベートモード・容量超過等は無視
  }
}

function applyClickedCardStyle(
  card: HTMLElement,
  titleLink: HTMLAnchorElement,
  detailCta: HTMLSpanElement,
  visitedBadge: HTMLSpanElement,
  clicked: boolean
): void {
  card.dataset.clicked = clicked ? 'true' : 'false';
  card.className = clicked
    ? 'relative group flex flex-col justify-between rounded-2xl border border-purple-500/40 bg-purple-950/35 p-5 shadow-sm transition opacity-80 hover:opacity-100 hover:border-purple-400/60 hover:bg-purple-950/45 cursor-pointer'
    : 'relative group flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-sm transition hover:border-indigo-500/50 hover:bg-slate-900 cursor-pointer';
  titleLink.className = clicked
    ? "block text-base font-bold leading-snug text-purple-300 group-hover:text-purple-200 transition line-clamp-2 focus:outline-none focus-visible:text-purple-200 after:content-[''] after:absolute after:inset-0 after:z-0 after:rounded-2xl"
    : "block text-base font-bold leading-snug text-slate-100 group-hover:text-indigo-300 transition line-clamp-2 focus:outline-none focus-visible:text-indigo-300 after:content-[''] after:absolute after:inset-0 after:z-0 after:rounded-2xl";
  detailCta.className = clicked
    ? 'text-xs font-medium text-purple-300/90 group-hover:text-purple-200 transition'
    : 'text-xs font-medium text-indigo-400 group-hover:text-indigo-300 transition';
  detailCta.textContent = clicked ? 'もう一度見る ↗' : '詳細を見る ↗';
  visitedBadge.classList.toggle('hidden', !clicked);
}

function markJobAsClicked(clickKey: string): void {
  if (!clickKey) return;
  const next = recordClickedJob(loadClickedJobs(), clickKey, Date.now());
  saveClickedJobs(next);

  const cards = document.querySelectorAll<HTMLElement>('[data-job-click-key]');
  for (const card of cards) {
    if (card.dataset.jobClickKey !== clickKey) continue;
    const titleLink = card.querySelector<HTMLAnchorElement>('[data-job-title-link]');
    const detailCta = card.querySelector<HTMLSpanElement>('[data-job-detail-cta]');
    const visitedBadge = card.querySelector<HTMLSpanElement>('[data-job-visited-badge]');
    if (titleLink && detailCta && visitedBadge) {
      applyClickedCardStyle(card, titleLink, detailCta, visitedBadge, true);
    }
  }
}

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

const ERROR_DISPLAY_DURATION_MS = 10_000;
const INFO_TOAST_DURATION_MS = 4_000;

let toastTimer: number | null = null;
let fetchErrorTimer: number | null = null;
let fetchErrorCountdownTimer: number | null = null;
let autoRefreshTimer: number | null = null;
let nextAutoRefreshAt: number | null = null;

function clearAutoRefreshTimer(): void {
  if (autoRefreshTimer !== null) {
    window.clearTimeout(autoRefreshTimer);
    autoRefreshTimer = null;
  }
}

function scheduleNextAutoRefresh(baseTimeMs: number = Date.now()): void {
  clearAutoRefreshTimer();
  nextAutoRefreshAt = getNextAutoRefreshAt(baseTimeMs, AUTO_REFRESH_INTERVAL_MS);
  const delayMs = getRemainingAutoRefreshMs(nextAutoRefreshAt, Date.now());
  autoRefreshTimer = window.setTimeout(() => {
    autoRefreshTimer = null;
    void triggerAutoRefreshIfDue();
  }, delayMs);
}

function triggerAutoRefreshIfDue(): void {
  if (state.loading) return;
  if (shouldTriggerAutoRefresh(nextAutoRefreshAt)) {
    void loadAll('auto');
    return;
  }
  // スリープ復帰やバックグラウンドスロットリングによるタイマーずれを補正する
  if (nextAutoRefreshAt !== null) {
    clearAutoRefreshTimer();
    const remainingMs = getRemainingAutoRefreshMs(nextAutoRefreshAt, Date.now());
    autoRefreshTimer = window.setTimeout(() => {
      autoRefreshTimer = null;
      void triggerAutoRefreshIfDue();
    }, remainingMs);
  }
}

interface FetchErrorEntry {
  title: string;
  detail: string;
}

function hideFetchErrorBanner(): void {
  if (fetchErrorTimer !== null) {
    window.clearTimeout(fetchErrorTimer);
    fetchErrorTimer = null;
  }
  if (fetchErrorCountdownTimer !== null) {
    window.clearInterval(fetchErrorCountdownTimer);
    fetchErrorCountdownTimer = null;
  }
  const banner = document.getElementById('fetch-error-banner');
  if (!banner) return;
  banner.classList.add('hidden');
  banner.innerHTML = '';
}

function showFetchErrorBanner(
  errors: FetchErrorEntry[],
  durationMs: number = ERROR_DISPLAY_DURATION_MS
): void {
  hideFetchErrorBanner();
  if (errors.length === 0) return;

  const banner = document.getElementById('fetch-error-banner');
  if (!banner) return;

  let remainingSec = Math.max(1, Math.ceil(durationMs / 1000));

  const headerRow = el('div', 'flex flex-wrap items-center justify-between gap-2');
  headerRow.appendChild(
    el(
      'p',
      'text-xs font-bold text-rose-200',
      `データ取得に失敗した項目があります（${errors.length}件）`
    )
  );

  const controls = el('div', 'flex items-center gap-2.5');
  const countdownEl = el(
    'span',
    'text-[0.6875rem] font-medium text-rose-300/80 tabular-nums',
    `${remainingSec}秒後に閉じます`
  );
  controls.appendChild(countdownEl);

  const closeBtn = el(
    'button',
    'rounded-md border border-rose-500/30 bg-rose-900/50 px-1.5 py-0.5 text-xs text-rose-200 hover:bg-rose-900 cursor-pointer',
    '✕'
  );
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'エラー表示を閉じる');
  closeBtn.addEventListener('click', () => hideFetchErrorBanner());
  controls.appendChild(closeBtn);
  headerRow.appendChild(controls);
  banner.appendChild(headerRow);

  const list = el('ul', 'mt-2 space-y-1 text-xs leading-relaxed text-rose-100/95');
  for (const err of errors) {
    const li = el('li', 'flex flex-col sm:flex-row sm:gap-1.5');
    li.appendChild(el('span', 'font-semibold text-rose-200 shrink-0', `・${err.title}:`));
    li.appendChild(el('span', 'text-rose-100/90 break-words', err.detail));
    list.appendChild(li);
  }
  banner.appendChild(list);
  banner.classList.remove('hidden');

  fetchErrorCountdownTimer = window.setInterval(() => {
    remainingSec -= 1;
    if (remainingSec <= 0) {
      hideFetchErrorBanner();
      return;
    }
    countdownEl.textContent = `${remainingSec}秒後に閉じます`;
  }, 1000);

  fetchErrorTimer = window.setTimeout(() => {
    hideFetchErrorBanner();
  }, durationMs);
}

function showToast(
  message: string,
  kind: 'info' | 'error' = 'info',
  durationMs?: number
): void {
  const toast = document.getElementById('toast');
  if (!toast) return;
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  toast.textContent = message;
  toast.className = `fixed bottom-5 right-5 z-50 max-w-md whitespace-pre-line rounded-xl border px-4 py-3 text-sm font-medium shadow-xl transition-all ${
    kind === 'error'
      ? 'border-rose-500/40 bg-rose-950/95 text-rose-200'
      : 'border-indigo-500/40 bg-slate-900/95 text-slate-100'
  }`;
  toast.classList.remove('hidden');
  const timeout = durationMs ?? (kind === 'error' ? ERROR_DISPLAY_DURATION_MS : INFO_TOAST_DURATION_MS);
  toastTimer = window.setTimeout(() => {
    toast.classList.add('hidden');
    toastTimer = null;
  }, timeout);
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
  if (updatedEl) {
    updatedEl.textContent = formatAutoRefreshStatus(
      state.fetchedAt,
      nextAutoRefreshAt,
      state.loadedFromCache
    );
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
        item.location || '',
        item.weeklyDays || '',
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

function createRecommendationScoreBadge(item: JobItem, emphasized = false): HTMLSpanElement {
  const rec = evaluateJobRecommendation(item);
  const toneCls = rec.isBadJob
    ? 'border-rose-500/35 bg-rose-500/10 text-rose-300'
    : rec.score >= 80
      ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
      : rec.score >= 60
        ? 'border-indigo-400/35 bg-indigo-500/15 text-indigo-200'
        : 'border-slate-700 bg-slate-800/80 text-slate-300';

  const badge = el(
    'span',
    emphasized
      ? `inline-flex items-baseline gap-1.5 rounded-xl border px-3 py-1.5 font-semibold whitespace-nowrap ${toneCls}`
      : `inline-flex items-baseline gap-1 rounded-lg border px-2 py-1 text-xs font-semibold whitespace-nowrap ${toneCls}`
  );
  badge.appendChild(
    el('span', emphasized ? 'text-[1.375rem] opacity-85 leading-none' : 'text-[0.6875rem] opacity-80', 'おすすめ')
  );
  badge.appendChild(
    el('span', emphasized ? 'text-[1.5rem] font-bold tabular-nums leading-none' : 'font-bold tabular-nums leading-none', `${rec.score}`)
  );
  badge.title = rec.isBadJob
    ? `おすすめスコア: ${rec.score}点（除外対象: ${rec.badReasons.join(' / ')}）`
    : `おすすめスコア: ${rec.score}点 / 100点`;
  return badge;
}

function createCompensationBadge(compensation: string, emphasized = false): HTMLSpanElement {
  const badge = el(
    'span',
    emphasized
      ? 'inline-flex flex-wrap items-baseline rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-3 py-1.5 text-[1.5rem] font-semibold leading-tight text-emerald-300'
      : 'inline-flex flex-wrap items-baseline rounded-lg bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-1 text-xs font-semibold text-emerald-300'
  );
  // 通常時は数字部分のみ +4pt、強調時はベース・数字ともに 2 倍サイズで表示
  const numCls = emphasized
    ? 'text-[2.1666rem] font-bold leading-none'
    : 'text-[1.0833rem] font-bold leading-none';
  const parts = compensation.split(/([\d,]+(?:\.\d+)?)/g);
  for (const part of parts) {
    if (!part) continue;
    if (/^[\d,]+(?:\.\d+)?$/.test(part)) {
      badge.appendChild(el('span', numCls, part));
    } else {
      badge.appendChild(document.createTextNode(part));
    }
  }
  return badge;
}

function createPromotedSortBadge(item: JobItem, sortKey: SortKey): HTMLSpanElement | null {
  switch (sortKey) {
    case 'source':
      return el(
        'span',
        'inline-flex max-w-full items-center rounded-xl border border-indigo-500/35 bg-indigo-500/15 px-3 py-1 text-[1.375rem] font-semibold leading-snug text-indigo-200 break-words',
        item.sourceName
      );
    case 'frontend': {
      const focused = isFrontendFocused(item);
      return el(
        'span',
        focused
          ? 'inline-flex items-center rounded-xl border border-violet-500/35 bg-violet-500/15 px-3 py-1 text-[1.375rem] font-semibold leading-snug text-violet-200'
          : 'inline-flex items-center rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-1 text-[1.375rem] font-semibold leading-snug text-slate-400',
        focused ? 'FE寄り' : '非FE'
      );
    }
    case 'fullRemote': {
      const level = getFullRemoteLevel(item);
      const label =
        level === 3
          ? '完全フルリモート'
          : level === 2
            ? 'リモート可'
            : level === 0
              ? '出社・常駐'
              : 'リモート記載なし';
      const cls =
        level === 3
          ? 'border-teal-500/35 bg-teal-500/15 text-teal-200'
          : level === 2
            ? 'border-sky-500/35 bg-sky-500/15 text-sky-200'
            : level === 0
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
              : 'border-slate-700 bg-slate-800/80 text-slate-400';
      return el(
        'span',
        `inline-flex items-center rounded-xl border px-3 py-1 text-[1.375rem] font-semibold leading-snug ${cls}`,
        label
      );
    }
    default:
      return null;
  }
}

const DETAIL_CACHE_KEY = 'jobloader_job_details_v2';
const DETAIL_CACHE_FOUND_TTL_MS = 12 * 60 * 60 * 1000;
const DETAIL_CACHE_MISS_TTL_MS = 30 * 60 * 1000;
const DETAIL_CACHE_MAX_ENTRIES = 1_000;
const DETAIL_BATCH_SIZE = 10;

interface ResolvedJobDetail {
  publishedAt: string | null;
  weeklyDays: string | null;
  location: string | null;
}

interface LocalDetailCacheEntry extends ResolvedJobDetail {
  exp: number;
}

let detailCacheMem: Record<string, LocalDetailCacheEntry> | null = null;
let dateObserver: IntersectionObserver | null = null;
const pendingDetailQueue = new Set<string>();
const inFlightDetailUrls = new Set<string>();
let detailFlushTimer: number | null = null;

function loadDetailCache(): Record<string, LocalDetailCacheEntry> {
  if (detailCacheMem) return detailCacheMem;
  const now = Date.now();
  const cleaned: Record<string, LocalDetailCacheEntry> = {};
  try {
    const raw = window.localStorage.getItem(DETAIL_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, LocalDetailCacheEntry>;
      if (parsed && typeof parsed === 'object') {
        for (const [k, entry] of Object.entries(parsed)) {
          if (entry && typeof entry.exp === 'number' && entry.exp > now) {
            cleaned[k] = {
              publishedAt: entry.publishedAt ?? null,
              weeklyDays: entry.weeklyDays ?? null,
              location: entry.location ?? null,
              exp: entry.exp,
            };
          }
        }
      }
    }
  } catch {
    // localStorage 利用不可時はメモリのみ使用
  }
  detailCacheMem = cleaned;
  return cleaned;
}

function getCachedDetail(url: string): ResolvedJobDetail | undefined {
  const cache = loadDetailCache();
  const entry = cache[url];
  if (!entry) return undefined;
  if (entry.exp <= Date.now()) {
    delete cache[url];
    return undefined;
  }
  return {
    publishedAt: entry.publishedAt,
    weeklyDays: entry.weeklyDays,
    location: entry.location,
  };
}

function saveCachedDetails(updates: Record<string, ResolvedJobDetail>): void {
  const cache = loadDetailCache();
  const now = Date.now();
  for (const [url, detail] of Object.entries(updates)) {
    const hasAny = Boolean(detail.publishedAt || detail.weeklyDays || detail.location);
    cache[url] = {
      publishedAt: detail.publishedAt ?? null,
      weeklyDays: detail.weeklyDays ?? null,
      location: detail.location ?? null,
      exp: now + (hasAny ? DETAIL_CACHE_FOUND_TTL_MS : DETAIL_CACHE_MISS_TTL_MS),
    };
  }
  const keys = Object.keys(cache);
  if (keys.length > DETAIL_CACHE_MAX_ENTRIES) {
    keys.sort((a, b) => cache[a].exp - cache[b].exp);
    for (const oldKey of keys.slice(0, keys.length - DETAIL_CACHE_MAX_ENTRIES)) {
      delete cache[oldKey];
    }
  }
  try {
    window.localStorage.setItem(DETAIL_CACHE_KEY, JSON.stringify(cache));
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

function createConditionChip(label: string, value: string, muted = false): HTMLSpanElement {
  const chip = el(
    'span',
    muted
      ? 'inline-flex max-w-full items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/80 px-2 py-0.5 text-[0.6875rem] text-slate-500'
      : 'inline-flex max-w-full items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-800/75 px-2 py-0.5 text-[0.6875rem] text-slate-200'
  );
  chip.appendChild(el('span', 'shrink-0 text-slate-400', label));
  chip.appendChild(el('span', muted ? 'truncate' : 'truncate font-medium', value));
  return chip;
}

function applyConditionsRowState(
  row: HTMLDivElement,
  weeklyDays: string | null | undefined,
  location: string | null | undefined,
  isPending: boolean
): void {
  row.innerHTML = '';

  if (weeklyDays) {
    row.appendChild(createConditionChip('週出勤', weeklyDays));
  } else if (isPending) {
    row.appendChild(createConditionChip('週出勤', '確認中…', true));
  }

  if (location) {
    row.appendChild(createConditionChip('勤務地', location));
  } else if (isPending) {
    row.appendChild(createConditionChip('勤務地', '確認中…', true));
  }

  row.classList.toggle('hidden', row.childElementCount === 0);
}

function updateDomDetailsForUrl(url: string, resolved: ResolvedJobDetail): void {
  const badges = document.querySelectorAll<HTMLSpanElement>('[data-job-date-url]');
  for (const badge of badges) {
    if (badge.dataset.jobDateUrl !== url) continue;
    const effectiveDate = badge.dataset.initialPublishedAt || resolved.publishedAt;
    applyElapsedBadgeState(badge, effectiveDate, false);
  }

  const rows = document.querySelectorAll<HTMLDivElement>('[data-job-conditions-url]');
  for (const row of rows) {
    if (row.dataset.jobConditionsUrl !== url) continue;
    const effectiveWeekly = row.dataset.initialWeeklyDays || resolved.weeklyDays;
    const effectiveLocation = row.dataset.initialLocation || resolved.location;
    applyConditionsRowState(row, effectiveWeekly, effectiveLocation, false);
  }
}

async function flushPendingDetails(): Promise<void> {
  detailFlushTimer = null;
  if (pendingDetailQueue.size === 0) return;

  const batch: string[] = [];
  for (const url of pendingDetailQueue) {
    if (batch.length >= DETAIL_BATCH_SIZE) break;
    pendingDetailQueue.delete(url);
    if (inFlightDetailUrls.has(url)) continue;
    const cached = getCachedDetail(url);
    if (cached !== undefined) {
      updateDomDetailsForUrl(url, cached);
      continue;
    }
    inFlightDetailUrls.add(url);
    batch.push(url);
  }

  if (pendingDetailQueue.size > 0) {
    scheduleDetailFlush(120);
  }
  if (batch.length === 0) return;

  const emptyDetail: ResolvedJobDetail = {
    publishedAt: null,
    weeklyDays: null,
    location: null,
  };

  try {
    const res = await fetch('/api/job-dates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: batch }),
    });
    if (!res.ok) {
      for (const url of batch) {
        updateDomDetailsForUrl(url, emptyDetail);
      }
      return;
    }

    const data = (await res.json()) as {
      dates?: Record<string, string | null>;
      details?: Record<string, ResolvedJobDetail>;
    };
    const normalizedUpdates: Record<string, ResolvedJobDetail> = {};
    for (const url of batch) {
      const fromDetails = data.details?.[url];
      normalizedUpdates[url] = {
        publishedAt: fromDetails?.publishedAt ?? data.dates?.[url] ?? null,
        weeklyDays: fromDetails?.weeklyDays ?? null,
        location: fromDetails?.location ?? null,
      };
    }
    saveCachedDetails(normalizedUpdates);

    for (const url of batch) {
      const resolved = normalizedUpdates[url] ?? emptyDetail;
      for (const item of state.items) {
        if (safeHref(item.url) !== url) continue;
        if (!item.publishedAt && resolved.publishedAt) item.publishedAt = resolved.publishedAt;
        if (!item.weeklyDays && resolved.weeklyDays) item.weeklyDays = resolved.weeklyDays;
        if (!item.location && resolved.location) item.location = resolved.location;
      }
      updateDomDetailsForUrl(url, resolved);
    }
  } catch {
    for (const url of batch) {
      updateDomDetailsForUrl(url, emptyDetail);
    }
  } finally {
    for (const url of batch) {
      inFlightDetailUrls.delete(url);
    }
  }
}

function scheduleDetailFlush(delayMs: number = 60): void {
  if (detailFlushTimer !== null) return;
  detailFlushTimer = window.setTimeout(() => {
    void flushPendingDetails();
  }, delayMs);
}

function queueDetailLookup(url: string): void {
  if (!url || url === '#') return;
  if (inFlightDetailUrls.has(url)) return;
  const cached = getCachedDetail(url);
  if (cached !== undefined) {
    updateDomDetailsForUrl(url, cached);
    return;
  }
  pendingDetailQueue.add(url);
  scheduleDetailFlush(60);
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

  const baseItems = getFilteredItems();
  const filtered = sortJobs(baseItems, {
    key: state.sortKey,
    direction: state.sortDirection,
  });
  const excludedCount =
    state.sortKey === 'recommended' ? Math.max(0, baseItems.length - filtered.length) : 0;
  const countText =
    excludedCount > 0
      ? `${filtered.length} 件表示（除外 ${excludedCount} 件 / 全 ${state.items.length} 件）`
      : `${filtered.length} 件表示（全 ${state.items.length} 件）`;
  if (countLabel) {
    countLabel.textContent = countText;
  }
  if (visibleCountLabel) {
    visibleCountLabel.textContent =
      excludedCount > 0
        ? `${filtered.length} 件（除外 ${excludedCount} 件）`
        : filtered.length === state.items.length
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
            queueDetailLookup(url);
          }
        }
      },
      { rootMargin: '250px 0px' }
    );
  }

  const clickedJobsMap = loadClickedJobs();

  for (const item of filtered) {
    const href = safeHref(item.url);
    const clickKey = getJobClickKey(href, item.id);
    const clicked = isJobClicked(clickedJobsMap, clickKey);
    const card = el('article');
    if (clickKey) {
      card.dataset.jobClickKey = clickKey;
    }

    const top = el('div');

    // カード最上段: 登録順以外のソート時は対応項目を2倍サイズで先頭に移動、右肩に経過日数バッジを常時表示
    const headerRow = el('div', 'mb-2.5 flex items-start justify-between gap-2');
    const infoRow = el('div', 'flex min-w-0 flex-1 flex-wrap items-center gap-2');
    const isPriceSort = state.sortKey === 'price';
    const isRecommendedSort = state.sortKey === 'recommended';

    if (isPriceSort) {
      if (item.compensation) {
        infoRow.appendChild(createCompensationBadge(item.compensation, true));
      } else {
        infoRow.appendChild(
          el(
            'span',
            'inline-flex items-center rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-[1.5rem] font-semibold leading-tight text-slate-400',
            '金額不明'
          )
        );
      }
      infoRow.appendChild(createRecommendationScoreBadge(item, false));
    } else {
      const promoted = createPromotedSortBadge(item, state.sortKey);
      if (promoted) {
        infoRow.appendChild(promoted);
      }
      infoRow.appendChild(createRecommendationScoreBadge(item, isRecommendedSort));
      if (item.compensation) {
        infoRow.appendChild(createCompensationBadge(item.compensation, false));
      }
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

    const cachedDetail = href !== '#' ? getCachedDetail(href) : undefined;
    const effectivePublishedAt = item.publishedAt ?? (cachedDetail?.publishedAt ?? undefined);
    const effectiveWeeklyDays = item.weeklyDays ?? (cachedDetail?.weeklyDays ?? undefined);
    const effectiveLocation = item.location ?? (cachedDetail?.location ?? undefined);
    const needsLookup =
      href !== '#' &&
      cachedDetail === undefined &&
      (!effectivePublishedAt || !effectiveWeeklyDays || !effectiveLocation);

    const elapsedBadge = el('span');
    if (href !== '#') {
      elapsedBadge.dataset.jobDateUrl = href;
      if (item.publishedAt) {
        elapsedBadge.dataset.initialPublishedAt = item.publishedAt;
      }
    }
    applyElapsedBadgeState(elapsedBadge, effectivePublishedAt, needsLookup && !effectivePublishedAt);
    headerRow.appendChild(elapsedBadge);
    top.appendChild(headerRow);

    if (needsLookup) {
      if (dateObserver) {
        card.dataset.observeDateUrl = href;
        dateObserver.observe(card);
      } else {
        queueDetailLookup(href);
      }
    }

    const metaRow = el('div', 'flex flex-wrap items-center justify-between gap-2 mb-2.5');
    const badgeWrap = el('div', 'flex flex-wrap items-center gap-1.5');
    if (state.sortKey !== 'source') {
      badgeWrap.appendChild(
        el(
          'span',
          'inline-flex items-center rounded-md bg-indigo-500/15 border border-indigo-500/25 px-2 py-0.5 text-[0.6875rem] font-medium text-indigo-300',
          item.sourceName
        )
      );
    }
    if (item.isManual) {
      badgeWrap.appendChild(
        el(
          'span',
          'inline-flex items-center rounded-md bg-sky-500/15 border border-sky-500/25 px-2 py-0.5 text-[0.6875rem] font-medium text-sky-300',
          '手動登録'
        )
      );
    }
    if (state.sortKey !== 'frontend' && isFrontendFocused(item)) {
      badgeWrap.appendChild(
        el(
          'span',
          'inline-flex items-center rounded-md bg-violet-500/15 border border-violet-500/25 px-2 py-0.5 text-[0.6875rem] font-medium text-violet-300',
          'FE寄り'
        )
      );
    }
    if (state.sortKey !== 'fullRemote' && isFullRemote(item)) {
      badgeWrap.appendChild(
        el(
          'span',
          'inline-flex items-center rounded-md bg-teal-500/15 border border-teal-500/25 px-2 py-0.5 text-[0.6875rem] font-medium text-teal-300',
          '完全フルリモート'
        )
      );
    }
    if (badgeWrap.childElementCount > 0) {
      metaRow.appendChild(badgeWrap);
      top.appendChild(metaRow);
    }

    // ストレッチリンク（after:inset-0）によりパネル全体をクリック・中クリック対応にする
    const titleLink = el('a', undefined, item.title);
    titleLink.dataset.jobTitleLink = 'true';
    titleLink.href = href;
    titleLink.target = '_blank';
    titleLink.rel = 'noopener noreferrer';
    titleLink.addEventListener('click', () => {
      markJobAsClicked(clickKey);
    });
    titleLink.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        markJobAsClicked(clickKey);
      }
    });
    top.appendChild(titleLink);

    if (item.company) {
      top.appendChild(el('p', 'mt-1.5 text-xs font-medium text-slate-400', item.company));
    }

    // 週出勤回数・勤務地の表示エリア（詳細ページからの遅延補完にも対応）
    const conditionsRow = el('div', 'mt-2.5 flex flex-wrap items-center gap-1.5');
    if (href !== '#') {
      conditionsRow.dataset.jobConditionsUrl = href;
      if (item.weeklyDays) conditionsRow.dataset.initialWeeklyDays = item.weeklyDays;
      if (item.location) conditionsRow.dataset.initialLocation = item.location;
    }
    applyConditionsRowState(conditionsRow, effectiveWeeklyDays, effectiveLocation, needsLookup);
    top.appendChild(conditionsRow);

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

    const visitedBadge = el(
      'span',
      'inline-flex items-center rounded-md border border-purple-500/35 bg-purple-500/15 px-2 py-0.5 text-[0.6875rem] font-medium text-purple-200',
      '閲覧済み'
    );
    visitedBadge.dataset.jobVisitedBadge = 'true';
    actionWrap.appendChild(visitedBadge);

    const detailCta = el('span');
    detailCta.dataset.jobDetailCta = 'true';
    actionWrap.appendChild(detailCta);
    footer.appendChild(actionWrap);

    applyClickedCardStyle(card, titleLink, detailCta, visitedBadge, clicked);

    card.appendChild(footer);
    container.appendChild(card);
  }
}

function setRefreshButtonBusy(busy: boolean): void {
  const btn = document.getElementById('btn-refresh') as HTMLButtonElement | null;
  if (!btn) return;
  btn.disabled = busy;
  btn.textContent = busy ? '↻ 取得中...' : '↻ 最新データを取得';
  btn.classList.toggle('opacity-60', busy);
  btn.classList.toggle('cursor-not-allowed', busy);
}

function mergeDetailCacheIntoItems(items: JobItem[]): JobItem[] {
  return items.map((item) => {
    const cached = getCachedDetail(safeHref(item.url));
    if (!cached) return item;
    return {
      ...item,
      publishedAt: item.publishedAt ?? (cached.publishedAt ?? undefined),
      weeklyDays: item.weeklyDays ?? (cached.weeklyDays ?? undefined),
      location: item.location ?? (cached.location ?? undefined),
    };
  });
}

function readDashboardCache(): CachedDashboardSnapshot | null {
  try {
    return parseDashboardCache(window.localStorage.getItem(DASHBOARD_CACHE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeDashboardCache(cachedAt: number): void {
  try {
    const serialized = serializeDashboardCache({
      cachedAt,
      fetchedAt: state.fetchedAt,
      reportedTotalJobs: state.reportedTotalJobs,
      sources: state.sources,
      results: state.results,
      items: state.items,
    });
    window.localStorage.setItem(DASHBOARD_CACHE_STORAGE_KEY, serialized);
  } catch {
    // プライベートモード・容量超過時はキャッシュ保存のみスキップ
  }
}

function hydrateFromDashboardCache(cached: CachedDashboardSnapshot): void {
  state.loading = false;
  state.sources = cached.sources;
  state.results = cached.results;
  state.items = mergeDetailCacheIntoItems(cached.items);
  state.reportedTotalJobs = cached.reportedTotalJobs;
  state.fetchedAt = cached.fetchedAt ?? new Date(cached.cachedAt).toISOString();
  state.loadedFromCache = true;
  scheduleNextAutoRefresh(cached.cachedAt);
  renderSummary();
  renderSourceSelects();
  renderSourcesList();
  renderTagChips();
  renderJobs();
}

async function loadAll(trigger: 'initial' | 'manual' | 'auto' = 'manual'): Promise<void> {
  if (state.loading) return;

  state.loading = true;
  clearAutoRefreshTimer();
  setRefreshButtonBusy(true);
  hideFetchErrorBanner();
  renderJobs();

  const fetchErrors: FetchErrorEntry[] = [];
  let savedCacheAt: number | null = null;

  try {
    const [srcRes, jobsRes] = await Promise.all([
      fetch('/api/sources', { cache: 'no-store' }),
      fetch('/api/jobs', { cache: 'no-store' }),
    ]);

    if (srcRes.ok) {
      const srcJson = (await srcRes.json()) as { sources: JobSource[] };
      state.sources = srcJson.sources || [];
    } else {
      fetchErrors.push({
        title: '取得元URL一覧 (/api/sources)',
        detail: `HTTP ${srcRes.status} ${srcRes.statusText || ''} で取得に失敗しました。`.trim(),
      });
    }

    if (jobsRes.ok) {
      const jobsJson = (await jobsRes.json()) as JobsApiResponse;
      state.results = jobsJson.results || [];
      state.items = mergeDetailCacheIntoItems(jobsJson.items || []);
      state.reportedTotalJobs = jobsJson.summary?.reportedTotalJobs ?? state.items.length;
      state.fetchedAt = jobsJson.fetchedAt;
      state.loadedFromCache = false;

      if (srcRes.ok) {
        savedCacheAt = Date.now();
        writeDashboardCache(savedCacheAt);
      }

      for (const result of state.results) {
        if (result.status === 'blocked' || result.status === 'error') {
          fetchErrors.push({
            title: result.source.name,
            detail:
              result.message ||
              (result.httpStatus
                ? `HTTP ${result.httpStatus} によりデータの取得に失敗しました。`
                : 'データの取得に失敗しました。'),
          });
        } else if (result.status === 'ok' && result.items.length === 0 && result.message) {
          fetchErrors.push({
            title: result.source.name,
            detail: result.message,
          });
        }
      }
    } else {
      fetchErrors.push({
        title: '案件一覧 (/api/jobs)',
        detail: `HTTP ${jobsRes.status} ${jobsRes.statusText || ''} で取得に失敗しました。`.trim(),
      });
    }
  } catch (err) {
    console.error(err);
    const detail =
      err instanceof Error && err.message
        ? `通信エラーによりデータの取得に失敗しました（${err.message}）。`
        : '通信エラーによりデータの取得に失敗しました。';
    fetchErrors.push({
      title: 'データ取得エラー',
      detail,
    });
  } finally {
    state.loading = false;
    setRefreshButtonBusy(false);
    scheduleNextAutoRefresh(savedCacheAt ?? Date.now());
    renderSummary();
    renderSourceSelects();
    renderSourcesList();
    renderTagChips();
    renderJobs();
    if (fetchErrors.length > 0) {
      showFetchErrorBanner(fetchErrors, ERROR_DISPLAY_DURATION_MS);
    } else if (trigger === 'auto') {
      showToast('自動更新（6時間経過）により最新データを再取得しました。');
    }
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
  document.getElementById('btn-refresh')?.addEventListener('click', () => {
    void loadAll('manual');
  });

  // タブ復帰・ウィンドウフォーカス・オンライン復帰時に6時間経過していれば即時再取得する
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      triggerAutoRefreshIfDue();
    }
  });
  window.addEventListener('focus', () => {
    triggerAutoRefreshIfDue();
  });
  window.addEventListener('online', () => {
    triggerAutoRefreshIfDue();
  });
  window.addEventListener('storage', (e) => {
    if (e.key === CLICKED_JOBS_STORAGE_KEY) {
      clickedJobsMem = parseClickedJobs(e.newValue);
      renderJobs();
    } else if (e.key === DASHBOARD_CACHE_STORAGE_KEY && !state.loading) {
      const updated = parseDashboardCache(e.newValue);
      if (isDashboardCacheFresh(updated, Date.now(), DASHBOARD_CACHE_TTL_MS)) {
        hydrateFromDashboardCache(updated!);
      }
    }
  });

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

  const savedSort = loadSortPreference();
  state.sortKey = savedSort.sortKey;
  state.sortDirection = savedSort.sortDirection;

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
    saveSortPreference(state.sortKey, state.sortDirection);
    renderSortControls();
    renderJobs();
  });

  document.getElementById('btn-sort-direction')?.addEventListener('click', () => {
    state.sortDirection = state.sortDirection === 'desc' ? 'asc' : 'desc';
    saveSortPreference(state.sortKey, state.sortDirection);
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

  // 6時間未満のキャッシュがあればAPIアクセスを省略して即時表示し、6時間以上経過・未保存時のみ取得する
  const cachedSnapshot = readDashboardCache();
  if (isDashboardCacheFresh(cachedSnapshot, Date.now(), DASHBOARD_CACHE_TTL_MS)) {
    hydrateFromDashboardCache(cachedSnapshot!);
  } else {
    void loadAll('initial');
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
