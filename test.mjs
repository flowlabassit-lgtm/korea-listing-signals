// node test.mjs  — local checks against live Upbit data, with a mocked facilitator
import assert from "node:assert/strict";
import fs from "node:fs";

const store = new Map();
globalThis.caches = { default: { match: async (r) => store.get(r.url)?.clone(), put: async (r, res) => { store.set(r.url, res); } } };
const realFetch = globalThis.fetch;
let facil = { verify: { isValid: true, payer: "0xabc" }, settle: { success: true, transaction: "0xtx", network: "eip155:8453", payer: "0xabc" } };
const facilCalls = [];
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("https://facilitator.payai.network/")) {
    const op = String(url).split("/").pop();
    facilCalls.push({ op, body: JSON.parse(init.body) });
    return new Response(JSON.stringify(facil[op]), { status: 200 });
  }
  return realFetch(url, init);
};
const { default: worker, _test } = await import("./worker.js");
const ctx = { waitUntil: (p) => p };
const call = (path, headers = {}) => worker.fetch(new Request("https://api.example.dev" + path, { headers }), {}, ctx);

// 1. title parser
const cases = JSON.parse(fs.readFileSync("./fixtures/upbit-sample.json", "utf8")).data.notices;
for (const n of cases) { const p = _test.parseTitle(n.title); console.log(p.type.padEnd(17), p.assets.map((a) => a.symbol).join(",").padEnd(22), p.markets.join(","), p.amended ? "(amended)" : "", "|", n.title); }
const t = (s) => _test.parseTitle(s);
assert.equal(t("밈코인(MEME2) 신규 거래지원 안내 (KRW, USDT 마켓)").type, "new_listing");
assert.deepEqual(t("밈코인(MEME2) 신규 거래지원 안내 (KRW, USDT 마켓)").markets, ["KRW", "USDT"]);
assert.deepEqual(t("리추얼(RITUAL), 스페이스앤드타임(SXT), 텔러(TRB), 스시스왑(SUSHI) 신규 거래지원 안내 (SXT, TRB 거래지원 개시 시점 추가 변경 안내)").assets.map((a) => a.symbol), ["RITUAL", "SXT", "TRB", "SUSHI"]);
assert.equal(t("해달프로토콜(HAEDAL) KRW 마켓 디지털 자산 추가").type, "krw_market_added");
assert.equal(t("이니시아(INIT) 거래 유의 종목 지정 기간 연장 안내").type, "warning_extended");
assert.equal(t("에이프코인(APE) 유의 촉구 안내").type, "caution");
assert.equal(t("만트라(MANTRA) 거래지원 종료 안내 (12/14 15:00)").type, "delisting");
assert.deepEqual(t("BTC, USDT 마켓 신규 거래지원 안내 (BICO, BMT)").assets.map((a) => a.symbol), ["BICO", "BMT"]);
assert.deepEqual(t("AGRS, MAID, 1ST 거래지원 종료 안내").assets.map((a) => a.symbol).slice(0, 2), ["AGRS", "MAID"]);

// 2. body parser
const d1 = JSON.parse(fs.readFileSync("./fixtures/upbit-detail-6853.json", "utf8")).data.body;
const b1 = _test.parseBody("new_listing", d1); console.log(b1);
assert.equal(b1.trading_start_kst, "12-02 20:00 KST");
assert.deepEqual(b1.contracts, ["0xb131f4a55907b10d1f0a50d8ab8fa09ec342cd74"]);
const d2 = JSON.parse(fs.readFileSync("./fixtures/upbit-detail-6773.json", "utf8")).data.body;
const b2 = _test.parseBody("delisting", d2); console.log(b2);
assert.equal(b2.trading_end_utc, "2026-12-14T06:00:00.000Z");

// 3. free endpoints
for (const p of ["/", "/llms.txt", "/.well-known/x402", "/health", "/v1/upbit/sample"]) {
  const r = await call(p); assert.equal(r.status, 200, p);
}
const sample = await (await call("/v1/upbit/sample")).json();
console.log("sample", sample.count, sample.events.map((e) => `${e.type}:${e.symbols}`).join(" "));

// 4. 402 shape
for (const p of ["/v1/upbit/events", "/v1/upbit/latest-listing"]) {
  const r = await call(p);
  assert.equal(r.status, 402);
  const b = await r.json();
  assert.equal(b.x402Version, 1);
  assert.equal(b.accepts[0].network, "base");
  assert.equal(b.accepts[0].resource, "https://api.example.dev" + p);
  const v2 = _test.b64dec(r.headers.get("PAYMENT-REQUIRED"));
  assert.equal(v2.x402Version, 2);
  assert.equal(v2.accepts[0].network, "eip155:8453");
  assert.ok(v2.extensions.bazaar.info.input.method === "GET");
  assert.ok(v2.resource.serviceName.length <= 32);
}

// 5. paid flow v1
const v1payload = { x402Version: 1, scheme: "exact", network: "base", payload: { signature: "0x", authorization: {} } };
let r = await call("/v1/upbit/events?type=new_listing,krw_market_added&limit=3", { "X-PAYMENT": _test.b64enc(v1payload) });
assert.equal(r.status, 200);
assert.ok(r.headers.get("X-PAYMENT-RESPONSE"));
const paid = await r.json(); console.log(JSON.stringify(paid.events[0], null, 1));
assert.ok(paid.events.every((e) => ["new_listing", "krw_market_added"].includes(e.type)));
assert.ok(paid.events.every((e) => e.summary && e.summary.en && e.summary.zh));
for (const e of paid.events) console.log(" en:", e.summary.en, "\n zh:", e.summary.zh);
const llmsTxt = await (await call("/llms.txt")).text();
assert.ok(llmsTxt.includes("中文说明"));
const oa = await (await call("/openapi.json")).json();
assert.ok(oa.paths["/v1/upbit/events"].get.responses[200].content["application/json"].schema.properties.events.items.properties.summary);
assert.deepEqual(facilCalls.map((c) => c.op), ["verify", "settle"]);
assert.equal(facilCalls[0].body.paymentRequirements.maxAmountRequired, "10000");

// 6. paid flow v2 + mismatch rejection
facilCalls.length = 0;
const reqs = _test.paymentRequiredV2("https://api.example.dev/v1/upbit/latest-listing", "/v1/upbit/latest-listing", "x").accepts[0];
r = await call("/v1/upbit/latest-listing", { "PAYMENT-SIGNATURE": _test.b64enc({ x402Version: 2, accepted: reqs, payload: {} }) });
assert.equal(r.status, 200); assert.ok(r.headers.get("PAYMENT-RESPONSE"));
console.log("latest", JSON.stringify((await r.json()).event));
r = await call("/v1/upbit/latest-listing", { "PAYMENT-SIGNATURE": _test.b64enc({ x402Version: 2, accepted: { ...reqs, amount: "1" }, payload: {} }) });
assert.equal(r.status, 402);

// 7. invalid verify → 402, no settle
facilCalls.length = 0; facil.verify = { isValid: false, invalidReason: "insufficient_funds" };
r = await call("/v1/upbit/events", { "X-PAYMENT": _test.b64enc(v1payload) });
assert.equal(r.status, 402); assert.deepEqual(facilCalls.map((c) => c.op), ["verify"]);
// 8. MCP + agent card
const mcp = (body) => worker.fetch(new Request("https://api.example.dev/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), {}, ctx);
let m = await (await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
assert.equal(m.result.serverInfo.name, "korea-listing-signals");
assert.equal((await mcp({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
m = await (await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
assert.equal(m.result.tools.length, 2);
m = await (await mcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "upbit_recent_events_delayed", arguments: { limit: 2 } } })).json();
assert.equal(m.result.structuredContent.count, 2);
assert.ok(m.result.structuredContent.events[0].summary.zh);
m = await (await mcp({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "upbit_realtime_access" } })).json();
assert.ok(m.result.structuredContent.payment.payTo);
m = await (await mcp({ jsonrpc: "2.0", id: 5, method: "nope" })).json();
assert.equal(m.error.code, -32601);
const card = await (await call("/.well-known/agent-card.json")).json();
assert.equal(card.skills.length, 2);
assert.equal((await call("/robots.txt")).status, 200);
console.log("ALL PASS");
