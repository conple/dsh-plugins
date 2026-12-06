# DSH Plugins

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）用的两个纯客户端插件。

| 插件 | 说明 |
|---|---|
| [天色 / dsh-sky-tint](plugins/dsh-sky-tint) | 让工作区底色跟着一天的天色和实时天气变 |
| [推理滑块 / dsh-effort-slider](plugins/dsh-effort-slider) | 模型选择器旁边的推理等级滑块，带渐变、粒子和水波 |

两个插件都是**纯客户端**（没有 Host 逻辑），关掉即恢复原样，不改你的会话数据。

---

## 天色 / dsh-sky-tint

![天色效果](plugins/dsh-sky-tint/docs/preview.svg)

用 DSH 客户端 `theme` 服务的 `overrideTokens` 叠一层 token：底色、卡片、悬浮层、侧栏、边框共 6 个表面，随时间线插值色相，再叠加 [Open-Meteo](https://open-meteo.com/) 的天气码（晴 / 多云 / 阴 / 雾 / 雨 / 雪 / 雷雨）。

- 输入框下方一枚胶囊显示「此刻 · 天气 · 城市」，点开可换城市（14 座）、只看时辰、恢复主题原色
- 胶囊左侧是当前城市的小剪影（纯 HTML + CSS 画的楼群和地标）
- 每分钟重绘一次；天气每 20 分钟刷新，超过 30 分钟未更新会标「天气待更新」
- 天气接口不需要 API Key，也不需要定位权限

**不覆盖**文字、品牌和状态色 —— 这些仍跟当前主题走。如果你用主题画廊的皮肤，6 个表面色会被天色接管，选「恢复主题原色」即可让出。

## 推理滑块 / dsh-effort-slider

在输入框工具行、模型选择器旁边放一个小滑块，切当前会话的推理等级。

- 档位来自所选模型自己声明的 `reasoning.efforts`（如 Off / Low / High / Max），模型不足两档时不显示
- 切换通过 DSH 的 `session.selectModel` 远端接口写进当前会话，和内置模型菜单共用同一份投影状态
- 外观：蓝紫粉渐变极光 + 向上飘的彩色粒子；颜色取自当前主题底色的色相，所以会跟着「天色」一起变
- 档位越高：粒子飘得越快、极光流动越快、光晕越亮；拖动时最多拖出 3 圈水波涟漪
- 拖动停手约 0.26 秒才提交，避免一路拖着狂发请求

## 安装

需要 DSH（开发时基于 `0.2.3-alpha.2`）。

```bash
git clone https://github.com/conple/dsh-plugins.git
cd dsh-plugins
```

然后任选一种：

**A. 命令行装进某个 profile**（推荐）

```bash
dsh plugin --profile desktop add ./plugins/dsh-sky-tint
dsh plugin --profile desktop add ./plugins/dsh-effort-slider
```

**B. 界面安装**：DSH → 插件 → 添加插件 → 选择本地的 `plugins/dsh-sky-tint` 或 `plugins/dsh-effort-slider` 目录。

安装后需要**重组合**才会加载客户端模块（在插件页把该插件开关拨一次，或重启 DSH）。

## 开发提示

- 改完 `client.js` 后必须触发 profile 重组合（`plugin_manager` 的 `set_plugin`，entryId 形如 `include:sky-tint`），刷新页面本身不够
- 两个插件都用 `theme/change` 事件监听主题变化；写 token 的那个要注意自己发出的回声，别形成死循环

## 许可证

[MIT](LICENSE)
