# 隐私政策 · Privacy Policy

**Swipe Forward to Close**

最后更新 / Last updated: 2026-12-05

---

## 中文

### 概述

本扩展不收集、不上传、不存储任何浏览数据。它没有网络请求，也没有任何形式的分析或追踪，不包含第三方 SDK。

### 扩展处理什么

**不读取网页内容。** 内容脚本只监听水平方向的滚轮事件（`wheel`）来计算滑动距离，不读取页面文字、图片、表单或任何页面数据。

**不记录浏览历史。** 扩展通过浏览器内置的 Navigation API（`window.navigation.canGoForward`）查询当前标签页能否前进。这个查询在内存中瞬时完成，不写入任何地方。

**不识别身份。** 没有账号系统，不生成用户 ID，不采集设备指纹。

### 本地存储

扩展使用 `chrome.storage.sync` 保存**你自己设置的偏好**：滑动距离、指示器大小与透明度、是否显示数字进度、是否启用、是否显示指示器、是否反转方向、是否保护固定标签页、是否保留最后一个标签页。

这些值只包含数字和布尔值，不含任何个人身份信息或浏览数据。

如果你在 Chrome 中登录账号并开启了同步，这些偏好会随 Chrome 自身的同步机制在你的设备间同步。该过程由 Google 提供，不由本扩展控制。不希望同步可以使用 `chrome.storage.local` 的修改版本自行构建。

### 数据共享

不向任何第三方共享、出售或转让任何数据。

### 权限用途

| 权限 | 用途 |
| --- | --- |
| `storage` | 保存上述用户偏好 |

扩展不申请任何主机权限（host permissions），不使用 `<all_urls>` 读取页面内容。

### 关于关闭标签页

扩展在满足你设定的条件时调用 `chrome.tabs.remove()` 关闭当前标签页。这是你通过滑动手势明确触发的动作；扩展不会自行关闭标签页。

### 联系方式

通过本项目的 GitHub Issues 联系。

---

## English

### Summary

This extension does not collect, transmit, or store any browsing data. It makes no network requests and contains no analytics, tracking, or third-party SDKs.

### What the extension processes

**It does not read page content.** The content script observes horizontal `wheel` events only, to measure swipe distance. It does not read page text, images, forms, or any page data.

**It does not record browsing history.** The extension queries `window.navigation.canGoForward` to check whether the current tab can navigate forward. This check happens in memory, momentarily, and is written nowhere.

**It does not identify you.** There is no account system, no generated user ID, and no device fingerprinting.

### Local storage

The extension uses `chrome.storage.sync` to save preferences you set yourself: trigger distance, indicator size and opacity, whether to show numeric progress, whether the extension and indicator are enabled, whether the direction is inverted, and whether pinned tabs and the last tab in a window are protected.

These values are numbers and booleans only. They contain no personally identifiable information and no browsing data.

If you are signed in to Chrome with sync enabled, these preferences may be synchronised across your devices by Chrome itself. That process is provided by Google and is not controlled by this extension. If you would rather not sync, build from source with `chrome.storage.local` substituted.

### Data sharing

No data is shared with, sold to, or transferred to any third party.

### Permission usage

| Permission | Purpose |
| --- | --- |
| `storage` | Save the user preferences listed above |

The extension requests no host permissions and does not use `<all_urls>` to read page content.

### About closing tabs

When the conditions you configured are met, the extension calls `chrome.tabs.remove()` to close the current tab. This is an action you explicitly trigger with a swipe gesture; the extension never closes tabs on its own.

### Contact

Open an issue on this project's GitHub repository.