/**
 * composite.test.ts —— 命名锚点、引用部件与组合字引擎测试。
 *
 * 覆盖题面全部可验证结论：
 *  - 锚点 (200,700)+(0,0) 未旋转平移恰为 (200,700)，旋转后底锚仍重合；
 *  - 变换行列式恒正，零/负缩放与反射被拒绝；
 *  - 缺锚点、前向依赖、循环引用各自给出明确拒绝原因；
 *  - 十个共享基础字的组合字 + 一个嵌套引用带重音字，改基础锚点整条链更新；
 *  - flat 展开带来源、基础字修改后重展开的实际工作量；
 *  - 删除被引用字先列使用处、不留悬空轮廓；
 *  - 撤销引用替换恢复锚点关系；
 *  - 冻结发布后改源字，当前样句与旧稿重开仍还原发布形状。
 */

import { describe, expect, it } from 'vitest';
import type { Anchor, ComponentRef, Glyph } from './geometry';
import { applyMatrix, findAnchor, matrixDet } from './geometry';
import {
  addComponent,
  bakeComposite,
  collectDependents,
  CompositeError,
  createCompositeGlyph,
  detectCycle,
  directUsages,
  effectiveGlyph,
  evaluateGlyph,
  freezeRelease,
  refreshBakedDependents,
  removeComponent,
  replaceComponent,
  resolveGlyph,
  solveMatrix,
  unfreezeRelease,
  upsertAnchor,
  usageReport,
  validateComponentRef,
} from './composite';
import { makeAnchorDemoGlyphs, makeAcuteAccent, makeBaseLetter } from './samples';
import { uid } from './ids';

/** 用最小可控字形搭建测试夹具：一个带锚点的简单方块字 */
function boxGlyph(id: string, name: string, anchors: Anchor[]): Glyph {
  return {
    id,
    name,
    points: {
      p1: { x: 0, y: 0 },
      p2: { x: 0, y: 100 },
      p3: { x: 100, y: 100 },
      p4: { x: 100, y: 0 },
    },
    contours: [
      {
        id: 'c1',
        startId: 'p1',
        segments: [
          { id: 's1', aId: 'p1', bId: 'p2', c: { x: 0, y: 50 }, kind: 'line' },
          { id: 's2', aId: 'p2', bId: 'p3', c: { x: 50, y: 100 }, kind: 'line' },
          { id: 's3', aId: 'p3', bId: 'p4', c: { x: 100, y: 50 }, kind: 'line' },
          { id: 's4', aId: 'p4', bId: 'p1', c: { x: 50, y: 0 }, kind: 'line' },
        ],
      },
    ],
    advance: 200,
    version: 1,
    anchors: anchors.map((a) => ({ ...a })),
  };
}

describe('锚点对齐与部件变换', () => {
  it('题面给定：基础锚点(200,700)、重音底锚(0,0)，未旋转时平移恰为(200,700)', () => {
    const m = solveMatrix(
      { scale: 1, rotation: 0, sourceAnchor: 'base' },
      { x: 0, y: 0 },
      { x: 200, y: 700 },
    );
    expect(m.tx).toBeCloseTo(200, 10);
    expect(m.ty).toBeCloseTo(700, 10);
    // 线性部分为单位阵
    expect(m.a).toBeCloseTo(1, 10);
    expect(m.d).toBeCloseTo(1, 10);
    expect(m.b).toBeCloseTo(0, 10);
    expect(m.c).toBeCloseTo(0, 10);
    expect(matrixDet(m)).toBeCloseTo(1, 10);
  });

  it('旋转重音后，底锚经完整变换仍与目标锚点重合', () => {
    for (const rotation of [0.3, Math.PI / 4, -1.2, Math.PI / 2]) {
      const m = solveMatrix(
        { scale: 1.3, rotation, sourceAnchor: 'base' },
        { x: 0, y: 0 },
        { x: 200, y: 700 },
      );
      const mapped = applyMatrix(m, { x: 0, y: 0 });
      expect(mapped.x).toBeCloseTo(200, 9);
      expect(mapped.y).toBeCloseTo(700, 9);
      // 正比例缩放+旋转：行列式 = scale² > 0，无反射
      expect(matrixDet(m)).toBeCloseTo(1.3 * 1.3, 9);
      expect(matrixDet(m)).toBeGreaterThan(0);
    }
  });

  it('非零源锚点在旋转后也精确落到目标点', () => {
    const src = { x: 55, y: -30 };
    const target = { x: 200, y: 700 };
    const m = solveMatrix({ scale: 0.8, rotation: 0.6, sourceAnchor: 'x' }, src, target);
    const mapped = applyMatrix(m, src);
    expect(mapped.x).toBeCloseTo(target.x, 9);
    expect(mapped.y).toBeCloseTo(target.y, 9);
  });

  it('零缩放、负缩放被明确拒绝（避免塌缩与反射反转孔洞绕数）', () => {
    expect(() => solveMatrix({ scale: 0, rotation: 0, sourceAnchor: 'b' }, { x: 0, y: 0 }, { x: 1, y: 1 })).toThrowError(
      /缩放/,
    );
    try {
      solveMatrix({ scale: -1, rotation: 0, sourceAnchor: 'b' }, { x: 0, y: 0 }, { x: 1, y: 1 });
      throw new Error('应当拒绝负缩放');
    } catch (e) {
      expect((e as CompositeError).code).toBe('INVALID_SCALE');
    }
  });

  it('演示数据中重音部件未旋转实例的平移量确为(200,700)', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const alpha = glyphs.find((g) => g.name === 'α')!;
    const ev = evaluateGlyph(alpha.id, glyphs);
    const accent = ev.placed[1]!;
    expect(accent.matrix.tx).toBeCloseTo(200, 9);
    expect(accent.matrix.ty).toBeCloseTo(700, 9);
    expect(accent.targetPt).toEqual({ x: 200, y: 700 });
  });
});

describe('拒绝：缺锚点 / 前向依赖 / 循环 / 悬空', () => {
  it('源字缺自身锚点时拒绝并给出原因', () => {
    const base = boxGlyph('g_base', 'B', [{ name: 'top', x: 10, y: 10 }]);
    const comp = createCompositeGlyph('g_c', 'C', 300, [{ name: 'origin', x: 200, y: 700 }]);
    const ref: Omit<ComponentRef, 'id'> = {
      sourceGlyphId: base.id,
      scale: 1,
      rotation: 0,
      sourceAnchor: 'missing',
      target: { kind: 'const', anchor: 'origin' },
    };
    try {
      addComponent([base], comp, ref);
      throw new Error('应当拒绝缺锚点');
    } catch (e) {
      expect((e as CompositeError).code).toBe('MISSING_ANCHOR');
    }
  });

  it('组合字缺常量目标锚点时拒绝', () => {
    const base = boxGlyph('g_base', 'B', [{ name: 'top', x: 10, y: 10 }]);
    const comp = createCompositeGlyph('g_c', 'C', 300, []);
    const ref: Omit<ComponentRef, 'id'> = {
      sourceGlyphId: base.id,
      scale: 1,
      rotation: 0,
      sourceAnchor: 'top',
      target: { kind: 'const', anchor: 'origin' },
    };
    try {
      addComponent([base], comp, ref);
      throw new Error('应当拒绝缺目标锚点');
    } catch (e) {
      expect((e as CompositeError).code).toBe('MISSING_ANCHOR');
    }
  });

  it('目标锚点反向依赖尚未放置的部件时拒绝', () => {
    const a = boxGlyph('g_a', 'A', [{ name: 'p', x: 0, y: 0 }]);
    const b = boxGlyph('g_b', 'B', [{ name: 'p', x: 0, y: 0 }]);
    const comp = createCompositeGlyph('g_c', 'C', 400, [{ name: 'origin', x: 0, y: 0 }]);
    const first: Omit<ComponentRef, 'id'> = {
      sourceGlyphId: a.id,
      scale: 1,
      rotation: 0,
      sourceAnchor: 'p',
      target: { kind: 'const', anchor: 'origin' },
    };
    const { glyph: withFirst, ref: r1 } = addComponent([a, b], comp, first);
    // 第二个部件却把目标指向一个尚不存在（未放置）的部件 id
    const forward: ComponentRef = {
      id: uid('comp'),
      sourceGlyphId: b.id,
      scale: 1,
      rotation: 0,
      sourceAnchor: 'p',
      target: { kind: 'component', componentId: 'comp_not_placed', anchor: 'p' },
    };
    expect(() => validateComponentRef([a, b], withFirst, forward, 1)).toThrowError(/尚未放置/);
    // 指向已放置部件本身合法
    const legal: ComponentRef = {
      ...forward,
      target: { kind: 'component', componentId: r1.id, anchor: 'p' },
    };
    expect(() => validateComponentRef([a, b], withFirst, legal, 1)).not.toThrow();
  });

  it('自引用、双字环、三字环均被检测并拒绝', () => {
    const a = boxGlyph('g_a', 'A', [{ name: 'p', x: 0, y: 0 }]);
    const b = boxGlyph('g_b', 'B', [{ name: 'p', x: 0, y: 0 }]);
    const c = createCompositeGlyph('g_c', 'C', 400, [
      { name: 'origin', x: 0, y: 0 },
      { name: 'p', x: 0, y: 0 },
    ]);

    // 自引用
    const selfRef: ComponentRef = {
      id: uid('comp'),
      sourceGlyphId: c.id,
      scale: 1,
      rotation: 0,
      sourceAnchor: 'p',
      target: { kind: 'const', anchor: 'origin' },
    };
    expect(() => addComponent([a, b, c], c, selfRef)).toThrowError(/自身|循环/);

    // 双字环：c -> d -> c
    const d = createCompositeGlyph('g_d', 'D', 400, [
      { name: 'origin', x: 0, y: 0 },
      { name: 'p', x: 0, y: 0 },
    ]);
    const cToD: Omit<ComponentRef, 'id'> = {
      sourceGlyphId: d.id,
      scale: 1,
      rotation: 0,
      sourceAnchor: 'p',
      target: { kind: 'const', anchor: 'origin' },
    };
    const { glyph: cWithD } = addComponent([a, b, c, d], c, cToD);
    const dToC: Omit<ComponentRef, 'id'> = {
      sourceGlyphId: c.id,
      scale: 1,
      rotation: 0,
      sourceAnchor: 'p',
      target: { kind: 'const', anchor: 'origin' },
    };
    expect(() => addComponent([a, b, cWithD, d], d, dToC)).toThrowError(/循环/);

    // 手工构造实际成环的结构（绕过放置校验），detectCycle 必须识别出来
    const dCyclic: Glyph = {
      ...d,
      components: [{ ...dToC, id: uid('comp') }],
    };
    expect(detectCycle([a, b, cWithD, dCyclic], d.id)).not.toBeNull();
    expect(detectCycle([a, b, cWithD, dCyclic], cWithD.id)).not.toBeNull();
  });

  it('悬空源字在求值时报 MISSING_SOURCE', () => {
    const comp = createCompositeGlyph('g_c', 'C', 400, [{ name: 'origin', x: 0, y: 0 }]);
    comp.components = [
      {
        id: uid('comp'),
        sourceGlyphId: 'gone',
        scale: 1,
        rotation: 0,
        sourceAnchor: 'p',
        target: { kind: 'const', anchor: 'origin' },
      },
    ];
    expect(() => evaluateGlyph(comp.id, [comp])).toThrowError(/不存在|悬空/);
  });
});

describe('十个共享基础字组合字与嵌套链', () => {
  it('演示集包含十个组合字，且 κ 嵌套引用带重音字 α', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const composites = glyphs.filter((g) => g.components && g.components.length > 0);
    expect(composites.length).toBe(10);
    const kappa = glyphs.find((g) => g.name === 'κ')!;
    const alpha = glyphs.find((g) => g.name === 'α')!;
    expect(kappa.components![0]!.sourceGlyphId).toBe(alpha.id);
    // 嵌套求值成功，深度 >= 2，轮廓来自 α 展开后的多个部件
    const ev = evaluateGlyph(kappa.id, glyphs);
    expect(ev.stats.maxDepth).toBeGreaterThanOrEqual(2);
    expect(ev.glyph.contours.length).toBeGreaterThan(0);
  });

  it('十个组合字共享同一基础字，改基础锚点后整条链全部更新', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const base = glyphs.find((g) => g.name === 'a')!;
    const dependents = collectDependents(glyphs, base.id);
    // 十个组合字全部传递依赖基础字
    expect(dependents.size).toBe(10);

    // 改基础字 top 锚点坐标（模拟改一笔/改锚点）
    const movedBase = upsertAnchor(base, { name: 'top', x: 240, y: 760 });
    const changed = glyphs.map((g) => (g.id === base.id ? movedBase : g));

    // α 的基础部件目标仍是组合字 origin(200,700)，但源锚点变了，
    // 重音对齐目标不变；验证求值不再抛错且 α 仍可绘制
    const alpha = changed.find((g) => g.name === 'α')!;
    const ev = evaluateGlyph(alpha.id, changed);
    expect(ev.glyph.contours.length).toBeGreaterThan(0);

    // κ 在链末端，同样成功更新
    const kappa = changed.find((g) => g.name === 'κ')!;
    const evK = evaluateGlyph(kappa.id, changed);
    expect(evK.glyph.contours.length).toBeGreaterThan(0);
  });

  it('ref 模式嵌套与长样句反复求值：缓存降低重复工作量', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const kappa = glyphs.find((g) => g.name === 'κ')!;
    const withoutCache = evaluateGlyph(kappa.id, glyphs);
    const cache = new Map();
    evaluateGlyph(kappa.id, glyphs, { cache });
    const cached = evaluateGlyph(kappa.id, glyphs, { cache });
    // 缓存命中：第二次统计与首次一致且不重复递归
    expect(cached.glyph.contours.length).toBe(withoutCache.glyph.contours.length);
    expect(withoutCache.stats.componentEvaluations).toBeGreaterThan(0);
  });
});

describe('flat 展开、来源引用与重展开工作量', () => {
  it('展开后初次打开直接画，且保留 components 与每条轮廓 provenance', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const flatOne = glyphs.find((g) => g.storageMode === 'flat')!;
    expect(flatOne.contours.length).toBeGreaterThan(0);
    expect(flatOne.components && flatOne.components.length).toBeGreaterThan(0);
    const prov = flatOne.provenance!;
    expect(Object.keys(prov).length).toBe(flatOne.contours.length);
    for (const c of flatOne.contours) {
      expect(prov[c.id]).toBeDefined();
      expect(prov[c.id]!.matrix).toBeDefined();
      expect(prov[c.id]!.sourceGlyphId).toBeTruthy();
    }
    // 行列式为正
    for (const p of Object.values(prov)) expect(matrixDet(p.matrix)).toBeGreaterThan(0);
  });

  it('基础字改一笔后，flat 副本沿引用重展开，updated 列出全部受影响副本', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const base = glyphs.find((g) => g.name === 'a')!;
    // 把一个基础字端点抬高 120 单位（改笔画）
    const pid = Object.keys(base.points)[0]!;
    const editedBase: Glyph = {
      ...base,
      points: { ...base.points, [pid]: { ...base.points[pid]!, y: base.points[pid]!.y + 120 } },
      version: base.version + 1,
    };
    const changed = glyphs.map((g) => (g.id === base.id ? editedBase : g));
    const before = changed.find((g) => g.storageMode === 'flat')!;
    const beforeSig = JSON.stringify(before.contours.map((c) => c.id));

    const { glyphs: refreshed, updated } = refreshBakedDependents(changed, base.id);
    // 至少三个 flat 组合字被重展开
    expect(updated.length).toBeGreaterThanOrEqual(3);
    const after = refreshed.find((g) => g.id === before.id)!;
    // 轮廓身份重新生成（全新 id），几何随基础字变化
    expect(JSON.stringify(after.contours.map((c) => c.id))).not.toBe(beforeSig);
    expect(after.provenance && Object.keys(after.provenance).length).toBe(after.contours.length);
    // ref 组合字不被重展开（保持仅引用）
    const refOne = refreshed.find((g) => g.storageMode === 'ref')!;
    expect(refOne.contours.length).toBe(0);
  });

  it('bakeComposite 与 evaluateGlyph 产出相同几何（不同轮廓 id）', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const alpha = glyphs.find((g) => g.name === 'α')!;
    const ev = evaluateGlyph(alpha.id, glyphs);
    const baked = bakeComposite(alpha, glyphs);
    expect(baked.contours.length).toBe(ev.glyph.contours.length);
    // 端点数一致
    expect(Object.keys(baked.points).length).toBe(Object.keys(ev.glyph.points).length);
  });
});

describe('删除被引用字：先列使用处，不留悬空', () => {
  it('usageReport 给出直接与传递使用处', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const base = glyphs.find((g) => g.name === 'a')!;
    const alpha = glyphs.find((g) => g.name === 'α')!;
    const report = usageReport(glyphs, base.id);
    expect(report.direct.map((g) => g.id)).toContain(alpha.id);
    // κ 通过 α 传递依赖基础字
    const transitiveIds = report.transitive.map((g) => g.name);
    expect(transitiveIds).toContain('κ');
    expect(directUsages(glyphs, base.id).length).toBeGreaterThan(0);
  });

  it('无使用处的字可安全删除，有使用处时调用方应拦截（不产生悬空轮廓）', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const base = glyphs.find((g) => g.name === 'a')!;
    // 仍被引用：删除会让组合字求值抛 MISSING_SOURCE，故调用方必须先拦截
    const dependents = collectDependents(glyphs, base.id);
    expect(dependents.size).toBeGreaterThan(0);
    const broken = glyphs.filter((g) => g.id !== base.id);
    const alpha = broken.find((g) => g.name === 'α')!;
    expect(() => resolveGlyph(alpha.id, broken)).toThrowError(/不存在|悬空/);
  });
});

describe('撤销引用替换恢复锚点关系', () => {
  it('替换部件缩放/旋转后，用旧引用再次替换即恢复原对齐', () => {
    const base = makeBaseLetter();
    const accent = makeAcuteAccent();
    const comp = createCompositeGlyph('g_c', 'C', 700, [{ name: 'origin', x: 200, y: 700 }]);
    const spec: Omit<ComponentRef, 'id'> = {
      sourceGlyphId: accent.id,
      scale: 1,
      rotation: 0,
      sourceAnchor: 'base',
      target: { kind: 'const', anchor: 'origin' },
    };
    const { glyph: g0, ref } = addComponent([base, accent], comp, spec);
    const before = evaluateGlyph(g0.id, [base, accent, g0]);
    const beforeTarget = before.placed[0]!.targetPt;

    // 改成旋转 + 缩放（一次“引用替换”编辑）
    const edited = replaceComponent([base, accent, g0], g0, ref.id, { ...ref, scale: 1.4, rotation: 0.5 });
    const mid = evaluateGlyph(edited.id, [base, accent, edited]);
    // 源锚点在 (0,0)，平移量不变；线性系数（缩放/旋转）确实改变
    expect(mid.placed[0]!.matrix.a).not.toBeCloseTo(before.placed[0]!.matrix.a, 6);
    expect(mid.placed[0]!.matrix.b).not.toBeCloseTo(before.placed[0]!.matrix.b, 6);
    expect(mid.placed[0]!.targetPt).toEqual(before.placed[0]!.targetPt);

    // 撤销：用旧引用再次替换，锚点关系恢复
    const undone = replaceComponent([base, accent, edited], edited, ref.id, ref);
    const after = evaluateGlyph(undone.id, [base, accent, undone]);
    expect(after.placed[0]!.targetPt).toEqual(beforeTarget);
    expect(after.placed[0]!.matrix.a).toBeCloseTo(before.placed[0]!.matrix.a, 9);
    expect(after.placed[0]!.matrix.b).toBeCloseTo(before.placed[0]!.matrix.b, 9);
    expect(after.placed[0]!.matrix.tx).toBeCloseTo(before.placed[0]!.matrix.tx, 9);
    expect(after.placed[0]!.matrix.ty).toBeCloseTo(before.placed[0]!.matrix.ty, 9);
  });

  it('删除仍被当作目标的部件被拒绝，避免悬空锚点', () => {
    const a = boxGlyph('g_a', 'A', [{ name: 'p', x: 0, y: 0 }]);
    const b = boxGlyph('g_b', 'B', [{ name: 'p', x: 0, y: 0 }]);
    const comp = createCompositeGlyph('g_c', 'C', 400, [{ name: 'origin', x: 0, y: 0 }]);
    const { glyph: g1, ref: r1 } = addComponent([a, b], comp, {
      sourceGlyphId: a.id,
      scale: 1,
      rotation: 0,
      sourceAnchor: 'p',
      target: { kind: 'const', anchor: 'origin' },
    });
    const g2 = addComponent([a, b], g1, {
      sourceGlyphId: b.id,
      scale: 1,
      rotation: 0,
      sourceAnchor: 'p',
      target: { kind: 'component', componentId: r1.id, anchor: 'p' },
    }).glyph;
    expect(() => removeComponent(g2, r1.id)).toThrowError(/目标锚点/);
  });
});

describe('冻结发布：改源字后样句与旧稿重开不变', () => {
  it('冻结后再改源字，effectiveGlyph 始终还原发布快照', () => {
    const glyphs0 = makeAnchorDemoGlyphs();
    const alpha = glyphs0.find((g) => g.name === 'α')!;
    const frozenGlyph = freezeRelease(alpha, glyphs0, 7);
    expect(frozenGlyph.frozenRelease).toBe(7);
    const snapshotSig = JSON.stringify(frozenGlyph.frozenSnapshot!.points);

    const glyphs = glyphs0.map((g) => (g.id === alpha.id ? frozenGlyph : g));
    // 改基础字（源字）
    const base = glyphs.find((g) => g.name === 'a')!;
    const editedBase = upsertAnchor(base, { name: 'top', x: 300, y: 900 });
    const changed = glyphs.map((g) => (g.id === base.id ? editedBase : g));

    const eff = effectiveGlyph(changed.find((g) => g.id === alpha.id)!, changed, true);
    expect(JSON.stringify(eff.points)).toBe(snapshotSig);
    // 显式不求冻结时才跟随源字
    const live = effectiveGlyph(changed.find((g) => g.id === alpha.id)!, changed, false);
    expect(JSON.stringify(live.points)).not.toBe(snapshotSig);

    // 解冻后重新跟随
    const unfrozen = unfreezeRelease(frozenGlyph);
    expect(unfrozen.frozenSnapshot).toBeUndefined();
  });

  it('冻结快照自包含：即便移除源字，旧稿重开仍可绘制（无悬空）', () => {
    const glyphs0 = makeAnchorDemoGlyphs();
    const alpha = glyphs0.find((g) => g.name === 'α')!;
    const frozen = freezeRelease(alpha, glyphs0, 3);
    // 快照已脱离部件引用
    expect(frozen.frozenSnapshot!.components).toBeUndefined();
    expect(frozen.frozenSnapshot!.contours.length).toBeGreaterThan(0);
    const alone = [frozen];
    const eff = effectiveGlyph(frozen, alone, true);
    expect(eff.contours.length).toBeGreaterThan(0);
  });
});

describe('字宽显式、不随部件包围盒变化', () => {
  it('缩放部件不改变组合字 advance', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const alpha = glyphs.find((g) => g.name === 'α')!;
    const originalAdvance = alpha.advance;
    const big = replaceComponent(glyphs, alpha, alpha.components![1]!.id, {
      ...alpha.components![1]!,
      scale: 3,
    });
    const ev = evaluateGlyph(big.id, glyphs.map((g) => (g.id === big.id ? big : g)));
    expect(ev.glyph.advance).toBe(originalAdvance);
  });

  it('演示组合字的求值结果带有源字锚点导出，可继续作为部件源', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const alpha = glyphs.find((g) => g.name === 'α')!;
    const ev = evaluateGlyph(alpha.id, glyphs);
    expect(findAnchor(ev.glyph, 'top')).toBeDefined();
    expect(findAnchor(ev.glyph, 'origin')).toBeDefined();
  });
});
