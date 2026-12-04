# Swipe Forward to Close

**MacBook 触控板上的浏览器补丁：双指左滑前进到头时，再滑一段距离直接关掉这个标签页。**

Chrome 已经支持双指左右滑前进/后退。但当你已经在历史最末端、没有可前进的页面时，继续左滑什么都不会发生——你只能用 `⌘W` 或者去点标签上的 ×。这个扩展补上了最后一个动作：**滑到头，继续滑，标签页关闭。**

<p align="center">
  <img src="assets/demo-settings.png" width="720" alt="设置面板">
</p>

## 为什么是"滑够距离"而不是"停住几秒"

这是本项目唯一值得解释的设计决定。

macOS **不会**向网页报告手指何时抬起。手指停在触控板上不动，和已经松开离开触控板，对网页来说完全一样——都是 `wheel` 事件停止。

所以任何"停住 N 毫秒就关闭"的方案都有同一个致命缺陷：**它会在每次滑动的自然结束时关闭标签页**。用户以为自己只是在滑，实际上已经在关页面；倒计时显示与否毫无区别，也无法通过松手取消。

本项目只判断一件事：**距离**。

```
滑动      →  圆环随距离填充，显示 "134 / 200 px"
滑满距离  →  立即关闭标签页
停手      →  手势丢弃，圆环淡出
往回拉    →  距离回退；退到 0 取消
```

- 没有等待，没有倒计时
- 滑得不够就绝不会关
- 停手后再次滑动从零开始，不会跨手势累加
- 惯性尾巴（甩动后的余量）不计入距离，所以"甩一下"关不掉页面

## 特性

- **只在前方无路可走时介入** — 有可前进的页面时，完全交给 Chrome 原生手势，扩展不拦截、不重复前进
- **不打断横向滚动** — 页面或容器能横向滚动时让位（地图、轮播图、代码编辑器）
- **可调触发距离** 20–400px，默认 200px
- **可选视觉反馈** — 屏幕边缘的进度圆环，可调大小、透明度、是否显示数字
- **安全默认** — 固定标签页、窗口最后一个标签页默认不关闭
- **零网络请求**，不读取页面内容，只申请 `storage` 权限

## 安装

这是一个未打包扩展，需要手动加载（Chrome 应用商店里没有发布）。

```bash
git clone https://github.com/bytehola/swipe-forward-to-close.git
cd swipe-forward-to-close
```

1. 打开 `chrome://extensions`
2. 打开右上角「开发者模式」
3. 点击「加载已解压的扩展程序」
4. 选择仓库里的 **`src`** 目录
5. 刷新已打开的网页

也可以先打包再解压安装：

```bash
sh scripts/package.sh     # 产物在 dist/swipe-forward-to-close.zip
```

## 使用前提

- **macOS** 桌面版 Chrome
- Chrome 设置里「使用双指在页面间轻扫」必须开启（`设置 → 外观` 或 `chrome://settings/appearance`）

不生效的页面：`chrome://` 开头的页面、新标签页、Chrome 应用商店、PDF 阅读器、跨域 iframe 内部。

## 设置

点击扩展图标打开设置面板。改动即时保存，下一手势立刻生效。

| 设置 | 默认 | 范围 |
| --- | --- | --- |
| 滑动距离 | 200 px | 20 – 400 |
| 指示器大小 | 40 px | 28 – 72 |
| 指示器透明度 | 50 % | 20 – 100 |
| 显示数字进度 | 开 | — |
| 启用 | 开 | — |
| 显示指示器 | 开 | — |
| 反转滑动方向 | 关 | — |
| 保护固定标签页 | 开 | — |
| 保留窗口最后一个标签页 | 开 | — |

设置面板跟随系统亮暗外观，响应「提高对比度」和「减弱动态」。

## 工作原理

```
content script                     service worker
──────────────                     ──────────────
wheel 事件（passive）
  ├─ 纵向为主？→ 忽略
  ├─ 惯性尾巴？→ 丢弃手势
  ├─ canGoForward 为 true？→ 完全不介入
  └─ 累计距离 ≥ 阈值 → 发送消息 ──→ 检查固定/最后标签
                                       └→ chrome.tabs.remove()
```

几个关键实现点：

**不拦截原生手势。** 默认 `passive` 监听，从不 `preventDefault()`。只有在确认当前标签页无法前进后，才临时挂一个非 passive 监听阻止 Chrome 的 overscroll 处理吞掉后续事件；手势结束立即卸载。

**惯性识别。** `WheelEvent.momentum` 为 `true` 时直接采信。这个属性依赖 `momentum_phase`，在手指移动期间几乎总是 `false`，所以为 `false` 时继续走形状判断：事件密集到达、幅度严格单调递减、且低于本次手势峰值 45%，才判定为甩动尾巴。静止噪声因为事件稀疏无法满足条件。

**手势生命周期。** 260ms 无输入即丢弃手势。这既实现了"停手就消失"，也防止两次独立滑动被累加成一次。

**可见性用 CSS 变量驱动。** 尺寸、透明度通过自定义属性下发，改设置时直接重绘已存在的元素，无需刷新页面。

**样式经 manifest 注入。** 放在 shadow root 里的 `<style>` 仍受页面 `style-src` CSP 约束，严格策略下会被静默丢弃；manifest 的 `content_scripts.css` 由浏览器应用，不受影响。

## 固定的扩展 ID

`manifest.json` 里内嵌了公钥 `key`，因此本扩展的 ID 永久固定为：

```
mcfgligidjhfjengblpjdaigeaedmcmo
```

这带来三个实际好处：

- 重新加载、换机器、更新版本，ID 不变，`chrome.storage.sync` 里的设置不会丢
- 任何引用该 ID 的外部配置（例如企业策略、导航白名单、书签式安装链接）不会失效
- 分发给别人时，每个人装出来的是同一个扩展，而不是各自随机的 ID

ID 由公钥 SHA-256 的前 16 字节推导，公钥不变则 ID 不变。

### 私钥

与 `key` 配对的私钥**不在仓库里**，也不会被提交（`.gitignore` 已排除 `.keys/` 与 `*.pem`）。

- 私钥用于给 `.crx` 签名。只分发未打包目录（加载已解压的扩展）时用不到它
- 如果需要发布 `.crx`，必须用同一把私钥签名，否则 ID 会变
- 私钥丢失的后果：无法再产出同 ID 的更新包。需要重新生成密钥对并改 ID
- **私钥一旦泄露，任何人都能伪造一个同 ID 的扩展覆盖安装**。把它当作密码对待，不要放进 CI 变量以外的任何地方

重新生成密钥对：

```bash
mkdir -p .keys && chmod 700 .keys
openssl genrsa -out .keys/extension-key.pem 2048
openssl rsa -in .keys/extension-key.pem -pubout -form DER -out .keys/public-key.der
python3 scripts/embed_key.py    # 写入 manifest 并打印新的 ID
```

## 开发

```bash
node test/logic-test.mjs      # 手势状态机、指示器、惯性判定（34 项）
node test/options-test.mjs    # 设置面板控件与持久化（11 项）
sh scripts/package.sh         # 打包并校验，产物在 dist/
python3 scripts/make_icons.py # 重新生成图标
```

测试用 Node 的 `vm` 模块把真实的 `content.js` / `options.js` 跑在最小 DOM 桩上，**不需要启动浏览器**。

```
src/
  manifest.json       MV3 清单
  content.js          手势状态机 + 指示器
  indicator.css       指示器样式（manifest 注入）
  background.js       标签页关闭与保护检查
  options.html/js     设置面板
  icons/              16 / 32 / 48 / 128

test/
  logic-test.mjs      内容脚本逻辑测试
  options-test.mjs    设置面板测试

scripts/
  package.sh          打包 + 提交前校验
  make_icons.py       图标生成（纯 Python，无依赖）
```

## 已知限制

- **仅 macOS。** 依赖 macOS 触控板产生的 `wheel` 事件特征与 `NSEvent.momentumPhase`。
- **Chrome 158 上 `WheelEvent.momentum` 实测为 `undefined`。** 惯性判定主要依靠形状启发式，阈值（45% 峰值、8px 最小峰值）来自对触控板行为的推断，不是实测标定数据。
- **触控板加速度会影响手感。** 慢速滑动时 Chrome 会对累计像素做压缩，同样的手部位移得到的距离更小。觉得迟钝就调低触发距离。
- **关闭不可撤销。** `⌘⇧T` 能恢复标签页，但页面内的表单状态可能丢失。这就是默认保护固定标签页和最后一个标签页的原因。

## 隐私

不收集、不上传任何数据，无网络请求。只有 `chrome.storage.sync` 保存你自己的设置。详见 [PRIVACY.md](PRIVACY.md)。

## License

[MIT](LICENSE)