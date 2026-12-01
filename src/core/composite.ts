/**
 * composite.ts —— 命名锚点、引用部件与组合字求值引擎。
 *
 * 部件 = 另一个字形（普通轮廓字或已有组合字）经“正比例缩放 → 旋转 → 平移”
 * 得到的实例。对齐流程（严格按题面）：
 *   1) 先应用缩放与旋转（线性部分，行列式 = scale² > 0）；
 *   2) 再解平移量，使部件自身锚点与组合字目标锚点重合：
 *        tx = target.x − (Mlr · sourceAnchor).x
 *        ty = target.y − (Mlr · sourceAnchor).y
 *   3) 最终仿射行列式必须为正，拒绝任何会反射、反转孔洞绕数的变换。
 *
 * 目标锚点只能来自：
 *   - 组合字自身的常量锚点（target.kind='const'）；
 *   - 已放置部件导出的锚点（target.kind='component'，只许引用更早的部件）。
 * 反向依赖尚未放置的部件、缺锚点、零/负缩放、循环引用一律明确拒绝。
 *
 * 字宽 advance 由组合字显式给定，求值/展开都不随部件包围盒改动。
 */

import type {
  AffineMatrix,
  Anchor,
  ComponentRef,
  Contour,
  Glyph,
  Provenance,
  Pt,
  QuadSeg,
} from './geometry';
import {
  applyMatrix,
  composeMatrix,
  findAnchor,
  identityMatrix,
  matrixDet,
  mid,
  scaleRotateMatrix,
} from './geometry';
import { uid } from './ids';

export type CompositeErrorCode =
  | 'MISSING_SOURCE'
  | 'MISSING_ANCHOR'
  | 'INVALID_SCALE'
  | 'FORWARD_REF'
  | 'CYCLE'
  | 'BAD_DETERMINANT';

export class CompositeError extends Error {
  code: CompositeErrorCode;
  constructor(code: CompositeErrorCode, message: string) {
    super(message);
    this.name = 'CompositeError';
    this.code = code;
  }
}

export interface PlacedComponent {
  ref: ComponentRef;
  /** 解出的完整仿射矩阵（含平移），行列式为正 */
  matrix: AffineMatrix;
  /** 实际对齐到的目标点（组合字坐标系） */
  targetPt: Pt;
  /** 该部件导出的锚点：源字锚点经 matrix 变换后的坐标 */
  exportedAnchors: Anchor[];
  /** 求值后的源字形（可能本身也是组合字，已递归展开为轮廓） */
  source: Glyph;
  /** 该部件在组合字求值结果中贡献的轮廓 id（画布按部件高亮用） */
  contourIds: string[];
}

export interface EvaluationStats {
  /** 参与求值的部件实例数（嵌套与重复引用累计，体现反复求值工作量） */
  componentEvaluations: number;
  /** 递归经过的不同源字形数（含普通字与组合字） */
  sourceLookups: number;
  /** 求值产出的轮廓总数 */
  contoursOut: number;
  /** 求值产出的端点数 */
  pointsOut: number;
  /** 嵌套深度（普通字为 0，直接引用为 1） */
  maxDepth: number;
}

export interface EvaluationResult {
  /** 展开为普通轮廓后的字形（advance 取组合字显式字宽） */
  glyph: Glyph;
  /** 按放置顺序的部件求解结果 */
  placed: PlacedComponent[];
  stats: EvaluationStats;
}

export function isComposite(g: Glyph | undefined | null): boolean {
  return !!g && Array.isArray(g.components) && g.components.length > 0;
}

/** 单个部件的线性+平移矩阵求解（不含目标解析，便于单测锚点平移结论） */
export function solveMatrix(
  ref: Pick<ComponentRef, 'scale' | 'rotation' | 'sourceAnchor'>,
  sourceAnchorPt: Pt,
  targetPt: Pt,
): AffineMatrix {
  if (!Number.isFinite(ref.scale) || ref.scale <= 0) {
    throw new CompositeError(
      'INVALID_SCALE',
      `缩放必须为正比例且 > 0（收到 ${ref.scale}）；零/负缩放会塌缩或反射、反转孔洞绕数`,
    );
  }
  const linear = scaleRotateMatrix(ref.scale, ref.rotation);
  const rotated = applyMatrix(linear, sourceAnchorPt);
  const m: AffineMatrix = { ...linear, tx: targetPt.x - rotated.x, ty: targetPt.y - rotated.y };
  if (!(matrixDet(m) > 0)) {
    throw new CompositeError('BAD_DETERMINANT', `部件变换行列式非正（${matrixDet(m)}），拒绝反射变换`);
  }
  return m;
}

/** 循环检测：从 startId 沿部件引用做 DFS，若能回到自身则返回成环路径 */
export function detectCycle(glyphs: Glyph[], startId: string): string[] | null {
  const byId = new Map(glyphs.map((g) => [g.id, g]));
  const stack: string[] = [];
  const onStack = new Set<string>();

  const dfs = (id: string): string[] | null => {
    const g = byId.get(id);
    if (!g || !isComposite(g)) return null;
    stack.push(id);
    onStack.add(id);
    for (const ref of g.components ?? []) {
      if (onStack.has(ref.sourceGlyphId)) {
        return [...stack, ref.sourceGlyphId];
      }
      const found = dfs(ref.sourceGlyphId);
      if (found) return found;
    }
    onStack.delete(id);
    stack.pop();
    return null;
  };

  return dfs(startId);
}

/** 断言把 newRef 加入 glyph 后不会成环（含自引用） */
export function assertNoCycle(glyphs: Glyph[], glyph: Glyph, newRef: ComponentRef): void {
  if (newRef.sourceGlyphId === glyph.id) {
    throw new CompositeError('CYCLE', `部件不能引用组合字自身（${glyph.name}），自引用即成环`);
  }
  const probe: Glyph = { ...glyph, components: [...(glyph.components ?? []), newRef] };
  const cycle = detectCycle([...glyphs.filter((x) => x.id !== glyph.id), probe], glyph.id);
  if (cycle) {
    const byId = new Map(glyphs.map((g) => [g.id, g.name]));
    const path = cycle.map((id) => (id === glyph.id ? glyph.name : byId.get(id) ?? id)).join(' → ');
    throw new CompositeError('CYCLE', `检测到循环引用：${path}`);
  }
}

/** 解析目标锚点坐标；常量锚点或已放置部件的导出锚点，前向依赖在此拒绝 */
function resolveTargetPt(glyph: Glyph, ref: ComponentRef, placed: PlacedComponent[]): Pt {
  const target = ref.target;
  if (target.kind === 'const') {
    const anchor = findAnchor(glyph, target.anchor);
    if (!anchor) {
      throw new CompositeError(
        'MISSING_ANCHOR',
        `组合字 ${glyph.name} 缺少常量目标锚点“${target.anchor}”`,
      );
    }
    return { x: anchor.x, y: anchor.y };
  }

  // 部件锚点：只能引用数组中更早（已放置）的部件
  const earlier = placed.find((p) => p.ref.id === target.componentId);
  if (!earlier) {
    throw new CompositeError(
      'FORWARD_REF',
      `部件 ${ref.id} 依赖尚未放置的部件 ${target.componentId}，目标锚点禁止反向依赖`,
    );
  }
  const anchor = earlier.exportedAnchors.find((a) => a.name === target.anchor);
  if (!anchor) {
    throw new CompositeError(
      'MISSING_ANCHOR',
      `已放置部件 ${earlier.ref.id} 的源字没有可导出的锚点“${target.anchor}”`,
    );
  }
  return { x: anchor.x, y: anchor.y };
}

/** 把源字形轮廓整体仿射变换为一份新轮廓（全新 id，line 段中点重算） */
function transformContours(source: Glyph, m: AffineMatrix): { points: Record<string, Pt>; contours: Contour[] } {
  const points: Record<string, Pt> = {};
  const idMap = new Map<string, string>();
  const pointId = (old: string): string => {
    let nid = idMap.get(old);
    if (!nid) {
      nid = uid('pt');
      idMap.set(old, nid);
      points[nid] = applyMatrix(m, source.points[old]!);
    }
    return nid;
  };

  const contours: Contour[] = source.contours.map((contour) => {
    const segments: QuadSeg[] = contour.segments.map((seg) => {
      const aId = pointId(seg.aId);
      const bId = pointId(seg.bId);
      const cTransformed = applyMatrix(m, seg.c);
      const c = seg.kind === 'line' ? mid(points[aId]!, points[bId]!) : cTransformed;
      return { id: uid('seg'), aId, bId, c, kind: seg.kind };
    });
    return { id: uid('ct'), startId: pointId(contour.startId), segments };
  });

  return { points, contours };
}

export interface EvaluateOptions {
  /** 求值缓存（跨字形共享，长样句避免重复递归）；不传则每次新建 */
  cache?: Map<string, EvaluationResult>;
  /** 是否使用冻结快照（发布稿重开时为 true） */
  useFrozen?: boolean;
  /** 内部递归深度保护 */
  _depth?: number;
}

/**
 * 递归求值一个字形。
 * 普通字直接返回自身；组合字按部件顺序求解矩阵并把源轮廓变换进来。
 * 字宽始终取组合字显式 advance，不随部件包围盒变化。
 */
export function evaluateGlyph(id: string, glyphs: Glyph[], opts: EvaluateOptions = {}): EvaluationResult {
  const depth = opts._depth ?? 0;
  const cache = opts.cache ?? new Map<string, EvaluationResult>();
  const cached = cache.get(id);
  if (cached) return cached;

  const glyph = glyphs.find((g) => g.id === id);
  if (!glyph) {
    throw new CompositeError('MISSING_SOURCE', `引用了不存在的字形 id=${id}`);
  }

  // 已冻结：旧稿重开始终还原发布时的快照
  if (opts.useFrozen && glyph.frozenSnapshot) {
    const snap = glyph.frozenSnapshot;
    const result: EvaluationResult = {
      glyph: snap,
      placed: [],
      stats: { componentEvaluations: 0, sourceLookups: 1, contoursOut: snap.contours.length, pointsOut: Object.keys(snap.points).length, maxDepth: 0 },
    };
    cache.set(id, result);
    return result;
  }

  if (!isComposite(glyph)) {
    const result: EvaluationResult = {
      glyph,
      placed: [],
      stats: {
        componentEvaluations: 0,
        sourceLookups: 1,
        contoursOut: glyph.contours.length,
        pointsOut: Object.keys(glyph.points).length,
        maxDepth: depth,
      },
    };
    cache.set(id, result);
    return result;
  }

  const placed: PlacedComponent[] = [];
  let points: Record<string, Pt> = {};
  let contours: Contour[] = [];
  let componentEvaluations = 0;
  let sourceLookups = 1;
  let maxDepth = depth;

  glyph.components!.forEach((ref) => {
    const source = glyphs.find((g) => g.id === ref.sourceGlyphId);
    if (!source) {
      throw new CompositeError('MISSING_SOURCE', `部件 ${ref.id} 引用的源字形 ${ref.sourceGlyphId} 已不存在（悬空引用）`);
    }

    // 先递归求值源（源本身可能是组合字），再在求值结果上解析锚点：
    // 组合字源的命名锚点是“自身常量锚点 + 部件导出锚点”合并而来。
    const sub = evaluateGlyph(source.id, glyphs, { cache, useFrozen: opts.useFrozen, _depth: depth + 1 });
    const sourceAnchor = findAnchor(sub.glyph, ref.sourceAnchor);
    if (!sourceAnchor) {
      throw new CompositeError(
        'MISSING_ANCHOR',
        `源字 ${source.name} 缺少部件自身锚点“${ref.sourceAnchor}”，无法对齐（拒绝缺锚点引用）`,
      );
    }

    const targetPt = resolveTargetPt(glyph, ref, placed);
    const matrix = solveMatrix(ref, { x: sourceAnchor.x, y: sourceAnchor.y }, targetPt);

    const transformed = transformContours(sub.glyph, matrix);
    points = { ...points, ...transformed.points };
    contours = [...contours, ...transformed.contours];

    const exportedAnchors: Anchor[] = (sub.glyph.anchors ?? []).map((a) => ({
      name: a.name,
      ...applyMatrix(matrix, { x: a.x, y: a.y }),
    }));

    placed.push({
      ref,
      matrix,
      targetPt,
      exportedAnchors,
      source: sub.glyph,
      contourIds: transformed.contours.map((c) => c.id),
    });
    componentEvaluations += 1 + sub.stats.componentEvaluations;
    sourceLookups += sub.stats.sourceLookups;
    maxDepth = Math.max(maxDepth, depth + 1, sub.stats.maxDepth);
  });

  // 求值后组合字可被更上层组合字引用：自身常量锚点优先，再并入各部件
  // 导出的锚点（重名跳过），这样嵌套组合字能沿链解析 sourceAnchor。
  const mergedAnchors: Anchor[] = (glyph.anchors ?? []).map((a) => ({ ...a }));
  const anchorNames = new Set(mergedAnchors.map((a) => a.name));
  for (const p of placed) {
    for (const a of p.exportedAnchors) {
      if (!anchorNames.has(a.name)) {
        anchorNames.add(a.name);
        mergedAnchors.push({ ...a });
      }
    }
  }

  const out: Glyph = {
    ...glyph,
    // 组合字自身常量锚点 + 部件导出锚点；轮廓来自部件
    anchors: mergedAnchors,
    points,
    contours,
    advance: glyph.advance,
    components: glyph.components,
    provenance: undefined,
  };

  const result: EvaluationResult = {
    glyph: out,
    placed,
    stats: {
      componentEvaluations,
      sourceLookups,
      contoursOut: contours.length,
      pointsOut: Object.keys(points).length,
      maxDepth,
    },
  };
  cache.set(id, result);
  return result;
}

/** 便捷：只求值出可绘制字形 */
export function resolveGlyph(id: string, glyphs: Glyph[], opts: EvaluateOptions = {}): Glyph {
  return evaluateGlyph(id, glyphs, opts).glyph;
}

/**
 * 展开（烘焙）组合字：把求值后的轮廓固化进字形，storageMode='flat'，
 * 同时保留 components 引用与每条轮廓的 provenance（来源 + 矩阵），
 * 使基础字改动后仍可沿引用重新展开更新全部副本。
 */
export function bakeComposite(glyph: Glyph, glyphs: Glyph[]): Glyph {
  if (!isComposite(glyph)) return structuredClone(glyph);
  const ev = evaluateGlyph(glyph.id, glyphs);
  const points: Record<string, Pt> = {};
  const contours: Contour[] = [];
  const provenance: Record<string, Provenance> = {};

  for (const placed of ev.placed) {
    const { points: p2, contours: c2 } = transformContours(placed.source, placed.matrix);
    Object.assign(points, p2);
    for (const contour of c2) {
      contours.push(contour);
      provenance[contour.id] = {
        componentId: placed.ref.id,
        sourceGlyphId: placed.ref.sourceGlyphId,
        sourceVersion: placed.source.version,
        matrix: placed.matrix,
      };
    }
  }

  return {
    ...structuredClone(glyph),
    points,
    contours,
    storageMode: 'flat',
    provenance,
    // 引用原样保留，作为依赖与重新展开的依据
    components: structuredClone(glyph.components),
  };
}

/** 切回“仅引用”存储：丢弃烘焙轮廓，保留引用（使用时再求值） */
export function switchToRefStorage(glyph: Glyph): Glyph {
  if (!isComposite(glyph)) return glyph;
  return { ...structuredClone(glyph), storageMode: 'ref', contours: [], points: {}, provenance: undefined };
}

/**
 * 重新展开所有 storageMode='flat' 且（传递）依赖了 changedGlyphId 的组合字，
 * 返回更新后的字形数组与受影响字形 id 列表（基础字改一笔，整条链的副本更新）。
 * 已冻结发布的字形跳过：旧稿必须保持发布形状，不被源字改动覆盖。
 */
export function refreshBakedDependents(glyphs: Glyph[], changedGlyphId: string): { glyphs: Glyph[]; updated: string[] } {
  const dependents = collectDependents(glyphs, changedGlyphId);
  const updated: string[] = [];
  const next = glyphs.map((g) => {
    if (g.frozenSnapshot) return g; // 冻结稿保持发布快照
    if (g.storageMode === 'flat' && dependents.has(g.id)) {
      updated.push(g.id);
      return bakeComposite(g, glyphs);
    }
    return g;
  });
  return { glyphs: next, updated };
}

/** 直接引用某字形的组合字 */
export function directUsages(glyphs: Glyph[], targetId: string): Glyph[] {
  return glyphs.filter((g) => (g.components ?? []).some((r) => r.sourceGlyphId === targetId));
}

/** 传递依赖集合：任何沿部件链能到达 targetId 的组合字（删除前列使用处） */
export function collectDependents(glyphs: Glyph[], targetId: string): Set<string> {
  const byId = new Map(glyphs.map((g) => [g.id, g]));
  const result = new Set<string>();
  const walk = (id: string): void => {
    for (const g of glyphs) {
      if ((g.components ?? []).some((r) => r.sourceGlyphId === id)) {
        if (!result.has(g.id)) {
          result.add(g.id);
          walk(g.id);
        }
      }
    }
  };
  walk(targetId);
  // 仅保留确实存在于表中的 id
  return new Set([...result].filter((id) => byId.has(id)));
}

/** 删除前检查：返回阻止删除的使用处说明（含直接与传递），无使用处返回空数组 */
export function usageReport(glyphs: Glyph[], targetId: string): { direct: Glyph[]; transitive: Glyph[] } {
  const direct = directUsages(glyphs, targetId);
  const all = collectDependents(glyphs, targetId);
  const directIds = new Set(direct.map((g) => g.id));
  const transitive = [...all].filter((id) => !directIds.has(id)).map((id) => glyphs.find((g) => g.id === id)!);
  return { direct, transitive };
}

/** 校验单个部件引用（放置/编辑时调用）：缺锚点、零缩放、前向依赖、环 */
export function validateComponentRef(
  glyphs: Glyph[],
  glyph: Glyph,
  ref: ComponentRef,
  index: number,
): void {
  const source = glyphs.find((g) => g.id === ref.sourceGlyphId);
  if (!source) throw new CompositeError('MISSING_SOURCE', `源字形 ${ref.sourceGlyphId} 不存在`);
  if (!Number.isFinite(ref.scale) || ref.scale <= 0) {
    throw new CompositeError('INVALID_SCALE', `缩放必须为正比例且 > 0（收到 ${ref.scale}）`);
  }
  // 环检测先于锚点检查：自引用/成环是更根本的错误，优先报 CYCLE
  assertNoCycle(glyphs, glyph, ref);

  // 组合字源的可用锚点 = 求值后合并出的锚点（自身常量 + 部件导出）
  const sourceAnchors = isComposite(source)
    ? evaluateGlyph(source.id, glyphs).glyph.anchors ?? []
    : source.anchors ?? [];
  if (!sourceAnchors.some((a) => a.name === ref.sourceAnchor)) {
    throw new CompositeError('MISSING_ANCHOR', `源字 ${source.name} 缺少锚点“${ref.sourceAnchor}”`);
  }
  const target = ref.target;
  if (target.kind === 'const') {
    if (!findAnchor(glyph, target.anchor)) {
      throw new CompositeError('MISSING_ANCHOR', `组合字 ${glyph.name} 缺少常量锚点“${target.anchor}”`);
    }
  } else {
    const targetIndex = (glyph.components ?? []).findIndex((r) => r.id === target.componentId);
    if (targetIndex < 0 || targetIndex >= index) {
      throw new CompositeError('FORWARD_REF', `目标部件 ${target.componentId} 尚未放置，禁止反向依赖`);
    }
  }
}

/** 计算“部件自身锚点经缩放旋转后、未平移前”的点（验证平移求解用） */
export function linearMappedAnchor(ref: Pick<ComponentRef, 'scale' | 'rotation'>, anchor: Pt): Pt {
  return applyMatrix(scaleRotateMatrix(ref.scale, ref.rotation), anchor);
}

/** 单位矩阵导出（测试/默认值复用） */
export { identityMatrix, composeMatrix, matrixDet };

/* ------------------------------------------------------------------ *
 * 组合字/锚点的纯函数编辑（与 model.ts 同样返回新字形，便于入撤销栈）
 * ------------------------------------------------------------------ */

/** 新建一个空白组合字壳（显式字宽，不带轮廓，部件后续添加） */
export function createCompositeGlyph(id: string, name: string, advance: number, anchors: Anchor[] = []): Glyph {
  return {
    id,
    name,
    points: {},
    contours: [],
    advance,
    version: 0,
    anchors: anchors.map((a) => ({ ...a })),
    components: [],
    storageMode: 'ref',
  };
}

/** 增加/改名锚点（同名覆盖坐标） */
export function upsertAnchor(glyph: Glyph, anchor: Anchor): Glyph {
  const next = structuredClone(glyph);
  const anchors = next.anchors ?? [];
  const i = anchors.findIndex((a) => a.name === anchor.name);
  if (i >= 0) anchors[i] = { ...anchor };
  else anchors.push({ ...anchor });
  next.anchors = anchors;
  return next;
}

/** 删除锚点（若被部件目标引用则拒绝，避免悬空锚点） */
export function removeAnchor(glyph: Glyph, name: string): Glyph {
  const used = (glyph.components ?? []).some(
    (r) => r.target.kind === 'const' && r.target.anchor === name,
  );
  if (used) {
    throw new CompositeError('MISSING_ANCHOR', `锚点“${name}”正被部件目标引用，不能删除`);
  }
  const next = structuredClone(glyph);
  next.anchors = (next.anchors ?? []).filter((a) => a.name !== name);
  return next;
}

/** 构造并校验一个部件引用，通过后追加到组合字（缺锚点/零缩放/环在此拒绝） */
export function addComponent(glyphs: Glyph[], glyph: Glyph, spec: Omit<ComponentRef, 'id'>): { glyph: Glyph; ref: ComponentRef } {
  const ref: ComponentRef = { ...spec, id: uid('comp') };
  const index = glyph.components?.length ?? 0;
  validateComponentRef(glyphs, glyph, ref, index);
  const next = structuredClone(glyph);
  next.components = [...(next.components ?? []), ref];
  next.storageMode = next.storageMode ?? 'ref';
  return { glyph: next, ref };
}

/** 替换部件引用（编辑缩放/旋转/对齐），全量重新校验；撤销时用旧引用再次替换即可恢复锚点关系 */
export function replaceComponent(glyphs: Glyph[], glyph: Glyph, refId: string, nextRef: ComponentRef): Glyph {
  const comps = glyph.components ?? [];
  const index = comps.findIndex((r) => r.id === refId);
  if (index < 0) return glyph;
  const probe: ComponentRef = { ...nextRef, id: refId };
  validateComponentRef(glyphs, glyph, probe, index);
  const next = structuredClone(glyph);
  next.components = comps.map((r) => (r.id === refId ? probe : r));
  return next;
}

/** 删除部件（连带以它为目标的后序部件会被拒绝，提示先解除依赖） */
export function removeComponent(glyph: Glyph, refId: string): Glyph {
  const dependent = (glyph.components ?? []).find(
    (r) => r.target.kind === 'component' && r.target.componentId === refId,
  );
  if (dependent) {
    throw new CompositeError('FORWARD_REF', `部件 ${refId} 仍被部件 ${dependent.id} 当作目标锚点，请先解除该依赖`);
  }
  const next = structuredClone(glyph);
  next.components = (next.components ?? []).filter((r) => r.id !== refId);
  return next;
}

/**
 * 冻结发布：把当前求值形状固化为自包含快照。
 * 此后源字再修改，本字形的样句/导出/重开都还原冻结快照（旧招牌稿可重现）。
 */
export function freezeRelease(glyph: Glyph, glyphs: Glyph[], releaseNo: number): Glyph {
  const shape = isComposite(glyph) ? evaluateGlyph(glyph.id, glyphs).glyph : glyph;
  const snapshot: Glyph = {
    ...structuredClone(shape),
    // 快照自包含：不带部件引用，轮廓已固化
    components: undefined,
    provenance: undefined,
    frozenRelease: undefined,
    frozenSnapshot: undefined,
  };
  return { ...structuredClone(glyph), frozenRelease: releaseNo, frozenSnapshot: snapshot };
}

/** 解除冻结（重新跟随源字），快照丢弃 */
export function unfreezeRelease(glyph: Glyph): Glyph {
  const next = structuredClone(glyph);
  next.frozenRelease = undefined;
  next.frozenSnapshot = undefined;
  return next;
}

/** 绘制/样句/导出统一入口：返回当前应当渲染的字形（冻结→快照，组合→求值，普通→自身） */
export function effectiveGlyph(glyph: Glyph, glyphs: Glyph[], useFrozen = true, cache?: Map<string, EvaluationResult>): Glyph {
  if (useFrozen && glyph.frozenSnapshot) return glyph.frozenSnapshot;
  if (isComposite(glyph)) {
    // flat 模式：打开即画已烘焙轮廓（基础字变更由 refreshBakedDependents 显式更新）
    if (glyph.storageMode === 'flat' && glyph.contours.length > 0) return glyph;
    // ref 模式：使用时递归求值，可共享缓存以降低长样句/嵌套的重复求值
    return evaluateGlyph(glyph.id, glyphs, { cache, useFrozen }).glyph;
  }
  return glyph;
}
