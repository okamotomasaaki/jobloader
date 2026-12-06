import type { Cheerio, CheerioAPI } from 'cheerio';
import type { AnyNode } from 'domhandler';
import type { JobItem } from './types';

// 「募集終了」などを明示する文言パターン（検索UIの「終了案件を除く」等は除外対象にしない）
const CLOSED_TEXT_RE =
  /(募集終了|受付終了|掲載終了|応募終了|募集停止|募集締切|応募締切|案件終了|募集は終了|掲載は終了|終了しました|【終了】|\[終了\])/;

const CLOSED_STATUS_EXACT_RE =
  /^(closed|ended|expired|finished|inactive|archived|募集終了|受付終了|掲載終了|応募終了|募集停止|終了|クローズ)$/i;

const CLOSED_CLASS_RE =
  /(?:^|\s|[-_])(closed|ended|expired|finished|is-closed|is-end|is-ended|recruiting-end)(?:$|\s|[-_])/i;

const STATUS_BADGE_SELECTOR = [
  '.closedLabel',
  '[class*="closedLabel" i]',
  '[class*="closed-label" i]',
  '[class*="closedBadge" i]',
  '[class*="statusLabel" i]',
  '[class*="status-label" i]',
  '[class*="status" i]',
  '[class*="badge" i]',
  '[class*="label" i]',
  '[class*="tag" i]',
].join(', ');

function cleanText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

/**
 * テキストが募集終了ステータスを表しているか判定する
 */
export function isClosedText(text?: string): boolean {
  if (!text) return false;
  const cleaned = cleanText(text);
  if (!cleaned) return false;
  return CLOSED_TEXT_RE.test(cleaned) || CLOSED_STATUS_EXACT_RE.test(cleaned);
}

/**
 * HTMLの案件カード要素（DOM）が募集終了案件かどうか判定する
 */
export function isClosedHtmlCard($: CheerioAPI, card: Cheerio<AnyNode>): boolean {
  const cardClass = card.attr('class') || '';
  if (CLOSED_CLASS_RE.test(cardClass)) {
    return true;
  }

  const dataClosed = (card.attr('data-closed') || card.attr('data-ended') || '').toLowerCase();
  if (dataClosed === 'true' || dataClosed === '1') {
    return true;
  }

  const dataStatus = card.attr('data-status') || '';
  if (CLOSED_STATUS_EXACT_RE.test(dataStatus.trim())) {
    return true;
  }

  // レバテックの .closedLabel をはじめ、カード内のステータス・ラベル要素を検査
  let foundClosedBadge = false;
  card.find(STATUS_BADGE_SELECTOR).each((_, el) => {
    const node = $(el);
    const cls = node.attr('class') || '';
    const txt = cleanText(node.text());
    if (/(^|\s|[-_])closedLabel($|\s|[-_])/i.test(cls) && txt) {
      foundClosedBadge = true;
      return false;
    }
    if (txt && txt.length <= 40 && isClosedText(txt)) {
      foundClosedBadge = true;
      return false;
    }
    return undefined;
  });
  if (foundClosedBadge) {
    return true;
  }

  // 見出しやボタン文言に募集終了が明記されている場合
  const headingText = cleanText(card.find('h1, h2, h3, h4, .name, .title').first().text());
  if (isClosedText(headingText)) {
    return true;
  }

  let closedAction = false;
  card.find('a, button').each((_, el) => {
    const txt = cleanText($(el).text());
    if (txt && txt.length <= 30 && isClosedText(txt)) {
      closedAction = true;
      return false;
    }
    return undefined;
  });

  return closedAction;
}

/**
 * JSON APIの1レコードが募集終了案件かどうか判定する
 */
export function isClosedJsonRecord(record: Record<string, unknown>): boolean {
  const truthyClosedKeys = ['is_closed', 'isClosed', 'closed', 'is_ended', 'isEnded', 'ended', 'expired'];
  for (const key of truthyClosedKeys) {
    if (record[key] === true) return true;
  }

  const falsyOpenKeys = ['is_open', 'isOpen', 'is_active', 'isActive', 'is_recruiting', 'isRecruiting', 'is_public', 'isPublic'];
  for (const key of falsyOpenKeys) {
    if (record[key] === false) return true;
  }

  const statusKeys = ['status', 'state', 'recruitment_status', 'recruitmentStatus', 'job_status', 'jobStatus'];
  for (const key of statusKeys) {
    const val = record[key];
    if (typeof val === 'string' && CLOSED_STATUS_EXACT_RE.test(val.trim())) {
      return true;
    }
  }

  return false;
}

/**
 * 抽出済みの JobItem が募集終了案件かどうか判定する
 */
export function isClosedJobItem(
  item: Pick<JobItem, 'title' | 'workStyle' | 'tags' | 'description'>
): boolean {
  if (isClosedText(item.title)) return true;
  if (isClosedText(item.workStyle)) return true;
  if (item.tags.some((tag) => isClosedText(tag))) return true;
  if (item.description && CLOSED_TEXT_RE.test(item.description)) return true;
  return false;
}
