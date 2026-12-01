# 字形工作台 Glyph Workbench

浏览器端的招牌字形设计工作台：把手绘风格的几何字形做成**可反复改笔画、排成词组、交给印刷方的矢量稿**。
纯前端应用（React + TypeScript + Canvas + SVG + IndexedDB），不生成系统字体、无后端、无登录账号。

- 设计空间 **y 轴向上为正**；每个轮廓 = 显式起点 + 首尾相接的**二次贝塞尔段**，直线用“控制点=两端中点”表示。
- 允许多轮廓重叠/嵌套，填充统一按 **非零绕数（non-zero winding）**；反向内轮廓形成孔洞。
- 相邻段**共用同一个端点 id**，移动端点不会留细缝；拆分/删除保持闭合与**稳定段身份**；零面积轮廓不能发布。
- 两种光栅化策略共用同一轮廓与 non-zero 规则：**直接法**（逐行对二次曲线求根）与**折线法**（受误差约束的自适应细分）。
- 导出保留**真实二次曲线（SVG `Q` 指令）**，不是放大的截图；工程可存 IndexedDB、可导出/导入 JSON。
- **命名锚点 + 引用部件 + 组合字**：一个部件是另一字形（普通轮廓字或已有组合字）经正比例缩放、旋转、平移的实例；
  改一次基础笔画，沿引用链的全部组合字跟着变。引用既可指向普通轮廓字，也可指向已有组合字，**禁止成环**。
- 部件用自身锚点对齐组合字目标锚点（先缩放旋转、再解平移使两点重合）；变换**行列式恒为正**，零/负缩放与反射被拒绝；
  目标锚点只来自组合字常量坐标或已放置部件，**前向依赖、缺锚点明确拒绝**；字宽由组合字显式指定，不随部件包围盒变化。
- 组合字支持 **ref（仅引用、使用时递归求值）** 与 **flat（保存时展开、保留来源 provenance）** 两种存储，并可**冻结发布版本**：
  冻结后源字再改，样句/导出/旧稿重开始终还原发布快照。

## 技术栈

| 关注点 | 选型 |
| --- | --- |
| 框架/语言 | React 18 + TypeScript 5（strict） |
| 构建/开发 | Vite 5 |
| 画布 | Canvas 2D（`quadraticCurveTo` + ImageData 扫描线掩码） |
| 矢量 | 内联 SVG 与 `.svg` 文件导出（真实 Q 曲线 + `fill-rule="nonzero"`） |
| 持久化 | IndexedDB（库 `glyph-workbench`，对象库 `projects`） |
| 测试 | Vitest（几何/光栅化/模型 23 例 + 组合字锚点部件 24 例 + 工程冻结 5 例 + React SSR 6 例，共 58 例） |

## 本地启动

需要 Node 22（容器内固定 `/opt/node-22/bin/node`）。依赖走 npmmirror 镜像。

```bash
# 1. 安装依赖（若默认 npm 缓存目录无写权限，可指定临时缓存，见下）
npm install
#   备用：npm_config_cache=/tmp/npm-cache npm install

# 2. 开发服务器（默认 http://localhost:8000 ，监听 0.0.0.0）
npm run dev

# 3. 生产构建（先 tsc 类型检查，再 vite 打包到 dist/）
npm run build

# 4. 本地预览生产产物
npm run preview          # http://localhost:8000

# 5. 单元测试
npm test
```

### Docker / Compose 一键启动

交付物包含可一键启动的 `Dockerfile`（多阶段：Node 构建 → nginx 托管静态文件）与 `docker-compose.yml`。

```bash
docker compose up --build
# 打开 http://localhost:8000
```

> 当前隔离容器内没有 Docker 守护进程，无法在此执行 `docker build`；
> 但容器内等价的构建步骤 `npm run build` 已实际通过（见“验证记录”）。Dockerfile 仅用标准 `node:22-alpine` 与 `nginx:alpine` 镜像。

## 测试账号

本应用是**纯本地前端工具，没有账号/鉴权系统**，打开即用，数据保存在浏览器自身的 IndexedDB 中，不涉及服务端账号。

## 功能与需求对照

| 需求 | 实现位置 |
| --- | --- |
| y 向上设计空间、显式起点、首尾相接二次段、直线中点控制 | `src/core/geometry.ts` |
| 多轮廓重叠/嵌套、non-zero 填充、反向内轮廓成孔 | `src/core/rasterize.ts` |
| 共用端点、移动无细缝、拆分/删除保持闭合与段身份 | `src/core/model.ts` |
| 零面积/未闭合轮廓不能发布 | `model.validateForPublish` |
| 直接法逐采样位置求根；折线法自适应细分 | `rasterizeDirect` / `flattenGlyph` |
| 细分偏差 ≤ 当前显示坐标 0.25px、多点采样（非只查两端） | `src/core/flatten.ts` |
| 放大后重新细分；保持孔洞/相交，窄孔消失则继续细分，否则标未完成 | `flattenGlyph` + `checkTopology`（`CheckPanel` 自适应收紧 0.25→0.03） |
| 两策略同一 non-zero 规则；半开区间；切触不额外改绕数 | `halfOpenHit` / `splitAtYExtrema` + 切触专项测试 |
| Canvas 与 SVG 轴向变换一致 | `src/core/transform.ts`（`matrix(s 0 0 -s ox oy)`） |
| 外 CCW 内 CW 环形字样；反转内框孔填实 | `samples.makeRing` + `CheckPanel`③ |
| 控制点拉出端点包围盒，真实曲线极值定边界 | `geometry.segBounds/glyphBounds` + `samples.makeCurvedDiamond` + `CheckPanel`④ |
| 样句按字宽推进、非包围盒紧拼；负边距笔画伸出推进框 | `SampleLine.tsx`、`svg.exportLineSvg` |
| 左边距=minX（改则整体平移、字宽不变）；右边距=advance−maxX（仅改字宽） | `model.setLeftSideBearing/setRightSideBearing` |
| 编辑/缩放/样句/导出共用已确认版本；撤销恢复段身份与边距 | `src/core/project.ts`、`useWorkbench.ts` |
| 小字号与放大预览的孔/边缘/求值工作量可检查 | `SamplePanel` + `CheckPanel`①② |
| 保存再开不改变填充或曲线 | IndexedDB 结构化克隆（真实曲线原样落盘） |
| 导出 SVG 真实曲线 + 工程文件 | `src/core/svg.ts`、`src/core/storage.ts` |
| 命名锚点；部件=另一字形的正比例缩放+旋转+平移，可指向普通字或组合字 | `geometry.Anchor/ComponentRef`、`composite.evaluateGlyph` |
| 先缩放旋转再解平移使锚点重合；(200,700)/(0,0) 平移结论与旋转后仍重合 | `composite.solveMatrix`（`composite.test.ts` 锚点对齐组） |
| 变换行列式为正；零/负缩放、反射拒绝，保护孔洞绕数 | `composite.solveMatrix`（`INVALID_SCALE/BAD_DETERMINANT`） |
| 目标锚点仅来自常量或已放置部件；前向依赖/缺锚点明确拒绝 | `validateComponentRef`/`resolveTargetPt`（`FORWARD_REF/MISSING_ANCHOR`） |
| 引用不许成环（自引用/双字环/三字环） | `composite.detectCycle`/`assertNoCycle`（`CYCLE`） |
| 字宽显式指定，不随部件包围盒变化 | 求值结果沿用组合字 `advance`（专测覆盖） |
| ref 仅引用使用时求值；flat 保存时展开且保留来源 provenance | `composite.bakeComposite/switchToRefStorage/effectiveGlyph` |
| 基础字改一笔，全部受影响 flat 副本沿链重展开（含工作量） | `refreshBakedDependents` + 确认时联动 |
| 十个共享基础字组合字 + 一个嵌套引用带重音字，改锚点整链更新 | `samples.makeAnchorDemoGlyphs`（嵌套链专测） |
| 画布跳源字编辑、返回保持部件选择；撤销引用替换恢复锚点关系 | `useWorkbench.jumpToSource/backFromSource`、`replaceComponent` |
| 删除被引用字先列使用处，不留悬空轮廓 | `usageReport/collectDependents` + `useWorkbench.deleteGlyph` 拦截 |
| 冻结发布版本，改源字后样句与旧稿重开仍还原发布形状 | `project.publishFreeze`、`composite.freezeRelease/effectiveGlyph` |
| v1 旧工程迁移与新字段持久化往返 | `storage.projectFromJson`、`project.test.ts` |

### 内置几何字样

启动即载入基础字样（`src/core/samples.ts`，1000 单位字身、基线 y=0）：

- `O` 圆环：外框逆时针 CCW + 内框顺时针 CW，默认带孔；
- `■` 实心方框：单 CCW 直线环（直线段控制点为中点）；
- `◇` 曲线菱形：控制点外推到端点包围盒之外，用于验证真实极值决定边界；
- `8` 双环相叠：两个部分重叠的 CCW 圆，验证重叠区 non-zero 仍填充。

圆弧用 4 段二次贝塞尔近似，控制系数 q = √2 − 0.5 ≈ 0.9142，使每段中点精确落在圆弧上。

### 锚点 / 部件 / 组合字演示集

工程还内置一套锚点演示数据（`makeAnchorDemoGlyphs`）：

- 基础字母 `a`：带命名锚点 `top=(200,700)`、`base`、`center`；
- 5 个重音部件（尖重音 ´、钝重音 `、折重音 ˆ、分音符 ¨、波浪 ~）：各自带底锚 `base=(0,0)`；
- **十个共享同一基础字母的组合字 `α…κ`**：每个由「基础字母 + 重音」两个部件对齐到组合字常量锚点
  `origin=(200,700)` 构成，缩放/旋转各不相同；其中部分用 flat 展开保存、其余用 ref 仅引用保存；
- 末尾的 `κ` **嵌套引用带重音组合字 `α`**（引用可指向已有组合字），演示整条引用链。

## 命名锚点与引用部件（组合字）

核心实现见 `src/core/composite.ts`，数据结构见 `geometry.ts` 的 `Anchor / ComponentRef / Provenance / AffineMatrix`。

**对齐数学。** 部件变换是“正比例缩放 `s` → 旋转 `θ` → 平移 `t`”。先构造线性矩阵
`Mlr = s·[cosθ −sinθ; sinθ cosθ]`（行列式 `s²>0`），再令部件自身锚点 `P` 与目标锚点 `Q` 重合，解出

```
t = Q − Mlr·P
```

因此当 `P=(0,0)`、`Q=(200,700)`、`s=1,θ=0` 时平移恰为 `(200,700)`；旋转任意角度后，底锚经完整变换仍精确落在
`Q`（单测逐角度验证）。最终仿射行列式必须为正，零/负缩放与任何反射都被拒绝，避免反射反转孔洞绕数。

**目标锚点与放置顺序。** 目标锚点只允许是组合字自身的**常量锚点**（`target.kind='const'`）或**更早放置部件**
导出的锚点（`target.kind='component'`）。引用尚未放置部件即前向依赖，与缺锚点、循环引用（含自引用）一样，
在放置/编辑时由 `validateComponentRef` 明确拒绝并返回错误码（`FORWARD_REF / MISSING_ANCHOR / CYCLE / INVALID_SCALE`）。
组合字求值后会把自身常量锚点与各部件导出锚点合并，供更上层组合字嵌套引用。

**两种存储与来源。**

- `ref`：只存部件引用，使用时递归求值，副本最少；嵌套组合与长样句可共享 `Map` 缓存减少重复求值。
- `flat`：保存时把部件轮廓展开烘焙进字形，初次打开直接画；每条轮廓带 `provenance`（来源部件、源字形、
  烘焙时版本与矩阵），引用本身也保留。基础字确认后，`refreshBakedDependents` 沿依赖图把所有受影响 flat 副本
  重新展开（已冻结稿跳过），并返回受影响字形列表与实际工作量（部件求值数、深度、轮廓/端点数）。

**字宽。** 组合字 `advance` 由用户显式给定，求值与展开都不随部件包围盒改动（单测验证放大部件字宽不变）。

**冻结发布。** `freezeRelease` 把当前求值形状固化为自包含快照（脱离部件引用），分配递增发布号并登记台账。
此后改源字，样句/导出/重开都经 `effectiveGlyph` 还原快照；即使源字被移除，旧稿仍可独立绘制，不留悬空。
删除被引用字前 `usageReport` 先列出直接与传递使用处，UI 直接拦截删除，杜绝悬空轮廓。

**画布联动。** 组合字在画布按部件分色、画命名锚点，点击轮廓即选中所属部件；可从部件“跳到源字编辑”，
返回后自动恢复原部件选择（导航栈）。替换部件缩放/旋转等编辑全部进入草稿撤销栈，撤销即用旧引用再次替换、
恢复原锚点关系。

## 两种光栅化策略

- **直接法 `direct`**：帧首把每条二次段在 y 极值处切成 y 单调片（切触一分为二），每个像素行对命中的单调片解 `B(t).y = y` 的二次方程。求根每行重复进行，不缓存跨字号几何。工作量指标 = 求根调用次数。
- **折线法 `flat`**：de Casteljau 递归细分，二次曲线到弦的最大偏差有解析值 `0.5·|C−M|`（恰在 t=0.5），并额外采样 t=0.25/0.5/0.75 复核；偏差 ≤0.25px 才停止。折线几何只在当前字号有效，**放大后以新缩放重新细分**。工作量指标 = 边区间判定次数。

两者都用同一套半开区间扫描线：有向边仅在 `min(y) ≤ 扫描y < max(y)` 命中，端点/极值行不重复计数；切触点两片贡献一正一负互相抵消。`CheckPanel` 并排放出两套掩码与工作量，并断言差异（若有）只出现在轮廓边缘像素。

### 拓扑保持与“未完成”标记

`checkTopology` 用**对原始曲线直接求根**作为真值，校验折线的：① 每轮廓面积符号与面积比（窄孔塌缩会被抓住）；② 轮廓间嵌套关系。
`CheckPanel` 在 0.25px 不满足时自动收紧到 0.125/0.0625/0.03 继续细分；深度上限（24）耗尽仍不达标则明确显示“未完成”，不会静默通过。

## 验证记录（实际执行过的验证）

以下命令均在本容器内实际执行：

1. **类型检查**：`./node_modules/.bin/tsc -b` 通过，无错误（`strict` + `noUncheckedIndexedAccess`）。
2. **单元测试**：`npm test` → **4 个测试文件、58 个用例全部通过**。其中：
   - 原有几何/光栅化/模型 23 例：环形外 CCW 内 CW、闭合性、圆弧中点落在半径上；non-zero 孔洞、反转内框填实、
     双策略掩码；切触行半开区间与逐点绕数逐像素一致；细分误差 ≤0.25px、放大重新细分、拓扑/嵌套保持；
     移动端点无细缝、拆分保留原段 id、删除合并后仍闭合、撤销恢复段身份与度量；边距/字宽、真实极值、零面积拦截、SVG Q/nonzero。
   - **组合字 24 例（`composite.test.ts`）**：(200,700)/(0,0) 未旋转平移恰为 (200,700)；多角度旋转后底锚仍精确重合、
     行列式=scale²>0；零/负缩放拒绝；缺源锚点/缺常量目标锚点/前向依赖/自引用/双字环/悬空各给出错误码；
     十个共享基础字组合字与 κ 嵌套链求值、改基础锚点整链更新；ref 缓存；flat provenance、改基础笔画后受影响副本
     重展开（≥3 个）且 ref 不被展开；删除前 usageReport 列直接/传递使用处；撤销引用替换恢复锚点关系；
     冻结后改源字 effectiveGlyph 仍还原快照、快照自包含无悬空；放大部件字宽不变；求值合并锚点可继续嵌套。
   - **工程/持久化 5 例（`project.test.ts`）**：FORMAT_VERSION=2 与发布台账默认值；v1 旧工程导入补字段；
     JSON 往返保留锚点/部件/来源/冻结快照；冻结发布号递增登记、解冻保留台账；冻结不存在字形报错。
   - **React SSR 6 例（`render.test.tsx`）**：原 3 例 + 组合字求值为真实 Q 曲线、普通字与组合字混合样句按 advance
     推进、冻结快照路径与发布时求值完全一致。
3. **生产构建**：`npm run build` 成功，53 模块，产出 `dist/`（JS 213.33 KB / gzip 71.31 KB，CSS 4.80 KB）。
4. **开发服务器冒烟**：`vite --host 0.0.0.0 --port 8000` 启动后，`/`、`/src/App.tsx`、`/src/components/EditorCanvas.tsx`、
   `/src/components/ComponentPanel.tsx`、`/src/core/composite.ts` 等经 Vite 按需编译均返回 HTTP 200，日志无错误。
5. **React 渲染冒烟**：用 `react-dom/server` 服务端渲染 `GlyphSvg`/`SampleLine`，断言输出真实 `Q` 路径、
   `fill-rule="nonzero"`、按字宽 `translate` 推进，以及组合字/冻结快照的路径一致性（6 例）。
6. **导出物人工核对**：实际打印导出 SVG，确认使用 `matrix(1 0 0 -1 …)` 与 Canvas 同向翻转、路径为真实 Q 曲线；
   曲线菱形真实包围盒（如 maxX≈866.23）确实超出端点包围盒（860）。

> 未执行：容器内无浏览器/Docker 守护进程，因此未做真实浏览器像素截图与 `docker build`；Canvas/IDB 相关逻辑由核心模块单测与 SSR 冒烟覆盖，Dockerfile 的构建步骤与已验证的 `npm run build` 完全一致。

## 目录结构

```
src/
  core/            纯逻辑层（无 React，可单测）
    geometry.ts    二次贝塞尔、包围盒、Green 面积、绕向、闭合、拆分/合并、锚点/部件/仿射矩阵类型
    transform.ts   y 向上设计空间 → 屏幕/SVG 的统一轴向变换
    flatten.ts     0.25px 误差自适应折线细分
    rasterize.ts   non-zero 扫描线（直接法/折线法）、半开区间、拓扑校验
    model.ts       稳定 id 的编辑操作、度量、发布校验
    composite.ts   锚点对齐求解、部件求值/展开/来源、环与前向依赖检测、依赖图、冻结快照
    samples.ts     内置几何字样 + 锚点/部件/十个组合字演示集
    project.ts     工程、草稿/已确认版本、撤销重做、发布冻结台账
    storage.ts     IndexedDB 与工程 JSON 导入导出（v1 兼容）
    svg.ts         真实曲线 SVG 导出
    canvasRender.ts Canvas 矢量/折线/掩码/控制柄/锚点/部件高亮绘制
  components/       React UI（编辑画布、字形列表、度量、锚点部件、样句、自检、导出）
  hooks/useWorkbench.ts  全局状态与动作（求值缓存、跳转返回栈、删除拦截、冻结）
```
