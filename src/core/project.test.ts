/**
 * project.test.ts —— 工程格式迁移、发布冻结台账与存储往返。
 */

import { describe, expect, it } from 'vitest';
import {
  createProject,
  FORMAT_VERSION,
  publishFreeze,
  unfreezeGlyph,
  type Project,
} from './project';
import { projectFromJson, projectToJson } from './storage';
import { makeAnchorDemoGlyphs } from './samples';

function demoProject(): Project {
  const p = createProject('演示工程');
  return { ...p, glyphs: makeAnchorDemoGlyphs() };
}

describe('工程格式与持久化', () => {
  it('FORMAT_VERSION 升到 2，新工程带发布台账默认值', () => {
    const p = createProject();
    expect(p.formatVersion).toBe(2);
    expect(FORMAT_VERSION).toBe(2);
    expect(p.releaseSeq).toBe(1);
    expect(Array.isArray(p.releases)).toBe(true);
  });

  it('v1 旧工程导入时补齐 releaseSeq/releases，旧字形无锚点字段也不报错', () => {
    const legacy = {
      id: 'proj_old',
      name: '旧工程',
      glyphs: [
        {
          id: 'g_1',
          name: 'X',
          points: { p1: { x: 0, y: 0 } },
          contours: [],
          advance: 500,
          version: 1,
        },
      ],
      formatVersion: 1,
      updatedAt: 1,
    };
    const p = projectFromJson(JSON.stringify(legacy));
    expect(p.releaseSeq).toBe(1);
    expect(p.releases).toEqual([]);
    // 旧字形 anchors/components 缺省，不影响 isComposite 判定为普通字
    expect(p.glyphs[0]!.anchors).toBeUndefined();
  });

  it('工程 JSON 往返保留锚点/部件/来源/冻结快照', () => {
    const p = demoProject();
    const alpha = p.glyphs.find((g) => g.name === 'α')!;
    const { project: frozen } = publishFreeze(p, alpha.id);
    const text = projectToJson(frozen);
    const back = projectFromJson(text);
    const a = back.glyphs.find((g) => g.id === alpha.id)!;
    expect(a.frozenRelease).toBe(1);
    expect(a.frozenSnapshot).toBeDefined();
    expect(a.frozenSnapshot!.contours.length).toBeGreaterThan(0);
    // flat 组合字的来源引用随工程保留
    const flat = back.glyphs.find((g) => g.storageMode === 'flat')!;
    expect(flat.components && flat.components.length).toBeGreaterThan(0);
    expect(flat.provenance && Object.keys(flat.provenance).length).toBe(flat.contours.length);
  });
});

describe('发布冻结台账', () => {
  it('冻结分配递增发布号并登记，解冻后台账记录保留', () => {
    const p = demoProject();
    const alpha = p.glyphs.find((g) => g.name === 'α')!;
    const beta = p.glyphs.find((g) => g.name === 'β')!;
    const r1 = publishFreeze(p, alpha.id);
    expect(r1.releaseNo).toBe(1);
    const r2 = publishFreeze(r1.project, beta.id);
    expect(r2.releaseNo).toBe(2);
    expect(r2.project.releases.map((r) => r.no)).toEqual([1, 2]);
    expect(r2.project.releaseSeq).toBe(3);

    const unfrozen = unfreezeGlyph(r2.project, alpha.id);
    const a = unfrozen.glyphs.find((g) => g.id === alpha.id)!;
    expect(a.frozenSnapshot).toBeUndefined();
    // 历史台账不随解冻删除
    expect(unfrozen.releases.length).toBe(2);
  });

  it('冻结不存在的字形抛错', () => {
    const p = demoProject();
    expect(() => publishFreeze(p, 'no-such-id')).toThrowError(/不存在/);
  });
});
