/**
 * EditorCanvas.tsx —— 主编辑画布。
 * 设计空间 y 向上；Canvas 与 SVG 共用 ViewTransform。
 * 支持拖拽端点（相邻段共用、自动闭合）、控制点、段选中与拆分。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Glyph, Pt, QuadSeg } from '../core/geometry';
import { glyphBounds } from '../core/geometry';
import { toDesign, toScreen, type ViewTransform } from '../core/transform';
import { flattenGlyph } from '../core/flatten';
import { rasterizeDirect, rasterizeFlat } from '../core/rasterize';
import { drawAnchors, drawFlatPolygons, drawGlyphVector, drawHandles, drawMask, drawMetricsGuides, highlightContours } from '../core/canvasRender';
import * as model from '../core/model';
import { evaluateGlyph, isComposite } from '../core/composite';
import type { Workbench } from '../hooks/useWorkbench';

const HANDLE_PICK = 9;

interface Selection {
  pointId?: string;
  segId?: string;
  contourId?: string;
}

export default function EditorCanvas({ wb }: { wb: Workbench }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [selection, setSelection] = useState<Selection>({});
  const dragRef = useRef<{ kind: 'point' | 'control'; id: string } | null>(null);
  const draftGlyph: Glyph = wb.draft.glyph;
  // 渲染一律使用求值后的字形（组合字展开/冻结快照），编辑仍作用于草稿
  const glyph: Glyph = wb.viewGlyph;
  const composite = isComposite(draftGlyph);

  // 组合字求值（用于部件分色、锚点与高亮）；普通字为 null
  const evaluation = useMemo(() => {
    if (!composite) return null;
    const all = wb.project.glyphs.some((x) => x.id === draftGlyph.id)
      ? wb.project.glyphs.map((x) => (x.id === draftGlyph.id ? draftGlyph : x))
      : [...wb.project.glyphs, draftGlyph];
    try {
      return evaluateGlyph(draftGlyph.id, all);
    } catch {
      return null;
    }
  }, [composite, draftGlyph, wb.project.glyphs]);

  // 监听容器尺寸
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setSize({ w: el.clientWidth, h: el.clientHeight });
    });
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const view: ViewTransform = useMemo(() => {
    const b = glyphBounds(glyph) ?? { minX: 0, maxX: 1000, minY: 0, maxY: 1000 };
    const designW = Math.max(glyph.advance, b.maxX) - Math.min(0, b.minX);
    const designH = b.maxY - b.minY || 1000;
    const margin = 60;
    const fit = Math.min((size.w - margin * 2) / designW, (size.h - margin * 2) / designH);
    const scale = Math.max(0.05, fit) * wb.zoom;
    const cxDesign = (Math.min(0, b.minX) + Math.max(glyph.advance, b.maxX)) / 2;
    const cyDesign = (b.minY + b.maxY) / 2;
    return {
      scale,
      originX: size.w / 2 - cxDesign * scale,
      originY: size.h / 2 + cyDesign * scale,
    };
  }, [glyph, size, wb.zoom]);

  // 绘制
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = size.w;
    canvas.height = size.h;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, size.w, size.h);

    drawMetricsGuides(ctx, glyph, view);

    // 组合字按部件分色（同一部件的轮廓同色），普通字统一蓝色
    const drawnIsBaked = composite && draftGlyph.storageMode === 'flat' && glyph === draftGlyph && !!draftGlyph.provenance;
    const componentColorOf = (contourId: string): string => {
      if (!evaluation) return 'rgba(37,99,235,0.85)';
      const palette = [
        'rgba(37,99,235,0.85)',
        'rgba(217,119,6,0.85)',
        'rgba(5,150,105,0.85)',
        'rgba(190,24,93,0.85)',
        'rgba(124,58,237,0.85)',
      ];
      // 烘焙稿轮廓 id 与求值不同，先用 provenance 找到所属部件 id
      const componentId = drawnIsBaked ? draftGlyph.provenance![contourId]?.componentId : undefined;
      const idx = componentId
        ? evaluation.placed.findIndex((p) => p.ref.id === componentId)
        : evaluation.placed.findIndex((p) => p.contourIds.includes(contourId));
      return palette[((idx % palette.length) + palette.length) % palette.length]!;
    };

    if (wb.displayMode === 'vector') {
      if (evaluation) {
        // 逐轮廓按部件颜色填充
        for (const contour of glyph.contours) {
          drawGlyphVector(
            ctx,
            { ...glyph, contours: [contour] },
            view,
            { fill: componentColorOf(contour.id), stroke: 'rgba(226,232,240,0.35)', lineWidth: 1 },
          );
        }
      } else {
        drawGlyphVector(ctx, glyph, view, { fill: 'rgba(37,99,235,0.85)', stroke: '#93c5fd', lineWidth: 1.5 });
      }
    } else if (wb.displayMode === 'flat') {
      const flat = flattenGlyph(glyph, view, 0.25);
      drawFlatPolygons(ctx, flat, { fill: 'rgba(37,99,235,0.85)', stroke: '#f59e0b' });
    } else {
      // mask：按所选策略做 non-zero 扫描线；离屏低分辨率栅格居中后放大贴回
      const k = Math.min(size.w, 480) / size.w;
      const w = Math.round(size.w * k);
      const h = Math.round(size.h * k);
      const ox = (size.w - w) / 2;
      const oy = (size.h - h) / 2;
      // 让离屏栅格内部坐标加上 (ox,oy) 后与全幅 view 完全重合
      const sub: ViewTransform = {
        scale: view.scale * k,
        originX: view.originX * k - ox,
        originY: view.originY * k - oy,
      };
      const raster = wb.strategy === 'direct' ? rasterizeDirect(glyph, sub, w, h) : rasterizeFlat(flattenGlyph(glyph, sub, 0.25), w, h);
      // 离屏画布承载 ImageData 再放大贴回
      const off = document.createElement('canvas');
      off.width = w;
      off.height = h;
      drawMask(off.getContext('2d')!, raster);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, ox, (size.h - h) / 2, w, h);
      ctx.restore();
    }

    if (composite) {
      // 组合字：画命名锚点与选中部件高亮，不画可拖拽的点/控制柄
      if (evaluation) {
        const selected = evaluation.placed.find((p) => p.ref.id === wb.selectedComponentId);
        if (selected) {
          let contourIds: Set<string>;
          const drawnIsBaked = draftGlyph.storageMode === 'flat' && glyph === draftGlyph && draftGlyph.provenance;
          if (drawnIsBaked) {
            // 烘焙稿轮廓 id 与求值不同，按 provenance 的 componentId 反查
            contourIds = new Set(
              Object.entries(draftGlyph.provenance!)
                .filter(([, prov]) => prov.componentId === selected.ref.id)
                .map(([cid]) => cid),
            );
          } else {
            contourIds = new Set(selected.contourIds);
          }
          highlightContours(ctx, glyph, contourIds, view);
        }
        drawAnchors(ctx, evaluation.glyph.anchors ?? [], view);
      } else {
        drawAnchors(ctx, draftGlyph.anchors ?? [], view);
      }
    } else {
      drawHandles(ctx, glyph, view, selection);
    }
  }, [glyph, draftGlyph, view, size, wb.displayMode, wb.strategy, selection, composite, evaluation, wb.selectedComponentId]);

  function pickPoint(screen: { x: number; y: number }): string | null {
    let best: { id: string; d: number } | null = null;
    for (const id of Object.keys(glyph.points)) {
      const s = toScreen(view, glyph.points[id]!);
      const d = Math.hypot(s.x - screen.x, s.y - screen.y);
      if (d <= HANDLE_PICK && (!best || d < best.d)) best = { id, d };
    }
    return best?.id ?? null;
  }

  function pickControl(screen: { x: number; y: number }): string | null {
    let best: { id: string; d: number } | null = null;
    for (const c of glyph.contours) {
      for (const seg of c.segments) {
        const s = toScreen(view, seg.c);
        const d = Math.hypot(s.x - screen.x, s.y - screen.y);
        if (d <= HANDLE_PICK && (!best || d < best.d)) best = { id: seg.id, d };
      }
    }
    return best?.id ?? null;
  }

  function pickSegment(screen: { x: number; y: number }): { seg: QuadSeg; contourId: string } | null {
    let best: { seg: QuadSeg; contourId: string; d: number } | null = null;
    for (const c of glyph.contours) {
      for (const seg of c.segments) {
        for (let t = 0.05; t < 1; t += 0.05) {
          const p = model.pointOnSegment(glyph, seg, t);
          const s = toScreen(view, p);
          const d = Math.hypot(s.x - screen.x, s.y - screen.y);
          if (d <= 7 && (!best || d < best.d)) best = { seg, contourId: c.id, d };
        }
      }
    }
    return best ? { seg: best.seg, contourId: best.contourId } : null;
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = canvasRef.current!.getBoundingClientRect();
    const screen = { x: e.clientX - rect.left, y: e.clientY - rect.top };

    // 组合字：轮廓来自部件，不允许直接拖点；点击轮廓选中其所属部件
    if (composite) {
      const hit = pickSegment(screen);
      if (hit && evaluation) {
        let owner;
        if (draftGlyph.storageMode === 'flat' && draftGlyph.provenance && glyph === draftGlyph) {
          const compId = draftGlyph.provenance[hit.contourId]?.componentId;
          owner = evaluation.placed.find((p) => p.ref.id === compId);
        } else {
          owner = evaluation.placed.find((p) => p.contourIds.includes(hit.contourId));
        }
        if (owner) wb.setSelectedComponent(owner.ref.id);
      } else {
        wb.setSelectedComponent(null);
      }
      return;
    }

    const pid = pickPoint(screen);
    if (pid) {
      const contourId = model.findContourOfPoint(glyph, pid) ?? undefined;
      setSelection({ pointId: pid, contourId });
      dragRef.current = { kind: 'point', id: pid };
      wb.beginInteraction();
      canvasRef.current!.setPointerCapture(e.pointerId);
      return;
    }
    const cid = pickControl(screen);
    if (cid) {
      const contourId = glyph.contours.find((c) => c.segments.some((s) => s.id === cid))?.id;
      setSelection({ segId: cid, contourId });
      dragRef.current = { kind: 'control', id: cid };
      wb.beginInteraction();
      canvasRef.current!.setPointerCapture(e.pointerId);
      return;
    }
    const hit = pickSegment(screen);
    if (hit) setSelection({ segId: hit.seg.id, contourId: hit.contourId });
    else setSelection({});
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const rect = canvasRef.current!.getBoundingClientRect();
    const design: Pt = toDesign(view, { x: e.clientX - rect.left, y: e.clientY - rect.top });
    if (drag.kind === 'point') {
      wb.applyInteraction(model.movePoint(wb.draft.glyph, drag.id, design));
    } else {
      wb.applyInteraction(model.moveControl(wb.draft.glyph, drag.id, design));
    }
  }

  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (dragRef.current) {
      wb.endInteraction();
      dragRef.current = null;
      canvasRef.current!.releasePointerCapture(e.pointerId);
    }
  }

  const selectedSeg = selection.segId
    ? glyph.contours.flatMap((c) => c.segments.map((s) => ({ c, s }))).find((x) => x.s.id === selection.segId)
    : null;

  return (
    <div className="canvas-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        style={{ cursor: dragRef.current ? 'grabbing' : 'crosshair' }}
      />
      {selectedSeg && (
        <div style={{ position: 'absolute', top: 10, left: 12, background: 'rgba(30,41,59,0.92)', padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)' }}>
          <div style={{ marginBottom: 6, color: 'var(--muted)' }}>
            选中段 {selectedSeg.s.kind === 'line' ? '（直线）' : '（曲线）'}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              onClick={() => {
                wb.edit((g) => model.splitSegment(g, selectedSeg.c.id, selectedSeg.s.id, 0.5));
                wb.showToast('已在中点拆分（左段保留原段 id）');
              }}
            >
              中点拆分
            </button>
            <button
              className="danger"
              onClick={() => {
                wb.edit((g) => model.deleteVertex(g, selectedSeg.c.id, selectedSeg.s.bId));
                setSelection({});
                wb.showToast('已删除端点并合并相邻段（保持闭合）');
              }}
            >
              删除末端点
            </button>
            <button
              onClick={() => {
                wb.edit((g) => model.reverseContour(g, selectedSeg.c.id));
                wb.showToast('已反转该轮廓绕向');
              }}
            >
              反转轮廓
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
