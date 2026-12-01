/**
 * GlyphList.tsx —— 左侧字形列表（已确认版本 + 草稿脏标记）。
 * 组合字与冻结稿用徽标区分；缩略图统一绘制求值后的形状。
 */

import { useState } from 'react';
import type { Glyph } from '../core/geometry';
import type { Workbench } from '../hooks/useWorkbench';
import { isComposite } from '../core/composite';
import GlyphSvg from './GlyphSvg';

export default function GlyphList({ wb }: { wb: Workbench }) {
  const [name, setName] = useState('');
  return (
    <div className="sidebar">
      <div className="section-title">字形（已确认版本）</div>
      {wb.project.glyphs.map((g) => {
        const isActive = g.id === wb.selectedId;
        const isDirty = isActive && wb.draft.dirty;
        const shown = wb.resolveConfirmed(g);
        return (
          <div
            key={g.id}
            className={`glyph-item ${isActive ? 'active' : ''}`}
            onClick={() => wb.selectGlyph(g.id)}
          >
            <GlyphSvg glyph={shown} size={84} />
            <div className="meta">
              {g.name || '(无名)'} · v{g.version}
              {isComposite(g) && <span className="badge comp">组合</span>}
              {g.storageMode === 'flat' && <span className="badge flat">flat</span>}
              {g.frozenSnapshot !== undefined && <span className="badge frozen">冻结R{g.frozenRelease}</span>}
              {isDirty && <span className="dirty-dot"> ●未确认</span>}
            </div>
          </div>
        );
      })}

      <div className="section-title">新建字形</div>
      <div className="field">
        <input
          value={name}
          maxLength={2}
          placeholder="输入 1 个字符名"
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <button
        style={{ width: '100%' }}
        onClick={() => {
          wb.addGlyph(name.trim());
          setName('');
        }}
      >
        + 空白轮廓字
      </button>
      <button
        style={{ width: '100%', marginTop: 8 }}
        onClick={() => {
          wb.addComposite(name.trim());
          setName('');
        }}
      >
        + 空白组合字（锚点/部件）
      </button>
      <button
        className="danger"
        style={{ width: '100%', marginTop: 8 }}
        onClick={() => {
          const target: Glyph | undefined = wb.project.glyphs.find((g) => g.id === wb.selectedId);
          if (!target) return;
          if (confirm(`删除字形 ${target.name}？被引用的字形会先列出使用处并拒绝删除。`)) {
            wb.deleteGlyph(wb.selectedId);
          }
        }}
        disabled={wb.project.glyphs.length <= 1}
      >
        删除当前字形
      </button>
    </div>
  );
}
