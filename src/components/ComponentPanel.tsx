/**
 * ComponentPanel.tsx —— 命名锚点与引用部件编辑面板。
 *
 * 普通字：维护命名锚点（供别的组合字引用）。
 * 组合字：维护常量锚点、按顺序放置的部件引用（源字、自身锚点、目标锚点、
 * 正比例缩放、旋转），切换 ref/flat 存储，查看求值工作量，并冻结发布。
 * 所有非法放置（缺锚点/零缩放/前向依赖/环）由核心层拒绝并经 toast 提示。
 */

import { useMemo, useState } from 'react';
import type { Anchor, ComponentRef, Glyph } from '../core/geometry';
import { evaluateGlyph, isComposite, CompositeError } from '../core/composite';
import type { Workbench } from '../hooks/useWorkbench';

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <div className="section-title">{children}</div>;
}

/** 读取某源字形在当前工程下“可用的锚点名”（组合字取求值后合并锚点） */
function availableAnchorNames(g: Glyph, all: Glyph[]): string[] {
  if (g.anchors && g.anchors.length && !isComposite(g)) return g.anchors.map((a) => a.name);
  try {
    const ev = evaluateGlyph(g.id, all);
    return ev.glyph.anchors?.map((a) => a.name) ?? [];
  } catch {
    return g.anchors?.map((a) => a.name) ?? [];
  }
}

export default function ComponentPanel({ wb }: { wb: Workbench }) {
  const glyph = wb.draft.glyph;
  const composite = isComposite(glyph);
  const frozen = glyph.frozenSnapshot !== undefined;

  // 用草稿替换工程表中的同名已确认字形，保证锚点/部件编辑即时可求值
  const all = useMemo(
    () => wb.project.glyphs.map((x) => (x.id === glyph.id ? glyph : x)),
    [wb.project.glyphs, glyph],
  );

  const placed = useMemo(() => {
    if (!composite) return [];
    try {
      return evaluateGlyph(glyph.id, all).placed;
    } catch (e) {
      return null;
    }
  }, [composite, glyph, all]);

  return (
    <div>
      {wb.navDepth > 0 && (
        <div className="check-card pass" style={{ marginBottom: 10 }}>
          <strong>正在编辑部件源字</strong>
          <div style={{ color: 'var(--muted)', fontSize: 11, margin: '4px 0 8px' }}>
            在源字处修改基础笔画并“确认版本”，再返回；组合字会沿引用自动更新，返回后保持原部件选择。
          </div>
          <button className="primary" style={{ width: '100%' }} onClick={wb.backFromSource}>
            ← 返回组合字（恢复部件选择）
          </button>
        </div>
      )}

      {frozen && (
        <div className="check-card fail" style={{ marginBottom: 10 }}>
          <strong>已冻结发布 R{glyph.frozenRelease}</strong>
          <div style={{ color: 'var(--muted)', fontSize: 11, margin: '4px 0 8px' }}>
            样句/导出/重开均还原发布快照，源字之后的修改不再影响本稿。
          </div>
          <button style={{ width: '100%' }} onClick={wb.unfreezeCurrent}>
            解除冻结（重新跟随源字）
          </button>
        </div>
      )}

      <SectionLabel>命名锚点{composite ? '（组合字常量锚点）' : ''}</SectionLabel>
      <AnchorEditor wb={wb} glyph={glyph} disabled={frozen} />

      {composite && (
        <>
          <SectionLabel>引用部件（按放置顺序，后者可引用前者锚点）</SectionLabel>
          {placed === null ? (
            <div className="check-card fail">
              当前引用无法求值（缺锚点/悬空/成环），请检查下方部件后再确认。
            </div>
          ) : (
            placed.map((p, i) => {
              const source = all.find((g) => g.id === p.ref.sourceGlyphId);
              const active = wb.selectedComponentId === p.ref.id;
              return (
                <div
                  key={p.ref.id}
                  className={`check-card ${active ? 'pass' : ''}`}
                  style={{ padding: 8, marginBottom: 6, cursor: 'pointer', outline: active ? '1px solid var(--accent)' : 'none' }}
                  onClick={() => wb.setSelectedComponent(p.ref.id)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <strong>
                      #{i + 1} {source?.name ?? '?'}
                    </strong>
                    <span className="pill ok" title="仿射行列式为正，无反射，孔洞绕数保持">
                      det {(p.matrix.a * p.matrix.d - p.matrix.b * p.matrix.c).toFixed(3)}&gt;0
                    </span>
                  </div>
                  <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 4, lineHeight: 1.6 }}>
                    自身锚点 <b>{p.ref.sourceAnchor}</b> → 目标{' '}
                    {p.ref.target.kind === 'const'
                      ? `常量“${p.ref.target.anchor}”(${p.targetPt.x.toFixed(0)},${p.targetPt.y.toFixed(0)})`
                      : `部件 ${p.ref.target.componentId.slice(0, 8)} 的“${p.ref.target.anchor}”`}
                    <br />
                    缩放 {p.ref.scale.toFixed(2)} · 旋转 {((p.ref.rotation * 180) / Math.PI).toFixed(1)}°
                  </div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        wb.jumpToSource(p.ref.sourceGlyphId, p.ref.id);
                      }}
                    >
                      跳到源字编辑
                    </button>
                    <button
                      className="danger"
                      onClick={(e) => {
                        e.stopPropagation();
                        wb.deleteComponentRef(p.ref.id);
                      }}
                    >
                      移除部件
                    </button>
                  </div>
                </div>
              );
            })
          )}

          <AddComponentForm wb={wb} glyph={glyph} all={all} disabled={frozen} />

          <SectionLabel>存储方式与发布</SectionLabel>
          <div className="check-card">
            <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 6 }}>
              当前：{glyph.storageMode === 'flat' ? 'flat 展开保存（带来源，打开即画）' : 'ref 仅引用（使用时求值）'}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <button onClick={wb.bakeCurrent}>展开为 flat（保留来源）</button>
              <button onClick={wb.switchCurrentToRef}>切回仅引用 ref</button>
            </div>
            <button style={{ width: '100%', marginTop: 6 }} onClick={wb.refreshAllBaked}>
              重展开全部受影响 flat 副本
            </button>
            <button className="primary" style={{ width: '100%', marginTop: 6 }} onClick={wb.freezeCurrent} disabled={frozen}>
              冻结发布版本
            </button>
          </div>

          {wb.evalStats && (
            <>
              <SectionLabel>求值工作量（最近一次）</SectionLabel>
              <table className="stat-table">
                <tbody>
                  <tr>
                    <th>部件实例求值</th>
                    <td>{wb.evalStats.componentEvaluations}</td>
                    <th>源字查找</th>
                    <td>{wb.evalStats.sourceLookups}</td>
                  </tr>
                  <tr>
                    <th>嵌套深度</th>
                    <td>{wb.evalStats.maxDepth}</td>
                    <th>产出轮廓</th>
                    <td>{wb.evalStats.contoursOut}</td>
                  </tr>
                </tbody>
              </table>
            </>
          )}
        </>
      )}
    </div>
  );
}

function AnchorEditor({ wb, glyph, disabled }: { wb: Workbench; glyph: Glyph; disabled: boolean }) {
  const [name, setName] = useState('top');
  const [x, setX] = useState(200);
  const [y, setY] = useState(700);
  return (
    <div className="check-card">
      {(glyph.anchors ?? []).length === 0 && <div style={{ color: 'var(--muted)', fontSize: 11 }}>暂无锚点</div>}
      {(glyph.anchors ?? []).map((a) => (
        <div key={a.name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '3px 0' }}>
          <span>
            <b>{a.name}</b>{' '}
            <span style={{ color: 'var(--muted)' }}>
              ({a.x}, {a.y})
            </span>
          </span>
          {!disabled && (
            <button className="danger" onClick={() => wb.removeAnchor(a.name)}>
              删
            </button>
          )}
        </div>
      ))}
      {!disabled && (
        <div style={{ marginTop: 8, borderTop: '1px solid var(--border)', paddingTop: 8 }}>
          <div className="field">
            <label>锚点名</label>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <div className="field">
              <label>x</label>
              <input type="number" value={x} onChange={(e) => setX(Number(e.target.value))} />
            </div>
            <div className="field">
              <label>y</label>
              <input type="number" value={y} onChange={(e) => setY(Number(e.target.value))} />
            </div>
          </div>
          <button
            style={{ width: '100%' }}
            onClick={() => {
              if (!name.trim()) return wb.showToast('锚点名不能为空');
              wb.addAnchor({ name: name.trim(), x, y } satisfies Anchor);
            }}
          >
            增加/更新锚点
          </button>
        </div>
      )}
    </div>
  );
}

function AddComponentForm({
  wb,
  glyph,
  all,
  disabled,
}: {
  wb: Workbench;
  glyph: Glyph;
  all: Glyph[];
  disabled: boolean;
}) {
  const candidates = all.filter((g) => g.id !== glyph.id);
  const [sourceId, setSourceId] = useState(candidates[0]?.id ?? '');
  const [scale, setScale] = useState(1);
  const [rotationDeg, setRotationDeg] = useState(0);
  const [targetKind, setTargetKind] = useState<'const' | 'component'>('const');

  const source = all.find((g) => g.id === sourceId);
  const sourceAnchorNames = source ? availableAnchorNames(source, all) : [];
  const [sourceAnchor, setSourceAnchor] = useState('');
  const [targetAnchor, setTargetAnchor] = useState(glyph.anchors?.[0]?.name ?? '');
  const [targetComponentId, setTargetComponentId] = useState(glyph.components?.[0]?.id ?? '');

  const effectiveSourceAnchor = sourceAnchor || sourceAnchorNames[0] || '';
  const earlierComponents = glyph.components ?? [];

  const submit = () => {
    if (!source) return wb.showToast('请选择源字形');
    if (!effectiveSourceAnchor) return wb.showToast('源字没有可用锚点');
    const ref: Omit<ComponentRef, 'id'> = {
      sourceGlyphId: source.id,
      scale,
      rotation: (rotationDeg * Math.PI) / 180,
      sourceAnchor: effectiveSourceAnchor,
      target:
        targetKind === 'const'
          ? { kind: 'const', anchor: targetAnchor }
          : { kind: 'component', componentId: targetComponentId, anchor: targetAnchor },
    };
    try {
      wb.addComponentRef(ref);
    } catch (e) {
      wb.showToast(`已拒绝：${(e as CompositeError).message}`);
    }
  };

  if (disabled) return null;

  return (
    <div className="check-card">
      <strong>添加引用部件</strong>
      <div className="field" style={{ marginTop: 8 }}>
        <label>源字形（普通轮廓字或已有组合字）</label>
        <select
          value={sourceId}
          onChange={(e) => {
            setSourceId(e.target.value);
            const s = all.find((g) => g.id === e.target.value);
            setSourceAnchor(s ? availableAnchorNames(s, all)[0] ?? '' : '');
          }}
        >
          {candidates.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
              {isComposite(g) ? '（组合字）' : ''}
              {g.frozenSnapshot ? '（已冻结）' : ''}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label>部件自身锚点（源字）</label>
        <select value={effectiveSourceAnchor} onChange={(e) => setSourceAnchor(e.target.value)}>
          {sourceAnchorNames.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label>目标锚点类型</label>
        <select value={targetKind} onChange={(e) => setTargetKind(e.target.value as 'const' | 'component')}>
          <option value="const">组合字常量锚点</option>
          <option value="component" disabled={earlierComponents.length === 0}>
            已放置部件的导出锚点
          </option>
        </select>
      </div>
      {targetKind === 'const' ? (
        <div className="field">
          <label>常量目标锚点</label>
          <select value={targetAnchor} onChange={(e) => setTargetAnchor(e.target.value)}>
            {(glyph.anchors ?? []).map((a) => (
              <option key={a.name} value={a.name}>
                {a.name} ({a.x},{a.y})
              </option>
            ))}
          </select>
        </div>
      ) : (
        <>
          <div className="field">
            <label>目标部件（仅更早放置）</label>
            <select value={targetComponentId} onChange={(e) => setTargetComponentId(e.target.value)}>
              {earlierComponents.map((r, i) => (
                <option key={r.id} value={r.id}>
                  #{i + 1} {all.find((g) => g.id === r.sourceGlyphId)?.name ?? ''}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>该部件导出锚点名</label>
            <input value={targetAnchor} onChange={(e) => setTargetAnchor(e.target.value)} placeholder="如 top / base" />
          </div>
        </>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <div className="field">
          <label>正比例缩放（&gt;0）</label>
          <input type="number" step={0.05} value={scale} onChange={(e) => setScale(Number(e.target.value))} />
        </div>
        <div className="field">
          <label>旋转（度）</label>
          <input type="number" step={5} value={rotationDeg} onChange={(e) => setRotationDeg(Number(e.target.value))} />
        </div>
      </div>
      <button className="primary" style={{ width: '100%' }} onClick={submit}>
        放置部件（非法会被拒绝）
      </button>
    </div>
  );
}
