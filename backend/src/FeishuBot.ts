import * as lark from '@larksuiteoapi/node-sdk';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { config } from './config/index';
import { TYPES } from './core/types';
import { container } from './inversify.config';
import { AliyunService } from './services/AliyunService';
import { Cloud115Service } from './services/Cloud115Service';
import { DatabaseService } from './services/DatabaseService';
import { DoubanService } from './services/DoubanService';
import { Pan123Service } from './services/Pan123Service';
import { QuarkService } from './services/QuarkService';
import Searcher from './services/Searcher';
import { TianyiService } from './services/TianyiService';
import { logger } from './utils/logger';
import { formatVersionBadge, getAppVersionInfo } from './utils/version';
import {
  checkForUpdate,
  consumePendingUpdateNotification,
  isUpdateAdmin,
  isUpdateRunning,
  performUpdate,
} from './services/UpdateService';
import { CardKitManager, CardV2 } from './cards/cardkitV2';
import {
  ChannelItem,
  DriveFolderItem,
  buildChannelImportGuideCard,
  buildChannelManageCard,
  buildChannelsListCard,
  buildConfigCard,
  buildCookiePromptCard,
  buildDirCardV2,
  buildDoubanCardV2,
  buildDoubanDetailCardV2,
  buildErrorCard,
  buildLoadingCard,
  buildResourceDetailCard,
  buildSaveDirCardV2,
  buildSaveSuccessCard,
  buildSearchCardV2,
  buildSearchLoadingCard,
  buildUpdateCheckCard,
  buildUpdateDoneCard,
  buildUpdateErrorCard,
  buildUpdateProgressCard,
  buildVersionCard,
  buildWelcomeGuideCard,
  extractDoubanTabs,
} from './cards/feishuCards';

function formatBytes(bytes: number): string {
  if (!bytes || bytes === 0) return '';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

const imageKeyCache = new Map<string, string>();
const userStates = new Map<string, string>();
const searchCache = new Map<string, any>();
const cardStateCache = new Map<string, CardV2>();
const doubanSnapshotCache = new Map<string, CardV2>();

// Zero-flash batch pagination cache & per-message op sequence guard
const DOUBAN_PAGE_SIZE = 10;
const DOUBAN_BATCH_SIZE = 50; // 1 Douban HTTP call serves 5 pages (50 movies)
const DOUBAN_BATCH_TTL_MS = 10 * 60 * 1000;
const DOUBAN_PAGE_TTL_MS = 5 * 60 * 1000;
const DOUBAN_PAGE_CACHE_MAX = 100;
const DOUBAN_ABSTRACT_TTL_MS = 30 * 60 * 1000;
const SYNC_ACTION_GRACE_MS = 1500;

interface CachedDoubanBatch {
  movies: any[];
  cachedAt: number;
}

interface CachedDoubanPage {
  card: CardV2;
  movieCount: number;
  cachedAt: number;
}

const doubanBatchCache = new Map<string, CachedDoubanBatch>();
const doubanBatchInflight = new Map<string, Promise<any[]>>();
const doubanPageCache = new Map<string, CachedDoubanPage>();
const doubanInflight = new Map<string, Promise<CachedDoubanPage>>();
const abstractCache = new Map<string, { text: string; cachedAt: number }>();
const cardOpSeq = new Map<string, number>();
const cardActiveTarget = new Map<string, string>();

function nextCardOp(messageId: string): number {
  const next = (cardOpSeq.get(messageId) || 0) + 1;
  cardOpSeq.set(messageId, next);
  return next;
}

function isLatestCardOp(messageId: string, opId: number): boolean {
  return cardOpSeq.get(messageId) === opId;
}

function getDoubanCacheKey(type: string, tag: string, page: number): string {
  return `${type}:${tag}:${page}`;
}

function getDoubanBatchKey(type: string, tag: string, batchIdx: number): string {
  return `${type}:${tag}:b${batchIdx}`;
}

function getCachedDoubanBatch(type: string, tag: string, batchIdx: number): any[] | null {
  const key = getDoubanBatchKey(type, tag, batchIdx);
  const hit = doubanBatchCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.cachedAt > DOUBAN_BATCH_TTL_MS) {
    doubanBatchCache.delete(key);
    return null;
  }
  return hit.movies;
}

async function fetchDoubanBatch(type: string, tag: string, batchIdx: number): Promise<any[]> {
  const cached = getCachedDoubanBatch(type, tag, batchIdx);
  if (cached) return cached;

  const key = getDoubanBatchKey(type, tag, batchIdx);
  const inflight = doubanBatchInflight.get(key);
  if (inflight) return inflight;

  const promise = (async () => {
    const ds = container.get<DoubanService>(TYPES.DoubanService);
    const res = await ds.getHotList({
      type,
      tag,
      page_limit: String(DOUBAN_BATCH_SIZE),
      page_start: String(batchIdx * DOUBAN_BATCH_SIZE),
    });
    const movies = res.data || [];
    if (movies.length > 0) {
      if (doubanBatchCache.size >= 60) {
        const oldest = doubanBatchCache.keys().next().value;
        if (oldest) doubanBatchCache.delete(oldest);
      }
      doubanBatchCache.set(key, { movies, cachedAt: Date.now() });
    }
    return movies;
  })();

  doubanBatchInflight.set(key, promise);
  promise.finally(() => {
    if (doubanBatchInflight.get(key) === promise) {
      doubanBatchInflight.delete(key);
    }
  });
  return promise;
}

function getCachedDoubanPage(type: string, tag: string, page: number): CachedDoubanPage | null {
  const key = getDoubanCacheKey(type, tag, page);
  const hit = doubanPageCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.cachedAt > DOUBAN_PAGE_TTL_MS) {
    doubanPageCache.delete(key);
    return null;
  }
  return hit;
}

function setCachedDoubanPage(type: string, tag: string, page: number, entry: CachedDoubanPage): void {
  const key = getDoubanCacheKey(type, tag, page);
  if (doubanPageCache.size >= DOUBAN_PAGE_CACHE_MAX) {
    const oldest = doubanPageCache.keys().next().value;
    if (oldest) doubanPageCache.delete(oldest);
  }
  doubanPageCache.set(key, entry);
}

async function fetchDoubanPageCard(
  type: string,
  tag: string,
  page: number,
  client: lark.Client,
  skipAbstractNetwork = false
): Promise<CachedDoubanPage> {
  const cached = getCachedDoubanPage(type, tag, page);
  if (cached) return cached;

  const key = getDoubanCacheKey(type, tag, page);
  const existing = doubanInflight.get(key);
  if (existing) return existing;

  const promise = (async () => {
    const startOffset = page * DOUBAN_PAGE_SIZE;
    const batchIdx = Math.floor(startOffset / DOUBAN_BATCH_SIZE);
    const localOffset = startOffset % DOUBAN_BATCH_SIZE;
    const batchMovies = await fetchDoubanBatch(type, tag, batchIdx);
    const movies = batchMovies.slice(localOffset, localOffset + DOUBAN_PAGE_SIZE);
    const card = await buildDoubanCard(type, tag, movies, client, page, skipAbstractNetwork);
    const entry: CachedDoubanPage = {
      card,
      movieCount: movies.length,
      cachedAt: Date.now(),
    };
    if (movies.length > 0) {
      setCachedDoubanPage(type, tag, page, entry);
    }
    return entry;
  })();

  doubanInflight.set(key, promise);
  promise.finally(() => {
    if (doubanInflight.get(key) === promise) {
      doubanInflight.delete(key);
    }
  });
  return promise;
}

function prefetchNextDoubanPage(type: string, tag: string, nextPage: number, client: lark.Client): void {
  if (getCachedDoubanPage(type, tag, nextPage)) return;
  const nextBatchIdx = Math.floor((nextPage * DOUBAN_PAGE_SIZE) / DOUBAN_BATCH_SIZE);
  // Only warm cover images when the next page's movie list is already in batch memory (zero extra Douban list traffic)
  if (!getCachedDoubanBatch(type, tag, nextBatchIdx)) return;
  fetchDoubanPageCard(type, tag, nextPage, client, true).catch(() => {});
}

/**
 * Perform an atomic, zero-flash card transition on a callback action:
 * - Never wipes the existing list to an empty loading placeholder.
 * - Deduplicates repeated clicks on the exact same target so double-clicks never cancel an in-flight load.
 * - If `work()` completes within `SYNC_ACTION_GRACE_MS`, applies the final card directly in one atomic update.
 * - If `work()` takes longer, returns a lightweight toast while keeping the current list stable, then
 *   applies ONE atomic `cardKit.updateCard` once ready (guarded by per-message `opSeq` against stale overwrites).
 */
async function raceAtomicCardAction(
  cardKit: CardKitManager,
  openMessageId: string,
  work: () => Promise<CardV2 | null>,
  options: {
    targetKey?: string;
    pendingToast: string;
    doneToast?: string;
    onResolved?: (card: CardV2) => void;
    errorToast?: string;
  }
): Promise<Record<string, any>> {
  if (options.targetKey && cardActiveTarget.get(openMessageId) === options.targetKey) {
    return { toast: { type: 'info', content: options.pendingToast } };
  }

  const opId = nextCardOp(openMessageId);
  if (options.targetKey) {
    cardActiveTarget.set(openMessageId, options.targetKey);
  }
  const clearActiveTarget = () => {
    if (options.targetKey && isLatestCardOp(openMessageId, opId)) {
      cardActiveTarget.delete(openMessageId);
    }
  };

  const startedAt = Date.now();
  const TIMEOUT_SENTINEL = Symbol('timeout');

  const workPromise = work()
    .then((card) => ({ ok: true as const, card }))
    .catch((err) => ({ ok: false as const, err }));

  const raceRes = await Promise.race([
    workPromise,
    new Promise<typeof TIMEOUT_SENTINEL>((resolve) =>
      setTimeout(() => resolve(TIMEOUT_SENTINEL), SYNC_ACTION_GRACE_MS)
    ),
  ]);

  if (raceRes !== TIMEOUT_SENTINEL) {
    clearActiveTarget();
    if (!raceRes.ok) {
      logger.error('Atomic card action error:', raceRes.err);
      return {
        toast: {
          type: 'error',
          content: options.errorToast || `操作失败: ${raceRes.err?.message || '未知错误'}`,
        },
      };
    }
    if (!raceRes.card || !isLatestCardOp(openMessageId, opId)) {
      return {};
    }
    cardStateCache.set(openMessageId, raceRes.card);
    options.onResolved?.(raceRes.card);
    logger.info(
      `[CardAction] sync fast-path target=${options.targetKey || 'anonymous'} msg=${openMessageId} elapsed=${Date.now() - startedAt}ms`
    );
    return cardKit.respondToAction(
      openMessageId,
      raceRes.card,
      options.doneToast ? { type: 'info', content: options.doneToast } : undefined
    );
  }

  // Slow path (>1.5s): keep current card intact (zero collapse/flash) and swap atomically when ready
  logger.info(
    `[CardAction] async slow-path target=${options.targetKey || 'anonymous'} msg=${openMessageId} grace=${SYNC_ACTION_GRACE_MS}ms`
  );
  workPromise.then(async (settled) => {
    clearActiveTarget();
    if (!isLatestCardOp(openMessageId, opId)) return;
    if (!settled.ok) {
      logger.error('Async atomic card action error:', settled.err);
      return;
    }
    if (!settled.card) return;
    cardStateCache.set(openMessageId, settled.card);
    options.onResolved?.(settled.card);
    const patched = await cardKit.updateCard(openMessageId, settled.card).catch((e) => {
      logger.error('Async atomic card update failed:', e);
      return false;
    });
    logger.info(
      `[CardAction] async patch done target=${options.targetKey || 'anonymous'} msg=${openMessageId} ok=${patched} total=${Date.now() - startedAt}ms`
    );
  });

  return { toast: { type: 'info', content: options.pendingToast } };
}

function getChannelsList(): ChannelItem[] {
  try {
    const channelsStr = process.env.TELE_CHANNELS;
    if (channelsStr) return JSON.parse(channelsStr);
  } catch (_) {}
  return config.telegram.channels;
}

function persistEnvKey(envKey: string, envValue: string): void {
  process.env[envKey] = envValue;
  try {
    const envPath = path.join(process.cwd(), '.env');
    let envContent = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
    const regex = new RegExp(`^${envKey}=.*`, 'm');
    if (regex.test(envContent)) {
      envContent = envContent.replace(regex, () => `${envKey}=${envValue}`);
    } else {
      envContent += `\n${envKey}=${envValue}\n`;
    }
    fs.writeFileSync(envPath, envContent);
  } catch (e) {
    logger.error('Failed to update .env', e);
  }
}

function cleanTelegramId(str: string): string {
  if (!str) return '';
  let s = str.trim();
  const urlMatch =
    s.match(/https?:\/\/t\.me\/(?:s\/)?([a-zA-Z0-9_]+)/i) ||
    s.match(/t\.me\/(?:s\/)?([a-zA-Z0-9_]+)/i);
  if (urlMatch && urlMatch[1]) {
    return urlMatch[1];
  }
  if (s.startsWith('@')) {
    s = s.slice(1);
  }
  if (/^[a-zA-Z0-9_]{3,}$/.test(s)) {
    return s;
  }
  return '';
}

function parseChannelBatchInput(text: string): ChannelItem[] {
  const results: ChannelItem[] = [];
  const trimmed = text.trim();

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const items = Array.isArray(parsed) ? parsed : parsed.channels || parsed.items || [];
      if (Array.isArray(items)) {
        for (const item of items) {
          if (typeof item === 'string') {
            const cleanId = cleanTelegramId(item);
            if (cleanId) results.push({ name: cleanId, id: cleanId });
          } else if (item && typeof item === 'object') {
            const rawId = item.id || item.channelId || item.channel_id || item.username;
            const rawName = item.name || item.title || item.channelName || rawId;
            const cleanId = cleanTelegramId(String(rawId || ''));
            if (cleanId) {
              results.push({ name: String(rawName || cleanId).trim(), id: cleanId });
            }
          }
        }
        if (results.length > 0) return results;
      }
    } catch (_) {}
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  for (const line of lines) {
    const parts = line
      .split(/,|，|\t|\|/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (parts.length >= 2) {
      const [p1, p2] = parts;
      const id1 = cleanTelegramId(p1);
      const id2 = cleanTelegramId(p2);
      if (id2) {
        results.push({ name: p1 || id2, id: id2 });
      } else if (id1) {
        results.push({ name: p2 || id1, id: id1 });
      }
    } else {
      const spaceParts = line
        .split(/\s+/)
        .map((p) => p.trim())
        .filter((p) => p.length > 0);
      if (spaceParts.length >= 2) {
        const id2 = cleanTelegramId(spaceParts[1]);
        const id1 = cleanTelegramId(spaceParts[0]);
        if (id2) {
          results.push({ name: spaceParts[0], id: id2 });
          continue;
        } else if (id1) {
          results.push({ name: spaceParts[1], id: id1 });
          continue;
        }
      }
      const cleanId = cleanTelegramId(line);
      if (cleanId) {
        results.push({ name: cleanId, id: cleanId });
      }
    }
  }

  return results;
}

async function getDoubanAbstract(subjectId: string): Promise<string> {
  if (!subjectId) return '';
  const hit = abstractCache.get(subjectId);
  if (hit && Date.now() - hit.cachedAt < DOUBAN_ABSTRACT_TTL_MS) {
    return hit.text;
  }
  try {
    const headers: Record<string, string> = {
      Referer: 'https://movie.douban.com/',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36',
    };
    if (process.env.DOUBAN_COOKIE) {
      headers.Cookie = process.env.DOUBAN_COOKIE;
    }
    const res = await axios.get('https://movie.douban.com/j/subject_abstract?subject_id=' + subjectId, {
      headers,
      timeout: 1400,
    });
    if (res.data && res.data.subject) {
      const s = res.data.subject;
      const arr: string[] = [];
      if (s.release_year) arr.push(s.release_year);
      if (s.region) arr.push(s.region);
      if (s.types && s.types.length > 0) arr.push(s.types.join(' '));
      if (s.duration) arr.push(s.duration);
      if (s.directors && s.directors.length > 0) arr.push(s.directors.join('/'));
      if (s.actors && s.actors.length > 0) arr.push(s.actors.slice(0, 3).join('/'));
      const text = arr.join(' / ');
      if (abstractCache.size >= 500) {
        const oldest = abstractCache.keys().next().value;
        if (oldest) abstractCache.delete(oldest);
      }
      abstractCache.set(subjectId, { text, cachedAt: Date.now() });
      return text;
    }
  } catch (_) {}
  return '';
}

async function fetchAbstractsBounded(movies: any[], skipNetwork = false): Promise<string[]> {
  const results = movies.map((m) => {
    const hit = abstractCache.get(m.id);
    return hit && Date.now() - hit.cachedAt < DOUBAN_ABSTRACT_TTL_MS ? hit.text : '';
  });
  if (skipNetwork || movies.length === 0) return results;

  // Throttle to max 2 concurrent requests & cap total page wait at 1500ms so Douban never stalls pagination
  let cursor = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && cursor < movies.length) {
      const idx = cursor++;
      if (results[idx]) continue;
      results[idx] = await getDoubanAbstract(movies[idx].id);
    }
  };

  await Promise.race([
    Promise.all([worker(), worker()]),
    new Promise<void>((resolve) =>
      setTimeout(() => {
        stopped = true;
        resolve();
      }, 1500)
    ),
  ]);
  return results;
}

async function getDoubanFullDetail(subjectId: string): Promise<any> {
  let subject: any = null;
  try {
    const res = await axios.get('https://movie.douban.com/j/subject_abstract?subject_id=' + subjectId, {
      headers: { Referer: 'https://movie.douban.com/' },
      timeout: 3000,
    });
    if (res.data && res.data.subject) {
      subject = res.data.subject;
    }
  } catch (_) {}

  if (subject) {
    try {
      const htmlRes = await axios.get('https://movie.douban.com/subject/' + subjectId + '/', {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
          Cookie: process.env.DOUBAN_COOKIE || '',
        },
        timeout: 3000,
      });
      const match = htmlRes.data.match(/<span property="v:summary"[^>]*>([\s\S]*?)<\/span>/);
      if (match && match[1]) {
        let summary = match[1].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();
        summary = summary.replace(/&nbsp;/g, ' ').replace(/&middot;/g, '·').replace(/&#x3000;/g, '  ');
        subject.plot_summary = summary;
      }
    } catch (_) {}
    return subject;
  }
  return null;
}

async function getFeishuImageKey(coverUrl: string | undefined, client: lark.Client): Promise<string | null> {
  if (!coverUrl) return null;
  if (imageKeyCache.has(coverUrl)) {
    return imageKeyCache.get(coverUrl)!;
  }
  try {
    const res = await axios.get(coverUrl, {
      responseType: 'arraybuffer',
      headers: { Referer: 'https://movie.douban.com/' },
      timeout: 4500,
    });
    const uploadRes = await Promise.race([
      client.im.image.create({
        data: {
          image_type: 'message',
          image: res.data,
        },
      }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
    ]);
    if (uploadRes?.image_key) {
      imageKeyCache.set(coverUrl, uploadRes.image_key);
      return uploadRes.image_key;
    }
  } catch (e) {
    logger.error('Upload image error:', e);
  }
  return null;
}

async function buildDoubanCard(
  type: string,
  tag: string,
  movies: any[],
  client: lark.Client,
  page = 0,
  skipAbstractNetwork = false
): Promise<CardV2> {
  const [imgKeys, abstracts] = await Promise.all([
    Promise.all(movies.map((m) => getFeishuImageKey(m.cover, client))),
    fetchAbstractsBounded(movies, skipAbstractNetwork),
  ]);
  return buildDoubanCardV2(type, tag, movies, imgKeys, abstracts, page);
}

async function buildDoubanDetailCard(
  subject: any,
  client: lark.Client,
  doubanTabs: Record<string, any>[],
  coverUrl?: string
): Promise<CardV2> {
  const imgKey = coverUrl ? await getFeishuImageKey(coverUrl, client) : null;
  return buildDoubanDetailCardV2(subject, imgKey, doubanTabs);
}

async function buildSearchCard(
  searchId: string,
  page: number,
  client: lark.Client,
  doubanTabs: Record<string, any>[] = []
): Promise<CardV2> {
  const cacheVal = searchCache.get(searchId);
  const items = cacheVal && !Array.isArray(cacheVal) ? cacheVal.items || [] : cacheVal || [];
  const keyword = cacheVal && !Array.isArray(cacheVal) ? cacheVal.keyword || '' : '';
  const backToDouban = cacheVal && !Array.isArray(cacheVal) ? !!cacheVal.backToDouban : false;

  const pageSize = 10;
  const maxPage = Math.max(1, Math.ceil(items.length / pageSize));
  const currentPage = Math.max(1, Math.min(page, maxPage));
  const startIdx = (currentPage - 1) * pageSize;
  const pageItems = items.slice(startIdx, startIdx + pageSize);

  const imgKeys = await Promise.all(
    pageItems.map((item: any) => (item.image ? getFeishuImageKey(item.image, client) : Promise.resolve(null)))
  );

  return buildSearchCardV2({
    searchId,
    keyword,
    items,
    page: currentPage,
    imgKeys,
    backToDouban,
    doubanTabs,
  });
}

async function searchAndValidateResources(keyword: string): Promise<any[]> {
  const results = await Searcher.searchAll(keyword);
  const allItems = results.data.flatMap((channel: any) => channel.list || []);

  const hasQuark = !!process.env.QUARK_COOKIE;
  const has115 = !!process.env.CLOUD115_COOKIE;
  const maybeValidItems: any[] = [];

  for (const item of allItems) {
    const quarkLink = item.cloudLinks?.find((link: string) =>
      /https?:\/\/pan\.quark\.cn\/[^\s<>"]+/.test(link)
    );
    if (quarkLink && hasQuark) {
      const match = quarkLink.match(/\/s\/([a-zA-Z0-9]+)/);
      const pwdId = match ? match[1] : item.messageId;
      if (pwdId) {
        maybeValidItems.push({
          ...item,
          pwdId,
          cloudType: '夸克网盘',
          cloudLinks: [quarkLink],
        });
      }
    }
    const pan115Link = item.cloudLinks?.find((link: string) =>
      /https?:\/\/(?:115|anxia|115cdn)\.com\/s\/[^\s<>"]+/.test(link)
    );
    if (pan115Link && has115) {
      maybeValidItems.push({
        ...item,
        is115: true,
        cloudType: '115网盘',
        cloudLinks: [pan115Link],
      });
    }
  }

  const validItems: any[] = [];
  const service = new QuarkService();
  service.setCookieString(process.env.QUARK_COOKIE || '');

  for (let i = 0; i < maybeValidItems.length; i += 10) {
    const chunk = maybeValidItems.slice(i, i + 10);
    const res = await Promise.all(
      chunk.map(async (item) => {
        if (item.is115) return { item, isValid: true };
        const isValid = await service.checkShareValid(item.pwdId);
        return { item, isValid };
      })
    );
    validItems.push(...res.filter((r) => r.isValid).map((r) => r.item));
  }

  const normalizeText = (text: string): string =>
    text ? text.toLowerCase().replace(/[\u00b7\u2022\u2027\u30fb\.\s\-\_]/g, '') : '';
  const normalizedTerms = keyword
    ? keyword
        .split(/\s+/)
        .map((t) => normalizeText(t))
        .filter((t) => t.length > 0)
    : [];

  validItems.sort((a: any, b: any) => {
    const aTitleMatch = normalizedTerms.every((term) => normalizeText(a.title || '').includes(term));
    const bTitleMatch = normalizedTerms.every((term) => normalizeText(b.title || '').includes(term));
    if (aTitleMatch && !bTitleMatch) return -1;
    if (!aTitleMatch && bTitleMatch) return 1;
    return 0;
  });

  return validItems;
}

async function sendConfigPromptCard(cardKit: CardKitManager, data: any, card: CardV2): Promise<void> {
  const openMessageId = data.open_message_id || data.context?.open_message_id;
  const openId = data.operator?.open_id || data.open_id;

  if (openMessageId) {
    cardKit.replyCard(openMessageId, card).catch((e) => logger.error('Failed to reply config prompt card', e));
  } else if (openId) {
    cardKit
      .sendCardToReceiveId(openId, 'open_id', card)
      .catch((e) => logger.error('Failed to create config prompt card', e));
  }
}

export function buildDirCard(
  driveName: string,
  items: DriveFolderItem[],
  parentId: string,
  page = 1
): CardV2 {
  return buildDirCardV2(driveName, items, parentId, page);
}

export function buildSaveDirCard(
  driveName: string,
  pwdId: string,
  passcode: string,
  items: DriveFolderItem[],
  parentId: string,
  page = 1
): CardV2 {
  return buildSaveDirCardV2(driveName, pwdId, passcode, items, parentId, page);
}

export function startFeishuBot(): void {
  const appId = process.env.FEISHU_APP_ID;
  const appSecret = process.env.FEISHU_APP_SECRET;

  if (!appId || !appSecret) {
    logger.warn('Feishu bot credentials not configured, skipping bot startup.');
    return;
  }

  const client = new lark.Client({ appId, appSecret });
  const cardKit = new CardKitManager(client);
  const wsClient = new lark.WSClient({ appId, appSecret });

  const eventDispatcher = new lark.EventDispatcher({}).register({
    'im.chat.member.bot.added_v1': async (data: any) => {
      const chatId = data.chat_id;
      if (chatId) {
        cardKit
          .sendCardToReceiveId(chatId, 'chat_id', buildWelcomeGuideCard(getChannelsList().length))
          .catch((e) => logger.error('Failed to send welcome guide on bot added', e));
      }
    },

    'im.message.receive_v1': async (data) => {
      const chatId = data.message.chat_id;
      const messageId = data.message.message_id;

      try {
        fs.writeFileSync(path.join(process.cwd(), '.feishu_chat_id'), chatId);
      } catch (e) {
        logger.error(`Failed to bind chat_id: ${e}`);
      }

      if (data.message.message_type !== 'text') return;

      const content = JSON.parse(data.message.content);
      let text = content.text ? content.text.trim() : '';
      text = text.replace(/<at\s+user_id="[^"]*">[^<]*<\/at>/gi, '').replace(/^@\S+\s*/g, '').trim();
      const openId = data.sender?.sender_id?.open_id;

      if (openId && userStates.get(openId) === 'awaiting_search_keyword') {
        userStates.delete(openId);
        if (text && !text.startsWith('/')) {
          text = '/search ' + text;
        }
      }

      if (openId && userStates.has(openId)) {
        const state = userStates.get(openId);
        let envKey = '';
        let successMsg = '';

        if (state === 'quark_cookie') {
          envKey = 'QUARK_COOKIE';
          successMsg = '✅ 夸克 Cookie 已更新保存！';
        } else if (state === 'douban_cookie') {
          envKey = 'DOUBAN_COOKIE';
          successMsg = '✅ 豆瓣 Cookie 已更新保存！';
        } else if (state === 'cloud115_cookie') {
          envKey = 'CLOUD115_COOKIE';
          successMsg = '✅ 115网盘 Cookie 已更新保存！';
        } else if (state === 'aliyun_cookie') {
          envKey = 'ALIYUN_COOKIE';
          successMsg = '✅ 阿里云盘 Cookie 已更新保存！';
        } else if (state === 'tianyi_auth') {
          successMsg = '✅ 天翼云盘配置已更新保存！';
        } else if (state === 'pan123_auth') {
          successMsg = '✅ 123网盘配置已更新保存！';
        } else if (state === 'add_tele_channel') {
          envKey = 'TELE_CHANNELS';
          successMsg = '✅ 频道添加成功！';
        }

        if (envKey || state === 'tianyi_auth' || state === 'pan123_auth') {
          let envValue = text;

          if (state === 'tianyi_auth' || state === 'pan123_auth') {
            const parts = text.split(/,|，/);
            if (parts.length < 2) {
              return client.im.message.reply({
                path: { message_id: messageId },
                data: { content: JSON.stringify({ text: '❌ 格式错误，请使用: 账号,密码' }), msg_type: 'text' },
              });
            }
            const accountKey = state === 'tianyi_auth' ? 'TIANYI_ACCOUNT' : 'PAN123_ACCOUNT';
            const passwordKey = state === 'tianyi_auth' ? 'TIANYI_PASSWORD' : 'PAN123_PASSWORD';
            persistEnvKey(accountKey, parts[0].trim());
            persistEnvKey(passwordKey, parts[1].trim());
          } else {
            if (state === 'add_tele_channel') {
              const parsedItems = parseChannelBatchInput(text);
              if (parsedItems.length === 0) {
                userStates.delete(openId);
                return client.im.message.reply({
                  path: { message_id: messageId },
                  data: {
                    content: JSON.stringify({
                      text: '❌ 格式识别失败！支持格式：\n1. 单条/多行：频道名,频道ID\n2. TG链接/用户名：https://t.me/s/id 或 @id\n3. JSON数组：[{"name":"..","id":".."}]',
                    }),
                    msg_type: 'text',
                  },
                });
              }

              const channels = [...getChannelsList()];
              let addedCount = 0;
              let skippedCount = 0;
              for (const item of parsedItems) {
                if (channels.some((c) => c.id === item.id)) {
                  skippedCount++;
                } else {
                  channels.push(item);
                  addedCount++;
                }
              }

              if (addedCount === 0) {
                userStates.delete(openId);
                return client.im.message.reply({
                  path: { message_id: messageId },
                  data: {
                    content: JSON.stringify({
                      text: `⚠️ 未导入新频道：所解析的 ${parsedItems.length} 个频道均已存在于订阅列表中！`,
                    }),
                    msg_type: 'text',
                  },
                });
              }

              envValue = JSON.stringify(channels);
              successMsg = `✅ 批量导入成功！新增 ${addedCount} 个频道${skippedCount > 0 ? `（${skippedCount} 个已存在已跳过）` : ''}`;
            }

            persistEnvKey(envKey, envValue);
          }

          userStates.delete(openId);

          await client.im.message.reply({
            path: { message_id: messageId },
            data: { content: JSON.stringify({ text: successMsg }), msg_type: 'text' },
          });

          const nextCard =
            state === 'add_tele_channel'
              ? buildChannelManageCard(getChannelsList(), 0)
              : buildConfigCard(getChannelsList().length);
          await cardKit.replyCard(messageId, nextCard);
          return null;
        }
      }

      if (text === '/start' || text === '/help' || text === '/guide' || text === '/欢迎' || text === '/帮助') {
        cardKit
          .replyCard(messageId, buildWelcomeGuideCard(getChannelsList().length))
          .catch((e) => logger.error('Failed to send welcome card', e));
        return null;
      }

      if (text === '/config' || text === '/配置') {
        cardKit
          .replyCard(messageId, buildConfigCard(getChannelsList().length))
          .catch((e) => logger.error('Failed to send config card', e));
        return null;
      }

      if (text === '/version' || text === '/版本') {
        cardKit
          .replyCard(messageId, buildVersionCard(getAppVersionInfo()))
          .catch((e) => logger.error('Failed to send version card', e));
        return null;
      }

      if (
        text === '/update' ||
        text === '/更新' ||
        text === '/update confirm' ||
        text === '/更新 confirm'
      ) {
        if (!isUpdateAdmin(openId)) {
          cardKit
            .replyCard(messageId, buildErrorCard('🔒 权限不足', '仅管理员可执行版本检查与在线更新。'))
            .catch(() => {});
          return null;
        }
        const autoConfirm = text.endsWith(' confirm');
        (async () => {
          if (autoConfirm) {
            if (isUpdateRunning()) {
              await cardKit.replyCard(messageId, buildErrorCard('⏳ 更新进行中', '已有更新任务正在执行，请稍候…'));
              return;
            }
            const sentId = await cardKit.replyCard(
              messageId,
              buildUpdateProgressCard({
                percent: 10,
                stage: '准备更新',
                detail: '正在连接 GitHub…',
                elapsed: 0,
                logs: [],
              })
            );
            const result = await performUpdate({
              chatId,
              messageId: sentId,
              onProgress: async (prog) => {
                if (sentId) await cardKit.updateCard(sentId, buildUpdateProgressCard(prog)).catch(() => {});
              },
            });
            if (sentId) {
              if (!result.ok) {
                await cardKit
                  .updateCard(
                    sentId,
                    buildUpdateErrorCard(
                      result.rolledBack ? '⚠️ 更新失败（已自动回滚）' : '❌ 更新失败',
                      result.message,
                      result.logs
                    )
                  )
                  .catch(() => {});
              } else if (result.alreadyUpToDate) {
                const checkRes = await checkForUpdate();
                await cardKit.updateCard(sentId, buildUpdateCheckCard(checkRes)).catch(() => {});
              }
            }
            return;
          }

          const sentId = await cardKit.replyCard(
            messageId,
            buildLoadingCard('🔄 检查 GitHub 更新', '正在获取远端最新版本与更新日志…')
          );
          const checkRes = await checkForUpdate();
          const checkCard = buildUpdateCheckCard(checkRes);
          if (sentId) {
            await cardKit.updateCard(sentId, checkCard).catch(() => {});
          } else {
            await cardKit.replyCard(messageId, checkCard).catch(() => {});
          }
        })();
        return null;
      }

      if (text.startsWith('/hot') || text.startsWith('/discover') || text.startsWith('/排行')) {
        const type = 'movie';
        const tag = '热门';
        (async () => {
          const cached = getCachedDoubanPage(type, tag, 0);
          if (cached) {
            const sentId = await cardKit.replyCard(messageId, cached.card);
            if (sentId) cardStateCache.set(sentId, cached.card);
            if (cached.movieCount === 10) prefetchNextDoubanPage(type, tag, 1, client);
            return;
          }
          const loadingCard = await buildDoubanCard(type, tag, [], client, 0);
          const sentId = await cardKit.replyCard(messageId, loadingCard);
          try {
            const entry = await fetchDoubanPageCard(type, tag, 0, client);
            if (sentId) {
              cardStateCache.set(sentId, entry.card);
              await cardKit.updateCard(sentId, entry.card);
            } else {
              const fallbackId = await cardKit.replyCard(messageId, entry.card);
              if (fallbackId) cardStateCache.set(fallbackId, entry.card);
            }
            if (entry.movieCount === 10) prefetchNextDoubanPage(type, tag, 1, client);
          } catch (e: any) {
            logger.error('Douban Hot Error:', e);
            if (sentId) {
              await cardKit
                .updateCard(sentId, buildErrorCard('🍿 豆瓣榜单加载失败', e?.message || String(e)))
                .catch(() => {});
            }
          }
        })();
        return null;
      }

      if (text.startsWith('/transfer-quark ')) {
        const args = text.slice(16).trim().split(' ');
        const pwdId = args[0];
        const passcode = args[1] || '';
        if (!pwdId) return;

        (async () => {
          const sentId = await cardKit.replyCard(
            messageId,
            buildLoadingCard('🎯 夸克网盘转存', '正在校验分享链接并获取网盘目录结构…')
          );
          try {
            const db = container.get<DatabaseService>(TYPES.DatabaseService);
            if (!db) throw new Error('Database not initialized');

            const service = new QuarkService();
            service.setCookieString(process.env.QUARK_COOKIE || '');

            const shareInfo = await service.getShareInfo(pwdId, passcode);
            if (!shareInfo || !shareInfo.data || !shareInfo.data.list) {
              throw new Error('分享链接已失效或需要提取码');
            }

            const folders = await service.getFolderList('0');
            const items = folders?.data || [];
            const dirCard = buildSaveDirCard('夸克网盘', pwdId, passcode, items, '0', 1);

            if (sentId) {
              await cardKit.updateCard(sentId, dirCard);
            } else {
              await cardKit.replyCard(messageId, dirCard);
            }
          } catch (error: any) {
            const errCard = buildErrorCard('🎯 无法加载目录', error?.message || String(error));
            if (sentId) {
              await cardKit.updateCard(sentId, errCard).catch(() => {});
            } else {
              await cardKit.replyCard(messageId, errCard).catch(() => {});
            }
          }
        })();
        return null;
      }

      // Direct keyword search or explicit /search
      const isExplicitSearch = text.startsWith('/search') || text.startsWith('/搜索');
      let keyword = text.trim();
      if (keyword.startsWith('/search')) {
        keyword = keyword.slice(7).trim();
      } else if (keyword.startsWith('/搜索')) {
        keyword = keyword.slice(3).trim();
      }

      if (!keyword) {
        if (isExplicitSearch) {
          if (openId) userStates.set(openId, 'awaiting_search_keyword');
          await client.im.message.reply({
            path: { message_id: messageId },
            data: { content: JSON.stringify({ text: '🔍 请直接回复需要搜索的资源名称 (例如: 庆余年)：' }), msg_type: 'text' },
          });
        }
        return null;
      }

      (async () => {
        const sentId = await cardKit.replyCard(messageId, buildSearchLoadingCard(keyword));
        try {
          const validItems = await searchAndValidateResources(keyword);
          const searchId = sentId || messageId;
          searchCache.set(searchId, { keyword, items: validItems });

          const cardJson = await buildSearchCard(searchId, 1, client);
          if (sentId) {
            cardStateCache.set(sentId, cardJson);
            await cardKit.updateCard(sentId, cardJson);
          } else {
            const fallbackId = await cardKit.replyCard(messageId, cardJson);
            if (fallbackId) cardStateCache.set(fallbackId, cardJson);
          }
        } catch (error: any) {
          logger.error('Search Error:', error);
          const errCard = buildErrorCard('🔍 搜索失败', error?.message || String(error));
          if (sentId) {
            await cardKit.updateCard(sentId, errCard).catch(() => {});
          } else {
            await cardKit.replyCard(messageId, errCard).catch(() => {});
          }
        }
      })();
      return null;
    },

    'card.action.trigger': async (data: any) => {
      logger.info('Card action triggered with data: ' + JSON.stringify(data));
      const actionValue = data?.action?.value || {};
      const action = actionValue.action;
      const pwdId = actionValue.pwdId;
      const openMessageId: string | undefined = data.open_message_id || data.context?.open_message_id;
      const openId: string | undefined = data.operator?.open_id || data.open_id;

      if (!action || action === 'noop') {
        return {};
      }

      if (action === 'set_quark_cookie' && openId) {
        userStates.set(openId, 'quark_cookie');
        await sendConfigPromptCard(
          cardKit,
          data,
          buildCookiePromptCard('🔑 夸克网盘 Cookie 配置', '请在下方聊天框中直接发送您的 **夸克网盘 Cookie** 字符串。')
        );
        return { toast: { type: 'info', content: '已发送配置卡片，请回复 Cookie' } };
      }
      if (action === 'set_douban_cookie' && openId) {
        userStates.set(openId, 'douban_cookie');
        await sendConfigPromptCard(
          cardKit,
          data,
          buildCookiePromptCard('🔑 豆瓣 Cookie 配置', '请在下方聊天框中直接发送您的 **豆瓣 Cookie** 字符串。')
        );
        return { toast: { type: 'info', content: '已发送配置卡片，请回复 Cookie' } };
      }
      if (action === 'set_cloud115_cookie' && openId) {
        userStates.set(openId, 'cloud115_cookie');
        await sendConfigPromptCard(
          cardKit,
          data,
          buildCookiePromptCard('🔑 115网盘 Cookie 配置', '请在下方聊天框中直接发送您的 **115网盘 Cookie** 字符串。')
        );
        return { toast: { type: 'info', content: '已发送配置卡片，请回复 Cookie' } };
      }
      if (action === 'set_aliyun_cookie' && openId) {
        userStates.set(openId, 'aliyun_cookie');
        await sendConfigPromptCard(
          cardKit,
          data,
          buildCookiePromptCard('🔑 阿里云盘 Cookie 配置', '请在下方聊天框中直接发送您的 **阿里云盘 Cookie** 字符串。')
        );
        return { toast: { type: 'info', content: '已发送配置卡片，请回复 Cookie' } };
      }
      if (action === 'set_tianyi_auth' && openId) {
        userStates.set(openId, 'tianyi_auth');
        await sendConfigPromptCard(
          cardKit,
          data,
          buildCookiePromptCard('🔐 天翼云盘凭证配置', '请在下方聊天框中回复您的 **天翼云盘账号和密码**。', '13800000000,123456')
        );
        return { toast: { type: 'info', content: '已发送配置卡片，请回复账号密码' } };
      }
      if (action === 'set_pan123_auth' && openId) {
        userStates.set(openId, 'pan123_auth');
        await sendConfigPromptCard(
          cardKit,
          data,
          buildCookiePromptCard('🔐 123网盘凭证配置', '请在下方聊天框中回复您的 **123网盘账号和密码**。', '13800000000,123456')
        );
        return { toast: { type: 'info', content: '已发送配置卡片，请回复账号密码' } };
      }

      if (action === 'view_quark_dir') {
        try {
          const service = new QuarkService();
          service.setCookieString(process.env.QUARK_COOKIE || '');
          const res = await service.getFolderList(actionValue.parent_id || '0');
          const card = buildDirCard('夸克网盘', res.data || [], actionValue.parent_id || '0', Number(actionValue.page) || 1);
          return cardKit.respondToAction(openMessageId, card);
        } catch (e: any) {
          return { toast: { type: 'error', content: '读取夸克目录失败: ' + e.message } };
        }
      }

      if (action === 'view_115_dir') {
        try {
          const service = new Cloud115Service();
          service.setCookieString(process.env.CLOUD115_COOKIE || '');
          const res = await service.getFolderList(actionValue.parent_id || '0');
          const card = buildDirCard('115网盘', res.data || [], actionValue.parent_id || '0', Number(actionValue.page) || 1);
          return cardKit.respondToAction(openMessageId, card);
        } catch (e: any) {
          return { toast: { type: 'error', content: '读取115目录失败: ' + e.message } };
        }
      }

      if (action === 'view_aliyun_dir') {
        try {
          const service = new AliyunService();
          service.setCookieString(process.env.ALIYUN_COOKIE || '');
          const res = await service.getFolderList(actionValue.parent_id || 'root');
          const card = buildDirCard('阿里云盘', res.data || [], actionValue.parent_id || 'root', Number(actionValue.page) || 1);
          return cardKit.respondToAction(openMessageId, card);
        } catch (e: any) {
          return { toast: { type: 'error', content: '读取阿里云目录失败: ' + e.message } };
        }
      }

      if (action === 'view_tianyi_dir') {
        try {
          const service = new TianyiService();
          service.setAuth(process.env.TIANYI_ACCOUNT || '', process.env.TIANYI_PASSWORD || '');
          const res = await service.getFolderList(actionValue.parent_id || '0');
          const card = buildDirCard('天翼云盘', res.data || [], actionValue.parent_id || '0', Number(actionValue.page) || 1);
          return cardKit.respondToAction(openMessageId, card);
        } catch (e: any) {
          return { toast: { type: 'error', content: '读取天翼云目录失败: ' + e.message } };
        }
      }

      if (action === 'view_pan123_dir') {
        try {
          const service = new Pan123Service();
          service.setAuth(process.env.PAN123_ACCOUNT || '', process.env.PAN123_PASSWORD || '');
          const res = await service.getFolderList(actionValue.parent_id || '0');
          const card = buildDirCard('123网盘', res.data || [], actionValue.parent_id || '0', Number(actionValue.page) || 1);
          return cardKit.respondToAction(openMessageId, card);
        } catch (e: any) {
          return { toast: { type: 'error', content: '读取123网盘目录失败: ' + e.message } };
        }
      }

      if (action === 'nav_save_dir') {
        try {
          let items: any[] = [];
          if (actionValue.drive === '夸克网盘') {
            const service = new QuarkService();
            service.setCookieString(process.env.QUARK_COOKIE || '');
            const res = await service.getFolderList(actionValue.parent_id);
            items = res.data || [];
          } else if (actionValue.drive === '115网盘') {
            const service = new Cloud115Service();
            service.setCookieString(process.env.CLOUD115_COOKIE || '');
            const res = await service.getFolderList(actionValue.parent_id);
            items = res.data || [];
          }
          const card = buildSaveDirCard(
            actionValue.drive,
            actionValue.pwdId,
            actionValue.passcode || '',
            items,
            actionValue.parent_id,
            Number(actionValue.page) || 1
          );
          return cardKit.respondToAction(openMessageId, card);
        } catch (e: any) {
          return { toast: { type: 'error', content: '加载目录失败: ' + e.message } };
        }
      }

      if (action === 'do_save_dir') {
        try {
          if (actionValue.drive === '夸克网盘') {
            const service = new QuarkService();
            service.setCookieString(process.env.QUARK_COOKIE || '');
            const shareInfo = await service.getShareInfo(actionValue.pwdId, actionValue.passcode || '');
            if (!shareInfo || !shareInfo.data || !shareInfo.data.list) {
              throw new Error('分享链接失效或提取码错误');
            }
            await service.saveSharedFile({
              shareCode: actionValue.pwdId,
              receiveCode: shareInfo.data.stoken || '',
              folderId: actionValue.target_id,
              fids: shareInfo.data.list.map((f: any) => f.fileId),
              fidTokens: shareInfo.data.list.map((f: any) => f.fileIdToken),
            });
          } else if (actionValue.drive === '115网盘') {
            const service = new Cloud115Service();
            service.setCookieString(process.env.CLOUD115_COOKIE || '');
          }
          return cardKit.respondToAction(openMessageId, buildSaveSuccessCard(actionValue.drive), {
            type: 'success',
            content: '✅ 转存成功',
          });
        } catch (e: any) {
          return { toast: { type: 'error', content: '转存失败: ' + e.message } };
        }
      }

      if (action === 'manage_tele_channels') {
        return cardKit.respondToAction(openMessageId, buildChannelManageCard(getChannelsList(), 0));
      }
      if (action === 'view_channels_list') {
        return cardKit.respondToAction(openMessageId, buildChannelsListCard(getChannelsList()));
      }
      if (action === 'manage_tele_channels_page') {
        return cardKit.respondToAction(
          openMessageId,
          buildChannelManageCard(getChannelsList(), Number(actionValue.page) || 0)
        );
      }
      if (action === 'back_to_main_config') {
        return cardKit.respondToAction(openMessageId, buildConfigCard(getChannelsList().length));
      }
      if (action === 'view_welcome_guide') {
        return cardKit.respondToAction(openMessageId, buildWelcomeGuideCard(getChannelsList().length));
      }
      if (action === 'start_search_prompt') {
        if (openId) userStates.set(openId, 'awaiting_search_keyword');
        return { toast: { type: 'info', content: '请在对话框中输入要搜索的关键词' } };
      }

      if (action === 'view_hot_from_welcome') {
        (async () => {
          if (!openMessageId) return;
          const cached = getCachedDoubanPage('movie', '热门', 0);
          if (cached) {
            const sentId = await cardKit.replyCard(openMessageId, cached.card);
            if (sentId) cardStateCache.set(sentId, cached.card);
            if (cached.movieCount === 10) prefetchNextDoubanPage('movie', '热门', 1, client);
            return;
          }
          const loadingCard = await buildDoubanCard('movie', '热门', [], client, 0);
          const sentId = await cardKit.replyCard(openMessageId, loadingCard);
          try {
            const entry = await fetchDoubanPageCard('movie', '热门', 0, client);
            if (sentId) {
              cardStateCache.set(sentId, entry.card);
              await cardKit.updateCard(sentId, entry.card);
            }
            if (entry.movieCount === 10) prefetchNextDoubanPage('movie', '热门', 1, client);
          } catch (e) {
            logger.error('Douban Hot Error:', e);
          }
        })();
        return { toast: { type: 'info', content: '正在拉取豆瓣热门榜单…' } };
      }

      if (action === 'add_tele_channel' && openId) {
        userStates.set(openId, 'add_tele_channel');
        await sendConfigPromptCard(cardKit, data, buildChannelImportGuideCard());
        return { toast: { type: 'info', content: '已发送导入指南卡片，请回复频道信息' } };
      }

      if (action === 'delete_tele_channel_by_id') {
        const idToDelete = actionValue.channel_id;
        const page = Number(actionValue.page) || 0;
        const channels = getChannelsList().filter((c) => c.id !== idToDelete);
        persistEnvKey('TELE_CHANNELS', JSON.stringify(channels));
        return cardKit.respondToAction(openMessageId, buildChannelManageCard(channels, page), {
          type: 'success',
          content: '✅ 删除成功',
        });
      }

      if (action === 'douban_discover') {
        const type = actionValue.type;
        const tag = actionValue.tag;
        const page = Number(actionValue.page) || 0;
        if (!openMessageId) return {};

        let movieCount = 0;
        return raceAtomicCardAction(
          cardKit,
          openMessageId,
          async () => {
            const entry = await fetchDoubanPageCard(type, tag, page, client);
            movieCount = entry.movieCount;
            return entry.card;
          },
          {
            targetKey: `douban_discover:${type}:${tag}:${page}`,
            pendingToast: `🎬 正在加载第 ${page + 1} 页…`,
            errorToast: '拉取豆瓣榜单失败，请重试',
            onResolved: () => {
              if (movieCount === 10) {
                prefetchNextDoubanPage(type, tag, page + 1, client);
              }
            },
          }
        );
      }

      if (action === 'douban_movie_detail') {
        const id = actionValue.id;
        const cover = actionValue.cover;
        if (!openMessageId) return {};

        const currentCard = cardStateCache.get(openMessageId);
        if (currentCard) {
          doubanSnapshotCache.set(openMessageId, currentCard);
        }
        const doubanTabs = currentCard ? extractDoubanTabs(currentCard) : [];

        return raceAtomicCardAction(
          cardKit,
          openMessageId,
          async () => {
            const detail = await getDoubanFullDetail(id);
            if (!detail) return currentCard || null;
            return buildDoubanDetailCard(detail, client, doubanTabs, cover);
          },
          {
            targetKey: `douban_detail:${id}`,
            pendingToast: '🎬 正在拉取影片资料…',
            errorToast: '拉取影片详情失败',
          }
        );
      }

      if (action === 'search_douban') {
        const keyword = actionValue.keyword;
        if (!openMessageId) return {};

        const currentCard = cardStateCache.get(openMessageId);
        if (currentCard) {
          doubanSnapshotCache.set(openMessageId, currentCard);
        }
        const doubanTabs = currentCard ? extractDoubanTabs(currentCard) : [];

        return raceAtomicCardAction(
          cardKit,
          openMessageId,
          async () => {
            const validItems = await searchAndValidateResources(keyword);
            const searchId = openMessageId + '_' + Date.now();
            searchCache.set(searchId, { keyword, items: validItems, backToDouban: true });
            return buildSearchCard(searchId, 1, client, doubanTabs);
          },
          {
            pendingToast: '🔍 正在为您搜索: ' + keyword,
            errorToast: '搜索资源失败，请重试',
          }
        );
      }

      if (action === 'restore_douban_snapshot') {
        if (openMessageId && doubanSnapshotCache.has(openMessageId)) {
          nextCardOp(openMessageId);
          const snapshot = doubanSnapshotCache.get(openMessageId)!;
          cardStateCache.set(openMessageId, snapshot);
          return cardKit.respondToAction(openMessageId, snapshot);
        }
        return { toast: { type: 'error', content: '无法恢复上一页，状态已过期' } };
      }

      if (action === 'change_page') {
        const searchId = actionValue.searchId;
        const page = Number(actionValue.page) || 1;
        if (!searchCache.has(searchId)) {
          return { toast: { type: 'error', content: '搜索结果已过期，请重新搜索' } };
        }
        if (!openMessageId) return {};

        let doubanTabs: Record<string, any>[] = [];
        if (doubanSnapshotCache.has(openMessageId)) {
          const cacheVal = searchCache.get(searchId);
          if (cacheVal && cacheVal.backToDouban) {
            doubanTabs = extractDoubanTabs(doubanSnapshotCache.get(openMessageId));
          }
        }

        return raceAtomicCardAction(
          cardKit,
          openMessageId,
          () => buildSearchCard(searchId, page, client, doubanTabs),
          {
            targetKey: `change_page:${searchId}:${page}`,
            pendingToast: `正在切换至第 ${page} 页…`,
            doneToast: `已切换至第 ${page} 页`,
            errorToast: '翻页失败，请重试',
          }
        );
      }

      if (action === 'view_details' || action === 'view_details_page') {
        if (!openMessageId) return { toast: { type: 'error', content: '无法获取原消息上下文' } };
        const page = Number(actionValue.page) || 1;

        const fetchDetailCard = async (): Promise<CardV2> => {
          const service = new QuarkService();
          service.setCookieString(process.env.QUARK_COOKIE || '');
          const shareInfo = await service.getShareInfoDeep(pwdId, '', page);
          if (!shareInfo || !shareInfo.data || !shareInfo.data.list) {
            throw new Error('分享链接已失效或需要提取码');
          }

          const fileList = shareInfo.data.list
            .map((f: any) => {
              const sizeStr = f.size ? ` (${formatBytes(f.size)})` : '';
              return `📄 ${f.file_name || f.fileName || '未知文件'}${sizeStr}`;
            })
            .join('\n');
          let fileStr = fileList || '目录为空';
          if (fileStr.length > 2000) {
            fileStr = fileStr.substring(0, 2000) + '\n… (更多文件已省略)';
          }
          return buildResourceDetailCard(pwdId, fileStr, page, Boolean(shareInfo.data.hasMore));
        };

        if (action === 'view_details_page') {
          return raceAtomicCardAction(cardKit, openMessageId, fetchDetailCard, {
            targetKey: `view_details_page:${pwdId}:${page}`,
            pendingToast: `⏳ 正在加载第 ${page} 页…`,
            errorToast: '加载文件列表失败',
          });
        }

        (async () => {
          try {
            const detailCard = await fetchDetailCard();
            await cardKit.replyCard(openMessageId, detailCard);
          } catch (error: any) {
            const errMsg = error.response?.data?.message || error.message || '未知错误';
            await cardKit.replyCard(openMessageId, buildErrorCard('📑 无法获取详情', errMsg)).catch(() => {});
          }
        })();
        return { toast: { type: 'info', content: '⏳ 正在获取详情…' } };
      }

      if (action === 'transfer') {
        if (!openMessageId) return { toast: { type: 'error', content: '无法获取原消息上下文' } };
        (async () => {
          const sentId = await cardKit.replyCard(
            openMessageId,
            buildLoadingCard('🎯 夸克网盘转存', '正在获取网盘目录结构…')
          );
          try {
            const service = new QuarkService();
            service.setCookieString(process.env.QUARK_COOKIE || '');

            const shareInfo = await service.getShareInfo(pwdId, '');
            if (!shareInfo || !shareInfo.data || !shareInfo.data.list) {
              throw new Error('无效的分享链接或提取码错误');
            }

            const folders = await service.getFolderList('0');
            const items = folders?.data || [];
            const saveCard = buildSaveDirCard('夸克网盘', pwdId, '', items, '0', 1);

            if (sentId) {
              await cardKit.updateCard(sentId, saveCard);
            } else {
              await cardKit.replyCard(openMessageId, saveCard);
            }
          } catch (err: any) {
            logger.error('获取目录失败:', err);
            const errCard = buildErrorCard('🎯 无法加载目录', err?.message || String(err));
            if (sentId) {
              await cardKit.updateCard(sentId, errCard).catch(() => {});
            } else {
              await cardKit.replyCard(openMessageId, errCard).catch(() => {});
            }
          }
        })();

        return { toast: { type: 'info', content: '⏳ 正在获取网盘目录…' } };
      }

      if (action === 'update_check') {
        if (!isUpdateAdmin(openId)) {
          return { toast: { type: 'error', content: '🔒 仅管理员可检查与执行更新' } };
        }
        if (!openMessageId) return {};
        return raceAtomicCardAction(
          cardKit,
          openMessageId,
          async () => {
            const checkRes = await checkForUpdate();
            return buildUpdateCheckCard(checkRes);
          },
          {
            pendingToast: '🔄 正在检查 GitHub 更新…',
            errorToast: '检查更新失败，请重试',
          }
        );
      }

      if (action === 'update_confirm') {
        if (!isUpdateAdmin(openId)) {
          return { toast: { type: 'error', content: '🔒 仅管理员可执行在线更新' } };
        }
        if (isUpdateRunning()) {
          return { toast: { type: 'warning', content: '⏳ 已有更新任务正在执行，请稍候…' } };
        }
        const chatId: string | undefined = data.context?.open_chat_id || data.open_chat_id;
        const initProgCard = buildUpdateProgressCard({
          percent: 10,
          stage: '准备更新',
          detail: '正在检查工作区与回滚点…',
          elapsed: 0,
          logs: [],
        });
        const resp = await cardKit.respondToAction(openMessageId, initProgCard, {
          type: 'info',
          content: '🚀 开始从 GitHub 更新，卡片将实时刷新进度…',
        });

        (async () => {
          const result = await performUpdate({
            chatId,
            messageId: openMessageId,
            onProgress: async (prog) => {
              if (openMessageId) {
                await cardKit.updateCard(openMessageId, buildUpdateProgressCard(prog)).catch(() => {});
              }
            },
          });
          if (openMessageId) {
            if (!result.ok) {
              await cardKit
                .updateCard(
                  openMessageId,
                  buildUpdateErrorCard(
                    result.rolledBack ? '⚠️ 更新失败（已自动回滚）' : '❌ 更新失败',
                    result.message,
                    result.logs
                  )
                )
                .catch(() => {});
            } else if (result.alreadyUpToDate) {
              const checkRes = await checkForUpdate();
              await cardKit.updateCard(openMessageId, buildUpdateCheckCard(checkRes)).catch(() => {});
            }
          }
        })();

        return resp;
      }

      return null;
    },
  });

  wsClient.start({ eventDispatcher });
  logger.info(`🚀 Feishu WebSocket Bot started successfully (${formatVersionBadge()} · CardKit 2.0 enabled)!`);

  // Notify chat if the bot just restarted from a `/update` OTA upgrade
  const pendingUpdate = consumePendingUpdateNotification();
  if (pendingUpdate?.chatId) {
    setTimeout(() => {
      cardKit
        .sendCardToReceiveId(
          pendingUpdate.chatId,
          'chat_id',
          buildUpdateDoneCard(
            pendingUpdate.oldVersion,
            pendingUpdate.newVersion,
            pendingUpdate.oldCommit,
            pendingUpdate.newCommit
          )
        )
        .catch((e) => logger.warn('Failed to send post-update completion card:', e));
    }, 1500);
  }
}
