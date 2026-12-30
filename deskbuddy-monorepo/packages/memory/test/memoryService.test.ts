import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MemoryCategory, MemoryEntry, MemorySaveInput } from '@deskbuddy/types';
import { LocalStorage } from '@deskbuddy/storage';
import {
  LocalMemoryService,
  MEMORY_ID_PATTERN,
  MEMORY_LIMIT_REACHED_MESSAGE,
  PERSONALITY_ENTRY_ID,
  PERSONALITY_READONLY_MESSAGE,
} from '../src/index';

describe('LocalMemoryService', () => {
  let dir: string;
  let storage: LocalStorage;
  let service: LocalMemoryService;
  let nowValue: number;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'deskbuddy-memory-'));
    nowValue = 1_700_000_000_000;
    storage = new LocalStorage({ userDataDir: dir });
    service = new LocalMemoryService(storage, { now: () => nowValue });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function createService(options: ConstructorParameters<typeof LocalMemoryService>[1] = {}): LocalMemoryService {
    return new LocalMemoryService(storage, { now: () => nowValue, ...options });
  }

  describe('持久化与加载', () => {
    it('remember 持久化 preference/fact，新服务实例可跨实例重新加载', async () => {
      nowValue = 1000;
      const pref = await service.remember({
        category: 'preference',
        content: '  喜欢简洁回答  ',
        tags: ['风格', ' 风格 ', '', '   '],
        sourceSessionId: 'sess-1',
      });

      expect(pref.id.startsWith('mem_')).toBe(true);
      expect(MEMORY_ID_PATTERN.test(pref.id)).toBe(true);
      expect(pref).toMatchObject({
        category: 'preference',
        content: '喜欢简洁回答',
        tags: ['风格'],
        sourceSessionId: 'sess-1',
        createdAt: 1000,
        updatedAt: 1000,
        writable: true,
      });

      nowValue = 2000;
      const fact = await service.remember({
        category: 'fact',
        content: '约定每周五复盘',
        tags: ['约定'],
      });
      expect(fact.id).not.toBe(pref.id);
      expect(fact.writable).toBe(true);

      const raw = JSON.parse(
        await readFile(join(dir, 'memory', 'entries.json'), 'utf8'),
      ) as MemoryEntry[];
      expect(raw).toHaveLength(2);
      expect(raw.map((entry) => entry.content)).toEqual(['喜欢简洁回答', '约定每周五复盘']);

      const reloaded = new LocalMemoryService(new LocalStorage({ userDataDir: dir }), {
        now: () => 3000,
      });
      const listed = await reloaded.list();
      expect(listed.map((entry) => entry.id)).toEqual([fact.id, pref.id]);
      expect(listed.map((entry) => entry.content)).toEqual(['约定每周五复盘', '喜欢简洁回答']);
      expect(listed[0]?.updatedAt).toBe(2000);
    });

    it('reload 清空缓存并重读磁盘，ensureLoaded 幂等懒加载', async () => {
      await service.remember({ category: 'preference', content: '旧条目' });

      const external: MemoryEntry = {
        id: 'ext-1',
        category: 'fact',
        content: '外部新条目',
        tags: [],
        createdAt: 10,
        updatedAt: 20,
        writable: true,
      };
      await storage.writeMemoryEntries([external]);

      // 缓存存在时仍返回旧数据
      expect((await service.list()).map((entry) => entry.content)).toEqual(['旧条目']);

      await service.reload();
      expect((await service.list()).map((entry) => entry.id)).toEqual(['ext-1']);

      await storage.writeMemoryEntries([{ ...external, content: '再次改写' }]);
      const fresh = createService();
      await fresh.ensureLoaded();
      await fresh.ensureLoaded();
      expect((await fresh.list()).map((entry) => entry.content)).toEqual(['再次改写']);
    });

    it('reload 会抹除尚未加载时的旧缓存并重新读盘', async () => {
      await storage.writeMemoryEntries([
        {
          id: 'disk-1',
          category: 'fact',
          content: '磁盘条目',
          tags: ['t'],
          createdAt: 1,
          updatedAt: 2,
          writable: true,
        },
      ]);
      const fresh = createService();
      await fresh.reload();
      const listed = await fresh.list();
      expect(listed.map((entry) => entry.id)).toEqual(['disk-1']);
      expect(listed[0]?.writable).toBe(true);
    });

    it('加载时规整历史数据：人格条目强制只读、偏好/事实强制可写', async () => {
      await storage.writeMemoryEntries([
        {
          id: PERSONALITY_ENTRY_ID,
          category: 'personality',
          content: '人格',
          tags: ['t', 'T', ' '],
          createdAt: 1,
          updatedAt: 2,
          writable: true,
        },
        {
          id: 'pref-1',
          category: 'preference',
          content: '偏好',
          tags: ['a'],
          createdAt: 1,
          updatedAt: 2,
          writable: false,
        },
      ]);
      const fresh = createService();
      const personality = await fresh.list('personality');
      expect(personality[0]?.writable).toBe(false);
      expect(personality[0]?.tags).toEqual(['t']);
      const preference = await fresh.list('preference');
      expect(preference[0]?.writable).toBe(true);
    });

    it('并发 remember 经串行队列执行，不丢失任何写入', async () => {
      const inputs: MemorySaveInput[] = Array.from({ length: 20 }, (_, i) => ({
        category: 'fact' as const,
        content: `并发事实 ${i}`,
        tags: [`t${i}`],
      }));

      const created = await Promise.all(inputs.map((input) => service.remember(input)));
      expect(new Set(created.map((entry) => entry.id)).size).toBe(20);

      const listed = await service.list();
      expect(listed).toHaveLength(20);
      const stored = await new LocalStorage({ userDataDir: dir }).readMemoryEntries();
      expect(stored).toHaveLength(20);
    });
  });

  describe('人格条目只读约束', () => {
    it('未显式 allowPersonalityWrite=true 时拒绝写入人格设定', async () => {
      await expect(
        service.remember({ category: 'personality', content: '角色名：Sylvie' }),
      ).rejects.toThrow(PERSONALITY_READONLY_MESSAGE);
      await expect(
        service.remember({
          category: 'personality',
          content: '角色名：Sylvie',
          allowPersonalityWrite: false,
        }),
      ).rejects.toThrow('人格设定为只读，请在设置页手动修改');
      await expect(
        service.remember({
          category: 'personality',
          content: '角色名：Sylvie',
          allowPersonalityWrite: 1 as unknown as boolean,
        }),
      ).rejects.toThrow(PERSONALITY_READONLY_MESSAGE);
      expect(await service.list()).toEqual([]);
    });

    it('allowPersonalityWrite=true 时可写入，writable 恒为 false 且全局唯一', async () => {
      nowValue = 100;
      const first = await service.remember({
        category: 'personality',
        content: '角色名：Sylvie',
        tags: ['人格', ' 人格 '],
        allowPersonalityWrite: true,
      });
      expect(first).toMatchObject({
        id: PERSONALITY_ENTRY_ID,
        category: 'personality',
        content: '角色名：Sylvie',
        tags: ['人格'],
        writable: false,
        createdAt: 100,
        updatedAt: 100,
      });

      nowValue = 200;
      const second = await service.remember({
        category: 'personality',
        content: '角色名：Sylvie 2',
        allowPersonalityWrite: true,
      });
      expect(second.id).toBe(PERSONALITY_ENTRY_ID);
      expect(second.content).toBe('角色名：Sylvie 2');
      expect(second.createdAt).toBe(100);
      expect(second.updatedAt).toBe(200);
      expect(second.writable).toBe(false);
      // tags 未提供时按规范化空数组覆盖
      expect(second.tags).toEqual([]);
      expect(await service.list()).toHaveLength(1);

      // 传入其他 id 也强制落到 personality-profile，不产生第二条人格记忆
      await service.remember({
        id: 'other-personality',
        category: 'personality',
        content: '角色名：Sylvie 3',
        allowPersonalityWrite: true,
      });
      const personalities = await service.list('personality');
      expect(personalities).toHaveLength(1);
      expect(personalities[0]?.id).toBe(PERSONALITY_ENTRY_ID);

      // 普通分类不受 allowPersonalityWrite 影响，始终可写
      const pref = await service.remember({
        category: 'preference',
        content: '偏好 A',
        allowPersonalityWrite: true,
      });
      expect(pref.writable).toBe(true);
    });

    it('按已有 id 更新人格条目时缺少 allowPersonalityWrite 同样拒绝', async () => {
      const created = await service.remember({
        category: 'personality',
        content: '人格原文',
        allowPersonalityWrite: true,
      });

      await expect(
        service.remember({ id: created.id, category: 'preference', content: '试图改写人格' }),
      ).rejects.toThrow(PERSONALITY_READONLY_MESSAGE);
      expect((await service.list('personality'))[0]?.content).toBe('人格原文');

      const updated = await service.remember({
        id: created.id,
        category: 'preference',
        content: '设置页改写',
        allowPersonalityWrite: true,
      });
      expect(updated.category).toBe('personality');
      expect(updated.writable).toBe(false);
      expect(updated.content).toBe('设置页改写');
    });
  });

  describe('去重与更新', () => {
    it('同分类 + 规范化正文去重，合并标签并保留原正文与 createdAt', async () => {
      nowValue = 100;
      const first = await service.remember({
        category: 'preference',
        content: 'Use TypeScript',
        tags: ['lang', 'dev'],
        sourceSessionId: 's1',
      });

      nowValue = 200;
      const dup = await service.remember({
        category: 'preference',
        content: '  use   TYPESCRIPT ',
        tags: ['DEV', 'Style', ''],
        sourceSessionId: 's2',
      });

      expect(dup.id).toBe(first.id);
      expect(dup.content).toBe('Use TypeScript');
      expect(dup.tags).toEqual(['lang', 'dev', 'Style']);
      expect(dup.createdAt).toBe(100);
      expect(dup.updatedAt).toBe(200);
      expect(dup.sourceSessionId).toBe('s2');
      expect(await service.list()).toHaveLength(1);

      // 不同分类即使正文相同也不去重
      const fact = await service.remember({
        category: 'fact',
        content: 'use typescript',
        tags: ['fact'],
      });
      expect(fact.id).not.toBe(first.id);
      expect(await service.list()).toHaveLength(2);
    });

    it('按 id 更新已有条目：分类保持不变，可更新正文/标签/来源会话', async () => {
      nowValue = 100;
      const created = await service.remember({
        id: 'pref-custom_1',
        category: 'preference',
        content: '原始偏好',
        tags: ['a'],
        sourceSessionId: 's1',
      });
      expect(created.id).toBe('pref-custom_1');

      nowValue = 200;
      const updated = await service.remember({
        id: 'pref-custom_1',
        category: 'fact',
        content: '  更新后的偏好  ',
        tags: ['b', 'c'],
        sourceSessionId: 's2',
      });
      expect(updated).toMatchObject({
        id: 'pref-custom_1',
        category: 'preference',
        content: '更新后的偏好',
        tags: ['b', 'c'],
        sourceSessionId: 's2',
        createdAt: 100,
        updatedAt: 200,
        writable: true,
      });

      nowValue = 300;
      const withoutTags = await service.remember({
        id: 'pref-custom_1',
        category: 'preference',
        content: '只改正文',
      });
      // tags 缺省按空数组覆盖；sourceSessionId 未提供时保留原值
      expect(withoutTags.tags).toEqual([]);
      expect(withoutTags.sourceSessionId).toBe('s2');
      expect(withoutTags.updatedAt).toBe(300);
      expect(await service.list()).toHaveLength(1);

      const stored = await storage.readMemoryEntries();
      expect(stored[0]).toMatchObject({ content: '只改正文', updatedAt: 300 });
    });

    it('新建时仅接受合法格式的自定义 id，否则生成 mem_ 前缀 id', async () => {
      const valid = await service.remember({
        id: 'fact_2024-01',
        category: 'fact',
        content: '合法 ID 事实',
      });
      expect(valid.id).toBe('fact_2024-01');

      const bad = await service.remember({ id: '../escape', category: 'fact', content: '非法 ID 事实' });
      expect(bad.id).not.toBe('../escape');
      expect(bad.id.startsWith('mem_')).toBe(true);
      expect(MEMORY_ID_PATTERN.test(bad.id)).toBe(true);

      const tooLong = await service.remember({
        id: 'a'.repeat(81),
        category: 'fact',
        content: '超长 ID 事实',
      });
      expect(tooLong.id.startsWith('mem_')).toBe(true);
      expect(MEMORY_ID_PATTERN.test(tooLong.id)).toBe(true);

      expect(await service.list()).toHaveLength(3);
    });
  });

  describe('容量上限', () => {
    it('超出上限时淘汰 updatedAt 最旧的非人格条目，人格条目永不淘汰', async () => {
      const capped = createService({ maxEntries: 3 });
      nowValue = 50;
      const personality = await capped.syncPersonality({
        name: 'Sylvie',
        persona: '温柔',
        greeting: '你好',
      });

      nowValue = 100;
      const p1 = await capped.remember({ category: 'preference', content: '偏好 1' });
      nowValue = 200;
      const p2 = await capped.remember({ category: 'preference', content: '偏好 2' });
      expect(await capped.list()).toHaveLength(3);

      // 更新 p1 后其 updatedAt 变为最新，最旧条目应变成 p2
      nowValue = 300;
      const p1Updated = await capped.remember({
        id: p1.id,
        category: 'preference',
        content: '偏好 1 更新',
      });
      expect(p1Updated.updatedAt).toBe(300);

      nowValue = 400;
      const f1 = await capped.remember({ category: 'fact', content: '事实 1' });

      const listed = await capped.list();
      expect(listed).toHaveLength(3);
      expect(listed.map((entry) => entry.id).sort()).toEqual(
        [personality.id, p1.id, f1.id].sort(),
      );
      expect(listed.some((entry) => entry.id === p2.id)).toBe(false);
      expect(listed.find((entry) => entry.id === personality.id)).toMatchObject({
        category: 'personality',
        writable: false,
      });

      const stored = await storage.readMemoryEntries();
      expect(stored.map((entry) => entry.id).sort()).toEqual(
        [personality.id, p1.id, f1.id].sort(),
      );
    });

    it('仅剩人格条目时无可淘汰对象，抛出上限错误且不破坏数据', async () => {
      const capped = createService({ maxEntries: 1 });
      await capped.syncPersonality({ name: 'Sylvie', persona: '温柔', greeting: '你好' });

      await expect(
        capped.remember({ category: 'preference', content: '无处安放的偏好' }),
      ).rejects.toThrow(MEMORY_LIMIT_REACHED_MESSAGE);

      const listed = await capped.list();
      expect(listed).toHaveLength(1);
      expect(listed[0]?.category).toBe('personality');
    });

    it('默认上限 200 条：第 201 条写入时淘汰最旧的普通条目', async () => {
      let tick = 0;
      const capped = createService({ now: () => (tick += 1) });
      for (let i = 0; i < 200; i += 1) {
        await capped.remember({ category: 'fact', content: `事实 ${i}` });
      }
      expect(await capped.list()).toHaveLength(200);

      const added = await capped.remember({ category: 'preference', content: '新的偏好' });
      expect(added.content).toBe('新的偏好');

      const listed = await capped.list();
      expect(listed).toHaveLength(200);
      expect(listed.some((entry) => entry.content === '事实 0')).toBe(false);
      expect(listed.some((entry) => entry.content === '事实 199')).toBe(true);
    });
  });

  describe('forget 与 clear', () => {
    it('forget 删除偏好/事实返回 true，未知 id 返回 false，人格条目不可删除', async () => {
      const personality = await service.syncPersonality({
        name: 'Sylvie',
        persona: '温柔',
        greeting: '你好',
      });
      const pref = await service.remember({ category: 'preference', content: '偏好遗忘' });
      const fact = await service.remember({ category: 'fact', content: '事实遗忘' });

      await expect(service.forget(pref.id)).resolves.toBe(true);
      await expect(service.forget(fact.id)).resolves.toBe(true);
      await expect(service.forget('missing-id')).resolves.toBe(false);
      await expect(service.forget(personality.id)).resolves.toBe(false);

      const listed = await service.list();
      expect(listed.map((entry) => entry.id)).toEqual([personality.id]);
      expect((await storage.readMemoryEntries()).map((entry) => entry.id)).toEqual([
        personality.id,
      ]);

      const reloaded = new LocalMemoryService(new LocalStorage({ userDataDir: dir }), {
        now: () => nowValue,
      });
      expect((await reloaded.list()).map((entry) => entry.id)).toEqual([personality.id]);
    });

    it('clear 清空全部非人格条目并返回删除数量，人格条目保留', async () => {
      const personality = await service.syncPersonality({
        name: 'Sylvie',
        persona: '温柔',
        greeting: '你好',
      });
      await service.remember({ category: 'preference', content: '偏好 A' });
      await service.remember({ category: 'preference', content: '偏好 B' });
      await service.remember({ category: 'fact', content: '事实 C' });

      await expect(service.clear()).resolves.toBe(3);
      expect((await service.list()).map((entry) => entry.id)).toEqual([personality.id]);

      await expect(service.clear()).resolves.toBe(0);
      expect((await service.list()).map((entry) => entry.id)).toEqual([personality.id]);

      const stored = await new LocalStorage({ userDataDir: dir }).readMemoryEntries();
      expect(stored.map((entry) => entry.id)).toEqual([personality.id]);
    });

    it('无人物条目时 clear 清空全部并返回总数', async () => {
      await service.remember({ category: 'preference', content: '偏好' });
      await service.remember({ category: 'fact', content: '事实' });
      await expect(service.clear()).resolves.toBe(2);
      expect(await service.list()).toEqual([]);
    });
  });

  describe('syncPersonality', () => {
    it('首次同步创建人格条目，含角色名/性格口吻/问候语并跳过空字段', async () => {
      nowValue = 1000;
      const entry = await service.syncPersonality({
        name: ' Sylvie ',
        persona: ' 温柔 ',
        greeting: '',
      });
      expect(entry).toMatchObject({
        id: PERSONALITY_ENTRY_ID,
        category: 'personality',
        content: '角色名：Sylvie\n性格与口吻：温柔',
        tags: ['personality'],
        writable: false,
        createdAt: 1000,
        updatedAt: 1000,
      });
      expect(entry.sourceSessionId).toBeUndefined();
      expect(await service.list('personality')).toHaveLength(1);
    });

    it('再次同步为 upsert：保留 createdAt 与顺序，刷新内容与 updatedAt，不产生重复', async () => {
      nowValue = 1000;
      const first = await service.syncPersonality({
        name: 'Sylvie',
        persona: '温柔',
        greeting: '你好',
      });
      await service.remember({ category: 'preference', content: '保留的偏好' });

      nowValue = 2000;
      const second = await service.syncPersonality({
        name: 'Sylvie',
        persona: '活泼',
        greeting: '晚上好',
      });
      expect(second.id).toBe(first.id);
      expect(second.createdAt).toBe(1000);
      expect(second.updatedAt).toBe(2000);
      expect(second.content).toBe('角色名：Sylvie\n性格与口吻：活泼\n问候语：晚上好');
      expect(second.writable).toBe(false);
      expect(second.tags).toEqual(['personality']);

      const all = await service.list();
      expect(all).toHaveLength(2);
      expect(all.filter((entry) => entry.category === 'personality')).toHaveLength(1);
      expect(all.some((entry) => entry.content === '保留的偏好')).toBe(true);
      expect(all[0]?.id).toBe(second.id);
    });

    it('历史遗留的其他人格条目 id 同步时规整为 personality-profile 并保留 createdAt', async () => {
      await storage.writeMemoryEntries([
        {
          id: 'legacy-persona',
          category: 'personality',
          content: '旧人格',
          tags: ['old'],
          createdAt: 500,
          updatedAt: 600,
          writable: false,
        },
        {
          id: 'extra-persona',
          category: 'personality',
          content: '多余人格',
          tags: [],
          createdAt: 700,
          updatedAt: 800,
          writable: false,
        },
        {
          id: 'pref-1',
          category: 'preference',
          content: '偏好',
          tags: [],
          createdAt: 100,
          updatedAt: 200,
          writable: true,
        },
      ]);

      const fresh = createService({ now: () => 3000 });
      const synced = await fresh.syncPersonality({
        name: 'Sylvie',
        persona: '温柔',
        greeting: '你好',
      });
      expect(synced.id).toBe(PERSONALITY_ENTRY_ID);
      expect(synced.createdAt).toBe(500);
      expect(synced.updatedAt).toBe(3000);

      const all = await fresh.list();
      expect(all.filter((entry) => entry.category === 'personality')).toHaveLength(1);
      expect(all.some((entry) => entry.id === 'pref-1')).toBe(true);
    });
  });

  describe('输入校验与标签规则', () => {
    it('拒绝空正文与超过 500 字符的正文，500 字符边界允许', async () => {
      await expect(
        service.remember({ category: 'preference', content: '' }),
      ).rejects.toThrow('记忆内容不能为空');
      await expect(
        service.remember({ category: 'preference', content: '   \n\t ' }),
      ).rejects.toThrow('记忆内容不能为空');
      await expect(
        service.remember({ category: 'fact', content: 'a'.repeat(501) }),
      ).rejects.toThrow('记忆内容不能超过 500 个字符');

      const boundary = await service.remember({
        category: 'fact',
        content: `  ${'b'.repeat(500)}  `,
      });
      expect(boundary.content).toHaveLength(500);
      expect(await service.list()).toHaveLength(1);
    });

    it('拒绝非法分类与非法入参形态，且不产生任何写入', async () => {
      await expect(
        service.remember({ category: 'other' as MemoryCategory, content: 'x' }),
      ).rejects.toThrow('非法记忆分类');
      await expect(
        service.remember(null as unknown as MemorySaveInput),
      ).rejects.toThrow('记忆参数无效');
      await expect(
        service.remember({ category: 'fact', content: 123 as unknown as string }),
      ).rejects.toThrow('记忆内容必须为字符串');
      expect(await service.list()).toEqual([]);
      expect(await storage.readMemoryEntries()).toEqual([]);
    });

    it('标签去空白、去重、限制数量与长度', async () => {
      const many = Array.from({ length: 16 }, (_, i) => `Tag${i}`);
      const longTag = 'x'.repeat(40);
      const entry = await service.remember({
        category: 'preference',
        content: '标签规则',
        tags: [' 重要 ', '重要', '', ' ', longTag, ...many],
      });

      expect(entry.tags).toHaveLength(12);
      expect(entry.tags[0]).toBe('重要');
      expect(entry.tags[1]).toBe('x'.repeat(32));
      expect(entry.tags.slice(2)).toEqual(many.slice(0, 10));
      expect(new Set(entry.tags.map((tag) => tag.toLowerCase())).size).toBe(entry.tags.length);
    });

    it('tags 非数组或含非字符串项时容错', async () => {
      const weird = await service.remember({
        category: 'preference',
        content: '奇怪标签',
        tags: ['ok', 42 as unknown as string],
      });
      expect(weird.tags).toEqual(['ok']);

      const notArray = await service.remember({
        category: 'preference',
        content: '非数组标签',
        tags: 'oops' as unknown as string[],
      });
      expect(notArray.tags).toEqual([]);
    });
  });

  describe('召回集成', () => {
    it('按标签完全匹配 > 标签包含 > 正文包含排序并支持分类过滤', async () => {
      nowValue = 100;
      const exact = await service.remember({
        category: 'preference',
        content: '偏好设置',
        tags: ['theme'],
      });
      nowValue = 200;
      const partial = await service.remember({
        category: 'preference',
        content: '界面设置',
        tags: ['ui-theme'],
      });
      nowValue = 300;
      const contentOnly = await service.remember({
        category: 'fact',
        content: 'dark theme is preferred',
        tags: ['ui'],
      });
      nowValue = 400;
      const unrelated = await service.remember({
        category: 'fact',
        content: '完全无关的内容',
        tags: ['misc'],
      });

      const ranked = await service.recall('theme');
      expect(ranked.map((entry) => entry.id)).toEqual([exact.id, partial.id, contentOnly.id]);
      expect(ranked.some((entry) => entry.id === unrelated.id)).toBe(false);

      const onlyFacts = await service.recall('theme', { categories: ['fact'] });
      expect(onlyFacts.map((entry) => entry.id)).toEqual([contentOnly.id]);
      expect(await service.recall('theme', { categories: [] })).toEqual([]);
    });

    it('中文整句通过 CJK 2-gram 命中短记忆', async () => {
      const pref = await service.remember({
        category: 'preference',
        content: '喜欢简洁直接的回答',
        tags: ['回答'],
      });
      await service.remember({ category: 'fact', content: '周末去爬山', tags: ['出行'] });

      const matched = await service.recall('帮我用简洁的回答总结一下');
      expect(matched.map((entry) => entry.id)).toEqual([pref.id]);

      const shortMemory = await service.remember({
        category: 'preference',
        content: '喜欢简洁',
      });
      const matchedShort = await service.recall('请用简洁风格');
      expect(matchedShort.map((entry) => entry.id)).toContain(shortMemory.id);
    });

    it('空查询返回全部条目并按 updatedAt、createdAt 倒序', async () => {
      nowValue = 50;
      const olderCreated = await service.remember({
        category: 'fact',
        content: '先创建后更新',
      });
      nowValue = 100;
      const newerCreated = await service.remember({
        category: 'fact',
        content: '后创建同更新时间',
      });
      nowValue = 100;
      const updatedOlder = await service.remember({
        id: olderCreated.id,
        category: 'fact',
        content: '先创建后更新',
      });
      expect(updatedOlder.createdAt).toBe(50);
      expect(updatedOlder.updatedAt).toBe(100);

      const all = await service.recall('');
      expect(all.map((entry) => entry.id)).toEqual([newerCreated.id, olderCreated.id]);
      expect((await service.recall('   ')).map((entry) => entry.id)).toEqual([
        newerCreated.id,
        olderCreated.id,
      ]);
      expect(await service.recall('', { categories: ['preference'] })).toEqual([]);
    });

    it('limit 与 maxChars 触发 truncated，超字符条目跳过并继续尝试更短条目', async () => {
      nowValue = 100;
      const shortEntry = await service.remember({ category: 'fact', content: '短'.repeat(15) });
      nowValue = 200;
      const mediumEntry = await service.remember({ category: 'fact', content: '中'.repeat(20) });
      nowValue = 300;
      const longEntry = await service.remember({ category: 'fact', content: '长'.repeat(60) });

      // 空查询按 updatedAt 倒序：long(60) 超预算被跳过，medium(20)+short(15) 合计 35 可容纳
      const detailed = await service.recallDetailed('', { limit: 5, maxChars: 50 });
      expect(detailed.entries.map((entry) => entry.id)).toEqual([mediumEntry.id, shortEntry.id]);
      expect(detailed.totalChars).toBe(35);
      expect(detailed.truncated).toBe(true);

      // limit=1：long 超字符跳过，medium 入选后达到条数上限，short 触发截断
      const limitAfterSkip = await service.recallDetailed('', { limit: 1, maxChars: 50 });
      expect(limitAfterSkip.entries.map((entry) => entry.id)).toEqual([mediumEntry.id]);
      expect(limitAfterSkip.totalChars).toBe(20);
      expect(limitAfterSkip.truncated).toBe(true);

      const withinChars = await service.recallDetailed('', { limit: 3, maxChars: 100 });
      expect(withinChars.entries.map((entry) => entry.id)).toEqual([
        longEntry.id,
        mediumEntry.id,
        shortEntry.id,
      ]);
      expect(withinChars.totalChars).toBe(95);
      expect(withinChars.truncated).toBe(false);

      const limited = await service.recallDetailed('', { limit: 2, maxChars: 1000 });
      expect(limited.entries.map((entry) => entry.id)).toEqual([longEntry.id, mediumEntry.id]);
      expect(limited.truncated).toBe(true);

      const zeroLimit = await service.recallDetailed('', { limit: 0 });
      expect(zeroLimit.entries).toEqual([]);
      expect(zeroLimit.truncated).toBe(true);

      const zeroChars = await service.recallDetailed('', { maxChars: 0 });
      expect(zeroChars.entries).toEqual([]);
      expect(zeroChars.totalChars).toBe(0);
      expect(zeroChars.truncated).toBe(true);
    });

    it('personality 条目以基础分始终参与召回，命中时略高于同分普通条目', async () => {
      nowValue = 100;
      const persona = await service.syncPersonality({
        name: 'Sylvie',
        persona: '温柔',
        greeting: '你好',
      });
      nowValue = 200;
      const pref = await service.remember({
        category: 'preference',
        content: '喜欢 sylvie 的风格',
        tags: [],
      });
      nowValue = 300;
      const unrelated = await service.remember({
        category: 'fact',
        content: '报销流程说明',
        tags: ['财务'],
      });

      // 完全无关的查询：普通条目被剔除，人格条目以 0.5 基础分保底
      const baseline = await service.recall('量子引力');
      expect(baseline.map((entry) => entry.id)).toEqual([persona.id]);
      expect(baseline.some((entry) => entry.id === unrelated.id)).toBe(false);

      // 命中时人格条目得分 = 关键词分 + 0.5，排序高于同等关键词分的普通条目
      const matched = await service.recall('sylvie');
      expect(matched.map((entry) => entry.id)).toEqual([persona.id, pref.id]);

      // 分类过滤可排除人格条目
      expect(await service.recall('量子引力', { categories: ['fact'] })).toEqual([]);

      // 空查询时人格条目同分 1，仅按时间排序
      const all = await service.recall('');
      expect(all.map((entry) => entry.id)).toEqual([unrelated.id, pref.id, persona.id]);
    });

    it('构造参数 defaultRecallLimit / defaultRecallChars 生效且可被 options 覆盖', async () => {
      const limited = createService({ defaultRecallLimit: 2, defaultRecallChars: 25 });
      nowValue = 100;
      const a = await limited.remember({ category: 'fact', content: '甲'.repeat(10) });
      nowValue = 200;
      const b = await limited.remember({ category: 'fact', content: '乙'.repeat(10) });
      nowValue = 300;
      const c = await limited.remember({ category: 'fact', content: '丙'.repeat(10) });

      const defaults = await limited.recallDetailed('');
      expect(defaults.entries.map((entry) => entry.id)).toEqual([c.id, b.id]);
      expect(defaults.totalChars).toBe(20);
      expect(defaults.truncated).toBe(true);

      const overridden = await limited.recallDetailed('', { limit: 3, maxChars: 30 });
      expect(overridden.entries.map((entry) => entry.id)).toEqual([c.id, b.id, a.id]);
      expect(overridden.totalChars).toBe(30);
      expect(overridden.truncated).toBe(false);

      // 同一存储上验证默认字符预算：15 只能容纳最新一条 10 字符条目
      const charLimited = createService({ defaultRecallLimit: 5, defaultRecallChars: 15 });
      const charResult = await charLimited.recallDetailed('');
      expect(charResult.entries.map((entry) => entry.id)).toEqual([c.id]);
      expect(charResult.totalChars).toBe(10);
      expect(charResult.truncated).toBe(true);
    });

    it('list 与 recall 返回独立克隆，外部修改不影响内部缓存', async () => {
      const created = await service.remember({
        category: 'preference',
        content: '克隆测试',
        tags: ['原标签'],
      });
      created.tags.push('污染返回值');

      const listed = await service.list();
      listed[0]?.tags.push('被污染');

      const recalled = await service.recall('');
      recalled[0]?.tags.push('恶意修改');

      const freshList = await service.list();
      expect(freshList[0]?.tags).toEqual(['原标签']);
      expect(freshList[0]?.id).toBe(created.id);
      expect((await service.list('preference')).map((entry) => entry.tags)).toEqual([['原标签']]);
    });
  });
});
