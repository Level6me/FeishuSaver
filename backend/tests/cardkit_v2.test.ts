import {
  CardKitManager,
  assertValidCardV2,
  sanitizeFeishuMarkdown,
} from '../src/cards/cardkitV2';
import {
  buildChannelImportGuideCard,
  buildChannelManageCard,
  buildChannelsListCard,
  buildConfigCard,
  buildCookiePromptCard,
  buildDirCardV2,
  buildDoubanCardV2,
  buildDoubanDetailCardV2,
  buildDoubanLoadingDetailCard,
  buildDoubanTabElements,
  buildErrorCard,
  buildLoadingCard,
  buildResourceDetailCard,
  buildSaveDirCardV2,
  buildSaveSuccessCard,
  buildSearchCardV2,
  buildSearchLoadingCard,
  buildWelcomeGuideCard,
  extractDoubanTabs,
} from '../src/cards/feishuCards';

describe('CardKit 2.0 full card suite & transport manager', () => {
  test('all 16 cards strictly conform to Card JSON 2.0 schema with zero Card 1.0 remnants', () => {
    const sampleChannels = [
      { name: '夸克影视', id: 'Quark_Movies' },
      { name: '115精选', id: 'guaguale115' },
    ];
    const sampleMovies = [
      { id: '1', title: '盗梦空间', rate: '9.4', cover: 'https://img.example/1.jpg', is_new: true },
      { id: '2', title: '星际穿越', rate: '9.4', cover: 'https://img.example/2.jpg', is_new: false },
    ];
    const sampleItems = [
      {
        pwdId: 'abc123',
        title: '盗梦空间 4K HDR',
        cloudType: '夸克网盘',
        content: '名称：盗梦空间 描述：诺兰经典 ![poster](https://evil.example/a.jpg) 蓝光原盘',
        channel: 'Quark_Movies',
      },
    ];
    const sampleFolders = [
      { cid: 'f1', name: '电影' },
      { cid: 'f2', name: '剧集' },
    ];

    const doubanCard = buildDoubanCardV2('movie', '热门', sampleMovies, ['img_v3_12345678', null], ['2010 / 美国', '2014 / 美国'], 0);
    const tabs = extractDoubanTabs(doubanCard);
    expect(tabs.length).toBe(5); // 4 rows of 3 tabs + hr

    const allCards = [
      buildWelcomeGuideCard(12),
      buildConfigCard(12),
      buildChannelManageCard(sampleChannels, 0),
      buildChannelsListCard(sampleChannels),
      buildCookiePromptCard('🔑 夸克配置', '请回复 Cookie', 'cookie=abc'),
      buildChannelImportGuideCard(),
      doubanCard,
      buildDoubanCardV2('movie', '热门', [], [], [], 0),
      buildDoubanLoadingDetailCard('盗梦空间', tabs),
      buildDoubanDetailCardV2(
        {
          title: '盗梦空间',
          rate: '9.4',
          release_year: '2010',
          region: '美国',
          duration: '148分钟',
          types: ['剧情', '科幻'],
          directors: ['克里斯托弗·诺兰'],
          actors: ['莱昂纳多'],
          plot_summary: '梦境潜入故事。'.repeat(50),
          short_comment: { content: '神作！', author: '影迷' },
        },
        'img_v3_12345678',
        tabs
      ),
      buildSearchLoadingCard('盗梦空间', tabs),
      buildSearchCardV2({
        searchId: 's1',
        keyword: '盗梦空间',
        items: sampleItems,
        page: 1,
        imgKeys: ['img_v3_12345678'],
        backToDouban: true,
        doubanTabs: tabs,
      }),
      buildSearchCardV2({
        searchId: 's2',
        keyword: '不存在',
        items: [],
        page: 1,
        imgKeys: [],
      }),
      buildResourceDetailCard('abc123', '📄 movie.mkv (12.4 GB)', 1, true),
      buildDirCardV2('阿里云盘', sampleFolders, 'root', 1),
      buildSaveDirCardV2('夸克网盘', 'abc123', '', sampleFolders, 'f1', 1),
      buildSaveSuccessCard('夸克网盘'),
      buildLoadingCard('🎯 正在加载', '请稍候…'),
      buildErrorCard('❌ 失败', '网络超时'),
    ];

    for (const card of allCards) {
      assertValidCardV2(card);
    }

    // Verify markdown image sanitization prevents Feishu 230099 error
    const searchJson = JSON.stringify(allCards[11]);
    expect(searchJson).not.toContain('![poster](https://evil.example/a.jpg)');
    expect(sanitizeFeishuMarkdown('![ok](img_v3_12345678)')).toBe('![ok](img_v3_12345678)');

    // Verify multi-drive dir pagination preserves correct drive action
    const aliyunDirJson = JSON.stringify(buildDirCardV2('阿里云盘', Array.from({ length: 25 }, (_, i) => ({ name: `dir_${i}` })), 'root', 1));
    expect(aliyunDirJson).toContain('"action":"view_aliyun_dir"');

    // Verify buildDoubanTabElements produces 4 trisect rows + hr
    expect(buildDoubanTabElements('tv', '美剧').length).toBe(5);
  });

  test('CardKitManager defaults to direct Card JSON 2.0 with synchronous raw callback updates and patch updates', async () => {
    const createMock = jest.fn().mockResolvedValue({ code: 0, data: { card_id: '73500001' } });
    const updateMock = jest.fn().mockResolvedValue({ code: 0, data: {} });
    const replyMock = jest.fn().mockResolvedValue({ code: 0, data: { message_id: 'om_v2_direct_1' } });
    const patchMock = jest.fn().mockResolvedValue({ code: 0, data: {} });

    const mockClient: any = {
      cardkit: { v1: { card: { create: createMock, update: updateMock } } },
      im: { message: { reply: replyMock, create: replyMock, patch: patchMock } },
    };

    const mgr = new CardKitManager(mockClient);
    const initCard = buildLoadingCard('🔍 搜索中', '正在检索…');
    const msgId = await mgr.replyCard('om_user_1', initCard);

    expect(msgId).toBe('om_v2_direct_1');
    // Direct Card JSON 2.0 does not create a CardKit entity by default
    expect(createMock).not.toHaveBeenCalled();
    expect(mgr.isTrackedEntity('om_v2_direct_1')).toBe(false);
    expect(replyMock).toHaveBeenCalledWith({
      path: { message_id: 'om_user_1' },
      data: {
        content: JSON.stringify(initCard),
        msg_type: 'interactive',
      },
    });

    // Async update uses im.message.patch with full Card JSON 2.0
    const doneCard = buildSaveSuccessCard('夸克网盘');
    const ok = await mgr.updateCard('om_v2_direct_1', doneCard);
    expect(ok).toBe(true);
    expect(patchMock).toHaveBeenCalledWith({
      path: { message_id: 'om_v2_direct_1' },
      data: { content: JSON.stringify(doneCard) },
    });

    // respondToAction returns synchronous { card: { type: 'raw', data } } with zero extra HTTP calls
    const nextCard = buildConfigCard(5);
    const cbResp = await mgr.respondToAction('om_v2_direct_1', nextCard, {
      type: 'success',
      content: '已翻页',
    });
    expect(updateMock).not.toHaveBeenCalled();
    expect(patchMock).toHaveBeenCalledTimes(1);
    expect(cbResp).toEqual({
      card: { type: 'raw', data: nextCard },
      toast: { type: 'success', content: '已翻页' },
    });
  });

  test('CardKitManager supports opt-in CardKit Entity mode and defers entity update outside callback', async () => {
    const createMock = jest.fn().mockResolvedValue({ code: 0, data: { card_id: '73500001' } });
    const updateMock = jest.fn().mockResolvedValue({ code: 0, data: {} });
    const replyMock = jest.fn().mockResolvedValue({ code: 0, data: { message_id: 'om_bot_1' } });
    const patchMock = jest.fn().mockResolvedValue({ code: 0, data: {} });

    const mockClient: any = {
      cardkit: { v1: { card: { create: createMock, update: updateMock } } },
      im: { message: { reply: replyMock, create: replyMock, patch: patchMock } },
    };

    const mgr = new CardKitManager(mockClient);
    const initCard = buildLoadingCard('🔍 搜索中', '正在检索…');
    const msgId = await mgr.replyCard('om_user_1', initCard, { useEntity: true });

    expect(msgId).toBe('om_bot_1');
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(replyMock).toHaveBeenCalledWith({
      path: { message_id: 'om_user_1' },
      data: {
        content: JSON.stringify({ type: 'card', data: { card_id: '73500001' } }),
        msg_type: 'interactive',
      },
    });
    expect(mgr.isTrackedEntity('om_bot_1')).toBe(true);

    // Update via CardKit entity API increments sequence to 2
    const doneCard = buildSaveSuccessCard('夸克网盘');
    await mgr.updateCard('om_bot_1', doneCard);
    expect(updateMock).toHaveBeenCalledWith({
      path: { card_id: '73500001' },
      data: {
        card: { type: 'card_json', data: JSON.stringify(doneCard) },
        sequence: 2,
      },
    });

    // respondToAction on tracked entity returns immediately & updates asynchronously after callback
    const cbResp = await mgr.respondToAction('om_bot_1', buildConfigCard(5), {
      type: 'success',
      content: '已更新',
    });
    expect(cbResp).toEqual({ toast: { type: 'success', content: '已更新' } });
    expect(updateMock).toHaveBeenCalledTimes(1); // Not yet called synchronously inside callback
    await new Promise((r) => setTimeout(r, 80));
    expect(updateMock).toHaveBeenCalledTimes(2);
    expect(updateMock.mock.calls[1][0].data.sequence).toBe(3);
    expect(patchMock).not.toHaveBeenCalled();
  });

  test('CardKitManager gracefully degrades when opt-in entity mode lacks cardkit:card:write', async () => {
    const createMock = jest.fn().mockResolvedValue({ code: 99991672, msg: 'no cardkit:card:write permission' });
    const replyMock = jest.fn().mockResolvedValue({ code: 0, data: { message_id: 'om_raw_1' } });
    const patchMock = jest.fn().mockResolvedValue({ code: 0, data: {} });

    const mockClient: any = {
      cardkit: { v1: { card: { create: createMock, update: jest.fn() } } },
      im: { message: { reply: replyMock, create: replyMock, patch: patchMock } },
    };

    const mgr = new CardKitManager(mockClient);
    const card1 = buildWelcomeGuideCard(8);
    const msgId = await mgr.replyCard('om_user_2', card1, { useEntity: true });
    expect(msgId).toBe('om_raw_1');
    expect(mgr.isTrackedEntity('om_raw_1')).toBe(false);
    expect(JSON.parse(replyMock.mock.calls[0][0].data.content).schema).toBe('2.0');

    // Second entity send skips card.create immediately after permission probe failed
    await mgr.replyCard('om_user_3', buildConfigCard(8), { useEntity: true });
    expect(createMock).toHaveBeenCalledTimes(1);

    // Update uses im.message.patch with Card JSON 2.0
    const card2 = buildConfigCard(8);
    await mgr.updateCard('om_raw_1', card2);
    expect(patchMock).toHaveBeenCalledWith({
      path: { message_id: 'om_raw_1' },
      data: { content: JSON.stringify(card2) },
    });

    // respondToAction returns synchronous raw Card 2.0 response
    const cbResp = await mgr.respondToAction('om_raw_1', card2, { type: 'info', content: 'ok' });
    expect(cbResp.card?.type).toBe('raw');
    expect(cbResp.card?.data?.schema).toBe('2.0');
    expect(cbResp.toast).toEqual({ type: 'info', content: 'ok' });
  });

  test('CardKitManager serializes concurrent updateCard calls with strict monotonic sequence', async () => {
    const observedSeqs: number[] = [];
    const createMock = jest.fn().mockResolvedValue({ code: 0, data: { card_id: '73500099' } });
    const updateMock = jest.fn().mockImplementation(async (req: any) => {
      // Delay the first update longer than the second to prove strict serialization
      const seq = req.data.sequence;
      await new Promise((r) => setTimeout(r, seq === 2 ? 35 : 5));
      observedSeqs.push(seq);
      return { code: 0, data: {} };
    });
    const replyMock = jest.fn().mockResolvedValue({ code: 0, data: { message_id: 'om_seq_1' } });

    const mockClient: any = {
      cardkit: { v1: { card: { create: createMock, update: updateMock } } },
      im: { message: { reply: replyMock, create: replyMock, patch: jest.fn() } },
    };

    const mgr = new CardKitManager(mockClient);
    await mgr.replyCard('om_user_seq', buildWelcomeGuideCard(1), { useEntity: true });

    await Promise.all([
      mgr.updateCard('om_seq_1', buildConfigCard(1)),
      mgr.updateCard('om_seq_1', buildSaveSuccessCard('夸克网盘')),
      mgr.updateCard('om_seq_1', buildWelcomeGuideCard(2)),
    ]);

    expect(observedSeqs).toEqual([2, 3, 4]);
  });
});
