/**
 * geometry.ts —— y 轴向上为正的设计空间几何原语。
 *
 * 所有轮廓均为封闭轮廓：显式起点 + 首尾相接的二次贝塞尔段。
 * 直线段以“控制点取两端点中点”的二次贝塞尔表示。
 */

export interface Pt {
  x: number;
  y: number;
}

export interface QuadSeg {
  id: string;
  /** 控制点（直线段时等于两端点中点） */
  c: Pt;
  /** 起点点 id（轮廓点表中的 id） */
  aId: string;
  /** 终点点 id */
  bId: string;
  /** line: 控制点为中点且端点移动时自动跟随中点；curve: 自由控制 */
  kind: 'line' | 'curve';
}

export interface Contour {
  id: string;
  /** 轮廓起点 id，同时是首段起点、末段终点 */
  startId: string;
  /** 循环有序的段：seg[i] 终点 === seg[i+1] 起点，末段终点 === startId */
  segments: QuadSeg[];
}

/** 命名锚点：组合字用它把部件自身锚点对齐到目标锚点 */
export interface Anchor {
  name: string;
  x: number;
  y: number;
}

/**
 * 部件引用：部件 = 另一个字形（普通轮廓字或已有组合字）经
 * 正比例缩放、旋转、平移后的实例。
 *
 * 对齐约定：先应用 scale 与 rotation，再解平移量，使部件自身锚点
 * （源字 sourceAnchor）与组合字目标锚点 targetAnchor 重合。
 * 目标锚点只允许来自组合字常量坐标或已放置部件的导出锚点，
 * 因此 target 显式区分 'const' | 'component'，前向依赖在求值时拒绝。
 */
export interface ComponentRef {
  id: string;
  /** 被引用的源字形 id */
  sourceGlyphId: string;
  /** 正比例缩放（>0；零/负缩放拒绝，负缩放会反射并反转孔洞绕数） */
  scale: number;
  /** 旋转角（弧度，设计空间 y 向上，逆时针为正） */
  rotation: number;
  /** 源字中参与对齐的锚点名 */
  sourceAnchor: string;
  /** 目标锚点：常量坐标，或某个已放置部件的导出锚点 */
  target:
    | { kind: 'const'; anchor: string }
    | { kind: 'component'; componentId: string; anchor: string };
}

/**
 * 来源引用：展开（烘焙）后的每条轮廓都记录它来自哪个部件的哪条源轮廓，
 * 以及烘焙时的变换矩阵，用于维护依赖关系与重新展开。
 */
export interface Provenance {
  componentId: string;
  sourceGlyphId: string;
  /** 烘焙时源字形版本，便于判断副本是否过期 */
  sourceVersion: number;
  /** 烘焙时的仿射矩阵（设计空间，行列式为正） */
  matrix: AffineMatrix;
}

/** 二维仿射矩阵（线性列 a,b/c,d + 平移 tx,ty；y 向上设计空间） */
export interface AffineMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

/** 展开轮廓上的来源标注（按 contour.id 索引） */
export type ProvenanceMap = Record<string, Provenance>;

export interface Glyph {
  id: string;
  /** 用于样句排版的字符名（单字符） */
  name: string;
  /** 轮廓点表：id -> 坐标，相邻段共用同一 id，保证无细缝 */
  points: Record<string, Pt>;
  contours: Contour[];
  /** 字宽（推进宽度，设计单位） */
  advance: number;
  /** 已确认版本号；草稿编辑不立即递增，确认后 +1 */
  version: number;
  /** 命名锚点（普通字与组合字均可定义；组合字常量锚点供部件对齐） */
  anchors?: Anchor[];
  /** 部件引用；非空即为组合字，按数组顺序放置，后者可引用前者的导出锚点 */
  components?: ComponentRef[];
  /**
   * 组合字存储方式：
   *  ref   仅保存部件引用，使用时递归求值（副本少，嵌套/长样句反复求值）；
   *  flat  保存时已展开部件轮廓（初次打开直接画），同时保留引用与来源，
   *        基础字修改后可重新展开更新全部受影响副本。
   */
  storageMode?: 'ref' | 'flat';
  /** 展开轮廓的来源标注（storageMode='flat' 时存在，按轮廓 id 索引） */
  provenance?: ProvenanceMap;
  /** 已发布冻结版本号；非空表示该字形已冻结，源字改动不再影响它 */
  frozenRelease?: number;
  /** 冻结时固化的轮廓快照（结构化克隆），旧稿重开始终还原此形状 */
  frozenSnapshot?: Glyph;
}

export const EPS = 1e-9;

export function pt(x: number, y: number): Pt {
  return { x, y };
}

export function add(a: Pt, b: Pt): Pt {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function sub(a: Pt, b: Pt): Pt {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function scale(a: Pt, s: number): Pt {
  return { x: a.x * s, y: a.y * s };
}

export function mid(a: Pt, b: Pt): Pt {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function lerp(a: Pt, b: Pt, t: number): Pt {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 二维叉积 a × b（y 向上坐标系：正值表示 b 在 a 逆时针侧） */
export function cross(a: Pt, b: Pt): number {
  return a.x * b.y - a.y * b.x;
}

/** 二次贝塞尔求点：B(t) = (1-t)²P0 + 2t(1-t)C + t²P2 */
export function quadAt(p0: Pt, c: Pt, p2: Pt, t: number): Pt {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * c.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * c.y + t * t * p2.y,
  };
}

export function quadDeriv(p0: Pt, c: Pt, p2: Pt, t: number): Pt {
  return {
    x: 2 * (1 - t) * (c.x - p0.x) + 2 * t * (p2.x - c.x),
    y: 2 * (1 - t) * (c.y - p0.y) + 2 * t * (p2.y - c.y),
  };
}

/**
 * 解一元二次方程 a t² + b t + c = 0，返回落在 [0,1] 内的实根。
 * 用于扫描线与曲线求交（直接法的核心求根）。
 */
export function quadRoots(a: number, b: number, c: number): number[] {
  // 退化为一次方程
  if (Math.abs(a) < EPS) {
    if (Math.abs(b) < EPS) return [];
    const t = -c / b;
    return t >= -EPS && t <= 1 + EPS ? [clamp01(t)] : [];
  }
  const d = b * b - 4 * a * c;
  if (d < -EPS) return [];
  const sd = Math.sqrt(Math.max(0, d));
  const t1 = (-b - sd) / (2 * a);
  const t2 = (-b + sd) / (2 * a);
  const out: number[] = [];
  for (const t of [t1, t2]) {
    if (t >= -EPS && t <= 1 + EPS) out.push(clamp01(t));
  }
  // 重根只保留一个（切触情形）
  if (out.length === 2 && Math.abs(out[0]! - out[1]!) < 1e-7) out.pop();
  return out.sort((u, v) => u - v);
}

export function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/* ------------------------------------------------------------------ *
 * 仿射变换（部件引用的缩放/旋转/平移组合，全部在 y 向上设计空间）
 * 线性部分 2×2（a,b / c,d）+ 平移（tx,ty），点变换：
 *   x' = a·x + c·y + tx
 *   y' = b·x + d·y + ty
 * ------------------------------------------------------------------ */

export function identityMatrix(): AffineMatrix {
  return { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
}

/** 线性部分（不含平移）的行列式：正比例缩放+旋转恒为 s²>0；反射时为负 */
export function matrixDet(m: AffineMatrix): number {
  return m.a * m.d - m.b * m.c;
}

/** 正比例缩放 + 旋转的线性矩阵（无反射，行列式 = scale² > 0） */
export function scaleRotateMatrix(scale: number, rotation: number): AffineMatrix {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return {
    a: scale * cos,
    b: scale * sin,
    c: -scale * sin,
    d: scale * cos,
    tx: 0,
    ty: 0,
  };
}

/** 把仿射矩阵作用到点 */
export function applyMatrix(m: AffineMatrix, p: Pt): Pt {
  return { x: m.a * p.x + m.c * p.y + m.tx, y: m.b * p.x + m.d * p.y + m.ty };
}

/** 复合：先做 x 再做 self（self ∘ x），行列式相乘，故正值保持 */
export function composeMatrix(self: AffineMatrix, x: AffineMatrix): AffineMatrix {
  return {
    a: self.a * x.a + self.c * x.b,
    b: self.b * x.a + self.d * x.b,
    c: self.a * x.c + self.c * x.d,
    d: self.b * x.c + self.d * x.d,
    tx: self.a * x.tx + self.c * x.ty + self.tx,
    ty: self.b * x.tx + self.d * x.ty + self.ty,
  };
}

/** 求锚点 */
export function findAnchor(glyph: Glyph, name: string): Anchor | undefined {
  return glyph.anchors?.find((an) => an.name === name);
}

/** 求 B(t).x = x 的全部参数根 */
export function solveX(p0: Pt, c: Pt, p2: Pt, x: number): number[] {
  return quadRoots(p0.x - 2 * c.x + p2.x, 2 * (c.x - p0.x), p0.x - x);
}

/** 求 B(t).y = y 的全部参数根 */
export function solveY(p0: Pt, c: Pt, p2: Pt, y: number): number[] {
  return quadRoots(p0.y - 2 * c.y + p2.y, 2 * (c.y - p0.y), p0.y - y);
}

/** 求 y 方向极值参数（y'(t)=0 的内部根），用于把曲线切成 y 单调片 */
export function yExtremaT(p0: Pt, c: Pt, p2: Pt): number[] {
  // y'(t) = 2[(1-t)(c.y-p0.y) + t(p2.y-c.y)]，一次方程
  const a = c.y - p0.y;
  const b = p2.y - c.y;
  const denom = a - b;
  if (Math.abs(denom) < EPS) return [];
  const t = a / denom;
  return t > EPS && t < 1 - EPS ? [t] : [];
}

/** 求 x 方向极值参数（x'(t)=0 的内部根） */
export function xExtremaT(p0: Pt, c: Pt, p2: Pt): number[] {
  const a = c.x - p0.x;
  const b = p2.x - c.x;
  const denom = a - b;
  if (Math.abs(denom) < EPS) return [];
  const t = a / denom;
  return t > EPS && t < 1 - EPS ? [t] : [];
}

/** 取段的端点坐标（从点表解析） */
export function segEndpoints(glyph: Glyph, seg: QuadSeg): [Pt, Pt, Pt] {
  const p0 = glyph.points[seg.aId]!;
  const p2 = glyph.points[seg.bId]!;
  return [p0, seg.c, p2];
}

/**
 * 单段真实包围盒：计入曲线内部极值，而非只看端点。
 * 这是“控制点拉出端点包围盒后，真实曲线极值决定字形边界”的依据。
 */
export function segBounds(p0: Pt, c: Pt, p2: Pt): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Math.min(p0.x, p2.x);
  let maxX = Math.max(p0.x, p2.x);
  let minY = Math.min(p0.y, p2.y);
  let maxY = Math.max(p0.y, p2.y);
  for (const t of xExtremaT(p0, c, p2)) {
    const q = quadAt(p0, c, p2, t);
    minX = Math.min(minX, q.x);
    maxX = Math.max(maxX, q.x);
  }
  for (const t of yExtremaT(p0, c, p2)) {
    const q = quadAt(p0, c, p2, t);
    minY = Math.min(minY, q.y);
    maxY = Math.max(maxY, q.y);
  }
  return { minX, maxX, minY, maxY };
}

export interface BBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** 整个字形的真实曲线包围盒 */
export function glyphBounds(glyph: Glyph): BBox | null {
  if (glyph.contours.length === 0) return null;
  let b: BBox | null = null;
  for (const contour of glyph.contours) {
    for (const seg of contour.segments) {
      const [p0, c, p2] = segEndpoints(glyph, seg);
      const sb = segBounds(p0, c, p2);
      if (!b) b = sb;
      else {
        b.minX = Math.min(b.minX, sb.minX);
        b.maxX = Math.max(b.maxX, sb.maxX);
        b.minY = Math.min(b.minY, sb.minY);
        b.maxY = Math.max(b.maxY, sb.maxY);
      }
    }
  }
  return b;
}

/** 仅按端点（不含控制点/内部极值）的包围盒，用于与真实包围盒对照 */
export function endpointBounds(glyph: Glyph): BBox | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const contour of glyph.contours) {
    for (const seg of contour.segments) {
      const p0 = glyph.points[seg.aId]!;
      const p2 = glyph.points[seg.bId]!;
      xs.push(p0.x, p2.x);
      ys.push(p0.y, p2.y);
    }
  }
  if (xs.length === 0) return null;
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}

/**
 * 单段二次贝塞尔的有向面积积分（Green 公式）。
 * B(t)=a t²+b t+c，B'(t)=2a t+b，∮(x dy - y dx)=∫₀¹ B×B' dt
 *   = -(a×b)/3 + c×a + c×b
 * 对直线段（a=0，控制点为中点）退化为 c×b = p0×p2，与多边形 shoelace 一致。
 */
export function segSignedArea2(p0: Pt, c: Pt, p2: Pt): number {
  const bv = { x: 2 * (c.x - p0.x), y: 2 * (c.y - p0.y) };
  const av = { x: p0.x - 2 * c.x + p2.x, y: p0.y - 2 * c.y + p2.y };
  return (-1 / 3) * cross(av, bv) + cross(p0, av) + cross(p0, bv);
}

/** 轮廓有向面积（y 向上：正值逆时针 CCW，负值顺时针 CW） */
export function contourSignedArea(glyph: Glyph, contour: Contour): number {
  let sum = 0;
  for (const seg of contour.segments) {
    const [p0, c, p2] = segEndpoints(glyph, seg);
    sum += segSignedArea2(p0, c, p2);
  }
  return sum / 2;
}

/** 轮廓绕向：1 = 逆时针（外框），-1 = 顺时针（内框/孔洞） */
export function contourWinding(glyph: Glyph, contour: Contour): 1 | -1 | 0 {
  const a = contourSignedArea(glyph, contour);
  if (Math.abs(a) < 1e-6) return 0;
  return a > 0 ? 1 : -1;
}

/** 闭合校验：每段终点必须与下一段起点（末段与起点）为同一个点 id */
export function checkClosure(contour: Contour): boolean {
  const n = contour.segments.length;
  if (n < 1) return false;
  if (contour.segments[0]!.aId !== contour.startId) return false;
  for (let i = 0; i < n; i++) {
    const cur = contour.segments[i]!;
    const next = contour.segments[(i + 1) % n]!;
    if (cur.bId !== next.aId) return false;
  }
  return contour.segments[n - 1]!.bId === contour.startId;
}

/** 零面积轮廓判定（发布拦截用） */
export function isZeroArea(glyph: Glyph, contour: Contour): boolean {
  return Math.abs(contourSignedArea(glyph, contour)) < 1e-6;
}

/** de Casteljau 在 t 处把一条二次贝塞尔切成两条，返回两条新段的几何（不含 id） */
export function splitQuad(p0: Pt, c: Pt, p2: Pt, t: number): {
  left: [Pt, Pt, Pt];
  right: [Pt, Pt, Pt];
  mid: Pt;
} {
  const p01 = lerp(p0, c, t);
  const p12 = lerp(c, p2, t);
  const m = lerp(p01, p12, t);
  return { left: [p0, p01, m], right: [m, p12, p2], mid: m };
}

/**
 * 两条相邻二次段（P0->M 控 C1，M->P2 控 C2）合并为一条的近似控制点。
 * 若两段原本由同一条二次段细分而来，该公式精确还原原控制点。
 */
export function mergeControl(p0: Pt, c1: Pt, c2: Pt, p2: Pt): Pt {
  const chordMid = mid(p0, p2);
  return { x: c1.x + c2.x - chordMid.x, y: c1.y + c2.y - chordMid.y };
}
