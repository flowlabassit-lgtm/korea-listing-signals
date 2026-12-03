# Korea Listing Signals

[English](README.md) · [中文](README.zh-CN.md) · [한국어](README.ko.md)

Pay-per-call API that turns **Upbit** (Korea's largest crypto exchange) trade notices into structured JSON for trading agents: new listings, KRW market additions, delistings, and investment-warning designations. Every event comes with a one-line summary in English and Chinese.

Upbit publishes these notices only in Korean. This API parses them as they appear and adds the details agents need: symbols, markets, deposit network, token contract address, and trading start or end time in UTC.

- **Live:** https://korea-listing-signals.manifester.workers.dev
- **Payment:** [x402](https://www.x402.org) (v1 and v2), USDC on Base. No API key, no signup.
- **Docs for agents:** [`/llms.txt`](https://korea-listing-signals.manifester.workers.dev/llms.txt) · [`/openapi.json`](https://korea-listing-signals.manifester.workers.dev/openapi.json) · [`/.well-known/x402`](https://korea-listing-signals.manifester.workers.dev/.well-known/x402) · [`/.well-known/agent-card.json`](https://korea-listing-signals.manifester.workers.dev/.well-known/agent-card.json)
- **Listed on:** [x402scan](https://www.x402scan.com)

## Endpoints

| Endpoint | Price | What it returns |
|---|---|---|
| `GET /v1/upbit/latest-listing?market=KRW` | 0.005 USDC | The newest Upbit listing or KRW market addition, with contract address, network and trading start time |
| `GET /v1/upbit/events?type=&symbol=&limit=` | 0.01 USDC | Recent trade notices as events. Filter by `type` (comma-separated) or `symbol` (e.g. `APE`) |
| `GET /v1/upbit/sample` | free | 5 events, delayed 24 hours, same format |
| `POST /mcp` | free | MCP server (streamable HTTP) with 24h-delayed events and paid-access info |

Event types: `new_listing`, `market_added`, `krw_market_added`, `delisting`, `warning`, `warning_extended`, `warning_lifted`, `caution`, `other`.

## Example event

```json
{
  "id": 6853,
  "exchange": "upbit",
  "type": "new_listing",
  "symbols": ["MEME2"],
  "markets": ["KRW", "USDT"],
  "summary": {
    "en": "Upbit lists MEME2 (KRW/USDT markets); trading starts 2026-12-02 11:00 UTC",
    "zh": "Upbit 上线 MEME2（KRW/USDT 市场），2026-12-02 11:00 UTC 开始交易"
  },
  "title_ko": "밈코인(MEME2) 신규 거래지원 안내 (KRW, USDT 마켓)",
  "notice_time_utc": "2026-12-02T10:12:07.000Z",
  "trading_start_utc": "2026-12-02T11:00:00.000Z",
  "contracts": ["0xb131f4a55907b10d1f0a50d8ab8fa09ec342cd74"],
  "networks": [{ "symbol": "MEME2", "network": "Ethereum" }],
  "url": "https://upbit.com/service_center/notice?id=6853"
}
```

Delisting events also carry `trading_end_utc`, `pairs`, and `withdrawal_until`.

## Calling it

Without payment, a paid endpoint answers `402 Payment Required` with the x402 terms (v1 JSON body and v2 `PAYMENT-REQUIRED` header). Any x402 client pays and retries. For example, with [`x402-fetch`](https://www.npmjs.com/package/x402-fetch):

```js
import { wrapFetchWithPayment } from "x402-fetch";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.PRIVATE_KEY); // a Base wallet holding a little USDC
const fetchWithPay = wrapFetchWithPayment(fetch, account);

const res = await fetchWithPay("https://korea-listing-signals.manifester.workers.dev/v1/upbit/latest-listing?market=KRW");
console.log(await res.json());
```

Payment is verified before the data is fetched and settled only after a response is ready. If Upbit is unreachable you get a 503 and are not charged.

### MCP

```json
{ "mcpServers": { "korea-listing-signals": { "url": "https://korea-listing-signals.manifester.workers.dev/mcp" } } }
```

Tools: `upbit_recent_events_delayed` (free, 24h delay) and `upbit_realtime_access` (how to buy real-time data).

## Self-hosting

`worker.js` is a single Cloudflare Worker file with no dependencies. It implements the x402 server side (402 terms, verify, settle through the [PayAI facilitator](https://facilitator.payai.network)) by hand, so it also works as a small reference for x402 on Workers. Change `PAY_TO` to your own wallet and deploy. `node test.mjs` runs the local tests against live Upbit data with a mocked facilitator.

## Disclaimer

Data is parsed from public Upbit announcements. This project is not affiliated with Upbit or Dunamu. It is not investment advice, and parsing can be wrong: check `url` for the original notice before acting on it.

## License

MIT
