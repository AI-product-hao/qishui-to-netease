# qishui-to-netease 🎵

> 将 **汽水音乐（免费版）** 中「我喜欢的音乐」或公开歌单，自动在 **网易云音乐（付费版）** 中精准搜索匹配并收藏，支持增量去重、Dry-Run 预览与 **macOS `launchd` 每日自动同步**。

## 为什么做这个工具？

很多人平时在汽水音乐刷推荐/抖音热歌并随手点红心，但免费版汽水音乐无法听完完整歌曲；而主力黑胶会员在网易云音乐。

你可能会问：**网易云音乐不是自带“导入外部歌单”功能吗？为什么还要用 `qishui-to-netease`？**

因为**网易云自带导入对汽水音乐的匹配非常粗糙——它往往只识别歌名、忽略或混淆歌手名，导致大量同名翻唱、DJ 加速版、伴奏甚至完全不同歌手的错误歌曲被直接塞进歌单！**

### 核心优势：对比网易云音乐自带导入

| 对比维度 | 网易云音乐自带外部歌单导入 | `qishui-to-netease` |
| :--- | :--- | :--- |
| **歌名与歌手区分** | ❌ 往往只按歌名模糊匹配，极易匹配到同名不同歌手的错歌 | ✅ **严格区分歌名与歌手**：歌名归一化匹配（45 分）+ 多歌手集合交集校验（35 分），支持多歌手顺序互换 |
| **过滤翻唱 / DJ / 伴奏** | ❌ 经常误导入 DJ 版、加速版、伴奏或网传翻唱 | ✅ **时长误差校验（15 分）+ 版本标签惩罚**：自动拦截非原版的 DJ、翻唱、伴奏、Live 与无版权灰歌 |
| **防误收藏机制** | ❌ 匹配错也直接导入，事后难清理 | ✅ **三段式置信度门禁**：`≥85 分` 自动收藏、`60–84 分` 支持 `-i` 终端人工单选确认、`<60 分` 拒绝写入并输出报告 |
| **日常增量同步** | ❌ 每次新增喜欢都得手动重新导出、重新导入 | ✅ **本地增量去重 + macOS `launchd` 定时任务**：支持每天/每周自动拉取新增喜欢并增量同步 |
| **安全性与隐私** | 依赖平台黑盒解析 | ✅ 汽水侧零登录、网易云官方扫码登录、会话本地 `0600` 权限保存，不下载音频、不碰密码 |

---

## 核心特性

- **汽水侧零登录**：直接解析公开歌单分享链接（也支持 `.txt` / `.csv` / `.json` 兜底导入），无需抓取汽水账号凭据。
- **网易云官方扫码登录**：终端扫码即可，不接触密码，会话以 `0600` 权限保存在本地。
- **多维智能防误匹配引擎**：综合歌名、多歌手集合、曲目时长与版本标签，精准区分歌曲和人名，过滤 **DJ 加速版 / 翻唱 / 伴奏 / 无版权灰歌**。
- **增量同步 + 双目标模式**：本地自动记录已同步曲目，下次运行只处理新增歌曲；支持写入独立歌单（默认，方便核对）或直接点亮「我喜欢的音乐（红心）」。
- **macOS `launchd` 一键定时任务**：一条命令即可注册系统级后台定时任务，每天或每周自动拉取汽水新增喜欢并同步到网易云。

---

## 环境要求

- Node.js `>= 20.0.0`
- pnpm（或 npm）

---

## 快速开始

### 1. 安装与构建

```bash
git clone https://github.com/AI-product-hao/qishui-to-netease.git
cd qishui-to-netease
pnpm install
pnpm build
```

> 可选：将命令全局链接到本机终端（方便随时直接输入 `qishui-to-netease`）：
> ```bash
> npm link
> ```

### 2. 获取汽水音乐「我喜欢的音乐」分享链接

1. 打开手机或桌面端 **汽水音乐** → 进入 **「我的」** → 打开 **「我喜欢的音乐」**（或任意自建歌单）。
2. 确保该歌单已设为 **公开可见**。
3. 点击右上角 **分享 → 复制链接**（直接粘贴整段分享文案也可以，工具会自动提取 URL）。

### 3. 首次试运行（Dry-Run 预览，不修改网易云账号）

```bash
node dist/cli.js sync "https://qishui.douyin.com/s/xxxxxx/" --dry-run --report ./sync-report.md
```

### 4. 扫码登录网易云音乐

```bash
node dist/cli.js login
```

用手机「网易云音乐 App」扫描终端二维码并确认登录。

### 5. 执行正式同步

**方式 A（推荐）：同步到私有歌单「汽水音乐同步」**（不会打乱原有红心，方便检查）：
```bash
node dist/cli.js sync "https://qishui.douyin.com/s/xxxxxx/" --playlist "汽水音乐同步"
```

**方式 B：直接点亮网易云「我喜欢的音乐（红心）」**：
```bash
node dist/cli.js sync "https://qishui.douyin.com/s/xxxxxx/" --like
```

**开启交互模式**（遇到 60–84 分中置信度曲目时在终端人工单选确认）：
```bash
node dist/cli.js sync "https://qishui.douyin.com/s/xxxxxx/" --like --interactive
```

---

## macOS 定时自动同步（`launchd`）

支持一键生成并加载 `~/Library/LaunchAgents/com.qishui-to-netease.sync.plist`，每天在指定时间自动拉取汽水「我喜欢的音乐」分享链接，并把新增红心增量同步到网易云音乐。

```bash
# 1. 先预览生成的 plist 配置（不写入系统）
node dist/cli.js schedule install "https://qishui.douyin.com/s/xxxxxx/" --time 21:00 --like --dry-run

# 2. 正式安装并启用定时任务
# 示例 A：每天 21:00 自动增量点亮红心
node dist/cli.js schedule install "https://qishui.douyin.com/s/xxxxxx/" --time 21:00 --like

# 示例 B：每周日 10:00 自动增量点亮红心（--weekday 支持 sun~sat / 周日~周六 / 0~7）
node dist/cli.js schedule install "https://qishui.douyin.com/s/xxxxxx/" --weekday sun --time 10:00 --like

# 查看定时任务状态与日志路径
node dist/cli.js schedule status

# 卸载并删除定时任务
node dist/cli.js schedule uninstall
```

> 运行日志会自动写入 `~/.config/qishui-to-netease/logs/launchd.out.log` 与 `launchd.err.log`。

---

## 兜底模式：本地文本 / CSV / JSON 导入

如果遇到汽水私密歌单或页面接口临时变动，也可传入本地文件：

```bash
# 每行格式：歌名 - 歌手
node dist/cli.js sync ./my-songs.txt --like

# 支持 CSV（表头支持 歌名/歌手/专辑/时长 或 title/artist/album/duration）
node dist/cli.js sync ./my-songs.csv --playlist "汽水音乐同步"
```

---

## 全部命令速查

| 命令 | 说明 |
| :--- | :--- |
| `login` | 终端二维码扫码登录网易云音乐 |
| `logout` | 清除本地保存的网易云登录态 |
| `status` | 查看当前网易云登录状态与累计同步统计 |
| `sync <url-or-file>` | 执行同步（支持 `--dry-run` / `--like` / `--playlist` / `-i` / `--min-score` / `--limit` / `--force` / `--report`） |
| `schedule install <url>` | 生成并加载 macOS `launchd` 每日定时同步任务 |
| `schedule status` | 查看 macOS 定时任务加载状态与日志目录 |
| `schedule uninstall` | 卸载并移除 macOS 定时任务 |

---

## 免责声明

本项目仅供个人跨平台歌单元数据迁移与技术学习交流使用：
- 不提供任何音频文件下载、破解或绕过付费会员限制的功能；
- 网易云音乐侧依赖用户自身合法账号及权益；
- 请合理控制同步频率，避免对第三方平台造成不必要的请求压力。

## License

MIT
