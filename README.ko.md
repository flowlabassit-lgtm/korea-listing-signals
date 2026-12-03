# Korea Listing Signals (업비트 상장 신호)

[English](README.md) · [中文](README.zh-CN.md) · [한국어](README.ko.md)

**업비트** 거래 공지를 트레이딩 에이전트가 바로 쓸 수 있는 구조화된 JSON으로 바꿔 주는 호출당 과금 API입니다. 신규 상장, 원화 마켓 추가, 거래지원 종료, 투자 유의 종목 지정을 다룹니다. 이벤트마다 영어·중국어 한 줄 요약이 붙습니다.

공지 제목과 본문에서 심볼, 마켓, 입금 네트워크, 토큰 컨트랙트 주소, 거래 개시·종료 시각(UTC)을 뽑아 줍니다.

- **주소:** https://korea-listing-signals.manifester.workers.dev
- **결제:** [x402](https://www.x402.org) (v1·v2), Base 체인 USDC. API 키나 가입이 필요 없습니다.
- **에이전트용 문서:** [`/llms.txt`](https://korea-listing-signals.manifester.workers.dev/llms.txt) · [`/openapi.json`](https://korea-listing-signals.manifester.workers.dev/openapi.json)

## 엔드포인트

| 엔드포인트 | 가격 | 내용 |
|---|---|---|
| `GET /v1/upbit/latest-listing?market=KRW` | 0.005 USDC | 가장 최근 업비트 상장 또는 원화 마켓 추가. 컨트랙트 주소, 네트워크, 거래 개시 시각 포함 |
| `GET /v1/upbit/events?type=&symbol=&limit=` | 0.01 USDC | 최근 거래 공지 이벤트. `type`(쉼표 구분)이나 `symbol`(예: `APE`)로 거르기 |
| `GET /v1/upbit/sample` | 무료 | 24시간 늦은 이벤트 5건, 같은 형식 |
| `POST /mcp` | 무료 | MCP 서버. 24시간 늦은 이벤트와 유료 이용 안내 |

결제 없이 부르면 `402 Payment Required`와 x402 결제 조건을 돌려줍니다. x402 클라이언트가 결제 후 다시 요청하면 데이터가 나옵니다. 결제는 먼저 검증만 하고, 응답이 준비된 뒤에 정산합니다. 업비트에 접속할 수 없으면 503을 돌려주고 과금하지 않습니다.

## 직접 배포

`worker.js`는 의존성 없는 Cloudflare Worker 파일 하나입니다. x402 서버 쪽(402 조건, verify, PayAI facilitator를 통한 settle)을 직접 구현했습니다. `PAY_TO`를 자신의 지갑 주소로 바꾸고 배포하면 됩니다. `node test.mjs`로 실제 업비트 데이터와 가짜 facilitator를 써서 시험할 수 있습니다.

## 고지

업비트 공개 공지를 분석한 데이터입니다. 업비트·두나무와 관계없고 투자 조언이 아닙니다. 분석이 틀릴 수 있으니 실행 전에 `url`의 원문 공지를 확인하세요.

## 라이선스

MIT
