# WorkBuddy Hub v2.0

基于 **Node.js 22 + TypeScript + SQLite (`node:sqlite`) + React 19** 构建的腾讯 WorkBuddy 多账号积分托管与 OpenAI 兼容 API 代理一体化平台。

## 功能特性

- **多账号积分托管**：官方扫码授权登录 / JWT Token 兜底导入，AES-256-GCM 本地加密存储，套餐余量与到期悬停明细，凭据过期提前预警。
- **全自动北京时间调度**：每日自动签到与待确认重探、新手礼包校验领取、喵喵旅行到站领奖与派出、每日活跃保底点亮。
- **30 天消耗统计**：按北京日聚合的消费柱状图、日均/峰值指标、按模型与按客户端分布条形图。
- **成长任务与活跃地图**：支持 18 项自动任务动作后台队列一键执行、本月逐日活跃热力墙、补签卡补签、档位兑换与抽奖。
- **OpenAI 兼容网关**：`/v1/models` 与 `/v1/chat/completions`（支持流式 SSE），多账号轮转/余额优先选号、限流熔断与故障自动切换、独立 API Key 与 RPM 限流。
- **安全鉴权、调度日志与消息推送**：管理员密码登录、执行流水与排障日志、企微/钉钉/飞书/Telegram/Webhook 通知。

## 快速开始

```bash
pnpm install
pnpm build
pnpm start
```

默认监听 `http://0.0.0.0:7791`。开发模式运行 `pnpm dev`（后端 `7791`，前端 Vite `5173` 自动代理）。
# workbuddy-hub
