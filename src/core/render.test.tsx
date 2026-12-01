/**
 * render.test.tsx —— 无浏览器的 React 服务端渲染冒烟。
 * 渲染不依赖 Canvas/IndexedDB 的 SVG 组件，校验真实 Q 曲线路径与样句排版输出。
 */

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import GlyphSvg from '../components/GlyphSvg';
import SampleLine from '../components/SampleLine';
import { makeAnchorDemoGlyphs, makeRing, makeSquare } from './samples';
import { evaluateGlyph, effectiveGlyph, freezeRelease } from './composite';
import { glyphPathData } from './svg';

describe('React 组件服务端渲染', () => {
  it('GlyphSvg 输出含 quadratic 路径与 nonzero 规则', () => {
    const ring = makeRing();
    const html = renderToStaticMarkup(<GlyphSvg glyph={ring} size={96} />);
    expect(html).toContain('<svg');
    expect(html).toContain('fill-rule="nonzero"');
    expect(html).toContain('Q ');
    // 与直接生成的路径数据一致（真实曲线，非折线）
    expect(html).toContain(glyphPathData(ring).slice(0, 20));
  });

  it('SampleLine 按字宽推进渲染多个字形', () => {
    const glyphs = [makeRing('O'), makeSquare('S')];
    const html = renderToStaticMarkup(<SampleLine glyphs={glyphs} text="OS" height={80} />);
    expect(html).toContain('<svg');
    // 两个字形各一条 path
    expect(html.match(/<path/g)?.length).toBe(2);
    // 第二个字形带 translate 推进
    expect(html).toContain('translate(');
  });

  it('环形渲染为两个子路径（外框+内孔）', () => {
    const ring = makeRing();
    const html = renderToStaticMarkup(<GlyphSvg glyph={ring} />);
    // 两个 M（moveto）对应两个独立轮廓
    expect((html.match(/M /g) ?? []).length).toBe(2);
  });
});

describe('组合字求值后渲染', () => {
  it('引用组合字求值为真实 Q 曲线路径，且按显式 advance 排版', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const alpha = glyphs.find((g) => g.name === 'α')!;
    const evaluated = evaluateGlyph(alpha.id, glyphs).glyph;
    expect(evaluated.contours.length).toBeGreaterThan(1);
    const html = renderToStaticMarkup(<GlyphSvg glyph={evaluated} size={96} />);
    expect(html).toContain('fill-rule="nonzero"');
    expect(html).toContain('Q ');
    // 嵌套组合字 κ 也能渲染出多个部件的轮廓
    const kappa = glyphs.find((g) => g.name === 'κ')!;
    const kEv = evaluateGlyph(kappa.id, glyphs).glyph;
    const kHtml = renderToStaticMarkup(<GlyphSvg glyph={kEv} />);
    expect((kHtml.match(/M /g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('样句同时包含普通字与组合字，按各自 advance 推进', () => {
    const glyphs = makeAnchorDemoGlyphs();
    const resolved = glyphs.map((g) => effectiveGlyph(g, glyphs));
    // a 为普通基础字母，α/β/κ 为组合字（κ 嵌套），均在演示集内
    const text = 'aαβκ';
    const html = renderToStaticMarkup(<SampleLine glyphs={resolved} text={text} height={80} />);
    // 4 个字形各一个 path 组
    expect(html.match(/<path/g)?.length).toBe(4);
    expect(html).toContain('translate(');
  });

  it('冻结组合字的快照可独立渲染，且与发布时形状一致', () => {
    const glyphs0 = makeAnchorDemoGlyphs();
    const alpha = glyphs0.find((g) => g.name === 'α')!;
    const frozen = freezeRelease(alpha, glyphs0, 2);
    const html = renderToStaticMarkup(<GlyphSvg glyph={frozen.frozenSnapshot!} />);
    expect(html).toContain('Q ');
    // 快照路径与直接求值结果几何一致（同路径数据）
    const live = evaluateGlyph(alpha.id, glyphs0).glyph;
    expect(glyphPathData(frozen.frozenSnapshot!)).toBe(glyphPathData(live));
  });
});
