import * as cheerio from 'cheerio';
import crypto from 'node:crypto';
import { isClosedJobItem } from '../closedJob';
import type { JobItem, JobSource } from '../types';

function makeId(sourceId: string, url: string, title: string): string {
  const hash = crypto.createHash('sha1').update(`${sourceId}:${url}:${title}`).digest('hex').slice(0, 12);
  return `${sourceId}-${hash}`;
}

function stripHtml(text: string): string {
  if (!text) return '';
  const $ = cheerio.load(`<div>${text}</div>`);
  return $('div').text().replace(/\s+/g, ' ').trim();
}

function resolveUrl(raw: string, baseUrl: string): string {
  if (!raw) return baseUrl;
  try {
    return new URL(raw.trim(), baseUrl).toString();
  } catch {
    return baseUrl;
  }
}

/**
 * RSS 2.0 / Atom フィードから仕事一覧を抽出するアダプター
 */
export function parseRssFeed(xml: string, source: JobSource): JobItem[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const items: JobItem[] = [];

  // RSS 2.0 (<item>)
  $('item').each((_, el) => {
    const node = $(el);
    const title = node.find('title').first().text().trim();
    const rawLink = node.find('link').first().text().trim();
    if (!title) return;

    const url = resolveUrl(rawLink, source.url);
    const description = stripHtml(node.find('description').first().text()).slice(0, 240);
    const publishedAt = node.find('pubDate').first().text().trim() || undefined;
    const company =
      node.find('dc\\:creator, author').first().text().trim() || undefined;
    const tags: string[] = [];
    node.find('category').each((__, cat) => {
      const val = $(cat).text().trim();
      if (val && !tags.includes(val)) tags.push(val);
    });

    const item: JobItem = {
      id: makeId(source.id, url, title),
      sourceId: source.id,
      sourceName: source.name,
      title,
      url,
      company,
      tags,
      description: description || undefined,
      publishedAt,
    };
    if (!isClosedJobItem(item)) {
      items.push(item);
    }
  });

  // Atom (<entry>)
  if (items.length === 0) {
    $('entry').each((_, el) => {
      const node = $(el);
      const title = node.find('title').first().text().trim();
      const rawLink =
        node.find('link[rel="alternate"]').attr('href') ||
        node.find('link').first().attr('href') ||
        '';
      if (!title) return;

      const url = resolveUrl(rawLink, source.url);
      const description = stripHtml(
        node.find('summary, content').first().text()
      ).slice(0, 240);
      const publishedAt =
        node.find('updated, published').first().text().trim() || undefined;
      const company = node.find('author > name').first().text().trim() || undefined;
      const tags: string[] = [];
      node.find('category').each((__, cat) => {
        const val = $(cat).attr('term')?.trim() || $(cat).attr('label')?.trim() || $(cat).text().trim();
        if (val && !tags.includes(val)) tags.push(val);
      });

      const item: JobItem = {
        id: makeId(source.id, url, title),
        sourceId: source.id,
        sourceName: source.name,
        title,
        url,
        company,
        tags,
        description: description || undefined,
        publishedAt,
      };
      if (!isClosedJobItem(item)) {
        items.push(item);
      }
    });
  }

  return items;
}
