import {
  CardV2,
  btn,
  buildCardV2,
  buttonRows,
  col,
  collapsiblePanel,
  hr,
  img,
  md,
  notation,
  row,
} from './cardkitV2';
import { AppVersionInfo, formatVersionBadge } from '../utils/version';
import type { UpdateCheckResult, UpdateProgress } from '../services/UpdateService';

export interface ChannelItem {
  name: string;
  id: string;
}

export interface DoubanMovieItem {
  id: string;
  title: string;
  rate?: string;
  cover?: string;
  is_new?: boolean;
}

export interface SearchResultItem {
  pwdId?: string;
  title?: string;
  cloudType?: string;
  content?: string;
  channel?: string;
  image?: string;
  is115?: boolean;
}

export interface DriveFolderItem {
  cid?: string;
  fid?: string;
  name: string;
}

export const DOUBAN_TABS = [
  { title: '🔥 热门电影', type: 'movie', tag: '热门' },
  { title: '🆕 最新电影', type: 'movie', tag: '最新' },
  { title: '💎 高分电影', type: 'movie', tag: '豆瓣高分' },
  { title: '🧊 冷门佳片', type: 'movie', tag: '冷门佳片' },
  { title: '🇨🇳 华语电影', type: 'movie', tag: '华语' },
  { title: '🇺🇸 欧美电影', type: 'movie', tag: '欧美' },
  { title: '📺 热门剧集', type: 'tv', tag: '热门' },
  { title: '🇨🇳 国产剧集', type: 'tv', tag: '国产剧' },
  { title: '🇺🇸 热门美剧', type: 'tv', tag: '美剧' },
  { title: '🇰🇷 热门韩剧', type: 'tv', tag: '韩剧' },
  { title: '🎈 热门综艺', type: 'tv', tag: '综艺' },
  { title: '🐼 热门动漫', type: 'tv', tag: '动漫' },
] as const;

const DRIVE_VIEW_ACTION: Record<string, string> = {
  夸克网盘: 'view_quark_dir',
  '115网盘': 'view_115_dir',
  阿里云盘: 'view_aliyun_dir',
  天翼云盘: 'view_tianyi_dir',
  '123网盘': 'view_pan123_dir',
};

function truncate(text: string, maxLen: number): string {
  const s = String(text || '').trim();
  return s.length <= maxLen ? s : s.slice(0, maxLen - 1) + '…';
}

export function formatSquareProgressBar(percent: number, width = 10): string {
  const pct = Math.max(0, Math.min(100, Math.round(percent || 0)));
  let filled = Math.round((pct / 100) * width);
  if (pct > 0 && filled === 0) filled = 1;
  if (pct < 100 && filled === width) filled = width - 1;
  return '■'.repeat(filled) + '□'.repeat(width - filled);
}

export function buildDoubanTabElements(activeType: string, activeTag: string): Record<string, any>[] {
  const tabButtons = DOUBAN_TABS.map((t) => {
    const active = t.type === activeType && t.tag === activeTag;
    return btn(t.title, { action: 'douban_discover', type: t.type, tag: t.tag, page: 0 }, {
      type: active ? 'primary' : 'default',
      size: 'small',
      width: 'fill',
    });
  });
  return [...buttonRows(tabButtons, { maxPerRow: 3 }), hr()];
}

export function extractDoubanTabs(snapshot: any): Record<string, any>[] {
  const els: any[] = snapshot?.body?.elements || snapshot?.elements || [];
  if (!Array.isArray(els) || els.length === 0) return [];
  const tabs: Record<string, any>[] = [];
  for (const el of els) {
    tabs.push(el);
    if (el?.tag === 'hr') break;
  }
  return tabs;
}

export function buildWelcomeGuideCard(channelsCount: number): CardV2 {
  const quarkOk = !!process.env.QUARK_COOKIE;
  const pan115Ok = !!process.env.CLOUD115_COOKIE;
  const aliyunOk = !!process.env.ALIYUN_COOKIE;
  const doubanOk = !!process.env.DOUBAN_COOKIE;

  const badge = (ok: boolean, optional = false) =>
    ok
      ? "<font color='green'>✅ 已配置</font>"
      : optional
        ? "<font color='grey'>⚪ 未配置</font>"
        : "<font color='red'>❌ 未配置</font>";

  const elements: Record<string, any>[] = [
    md('在飞书中检索全网 Telegram 影视资源，一键转存至夸克、115、阿里云盘等。'),
    hr(),
    row(
      [
        col([
          md(
            `**☁️ 网盘凭证**\n` +
              `• 夸克网盘：${badge(quarkOk)}\n` +
              `• 115网盘：${badge(pan115Ok)}\n` +
              `• 阿里云盘：${badge(aliyunOk, true)}`
          ),
        ]),
        col([
          md(
            `**📡 数据源状态**\n` +
              `• TG 频道：**${channelsCount}** 个\n` +
              `• 豆瓣简介：${badge(doubanOk, true)}`
          ),
        ]),
      ],
      { flexMode: 'bisect' }
    ),
    hr(),
    md(
      `**🛠️ 常用指令**\n` +
        `• 直接发送片名（如 \`庆余年\`）— 全网检索并一键转存\n` +
        `• \`/hot\` / \`/排行\` — 豆瓣热门影视榜单与详情\n` +
        `• \`/config\` / \`/配置\` — 管理网盘凭证与 TG 频道\n` +
        `• \`/transfer-quark <分享ID> [提取码]\` — 直接提取转存\n` +
        `• \`/update\` / \`/version\` — 检查 GitHub 新版本并一键热更新`
    ),
    hr(),
    ...buttonRows(
      [
        btn('⚙️ 配置面板', { action: 'back_to_main_config' }, { type: 'primary' }),
        btn('🔥 热门影视', { action: 'view_hot_from_welcome' }),
        btn('🔍 快捷搜索', { action: 'start_search_prompt' }),
      ],
      { maxPerRow: 3 }
    ),
    notation(`FeishuSaver ${formatVersionBadge()} · CardKit 2.0`),
  ];

  return buildCardV2('🎉 FeishuSaver 智能网盘转存助手', 'blue', elements);
}

export function buildConfigCard(channelsCount: number): CardV2 {
  const quarkConfigured = !!process.env.QUARK_COOKIE;
  const cloud115Configured = !!process.env.CLOUD115_COOKIE;
  const doubanConfigured = !!process.env.DOUBAN_COOKIE;

  const statusTag = (ok: boolean) =>
    ok ? "<font color='green'>✅ 已配置</font>" : "<font color='red'>❌ 未配置</font>";

  const serviceRow = (
    title: string,
    subtitle: string,
    buttons: Record<string, any>[]
  ): Record<string, any> =>
    row(
      [
        col([md(`**${title}**\n${subtitle}`)], { weight: 3, verticalAlign: 'center' }),
        ...buttons.map((b) => col([b], { auto: true, verticalAlign: 'center' })),
      ],
      { flexMode: 'none' }
    );

  const elements: Record<string, any>[] = [
    serviceRow('☁️ 夸克网盘', statusTag(quarkConfigured), [
      btn('配置', { action: 'set_quark_cookie' }, { type: quarkConfigured ? 'default' : 'primary', width: 'default' }),
      ...(quarkConfigured
        ? [btn('📂 目录', { action: 'view_quark_dir', parent_id: '0', page: 1 }, { width: 'default' })]
        : []),
    ]),
    hr(),
    serviceRow('☁️ 115网盘', statusTag(cloud115Configured), [
      btn('配置', { action: 'set_cloud115_cookie' }, { type: cloud115Configured ? 'default' : 'primary', width: 'default' }),
      ...(cloud115Configured
        ? [btn('📂 目录', { action: 'view_115_dir', parent_id: '0', page: 1 }, { width: 'default' })]
        : []),
    ]),
    hr(),
    serviceRow('🎬 豆瓣 Cookie', statusTag(doubanConfigured), [
      btn('配置', { action: 'set_douban_cookie' }, { type: doubanConfigured ? 'default' : 'primary', width: 'default' }),
    ]),
    hr(),
    serviceRow('📡 TG 频道订阅', `<font color='grey'>共 ${channelsCount} 个频道</font>`, [
      btn('管理', { action: 'manage_tele_channels' }, { width: 'default' }),
      btn('列表', { action: 'view_channels_list' }, { type: 'primary', width: 'default' }),
    ]),
    hr(),
    ...buttonRows(
      [
        btn('🔄 检查更新', { action: 'update_check' }),
        btn('🎉 使用指南', { action: 'view_welcome_guide' }),
      ],
      { maxPerRow: 2 }
    ),
    notation(`当前版本 ${formatVersionBadge()} · 点击「配置」后在聊天框直接回复凭证即可生效`),
  ];

  return buildCardV2('⚙️ 系统配置面板', 'blue', elements);
}

export function buildChannelManageCard(channels: ChannelItem[], page = 0): CardV2 {
  const PAGE_SIZE = 10;
  const totalPages = Math.max(1, Math.ceil(channels.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const currentChannels = channels.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const elements: Record<string, any>[] = [
    notation(`已订阅 ${channels.length} 个频道 · 第 ${safePage + 1} / ${totalPages} 页`),
    hr(),
  ];

  if (currentChannels.length === 0) {
    elements.push(md('*暂无已订阅频道，点击下方按钮导入。*'));
  } else {
    currentChannels.forEach((c, idx) => {
      elements.push(
        row([
          col([md(`**${truncate(c.name, 28)}**\n<font color='grey'>\`${c.id}\`</font>`)], {
            weight: 1,
            verticalAlign: 'center',
          }),
          col(
            [
              btn(
                '删除',
                { action: 'delete_tele_channel_by_id', channel_id: c.id, page: safePage },
                {
                  type: 'danger',
                  width: 'default',
                  confirm: {
                    title: { tag: 'plain_text', content: '确认删除频道？' },
                    text: { tag: 'plain_text', content: `将从订阅列表移除「${c.name}」(${c.id})，确定继续吗？` },
                  },
                }
              ),
            ],
            { auto: true, verticalAlign: 'center' }
          ),
        ])
      );
      if (idx < currentChannels.length - 1) {
        elements.push(hr());
      }
    });
  }

  if (totalPages > 1) {
    const pagerBtns: Record<string, any>[] = [];
    if (safePage > 0) {
      pagerBtns.push(btn('⬅️ 上一页', { action: 'manage_tele_channels_page', page: safePage - 1 }));
    }
    pagerBtns.push(btn(`${safePage + 1} / ${totalPages}`, { action: 'noop' }, { disabled: true }));
    if (safePage < totalPages - 1) {
      pagerBtns.push(btn('下一页 ➡️', { action: 'manage_tele_channels_page', page: safePage + 1 }));
    }
    elements.push(hr());
    elements.push(...buttonRows(pagerBtns, { maxPerRow: 3 }));
  }

  elements.push(hr());
  elements.push(
    ...buttonRows(
      [
        btn('➕ 新增/批量导入', { action: 'add_tele_channel' }, { type: 'primary' }),
        btn('🔙 返回主配置', { action: 'back_to_main_config' }),
      ],
      { maxPerRow: 2 }
    )
  );

  return buildCardV2('📡 TG 频道管理面板', 'blue', elements);
}

export function buildChannelsListCard(channels: ChannelItem[]): CardV2 {
  const lines =
    channels.length === 0
      ? '暂无频道。'
      : channels.map((c, idx) => `${idx + 1}. \`${c.id}\` · ${c.name}`).join('\n');

  const elements: Record<string, any>[] = [
    notation(`共 ${channels.length} 个已订阅 TG 频道`),
    md(lines),
    hr(),
    ...buttonRows(
      [
        btn('📡 管理频道', { action: 'manage_tele_channels' }, { type: 'primary' }),
        btn('🔙 返回主配置', { action: 'back_to_main_config' }),
      ],
      { maxPerRow: 2 }
    ),
  ];

  return buildCardV2('📋 所有频道列表', 'turquoise', elements);
}

export function buildCookiePromptCard(title: string, desc: string, example?: string): CardV2 {
  const elements: Record<string, any>[] = [md(desc)];
  if (example) {
    elements.push(hr());
    elements.push(md(`**格式示例**\n\`\`\`text\n${example}\n\`\`\``));
  }
  elements.push(hr());
  elements.push(notation('直接在聊天框回复发送，系统将自动更新并持久化保存。'));
  return buildCardV2(title, 'turquoise', elements);
}

export function buildChannelImportGuideCard(): CardV2 {
  const elements: Record<string, any>[] = [
    md('已进入频道导入状态，直接在聊天框回复以下任意格式即可批量导入并自动去重：'),
    collapsiblePanel(
      '1️⃣ **多行文本**（`频道名,频道ID`）',
      [md('```text\n115影视资源,guaguale115\n夸克电影,Quark_Movies\n阿里云盘,zaihuayun\n```')],
      true
    ),
    collapsiblePanel(
      '2️⃣ **Telegram 链接 / @用户名**',
      [md('```text\nhttps://t.me/s/guaguale115\n@Quark_Movies\n高清影视频道, https://t.me/hao115\n```')],
      false
    ),
    collapsiblePanel(
      '3️⃣ **JSON 数组**',
      [md('```json\n[\n  { "name": "115影视资源", "id": "guaguale115" },\n  { "name": "夸克电影", "id": "Quark_Movies" }\n]\n```')],
      false
    ),
    notation('发送消息后将自动解析去重，并返回最新频道管理卡片。'),
  ];
  return buildCardV2('📥 TG 频道批量导入', 'blue', elements);
}

export function buildDoubanCardV2(
  type: string,
  tag: string,
  movies: DoubanMovieItem[],
  imgKeys: (string | null)[],
  abstracts: string[],
  page = 0
): CardV2 {
  const elements: Record<string, any>[] = [...buildDoubanTabElements(type, tag)];

  if (movies.length === 0) {
    elements.push(md('⏳ 正在拉取豆瓣榜单，请稍候…'));
  } else {
    for (let i = 0; i < movies.length; i += 2) {
      const pair = movies.slice(i, i + 2);
      const pairImgKeys = imgKeys.slice(i, i + 2);
      const pairAbstracts = abstracts.slice(i, i + 2);

      const columns = pair.map((movie, idx) => {
        const imgKey = pairImgKeys[idx];
        const abstract = pairAbstracts[idx];
        const colEls: Record<string, any>[] = [];

        if (imgKey) {
          colEls.push(img(imgKey, movie.title));
        }

        const newMark = movie.is_new ? ' 🆕' : '';
        colEls.push(md(`**${truncate(movie.title, 22)}**${newMark}\n⭐️ ${movie.rate || '暂无评分'}`));

        if (abstract) {
          colEls.push(notation(truncate(abstract, 48)));
        }

        colEls.push(
          btn('🎬 搜资源', { action: 'search_douban', keyword: movie.title }, { type: 'primary' })
        );
        colEls.push(
          btn('ℹ️ 详情', {
            action: 'douban_movie_detail',
            id: movie.id,
            cover: movie.cover || '',
            title: movie.title,
          })
        );

        return col(colEls, { weight: 1, verticalAlign: 'top' });
      });

      elements.push(row(columns, { flexMode: columns.length === 2 ? 'bisect' : 'none' }));
      if (i + 2 < movies.length) {
        elements.push(hr());
      }
    }
  }

  const pagerBtns: Record<string, any>[] = [];
  if (page > 0) {
    pagerBtns.push(btn('⬅️ 上一页', { action: 'douban_discover', type, tag, page: page - 1 }));
  }
  if (movies.length > 0 && (page > 0 || movies.length === 10)) {
    pagerBtns.push(btn(`第 ${page + 1} 页`, { action: 'noop' }, { disabled: true }));
  }
  if (movies.length === 10) {
    pagerBtns.push(btn('下一页 ➡️', { action: 'douban_discover', type, tag, page: page + 1 }));
  }
  if (pagerBtns.length > 0) {
    elements.push(hr());
    elements.push(...buttonRows(pagerBtns, { maxPerRow: 3 }));
  }

  return buildCardV2('🍿 发现好片', 'turquoise', elements);
}

export function buildDoubanLoadingDetailCard(
  title: string,
  doubanTabs: Record<string, any>[] = []
): CardV2 {
  const elements: Record<string, any>[] = [
    ...doubanTabs,
    md(`⏳ 正在拉取 **《${title}》** 的豆瓣详情与简介…`),
  ];
  return buildCardV2(`ℹ️ 影片详情 · ${truncate(title, 24)}`, 'blue', elements);
}

export function buildDoubanDetailCardV2(
  subject: any,
  imgKey: string | null,
  doubanTabs: Record<string, any>[] = []
): CardV2 {
  const elements: Record<string, any>[] = [...doubanTabs];

  const metaLines: string[] = [
    `**${subject.title}**`,
    `⭐️ **豆瓣评分**：${subject.rate || '暂无'}`,
  ];
  if (subject.release_year || subject.region || subject.duration) {
    const bits = [subject.release_year, subject.region, subject.duration].filter(Boolean);
    metaLines.push(`📅 ${bits.join(' · ')}`);
  }
  if (Array.isArray(subject.types) && subject.types.length > 0) {
    metaLines.push(`🏷️ ${subject.types.join(' / ')}`);
  }
  if (Array.isArray(subject.directors) && subject.directors.length > 0) {
    metaLines.push(`🎬 **导演**：${subject.directors.join(' / ')}`);
  }
  if (Array.isArray(subject.actors) && subject.actors.length > 0) {
    metaLines.push(`🎭 **主演**：${subject.actors.slice(0, 6).join(' / ')}`);
  }

  if (imgKey) {
    elements.push(
      row([
        col([img(imgKey, subject.title)], { weight: 1, verticalAlign: 'top' }),
        col([md(metaLines.join('\n'))], { weight: 2, verticalAlign: 'top' }),
      ])
    );
  } else {
    elements.push(md(metaLines.join('\n')));
  }

  if (subject.plot_summary) {
    const summary = String(subject.plot_summary).trim();
    if (summary.length > 260) {
      elements.push(collapsiblePanel('📖 **剧情简介**', [md(summary)], true));
    } else {
      elements.push(md(`📖 **剧情简介**\n${summary}`));
    }
  }

  if (subject.short_comment?.content) {
    elements.push(
      notation(`💬 “${subject.short_comment.content}” —— ${subject.short_comment.author || '豆瓣短评'}`)
    );
  }

  elements.push(hr());
  elements.push(
    ...buttonRows(
      [
        btn('🎬 立即搜资源', { action: 'search_douban', keyword: subject.title }, { type: 'primary' }),
        btn('🔙 返回推荐列表', { action: 'restore_douban_snapshot' }),
      ],
      { maxPerRow: 2 }
    )
  );

  return buildCardV2(`ℹ️ 影片详情 · ${truncate(subject.title, 24)}`, 'blue', elements);
}

export function buildSearchLoadingCard(
  keyword: string,
  doubanTabs: Record<string, any>[] = []
): CardV2 {
  const elements: Record<string, any>[] = [
    ...doubanTabs,
    md(`⏳ 正在全网检索 **「${keyword}」** 并校验网盘链接有效性…`),
  ];
  return buildCardV2('🔍 正在全网搜索…', 'wathet', elements);
}

export function buildSearchCardV2(params: {
  searchId: string;
  keyword: string;
  items: SearchResultItem[];
  page: number;
  imgKeys: (string | null)[];
  backToDouban?: boolean;
  doubanTabs?: Record<string, any>[];
}): CardV2 {
  const { searchId, keyword, items, page, imgKeys, backToDouban = false, doubanTabs = [] } = params;
  const total = items.length;
  const pageSize = 10;
  const maxPage = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.max(1, Math.min(page, maxPage));
  const startIdx = (currentPage - 1) * pageSize;
  const pageItems = items.slice(startIdx, startIdx + pageSize);

  const elements: Record<string, any>[] = [...doubanTabs];

  if (pageItems.length === 0) {
    elements.push(md(`📭 未找到与 **「${keyword}」** 匹配的可用网盘资源。`));
  } else {
    const terms = keyword
      ? keyword.toLowerCase().split(/\s+/).filter((t) => t.length > 0)
      : [];

    pageItems.forEach((item, index) => {
      const pwdId = item.pwdId || '';
      const imgKey = imgKeys[index];

      const lines: string[] = [`**${startIdx + index + 1}. ${truncate(item.title || '未命名资源', 60)}**`];
      const metaBits: string[] = [];
      if (item.cloudType) metaBits.push(`☁️ ${item.cloudType}`);
      if (item.channel) metaBits.push(`📡 ${item.channel}`);
      if (metaBits.length > 0) {
        lines.push(`<font color='grey'>${metaBits.join(' · ')}</font>`);
      }

      if (item.content) {
        const cleanDesc = item.content
          .replace(/^名称[:：].*?描述[:：]\s*/, '')
          .replace(/^描述[:：]\s*/, '')
          .trim();
        let desc = cleanDesc;
        const titleContainsAll = terms.every((term) => (item.title || '').toLowerCase().includes(term));

        if (!titleContainsAll && terms.length > 0) {
          let matchedIdx = -1;
          for (const term of terms) {
            const idx = cleanDesc.toLowerCase().indexOf(term);
            if (idx !== -1) {
              matchedIdx = idx;
              break;
            }
          }
          if (matchedIdx !== -1) {
            const s = Math.max(0, matchedIdx - 30);
            const e = Math.min(cleanDesc.length, matchedIdx + 45);
            desc = (s > 0 ? '…' : '') + cleanDesc.substring(s, e) + (e < cleanDesc.length ? '…' : '');
          } else {
            desc = truncate(cleanDesc, 75);
          }
        } else {
          desc = truncate(cleanDesc, 75);
        }
        if (desc) {
          lines.push(`<font color='grey'>${desc}</font>`);
        }
      }

      const cols: Record<string, any>[] = [];
      if (imgKey) {
        cols.push(col([img(imgKey, item.title || 'cover')], { weight: 1, verticalAlign: 'top' }));
      }
      cols.push(col([md(lines.join('\n'))], { weight: imgKey ? 2 : 3, verticalAlign: 'top' }));
      elements.push(row(cols));

      elements.push(
        ...buttonRows(
          [
            btn('📑 资源详情', { action: 'view_details', pwdId }),
            btn('💾 一键转存', { action: 'transfer', pwdId }, { type: 'primary' }),
          ],
          { maxPerRow: 2 }
        )
      );

      if (index < pageItems.length - 1) {
        elements.push(hr());
      }
    });
  }

  if (maxPage > 1) {
    const pageBtns: Record<string, any>[] = [];
    if (currentPage > 1) {
      pageBtns.push(btn('⬅️ 上一页', { action: 'change_page', searchId, page: currentPage - 1 }));
    }
    pageBtns.push(btn(`${currentPage} / ${maxPage}`, { action: 'noop' }, { disabled: true }));
    if (currentPage < maxPage) {
      pageBtns.push(btn('下一页 ➡️', { action: 'change_page', searchId, page: currentPage + 1 }));
    }
    elements.push(hr());
    elements.push(...buttonRows(pageBtns, { maxPerRow: 3 }));
  }

  if (backToDouban) {
    elements.push(hr());
    elements.push(...buttonRows([btn('🔙 返回推荐列表', { action: 'restore_douban_snapshot' })], { maxPerRow: 1 }));
  }

  return buildCardV2(`🔍 搜索结果 · 共 ${total} 条`, 'blue', elements);
}

export function buildResourceDetailCard(
  pwdId: string,
  fileStr: string,
  page: number,
  hasMore: boolean
): CardV2 {
  const elements: Record<string, any>[] = [md(fileStr || '目录为空')];

  if (hasMore || page > 1) {
    const pagerBtns: Record<string, any>[] = [];
    if (page > 1) {
      pagerBtns.push(btn('⬅️ 上一页', { action: 'view_details_page', pwdId, page: page - 1 }));
    }
    pagerBtns.push(btn(`第 ${page} 页`, { action: 'noop' }, { disabled: true }));
    if (hasMore) {
      pagerBtns.push(btn('下一页 ➡️', { action: 'view_details_page', pwdId, page: page + 1 }));
    }
    elements.push(hr());
    elements.push(...buttonRows(pagerBtns, { maxPerRow: 3 }));
  }

  return buildCardV2(`📑 资源文件列表 · 第 ${page} 页`, 'turquoise', elements);
}

export function buildDirCardV2(
  driveName: string,
  items: DriveFolderItem[],
  parentId: string,
  page = 1
): CardV2 {
  const pageSize = 20;
  const maxPage = Math.max(1, Math.ceil(items.length / pageSize));
  const curPage = Math.max(1, Math.min(page, maxPage));
  const currentItems = items.slice((curPage - 1) * pageSize, curPage * pageSize);
  const viewAction = DRIVE_VIEW_ACTION[driveName] || 'view_quark_dir';

  const elements: Record<string, any>[] = [
    notation(`共 ${items.length} 个目录 · 第 ${curPage} / ${maxPage} 页`),
    hr(),
  ];

  if (currentItems.length === 0) {
    elements.push(md('*(目录为空或获取失败)*'));
  } else {
    elements.push(md(currentItems.map((item) => `• 📁 ${item.name}`).join('\n')));
  }

  const footerBtns: Record<string, any>[] = [];
  if (curPage > 1) {
    footerBtns.push(btn('⬅️ 上一页', { action: viewAction, parent_id: parentId, page: curPage - 1 }));
  }
  if (curPage < maxPage) {
    footerBtns.push(btn('下一页 ➡️', { action: viewAction, parent_id: parentId, page: curPage + 1 }));
  }
  footerBtns.push(btn('🔙 返回主配置', { action: 'back_to_main_config' }));

  elements.push(hr());
  elements.push(...buttonRows(footerBtns, { maxPerRow: 3 }));

  return buildCardV2(`☁️ ${driveName} · 目录浏览`, 'blue', elements);
}

export function buildSaveDirCardV2(
  driveName: string,
  pwdId: string,
  passcode: string,
  items: DriveFolderItem[],
  parentId: string,
  page = 1
): CardV2 {
  const pageSize = 10;
  const maxPage = Math.max(1, Math.ceil(items.length / pageSize));
  const curPage = Math.max(1, Math.min(page, maxPage));
  const currentItems = items.slice((curPage - 1) * pageSize, curPage * pageSize);

  const elements: Record<string, any>[] = [
    ...buttonRows(
      [
        btn(
          '✅ 确定保存到当前目录',
          { action: 'do_save_dir', drive: driveName, pwdId, passcode, target_id: parentId },
          { type: 'primary', size: 'medium' }
        ),
      ],
      { maxPerRow: 1 }
    ),
    hr(),
  ];

  if (currentItems.length === 0) {
    elements.push(md('*(当前层级无子目录)*'));
  } else {
    currentItems.forEach((item, idx) => {
      const targetCid = item.cid || item.fid || '0';
      elements.push(
        row([
          col([md(`📁 **${truncate(item.name, 36)}**`)], { weight: 1, verticalAlign: 'center' }),
          col(
            [
              btn(
                '进入',
                { action: 'nav_save_dir', drive: driveName, pwdId, passcode, parent_id: targetCid, page: 1 },
                { width: 'default' }
              ),
            ],
            { auto: true, verticalAlign: 'center' }
          ),
        ])
      );
      if (idx < currentItems.length - 1) {
        elements.push(hr());
      }
    });
  }

  const footerBtns: Record<string, any>[] = [];
  if (curPage > 1) {
    footerBtns.push(
      btn('⬅️ 上一页', { action: 'nav_save_dir', drive: driveName, pwdId, passcode, parent_id: parentId, page: curPage - 1 })
    );
  }
  if (curPage < maxPage) {
    footerBtns.push(
      btn('下一页 ➡️', { action: 'nav_save_dir', drive: driveName, pwdId, passcode, parent_id: parentId, page: curPage + 1 })
    );
  }
  if (parentId !== '0' && parentId !== 'root') {
    footerBtns.push(
      btn('🏠 返回根目录', {
        action: 'nav_save_dir',
        drive: driveName,
        pwdId,
        passcode,
        parent_id: driveName === '阿里云盘' ? 'root' : '0',
        page: 1,
      })
    );
  }

  if (footerBtns.length > 0) {
    elements.push(hr());
    elements.push(...buttonRows(footerBtns, { maxPerRow: 3 }));
  }

  return buildCardV2(`🎯 选择 ${driveName} 转存位置`, 'blue', elements);
}

export function buildSaveSuccessCard(driveName: string): CardV2 {
  return buildCardV2('✅ 转存成功', 'green', [
    md(`资源已成功保存到您的 **${driveName}** 指定目录中！`),
  ]);
}

export function buildLoadingCard(title: string, message: string): CardV2 {
  return buildCardV2(title, 'wathet', [md(`⏳ ${message}`)]);
}

export function buildErrorCard(title: string, message: string): CardV2 {
  return buildCardV2(title, 'red', [md(`❌ ${message}`)]);
}

export function buildVersionCard(info: AppVersionInfo): CardV2 {
  const commitText = info.commit ? `\`${info.commit}\`` : '未知';
  const elements: Record<string, any>[] = [
    row(
      [
        col([md(`**📦 当前版本**\n\`v${info.version}\``)]),
        col([md(`**🌿 分支与提交**\n\`${info.branch}\` · ${commitText}`)]),
      ],
      { flexMode: 'bisect' }
    ),
    hr(),
    ...buttonRows(
      [
        btn('🔄 检查 GitHub 更新', { action: 'update_check' }, { type: 'primary' }),
        btn('⚙️ 配置面板', { action: 'back_to_main_config' }),
      ],
      { maxPerRow: 2 }
    ),
    notation('FeishuSaver · CardKit 2.0'),
  ];
  return buildCardV2(`📦 版本信息 · v${info.version}`, 'blue', elements);
}

export function buildUpdateCheckCard(res: UpdateCheckResult): CardV2 {
  if (!res.ok) {
    return buildCardV2('⚠️ 版本检查失败', 'red', [
      md(`❌ 无法从 GitHub 获取最新状态：\n\`\`\`text\n${truncate(res.error || '未知错误', 400)}\n\`\`\``),
      hr(),
      ...buttonRows([btn('🔄 重试检查', { action: 'update_check' }, { type: 'primary' })], { maxPerRow: 1 }),
    ]);
  }

  const curBadge = `v${res.currentVersion}` + (res.currentCommit ? ` (${res.currentCommit})` : '');
  const remBadge = `v${res.remoteVersion}` + (res.remoteCommit ? ` (${res.remoteCommit})` : '');

  if (!res.hasUpdate) {
    const elements: Record<string, any>[] = [
      row(
        [
          col([md(`**✅ 当前已是最新版本**\n\`${curBadge}\``)]),
          col([md(`**🌿 远端分支**\n\`origin/${res.branch}\``)]),
        ],
        { flexMode: 'bisect' }
      ),
      hr(),
      ...buttonRows(
        [
          btn('🔄 重新检查', { action: 'update_check' }),
          btn('⚙️ 返回配置', { action: 'back_to_main_config' }),
        ],
        { maxPerRow: 2 }
      ),
    ];
    return buildCardV2(`✅ 已是最新 · v${res.currentVersion}`, 'green', elements);
  }

  const elements: Record<string, any>[] = [
    row(
      [
        col([md(`**📦 当前版本**\n\`${curBadge}\``)]),
        col([md(`**🚀 最新版本**\n\`${remBadge}\``)]),
      ],
      { flexMode: 'bisect' }
    ),
  ];

  if (res.behindCount > 0) {
    elements.push(notation(`发现 ${res.behindCount} 个待同步提交（分支：${res.branch}）`));
  }

  if (res.changelog.length > 0) {
    const logMd = res.changelog.map((line) => `• \`${line.slice(0, 7)}\` ${truncate(line.slice(8), 54)}`).join('\n');
    elements.push(hr());
    elements.push(md(`**📋 更新日志**\n${logMd}`));
  }

  if (res.isDirty) {
    elements.push(notation('⚠️ 检测到本地跟踪文件有未提交修改，更新前将自动 git stash 备份。'));
  }

  elements.push(hr());
  if (res.isGitRepo) {
    elements.push(
      ...buttonRows(
        [
          btn(
            '🚀 立即更新并重启',
            { action: 'update_confirm' },
            {
              type: 'primary',
              confirm: {
                title: { tag: 'plain_text', content: '确认从 GitHub 更新并重启？' },
                text: {
                  tag: 'plain_text',
                  content: `将从 origin/${res.branch} 拉取代码、自动编译并平滑重启 feishusaver-bot（编译失败将自动回滚）。确定继续吗？`,
                },
              },
            }
          ),
          btn('🔄 重新检查', { action: 'update_check' }),
        ],
        { maxPerRow: 2 }
      )
    );
  } else {
    elements.push(notation('当前非 Git 克隆部署目录，请在服务器运行 install.sh 手动升级。'));
  }

  return buildCardV2(`🚀 发现新版本 · v${res.remoteVersion}`, 'blue', elements);
}

export function buildUpdateProgressCard(progress: UpdateProgress): CardV2 {
  const bar = formatSquareProgressBar(progress.percent, 10);
  const pct = Math.max(0, Math.min(100, Math.round(progress.percent)));
  const detailSuffix = progress.detail ? `（${truncate(progress.detail, 56)}）` : '';

  const elements: Record<string, any>[] = [
    md(
      `⏳ **正在从 GitHub 更新 FeishuSaver…** · 耗时 \`${progress.elapsed.toFixed(1)}s\`\n` +
        `\`${bar}\` **${pct}%** · ${progress.stage}${detailSuffix}`
    ),
  ];

  if (progress.logs.length > 0) {
    const safeLogs = progress.logs.join('\n').replace(/```/g, "'''");
    elements.push(md(`\`\`\`text\n${safeLogs}\n\`\`\``));
  }

  return buildCardV2('🔄 正在更新 FeishuSaver…', 'wathet', elements);
}

export function buildUpdateDoneCard(
  oldVersion: string,
  newVersion: string,
  oldCommit: string,
  newCommit: string
): CardV2 {
  const fromStr = `v${oldVersion}` + (oldCommit ? ` (${oldCommit})` : '');
  const toStr = `v${newVersion}` + (newCommit ? ` (${newCommit})` : '');
  return buildCardV2(`✅ 更新完成 · v${newVersion}`, 'green', [
    md(`FeishuSaver 已从 GitHub 更新并完成平滑重启，服务已恢复在线。`),
    row(
      [
        col([md(`**更新前**\n\`${fromStr}\``)]),
        col([md(`**当前版本**\n\`${toStr}\``)]),
      ],
      { flexMode: 'bisect' }
    ),
    hr(),
    ...buttonRows(
      [
        btn('🔥 发现好片', { action: 'view_hot_from_welcome' }, { type: 'primary' }),
        btn('⚙️ 配置面板', { action: 'back_to_main_config' }),
      ],
      { maxPerRow: 2 }
    ),
  ]);
}

export function buildUpdateErrorCard(title: string, message: string, logs?: string): CardV2 {
  const elements: Record<string, any>[] = [md(`❌ ${message}`)];
  if (logs && logs.trim()) {
    const safe = logs.trim().slice(-1800).replace(/```/g, "'''");
    elements.push(collapsiblePanel('📋 **查看执行日志**', [md(`\`\`\`text\n${safe}\n\`\`\``)], true));
  }
  elements.push(hr());
  elements.push(...buttonRows([btn('🔄 重新检查更新', { action: 'update_check' })], { maxPerRow: 1 }));
  return buildCardV2(title, 'red', elements);
}
