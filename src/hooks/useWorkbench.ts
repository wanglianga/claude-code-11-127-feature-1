/**
 * useWorkbench.ts —— 工作台全局状态与动作。
 * 负责工程持久化、草稿/已确认版本、撤销栈、缩放、渲染策略、样句，
 * 以及命名锚点、引用部件、组合字求值、跳转返回、删除使用处拦截与发布冻结。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Anchor, ComponentRef, Glyph, Pt } from '../core/geometry';
import * as model from '../core/model';
import {
  addComponent,
  bakeComposite,
  effectiveGlyph,
  evaluateGlyph,
  refreshBakedDependents,
  removeAnchor,
  removeComponent,
  replaceComponent,
  switchToRefStorage,
  upsertAnchor,
  usageReport,
  type EvaluationResult,
} from '../core/composite';
import { CompositeError } from '../core/composite';
import {
  confirmGlyph,
  createBlankGlyph,
  createProject,
  newDraft,
  publishFreeze,
  redo as redoDraft,
  removeGlyph,
  revertDraft,
  undo as undoDraft,
  unfreezeGlyph,
  type DraftState,
  type Project,
} from '../core/project';
import * as storage from '../core/storage';
import { downloadText } from '../core/svg';
import { uid } from '../core/ids';

export type Strategy = 'direct' | 'flat';
export type DisplayMode = 'vector' | 'flat' | 'mask';

/** 跳转源字时压栈的返回位置 */
interface NavFrame {
  glyphId: string;
  componentId: string | null;
}

export interface Workbench {
  ready: boolean;
  project: Project;
  draft: DraftState;
  selectedId: string;
  /** 当前选中的部件 id（组合字编辑用），普通字为 null */
  selectedComponentId: string | null;
  /** 跳转返回栈（非空表示正从某个组合字跳进源字编辑） */
  navDepth: number;
  /** 当前草稿应当绘制的字形（组合字已求值/冻结已还原快照） */
  viewGlyph: Glyph;
  /** 最近一次组合字求值的统计（部件数/深度/轮廓数） */
  evalStats: EvaluationResult['stats'] | null;
  zoom: number;
  strategy: Strategy;
  displayMode: DisplayMode;
  sampleText: string;
  rasterScale: number;
  saveState: 'idle' | 'saving' | 'saved' | 'error';
  toast: string | null;
  setZoom: (z: number) => void;
  setStrategy: (s: Strategy) => void;
  setDisplayMode: (m: DisplayMode) => void;
  setSampleText: (t: string) => void;
  setRasterScale: (s: number) => void;
  selectGlyph: (id: string) => void;
  /** 交互期间直接改草稿（不入历史），配合 endInteraction 一次入账 */
  beginInteraction: () => void;
  applyInteraction: (g: Glyph) => void;
  endInteraction: () => void;
  /** 离散编辑（按钮类），立即入历史 */
  edit: (fn: (g: Glyph) => Glyph) => void;
  undo: () => void;
  redo: () => void;
  confirm: () => void;
  revert: () => void;
  addGlyph: (name: string) => void;
  /** 新建空白组合字（显式字宽、无轮廓、带 origin 常量锚点） */
  addComposite: (name: string) => void;
  deleteGlyph: (id: string) => void;
  exportProject: () => void;
  importProject: (file: File) => void;
  showToast: (msg: string) => void;
  // —— 锚点 / 部件 ——
  setSelectedComponent: (id: string | null) => void;
  addAnchor: (anchor: Anchor) => void;
  removeAnchor: (name: string) => void;
  addComponentRef: (spec: Omit<ComponentRef, 'id'>) => void;
  updateComponentRef: (refId: string, next: ComponentRef) => void;
  deleteComponentRef: (refId: string) => void;
  bakeCurrent: () => void;
  switchCurrentToRef: () => void;
  refreshAllBaked: () => void;
  freezeCurrent: () => void;
  unfreezeCurrent: () => void;
  /** 从画布/部件列表跳到某部件的源字，压入返回栈 */
  jumpToSource: (sourceGlyphId: string, componentId: string) => void;
  /** 从源字返回组合字并恢复部件选择 */
  backFromSource: () => void;
  /** 解析任意已确认字形用于渲染/样句/导出（冻结→快照，组合→求值） */
  resolveConfirmed: (g: Glyph) => Glyph;
  /** 求值缓存（长样句共享，避免重复递归） */
  confirmedCache: Map<string, EvaluationResult>;
}

export function useWorkbench(): Workbench {
  const [ready, setReady] = useState(false);
  const [project, setProject] = useState<Project>(() => createProject('默认工程'));
  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<DraftState>(() => newDraft(createProject().glyphs[0]!));
  const [zoom, setZoom] = useState(1);
  const [strategy, setStrategy] = useState<Strategy>('direct');
  const [displayMode, setDisplayMode] = useState<DisplayMode>('vector');
  const [sampleText, setSampleText] = useState('aαβγδεζηθικO■◇8');
  const [rasterScale, setRasterScale] = useState(1);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [toast, setToast] = useState<string | null>(null);
  const [selectedComponentId, setSelectedComponent] = useState<string | null>(null);
  const [navStack, setNavStack] = useState<NavFrame[]>([]);
  const interactionBase = useRef<Glyph | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);

  // 启动：从 IndexedDB 恢复，没有则建默认工程
  useEffect(() => {
    let alive = true;
    storage
      .loadAllProjects()
      .then((all) => {
        if (!alive) return;
        const p = all[0] ?? createProject('默认工程');
        setProject(p);
        const first = p.glyphs[0];
        if (first) {
          setSelectedId(first.id);
          setDraft(newDraft(first));
        }
        setReady(true);
      })
      .catch(() => {
        if (!alive) return;
        const p = createProject('默认工程');
        setProject(p);
        setSelectedId(p.glyphs[0]!.id);
        setDraft(newDraft(p.glyphs[0]!));
        setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  // 工程变更后防抖落盘（只保存已确认版本）
  useEffect(() => {
    if (!ready) return;
    setSaveState('saving');
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      storage
        .saveProject(project)
        .then(() => setSaveState('saved'))
        .catch(() => setSaveState('error'));
    }, 500);
    return () => window.clearTimeout(saveTimer.current);
  }, [project, ready]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2600);
  }, []);

  /** 已确认字形的求值缓存：工程字形变化即失效，长样句内共享 */
  const confirmedCache = useMemo(() => new Map<string, EvaluationResult>(), [project.glyphs]);

  const resolveConfirmed = useCallback(
    (g: Glyph): Glyph => {
      try {
        return effectiveGlyph(g, project.glyphs, true, confirmedCache);
      } catch (e) {
        // 单个坏引用不应拖垮整条样句：回退到该字形自身（可能为空轮廓）
        console.error(`字形 ${g.name} 求值失败：`, (e as Error).message);
        return g;
      }
    },
    [project.glyphs, confirmedCache],
  );

  /** 当前草稿的可绘制字形（把草稿替换进工程表后求值，使编辑即时反映） */
  const { viewGlyph, evalStats } = useMemo(() => {
    const g = draft.glyph;
    const all = project.glyphs.some((x) => x.id === g.id)
      ? project.glyphs.map((x) => (x.id === g.id ? g : x))
      : [...project.glyphs, g];
    const cache = new Map<string, EvaluationResult>();
    if (g.frozenSnapshot) return { viewGlyph: g.frozenSnapshot, evalStats: null };
    if (g.components && g.components.length > 0) {
      try {
        const ev = evaluateGlyph(g.id, all, { cache, useFrozen: true });
        // 干净的已确认 flat：打开即画烘焙轮廓；脏草稿：画实时求值，避免展示过期副本
        const useBaked = !draft.dirty && g.storageMode === 'flat' && g.contours.length > 0;
        const drawn = useBaked ? g : ev.glyph;
        return { viewGlyph: drawn, evalStats: ev.stats };
      } catch (e) {
        // 防御：非法引用（理论上放置时已拦截）不应导致整页崩溃，回退到草稿自身
        console.error('组合字求值失败：', (e as Error).message);
        return { viewGlyph: g, evalStats: null };
      }
    }
    return { viewGlyph: g, evalStats: null };
  }, [draft.glyph, draft.dirty, project.glyphs]);

  const selectGlyph = useCallback(
    (id: string) => {
      const g = project.glyphs.find((x) => x.id === id);
      if (!g) return;
      setSelectedId(id);
      setDraft(newDraft(g));
      setSelectedComponent(null);
    },
    [project],
  );

  const beginInteraction = useCallback(() => {
    interactionBase.current = draft.glyph;
  }, [draft.glyph]);

  const applyInteraction = useCallback((g: Glyph) => {
    setDraft((d) => ({ ...d, glyph: g, dirty: true }));
  }, []);

  const endInteraction = useCallback(() => {
    const base = interactionBase.current;
    interactionBase.current = null;
    if (!base) return;
    setDraft((d) => {
      if (d.glyph === base) return d;
      return { glyph: d.glyph, past: [...d.past, base].slice(-100), future: [], dirty: true };
    });
  }, []);

  const edit = useCallback((fn: (g: Glyph) => Glyph) => {
    setDraft((d) => {
      const next = fn(d.glyph);
      return { glyph: next, past: [...d.past, d.glyph].slice(-100), future: [], dirty: true };
    });
  }, []);

  /** 需要全工程字形做校验（环/锚点）的组合字编辑，统一捕获 CompositeError */
  const editComposite = useCallback(
    (fn: (g: Glyph, all: Glyph[]) => Glyph) => {
      setDraft((d) => {
        try {
          const all = project.glyphs.some((x) => x.id === d.glyph.id)
            ? project.glyphs.map((x) => (x.id === d.glyph.id ? d.glyph : x))
            : [...project.glyphs, d.glyph];
          const next = fn(d.glyph, all);
          return { glyph: next, past: [...d.past, d.glyph].slice(-100), future: [], dirty: true };
        } catch (e) {
          if (e instanceof CompositeError) {
            showToast(`已拒绝：${e.message}`);
            return d;
          }
          throw e;
        }
      });
    },
    [project.glyphs, showToast],
  );

  const undo = useCallback(() => setDraft((d) => undoDraft(d)), []);
  const redo = useCallback(() => setDraft((d) => redoDraft(d)), []);

  const confirm = useCallback(() => {
    const { project: confirmed0, draft: nd } = confirmGlyph(project, draft);
    let glyphs = confirmed0.glyphs;
    const selfBaked = nd.glyph.storageMode === 'flat' && nd.glyph.components && nd.glyph.components.length > 0;
    if (selfBaked) {
      // 自身是 flat 组合字：部件/锚点被编辑后，先把自己的烘焙轮廓按新引用重烘焙
      const reBaked = bakeComposite(nd.glyph, glyphs);
      glyphs = glyphs.map((g) => (g.id === reBaked.id ? reBaked : g));
    }
    // 基础字确认后，沿引用重展开全部受影响的 flat 副本（冻结稿跳过）
    const refreshed = refreshBakedDependents(glyphs, nd.glyph.id);
    glyphs = refreshed.glyphs;
    const totalUpdated = refreshed.updated.length + (selfBaked ? 1 : 0);
    const np = totalUpdated > 0 ? { ...confirmed0, glyphs, updatedAt: Date.now() } : confirmed0;
    setProject(np);
    setDraft(nd);
    showToast(
      totalUpdated > 0
        ? `已确认 v${nd.glyph.version}，并重烘焙/重展开 ${totalUpdated} 个 flat 字形`
        : `已确认：版本 v${nd.glyph.version}`,
    );
  }, [project, draft, showToast]);

  const revert = useCallback(() => {
    const nd = revertDraft(project, selectedId);
    if (nd) {
      setDraft(nd);
      showToast('已回到已确认版本');
    }
  }, [project, selectedId, showToast]);

  const addGlyph = useCallback(
    (name: string) => {
      const g = createBlankGlyph(name || '?');
      setProject((p) => ({ ...p, glyphs: [...p.glyphs, g], updatedAt: Date.now() }));
      setSelectedId(g.id);
      setDraft(newDraft(g));
      setSelectedComponent(null);
      showToast('新建空白字形，可在右侧添加轮廓');
    },
    [showToast],
  );

  const addComposite = useCallback(
    (name: string) => {
      const g: Glyph = {
        id: uid('g'),
        name: name || '∅',
        points: {},
        contours: [],
        advance: 800,
        version: 0,
        anchors: [{ name: 'origin', x: 200, y: 700 }],
        components: [],
        storageMode: 'ref',
      };
      setProject((p) => ({ ...p, glyphs: [...p.glyphs, g], updatedAt: Date.now() }));
      setSelectedId(g.id);
      setDraft(newDraft(g));
      setSelectedComponent(null);
      showToast('新建组合字：在部件面板添加锚点与引用部件');
    },
    [showToast],
  );

  const deleteGlyph = useCallback(
    (id: string) => {
      // 删除被引用字前先列使用处，绝不留悬空轮廓
      const report = usageReport(project.glyphs, id);
      if (report.direct.length > 0 || report.transitive.length > 0) {
        const names = [...report.direct, ...report.transitive].map((g) => g.name).join('、');
        showToast(`无法删除：该字形被 ${names} 引用，请先解除或删除这些组合字`);
        return;
      }
      const np = removeGlyph(project, id);
      if (np.glyphs.length === 0) {
        const blank = createBlankGlyph('?');
        np.glyphs = [blank];
        setProject(np);
        setSelectedId(blank.id);
        setDraft(newDraft(blank));
      } else if (id === selectedId) {
        const first = np.glyphs[0]!;
        setProject(np);
        setSelectedId(first.id);
        setDraft(newDraft(first));
      } else {
        setProject(np);
      }
      setSelectedComponent(null);
    },
    [project, selectedId, showToast],
  );

  const exportProject = useCallback(() => {
    storage.saveProject(project).finally(() => {
      downloadText(`${project.name}.gwproject.json`, storage.projectToJson(project), 'application/json');
      showToast('工程文件已导出');
    });
  }, [project, showToast]);

  const importProject = useCallback(
    (file: File) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const p = storage.projectFromJson(String(reader.result));
          setProject(p);
          const first = p.glyphs[0]!;
          setSelectedId(first.id);
          setDraft(newDraft(first));
          setNavStack([]);
          setSelectedComponent(null);
          showToast('工程已导入');
        } catch (e) {
          showToast(`导入失败：${(e as Error).message}`);
        }
      };
      reader.readAsText(file);
    },
    [showToast],
  );

  // —— 锚点 / 部件动作（全部可撤销，走草稿历史）——
  const addAnchor = useCallback((anchor: Anchor) => edit((g) => upsertAnchor(g, anchor)), [edit]);
  const removeAnchorByName = useCallback(
    (name: string) => editComposite((g) => removeAnchor(g, name)),
    [editComposite],
  );

  const addComponentRef = useCallback(
    (spec: Omit<ComponentRef, 'id'>) => editComposite((g, all) => addComponent(all, g, spec).glyph),
    [editComposite],
  );

  const updateComponentRef = useCallback(
    (refId: string, next: ComponentRef) =>
      editComposite((g, all) => replaceComponent(all, g, refId, next)),
    [editComposite],
  );

  const deleteComponentRef = useCallback(
    (refId: string) => editComposite((g) => removeComponent(g, refId)),
    [editComposite],
  );

  const bakeCurrent = useCallback(() => {
    editComposite((g, all) => bakeComposite(g, all));
    showToast('已展开部件轮廓（flat），引用与来源保留，可重新展开');
  }, [editComposite, showToast]);

  const switchCurrentToRef = useCallback(() => {
    edit((g) => switchToRefStorage(g));
    showToast('已切换为仅引用存储（使用时求值）');
  }, [edit, showToast]);

  const refreshAllBaked = useCallback(() => {
    setProject((p) => {
      const { glyphs, updated } = refreshBakedDependents(p.glyphs, selectedId);
      if (updated.length === 0) {
        showToast('没有需要重展开的 flat 副本');
        return p;
      }
      showToast(`已沿引用重展开 ${updated.length} 个受影响副本`);
      // 当前草稿若正是其中之一，重建为最新已确认
      const cur = glyphs.find((x) => x.id === selectedId);
      if (cur) setDraft(newDraft(cur));
      return { ...p, glyphs, updatedAt: Date.now() };
    });
  }, [selectedId, showToast]);

  const freezeCurrent = useCallback(() => {
    try {
      const { project: np, releaseNo } = publishFreeze(project, selectedId);
      setProject(np);
      const cur = np.glyphs.find((g) => g.id === selectedId)!;
      setDraft(newDraft(cur));
      showToast(`已冻结发布 R${releaseNo}：此后源字改动不再影响此稿`);
    } catch (e) {
      showToast(`冻结失败：${(e as Error).message}`);
    }
  }, [project, selectedId, showToast]);

  const unfreezeCurrent = useCallback(() => {
    const np = unfreezeGlyph(project, selectedId);
    setProject(np);
    const cur = np.glyphs.find((g) => g.id === selectedId)!;
    setDraft(newDraft(cur));
    showToast('已解除冻结，字形重新跟随源字');
  }, [project, selectedId, showToast]);

  const jumpToSource = useCallback(
    (sourceGlyphId: string, componentId: string) => {
      const target = project.glyphs.find((g) => g.id === sourceGlyphId);
      if (!target) {
        showToast('源字形不存在（可能已被删除）');
        return;
      }
      setNavStack((s) => [...s, { glyphId: selectedId, componentId }]);
      setSelectedId(sourceGlyphId);
      setDraft(newDraft(target));
      setSelectedComponent(null);
    },
    [project, selectedId, showToast],
  );

  const backFromSource = useCallback(() => {
    const frame = navStack[navStack.length - 1];
    if (!frame) return;
    const target = project.glyphs.find((g) => g.id === frame.glyphId);
    if (target) {
      setSelectedId(target.id);
      setDraft(newDraft(target));
      // 恢复跳转前的部件选择
      setSelectedComponent(frame.componentId);
    }
    setNavStack((stack) => stack.slice(0, -1));
  }, [navStack, project.glyphs]);

  return useMemo(
    () => ({
      ready,
      project,
      draft,
      selectedId,
      selectedComponentId,
      navDepth: navStack.length,
      viewGlyph,
      evalStats,
      zoom,
      strategy,
      displayMode,
      sampleText,
      rasterScale,
      saveState,
      toast,
      setZoom,
      setStrategy,
      setDisplayMode,
      setSampleText,
      setRasterScale,
      selectGlyph,
      beginInteraction,
      applyInteraction,
      endInteraction,
      edit,
      undo,
      redo,
      confirm,
      revert,
      addGlyph,
      addComposite,
      deleteGlyph,
      exportProject,
      importProject,
      showToast,
      setSelectedComponent,
      addAnchor,
      removeAnchor: removeAnchorByName,
      addComponentRef,
      updateComponentRef,
      deleteComponentRef,
      bakeCurrent,
      switchCurrentToRef,
      refreshAllBaked,
      freezeCurrent,
      unfreezeCurrent,
      jumpToSource,
      backFromSource,
      resolveConfirmed,
      confirmedCache,
    }),
    [
      ready,
      project,
      draft,
      selectedId,
      selectedComponentId,
      navStack.length,
      viewGlyph,
      evalStats,
      zoom,
      strategy,
      displayMode,
      sampleText,
      rasterScale,
      saveState,
      toast,
      selectGlyph,
      beginInteraction,
      applyInteraction,
      endInteraction,
      edit,
      confirm,
      revert,
      addGlyph,
      addComposite,
      deleteGlyph,
      exportProject,
      importProject,
      showToast,
      addAnchor,
      removeAnchorByName,
      addComponentRef,
      updateComponentRef,
      deleteComponentRef,
      bakeCurrent,
      switchCurrentToRef,
      refreshAllBaked,
      freezeCurrent,
      unfreezeCurrent,
      jumpToSource,
      backFromSource,
      resolveConfirmed,
      confirmedCache,
    ],
  );
}

/** 便捷：把设计点通过 edit 移动（离散场景） */
export function movePointEdit(wb: Workbench, pointId: string, p: Pt): void {
  wb.edit((g) => model.movePoint(g, pointId, p));
}
