# Orahako UI/UX 设计与组件规范

本文件汇总 Orahako 默认 Shell、内置插件与外部插件的界面共识。写新页面、改造交互或做视觉审计前先读本文件。

**阅读约定**：涉及安全区、深色/背景图可读性、手势穿透与 React Hooks 的条目为技术底线；其余视觉与交互条目为默认倾向，存在明确场景理由时可协商偏离。

---

## 1. 视觉基调与表面层级

- **整体调性**：轻盈、克制、偏 iOS 原生质感。使用浅灰画布（`bg-background`）+ 分组表面（`bg-card`），优先靠留白、排版层级与柔和阴影区分区域，减少生硬实线框。
- **避免“卡片套卡片”**：常规内容区不在已有边框卡片内再嵌套边框卡片；子区块优先用留白、轻量底色（`bg-muted/50`）或分组列表区分。
- **语义 Token（深色模式与自定义背景图兼容）**：
  - Orahako 支持深色模式、自定义背景图与卡片样式（`data-shell-card-style`）。
  - 常规表面与文字使用语义 Token（`bg-background`、`bg-card`、`bg-muted`、`text-foreground`、`text-muted-foreground`、`border-border`），避免写死 `bg-white` / `bg-black` / `text-gray-*`（图片或暗色遮罩上为保对比度的文字除外）。
- **复杂画布上的浮层**：悬浮在地图、图片等复杂背景之上的控件，优先用柔和磨砂面 + 极弱阴影（如 `bg-card/85 backdrop-blur-md shadow-sm`），避免生硬的实色白描边。
- **分组、分割线与列表字重**：设置项、信息列表、评论区优先用 `GroupedList`（仿 iOS 图标后缩进断线），避免手写通栏实线分割；单行导航/配置项标题用 `text-[15px] font-normal`（桌面 `md:text-sm`），仅在下方有副文案的双行条目或实体卡片标题上用 `font-medium` 拉开层级。
- **面向用户而非开发者**：界面是给用户使用的，不是给开发者写文档的。一切文案与信息展示从用户体验出发——用自然、简明的人话，去掉无信息增量的装饰文案、重复标题与多余图标（不使用 Emoji 充当 UI 图标，彩蛋与轻量交互不写说教引导文案），不向普通用户暴露内部协议、接口名、工程术语或原始调试数据（排障信息统一收口到 `debug.panels` 槽位）；所有可见文案与占位符均走词典 `t()`。视觉重心与数学对齐冲突时优先光学对齐。
- **按平台能力洁净裁剪**：当前平台不支持的能力（如无后台动态、无原生通知渠道）以及用户关闭在线服务后的联网入口，直接隐藏对应设置项与入口，不留无效占位或灰显开关。
- **主题色与动态取色语义分工**（彩色主题与动态取色下 `--foreground` 与 `--primary` 会明显分化，需按视觉角色区分，优先复用 `@orahako/ui-primitives`）：
  1. **主操作 / 强激活 / 唯一焦点 → `bg-primary text-primary-foreground`**：主按钮、开关开启、进度条、选中筛选标签等（不用 `bg-foreground text-background` 替代）。
  2. **轻激活 / 带底盒图标容器 → `bg-primary/10 text-primary/85 dark:bg-primary/14 dark:text-primary/90`**（选中胶囊用 `bg-primary/12 text-primary dark:bg-primary/18`）：底栏选中态、`GroupedListIcon`、`EmptyMedia(icon)`、二级选中标签等（不用 `bg-muted text-foreground`）。
  3. **正文 / 副文案 / 无底盒辅助图标 → `text-foreground`、`text-muted-foreground`**：标题、列表箭头、待机图标等，不随意染成 `text-primary`。
  4. **叠层对比元素 → `bg-foreground`**：`Tooltip` 浮层、叠加在 `bg-primary` 进度条上的刻度线或指针圆点。

---

## 2. Shell 几何、渐隐蒙版与安全区

- **复用壳层内容边距**：常规业务页由宿主 Shell 统一接管内容最大宽度与外边距，页面根容器直接编排内容间距即可，避免再套一层限宽与内边距造成双重缩进。
- **沉浸阅读**：`fullscreen: true` 的子页保留宿主顶栏。需要同时隐藏顶栏、侧栏和底部导航时，使用 `immersive: true`，页内提供调用 `router.back()` 的退出按钮，保留 `parent` 供直达链接返回。默认 Shell 已避让上下安全区，页面自行处理长内容滚动。
- **融入壳层蒙版**：宿主移动端顶栏与底栏自带渐隐毛玻璃蒙版（`data-shell-header-scrim` / `data-shell-bottom-scrim`，`z-40`）。滚动内容与全出血画布（如选座地图 `fixed inset-0 z-10`）应自然滑入蒙版下方，避免再包外框把画布切死。
- **安全区与底栏避让（技术底线）**：全屏查看器、悬浮底部条与固定定位控件需依赖宿主 CSS 变量，避免与 Android 状态栏或底部导航栏重叠：
  - `--safe-area-inset-top`（回退 `env(safe-area-inset-top, 0px)`）
  - `--safe-area-inset-bottom`（回退 `env(safe-area-inset-bottom, 0px)`）
  - `--shell-bottom-inset`（**已包含 `--safe-area-inset-bottom`、移动端底栏与 `shell.dock` 总高度**，由宿主 Shell 独家维护、插件只读；悬浮提示条、FAB、抽屉等底部避让优先读取此变量，移动端可回退至 `var(--mobile-bottom-nav-height, calc(4rem + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))))`，桌面端可回退至 `var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))`）
  - `--shell-dock-height`（当前 `shell.dock` 实测高度，仅在有底栏内容渲染时存在；宿主侧边栏自动按此高度避让）
  - `--mobile-bottom-nav-height`（仅移动端底栏自身高度，**已包含 `--safe-area-inset-bottom`**，禁止再额外累加安全区；回退值应写为 `calc(4rem + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))`）
  - **持久化全局底栏走 `shell.dock`，浮层/弹窗走 `shell.overlay`**：播放器、状态条等持久化底栏应以常规流式元素（禁止自带 `position: fixed`）注册到 `shell.dock`，由宿主在桌面端置底、移动端置于底栏正上方并自动将高度计入 `--shell-bottom-inset` 与侧边栏避让；请勿通过修改宿主私有选择器或向 `<html>` 写入自定义布局属性来强行改写壳层几何。
  - **页内 `position: fixed` 浮层须脱离页面过渡容器**：宿主页面进场动画会给页面容器施加 `transform`，导致内部 `fixed` 元素相对页面盒定位而漂移；悬浮提示/弹层应注册到 `shell.overlay` 或通过 `createPortal(..., document.body)` 渲染。层级约定：轻量非阻断浮层 `z-30`、底栏/dock/浮动提示 `z-40`、模态弹窗与全屏向导 `z-50`。
- **双端适配与顶栏稳定**：移动端表单/筛选优先走底部抽屉，桌面端走弹层或行内布局，标题右侧 Badge 合理并入行内；会动态变宽的状态指示应置于弹性留白末端，不放在可点击标题或分段 Tab 前方引起控件水平抖动。

---

## 3. 导航、操作槽位与总览挂件

- **页面级刷新与操作收口**：
  - **页面级刷新**：统一通过 `ui.registerPage({ pullRefresh })` 声明，由宿主 Shell 按端形态自动呈现（移动端默认下拉刷新手势，桌面端自动在顶栏显示统一刷新按钮；存在手势冲突的页面如拖拽画布/地图可设 `gesture: false`，关闭下拉手势并改为双端顶栏显示统一刷新按钮）。避免在 `shell.header.actions` 或正文手写重复的页面级刷新按钮。
  - **其他页面级主操作**：筛选、切换学期、新建、业务扫描/同步等页面级主操作优先注册到顶栏操作槽 `shell.header.actions`（右上角，保持轻量克制），避免在正文顶部堆叠多层操作栏与筛选条；声明了 `pullRefresh` 的列表页优先配合 `ValidatingList` 提供一致的刷新态反馈。
- **多 Tab 与视图切换**：页内多 Tab 优先用 `Tabs` + `SwipeableTabsPanels`（移动端自带左右滑动切 Tab）；独立多视图插件注册 `scope: "plugin"` 导航项，移动端由底栏呈现、桌面端内联于宿主 Shell 顶栏同行呈现，无需手写重复的桌面端跳转入口。
- **返回栈完整性**：抽屉、全屏查看器、子页面接入 `BackLayer` / `useBackHandler`；进详情页保留来源上下文，返回回到触发页（如从插件市场进详情，返回回到插件市场而非“已安装”）；桌面端同步由宿主 Shell 顶栏展示返回按钮。
- **桌面端信息密度与分栏**：
  - **低密度抬头与指标无框化**：人物抬头及周次、计数等简短摘要指标，优先使用无外框行内排版或紧凑指标带，避免低密度信息硬套等高卡片造成空洞留白；
  - **高矮卡片不锁死等高网格**：桌面端并排展示高度差异较大的卡片时，采用独立纵列流或按宽卡分段排布，避免矮卡下方出现大片纵向空白；
  - **总览挂件边界**：总览挂件只做高频状态速览与轻跳转，避免内嵌复杂表单或重交互流程。

---

## 4. `@orahako/ui-primitives` 组件选型

| 场景 | 优先使用 | 通常避免 |
| --- | --- | --- |
| 下拉选择（单选/枚举） | `ResponsiveSelect` | 裸 `<select>`、生硬桌面风下拉框 |
| 多条件筛选面板 | `FilterDrawer` / `FilterChips` / `FilterTrigger` | 正文堆砌多行表单控件 |
| 表单 / 编辑 / 详情弹层 | `ResponsiveModal`（移动抽屉 + 桌面 Dialog） | 移动端硬弹大号 `Dialog` 遮挡输入法 |
| 权限 / 安全 / 风险确认 | `Dialog`（双端居中，无输入二元决策，避免误触下滑关闭） | 需明确打断操作流的确认弹层误用底部抽屉 |
| 分组列表 / 详情条目 | `GroupedList` / `GroupedListItem` / `SectionCard` | 手写通栏 `border-b`、卡片套卡片 |
| 设置页分区与数值项 | `SettingsSection` / `SettingNumberInput` | 散落裸控件或风格不一的设置项 |
| 加载 / 空态 / 错误提示 | `EmptyState` / `LoadingCards` / `ValidatingList` / `useErrorToast` | 自造五花八门的骨架屏或裸文字 |
| 全屏图片查看器 / 大图预览 | `ImageLightbox`（内置双指缩放、橡皮筋回弹、下滑关闭、返回栈与安全区避让） | 手写全屏 `<img>` 遮罩或未防穿透的滚轮/手势缩放 |

**细节一致性**：同行按钮与标签保持统一高度与圆角（文件选择等触发器同样沿用 `Button` 形态，数值类输入补充合适的 `inputMode`）；详情弹层的多项属性优先收拢到 `GroupedList` 而非零散色块；含 `ring` 选中态的控件父容器留出内边距防止被 `overflow-hidden` 裁切；模式切换（如地图/列表）时顶部控制区保持高度稳定并带过渡动画。

---

## 5. 动效、手势与 Android WebView

- **克制连贯的过渡**：状态切换、展开收起、模式切换与子页进出保持平滑过渡，避免无过渡闪切，也避免多余的呼吸灯或波纹动效。性能优化或修复布局错位时，不以"静默砍掉既有过渡动画"代替完善动效；交互反馈宁轻勿重，不重要提示不滥用 Toast。
- **自定义缩放/拖拽画布（技术底线）**：
  - 同时监听 `onLostPointerCapture`，并在 Drawer/Modal 打开时清理残留指针，防止 Android WebView / Vaul 中断手势后“幽灵指针”卡死缩放；
  - 禁止在父画布 `onPointerDown` 阶段无条件调用 `setPointerCapture`（会截断桌面鼠标对子按钮的 `click` 派发）；应仅在确认拖拽超过阈值或进入双指手势后再捕获指针；
  - 在非被动 `touchmove` 上拦截多指手势，防止 Android WebView 原生视口双指缩放穿透整页；桌面端滚轮缩放同样须通过原生 `addEventListener("wheel", ..., { passive: false })` 拦截默认滚动，禁止在 React 合成 `onWheel` 内依赖 `preventDefault()`；
  - 局部横向/拖拽手势避让下拉刷新与 Tab 左右滑动。
- **叠加底图信息**：有清晰官方底图时优先直接复用，交互点位上不叠加冗余文字遮挡底图信息。
- **拍照与相册取图**：
  - 常规选图场景（头像、自定义背景、普通附件等）使用 `<input type="file" accept="image/*" />`，不强加 `capture` 属性以免阻断相册选图；
  - 需要现场拍照的场景（如签到、核验等）应分别提供独立的"拍照"（`<input type="file" accept="image/*" capture="environment" />`）与"从相册选择"（`<input type="file" accept="image/*" />`）入口，避免仅凭单个 `<input>` 依赖各端 WebView 默认行为；文件选中回调中及时清空 `event.target.value = ""`，确保连续选择同一文件也能触发 `onChange`。

---

## 6. 触感反馈（Haptics）

通过 `useHaptics()` 调用 `UiHapticEffect`，只在有物理边界或状态确认时触发：

- **适合触发**：抽屉开合、列表触顶/触底（最轻档）、开关切换（`toggleOn` / `toggleOff`）、长按/拖拽起手（`longPress` / `dragStart`）、关键操作确认/拒绝（`confirm` / `reject`）。
- **默认不震**：普通 Tab 切页、点击进入详情页、高频普通点击。

---

## 7. 交付前自检

1. 常规表面均用语义 Token，无意外“卡片套卡片”；主操作/选中态/带底盒图标容器均按 `primary` 语义分工，无误用 `bg-foreground` 或 `bg-muted text-foreground`。
2. 全屏层与底部浮层已适配 `--safe-area-inset-*` 与 `--shell-bottom-inset`（持久化底栏注册到 `shell.dock`）。
3. 移动端与桌面端均无溢出、挤压、裁切、控件抖动、异常留白或冗余滚动条。
4. 下拉用 `ResponsiveSelect`、表单/详情弹层用 `ResponsiveModal`（安全/权限类二元确认可用 `Dialog`）、模式切换高度稳定、`ring` 未被裁切。
5. 触感克制；自定义手势已防幽灵指针与 WebView 缩放穿透。
6. 所有 React Hooks（`useMemo` / `useEffect` / `useState`）均位于早期 `return` 之前。
