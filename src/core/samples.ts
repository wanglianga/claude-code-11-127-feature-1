/**
 * samples.ts —— 自带几何字样。
 *
 * 设计空间：1000 单位字身，y 向上，基线 y=0。
 * 圆/弧用 4 段二次贝塞尔近似，控制系数 q = √2 − 0.5 ≈ 0.9142，
 * 使每段中点精确落在圆弧上。
 * 环形字样：外框逆时针（CCW，正面积），内框顺时针（CW，负面积），
 * 非零绕数填充后内框自然形成孔洞；反转内框则孔洞填实。
 */

import type { Anchor, ComponentRef, Contour, Glyph, Pt, QuadSeg } from './geometry';
import { mid } from './geometry';
import { seededId } from './ids';
import { bakeComposite } from './composite';

export const UPM = 1000;
const Q = Math.SQRT2 - 0.5; // 二次贝塞尔圆弧控制系数

interface LoopSpec {
  /** 轮廓起点（on-curve） */
  start: Pt;
  /** 按顺序的段：控制点 + 终点 */
  segs: { c: Pt; b: Pt }[];
  /** 期望绕向，仅用于构造后自检注释 */
  orientation: 'ccw' | 'cw';
}

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return seededId(prefix, idCounter);
}

/** 由环规格构造字形（点表去重、相邻段共用点 id），可带命名锚点 */
function buildGlyph(name: string, loops: LoopSpec[], advance: number, anchors: Anchor[] = []): Glyph {
  const points: Record<string, Pt> = {};
  const contours: Contour[] = [];

  for (const loop of loops) {
    const startId = nextId('pt');
    points[startId] = loop.start;
    const segments: QuadSeg[] = [];
    let prevId = startId;
    loop.segs.forEach((s, i) => {
      const isLast = i === loop.segs.length - 1;
      const endId = isLast ? startId : nextId('pt');
      if (!isLast) points[endId] = s.b;
      const chordMid = mid(points[prevId]!, points[endId]!);
      const isLine = Math.hypot(s.c.x - chordMid.x, s.c.y - chordMid.y) < 1e-9;
      segments.push({
        id: nextId('seg'),
        aId: prevId,
        bId: endId,
        c: isLine ? chordMid : s.c,
        kind: isLine ? 'line' : 'curve',
      });
      prevId = endId;
    });
    contours.push({ id: nextId('ct'), startId, segments });
  }

  return {
    id: nextId('g'),
    name,
    points,
    contours,
    advance,
    version: 1,
    anchors: anchors.map((a) => ({ ...a })),
  };
}

/** 圆环（环形字样）：外 CCW + 内 CW，默认中心 (500,520) */
export function makeRing(name = 'O', rOuter = 380, rInner = 205, advance = 900): Glyph {
  const cx = 500;
  const cy = 520;
  const outer: LoopSpec = {
    orientation: 'ccw',
    start: { x: cx + rOuter, y: cy },
    segs: [
      { c: { x: cx + Q * rOuter, y: cy + Q * rOuter }, b: { x: cx, y: cy + rOuter } },
      { c: { x: cx - Q * rOuter, y: cy + Q * rOuter }, b: { x: cx - rOuter, y: cy } },
      { c: { x: cx - Q * rOuter, y: cy - Q * rOuter }, b: { x: cx, y: cy - rOuter } },
      { c: { x: cx + Q * rOuter, y: cy - Q * rOuter }, b: { x: cx + rOuter, y: cy } },
    ],
  };
  const ri = rInner;
  const inner: LoopSpec = {
    orientation: 'cw',
    start: { x: cx + ri, y: cy },
    segs: [
      { c: { x: cx + Q * ri, y: cy - Q * ri }, b: { x: cx, y: cy - ri } },
      { c: { x: cx - Q * ri, y: cy - Q * ri }, b: { x: cx - ri, y: cy } },
      { c: { x: cx - Q * ri, y: cy + Q * ri }, b: { x: cx, y: cy + ri } },
      { c: { x: cx + Q * ri, y: cy + Q * ri }, b: { x: cx + ri, y: cy } },
    ],
  };
  return buildGlyph(name, [outer, inner], advance);
}

/** 实心方框（单 CCW 直线环） */
export function makeSquare(name = '■', half = 360, advance = 880): Glyph {
  const cx = 500;
  const cy = 500;
  const x0 = cx - half;
  const x1 = cx + half;
  const y0 = cy - half;
  const y1 = cy + half;
  const loop: LoopSpec = {
    orientation: 'ccw',
    start: { x: x0, y: y0 },
    segs: [
      { c: mid({ x: x0, y: y0 }, { x: x0, y: y1 }), b: { x: x0, y: y1 } },
      { c: mid({ x: x0, y: y1 }, { x: x1, y: y1 }), b: { x: x1, y: y1 } },
      { c: mid({ x: x1, y: y1 }, { x: x1, y: y0 }), b: { x: x1, y: y0 } },
      { c: mid({ x: x1, y: y0 }, { x: x0, y: y0 }), b: { x: x0, y: y0 } },
    ],
  };
  return buildGlyph(name, [loop], advance);
}

/**
 * 曲线菱形（4 个轴向端点 + 外凸二次弧，单 CCW 环）。
 * 用于“控制点拉出端点包围盒，真实曲线极值决定边界”的检验：
 * 控制点沿对角线外推到系数 k>1，超出四个尖点构成的端点包围盒，
 * 真实曲线的内部极值因此比任何端点都更靠外。
 */
export function makeCurvedDiamond(name = '◇', r = 360, k = 1.15, advance = 900): Glyph {
  const cx = 500;
  const cy = 500;
  const east = { x: cx + r, y: cy };
  const north = { x: cx, y: cy + r };
  const west = { x: cx - r, y: cy };
  const south = { x: cx, y: cy - r };
  const e = k * r;
  // 每段控制点沿该象限对角线外推到端点包围盒之外
  const loop: LoopSpec = {
    orientation: 'ccw',
    start: east,
    segs: [
      { c: { x: cx + e, y: cy + e }, b: north },
      { c: { x: cx - e, y: cy + e }, b: west },
      { c: { x: cx - e, y: cy - e }, b: south },
      { c: { x: cx + e, y: cy - e }, b: east },
    ],
  };
  return buildGlyph(name, [loop], advance);
}

/** 双环相叠字样：两个部分重叠的 CCW 圆，检验重叠区域非零绕数仍填充 */
export function makeOverlap(name = '8', advance = 980): Glyph {
  const left = makeCircleLoop(380, 560, 240);
  const right = makeCircleLoop(640, 460, 240);
  return buildGlyph(name, [left, right], advance);
}

function makeCircleLoop(cx: number, cy: number, r: number): LoopSpec {
  return {
    orientation: 'ccw',
    start: { x: cx + r, y: cy },
    segs: [
      { c: { x: cx + Q * r, y: cy + Q * r }, b: { x: cx, y: cy + r } },
      { c: { x: cx - Q * r, y: cy + Q * r }, b: { x: cx - r, y: cy } },
      { c: { x: cx - Q * r, y: cy - Q * r }, b: { x: cx, y: cy - r } },
      { c: { x: cx + Q * r, y: cy - Q * r }, b: { x: cx + r, y: cy } },
    ],
  };
}

/** 内置字样工程的初始字形集 */
export function builtinGlyphs(): Glyph[] {
  return [makeRing(), makeSquare(), makeCurvedDiamond(), makeOverlap(), ...makeAnchorDemoGlyphs()];
}

/* ================================================================== *
 * 锚点 + 引用部件演示集
 *
 * 基础字母带命名锚点 top=(200,700)；每个重音部件带底锚 base=(0,0)。
 * 组合字把部件自身锚点对齐到自身常量锚点 origin=(200,700)：
 *   - 未旋转、scale=1 时重音平移量恰为 (200,700)（题面给定结论）；
 *   - 旋转后先线性映射再解平移，底锚仍与 origin 重合。
 * 十个组合字共享同一基础字母，最后一个嵌套引用“带重音组合字”。
 * ================================================================== */

/** 基础字母：单闭合轮廓（竖杆直环 + 命名锚点），top 锚点固定 (200,700) */
export function makeBaseLetter(): Glyph {
  const stem: LoopSpec = {
    orientation: 'ccw',
    start: { x: 120, y: 0 },
    segs: [
      { c: mid({ x: 120, y: 0 }, { x: 120, y: 700 }), b: { x: 120, y: 700 } },
      { c: mid({ x: 120, y: 700 }, { x: 200, y: 700 }), b: { x: 200, y: 700 } },
      { c: mid({ x: 200, y: 700 }, { x: 200, y: 0 }), b: { x: 200, y: 0 } },
      { c: mid({ x: 200, y: 0 }, { x: 120, y: 0 }), b: { x: 120, y: 0 } },
    ],
  };
  return buildGlyph(
    'a',
    [stem],
    700,
    [
      { name: 'top', x: 200, y: 700 },
      { name: 'base', x: 160, y: 0 },
      { name: 'center', x: 160, y: 350 },
    ],
  );
}

/** 尖重音（斜杆），底锚 base=(0,0) */
export function makeAcuteAccent(): Glyph {
  const loop: LoopSpec = {
    orientation: 'ccw',
    start: { x: -70, y: -30 },
    segs: [
      { c: mid({ x: -70, y: -30 }, { x: -25, y: -30 }), b: { x: -25, y: -30 } },
      { c: mid({ x: -25, y: -30 }, { x: 65, y: 130 }), b: { x: 65, y: 130 } },
      { c: mid({ x: 65, y: 130 }, { x: 20, y: 130 }), b: { x: 20, y: 130 } },
      { c: mid({ x: 20, y: 130 }, { x: -70, y: -30 }), b: { x: -70, y: -30 } },
    ],
  };
  return buildGlyph('´', [loop], 400, [{ name: 'base', x: 0, y: 0 }]);
}

/** 钝重音（反向斜杆），底锚 base=(0,0) */
export function makeGraveAccent(): Glyph {
  const loop: LoopSpec = {
    orientation: 'ccw',
    start: { x: 25, y: -30 },
    segs: [
      { c: mid({ x: 25, y: -30 }, { x: 70, y: -30 }), b: { x: 70, y: -30 } },
      { c: mid({ x: 70, y: -30 }, { x: -20, y: 130 }), b: { x: -20, y: 130 } },
      { c: mid({ x: -20, y: 130 }, { x: -65, y: 130 }), b: { x: -65, y: 130 } },
      { c: mid({ x: -65, y: 130 }, { x: 25, y: -30 }), b: { x: 25, y: -30 } },
    ],
  };
  return buildGlyph('`', [loop], 400, [{ name: 'base', x: 0, y: 0 }]);
}

/** 折重音（三角），底锚 base=(0,0) */
export function makeCircumflex(): Glyph {
  const loop: LoopSpec = {
    orientation: 'ccw',
    start: { x: -90, y: 0 },
    segs: [
      { c: mid({ x: -90, y: 0 }, { x: 0, y: 140 }), b: { x: 0, y: 140 } },
      { c: mid({ x: 0, y: 140 }, { x: 90, y: 0 }), b: { x: 90, y: 0 } },
      { c: mid({ x: 90, y: 0 }, { x: 45, y: 0 }), b: { x: 45, y: 0 } },
      { c: mid({ x: 45, y: 0 }, { x: 0, y: 70 }), b: { x: 0, y: 70 } },
      { c: mid({ x: 0, y: 70 }, { x: -45, y: 0 }), b: { x: -45, y: 0 } },
      { c: mid({ x: -45, y: 0 }, { x: -90, y: 0 }), b: { x: -90, y: 0 } },
    ],
  };
  return buildGlyph('ˆ', [loop], 400, [{ name: 'base', x: 0, y: 0 }]);
}

/** 分音符（两个小方块），底锚 base=(0,0) */
export function makeDieresis(): Glyph {
  const sq = (cx: number): LoopSpec => ({
    orientation: 'ccw',
    start: { x: cx - 28, y: 60 },
    segs: [
      { c: mid({ x: cx - 28, y: 60 }, { x: cx - 28, y: 120 }), b: { x: cx - 28, y: 120 } },
      { c: mid({ x: cx - 28, y: 120 }, { x: cx + 28, y: 120 }), b: { x: cx + 28, y: 120 } },
      { c: mid({ x: cx + 28, y: 120 }, { x: cx + 28, y: 60 }), b: { x: cx + 28, y: 60 } },
      { c: mid({ x: cx + 28, y: 60 }, { x: cx - 28, y: 60 }), b: { x: cx - 28, y: 60 } },
    ],
  });
  return buildGlyph('¨', [sq(-55), sq(55)], 400, [{ name: 'base', x: 0, y: 0 }]);
}

/** 波浪重音（二次曲线带），底锚 base=(0,0) */
export function makeTilde(): Glyph {
  const loop: LoopSpec = {
    orientation: 'ccw',
    start: { x: -90, y: 20 },
    segs: [
      { c: { x: -30, y: 110 }, b: { x: 0, y: 70 } },
      { c: { x: 30, y: 30 }, b: { x: 90, y: 90 } },
      { c: mid({ x: 90, y: 90 }, { x: 90, y: 50 }), b: { x: 90, y: 50 } },
      { c: { x: 30, y: -10 }, b: { x: 0, y: 30 } },
      { c: { x: -30, y: 70 }, b: { x: -90, y: -20 } },
      { c: mid({ x: -90, y: -20 }, { x: -90, y: 20 }), b: { x: -90, y: 20 } },
    ],
  };
  return buildGlyph('~', [loop], 400, [{ name: 'base', x: 0, y: 0 }]);
}

/**
 * 组装锚点演示集：1 个基础字母 + 5 个重音部件 + 10 个共享基础字母的组合字。
 * 组合字 α..ι 为“基础字母 + 重音”，κ 嵌套引用带重音组合字 α。
 * 部分组合字用 flat（展开保存，带来源），其余用 ref（仅引用，使用时求值）。
 */
export function makeAnchorDemoGlyphs(): Glyph[] {
  const base = makeBaseLetter();
  const accents = [makeAcuteAccent(), makeGraveAccent(), makeCircumflex(), makeDieresis(), makeTilde()];
  const byId = new Map<string, Glyph>();
  byId.set(base.id, base);
  accents.forEach((a) => byId.set(a.id, a));

  const names = ['α', 'β', 'γ', 'δ', 'ε', 'ζ', 'η', 'θ', 'ι', 'κ'];
  // 每个组合字的重音变换（全部正比例、无反射）
  const variants: { scale: number; rotation: number }[] = [
    { scale: 1, rotation: 0 },
    { scale: 0.8, rotation: 0.25 },
    { scale: 1.1, rotation: -0.35 },
    { scale: 0.9, rotation: Math.PI / 7 },
    { scale: 1.2, rotation: 0.15 },
    { scale: 0.7, rotation: -0.6 },
    { scale: 1, rotation: Math.PI / 5 },
    { scale: 0.95, rotation: -0.2 },
    { scale: 1.05, rotation: 0.45 },
    { scale: 0.85, rotation: 0.1 },
  ];

  const composites: Glyph[] = [];
  names.forEach((name, i) => {
    const isNested = name === 'κ';
    const accent = accents[i % accents.length]!;
    const v = variants[i]!;
    const anchors: Anchor[] = [{ name: 'origin', x: 200, y: 700 }];
    const components: ComponentRef[] = [];

    if (!isNested) {
      // 基础字母：top(200,700) -> origin(200,700)，单位变换，平移为 0
      components.push({
        id: seededId('comp', idCounter + 1),
        sourceGlyphId: base.id,
        scale: 1,
        rotation: 0,
        sourceAnchor: 'top',
        target: { kind: 'const', anchor: 'origin' },
      });
      // 重音：base(0,0) -> origin(200,700)，未旋转时平移恰为 (200,700)
      components.push({
        id: seededId('comp', idCounter + 1),
        sourceGlyphId: accent.id,
        scale: v.scale,
        rotation: v.rotation,
        sourceAnchor: 'base',
        target: { kind: 'const', anchor: 'origin' },
      });
    }

    const g: Glyph = {
      id: nextId('g'),
      name,
      points: {},
      contours: [],
      advance: 700,
      version: 1,
      anchors,
      components,
      storageMode: 'ref',
    };
    composites.push(g);
    byId.set(g.id, g);
  });

  // 嵌套组合字 κ：引用带重音组合字 α（组合字可指向已有组合字），再加一个重音
  const alpha = composites[0]!;
  const kappa = composites[composites.length - 1]!;
  kappa.components = [
    {
      id: seededId('comp', idCounter + 1),
      sourceGlyphId: alpha.id,
      scale: 1,
      rotation: 0,
      // α 导出基础字母的 top 锚点（单位变换后仍在 (200,700)）
      sourceAnchor: 'top',
      target: { kind: 'const', anchor: 'origin' },
    },
    {
      id: seededId('comp', idCounter + 1),
      sourceGlyphId: accents[1]!.id,
      scale: 0.8,
      rotation: -0.25,
      sourceAnchor: 'base',
      target: { kind: 'const', anchor: 'origin' },
    },
  ];

  const all = [base, ...accents, ...composites];

  // 一部分组合字改用 flat 展开保存（保留引用 + provenance），演示两种存储并存
  const flatIndexes = new Set([2, 5, 8]);
  return all.map((g) => {
    const idx = composites.indexOf(g);
    return idx >= 0 && flatIndexes.has(idx) ? bakeComposite(g, all) : g;
  });
}
