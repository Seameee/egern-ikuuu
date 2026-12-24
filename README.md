# iKuuu 每日自动签到（Egern 模块）

在手机上正常登录一次 iKuuu，之后每天自动签到，不用手动复制 Cookie。

- **自动获取 Cookie**：你打开 `ikuuu.top` 正常登录（极验验证码手动过一下），模块拦截访问自动把登录 Cookie 存进 Egern 本地存储。
- **每天定时签到**：每天 07:17 自动调用 `/user/checkin`（接口本身不需要验证码）。
- **Cookie 失效提醒**：通知里点一下直接打开登录页，重新登录后 Cookie 自动续上。
- **支持多账号**：不同账号登录会分别保存、一起签到。
- 签到接口逻辑参考 [qqhsx/sign_ikuuu](https://github.com/qqhsx/sign_ikuuu)。

## 安装

1. Egern 确认已安装并信任 CA 证书（设置里的 MITM 已开启）。
2. 打开 **工具 → 模块 → +**，粘贴模块 URL：

```text
https://raw.githubusercontent.com/Seameee/egern-ikuuu/main/ikuuu-checkin.yaml
```

3. 启用模块。模块会把 `ikuuu.top`、`www.ikuuu.top` 加入 MITM 主机名。
4. 用 Safari 打开 <https://ikuuu.top/auth/login> 正常登录一次（极验点选验证码手动过）。登录成功后应收到通知 **「iKuuu 登录态已保存」**，说明 Cookie 已经自动捕获，不需要手动复制。
5. 想立刻验证：**工具 → 脚本 → iKuuu 立即签到 → 运行**，会弹出签到结果并返回一个状态小组件预览。

之后每天 **07:17**（设备本地时间）自动签到一次；要改时间，编辑模块 YAML 里 `schedule.cron` 即可（5 段 cron：分 时 日 月 周）。

## 使用说明

| 情况 | 会发生什么 |
| --- | --- |
| 签到成功 / 今日已签 | 推送「iKuuu 签到完成」，✅/已签到 状态写入本地存储 |
| Cookie 过期 | 推送「iKuuu Cookie 已失效」，**点通知直接打开登录页**；重新登录一次即可，Cookie 会自动更新 |
| 还没保存过登录态 | 推送「iKuuu · 尚未登录」，点通知去登录页 |
| 网络错误 / 接口异常 | 推送「iKuuu 签到异常」，第二天会再试 |

- Cookie 只保存在 Egern 本地存储中，除 `ikuuu.top` 签到接口外不会发往任何地方。
- 若 iKuuu 换域名：把模块 `ikuuu-checkin.yaml` 里的 `match`、脚本里的 `BASE` 以及 `mitm.hostnames` 一起改成新域名。
- Egern 的定时脚本依赖 App 在后台存活和系统调度，实际执行时间可能有延迟。

## 文件

| 文件 | 说明 |
| --- | --- |
| `ikuuu-checkin.yaml` | Egern 模块定义 |
| `scripts/ikuuu-capture.js` | http_request 脚本：访问 ikuuu.top 时保存已登录 Cookie |
| `scripts/ikuuu-checkin.js` | schedule / generic 脚本：每日签到 / 手动立即签到 |
| `tests/test.mjs` | 用 Node 模拟 ctx 跑逻辑（`node tests/test.mjs`） |

[MITNC-1.0 许可证](LICENSE)
