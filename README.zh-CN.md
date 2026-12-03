# Korea Listing Signals（韩国交易所上币信号）

[English](README.md) · [中文](README.zh-CN.md) · [한국어](README.ko.md)

按次付费 API：把 **Upbit**（韩国最大的加密货币交易所）的交易公告转换成交易代理可直接使用的结构化 JSON，包括新币上线、新增韩元（KRW）市场、下架和投资警示。每条事件附英文和中文一句话摘要。

Upbit 只用韩文发布这些公告。本 API 在公告发布时解析，并补充代理需要的信息：代币符号、市场、充值网络、合约地址，以及 UTC 时间的开盘或停止交易时间。

- **地址：** https://korea-listing-signals.manifester.workers.dev
- **支付：** [x402](https://www.x402.org)（v1 和 v2），Base 链 USDC。无需 API key，无需注册。
- **给代理的文档：** [`/llms.txt`](https://korea-listing-signals.manifester.workers.dev/llms.txt)（含中文说明）· [`/openapi.json`](https://korea-listing-signals.manifester.workers.dev/openapi.json)

## 接口

| 接口 | 价格 | 返回内容 |
|---|---|---|
| `GET /v1/upbit/latest-listing?market=KRW` | 0.005 USDC | Upbit 最新上币或新增韩元市场，含合约地址、网络和开盘时间 |
| `GET /v1/upbit/events?type=&symbol=&limit=` | 0.01 USDC | 最近的交易公告事件，可按 `type`（逗号分隔）或 `symbol`（如 `APE`）筛选 |
| `GET /v1/upbit/sample` | 免费 | 5 条事件，延迟 24 小时，格式相同 |
| `POST /mcp` | 免费 | MCP 服务器（streamable HTTP），提供延迟 24 小时的事件和付费说明 |

事件类型：`new_listing`（新币上线）、`market_added`（新增 BTC/USDT 市场）、`krw_market_added`（新增韩元市场）、`delisting`（下架）、`warning`（投资警示）、`warning_extended`（警示延期）、`warning_lifted`（解除警示）、`caution`（注意提醒）、`other`。

## 事件示例

```json
{
  "type": "new_listing",
  "symbols": ["MEME2"],
  "markets": ["KRW", "USDT"],
  "summary": {
    "en": "Upbit lists MEME2 (KRW/USDT markets); trading starts 2026-12-02 11:00 UTC",
    "zh": "Upbit 上线 MEME2（KRW/USDT 市场），2026-12-02 11:00 UTC 开始交易"
  },
  "trading_start_utc": "2026-12-02T11:00:00.000Z",
  "contracts": ["0xb131f4a55907b10d1f0a50d8ab8fa09ec342cd74"],
  "url": "https://upbit.com/service_center/notice?id=6853"
}
```

## 调用方式

未付款时，付费接口返回 `402 Payment Required` 和 x402 支付条件。任何 x402 客户端都可以自动付款并重试，例如 [`x402-fetch`](https://www.npmjs.com/package/x402-fetch)（示例代码见 [README.md](README.md#calling-it)）。

先验证付款再取数据，数据准备好后才结算。如果 Upbit 无法访问，返回 503，不收费。

## 自行部署

`worker.js` 是一个没有依赖的 Cloudflare Worker 单文件，手写实现了 x402 服务端（402 条件、verify、通过 PayAI facilitator settle）。把 `PAY_TO` 改成自己的钱包即可部署。

## 免责声明

数据来自 Upbit 公开公告，本项目与 Upbit/Dunamu 无关，不构成投资建议。解析可能出错，行动前请通过 `url` 查看原公告。

## 许可证

MIT
