/**
 * project.ts —— 工程、字形版本与撤销/重做。
 *
 * 版本约定：
 *  - 编辑作用于“草稿” draftGlyph，不立即改变已确认字形；
 *  - confirm() 把草稿固化为已确认版本并 version+1，样句/导出/缩放共用该版本；
 *  - undo/redo 在草稿快照栈上恢复，快照连同度量与段 id 一起保存，
 *    因此撤销后段身份及左右边距一并还原。
 */

import type { Glyph } from './geometry';
import { cloneGlyph } from './model';
import { freezeRelease } from './composite';
import { builtinGlyphs } from './samples';

/** 一次发布冻结记录（旧招牌稿可按发布号追溯） */
export interface ReleaseRecord {
  no: number;
  glyphId: string;
  glyphName: string;
  at: number;
}

export interface Project {
  id: string;
  name: string;
  /** 已确认字形（样句、导出、持久化以它为准） */
  glyphs: Glyph[];
  /** 工程文件版本号（文件格式演进用） */
  formatVersion: number;
  updatedAt: number;
  /** 下一个发布号（冻结发布时取用并 +1） */
  releaseSeq: number;
  /** 发布冻结台账 */
  releases: ReleaseRecord[];
}

export interface DraftState {
  /** 当前正在编辑的字形（可能未确认） */
  glyph: Glyph;
  past: Glyph[];
  future: Glyph[];
  /** 自上次确认以来是否有未确认修改 */
  dirty: boolean;
}

export const FORMAT_VERSION = 2;
export const HISTORY_LIMIT = 100;

export function createProject(name = '未命名工程'): Project {
  return {
    id: `proj_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
    name,
    glyphs: builtinGlyphs(),
    formatVersion: FORMAT_VERSION,
    updatedAt: Date.now(),
    releaseSeq: 1,
    releases: [],
  };
}

export function newDraft(glyph: Glyph): DraftState {
  return { glyph: cloneGlyph(glyph), past: [], future: [], dirty: false };
}

/** 记录一次草稿编辑：当前状态压入 past，清空 future */
export function commitEdit(draft: DraftState, next: Glyph): DraftState {
  const past = [...draft.past, draft.glyph].slice(-HISTORY_LIMIT);
  return { glyph: next, past, future: [], dirty: true };
}

export function undo(draft: DraftState): DraftState {
  if (draft.past.length === 0) return draft;
  const prev = draft.past[draft.past.length - 1]!;
  const past = draft.past.slice(0, -1);
  return { glyph: prev, past, future: [draft.glyph, ...draft.future], dirty: true };
}

export function redo(draft: DraftState): DraftState {
  if (draft.future.length === 0) return draft;
  const next = draft.future[0]!;
  const future = draft.future.slice(1);
  return { glyph: next, past: [...draft.past, draft.glyph], future, dirty: true };
}

/**
 * 确认草稿：写回工程的已确认字形，version+1，清空脏标记。
 * 段 id 与度量随快照原样保留。
 */
export function confirmGlyph(project: Project, draft: DraftState): { project: Project; draft: DraftState } {
  const confirmed: Glyph = { ...cloneGlyph(draft.glyph), version: draft.glyph.version + 1 };
  const glyphs = project.glyphs.some((g) => g.id === confirmed.id)
    ? project.glyphs.map((g) => (g.id === confirmed.id ? confirmed : g))
    : [...project.glyphs, confirmed];
  const nextProject: Project = { ...project, glyphs, updatedAt: Date.now() };
  return { project: nextProject, draft: { glyph: cloneGlyph(confirmed), past: [], future: [], dirty: false } };
}

/** 丢弃草稿，回到已确认版本 */
export function revertDraft(project: Project, glyphId: string): DraftState | null {
  const g = project.glyphs.find((x) => x.id === glyphId);
  return g ? newDraft(g) : null;
}

/** 新建空白字形并加入工程（先作为草稿，确认后入库） */
export function createBlankGlyph(name: string): Glyph {
  return {
    id: `g_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
    name,
    points: {},
    contours: [],
    advance: 800,
    version: 0,
  };
}

export function removeGlyph(project: Project, glyphId: string): Project {
  return { ...project, glyphs: project.glyphs.filter((g) => g.id !== glyphId), updatedAt: Date.now() };
}

/**
 * 冻结发布：固化当前求值形状为自包含快照，分配发布号并登记台账。
 * 冻结后源字再修改不影响本字形（样句/导出/重开均还原快照）。
 */
export function publishFreeze(project: Project, glyphId: string): { project: Project; releaseNo: number } {
  const g = project.glyphs.find((x) => x.id === glyphId);
  if (!g) throw new Error(`字形 ${glyphId} 不存在，无法发布`);
  const releaseNo = project.releaseSeq;
  const frozen = freezeRelease(g, project.glyphs, releaseNo);
  const glyphs = project.glyphs.map((x) => (x.id === glyphId ? frozen : x));
  const record: ReleaseRecord = { no: releaseNo, glyphId, glyphName: g.name, at: Date.now() };
  return {
    project: {
      ...project,
      glyphs,
      releaseSeq: releaseNo + 1,
      releases: [...project.releases, record],
      updatedAt: Date.now(),
    },
    releaseNo,
  };
}

/** 解除冻结：快照丢弃，字形重新跟随源字（台账保留历史记录） */
export function unfreezeGlyph(project: Project, glyphId: string): Project {
  const glyphs = project.glyphs.map((g) => {
    if (g.id !== glyphId || g.frozenSnapshot === undefined) return g;
    const next = cloneGlyph(g);
    next.frozenRelease = undefined;
    next.frozenSnapshot = undefined;
    return next;
  });
  return { ...project, glyphs, updatedAt: Date.now() };
}
