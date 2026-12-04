import * as lark from '@larksuiteoapi/node-sdk';
import { logger } from '../utils/logger';

export type CardHeaderTemplate =
  | 'blue'
  | 'wathet'
  | 'turquoise'
  | 'green'
  | 'yellow'
  | 'orange'
  | 'red'
  | 'carmine'
  | 'violet'
  | 'purple'
  | 'indigo'
  | 'grey'
  | 'default';

export type ButtonType = 'default' | 'primary' | 'danger' | 'primary_filled' | 'danger_filled' | 'laser';
export type ButtonSize = 'tiny' | 'small' | 'medium' | 'large';
export type FlexMode = 'none' | 'stretch' | 'flow' | 'bisect' | 'trisect';

export interface CardV2Confirm {
  title: { tag: 'plain_text'; content: string };
  text: { tag: 'plain_text'; content: string };
}

export interface CardV2 {
  schema: '2.0';
  config: {
    update_multi: boolean;
    streaming_mode?: boolean;
  };
  header?: {
    title: { tag: 'plain_text'; content: string };
    subtitle?: { tag: 'plain_text'; content: string };
    template: CardHeaderTemplate;
  };
  body: {
    direction?: 'vertical' | 'horizontal';
    elements: Record<string, any>[];
  };
}

const FEISHU_IMAGE_KEY_RE = /^img_(?:v\d+_)?[A-Za-z0-9_-]{8,}$/;
const MD_IMAGE_RE = /!\[([^\n]*?)\]\(([^)\n]*)\)/g;

/**
 * Prevent Feishu Card 230099 / 11310 rejection caused by raw markdown image links
 * (`![alt](http://...)`) inside dynamic text snippets.
 */
export function sanitizeFeishuMarkdown(text: string | undefined | null): string {
  if (!text) return '';
  return String(text).replace(MD_IMAGE_RE, (full, alt: string, target: string) => {
    if (FEISHU_IMAGE_KEY_RE.test((target || '').trim())) {
      return full;
    }
    return `!\u200b[${alt}](${target})`;
  });
}

export function md(
  content: string,
  options?: { textSize?: 'normal' | 'notation' | 'heading'; elementId?: string }
): Record<string, any> {
  const el: Record<string, any> = {
    tag: 'markdown',
    content: sanitizeFeishuMarkdown(content),
  };
  if (options?.textSize && options.textSize !== 'normal') {
    el.text_size = options.textSize;
  }
  if (options?.elementId) {
    el.element_id = options.elementId;
  }
  return el;
}

export function notation(content: string): Record<string, any> {
  return {
    tag: 'markdown',
    text_size: 'notation',
    content: `<font color='grey'>${sanitizeFeishuMarkdown(content)}</font>`,
  };
}

export function hr(): Record<string, any> {
  return { tag: 'hr' };
}

export function img(
  imgKey: string,
  alt: string,
  options?: { mode?: 'fit_horizontal' | 'crop_center' | 'large' | 'medium' | 'small' | 'tiny'; preview?: boolean }
): Record<string, any> {
  return {
    tag: 'img',
    img_key: imgKey,
    alt: { tag: 'plain_text', content: alt || 'image' },
    mode: options?.mode || 'fit_horizontal',
    preview: options?.preview ?? true,
  };
}

export function btn(
  label: string,
  value: Record<string, any>,
  options?: {
    type?: ButtonType;
    size?: ButtonSize;
    width?: 'fill' | 'default';
    confirm?: CardV2Confirm;
    disabled?: boolean;
    name?: string;
  }
): Record<string, any> {
  const callbackValue = { ...value, _card_schema: '2.0' };
  const el: Record<string, any> = {
    tag: 'button',
    text: { tag: 'plain_text', content: label },
    type: options?.type || 'default',
    size: options?.size || 'small',
    width: options?.width || 'fill',
    behaviors: [{ type: 'callback', value: callbackValue }],
  };
  if (options?.confirm) {
    el.confirm = options.confirm;
  }
  if (options?.disabled) {
    el.disabled = true;
  }
  if (options?.name) {
    el.name = options.name;
  }
  return el;
}

export function col(
  elements: Record<string, any>[],
  options?: {
    weight?: number;
    auto?: boolean;
    verticalAlign?: 'top' | 'center' | 'bottom';
  }
): Record<string, any> {
  if (options?.auto) {
    return {
      tag: 'column',
      width: 'auto',
      vertical_align: options.verticalAlign || 'center',
      elements,
    };
  }
  return {
    tag: 'column',
    width: 'weighted',
    weight: options?.weight ?? 1,
    vertical_align: options?.verticalAlign || 'top',
    elements,
  };
}

export function row(
  columns: Record<string, any>[],
  options?: {
    flexMode?: FlexMode;
    spacing?: 'small' | 'medium' | 'large';
    backgroundStyle?: string;
  }
): Record<string, any> {
  const el: Record<string, any> = {
    tag: 'column_set',
    flex_mode: options?.flexMode || 'none',
    horizontal_spacing: options?.spacing || 'small',
    columns,
  };
  if (options?.backgroundStyle) {
    el.background_style = options.backgroundStyle;
  }
  return el;
}

/**
 * Lay out one or more Card 2.0 buttons in clean equal-width rows (`column_set`).
 * Replaces deprecated Card 1.0 `action` blocks.
 */
export function buttonRows(
  buttons: Record<string, any>[],
  options?: { maxPerRow?: number; spacing?: 'small' | 'medium' | 'large' }
): Record<string, any>[] {
  if (!buttons || buttons.length === 0) return [];
  const perRow = Math.max(1, Math.min(options?.maxPerRow ?? 3, 4));
  const out: Record<string, any>[] = [];
  for (let i = 0; i < buttons.length; i += perRow) {
    const chunk = buttons.slice(i, i + perRow);
    const flexMode: FlexMode =
      chunk.length === 3 ? 'trisect' : chunk.length === 2 ? 'bisect' : 'none';
    out.push(
      row(
        chunk.map((b) => col([b], { weight: 1, verticalAlign: 'center' })),
        { flexMode, spacing: options?.spacing || 'small' }
      )
    );
  }
  return out;
}

export function collapsiblePanel(
  titleMd: string,
  elements: Record<string, any>[],
  expanded = false
): Record<string, any> {
  return {
    tag: 'collapsible_panel',
    expanded,
    padding: '8px 12px 8px 12px',
    border: { color: 'grey', corner_radius: '6px' },
    header: {
      title: { tag: 'markdown', content: sanitizeFeishuMarkdown(titleMd) },
      vertical_align: 'center',
      icon: {
        tag: 'standard_icon',
        token: 'down-small-ccm_outlined',
        size: '16px 16px',
      },
      icon_position: 'right',
      icon_expanded_angle: -180,
    },
    elements,
  };
}

export function buildCardV2(
  title: string,
  template: CardHeaderTemplate,
  elements: Record<string, any>[],
  options?: { subtitle?: string; updateMulti?: boolean }
): CardV2 {
  const header: CardV2['header'] = {
    title: { tag: 'plain_text', content: title },
    template,
  };
  if (options?.subtitle) {
    header.subtitle = { tag: 'plain_text', content: options.subtitle };
  }
  return {
    schema: '2.0',
    config: {
      update_multi: options?.updateMulti ?? true,
      streaming_mode: false,
    },
    header,
    body: {
      direction: 'vertical',
      elements,
    },
  };
}

/**
 * Validate that a card strictly conforms to Feishu Card JSON 2.0 rules.
 * Throws descriptive errors on any deprecated Card 1.0 tags or forbidden nesting.
 */
export function assertValidCardV2(card: any): void {
  if (!card || typeof card !== 'object') {
    throw new Error('Card must be a non-null object');
  }
  if (card.schema !== '2.0') {
    throw new Error(`Expected schema "2.0", got ${JSON.stringify(card.schema)}`);
  }
  if (!card.config || card.config.update_multi !== true) {
    throw new Error('Card 2.0 requires config.update_multi === true');
  }
  if ('wide_screen_mode' in card.config) {
    throw new Error('Deprecated Card 1.0 field config.wide_screen_mode is forbidden in Card 2.0');
  }
  if ('elements' in card) {
    throw new Error('Top-level "elements" is Card 1.0; Card 2.0 must use body.elements');
  }
  if (!card.body || !Array.isArray(card.body.elements)) {
    throw new Error('Card 2.0 requires body.elements array');
  }

  const forbiddenTags = new Set(['action', 'div', 'note']);
  const walk = (node: any, inCollapsible = false, inForm = false) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, inCollapsible, inForm);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const tag = node.tag;
    if (typeof tag === 'string') {
      if (forbiddenTags.has(tag)) {
        throw new Error(`Deprecated Card 1.0 tag "${tag}" is forbidden in Card 2.0`);
      }
      if (tag === 'button' && 'value' in node) {
        throw new Error('Card 2.0 button must use behaviors[{type:"callback", value}] instead of button.value');
      }
      if (inCollapsible && tag === 'form') {
        throw new Error('Feishu Card 2.0 forbids "form" inside "collapsible_panel" (ErrCode 200621)');
      }
      if (inForm && (tag === 'form' || tag === 'collapsible_panel')) {
        throw new Error(`Feishu Card 2.0 forbids "${tag}" inside "form"`);
      }
    }
    const nextCp = inCollapsible || tag === 'collapsible_panel';
    const nextForm = inForm || tag === 'form';
    for (const val of Object.values(node)) {
      walk(val, nextCp, nextForm);
    }
  };
  walk(card.body.elements);
}

interface TrackedCardEntity {
  cardId: string;
  sequence: number;
}

const MAX_TRACKED_ENTITIES = 1000;

/**
 * Unified Card 2.0 transport manager.
 * - Defaults to direct Card JSON 2.0 (`schema: "2.0"`, `config.update_multi: true`) over
 *   `im.message.{reply,create,patch}` + synchronous `{ card: { type: "raw", data } }` in `card.action.trigger`.
 *   This guarantees instant atomic callback updates, zero callback/entity race conditions, and full
 *   compatibility across bot restarts (no in-memory `card_id`/`sequence` loss).
 * - Optionally supports native CardKit Entity mode (`{ useEntity: true }`) via `cardkit.v1.card.{create,update}`
 *   with serialized monotonic `sequence` numbers for streaming cards.
 */
export interface SendCardOptions {
  /** Opt in to CardKit Entity (`card_id`) transport; defaults to false (direct Card JSON 2.0). */
  useEntity?: boolean;
}

export class CardKitManager {
  private readonly client: lark.Client;
  private readonly entities = new Map<string, TrackedCardEntity>();
  private readonly updateQueues = new Map<string, Promise<boolean>>();
  private cardkitSupported: boolean | null = null;

  constructor(client: lark.Client) {
    this.client = client;
  }

  public isTrackedEntity(messageId?: string): boolean {
    return Boolean(messageId && this.entities.has(messageId));
  }

  public getEntity(messageId: string): TrackedCardEntity | undefined {
    return this.entities.get(messageId);
  }

  private trackEntity(messageId: string, cardId: string): void {
    if (!messageId || !cardId) return;
    if (this.entities.size >= MAX_TRACKED_ENTITIES) {
      const oldestKey = this.entities.keys().next().value;
      if (oldestKey) this.entities.delete(oldestKey);
    }
    this.entities.set(messageId, { cardId, sequence: 1 });
  }

  private isPermissionError(errOrRes: any): boolean {
    const code = Number(errOrRes?.code ?? errOrRes?.response?.data?.code ?? 0);
    const msg = String(errOrRes?.msg ?? errOrRes?.response?.data?.msg ?? errOrRes?.message ?? '').toLowerCase();
    return code === 99991672 || code === 99991668 || msg.includes('permission') || msg.includes('cardkit:card');
  }

  private async tryCreateCardEntity(card: CardV2): Promise<string | null> {
    if (this.cardkitSupported === false) return null;
    const cardApi = (this.client as any)?.cardkit?.v1?.card;
    if (!cardApi || typeof cardApi.create !== 'function') {
      this.cardkitSupported = false;
      return null;
    }

    try {
      const res = await cardApi.create({
        data: {
          type: 'card_json',
          data: JSON.stringify(card),
        },
      });
      if (res?.code === 0 && res?.data?.card_id) {
        this.cardkitSupported = true;
        return String(res.data.card_id);
      }
      if (this.isPermissionError(res)) {
        this.cardkitSupported = false;
        logger.info(
          '[CardKit 2.0] 未检测到 cardkit:card:write 权限，已自动降级为 Card JSON 2.0 直发/PATCH 模式（开通权限后自动启用卡片实体 API）。'
        );
      } else {
        logger.warn(`[CardKit 2.0] card.create 返回异常 code=${res?.code} msg=${res?.msg}`);
      }
    } catch (err: any) {
      if (this.isPermissionError(err)) {
        this.cardkitSupported = false;
        logger.info(
          '[CardKit 2.0] 未检测到 cardkit:card:write 权限，已自动降级为 Card JSON 2.0 直发/PATCH 模式。'
        );
      } else {
        logger.warn(`[CardKit 2.0] card.create 调用失败，将回退直发 Card JSON 2.0: ${err?.message || err}`);
      }
    }
    return null;
  }

  public async replyCard(
    parentMessageId: string,
    card: CardV2,
    options?: SendCardOptions
  ): Promise<string | undefined> {
    const cardId = options?.useEntity ? await this.tryCreateCardEntity(card) : null;
    const content = cardId
      ? JSON.stringify({ type: 'card', data: { card_id: cardId } })
      : JSON.stringify(card);

    const res = await this.client.im.message.reply({
      path: { message_id: parentMessageId },
      data: { content, msg_type: 'interactive' },
    });
    if (res && typeof (res as any).code === 'number' && (res as any).code !== 0) {
      logger.warn(`[Card 2.0] im.message.reply 返回异常 code=${(res as any).code} msg=${(res as any).msg}`);
    }
    const sentId = res?.data?.message_id;
    if (sentId && cardId) {
      this.trackEntity(sentId, cardId);
    }
    return sentId;
  }

  public async sendCardToReceiveId(
    receiveId: string,
    receiveIdType: 'chat_id' | 'open_id',
    card: CardV2,
    options?: SendCardOptions
  ): Promise<string | undefined> {
    const cardId = options?.useEntity ? await this.tryCreateCardEntity(card) : null;
    const content = cardId
      ? JSON.stringify({ type: 'card', data: { card_id: cardId } })
      : JSON.stringify(card);

    const res = await this.client.im.message.create({
      params: { receive_id_type: receiveIdType },
      data: { receive_id: receiveId, content, msg_type: 'interactive' },
    });
    if (res && typeof (res as any).code === 'number' && (res as any).code !== 0) {
      logger.warn(`[Card 2.0] im.message.create 返回异常 code=${(res as any).code} msg=${(res as any).msg}`);
    }
    const sentId = res?.data?.message_id;
    if (sentId && cardId) {
      this.trackEntity(sentId, cardId);
    }
    return sentId;
  }

  public async updateCard(messageId: string, card: CardV2): Promise<boolean> {
    if (!messageId) return false;
    const prev = this.updateQueues.get(messageId) || Promise.resolve(true);
    const task = prev
      .catch(() => false)
      .then(() => this.doUpdateCard(messageId, card));
    this.updateQueues.set(messageId, task);
    task.finally(() => {
      if (this.updateQueues.get(messageId) === task) {
        this.updateQueues.delete(messageId);
      }
    });
    return task;
  }

  private async doUpdateCard(messageId: string, card: CardV2): Promise<boolean> {
    const entity = this.entities.get(messageId);
    const cardApi = (this.client as any)?.cardkit?.v1?.card;

    if (entity && cardApi && typeof cardApi.update === 'function') {
      entity.sequence += 1;
      try {
        const res = await cardApi.update({
          path: { card_id: entity.cardId },
          data: {
            card: { type: 'card_json', data: JSON.stringify(card) },
            sequence: entity.sequence,
          },
        });
        if (res?.code === 0) {
          return true;
        }
        logger.warn(`[CardKit 2.0] card.update 返回异常 code=${res?.code} msg=${res?.msg}，尝试回退 im.message.patch`);
      } catch (err: any) {
        logger.warn(`[CardKit 2.0] card.update 失败，尝试回退 im.message.patch: ${err?.message || err}`);
      }
    }

    const patchRes = await this.client.im.message.patch({
      path: { message_id: messageId },
      data: { content: JSON.stringify(card) },
    });
    if (patchRes && typeof (patchRes as any).code === 'number' && (patchRes as any).code !== 0) {
      logger.warn(
        `[Card 2.0] im.message.patch 返回异常 messageId=${messageId} code=${(patchRes as any).code} msg=${(patchRes as any).msg}`
      );
      return false;
    }
    return true;
  }

  /**
   * Build the `card.action.trigger` callback response for Card JSON 2.0 cards.
   * - For direct Card JSON 2.0 messages (default), returns synchronous `{ card: { type: "raw", data } }`
   *   so Feishu renders the updated page atomically within the callback round-trip with zero flicker.
   * - For opt-in CardKit Entity (`card_id`) messages, schedules `cardkit.v1.card.update` asynchronously
   *   AFTER returning the callback response so the entity update never collides with an active callback.
   */
  public async respondToAction(
    openMessageId: string | undefined,
    card: CardV2,
    toast?: { type: 'info' | 'success' | 'warning' | 'error'; content: string }
  ): Promise<Record<string, any>> {
    if (openMessageId && this.entities.has(openMessageId)) {
      setTimeout(() => {
        this.updateCard(openMessageId, card).catch((err: any) => {
          logger.warn(`[CardKit 2.0] respondToAction 异步实体更新失败: ${err?.message || err}`);
        });
      }, 50);
      return toast ? { toast } : {};
    }
    const resp: Record<string, any> = {
      card: { type: 'raw', data: card },
    };
    if (toast) {
      resp.toast = toast;
    }
    return resp;
  }
}
