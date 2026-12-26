# iKuuu 每日自动签到（Egern 模块）

在手机上正常登录一次 iKuuu，之后每天自动签到，不用手动复制 Cookie。

- **域名不写死**：每次运行从 <https://ikuuu.eu>（失败则 <https://ikuuu.one>）的「iKuuuVPN 最新域名」页面解析 `DOMAINS` 列表，按「主要域名 → 备用域名」顺序使用；主域名网络失败时自动换下一个，解析都失败才用缓存 / 内置备用。
- **新后缀也自动跟上**：`match` 是通用正则（任意 `ikuuu.*`），GitHub Actions 每 6 小时把 ikuuu.eu 最新域名同步进模块的 `mitm.hostnames`，Egern 刷新模块后即可在新域名上自动捕获 Cookie，无需手动改后缀。
- **自动获取 Cookie**：你打开最新面板域名正常登录（极验验证码手动过一下），模块拦截访问自动把登录 Cookie 存进 Egern 本地存储。
- **每天定时签到**：每天 07:17 自动调用最新域名的 `/user/checkin`（接口本身不需要验证码）。
- **Cookie 失效提醒**：通知里点一下直接打开最新域名的登录页，重新登录后 Cookie 自动续上。
- **支持多账号**：不同账号登录会分别保存、一起签到。
- 签到接口逻辑参考 [qqhsx/sign_ikuuu](https://github.com/qqhsx/sign_ikuuu)。

## 安装

1. Egern 确认已安装并信任 CA 证书（设置里的 MITM 已开启）。
2. 打开 **工具 → 模块 → +**，粘贴模块 URL：

```text
https://raw.githubusercontent.com/Seameee/egern-ikuuu/main/ikuuu-checkin.yaml
```

3. 启用模块。`mitm.hostnames` 由 GitHub Actions 自动维护为 iKuuu 最新域名（及 `www.`），`match` 正则是通用的 `ikuuu.*`，无需手动更新后缀。
4. 用 Safari 打开当前最新域名登录一次（可先看 <https://ikuuu.eu>，或在 Egern 脚本页运行「iKuuu 立即签到」后点通知里的登录链接），极验点选验证码手动过。登录成功后应收到通知 **「iKuuu 登录态已保存」**，说明 Cookie 已经自动捕获，不需要手动复制。
5. 想立刻验证：**工具 → 脚本 → iKuuu 立即签到 → 运行**，会弹出签到结果并返回一个状态小组件预览。

之后每天 **07:17**（设备本地时间）自动签到一次；要改时间，编辑模块 YAML 里 `schedule.cron` 即可（5 段 cron：分 时 日 月 周）。

## 域名解析与自动更新

- **运行时解析**：签到脚本每次运行先读 `https://ikuuu.eu/` → 失败时 `https://ikuuu.one/`，从页面里的 `const DOMAINS = [ { url: 'https://ikuuu.top/', name: ..., description: '主要域名' }, ... ]` 按页面顺序取域名，被 `//` 注释掉的旧域名会忽略。当前解析结果是 `ikuuu.top` → `ikuuu.pw`。
- **签到顺序**：解析出的域名（主要 → 备用）→ 捕获 Cookie 时的域名（兜底）；某个域名网络失败 / 302 / 报错就自动试下一个。解析全失败时用上次成功解析的缓存（`ikuuu_domains`），再不行用内置 `ikuuu.top`、`ikuuu.pw`。
- **链接跟随**：通知里的「重新登录」链接、小组件点击链接都跟随解析出的最新域名。
- **新后缀自动同步**：Cookie 捕获依赖 Egern 的 MITM 主机名（静态配置），所以仓库里加了 GitHub Actions 工作流 `.github/workflows/sync-domains.yml`：
  - 每 6 小时（以及手动 `workflow_dispatch`）运行 `scripts/sync-domains.mjs`，从 ikuuu.eu 解析最新域名；
  - 自动改写 `ikuuu-checkin.yaml` 中 `# domain-sync:start` / `# domain-sync:end` 之间的 `mitm.hostnames`（保留已知域名并追加新域名及 `www.`），有变化就提交推送；
  - Egern 按模块的更新间隔（添加模块时默认每 24 小时检查远程模块）刷新后，新域名就会自动进入 MITM 名单，之后在浏览器登录该新域名即可捕获 Cookie；
  - 期间签到本身不受影响：`ctx.http` 请求不需要 MITM，解析到新域名后会立刻用来签到和作为登录链接；
  - 公开仓库 60 天无活动会被 GitHub 禁用定时工作流，工作流在距上次提交超过 40 天时会自动补一个时间戳提交保持活跃。
  - 想立刻同步：到仓库 Actions → **Sync iKuuu latest domains** → Run workflow。

## 使用说明

| 情况 | 会发生什么 |
| --- | --- |
| 签到成功 / 今日已签 | 推送「iKuuu 签到完成」，✅/已签到 状态写入本地存储 |
| Cookie 过期 | 推送「iKuuu Cookie 已失效」，**点通知直接打开最新域名的登录页**；重新登录一次即可，Cookie 会自动更新 |
| 还没保存过登录态 | 推送「iKuuu · 尚未登录」，点通知去最新域名登录页 |
| 网络错误 / 接口异常 | 推送「iKuuu 签到异常」，会先尝试备用域名，第二天会再试 |

- Cookie 只保存在 Egern 本地存储中，除 iKuuu 自己的域名外不会发往任何地方。
- Egern 的定时脚本依赖 App 在后台存活和系统调度，实际执行时间可能有延迟。

## 文件

| 文件 | 说明 |
| --- | --- |
| `ikuuu-checkin.yaml` | Egern 模块定义（`mitm.hostnames` 由工作流自动同步） |
| `scripts/ikuuu-capture.js` | http_request 脚本：访问 iKuuu 域名时保存已登录 Cookie（含来源域名） |
| `scripts/ikuuu-checkin.js` | schedule / generic 脚本：解析最新域名 + 每日签到 / 手动立即签到 |
| `scripts/sync-domains.mjs` | 解析 ikuuu.eu 并把最新域名写回模块的 MITM 主机名列表（GitHub Actions 调用） |
| `.github/workflows/sync-domains.yml` | 每 6 小时自动同步域名并提交 |
| `tests/test.mjs` | 用 Node 模拟 ctx 跑逻辑（`node tests/test.mjs`） |

[MITNC-1.1 许可证](LICENSE)（MIT + No Capture）
