# Live2D 式数据驱动角色与编辑器方案 v1

> 状态：规划稿（2026-12-31），取代此前《数据驱动动作与骨骼动画方案-v1》的骨骼/关键帧动作包思路。
> 本文回答两件事：**运行时如何用数据驱动分层 2D 角色的网格变形**，以及**编辑器按什么路线逐步具备 Live2D 式建模/动作/表情/物理制作能力**。

## 1. 目标与边界

### 1.1 目标

把角色拆成多张分层 2D 图片，每层建立三角网格（ArtMesh）；给网格/变形器绑定参数与关键形（Keyform）；运行时不改变底层代码，仅靠数据完成：

- **转头**：头部/脸部网格在 `headAngleX` / `headAngleY` / `headAngleZ` 参数下发生网格变形与旋转，五官按父级变形器联动；
- **眨眼**：`eyeOpenLeft` / `eyeOpenRight` 参数驱动眼部网格或贴图区域闭合，运行时自动眨眼；
- **张嘴**：`mouthOpen` 参数驱动嘴部网格变形，运行时由 TTS 说话状态做口型同步（Lip Sync）；
- **呼吸**：`breath` 参数在待机动作（Idle Motion）中循环，带动身体网格起伏；
- **头发摆动**：物理系统（Physics）接收头部/身体参数作为输入，通过弹簧-阻尼模型实时输出 `hairSway*` 参数，驱动头发变形器；
- **动作与表演**：动作（Motion）就是“参数关键帧时间轴 + 事件”；表情（Expression）是参数预设；演出候选池、台词、调参仍由现有演出系统驱动，动作 ID 解析到模型里的 Motion。

最终工作流：

```
编辑器制作角色模型（分层图片 → 网格 → 变形器 → 参数/关键形 → 动作/表情/物理）
        ↓ 导出 model.json + textures/*.png
桌面端加载模型包 → 参数求值 → 顶点变形 → Phaser Mesh2D 渲染
        ↓
聊天/表演指令/待机/语音驱动参数与动作，全部无需改代码
```

### 1.2 当前阶段（M1）优先做运行时

编辑器从现有“切帧 + 演出配置”成长到完整的 Live2D 式编辑器需要较长周期。因此：

- **当前先实现数据驱动的运行时与数据契约**（第 3~5 章及第 7 章的 R-01~R-08），可使用手工编写的示例模型包验证整条链路；没有模型包时继续回退到现有图集/程序化占位角色。
- 编辑器按第 6 章 E-01~E-32 分阶段开发，每完成一阶段就能接管对应的手工配置工作；模型包格式在 1.x 内向后兼容，**不要求编辑器先完成**。
- 现有 26 个程序化动作、`detectPerformanceCommand`、待机素材等保留为“无模型包”时的降级路径，也是默认演示的兜底；模型包加载后由模型动作接管表演。

### 1.3 非目标（v1 不做）

- 不做完整物理引擎（刚体/碰撞），只做参数驱动的弹簧-阻尼摆动；
- 不做 3D 骨骼、IK、皮肤权重；
- 不做 PSD 直接解析为可用模型（PSD 图层导入列为后续增强，首版以多张 PNG 分层导入为主）；
- 不做模型包跨角色继承/引用、自定义着色器、动画曲线 Bezier 手调（关键帧只提供常用缓动函数）；
- 不做多模型同时渲染（一次只加载一个当前角色模型，后续可扩展模型选择）。

---

## 2. 总体架构

### 2.1 分层

```
packages/types        CharacterModel 文档类型、IPC 契约
packages/core         [纯函数/纯状态] 校验、参数求值、关键形插值、变形器数学、
                      动作/表情混合、物理积分、眨眼/口型曲线（零 Electron/Phaser）
packages/phaser       CharacterModelRuntime：驱动参数 → 调 core 求顶点 → 写 Mesh2D；
                      与 PetScene/PetController/PerformanceRuntime 对接
apps/desktop/main     模型包目录解析、读取与校验、图片 dataURL、IPC/重载广播
apps/desktop/renderer PetWindow 接入模型包；模型不可用时回退图集/占位角色
apps/editor           「角色模型」模块：分层导入、网格/变形器/参数关键形/动作/表情/物理编辑；
                      预览用自研 WebGL2 网格渲染（复用 @deskbuddy/core 求值，不引入 Phaser）
plugins/pet-expression、agent-host 动态动作目录接入
```

**依赖边界保持不变**：核心数学与状态全部放 `packages/core`，编辑器与桌面运行时共用同一份求值代码，保证“编辑器里看到的姿势 = 桌面端渲染的姿势”。编辑器不 import Phaser；React 不 import Phaser。新增 IPC 同步更新 `channels.ts`、`ipc.ts`、preload 与 `@deskbuddy/types`。

### 2.2 运行时数据流

```
时间 delta + 输入事件（动作/表情/说话/物理）
  → 参数层混合（默认值 → 待机动作 → 表情 → 当前动作 → 口型/眨眼/物理输出）→ clamp
  → 关键形求值（每个 ArtMesh / Deformer 的多线性插值）
  → 变形器层级映射（ArtMesh 顶点 → 父变形器链 → 模型设计坐标）
  → 坐标变换（模型 y 向上 → Phaser 屏幕 y 向下）→ 写入 Phaser.GameObjects.Mesh2D 顶点
  → Phaser 渲染（按 zIndex 排序、透明度、混合模式）
```

### 2.3 渲染基元确认

- 仓库使用 **Phaser 4.3.0**，确认存在 `Phaser.GameObjects.Mesh2D`（`this.add.mesh2d(x, y, texture, vertices, indices, flipV)` / `this.make.mesh2d`），公开 `vertices`（`[x, y, u, v, ...]`）与 `indices`（每三角形 `[a, b, c, page]`）。
- **R-01 必须先做技术验证**：动态改写 `Mesh2D.vertices` 后每帧是否自动重新上传顶点、多纹理/多画布、depth 排序、alpha、混合模式、纹理来自 dataURL 的创建方式与销毁释放、性能表现。
- 若 Mesh2D 无法满足动态顶点更新/混合等要求，回退方案是 `packages/phaser` 内自研一层 WebGL 三角形网格渲染（ModelRenderer），数据契约与 core 求值不变，仅替换绘制层；此决策在 R-01 结束时固化并补记录。

---

## 3. 数据契约：角色模型包（v1）

### 3.1 目录与文件

模型包是一个目录，根目录包含 `model.json` 与 `textures/`：

```
<modelDir>/
  model.json
  textures/
    body.png
    face.png
    hair.png
```

- 所有路径相对模型目录，且只能是 `textures/<文件名>`，禁止 `..`、绝对路径、符号链接逃逸、隐藏/系统文件（复用 `pathGuard` 思路与真实路径复核）。
- 模型包与现有图集（`atlas.json`）互斥：有合法模型包时优先使用模型，失败或缺失回退图集/占位角色。

### 3.2 坐标系与画布

- **模型设计坐标**：原点在角色脚底中心；x 向右为正，**y 向上为正**（与 Live2D 习惯一致，所有网格顶点、变形器控制点、枢轴、bounds 均使用该坐标；角度单位为度，正角度为逆时针）。
- `canvas`：`{ width, height, originX, originY }`，默认 `300 × 340`，`originX=150, originY=177`（与现有宠物窗占位角色基座一致）。
- 运行时映射到 Phaser 屏幕坐标（y 向下）：
  `screenX = originX + x * scale`，`screenY = originY - y * scale`。
  用户缩放/窗口尺寸沿用现有宠物窗缩放逻辑。
- 角度：`RotationDeformer` 的 `rotation` 在 y-up 坐标中逆时针为正。
- 图集/占位角色使用 Phaser 原生 y-down 坐标，与模型运行时坐标转换封装在 `CharacterModelRuntime` 内，不污染 core 求值。

### 3.3 标准参数

标准参数由编辑器自动创建，模型包 `parameters` 里声明时其 `min/max/default` 必须与下表完全一致；`hairSway*` 通常作为物理输出参数（也可在动作中手动驱动）。自定义参数 ID 必须匹配 `^[a-zA-Z][a-zA-Z0-9_]{1,31}$`，不能与标准参数重名。

| id | 标签 | min | max | default | 用途 |
| --- | --- | ---: | ---: | ---: | --- |
| `headAngleX` | 头部左右 | -30 | 30 | 0 | 左右转头（正=画面右侧） |
| `headAngleY` | 头部上下 | -30 | 30 | 0 | 抬头/低头（正=抬头） |
| `headAngleZ` | 头部倾斜 | -30 | 30 | 0 | 头部歪斜（正=逆时针） |
| `eyeOpenLeft` | 左眼开合 | 0 | 1 | 1 | 眨眼/闭眼 |
| `eyeOpenRight` | 右眼开合 | 0 | 1 | 1 | 眨眼/闭眼 |
| `eyeBallX` | 眼球左右 | -1 | 1 | 0 | 视线左右 |
| `eyeBallY` | 眼球上下 | -1 | 1 | 0 | 视线上下 |
| `mouthOpen` | 张嘴 | 0 | 1 | 0 | 口型同步/表情 |
| `mouthForm` | 嘴型 | -1 | 1 | 0 | -1 难过撇嘴，+1 微笑 |
| `bodyAngleX` | 身体左右 | -10 | 10 | 0 | 身体左右倾斜 |
| `bodyAngleY` | 身体上下 | -10 | 10 | 0 | 身体前后/俯仰 |
| `bodyAngleZ` | 身体旋转 | -10 | 10 | 0 | 身体整体旋转 |
| `breath` | 呼吸 | 0 | 1 | 0 | 常由待机动作循环驱动 |
| `armLeft` | 左臂 | -1 | 1 | 0 | 抬臂/挥手动作 |
| `armRight` | 右臂 | -1 | 1 | 0 | 抬臂/挥手动作 |
| `hairSwayFront` | 前发摆动 | -1 | 1 | 0 | 物理/动作输出 |
| `hairSwaySide` | 侧发摆动 | -1 | 1 | 0 | 物理/动作输出 |
| `hairSwayBack` | 后发摆动 | -1 | 1 | 0 | 物理/动作输出 |

> 标准参数按需声明即可，不要求每只角色都包含全部；运行时对缺失参数自动跳过对应能力（如没有 `mouthOpen` 就不做口型覆盖）。

### 3.4 `model.json` 顶层结构

```jsonc
{
  "formatVersion": "1.0.0",
  "modelId": "sylvie",
  "name": "Sylvie",
  "version": "1.0.0",          // 可选，作者版本
  "author": "…",                // 可选
  "notes": "…",                 // 可选
  "canvas": { "width": 300, "height": 340, "originX": 150, "originY": 177 },
  "images": [ /* ImageAsset[] */ ],
  "parameters": [ /* ParameterDef[] */ ],
  "deformers": [ /* Deformer[] */ ],
  "artMeshes": [ /* ArtMesh[] */ ],
  "expressions": [ /* Expression[] */ ],
  "motions": [ /* Motion[] */ ],
  "physics": [ /* PhysicsEntry[] */ ],
  "defaults": { /* ModelDefaults */ }
}
```

v1 校验采用**严格字段**策略：未知字段、缺失必填字段、类型错误均记入校验错误；`formatVersion` 仅接受 `1.x`（主版本必须为 1）。校验器返回 `{ errors, warnings }`，与现有演出配置校验的呈现方式统一（编辑器问题面板、桌面端日志/控制台）。

### 3.5 图片 `images`

```jsonc
{ "name": "face", "file": "textures/face.png", "width": 512, "height": 512 }
```

- `name` 在同模型内唯一，匹配 `^[a-zA-Z][a-zA-Z0-9_-]{0,31}$`；`ArtMesh.image` 引用它。
- `file` 必须是 `textures/` 下的 `png/webp/jpg/jpeg`；宽高为像素尺寸，供编辑器与校验使用（桌面端仍以实际解码尺寸为准，不一致记 warning）。
- 同一张图片可被多个 ArtMesh 复用（不同 UV 区域）。
- 建议同一角色的图片按图集打包为 1~2 张大纹理（编辑器 E-28 提供图集打包）；首版允许每层独立图片。

### 3.6 参数 `parameters`

```jsonc
{ "id": "mouthOpen", "label": "张嘴", "min": 0, "max": 1, "default": 0, "standard": true }
```

- `id` 唯一；`label` 非空字符串（≤32 字符）；`min < max`；`default` 在 `[min, max]` 内。
- `standard: true` 的可选字段仅用于标记；标准参数范围必须与 3.3 表一致；自定义参数 `standard` 必须为 `false` 或省略。
- 数量上限 64。

### 3.7 关键形绑定与插值（ArtMesh / Deformer 共用）

`bindings` 与 `keyforms` 是参数驱动网格变形的最小完备定义：

```jsonc
"bindings": [
  { "parameter": "headAngleX", "keys": [-30, 0, 30] },
  { "parameter": "headAngleY", "keys": [-20, 0, 20] }
],
"keyforms": [
  { "values": { "headAngleX": -30, "headAngleY": -20 }, /* 形状数据 */ },
  // ……必须覆盖两个参数 key 的完整笛卡尔积，共 3×3=9 个
]
```

规则：

1. 每个目标（ArtMesh 或 Deformer）最多绑定 **3 个参数**；每个参数 `keys` 为 2~5 个严格递增的数值，且**必须包含该参数的 `default`**；参数不得重复绑定。
2. `keyforms` 必须完整覆盖所有 `keys` 的组合（数量 = 各 `keys` 数之积，且该乘积 **≤64**），不能重复或缺失；多余/未覆盖组合为校验错误（例如 3 个参数各 5 个 key 的 125 个组合超过上限，需减少 key 数或绑定参数数）。
3. 求值时先把每个绑定参数 clamp 到 `[min, max]`，再在 `keys` 上做**一维分段线性插值**求各轴权重（超出首尾 key 时取端点，不额外外推）；多参数取**多线性权重**（各轴权重乘积），对形状数据加权求和。
4. 无 `bindings` 的目标不得携带 `keyforms`，直接使用静态数据。
5. 形状数据统一为等长数值数组，逐元素线性插值：
   - `ArtMesh`：`vertices`（x,y 交替）；
   - `WarpDeformer`：`points`（控制点 x,y 交替，顺序见 3.8）；
   - `RotationDeformer`：`transform`（`x, y, rotation, scaleX, scaleY` 五个标量，缺省字段取 `restTransform` 对应字段；插值前先补全为五元组）。
6. **默认值一致性**：绑定的 key 必须包含参数默认值，因此必然存在“所有绑定参数均取默认值”的关键形：
   - ArtMesh 的关键形必须与静态 `vertices` 完全一致（误差 ≤ 1e-6，校验错误）；
   - RotationDeformer 的关键形 `transform` 必须与 `restTransform` 一致（校验错误）；
   - WarpDeformer 的关键形控制点必须等于 `bounds` 的规则网格（校验错误）。
   这条约束让静态数据既是默认姿态，也是编辑器的基准；也避免运行时要额外判断“用静态还是关键形”。

### 3.8 变形器 `deformers`

公共字段：`id`（唯一，正则 `^[a-zA-Z][a-zA-Z0-9_]{1,31}$`）、`name?`、`type: "warp" | "rotation"`、`parent: string | null`（父变形器 id，null 表示直接作用于模型根空间）、`bindings?`、`keyforms?`。

变形器的数学职责：**每个变形器定义一个映射 F，把其输入空间中的点映射到父级静止空间**；所有坐标在静止状态下共用同一模型设计坐标，因此嵌套就是函数复合。对 ArtMesh 顶点 `p`，沿 `parent` 链从内到外依次施加 `F_parent`；父级链上每级使用当前帧参数求值后的控制网格/旋转参数。层级必须无环，最大深度 8。

#### WarpDeformer（自由网格变形，Live2D Warp Deformer）

```jsonc
{
  "id": "warp_head", "type": "warp", "parent": null,
  "bounds": { "x": -50, "y": 70, "width": 100, "height": 80 },
  "cols": 2, "rows": 2,
  "bindings": [{ "parameter": "headAngleX", "keys": [-30, 0, 30] }],
  "keyforms": [
    { "values": { "headAngleX": -30 }, "points": [-60,70, 42,72, -58,150, 44,148] },
    { "values": { "headAngleX": 0 },   "points": [-50,70, 50,70, -50,150, 50,150] },
    { "values": { "headAngleX": 30 },  "points": [-42,72, 60,70, -44,148, 58,150] }
  ]
}
```

- `cols`、`rows`：控制网格列数/行数，范围 2~8；`points` 长度 = `cols * rows * 2`。
- 控制点顺序：**row-major，row 0 为 y 最小（底部）一行，行内 col 0..cols-1 从左到右**；即 `index = row * cols + col`，坐标 `(px, py)`。控制点可在父级静止空间中任意摆放（可超出 bounds 形成放大/弯曲）。
- 输入域：`bounds` 是在本节点输入空间中的静止矩形。映射点 `p` 时：
  1. 计算归一化坐标 `u = (p.x - bounds.x) / bounds.width`，`v = (p.y - bounds.y) / bounds.height`，clamp 到 `[0, 1]`（超出变形区域按边界拉伸，不产生越界采样）；
  2. 用当前求值得到的控制网格，在 `(u, v)` 对应单元格上做**双线性插值**得到输出点；
  3. 再交给 `parent` 映射。
- 默认参数组合的关键形控制点必须等于 `bounds` 内均匀分布的规则网格（误差 ≤ 1e-6，校验错误）：
  `x(col) = bounds.x + bounds.width * col / (cols - 1)`，
  `y(row) = bounds.y + bounds.height * row / (rows - 1)`。
- 无 `bindings` 时没有 `keyforms`，网格恒为 `bounds` 规则网格（相当于恒等映射，只作为父级容器或后续扩展占位）。

#### RotationDeformer（旋转/缩放/平移变形器）

```jsonc
{
  "id": "rot_hair", "type": "rotation", "parent": null,
  "pivot": { "x": 0, "y": 150 },
  "restTransform": { "x": 0, "y": 0, "rotation": 0, "scaleX": 1, "scaleY": 1 },
  "bindings": [{ "parameter": "hairSwayFront", "keys": [-1, 0, 1] }],
  "keyforms": [
    { "values": { "hairSwayFront": -1 }, "transform": { "rotation": -12 } },
    { "values": { "hairSwayFront": 0 },  "transform": { "rotation": 0 } },
    { "values": { "hairSwayFront": 1 },  "transform": { "rotation": 12 } }
  ]
}
```

- `pivot`：旋转/缩放中心，位于本节点输入空间（模型设计坐标），必填。
- `restTransform`：静止变换，字段均可省略，默认 `x=0, y=0, rotation=0, scaleX=1, scaleY=1`；`scaleX/scaleY` 范围 `[0.1, 10]`，`rotation` 不设硬上限但建议 `[-180, 180]`。
- 映射公式（y-up 坐标）：
  ```
  p' = pivot + (x, y) + R(rotation) * (scaleX * (p.x - pivot.x), scaleY * (p.y - pivot.y))
  ```
  其中 `R(θ)` 为逆时针旋转矩阵 `[[cosθ, -sinθ], [sinθ, cosθ]]`。
- `transform` 的缺省字段按 `restTransform` 补全，插值对五元组逐项线性插值（角度不做最短路径环绕处理，作者应避免跨 ±180° 插值）。
- 无 `bindings` 时直接使用 `restTransform`。

### 3.9 网格 `artMeshes`

```jsonc
{
  "id": "mouth_mesh", "name": "嘴", "image": "face",
  "zIndex": 15, "opacity": 1, "blendMode": "normal",
  "parent": "warp_head",
  "vertices": [-12,100, 12,100, 12,110, -12,110],
  "uv": [0,0.5, 0.25,0.5, 0.25,0.625, 0,0.625],
  "indices": [0,1,2, 0,2,3],
  "bindings": [{ "parameter": "mouthOpen", "keys": [0, 1] }],
  "keyforms": [
    { "values": { "mouthOpen": 0 }, "vertices": [-12,100, 12,100, 12,110, -12,110] },
    { "values": { "mouthOpen": 1 }, "vertices": [-12,96, 12,96, 12,116, -12,116] }
  ]
}
```

- `id` 唯一；`image` 引用 `images[].name`；`zIndex` 整数（-1000~1000，越大越靠前，允许相等但提示 warning）；`opacity` ∈ [0,1]；`blendMode` ∈ `normal | add | multiply | screen`（v1 运行时至少实现 normal/add，其余按 Phaser 能力映射并验证）；`parent` 为变形器 id 或 null。
- `vertices`：模型设计坐标（y 向上）的静止顶点，长度 = 顶点数 × 2；顶点数 3~1000（建议 16~200，均匀分布、含略超出不透明像素的边距）。
- `uv`：与 `vertices` 等长，范围 `[0,1]`，`(0,0)` 为图片左上角、v 向下（与常见图片坐标一致，写入 Mesh2D 时按 Phaser 的 flipV 约定处理，R-01 固化）。
- `indices`：三角形索引列表，长度是 3 的倍数，每项为整数顶点下标；禁止退化三角形（重复顶点）与越界索引；三角形数量建议 ≤ 2×顶点数。
- 顶点与索引在网格生成后保持固定拓扑（变形只改顶点位置，不改变 UV/索引），因此关键形的 `vertices` 长度必须与静止 `vertices` 相同。
- 绘制顺序：按 `zIndex` 升序绘制；同 `zIndex` 按数组顺序。运行时对应 Mesh2D 的 depth/显示列表顺序。

### 3.10 表情 `expressions`

```jsonc
{
  "id": "happy", "name": "微笑",
  "emotion": "happy",                 // 可选，对应现有 PetEmotion 枚举值
  "parameters": { "mouthForm": 0.8, "eyeOpenLeft": 0.35, "eyeOpenRight": 0.35 },
  "mode": "override",                 // override | add，默认 override
  "fadeInMs": 150, "fadeOutMs": 200
}
```

- `id` 唯一；`parameters` 的 key 必须是已声明参数，取值必须在参数范围内（校验错误）；
- 表情激活时以 `weight`（淡入淡出 0→1→0）作用到参数层：`override` 时 `value = lerp(下层, 目标值, weight)`；`add` 时 `value = 下层 + 目标值 * weight`；
- `emotion` 可选，用于把现有演出系统产生的情感（如候选池的 `emotion`）映射到模型表情：运行时取“`emotion` 匹配且 `id`/顺序第一”的表情，没有匹配则无表情（仅默认值+动作）；动作事件也可显式切换表情。
- 表情数量 ≤ 64。

### 3.11 动作 `motions`

动作是“参数关键帧轨道 + 事件”的集合，取代硬编码动作；**动作的行为只由数据定义**。

```jsonc
{
  "id": "look_left", "name": "向左张望",
  "action": "look_around",           // 表演动作标识，用于候选池/指令/工具引用
  "durationMs": 1600,
  "loop": false,
  "loopCount": 1,                    // 非循环时固定 1；循环时可 >1，0 表示无限循环
  "weight": 10,                      // 1~100，同 action 多动作时加权选择，默认 10
  "fadeInMs": 120, "fadeOutMs": 220,
  "tags": {                          // 可选筛选标签，与演出系统候选池口径一致
    "moods": ["neutral", "happy"],
    "events": ["perform"],
    "minLevel": 1
  },
  "events": [
    { "timeMs": 400, "type": "effect", "effect": "question" }
    // 以及 { "timeMs": 800, "type": "expression", "expressionId": "happy" }
  ],
  "tracks": [
    {
      "parameter": "headAngleX", "mode": "override",   // override | add，默认 override
      "keys": [
        { "t": 0, "value": 0, "easing": "easeInOut" },
        { "t": 600, "value": -25, "easing": "easeInOut" },
        { "t": 1100, "value": 25, "easing": "easeInOut" },
        { "t": 1600, "value": 0, "easing": "easeInOut" }
      ]
    }
  ]
}
```

规则：

- `id` 唯一；`action` 匹配 `^[a-zA-Z][a-zA-Z0-9_]{1,31}$`，避免 `:` `/` `.`（兼容素材回退键与文件名/日志）；内置动作名（`idle`、`wave`、`nod` 等）可直接复用，编辑器提供内置动作下拉与自定义输入。
- `durationMs` ∈ [100, 30000]；`loop` 默认 `false`；`loopCount` 仅在 `loop=true` 时有意义（1~99，0 表示无限循环；`action === "idle"` 的待机动作通常 `loop=true, loopCount=0`）；非循环动作 `loopCount` 必须为 1 或省略。
- 每个动作的 `action` 至少对应一个 Motion；`defaults.idleMotionId` 指向的动作通常 `action="idle"`。
- 轨道：`parameter` 必须是已声明参数；每条轨道 `keys` 至少 1 个，`t` 严格递增且 ∈ [0, durationMs]，`value` 在参数范围内（校验错误）；`easing` ∈ `linear | easeIn | easeOut | easeInOut | step`，默认 `linear`；`step` 保持前一个 key 的值直到下一个 key。
- 同一动作内不允许两条轨道绑定同一个参数（校验错误）；`add` 轨道可叠加在 `override` 结果上。**物理输出参数不应再被动作驱动**（否则会被物理覆盖，校验 warning）。
- 事件：`timeMs` ∈ [0, durationMs]，`type: "effect"` 时 `effect` 取现有特效标识（与 `PlaceholderEffectLayer` 已有特效名一致，如 `question`、`stars`、`heart` 等；未知特效记 warning 并在运行时忽略）；`type: "expression"` 时 `expressionId` 必须存在，播放到该时间点切换对应表情（直到动作结束或下一次切换）。事件在时间轴正向跨过 `timeMs` 时触发一次；循环动作每次循环都会再次触发；循环首尾相接处 `timeMs=0` 的事件在每轮起点触发。事件按 `timeMs` 升序排列（校验错误）。
- 动作时间轴求值：`t` 为动作局部时间（考虑淡入与循环），对每条轨道在 key 间线性插值（带缓动）、两端夹持首/尾值，得到该轨道的目标值；动作层整体带 `weight`（淡入/淡出与循环结束的回落），按 `mode` 混合到参数层。
- 动作选择（`playAction(action)`）：取 `motion.action === action` 的候选，按 `tags` 约束过滤（如心情/关系阶段，无约束时全部可用），按 `weight` 加权随机（RNG 可注入，便于测试）；`idle` 特殊：优先由 `defaults.idleMotionId` 指定，未指定时取第一个 `action="idle"` 的动作，找不到待机动作时参数保持默认值。
- 动作播放完毕（非循环且 `weight` 淡出结束）自动回到待机动作；中间若被新动作打断，旧动作以 `fadeOutMs` 淡出（简化实现可立即切换，但需保留 `fadeInMs` 淡入；v1 要求实现新动作淡入，旧动作淡出在 M1 可基于性能优先级直接切换，M2 完善交叉淡出）。
- 数量上限 400；单动作轨道 ≤ 64，单轨道 key ≤ 256，事件 ≤ 32。

### 3.12 物理 `physics`

物理只做“输入参数 → 归一化弹簧-阻尼状态 → 输出参数”，用于头发、尾巴、耳朵、衣摆等惯性摆动；模型包不保存物理运行时状态。

```jsonc
{
  "id": "hair_sway", "name": "头发惯性",
  "inputs": [{ "parameter": "headAngleX", "weight": 1 }],
  "output": "hairSwayFront",
  "stiffness": 6,
  "damping": 2.2,
  "gravity": 0,
  "wind": 0,
  "maxSpeed": 4
}
```

规则与公式：

- `inputs` 至少 1 项、最多 4 项；每个 `parameter` 必须有声明且不能是 `output`；`weight` ∈ [-2, 2] 且非 0；`output` 必须是已声明参数，且每个输出参数只能被一个物理项使用；**不允许物理输出再作为任何物理项的输入**（v1 禁止物理链式/环，校验错误）。
- `stiffness` ∈ [0.1, 50]（默认 4），`damping` ∈ [0.5, 20]（默认 1.5，要求 > 0 保证稳定），`gravity` ∈ [-1, 1]（默认 0），`wind` ∈ [-1, 1]（默认 0），`maxSpeed` ∈ [0.1, 20]（默认 4，单位：归一化位移/秒）。
- 归一化：对参数 `p`，`norm(p) = (value - default) / ((max - min) / 2)`，对称参数（如 `headAngleX` default 0，range ±30）恰好映射到 `[-1, 1]`；输入加权和 `drive = clamp(Σ weight_i * norm(value_i), -1, 1)`。
- 状态：`x`（归一化位移，初始为 `norm(output default)`，对称输出即为 0）、`v`（归一化速度，初始 0）。采用固定步长 `h = 1/60 s` 的半隐式欧拉积分（累积真实 delta，单帧最多补 4 步，超过则丢弃剩余时间以避免卡顿后爆走）：
  ```
  a = stiffness * (drive + gravity + wind - x) - damping * v
  v = clamp(v + a * h, -maxSpeed, maxSpeed)
  x = clamp(x + v * h, -1, 1)
  ```
- 输出映射：`output.value = output.min + (x + 1) / 2 * (output.max - output.min)`，即 `x=-1` 对应输出最小值、`x=0` 对应区间中点、`x=1` 对应最大值。推荐把被驱动参数定义为以 0 为中点、默认 0 的对称区间（如 `hairSway*`）；若输出参数区间不对称，静止平衡点是区间中点而非 `default`，编辑器应提示。
- 运行时物理层在动作/表情之后求值、覆盖输出参数；参数变化（头部转动）经弹簧产生滞后和回弹，实现头发摆动。物理预览与运行时使用 core 同一套积分函数，保证确定性（测试固定步长序列）。
- 数量上限 32；`id` 唯一。

### 3.13 默认配置 `defaults`

```jsonc
{
  "idleMotionId": "idle",       // 待机动作；null/省略时取第一个 action="idle" 的动作
  "autoBlink": true,            // 是否启用自动眨眼；需要 eyeOpenLeft/eyeOpenRight 参数
  "blinkMinIntervalMs": 2200,   // 1500~10000
  "blinkMaxIntervalMs": 5000,
  "blinkDurationMs": 130
}
```

- 约束：`500 <= blinkMinIntervalMs <= blinkMaxIntervalMs <= 15000`；`60 <= blinkDurationMs <= 400`；`idleMotionId` 若提供必须指向有效 Motion。
- 运行时自动眨眼：随机间隔在 `[blinkMinIntervalMs, blinkMaxIntervalMs]` 内（RNG 可注入），每次闭合-睁开持续 `blinkDurationMs`（先快闭后快睁，形状 `eyeOpen = 1 - blinkCurve(t)`，下限 0.05 保留一点眼缝或 0 全闭，按模型作者关键形是否支持 0 决定，v1 直接线性 0→1→0 的三角波并 clamp 到 [0,1]）；在眨眼期间覆盖 `eyeOpenLeft` / `eyeOpenRight`；参数不存在则跳过；`autoBlink=false` 时不触发。

### 3.14 上限与安全

| 项 | 上限 |
| --- | --- |
| `model.json` 字节数 | 8 MiB |
| 图片数量 / 单张 / 总量 | 32 张 / 16 MiB / 32 MiB |
| ArtMesh 数量 / 单网格顶点 / 总顶点 | 120 / 1000 / 12000 |
| 总三角形 | 24000 |
| 变形器数量 / 层级深度 / 总控制点 | 64 / 8 / 4000 |
| Warp 网格 | rows, cols ∈ [2, 8] |
| 参数数量 | 64 |
| 每个目标绑定参数 / 每轴 key / 关键形总数 | 3 / 2~5 / 64 |
| Motion 数量 / 轨道 / key / 事件 | 400 / 64 / 256 / 32 |
| Expression / Physics 数量 | 64 / 32 |

- 所有 JSON 数值必须有限（拒绝 `NaN`/`Infinity`，JSON 本身不允许）；校验器对越界数组长度、未引用 id、环、非法路径逐项返回可定位错误（带 JSON 路径如 `artMeshes[2].keyforms[1].vertices`）。
- 模型包不包含任何可执行内容；图片仅允许静态位图；桌面端仍沿用现有 IPC sender 校验与 CSP，图片通过 dataURL 交给渲染进程，主进程不执行模型内容。
- 超限/校验失败时该模型包整体不加载（返回 `errors`，回退图集/占位角色），不做“部分加载”。

### 3.15 示例 `model.json`（完整可校验）

```json
{
  "formatVersion": "1.0.0",
  "modelId": "demo",
  "name": "示例角色",
  "canvas": { "width": 300, "height": 340, "originX": 150, "originY": 177 },
  "images": [
    { "name": "body", "file": "textures/body.png", "width": 256, "height": 256 },
    { "name": "face", "file": "textures/face.png", "width": 256, "height": 256 },
    { "name": "hair", "file": "textures/hair.png", "width": 256, "height": 256 }
  ],
  "parameters": [
    { "id": "headAngleX", "label": "头部左右", "min": -30, "max": 30, "default": 0, "standard": true },
    { "id": "eyeOpenLeft", "label": "左眼开合", "min": 0, "max": 1, "default": 1, "standard": true },
    { "id": "eyeOpenRight", "label": "右眼开合", "min": 0, "max": 1, "default": 1, "standard": true },
    { "id": "mouthOpen", "label": "张嘴", "min": 0, "max": 1, "default": 0, "standard": true },
    { "id": "mouthForm", "label": "嘴型", "min": -1, "max": 1, "default": 0, "standard": true },
    { "id": "breath", "label": "呼吸", "min": 0, "max": 1, "default": 0, "standard": true },
    { "id": "hairSwayFront", "label": "前发摆动", "min": -1, "max": 1, "default": 0, "standard": true }
  ],
  "deformers": [
    {
      "id": "warp_head", "name": "头部网格变形", "type": "warp", "parent": null,
      "bounds": { "x": -50, "y": 70, "width": 100, "height": 80 },
      "cols": 2, "rows": 2,
      "bindings": [{ "parameter": "headAngleX", "keys": [-30, 0, 30] }],
      "keyforms": [
        { "values": { "headAngleX": -30 }, "points": [-60, 70, 42, 72, -58, 150, 44, 148] },
        { "values": { "headAngleX": 0 }, "points": [-50, 70, 50, 70, -50, 150, 50, 150] },
        { "values": { "headAngleX": 30 }, "points": [-42, 72, 60, 70, -44, 148, 58, 150] }
      ]
    },
    {
      "id": "rot_hair", "name": "后发摆动", "type": "rotation", "parent": null,
      "pivot": { "x": 0, "y": 150 },
      "restTransform": { "x": 0, "y": 0, "rotation": 0, "scaleX": 1, "scaleY": 1 },
      "bindings": [{ "parameter": "hairSwayFront", "keys": [-1, 0, 1] }],
      "keyforms": [
        { "values": { "hairSwayFront": -1 }, "transform": { "rotation": -12 } },
        { "values": { "hairSwayFront": 0 }, "transform": { "rotation": 0 } },
        { "values": { "hairSwayFront": 1 }, "transform": { "rotation": 12 } }
      ]
    }
  ],
  "artMeshes": [
    {
      "id": "body_mesh", "name": "身体", "image": "body",
      "zIndex": 10, "opacity": 1, "blendMode": "normal", "parent": null,
      "vertices": [-45, 0, 45, 0, 45, 70, -45, 70],
      "uv": [0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5],
      "indices": [0, 1, 2, 0, 2, 3],
      "bindings": [{ "parameter": "breath", "keys": [0, 1] }],
      "keyforms": [
        { "values": { "breath": 0 }, "vertices": [-45, 0, 45, 0, 45, 70, -45, 70] },
        { "values": { "breath": 1 }, "vertices": [-46, 0, 46, 0, 45, 73, -45, 73] }
      ]
    },
    {
      "id": "face_mesh", "name": "脸", "image": "face",
      "zIndex": 12, "opacity": 1, "blendMode": "normal", "parent": "warp_head",
      "vertices": [-40, 78, 40, 78, 40, 148, -40, 148],
      "uv": [0.5, 0, 1, 0, 1, 0.5, 0.5, 0.5],
      "indices": [0, 1, 2, 0, 2, 3]
    },
    {
      "id": "mouth_mesh", "name": "嘴", "image": "face",
      "zIndex": 15, "opacity": 1, "blendMode": "normal", "parent": "warp_head",
      "vertices": [-12, 100, 12, 100, 12, 110, -12, 110],
      "uv": [0, 0.5, 0.25, 0.5, 0.25, 0.625, 0, 0.625],
      "indices": [0, 1, 2, 0, 2, 3],
      "bindings": [{ "parameter": "mouthOpen", "keys": [0, 1] }],
      "keyforms": [
        { "values": { "mouthOpen": 0 }, "vertices": [-12, 100, 12, 100, 12, 110, -12, 110] },
        { "values": { "mouthOpen": 1 }, "vertices": [-12, 96, 12, 96, 12, 116, -12, 116] }
      ]
    },
    {
      "id": "hair_mesh", "name": "后发", "image": "hair",
      "zIndex": 5, "opacity": 1, "blendMode": "normal", "parent": "rot_hair",
      "vertices": [-35, 105, 35, 105, 35, 175, -35, 175],
      "uv": [0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5],
      "indices": [0, 1, 2, 0, 2, 3]
    }
  ],
  "expressions": [
    {
      "id": "happy", "name": "微笑", "emotion": "happy",
      "parameters": { "mouthForm": 0.8, "eyeOpenLeft": 0.35, "eyeOpenRight": 0.35 },
      "fadeInMs": 150, "fadeOutMs": 200
    },
    {
      "id": "surprised", "name": "惊讶", "emotion": "surprised",
      "parameters": { "eyeOpenLeft": 1, "eyeOpenRight": 1, "mouthOpen": 0.7, "mouthForm": 0 },
      "fadeInMs": 100, "fadeOutMs": 180
    }
  ],
  "motions": [
    {
      "id": "idle", "name": "待机呼吸", "action": "idle",
      "durationMs": 3000, "loop": true, "loopCount": 0,
      "fadeInMs": 200, "fadeOutMs": 300,
      "tracks": [
        {
          "parameter": "breath",
          "keys": [
            { "t": 0, "value": 0, "easing": "easeInOut" },
            { "t": 1500, "value": 1, "easing": "easeInOut" },
            { "t": 3000, "value": 0, "easing": "easeInOut" }
          ]
        }
      ]
    },
    {
      "id": "look_around", "name": "左右张望", "action": "look_around",
      "durationMs": 1600, "loop": false,
      "fadeInMs": 120, "fadeOutMs": 220,
      "events": [{ "timeMs": 400, "type": "effect", "effect": "question" }],
      "tracks": [
        {
          "parameter": "headAngleX",
          "keys": [
            { "t": 0, "value": 0, "easing": "easeInOut" },
            { "t": 600, "value": -25, "easing": "easeInOut" },
            { "t": 1100, "value": 25, "easing": "easeInOut" },
            { "t": 1600, "value": 0, "easing": "easeInOut" }
          ]
        },
        {
          "parameter": "mouthOpen", "mode": "add",
          "keys": [
            { "t": 0, "value": 0 },
            { "t": 300, "value": 0.2 },
            { "t": 1600, "value": 0 }
          ]
        }
      ]
    }
  ],
  "physics": [
    {
      "id": "hair_sway", "name": "头发惯性",
      "inputs": [{ "parameter": "headAngleX", "weight": 1 }],
      "output": "hairSwayFront",
      "stiffness": 6, "damping": 2.2, "gravity": 0, "wind": 0, "maxSpeed": 4
    }
  ],
  "defaults": {
    "idleMotionId": "idle",
    "autoBlink": true,
    "blinkMinIntervalMs": 2200,
    "blinkMaxIntervalMs": 5000,
    "blinkDurationMs": 130
  }
}
```

> 示例中的 `face.png` 等实际图片由测试/示例工程生成纯色或占位图即可；本示例用于校验器与求值黄金测试。

---

## 4. 运行时求值管线

### 4.1 参数层优先级（从低到高）

1. **基础值**：每个参数 `default`；
2. **待机动作**：`defaults.idleMotionId` 动作的轨道（循环，持续作用；`weight` 恒为 1，淡入仅首次）；
3. **表情层**：当前激活表情（`weight` 按 `fadeInMs/fadeOutMs` 变化），按表情声明的 `mode` 叠加；
4. **动作层**：当前动作 Motion（`weight` 按动作淡入/淡出/结束回落），覆盖待机与表情；可同时叠加其 `add` 轨道；
5. **外部覆盖层**（按实际覆盖顺序，后者优先）：
   - **物理输出**：每个 Physics 项的 `output` 参数覆盖为积分结果（在物理模拟时基于**外部覆盖之前**的第 1~4 层最终输入参数求 `drive`，避免口型/眨眼影响物理）；
   - **口型同步**：`setSpeaking(true)` 时覆盖 `mouthOpen`（若模型有该参数），曲线复用现有说话口型节奏（core `character/mouth.ts` 的 `SPEAKING_MOUTH_FRAMES` 8 档开合，Phaser 占位角色、模型运行时与编辑器预览共用）；`setSpeaking(false)` 后立即交还给下层参数；
   - **自动眨眼**：眨眼进行时覆盖 `eyeOpenLeft`/`eyeOpenRight`（若存在）；`autoBlink=false` 不触发；
6. **Clamp**：每个参数夹到 `[min, max]`。

说明：`add` 轨道的目标值先乘层权重再相加；`override` 轨道在层权重 `w` 下 `value = lerp(下层, 目标值, w)`。层权重为 0 时完全不参与。表达式或动作只声明“自己写到的参数”，未声明参数透传下层。物理输入读取第 1~4 层最终值（同一帧按动作时间更新后）。物理输出先于口型/眨眼写入，保证说话时必定张嘴、眨眼不受表情/动作/物理干扰；同时动作可正常驱动身体、头、手臂等参数。

### 4.2 core 纯函数/纯状态接口（建议）

放在 `packages/core/src/character/`（新增模块，均带单测）：

| 模块 | 职责 |
| --- | --- |
| `modelTypes.ts` | 与 `@deskbuddy/types` 对齐的模型文档类型（或类型直接定义在 types，core 导入） |
| `modelValidation.ts` | `validateCharacterModel(document, options?)`：路径/id 引用/范围/上限/关键形完整度/默认值一致性/层级环检测；返回 `{ errors, warnings }`（带路径） |
| `keyform.ts` | `interpolateKeyform(target, params)`：单/多参数关键形权重与等长数组线性插值；`parameterNorm()` |
| `deformers.ts` | `evaluateDeformerTransform(deformer, params)`、`mapPointThroughDeformer`、`evaluateMeshVertices(mesh, deformers, params)`（含父链递归、Warp 双线性/旋转仿射） |
| `motionMixer.ts` | 缓动函数、`evaluateTrack`、`MotionPlayer`（时间推进、循环、事件越界检测、淡入淡出权重） |
| `expressionMixer.ts` | 表情权重/淡入淡出与参数混合 |
| `physics.ts` | `PhysicsSimulator`：固定步长积分、状态重置、确定性步进 |
| `mouth.ts` | 说话口型曲线/帧序列（可由 Phaser 占位与模型运行时共享） |
| `characterRuntime.ts` | 纯逻辑 `CharacterParameterState`：`update(deltaMs)` 汇总参数层并返回最终 `Record<string, number>` 与触发事件；不接触 Phaser/Electron，编辑器可直接用来预演 |

Phaser `CharacterModelRuntime` 只负责：把 `CharacterParameterState` 输出喂给 `evaluateMeshVertices`（可按缓存优化），将结果经坐标变换写入 Mesh2D 顶点；创建/释放纹理与 Mesh2D；接收 `playAction/playMotion/setExpression/setSpeaking/reset/destroy`；把事件（effect/expression）回调给 `PetScene`。所有决策逻辑留在 core，保证可测、可在编辑器复用。

### 4.3 渲染与坐标细节

- 每个 ArtMesh 对应一个 Mesh2D：纹理取 `images` 对应 dataURL 创建的 Phaser Texture，顶点初始 `[screenX, screenY, u, v, ...]`，索引取 `[a, b, c, 0, ...]`（`page` 为 0）。每帧只更新 x/y 分量（u/v 不变），静止纹理 UV 与拓扑不变。
- Mesh2D 的 `x/y` 可放在模型原点或 0；推荐把 `canvas.originX/Y` 与模型 y-up→y-down 转换直接算进顶点（创建时设定基准缩放），避免 Mesh2D 是否可加入 Container 的不确定性（R-01 验证）。所有 Mesh2D 直接挂在场景显示列表并用 `setDepth(zIndex)` 排序；如果 Mesh2D 不支持 `setDepth`，则按 zIndex 顺序重建显示列表（R-01 固化）。
- 缩放/全局透明度沿用宠物窗现有缩放设置：对每个 Mesh2D 设置 `scale`（或顶点基准乘以缩放），opacity 乘模型 `opacity` 与用户角色透明度。点击/拖拽命中仍按宠物窗窗口区域处理，不依赖网格。
- 纹理加载失败、校验失败、Mesh2D 能力不可用时整模型回退（见 5.4），桌面端控制台输出 `loadedFrom` 与 errors/warnings，避免静默。
- 口型同步：`PetWindow` 现有 `speech.onStateChange` → `petBus.emit('pet:speaking')` 链路不变；`PetController`/`PetScene.setSpeaking` 转发给模型运行时；`speakSafely`、气泡 pinned 等 TTS 气泡逻辑不变，只是嘴部驱动从占位帧改为参数 `mouthOpen`。
- 自动眨眼与说话可同时进行（眼睛不受嘴型影响）。
- 动作结束：动作层权重降到 0，自动回待机；`resetToIdle` 时停止当前动作、表情可保持或清空（由调用方决定：`resetToIdle` 清空动作并回到待机，表情保持到下一条演出或清除）。
- 动作事件中的 `effect` 继续走 `PlaceholderEffectLayer`（与模型叠加渲染，层独立）；`expression` 事件切换表情。

### 4.4 性能约定

- 目标：120 ArtMesh / 8000 顶点，60fps 下 JS 求值+顶点写回 < 4ms（桌面端普通集显/核显）；每帧不新建对象/数组（复用缓冲区），关键形权重缓存按参数变化/每帧最多重算一次；
- 变形器求值按拓扑顺序缓存父级变换；无绑定/无变化的关键形直接使用静态数组；
- 仅当参数变化或物理/口型/眨眼活跃时重写 Mesh2D 顶点（首版每帧全量写回也可接受，R-08 后按 profile 优化）；
- 纹理总量 ≤ 32MB；切换/重建模型时销毁旧 Textures/Mesh2D 防止显存泄漏。

---

## 5. 桌面端接入设计

### 5.1 模型包目录优先级

沿用现有配置/图集目录的思路，新增 `loadCharacterModel`（主进程 `apps/desktop/src/main/characterModel.ts`）：

1. `DESKBUDDY_MODEL_DIR`：直接指向模型目录（必须含 `model.json`，存在即采用）；
2. `userData/models`：直接含 `model.json` 时采用（**用户安装/迭代模型的首选位置**，不需要重新打包）；
3. 打包态 `resourcesPath/config/models`（随 `config/` extraResource 一起打包）；
4. 开发态 `app.getAppPath()/config/models` → `process.cwd()/config/models`。

路径解析、文件大小限制、真实路径与目录逃逸校验沿用 `packages/core/pathGuard.ts` 与现有 storage/atlas 逻辑；仅允许读取模型目录内 `model.json` 与 `textures/*`。

### 5.2 主进程加载与 IPC

- 读取 `model.json`（≤8MiB）→ `validateCharacterModel` → 读取引用图片（校验存在、类型 png/webp/jpg/jpeg、≤16MiB、总 ≤32MiB，合法图片文件头/尺寸尽量由渲染进程解码后的 `naturalWidth/Height` 校验）→ 返回：
  ```ts
  interface CharacterModelPayload {
    loadedFrom: string;
    /** ready=校验与图片读取均通过；invalid=找到模型包但校验/读取失败 */
    status: 'ready' | 'invalid';
    /** invalid 时为 null，宠物窗据此回退图集/占位角色 */
    document: CharacterModelDocument | null;
    /** image name → data URL（image/png|image/webp|image/jpeg）；invalid 时为空对象 */
    images: Record<string, string>;
    errors: string[];
    warnings: string[];
  }
  ```
- 新 IPC（须同时更新 `packages/types/src/ipc.ts`、`channels.ts`、`ipc.ts`、preload 与 `@deskbuddy/types`）：
  - `agent:get-character-model`（invoke，返回 `CharacterModelPayload | null`：`null` 表示各候选目录均未找到模型包；`status:'invalid'` 表示找到但校验/读取失败，错误随 payload 返回给请求窗口并记日志）；
  - `agent:reload-character-model`（清除缓存并重读，然后向所有窗口广播 `character:model-updated` 通知宠物窗重新拉取）；
  - preload：`window.deskBuddy.agent.getCharacterModel()` / `reloadCharacterModel()` / `onCharacterModelUpdated(cb)`。
- 缓存：主进程缓存加载结果（同图集 `atlasAssets.ts` 的 Promise 缓存）；仅在 reload 时清空；文件监听 v1 不做（编辑器导出后手动点“重新加载角色”或重启应用）。

### 5.3 宠物窗接入（PetWindow / PetScene / PetController）

- `PetWindow` 并行加载演出配置、设置、关系、图集与**角色模型**；模型校验通过且图片加载成功时创建 `CharacterModelRuntime` 并与 Phaser 场景同时初始化；
- 图集签名思路复用：新增 `characterModelSignature`（FNV-1a，覆盖 `model.json` 文本与图片 dataURL 长度/内容，注意大字符串哈希只做一次）；签名变化或收到 `character:model-updated` 时销毁旧运行时/纹理并重建；重建期间保留占位层直到新模型首帧就绪，避免闪空；
- 模型运行时优先于图集；模型不可用/失败 → 现有图集逻辑 → 占位程序化角色；模型可用时隐藏图集与占位角色；
- 性能/动作/辅助接入：
  - `PetController` 订阅的 `pet:perform`、`PerformanceRuntime` 的 `DirectedPerformanceScript.action`、阶段信号携带动作等，全部改为向 `PetScene` 传动作字符串；有模型时调用 `modelRuntime.playAction(action)`，无模型时走现有程序化动作/图集（保持向后兼容）；
  - `setSpeaking` 转给模型运行时（占位角色仍走现有 8 帧口型）；
  - `setEmotion` 转给模型运行时：按 `emotion` 映射表情（见 3.10），无匹配则清空表情/保持；占位角色继续现有表情系统；
  - 待机低频、点击回应、command intent 动作、聊天快捷指令：动作 ID 透传即可，模型里定义了同名 `action` 的 Motion 自动生效；未定义时只播台词/表情（不回退到程序化角色，模型模式下不再混用占位动作，避免视觉割裂；validation warnings 由编辑器提示缺失动作）。
- 回退策略是**整模型级**而非单动作级：模型模式下未定义的动作不播放程序化占位动作，直接保持待机（可触发对应台词/气泡）。无模型模式完全保持现状。

### 5.4 演出与 Agent 动态动作目录

当前多个列表把动作写死为 `PetAction` 枚举（`types`、`core/performancePool.ts`、`core/validation`、`plugin pet-expression` schema、系统提示词等）。模型动作 ID 是开放的，需要统一“动作目录（ActionCatalog）”概念：

- 新增 core 概念 `ActionCatalog`：内置 26 个程序化动作 + **当前模型全部 Motion 的 `action` 集合**（含描述：优先取同 `action` 下名称/第一个 motion 的 `name` 与可选 `description`）；M1 先在 core 定义纯函数/接口，运行时由桌面主进程基于已加载模型构造，编辑器模拟器基于工程构造；
- `PerformanceCandidate.action` 类型放宽为 `string`（仍保留 `PetAction` 联合类型与 `PET_ACTIONS` 常量用于内置动作与占位运行时）；候选池校验 `validatePerformancePoolFile` 支持传入可用动作集合（未传时默认内置动作集合，保持旧测试/旧配置兼容）；unknown action 是校验错误还是 warning：**校验期以可用动作集合为准，不在集合内记 error（带候选 id）**；桌面端加载时对模型未定义的动作给出 warning 并跳过该候选（不崩、回退 idle）；
- `PerformanceDirector` 改为接受 `availableActions`/`ActionCatalog` 依赖：候选筛选时检查 `action` 是否可解析（有模型时用模型动作集合，无模型时用内置动作集合）；`DirectedPerformanceScript.action` 类型放宽为 `string`；`ResolvedAssetKeys.actionKey` 继续按 `{kind}:{mood}:{name}` 生成（动作 id 已限制无 `:` `/` `.`，安全）；模型模式下素材回退的关键形不需要 `actionKey` 对应图集帧，动作解析以模型 Motion 为准；
- `detectPerformanceCommand` 保持返回内置规范动作名（如 `wave`），模型包为这些动作提供同名 Motion 即自动生效；`ambient.ts` 待机/点击候选同理；若模型想新增动作（如 `look_around`），通过候选池 `action`、聊天工具/指令扩展或直接 `pet:perform` 触发（系统提示词列出当前目录）；
- `plugins/pet-expression` 的 `set_pet_state` 工具动作枚举需支持动态目录：建议插件 schema 将 `action` 放宽为字符串（描述保留内置 26 动作示例），由宿主 `AgentHost`/`Services` 按当前 `ActionCatalog` 校验（未知动作返回工具错误或忽略并提示）；`systemPrompt` 动态列出当前模型动作（名称+action）；`commandIntent` 的内置识别不依赖模型，后续可在演出全外置阶段做数据化（M4）。
- 表情映射：演出候选 `emotion` 仍是 `PetEmotion`，模型表情通过 `expressions[].emotion` 关联；无匹配表情时不影响动作播放。

### 5.5 编辑器导出路径

- 推荐直接导出 **ZIP**（`model.json` + `textures/*.png`，使用现有 `fflate` 依赖），用户解压或完整放到 `userData/models/` 或开发态 `apps/desktop/config/models/`；编辑器同时提供分文件下载（`model.json` 与各 PNG，提示需放入 `textures/` 子目录，避免现有浏览器下载文件名扁平化导致路径不符）。
- `EXPORT_PATHS` 增加模型相关目标路径文档（非桌面端强依赖）：`config/models/model.json`、`config/models/textures/<name>.png`；实际生效目录以 5.1 优先级为准（打包后 `resourcesPath/config/models` 在安装目录内，普通用户优先用 `userData/models`）。
- 导出后桌面端操作：`agent:reload-character-model`（设置页或托盘/调试入口“重新加载角色模型”）；v1 不做文件监听，避免轮询与权限复杂度。

---

## 6. 编辑器实现路线与功能清单

### 6.1 现状与复用

当前编辑器（`apps/editor`）已经具备：

- 工程模型 `EditorProject`（源图 `sources`、切帧 `frames`、帧动画 `animations`、候选池、台词、调参、素材映射、预留 `deform` 字段），Zustand `editorStore`，`.dbproj.json` 导入导出；
- `sprite` 模块：图片导入与切帧、帧列表/时间轴、锚点、资源库、Canvas 舞台；
- `performance` 模块：候选池/台词模板/映射/节拍时间轴/演出模拟器（复用 core 纯规则）；
- `export` 模块：契约校验、导出清单与下载、480×360 GIF/WebM 预览；
- `lib`：图集打包、图像处理、GIF 编码、校验、模拟。

**新增“角色模型”主线**，与现有切帧/图集主线并行；共享工程、资源库、校验面板、下载与预览导出基础设施。`lib/deform.ts` 的预留参数（`eyeOpen`、`mouthOpen`、`gazeX`、`gazeY`、`breath`、`headTilt`）按第 3 章标准参数升级/迁移（`eyeOpen` → `eyeOpenLeft/Right`、`headTilt` → `headAngleZ` 等），旧工程读入时迁移或提示。

新目录建议：

```
apps/editor/src/modules/character/
  CharacterModule.tsx          主模块容器（子页签 / 左侧工具 / 右侧属性 / 中间舞台）
  stage/ModelStage.tsx          舞台壳（pan/zoom、选择、叠加层开关）
  stage/MeshPreviewRenderer.ts  WebGL2 三角网格渲染（纹理+线框+控制点叠加）
  layers/LayerPanel.tsx         图片图层与 ArtMesh 列表
  mesh/ArtMeshEditor.tsx        顶点/三角网格编辑
  mesh/autoMesh.ts              轮廓提取 + 三角剖分（Delaunay/Marching）
  deformers/DeformerEditor.tsx  变形器树与网格/旋转编辑
  params/ParameterPanel.tsx     标准/自定义参数面板
  params/KeyformPanel.tsx       绑定与关键形编辑
  motions/MotionList.tsx        动作列表与元数据
  motions/ParameterTimeline.tsx 参数关键帧时间轴
  expressions/ExpressionPanel.tsx
  physics/PhysicsPanel.tsx
  export/ModelExportPanel.tsx
src/lib/character/
  projectModel.ts               工程中角色模型字段（直接保存 CharacterModel 文档 + 图片数据）
  previewRuntime.ts             复用 @deskbuddy/core 的参数状态 → 网格顶点（与桌面同源）
  meshOps.ts                    三角剖分/轮廓/UV/拓扑校验
  zipExport.ts                  模型 ZIP 导出（fflate）
```

- 编辑器内预览不引入 Phaser：`MeshPreviewRenderer` 用 WebGL2 绘制三角网格（每 ArtMesh 一次 draw call，UV/顶点同契约），无 WebGL2 时降级 Canvas2D 仿射三角形近似（仅供低配预览，标注差异）；渲染与 core 求值解耦，可直接切换“真实渲染/线框/控制点”。
- 工程保存：`.dbproj.json` 中新增 `characterModel: { document, images: [{ name, dataUrl }] }`；图片内嵌 dataURL（与现有 `sources` 一致）方便单文件保存；导出时拆成 `model.json + textures/`。

### 6.2 分阶段功能清单（E-01 ~ E-32）

> 每项包含优先级（P0 必须 / P1 应做 / P2 后续）、依赖与验收要点；P0 任务按阶段顺序推进，P1/P2 可在阶段末穿插。完成一个可独立提交的模块即提交（遵循仓内分模块提交流程）。

#### 阶段 E0：基础（工程模型 + 预览内核）

- [ ] **E-01 工程模型扩展与旧工程迁移（P0）**
  - 在 `EditorProject` 增加 `characterModel` 字段（文档 + 图片资源）；`parseProject` 兼容旧版 `.dbproj.json`（缺少字段补默认）；提供 `lib/character/projectModel.ts` 的读写/验收入口；`formatVersion` 升级策略与旧工程兼容。
  - 验收：旧工程可打开不丢数据；新建“角色模型”工程可保存/重开；单元测试覆盖迁移与序列化。
- [ ] **E-02 共享求值与预览渲染内核（P0）**
  - 引入 `@deskbuddy/core` 的 `characterRuntime`（参数混合/变形器/关键形），实现 `MeshPreviewRenderer`（WebGL2 纹理三角形 + 线框/UV/控制点叠加层）。
  - 验收：输入示例模型（第 3.15 节）在编辑器渲染结果与 core 黄金姿态一致；60fps 无明显卡顿；支持设备像素比与 pan/zoom。
- [ ] **E-03 「角色模型」模块框架与工作区交互（P0）**
  - 主模块入口、子页签（模型/变形器/参数/动作/表情/物理/导出）、选中态、属性面板、撤销/重做（至少覆盖网格/变形器/关键帧编辑）、工程自动保存、快捷键（空格播放/暂停、Ctrl+Z/Y 等）。
  - 验收：可在现有工具条/导航进入；子模块切换不丢画布状态；基础编辑可撤销。

#### 阶段 E1：分层图片与 ArtMesh（网格）

- [ ] **E-04 多图层图片导入与图层面板（P0）**
  - 复用 `imageLoader`/`importImages`，支持一次导入多张 PNG/WebP/JPG 作为角色图层（或导入到资源库后从库添加）；图层面板：重命名、显示/隐藏、锁定、zIndex 排序（拖拽或上下移）、缩略图；图片内嵌到工程；可标记为“遮罩/参考，不导出”（P1）。
  - 验收：导入 5 层以上图片可正确叠加显示；修改顺序后舞台实时刷新；保存重开图片不丢。
- [ ] **E-05 ArtMesh 自动生成（P0）**
  - `meshOps.ts`：从图层非透明像素提取轮廓（阈值 + 边界膨胀），生成规则网格或基于轮廓的三角剖分（Delaunay/带约束），外边距可调，UV 按图片归一化计算；限制顶点数提示（>1000 报错/警告）；生成结果直接作为 ArtMesh。
  - 验收：任意透明底 PNG 可一键生成不越界、无退化三角形的网格；半透明边缘不裁切主体；单测覆盖轮廓/退化处理。
- [ ] **E-06 ArtMesh 网格编辑（P0）**
  - 舞台叠加线框、顶点；支持选择/框选顶点、拖动移动、添加/删除顶点（局部重三角剖分或简单耳切）、框选后均匀细分（P1）、还原为自动网格；顶点吸附/网格对齐（P1）；拖动时网格实时变形显示（静止姿态）。
  - 验收：编辑顶点后拓扑仍合法（无退化/越界索引）；撤销重做可靠；重新生成前提示。
- [ ] **E-07 ArtMesh 属性与列表管理（P0）**
  - ArtMesh 列表（id/名称/图层/父变形器/顶点数）、属性编辑（名称自动生成合法 id、opacity、blendMode、zIndex、parent 变形器下拉）、复制/删除；校验错误定位到字段。
  - 验收：属性修改后导出文档字段正确；zIndex 改变渲染顺序；非法 id/引用被拦截提示。

#### 阶段 E2：变形器（Warp / Rotation）

- [ ] **E-08 WarpDeformer 创建与网格编辑（P0）**
  - 在舞台拖拽创建变形器 `bounds`，设置 cols/rows（2~8）；叠加显示控制网格，拖动控制点编辑当前关键形（默认先编辑静止网格，创建关键形后编辑对应变形网格）；显示影响范围；支持吸附/对齐（P1）。
  - 验收：控制点顺序与 3.8 公式一致（行优先、底行起）；默认关键形严格等于规则网格；导出后桌面/core 求值一致。
- [ ] **E-09 RotationDeformer 创建与变换编辑（P0）**
  - 舞台放置枢轴，编辑 `restTransform`（旋转环、缩放/平移手柄或数值输入）；创建关键形后在各参数值下编辑旋转/缩放/平移；显示枢轴与作用范围。
  - 验收：旋转公式与 core 一致（y-up 逆时针）；`restTransform` 与默认关键形一致性校验通过；角度输入限幅提示。
- [ ] **E-10 变形器树、父子关系与影响区域（P0）**
  - 变形器列表面板树形展示，支持设置 `parent`（拖拽/下拉）、循环检测、重命名、删除（有子项/引用时提示阻断或级联确认）；舞台高亮选中变形器影响的 ArtMesh/子变形器；支持给 ArtMesh 分配父变形器。
  - 验收：任意嵌套（≤8 层）预览正确；循环/自引用被拒绝；删除被引用变形器有确认且不留悬空引用。

#### 阶段 E3：参数与关键形

- [ ] **E-11 参数面板与标准参数（P0）**
  - 标准参数清单（3.3 表）一键“添加常用参数”/全量创建；自定义参数增删改（id、label、min、max、default、standard=false）；参数滑杆实时驱动舞台预览、数值输入、锁定与复位；显示当前参数取值；修改范围时校验并提示需同步清理关键形/轨道（或联动 clamp）。
  - 验收：参数修改实时反映在模型姿态；非法 id/重复/范围错误即时校验；标准参数范围不可篡改。
- [ ] **E-12 参数绑定与关键形网格配置（P0）**
  - 选中 ArtMesh/变形器 → 绑定最多 3 个参数，编辑每个参数的 key 列表（默认值必须包含且为 default，2~5 个，严格递增）；界面展示需生成的笛卡尔积关键形网格（各轴 key 排列）；自动创建/补全缺失关键形；移除绑定清理关键形。
  - 验收：绑定后自动生成完整网格并可切换每个关键形编辑；非法 key 配置被拦截；导出通过校验。
- [ ] **E-13 关键形（Keyform）编辑与插值预览（P0）**
  - 在关键形网格中切换/选择当前关键形；编辑顶点/控制网格/变换，自动保存到对应关键形（默认关键形实时同步静态 `vertices`/`restTransform`/规则网格）；关键形复制、粘贴、重置；拖动参数滑杆时多线性实时插值预览；支持“记录当前姿态为关键形”；多轴网格记忆（P1）。
  - 验收：默认组合改动同步静态数据且通过 1e-6 一致性校验；单轴/多轴关键形插值无跳变；修改后重开工程不丢；与 core 黄金姿态一致。

#### 阶段 E4：动作与时间轴

- [ ] **E-14 动作列表与元数据编辑（P0）**
  - Motion 增删改、复制、重命名（合法 id）；`action` 从内置动作清单选择或自定义输入；`durationMs/loop/loopCount/weight/fadeInMs/fadeOutMs`；标签编辑（mood/event/minLevel 可选）；事件列表（时间、特效/表情选择）；重复 action 提示与权重说明。
  - 验收：字段校验完整；删除/改名时引用（默认待机动作、事件表情）联动提示；可保存导出。
- [ ] **E-15 参数时间轴与关键帧编辑（P0）**
  - 时间轴面板：行=参数轨道，支持添加/删除轨道（override/add）、关键帧增删拖动、时间与数值输入、缓动选择（linear/easeIn/easeOut/easeInOut/step）、首尾夹持；播放/暂停/循环、时间标尺拖动、吸附；事件标记显示；舞台实时预览（时间轴驱动 core 参数状态）。
  - 验收：时间轴求值与 core `MotionPlayer` 一致；循环运动首尾衔接正确；事件到点触发预览；键盘快捷键可用。
- [ ] **E-16 待机动作与动作切换预览（P0）**
  - 指定 `defaults.idleMotionId`；舞台提供“待机/播放选中动作/停止/模拟口型/模拟表情”控制；播放动作时按淡入淡出叠加在待机上，结束后回待机；事件特效用简单占位提示预览。
  - 验收：待机循环 + 动作覆盖 + 结束回落行为与桌面运行时一致；可连续切换动作不残留参数。

#### 阶段 E5：表情、口型与眨眼

- [ ] **E-17 表情编辑（P0）**
  - 表情列表与增删改（id/name/emotion 可选）；参数表格（仅列出常用/已绑定参数或全部参数）输入值（越界即时提示）；mode override/add；fadeIn/fadeOut；一键从当前参数滑杆捕获为表情；预览表情叠加在待机/动作上的效果。
  - 验收：导出表情通过校验；staged 预览与 core `expressionMixer` 一致；emotion 下拉与现有情感枚举一致。
- [ ] **E-18 口型同步与自动眨眼预览（P0）**
  - 预览控制“模拟说话”（使用与运行时相同的口型曲线/节奏，可调语速）与自动眨眼开关/间隔/时长（`defaults` 字段编辑）；展示最终参数覆盖优先级（可在调试面板查看每层参数来源）；提示模型缺少 `mouthOpen`/`eyeOpen*` 参数。
  - 验收：说话时嘴部参数按曲线张合、结束后恢复下层；眨眼期间眼睛闭合；不影响其他参数；与桌面 core 行为一致。

#### 阶段 E6：物理

- [ ] **E-19 物理配置与实时模拟（P0）**
  - 物理项增删改：id/name、输入参数及权重（添加/删除，最多 4）、输出参数（不能与其他物理输出重复）、stiffness/damping/gravity/wind/maxSpeed；预设模板（头发/尾巴/配饰）；实时模拟：在参数滑杆或动作播放时运行 core `PhysicsSimulator`，舞台显示输出效果；重置状态按钮；稳定性警告（damping 过低、stiffness 过高等）。
  - 验收：物理预览与 core 固定步长模拟一致；修改输入/输出参数联动校验；导出通过校验。
- [ ] **E-20 物理冲突与稳定性校验（P1）**
  - 校验 `output` 被 Motion 轨道/Expression 驱动时提示；输出参数非对称区间提示平衡点说明；物理输入含未声明参数/权重为 0/无输入拦截；物理项环/链检查；实时模拟下显示当前 `x/v` 调试值（P2）。
  - 验收：所有冲突在问题面板可定位；不会出现 NaN/发散（极端值被夹持）。

#### 阶段 E7：导出、导入与桌面联通

- [ ] **E-21 模型校验与导出（P0）**
  - 复用 core `validateCharacterModel` 做实时校验面板（按路径定位到对应面板元素）；导出统计（mesh/顶点/关键形/动作/物理数、预计文件大小）；导出 ZIP（`model.json` + `textures/*.png`，图片按 `images` 引用重命名打包）与分文件下载；只导出被引用的图片；导出前强制校验通过（error 阻断，warning 可继续确认）。
  - 验收：导出的 ZIP 解压后 `model.json` 能被桌面端直接加载并通过 core 校验；无多余文件；中文文件名/Windows 路径正常。
- [ ] **E-22 模型导入与工程保存（P0）**
  - 读取已有模型 ZIP/目录（`model.json` + 图片）导入工程作为初始数据（可继续编辑）；工程保存/打开 `.dbproj.json`；处理 formatVersion 兼容/迁移；导入时校验失败给出可读错误。
  - 验收：导出→重新导入→再次导出不丢字段；与桌面示例模型互导通过。
- [ ] **E-23 与演出模块打通（P0）**
  - 候选池/台词/素材映射/演出模拟器接入角色模型：`action` 下拉选项 = 内置动作 + 当前模型 Motion 的 action；候选校验使用合并动作目录；模拟器可把候选 action 映射为模型 Motion 并展示参数/姿态预览（或至少校验可解析）；动作标签与心情/关系阶段复用现有模拟逻辑；旧图集工程不受影响。
  - 验收：模型新增 action 可直接在候选池选择并通过校验；演出模拟能解析到对应 Motion；旧候选池配置加载不报错。
- [ ] **E-24 导出指引与桌面端工作流（P1）**
  - 导出面板显示安装指引：推荐 `userData/models/` 或环境变量 `DESKBUDDY_MODEL_DIR` / 开发态 `config/models/`；一键复制/下载说明；提示桌面端“重新加载角色模型”入口；可选生成模型缩略图/信息卡。
  - 验收：按指引放置后桌面端可加载（人工/E2E 验证）；不需要改代码。

#### 阶段 E8：高级与演出全外置（P1/P2）

- [ ] **E-25 遮挡蒙版（Clipping Mask）（P1）**
  - 数据与运行时：新增遮罩 ArtMesh（作为 mask，不直接绘制），子 ArtMesh 声明 `mask: { meshId }` 或变形器分组遮罩；Phaser 侧用 stencil/几何裁剪实现（P2 评估 Mesh2D 方案）；编辑器绘制蒙版区域、绑定被遮罩层、预览；导出校验引用合法。数据契约版本升至 1.1（向后兼容）。
- [ ] **E-26 混合模式、图层组与高级渲染（P1/P2）**
  - blendMode 全量支持与验证（add/multiply/screen）；图层组（父子渲染层级）与组透明度/变形器共享；可选的简单发光/阴影参数（着色器效果列入 P2 评估）；性能统计显示 draw call/顶点数。
- [ ] **E-27 演出全外置配置编辑（P1）**
  - 将目前硬编码的待机主动演出（`ambient.ts` 40 条）、点击回应（17 条）、表演指令关键词（`commandIntent.ts`）、聊天快捷指令映射、插件动作展示配置数据化并在编辑器维护，导出到 `config/performance/*.json` 或扩充 `performance-pool.json`；桌面端改为读取配置并保留内置默认回退；需先在 core 定义新契约与校验。
- [ ] **E-28 纹理图集打包与性能工具（P1）**
  - 多图层图片自动打包为 1~2 张图集（最大边/空隙/是否旋转参数），ArtMesh 的 UV 自动重映射；导出时更新 `images`；显示纹理内存、顶点/三角形/关键形规模提示超限；可选压缩（WebP 导出评估，现无 WebP 导出）。
- [ ] **E-29 预设、模板与批量操作（P1）**
  - 新建角色向导（画布/标准参数/眨眼/待机呼吸/发丝物理预设）；动作模板（挥手、点头、眨眼、说话）；批量关键形复制/镜像参数（如 eyeOpenLeft→Right）；导入现成物理/眨眼配置；示例工程模板。
- [ ] **E-30 外部格式与素材交换（P2）**
  - PSD 图层导入（通过浏览器端解析库或用户预先导出为 PNG 多文件；不引入重依赖为原则）；图集/旧帧动画资源迁移为图层；模型包分享与校验 CLI 评估。
- [ ] **E-31 黄金姿态与跨端一致性测试（P0，随 E0 起持续）**
  - core/编辑器/桌面共享一组黄金模型与参数组合，输出固定精度顶点快照；编辑器 test 断言其预览求值与 core 快照一致；桌面 E2E（mock 模型包）断言加载/Fallback；物理固定步长时间序列快照；每次模型契约变更同步更新。
  - 验收：CI 中 core 单元测试 + editor 单测覆盖关键形/变形器/混合/物理/校验；桌面加载器单测（主进程纯函数部分）。
- [ ] **E-32 数据版本兼容与迁移工具（P1）**
  - `formatVersion` 1.x 小版本迁移器（如 E-25 蒙版加入后的 1.0→1.1 默认补全）；旧工程 `deform` 预留字段迁移到新参数模型；导出时 `formatVersion` 写当前支持版本；桌面端遇到高版本主版本明确报错并提示升级。

### 6.3 编辑器阶段验收总览

| 阶段 | 完成任务 | 退出标准 |
| --- | --- | --- |
| E0 | E-01~E-03 | 可与 core 同源预览示例模型；工程可存读；模块框架/撤销可用 |
| E1 | E-04~E-07 | 多图层导入、自动生成与手工编辑合法 ArtMesh、属性与层级可配 |
| E2 | E-08~E-10 | 可创建嵌套 Warp/Rotation 变形器并实时预览，父子与循环校验通过 |
| E3 | E-11~E-13 | 标准/自定义参数可驱动模型，关键形完整编辑且默认一致性校验通过 |
| E4 | E-14~E-16 | 可制作带事件/轨道的动作并在待机/切换预览中验证；导出通过校验 |
| E5 | E-17~E-18 | 表情、口型同步、自动眨眼预览与桌面口径一致 |
| E6 | E-19~E-20 | 可配置并实时模拟头发等物理摆动，冲突校验完整 |
| E7 | E-21~E-24 | 导出 ZIP 可被桌面端直接加载；候选池可选模型动作；无需改代码完成安装 |
| E8 | E-25~E-32 | 蒙版/高级渲染按需、演出配置数据化、图集优化、全量黄金测试与迁移 |

---

## 7. 里程碑与推荐开发顺序

### M0 决策验证（最先做，0.5~1 天量级）

- **R-01 Phaser 4.3 `Mesh2D` 技术验证**：动态顶点、UV、多网格 depth/alpha/blend、dataURL 纹理、销毁释放、性能基准；若不可用确定自研 WebGL 绘制层范围。

### M1 动作数据驱动运行时（当前优先，不依赖编辑器）

1. **R-02 共享类型与校验**：`packages/types` 增加 `CharacterModelDocument` 等类型与 IPC 契约；`packages/core/src/character/modelValidation.ts` + 单测（含第 3.15 节示例、各种非法用例、上限）。
2. **R-03 关键形与参数求值**：`keyform.ts`、`deformers.ts`（含 warp 双线性/rotation 仿射/父链）；黄金姿态单测（转头、张嘴、呼吸、发丝旋转）。
3. **R-04 参数混合、动作与表情**：`motionMixer.ts`、`expressionMixer.ts`、`mouth.ts`、`physics.ts`、`characterRuntime.ts`；覆盖优先级（口型/眨眼/物理覆盖）、循环/事件/淡入淡出、固定步长物理确定性测试。
4. **R-05 桌面模型包加载 + IPC**：`characterModel.ts`、目录优先级、缓存、`agent:get-character-model` / `agent:reload-character-model` / `character:model-updated`、preload/types、校验与回退日志、纯函数单测。
5. **R-06 Phaser 模型运行时渲染**：`CharacterModelRuntime` + `PetScene` 接入（Mesh2D 渲染、坐标转换、zIndex/opacity/blend、纹理创建与释放、replace/rebuild、事件回传）；`setSpeaking`/眨眼/表情映射/动作播放/回待机；模型缺失时保持现有逻辑。
6. **R-07 演出/指令/工具动态动作接入**：`ActionCatalog` 与 `PerformanceDirector`/候选池校验/`pet-expression`/`AgentHost` 系统提示词适配；`PetController`/`PerformanceRuntime`/聊天快捷指令的动作透传；模型模式行为验证。
7. **R-08 示例模型包与 E2E/文档**：生成带简单占位图（纯色/简单图形）的 `demo` 模型包（`userData/models` 或开发目录/临时 `DESKBUDDY_MODEL_DIR`）；E2E 增加模型加载、动作触发、口型/眨眼可见性（截图/DOM 日志）、损坏模型回退占位；补 CLAUDE.md/文档统计。

**M1 验收**：不改代码，仅放置合法模型包（含自定义 `look_around` 动作），桌面宠物即以分层网格渲染；待机呼吸/眨眼/头发物理摆动正常；聊天或候选池触发 `look_around` 时头部网格按关键形转动、嘴部随说话张合、事件特效出现；移除/损坏模型包后回退图集/占位角色；`pnpm typecheck/test/lint/build` 与 `pnpm test:e2e` 通过。

### M2 编辑器 MVP（能制作模型 + 基础动作）

- E-01~E-03（工程/预览/框架）→ E-04~E-07（图层与 ArtMesh）→ E-08~E-10（变形器）→ E-11~E-13（参数与关键形）→ E-14~E-16（动作）→ E-21~E-23（导出/导入/演出打通）→ E-31（黄金测试）。
- 验收：使用编辑器从多张 PNG 制作一个能眨眼、张嘴、转头、呼吸、播一个自定义动作的角色并导出 ZIP；安装到桌面端生效；候选池可选择该动作；编辑器预览与桌面姿态一致。

### M3 表情、口型、物理完善

- E-17~E-20（表情/口型眨眼预览/物理编辑与校验）→ E-24（安装指引）→ E-18 与桌面口型曲线完全同源。
- 验收：编辑器内完成表情、自动眨眼、说话口型、头发物理调参；导出后桌面表现一致；无需改代码。

### M4 高级能力与演出全面外置

- E-25（蒙版）→ E-26（混合/性能）→ E-27（待机/点击/指令/快捷动作数据化）→ E-28~E-30（优化/预设/外部格式）→ E-32（迁移）。
- 验收：角色遮挡关系（刘海遮眼、手臂遮身）正确；待机主动演出和指令词表可在编辑器配置并导出；桌面端不再需要为新增演出改代码。

### 与旧计划的衔接

- 原《数据驱动动作与骨骼动画方案-v1》的“动作包/骨骼关键帧”思路不再采用，文档已由本文替代；
- 原规划中仍然有效的方向（演出全外置、`ActionCatalog` 动态动作、模型包目录/校验/回退、编辑器导出到桌面、分模块测试与提交）并入本文对应章节（3.11、5.4、5.5、6.2、7）。

---

## 8. 风险与默认决策

| 风险/问题 | 默认决策 / 缓解 |
| --- | --- |
| Phaser 4.3 Mesh2D 动态更新或渲染能力不足 | R-01 最先验证；备选自研 WebGL 网格渲染层，core 数据契约与求值不变 |
| Warp 双线性 + 关键形多线性是否足以表现转头/五官联动 | 通过 Warp 网格密度与嵌套 RotationDeformer 实现；`headAngleX/Y/Z` 三参数网格可覆盖转头；后续 E-26 评估更多网格类型（P2） |
| 多轴关键形数据量膨胀 | 每目标 ≤3 参数、每轴 2~5 key、关键形 ≤64；文件 ≤8MiB；编辑器 E-28 图集与规模提示；必要时后续增加稀疏/差分压缩（1.x 兼容扩展） |
| 物理输出与动作参数冲突 | 校验 warning；输出层始终最后生效；编辑器提示不要在 Motion 里驱动物理输出参数 |
| 编辑器预览与桌面渲染不一致 | 求值/物理/口型全部复用 `@deskbuddy/core`；黄金姿态测试（E-31）；WebGL2 预览与 Mesh2D 同坐标/同 UV 约定；R-01 固化 flipV/绕序 |
| Mesh2D 每网格一次绘制导致 draw call 多 | 上限 120 Mesh2D；E-28 纹理图集合并减少纹理切换；必要时后续评估合并同纹理网格批处理 |
| 口型同步非真实音频驱动 | v1 复用现有说话开合节奏（伪口型）；后续可选接入 TTS 音频分析（P2，不改数据契约） |
| 无模型时与新动作数据化的兼容 | `ActionCatalog` 在无模型时等于内置 26 动作；旧候选池/工具/指令保持原行为；测试覆盖双模式 |
| 打包态模型目录在安装目录受限 | 首选 `userData/models` + 设置页重载；开发/高级用户可用 `DESKBUDDY_MODEL_DIR`；打包内置示例放 `config/models` |
| 浏览器导出多文件路径丢失 | 主推 ZIP（fflate）；分文件下载给明确目录说明；编辑器不直接写系统文件系统 |

---

## 9. 相关文件与文档

- 现有演出契约与实现：`packages/types/src/performance.ts`、`packages/core/src/performancePool.ts`、`performanceDirector.ts`、`configValidation.ts`、`assetFallback.ts`、`ambient.ts`、`commandIntent.ts`；
- 现有 Phaser 表现层：`packages/phaser/src/petScene.ts`、`petController.ts`、`performanceRuntime.ts`、`placeholderScene.ts`、`sceneUtils.ts`；
- 桌面加载/IPC：`apps/desktop/src/main/atlasAssets.ts`、`paths.ts`、`ipc.ts`、`channels.ts`、`services.ts`、`src/preload/index.ts`、`src/renderer/windows/pet/PetWindow.tsx`、`src/renderer/lib/performance.ts`；
- 编辑器：`apps/editor/src/lib/{project.ts,deform.ts,validation.ts,export.ts,simulation.ts,constants.ts}`、`src/store/editorStore.ts`、`src/modules/sprite/*`、`src/modules/performance/*`、`src/modules/export/*`；
- 文档索引：`docs/README.md`；相关规范：`docs/配套素材与演出编辑器设计-v1.md`、`docs/技术栈与目录结构规范-v1.md`、`docs/桌面AI萌宠功能清单-v1.md`、`docs/MVP任务拆分-v1.md`。
