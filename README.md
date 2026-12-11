# AntiLink

> **Google Antigravity 专属移动端 & 折叠屏远程控制台**
>
> 在手机、折叠屏或平板上，随时随地安全远程操控本地电脑运行的 Google Antigravity（基于官方 `agy` CLI），支持实时流式对话、动态切换模型与思考深度、真实 Token 消耗热力图、实时额度监控、项目分组管理与零端口映射的 VPS 反向加密中转。

[English Documentation](./README_EN.md)

---

## 核心特性

### 1. 精致的移动与折叠屏双端交互（深色 / 浅色双主题）
- **真实用量遥测看板**：直接解析本地 Antigravity 日志（`~/.gemini/antigravity` 与 `~/.gemini/antigravity-cli`），实时生成 **21 周 × 7 天多色活跃热力图**（点击任意方块可查看当日消耗与轮次）与 4 项核心指标：**今日消耗**、**累计消耗**、**缓存命中率**、**对话轮次**。
- **实时模型额度监控**：对接官方 `agy usage`，展示 Gemini / Claude 的 5 小时与每周真实剩余额度（≤ 20% 自动标红预警）及重置倒计时。
- **Antigravity 原生项目分组**：自动区分 **项目分组（Projects）** 与 **独立对话（Standalone Conversations）**，支持横向快捷筛选胶囊、实时搜索、项目行右侧一键 `+` 在该目录新建对话。
- **原生级手势管理**：
  - **右滑对话**：一键归档（附底部「撤销」浮条，归档内容统一收纳至「已归档」筛选标签，右滑或长按可随时恢复）。
  - **左滑对话**：弹出二次确认弹窗删除对话。
  - **长按对话**（桌面端支持右键）：呼出完整操作菜单——**置顶/取消置顶**、**重命名**、**移动到项目分组/独立对话**、**标为已读/未读**、**归档**、**复制标题**、**删除**。
- **一体化模型与思考深度选择弹窗**：动态读取 `agy models`，选中模型卡片内嵌 **低 / 中 / 高 / 极高** 思考强度分段器，并可切换远程执行权限模式（`自动执行` / `编辑模式` / `规划只读`）。
- **折叠屏大屏深度适配**：
  - 折叠外屏 / 普通手机（`< 680dp`）：单栏高密度极简交互。
  - 展开内屏 / 平板 / 桌面（`≥ 680dp`）：自动升级为 **左侧主控看板 + 右侧宽屏对话** 双栏工作台，支持顶栏一键切换 **`宽屏`**（41:59 看代码最舒服）、**`折痕`**（50:50 对称护折痕 + CSS 物理铰链感知）与 **`专注`**（隐藏左栏全屏阅读）。
  - Android 原生层启用 `resizeableActivity` 与折叠连续性重构，内外屏切换不卸载 DOM、不卡顿、按会话持久化草稿不丢失；手机输入法回车键支持正常换行，发送由独立按钮触发。
- **PC 桌面端与手机端双向互通（v1.5 新增）**：
  - 通过官方 `agy acp --stdio --app-data-dir antigravity` 直接共享 `~/.gemini/antigravity/` 会话库，自动匹配 `~/.gemini/config/projects/` 项目归属并同步摘要索引，移动端新建对话或原地续写 PC 桌面端会话后均可在 PC `Antigravity` 客户端完整查看并继续。
  - 支持「电脑空闲时自动刷新 PC 桌面端」（检测到键鼠空闲且桌面端无运行任务时才自动刷新，绝不打断正在电脑前的操作）以及移动端一键「同步刷新 PC 桌面端」按钮与电脑端 `同步刷新PC桌面端.bat`。
- **任务中止、长按编辑回滚与多项目并行（v1.2~v1.5）**：
  - 支持一键中止运行中任务（含进程树清理与 ACP 优雅取消），并支持长按最后一条指令进行 **编辑重发与上一轮快照无损回滚**。
  - 多会话/多项目并行互不串流，每条运行流独立维护事件序列号与视图令牌。
- **极速双向图片/文件传输、工具调用折叠与后台通知（v1.3~v1.5）**：
  - 选图自动客户端 WebP 压缩（1600px）并边选边分片预上传，ACP 首轮原生多模态看图；回复中的本地文件路径自动渲染为可点击卡片，支持服务端 Pillow 缓存 WebP 缩略图预览与原文件下载。
  - 连续工具调用自动折叠为紧凑摘要卡片，AI 回复底部提供 **复制全文 / 引用追问 / 导出 Markdown** 快捷栏。
  - 内置 Android 本地通知与前台保活服务（`TaskMonitorService`），锁屏或切后台后任务完成/报错第一时间推送提醒；设置页支持 **一键平滑重启宿主机** 与 **站内直下更新 APK**。
- **防吞消息机制**：WebSocket 实时流式推送 + 服务端单调递增 `seq` 缓冲补齐接口，手机切后台或弱网重连后自动补齐未收消息。

### 2. 面向公网的多层安全架构
- **零家庭路由器开端口**：电脑宿主机主动向你的 VPS 建立出站加密 WebSocket 隧道，握手采用 `HMAC-SHA256(TUNNEL_SECRET, nodeId:timestamp)` 与 ±60 秒防重放校验。
- **强账号安全体系**：
  - 无任何默认密码或预设账号；**公网与局域网入口永久禁止注册**，首次初始化管理员账号仅允许在本机 `127.0.0.1` 或命令行向导完成。
  - 密码采用 `scrypt` + 32 字节独立随机盐哈希，常量时间比对。
  - 短期 JWT Access Token + 可撤销轮换 Refresh Token，支持在手机端查看所有已登录设备并**一键踢下线**。
  - IP + 账号双维度防爆破限流（连续输错 5 次锁定 15 分钟），VPS 边缘层自带独立限流。
  - 内置 **TOTP 二步验证（2FA）**，兼容 Google / Microsoft Authenticator、1Password 等标准验证器。

---

## 系统架构

```mermaid
flowchart LR
    Phone["Android App / 折叠屏 / 浏览器<br/>(Capacitor + React)"]
    VPS["你的 VPS 中转网关 (可选)<br/>Caddy/Nginx HTTPS + vps-relay"]
    Host["本地电脑宿主机服务<br/>server (Auth + Telemetry + WS)"]
    AGY["官方 Antigravity CLI (agy)<br/>& 本地 transcript 日志"]

    Phone -- "局域网直连 HTTP/WS" --> Host
    Phone -- "公网 HTTPS/WSS (JWT + 2FA)" --> VPS
    Host -- "出站 WSS 反向隧道 (HMAC 签名)" --> VPS
    Host --> AGY
```

---

## 目录结构

```text
AntiLink/
├── server/               # 宿主机桥接服务（账号鉴权、遥测、agy ACP/CLI 驱动、桌面端同步、分片传图、VPS 隧道）
├── vps-relay/            # 部署在自己 VPS 上的轻量级反向隧道中转网关 + Caddy/Nginx/Docker 模板
├── mobile-app/           # React 19 + TypeScript + Vite + Capacitor 7 Android 移动端工程
├── releases/             # 预编译干净版 Android APK（不含任何个人配置）
├── scripts/              # 启动、无窗口开机守护、桌面端同步刷新、账号初始化、防火墙放行与 APK 构建脚本
├── 一键启动AntiLink.bat   # Windows 前台启动宿主机
├── 注册开机后台自启.bat   # Windows 注册登录后无窗口后台守护计划任务
├── 查看AntiLink服务状态.bat # 查看守护进程、本地端口与 VPS 隧道运行状态
├── 重启AntiLink服务.bat   # 一键平滑重启宿主机后台服务
├── 停止并取消开机自启.bat # 停止后台服务并注销开机自启计划任务
├── 同步刷新PC桌面端.bat   # 一键同步手机会话并刷新 PC Antigravity 桌面端
├── 初始化账号与VPS配置.bat # Windows 交互式设置账号密码与 VPS 隧道密钥
├── 放行防火墙18789端口.bat # Windows 一键放行局域网 18789 端口
└── 修改账号或重置密码.bat  # 命令行账号/密码管理工具
```

---

## 快速上手指南

### 前置条件（本地电脑）
1. **Node.js** `>= 20`（建议 20 或 22 LTS）
2. **Python 3**（可选，用于只读解析本地 `conversation_summaries.db` 获取完整项目名称）
3. **官方 Antigravity CLI (`agy`)** 并完成账号登录：
   - Windows (PowerShell):
     ```powershell
     irm https://antigravity.google/cli/install.ps1 | iex
     ```
   - macOS / Linux:
     ```bash
     curl -fsSL https://antigravity.google/cli/install.sh | bash
     ```
   - 安装后运行 `agy models` 确认已能正常拉取模型列表。

---

### 方式一：家里局域网快速上手（1 分钟跑通）

1. **安装手机端 APK**
   - 直接下载仓库内预编译的干净版安装包：[releases/AntiLink-v1.5.0.apk](./releases/AntiLink-v1.5.0.apk)（也可在 GitHub Releases 页面下载）并安装到安卓手机 / 折叠屏。
2. **初始化账号并启动电脑宿主机**
   - **Windows 用户**：
     1. 双击 `初始化账号与VPS配置.bat`（按提示设置你的用户名与至少 8 位强密码；询问 VPS 时先直接回车跳过）。
     2. 如需手机通过 Wi-Fi 连电脑，双击 `放行防火墙18789端口.bat`（仅放行同局域网子网）。
     3. 双击 `一键启动AntiLink.bat` 启动宿主机（窗口会打印你电脑的局域网访问地址，例如 `http://192.168.1.100:18789`）。
   - **macOS / Linux 用户**：
     ```bash
     cd server
     cp .env.example .env
     npm install && npm run build
     npm run setup   # 交互式创建管理员账号
     npm start
     ```
3. **手机连接登录**
   - 打开手机上的 **AntiLink** → 点击顶部节点胶囊 → **添加节点** → 选择 **家里局域网** → 填入你电脑的 `http://<电脑局域网IP>:18789` → 输入刚才创建的账号密码即可使用！
   - 电脑浏览器也可直接访问 `http://127.0.0.1:18789` 使用网页版。

---

### 方式二：接入你自己的 VPS 实现外网随时访问

> 本仓库完全不包含任何预设 VPS 地址或密钥，所有参数均由你自行配置。

#### 第 1 步：生成隧道共享密钥并配置本地电脑
1. 运行 `初始化账号与VPS配置.bat`（或手动执行 `cd server && npm run setup -- gen-secret` 生成 64 位随机十六进制密钥）。
2. 在 `server/.env` 中填入：
   ```env
   VPS_RELAY_URL=wss://你的域名或IP端口/tunnel
   VPS_TUNNEL_SECRET=你生成的64位随机密钥
   VPS_NODE_ID=main-pc
   # 如需通过本地代理连接 agy 或 VPS，可按需填写（不需要留空即可）
   AGY_PROXY=
   ```

#### 第 2 步：在你的 VPS 部署 `vps-relay`
将 `vps-relay/` 目录上传到你的 VPS（例如 `/opt/antilink-relay`）：

```bash
cd /opt/antilink-relay
cp .env.example .env
# 编辑 .env，填入与本地电脑完全一致的 TUNNEL_SECRET
nano .env

# 方式 A：Docker 一键运行（推荐）
docker compose -f deploy/docker-compose.yml up -d --build

# 方式 B：Node.js 直接运行
npm install && npm run build && node dist/index.js
```

#### 第 3 步：在 VPS 配置 HTTPS 反向代理
使用 Caddy（自动申请并续期 Let's Encrypt 证书，推荐）或 Nginx 将你的固定域名反代到 `127.0.0.1:8787`：
- Caddy 配置模板：[vps-relay/deploy/Caddyfile.example](./vps-relay/deploy/Caddyfile.example)
- Nginx 配置模板：[vps-relay/deploy/nginx.conf.example](./vps-relay/deploy/nginx.conf.example)
- Systemd 服务模板：[vps-relay/deploy/antilink-relay.service](./vps-relay/deploy/antilink-relay.service)

#### 第 4 步：手机端连接与开启 2FA
1. 启动电脑宿主机，确认控制台输出 `[Tunnel] Connected to VPS relay ...`。
2. 在手机 **AntiLink** 顶部切换/添加节点，填入你的 `https://你的域名`，用你的账号密码登录。
3. **强烈建议**：登录后点击右上角头像 → **账号安全** → 开启 **二步验证（TOTP 2FA）**，并可在「登录设备」中随时远程踢出未知设备。

---

## 自行从源码编译 Android APK

需本机安装 **Node.js >= 20**、**JDK 21** 与 **Android SDK (API 35)**：

```powershell
# Windows 一键编译（产物输出至 releases/AntiLink-v1.5.0.apk）
.\scripts\build-apk.ps1
```

或手动编译：

```bash
cd mobile-app
npm install
npm run build
npx cap sync android
cd android
./gradlew assembleDebug
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。欢迎提交 Issue 与 Pull Request！
