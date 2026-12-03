// Korea Exchange Listing Signals — x402 pay-per-call API (Cloudflare Worker, single file, no deps)
// Upbit trade notices (new listings, KRW market adds, delistings, warning designations) parsed into
// structured English JSON for trading agents. Payment: USDC on Base via x402 (v1 + v2), PayAI facilitator.

const PAY_TO = "0x600ef397d4e6ddcdd48e89ec5d88830747475deb";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const FACILITATOR = "https://facilitator.payai.network";
const SERVICE = "Korea Listing Signals";
const UA = { "User-Agent": "Mozilla/5.0 (korea-listing-signals; +x402)", "Accept": "application/json" };
const LIST_URL = (page, per) => `https://api-manager.upbit.com/api/v1/announcements?os=web&page=${page}&per_page=${per}&category=trade`;
const DETAIL_URL = (id) => `https://api-manager.upbit.com/api/v1/announcements/${id}`;
const NOTICE_LINK = (id) => `https://upbit.com/service_center/notice?id=${id}`;

// ── paid routes ─────────────────────────────────────────────────────────────
const ROUTES = {
  "/v1/upbit/events": {
    price: "10000", // 0.01 USDC (6 decimals)
    description: "Real-time Upbit (Korea's largest crypto exchange) trade notices as structured events: new listings, KRW market additions, delistings with dates, investment-warning designations/extensions/lifts, caution alerts. Includes symbols, Korean names, markets, notice time (UTC), and for listings/delistings the deposit network, token contract, trading start or end time parsed from the notice body.",
    query: {
      type: { type: "string", description: "Filter: new_listing, market_added, krw_market_added, delisting, warning, warning_extended, warning_lifted, caution, other. Comma-separated.", example: "new_listing,krw_market_added" },
      symbol: { type: "string", description: "Filter by ticker symbol, e.g. APE", example: "" },
      limit: { type: "integer", description: "Max events (1-50, default 20)", example: 20 },
    },
  },
  "/v1/upbit/latest-listing": {
    price: "5000", // 0.005 USDC
    description: "The single most recent Upbit new listing or KRW market addition, with symbols, markets, deposit network, contract address and trading start time. Poll this to react to Korean listing pumps.",
    query: {
      market: { type: "string", description: "Only listings that include this market: KRW, BTC or USDT. Omit for any.", example: "KRW" },
    },
  },
};

// ── notice parsing ──────────────────────────────────────────────────────────
function classify(title) {
  const t = title.replace(/거래 지원/g, "거래지원").replace(/코인 추가/g, "디지털 자산 추가");
  if (t.includes("거래지원 종료") && !t.includes("취소")) return "delisting";
  if (t.includes("신규 거래지원")) return "new_listing";
  if (t.includes("디지털 자산 추가")) return (/KRW|원화/.test(t.split("디지털 자산 추가")[0])) ? "krw_market_added" : "market_added";
  if (t.includes("유의 종목 지정 해제")) return "warning_lifted";
  if (t.includes("유의 종목 지정 기간 연장")) return "warning_extended";
  if (t.includes("유의 종목 지정")) return "warning";
  if (t.includes("유의 촉구")) return "caution";
  return "other";
}

const QUOTES = new Set(["KRW", "BTC", "USDT", "ETH"]);
function parseTitle(title) {
  const type = classify(title);
  const head = title.split(/신규 거래지원|디지털 자산 추가|거래지원 종료|거래 유의|유의 종목|유의 촉구/)[0];
  const assets = [];
  const seen = new Set();
  const re = /([^\s,()]*)\(([A-Z0-9]{1,15})\)/g;
  let m;
  while ((m = re.exec(head))) {
    if (!seen.has(m[2])) { seen.add(m[2]); assets.push({ symbol: m[2], name_ko: m[1] || null }); }
  }
  if (!assets.length) {
    // "BTC, USDT 마켓 신규 거래지원 안내 (BICO, BMT)" · "AGRS, MAID 거래지원 종료 안내"
    for (const grp of [...title.matchAll(/\(([^()]*)\)/g)].map((x) => x[1]).concat([head])) {
      if (/마켓|안내|변경/.test(grp) && grp !== head) continue;
      const toks = (grp.match(/(?<![A-Za-z0-9/])[A-Z][A-Z0-9]{1,14}(?![A-Za-z0-9/])/g) || []).filter((x) => !QUOTES.has(x));
      if (toks.length) { toks.forEach((s) => { if (!seen.has(s)) { seen.add(s); assets.push({ symbol: s, name_ko: null }); } }); break; }
    }
  }
  let markets = [];
  const mm = title.match(/\(([A-Z, ]+)마켓\)/) || title.match(/([A-Z][A-Z, ]*) 마켓/);
  if (mm) markets = mm[1].split(",").map((s) => s.trim()).filter(Boolean);
  if (title.includes("원화 마켓") && !markets.includes("KRW")) markets.unshift("KRW");
  const amended = /변경 안내|추가 변경|연기|정정/.test(title.slice(head.length));
  return { type, assets, markets, amended };
}

function stripHtml(s) {
  return (s || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

function parseBody(type, body) {
  const text = stripHtml(body);
  const out = {};
  const contracts = [...new Set((text.match(/0x[a-fA-F0-9]{40}/g) || []).map((x) => x.toLowerCase()))];
  if (contracts.length) out.contracts = contracts.slice(0, 5);
  const nets = [...text.matchAll(/\(([A-Z0-9]{1,15})-([A-Za-z0-9 ]{2,30}?)\)로만 입출금/g)].map((x) => ({ symbol: x[1], network: x[2].trim() }));
  if (nets.length) out.networks = nets;
  if (type === "new_listing" || type === "market_added" || type === "krw_market_added") {
    const ts = text.match(/(\d{1,2}월 \d{1,2}일 \d{1,2}시(?: \d{1,2}분)? 예정|즉시|공지 게시 시점[^*]{0,30}?이내)(?=[^가-힣]*\*|\s)/g);
    const start = text.match(/(\d{1,2})월 (\d{1,2})일 (\d{1,2})시(?: (\d{1,2})분)? 예정/);
    if (start) out.trading_start_kst = `${start[1].padStart(2, "0")}-${start[2].padStart(2, "0")} ${start[3].padStart(2, "0")}:${(start[4] || "0").padStart(2, "0")} KST`;
    else if (ts) out.trading_start_text_ko = ts[0];
  }
  if (type === "delisting") {
    const d = text.match(/(\d{4}-\d{2}-\d{2})\([^)]*\) (\d{2}:\d{2}) KST ?에 거래지원을 종료/) || text.match(/종료 예정일 : (\d{4}-\d{2}-\d{2})\([^)]*\) (\d{2}:\d{2}) KST/);
    if (d) out.trading_end_utc = kstToUtc(d[1], d[2]);
    const pairs = [...new Set(text.match(/[A-Z0-9]{1,15}\/(KRW|BTC|USDT)/g) || [])];
    if (pairs.length) out.pairs = pairs;
    const w = text.match(/~(\d{4}-\d{2}-\d{2})\) 출금을 지원/);
    if (w) out.withdrawal_until = w[1];
  }
  return out;
}

function kstToUtc(date, hm) {
  const d = new Date(`${date}T${hm}:00+09:00`);
  return isNaN(d) ? null : d.toISOString();
}

function addStartUtc(e) {
  const s = e.trading_start_kst && e.trading_start_kst.match(/^(\d\d)-(\d\d) (\d\d:\d\d) KST$/);
  if (!s) return;
  const y = Number(e.notice_time_utc.slice(0, 4));
  let iso = kstToUtc(`${y}-${s[1]}-${s[2]}`, s[3]);
  if (iso && iso < e.notice_time_utc.slice(0, 10)) iso = kstToUtc(`${y + 1}-${s[1]}-${s[2]}`, s[3]);
  e.trading_start_utc = iso;
}

// One-line summaries for non-Korean readers (template-based, built from parsed fields)
function fmtUtc(iso) { return iso ? iso.slice(0, 16).replace("T", " ") + " UTC" : ""; }
function addSummary(e) {
  const s = e.symbols.join(", ") || "?";
  const mk = e.markets.join("/");
  const en = {
    new_listing: `Upbit lists ${s}${mk ? ` (${mk} market${e.markets.length > 1 ? "s" : ""})` : ""}`,
    market_added: `Upbit adds ${s} to its ${mk || "BTC/USDT"} market`,
    krw_market_added: `Upbit adds ${s} to its KRW (Korean won) market`,
    delisting: `Upbit will delist ${s}`,
    warning: `Upbit designates ${s} as an investment-warning asset`,
    warning_extended: `Upbit extends the investment-warning period for ${s}`,
    warning_lifted: `Upbit lifts the investment warning on ${s}`,
    caution: `Upbit issues a caution alert for ${s}`,
    other: `Upbit trade notice${e.symbols.length ? ` about ${s}` : ""}`,
  }[e.type];
  const zh = {
    new_listing: `Upbit 上线 ${s}${mk ? `（${mk} 市场）` : ""}`,
    market_added: `Upbit 为 ${s} 新增 ${mk || "BTC/USDT"} 市场`,
    krw_market_added: `Upbit 为 ${s} 新增韩元（KRW）市场`,
    delisting: `Upbit 将下架 ${s}`,
    warning: `Upbit 将 ${s} 指定为投资警示币种`,
    warning_extended: `Upbit 延长 ${s} 的投资警示期`,
    warning_lifted: `Upbit 解除 ${s} 的投资警示`,
    caution: `Upbit 对 ${s} 发出注意提醒`,
    other: `Upbit 交易公告${e.symbols.length ? `（${s}）` : ""}`,
  }[e.type];
  let enT = "", zhT = "";
  if (e.trading_start_utc) { enT = `; trading starts ${fmtUtc(e.trading_start_utc)}`; zhT = `，${fmtUtc(e.trading_start_utc)} 开始交易`; }
  if (e.trading_end_utc) { enT = `; trading ends ${fmtUtc(e.trading_end_utc)}`; zhT = `，${fmtUtc(e.trading_end_utc)} 停止交易`; }
  e.summary = {
    en: en + enT + (e.amended ? " (schedule amended)" : ""),
    zh: zh + zhT + (e.amended ? "（时间已变更）" : ""),
  };
  return e;
}

function toUtc(s) {
  const d = new Date(s);
  return isNaN(d) ? s : d.toISOString();
}

// ── upstream fetch with edge cache ──────────────────────────────────────────
async function cachedJson(url, ttl, ctx) {
  const cache = caches.default;
  const key = new Request(url);
  let res = await cache.match(key);
  if (!res) {
    const up = await fetch(url, { headers: UA, cf: { cacheTtl: ttl, cacheEverything: true } });
    if (!up.ok) throw new Error(`upstream ${up.status}`);
    const body = await up.text();
    res = new Response(body, { headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttl}` } });
    ctx.waitUntil(cache.put(key, res.clone()));
  }
  return res.json();
}

async function getEvents(ctx, { types, symbol, limit, details = 6, delayHours = 0 }) {
  const pages = symbol ? [1, 2, 3] : [1];
  const lists = await Promise.all(pages.map((p) => cachedJson(LIST_URL(p, 20), 20, ctx)));
  const now = Date.now();
  let events = [];
  for (const l of lists) for (const n of (l.data && l.data.notices) || []) {
    const p = parseTitle(n.title);
    events.push({
      id: n.id,
      exchange: "upbit",
      type: p.type,
      symbols: p.assets.map((a) => a.symbol),
      assets: p.assets,
      markets: p.markets,
      amended: p.amended,
      title_ko: n.title,
      notice_time_utc: toUtc(n.first_listed_at || n.listed_at),
      updated_time_utc: toUtc(n.listed_at),
      url: NOTICE_LINK(n.id),
    });
  }
  const ids = new Set();
  events = events.filter((e) => !ids.has(e.id) && ids.add(e.id));
  events.sort((a, b) => (a.notice_time_utc < b.notice_time_utc ? 1 : -1));
  if (delayHours) events = events.filter((e) => now - Date.parse(e.notice_time_utc) > delayHours * 3600e3);
  if (types && types.length) events = events.filter((e) => types.includes(e.type) || (types.includes("warning") && e.type === "warning"));
  if (symbol) events = events.filter((e) => e.symbols.includes(symbol));
  events = events.slice(0, limit);
  const want = events.filter((e) => ["new_listing", "market_added", "krw_market_added", "delisting"].includes(e.type)).slice(0, details);
  await Promise.all(want.map(async (e) => {
    try {
      const d = await cachedJson(DETAIL_URL(e.id), 600, ctx);
      Object.assign(e, parseBody(e.type, d.data && d.data.body));
      addStartUtc(e);
    } catch (err) { e.detail_error = String(err.message || err); }
  }));
  return events.map(addSummary);
}

// ── x402 ────────────────────────────────────────────────────────────────────
const b64enc = (obj) => { const bytes = new TextEncoder().encode(JSON.stringify(obj)); let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
const b64dec = (str) => { const bin = atob(str.trim()); const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0)); return JSON.parse(new TextDecoder().decode(bytes)); };

function exampleOutput(path) {
  const ev = { id: 6853, exchange: "upbit", type: "new_listing", symbols: ["MEME2"], assets: [{ symbol: "MEME2", name_ko: "밈코인" }], markets: ["KRW", "USDT"], amended: false, title_ko: "밈코인(MEME2) 신규 거래지원 안내 (KRW, USDT 마켓)", summary: { en: "Upbit lists MEME2 (KRW/USDT markets); trading starts 2026-12-02 11:00 UTC", zh: "Upbit 上线 MEME2（KRW/USDT 市场），2026-12-02 11:00 UTC 开始交易" }, notice_time_utc: "2026-12-02T10:12:07.000Z", url: "https://upbit.com/service_center/notice?id=6853", contracts: ["0xb131f4a55907b10d1f0a50d8ab8fa09ec342cd74"], networks: [{ symbol: "MEME2", network: "Ethereum" }], trading_start_kst: "12-02 20:00 KST" };
  return path === "/v1/upbit/latest-listing" ? { event: ev } : { count: 1, events: [ev] };
}

function requirementsV1(url, path) {
  const r = ROUTES[path];
  const queryParams = Object.fromEntries(Object.entries(r.query).map(([k, v]) => [k, { type: v.type, description: v.description, required: false }]));
  return {
    scheme: "exact", network: "base", maxAmountRequired: r.price, resource: url, description: r.description,
    mimeType: "application/json", payTo: PAY_TO, maxTimeoutSeconds: 120, asset: USDC_BASE,
    outputSchema: { input: { type: "http", method: "GET", discoverable: true, queryParams }, output: { type: "json", example: exampleOutput(path) } },
    extra: { name: "USD Coin", version: "2" },
  };
}

function requirementsV2(path) {
  return { scheme: "exact", network: "eip155:8453", amount: ROUTES[path].price, asset: USDC_BASE, payTo: PAY_TO, maxTimeoutSeconds: 120, extra: { name: "USD Coin", version: "2" } };
}

function paymentRequiredV2(url, path, error) {
  const r = ROUTES[path];
  const qp = Object.fromEntries(Object.entries(r.query).filter(([, v]) => v.example !== "").map(([k, v]) => [k, String(v.example)]));
  const props = Object.fromEntries(Object.keys(r.query).map((k) => [k, { type: "string" }]));
  return {
    x402Version: 2, error,
    resource: { url, description: r.description, mimeType: "application/json", serviceName: SERVICE, tags: ["crypto", "upbit", "korea", "listings", "trading-signals"] },
    accepts: [requirementsV2(path)],
    extensions: {
      bazaar: {
        info: { input: { type: "http", method: "GET", ...(Object.keys(qp).length ? { queryParams: qp } : {}) }, output: { type: "json", example: exampleOutput(path) } },
        schema: {
          $schema: "https://json-schema.org/draft/2020-12/schema", type: "object",
          properties: {
            input: { type: "object", properties: { type: { type: "string", const: "http" }, method: { type: "string", enum: ["GET", "HEAD", "DELETE"] }, queryParams: { type: "object", properties: props } }, required: ["type", "method"] },
            output: { type: "object", properties: { type: { type: "string" }, example: { type: "object" } }, required: ["type"] },
          },
          required: ["input"],
        },
      },
    },
  };
}

function json(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj, null, 2), { status, headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", "access-control-expose-headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE", ...headers } });
}

function send402(url, path, error) {
  const v2 = paymentRequiredV2(url, path, error);
  return json({ x402Version: 1, error, accepts: [requirementsV1(url, path)] }, 402, { "PAYMENT-REQUIRED": b64enc(v2) });
}

async function facilitator(op, body) {
  const res = await fetch(`${FACILITATOR}/${op}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 300) }; }
  return { status: res.status, data };
}

async function handlePaid(req, url, path, ctx) {
  const resourceUrl = url.origin + path;
  const h2 = req.headers.get("PAYMENT-SIGNATURE");
  const h1 = req.headers.get("X-PAYMENT");
  if (!h2 && !h1) return send402(resourceUrl, path, "X-PAYMENT or PAYMENT-SIGNATURE header is required");
  let payload;
  try { payload = b64dec(h2 || h1); } catch { return send402(resourceUrl, path, "Malformed payment header"); }
  const version = payload.x402Version === 2 ? 2 : 1;
  const requirements = version === 2 ? requirementsV2(path) : requirementsV1(resourceUrl, path);
  if (version === 2) {
    const a = payload.accepted || {};
    if (a.network !== requirements.network || a.amount !== requirements.amount || (a.payTo || "").toLowerCase() !== PAY_TO || (a.asset || "").toLowerCase() !== USDC_BASE.toLowerCase())
      return send402(resourceUrl, path, "Payment does not match the advertised requirements");
  }
  const body = { x402Version: version, paymentPayload: payload, paymentRequirements: requirements };
  const v = await facilitator("verify", body);
  if (!v.data || v.data.isValid !== true) return send402(resourceUrl, path, `Payment verification failed: ${(v.data && (v.data.invalidReason || v.data.error || v.data.raw)) || v.status}`);

  // produce the resource first; settle only if we have something to deliver
  let result;
  try { result = await produce(path, url, ctx); }
  catch (e) { return json({ error: "Upstream temporarily unavailable; you were not charged.", detail: String(e.message || e) }, 503); }

  const s = await facilitator("settle", body);
  if (!s.data || s.data.success !== true) {
    const hdr = version === 2 ? { "PAYMENT-RESPONSE": b64enc(s.data || {}) } : { "X-PAYMENT-RESPONSE": b64enc(s.data || {}) };
    return json({ x402Version: version, error: `Settlement failed: ${(s.data && (s.data.errorReason || s.data.error)) || s.status}`, accepts: version === 1 ? [requirements] : undefined }, 402, hdr);
  }
  ctx.waitUntil(logSale(path, s.data));
  const hdr = version === 2 ? { "PAYMENT-RESPONSE": b64enc(s.data) } : { "X-PAYMENT-RESPONSE": b64enc(s.data) };
  return json(result, 200, hdr);
}

async function logSale(path, settle) { console.log(JSON.stringify({ sale: path, tx: settle.transaction, payer: settle.payer, network: settle.network })); }

async function produce(path, url, ctx) {
  const asOf = new Date().toISOString();
  if (path === "/v1/upbit/events") {
    const types = (url.searchParams.get("type") || "").split(",").map((s) => s.trim()).filter(Boolean);
    const symbol = (url.searchParams.get("symbol") || "").trim().toUpperCase() || null;
    const limit = Math.max(1, Math.min(50, parseInt(url.searchParams.get("limit") || "20", 10) || 20));
    const events = await getEvents(ctx, { types, symbol, limit });
    return { source: "upbit", as_of_utc: asOf, count: events.length, events };
  }
  if (path === "/v1/upbit/latest-listing") {
    const market = (url.searchParams.get("market") || "").trim().toUpperCase();
    let events = await getEvents(ctx, { types: ["new_listing", "krw_market_added", "market_added"], limit: 20, details: 0 });
    if (market) events = events.filter((e) => e.markets.includes(market) || (market === "KRW" && e.type === "krw_market_added"));
    const ev = events[0] || null;
    if (ev) {
      try { const d = await cachedJson(DETAIL_URL(ev.id), 600, ctx); Object.assign(ev, parseBody(ev.type, d.data && d.data.body)); addStartUtc(ev); }
      catch (err) { ev.detail_error = String(err.message || err); }
      addSummary(ev);
    }
    return { source: "upbit", as_of_utc: asOf, market: market || null, event: ev };
  }
  throw new Error("unknown route");
}

// ── free pages ──────────────────────────────────────────────────────────────
function info(origin) {
  return {
    name: SERVICE,
    summary: "Structured, English-labelled feed of Upbit (Korea) crypto exchange trade notices for trading agents: new listings, KRW market additions, delistings, investment warnings. Korean listings often move prices within minutes; this turns Korean-language notices into machine-readable events.",
    payment: { protocol: "x402 (v1 and v2)", network: "Base mainnet", asset: "USDC", payTo: PAY_TO, facilitator: FACILITATOR },
    endpoints: Object.fromEntries(Object.entries(ROUTES).map(([p, r]) => [`GET ${origin}${p}`, { price_usdc: Number(r.price) / 1e6, description: r.description, query: r.query }])),
    summary_zh: "面向交易代理的 Upbit（韩国最大加密货币交易所）交易公告结构化数据：新币上线、新增韩元市场、下架、投资警示。韩国上币公告常在几分钟内引发价格波动；本服务把韩文公告转换为机器可读的事件，每条事件附英文和中文摘要。",
    languages: "Every event has summary.en and summary.zh; title_ko keeps the original Korean title. 每条事件包含 summary.en 和 summary.zh；title_ko 为韩文原标题。",
    payment: { protocol: "x402 (v1 and v2)", network: "Base mainnet", asset: "USDC", payTo: PAY_TO, facilitator: FACILITATOR },
    endpoints: Object.fromEntries(Object.entries(ROUTES).map(([p, r]) => [`GET ${origin}${p}`, { price_usdc: Number(r.price) / 1e6, description: r.description, query: r.query }])),
    free: { [`GET ${origin}/v1/upbit/sample`]: "Same event format, delayed 24h, 5 events. Use it to check the schema before paying. 免费样本，延迟24小时。", [`POST ${origin}/mcp`]: "Free MCP server (streamable HTTP): tools upbit_recent_events_delayed, upbit_realtime_access.", [`GET ${origin}/.well-known/agent-card.json`]: "A2A agent card" },
    event_types: {
      new_listing: { en: "New listing", zh: "新币上线", ko: "신규 거래지원" },
      market_added: { en: "BTC/USDT market added", zh: "新增 BTC/USDT 市场", ko: "마켓 추가" },
      krw_market_added: { en: "KRW market added (often the biggest price mover)", zh: "新增韩元市场（通常价格波动最大）", ko: "원화 마켓 추가" },
      delisting: { en: "Delisting", zh: "下架", ko: "거래지원 종료" },
      warning: { en: "Investment warning designated", zh: "指定为投资警示", ko: "투자 유의 종목 지정" },
      warning_extended: { en: "Investment warning extended", zh: "投资警示延期", ko: "유의 종목 지정 기간 연장" },
      warning_lifted: { en: "Investment warning lifted", zh: "解除投资警示", ko: "유의 종목 지정 해제" },
      caution: { en: "Caution alert", zh: "注意提醒", ko: "유의 촉구" },
      other: { en: "Other trade notice", zh: "其他交易公告", ko: "기타" },
    },
    source_code: "https://github.com/flowlabassit-lgtm/korea-listing-signals",
    disclaimer: "Data parsed from public Upbit announcements; not affiliated with Upbit/Dunamu. Not investment advice. 数据来自 Upbit 公开公告，与 Upbit/Dunamu 无关，不构成投资建议。",
  };
}

const EVENT_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "integer" }, exchange: { type: "string" },
    type: { type: "string", enum: ["new_listing", "market_added", "krw_market_added", "delisting", "warning", "warning_extended", "warning_lifted", "caution", "other"] },
    symbols: { type: "array", items: { type: "string" } },
    assets: { type: "array", items: { type: "object", properties: { symbol: { type: "string" }, name_ko: { type: ["string", "null"] } } } },
    markets: { type: "array", items: { type: "string" } },
    amended: { type: "boolean" }, title_ko: { type: "string" },
    summary: { type: "object", description: "One-line summary in English and Chinese", properties: { en: { type: "string" }, zh: { type: "string" } }, required: ["en", "zh"] },
    notice_time_utc: { type: "string", format: "date-time" }, url: { type: "string" },
    contracts: { type: "array", items: { type: "string" } },
    networks: { type: "array", items: { type: "object", properties: { symbol: { type: "string" }, network: { type: "string" } } } },
    trading_start_utc: { type: "string", format: "date-time" },
    trading_end_utc: { type: "string", format: "date-time" },
    pairs: { type: "array", items: { type: "string" } },
  },
  required: ["id", "type", "symbols", "notice_time_utc", "url"],
};

function openapi(origin) {
  const paths = {};
  for (const [p, r] of Object.entries(ROUTES)) {
    const out = p === "/v1/upbit/events"
      ? { type: "object", properties: { source: { type: "string" }, as_of_utc: { type: "string" }, count: { type: "integer" }, events: { type: "array", items: EVENT_SCHEMA } }, required: ["count", "events"] }
      : { type: "object", properties: { source: { type: "string" }, as_of_utc: { type: "string" }, market: { type: ["string", "null"] }, event: { anyOf: [EVENT_SCHEMA, { type: "null" }] } }, required: ["event"] };
    paths[p] = {
      get: {
        operationId: p === "/v1/upbit/events" ? "upbitEvents" : "upbitLatestListing",
        summary: r.description.split(". ")[0],
        description: r.description,
        tags: ["Upbit"],
        "x-payment-info": { price: { mode: "fixed", currency: "USD", amount: (Number(r.price) / 1e6).toFixed(6) }, protocols: [{ x402: {} }] },
        parameters: Object.entries(r.query).map(([k, v]) => ({ name: k, in: "query", required: false, description: v.description, schema: { type: v.type }, ...(v.example !== "" ? { example: v.example } : {}) })),
        responses: { 200: { description: "Successful response", content: { "application/json": { schema: out } } }, 402: { description: "Payment Required" } },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: SERVICE, version: "1.0.0",
      description: info(origin).summary,
      "x-guidance": "Call GET /v1/upbit/latest-listing (optionally ?market=KRW) to get the newest Upbit listing with contract address and trading start time; poll it every few minutes to catch Korean listing announcements. Call GET /v1/upbit/events?type=new_listing,krw_market_added,delisting,warning&limit=20 for a filtered history of Upbit trade notices, or ?symbol=APE to check whether a token has warnings or a delisting scheduled before trading it. Times are UTC. Each event has summary.en and summary.zh (Chinese); title_ko is the original Korean title. Payment is x402, USDC on Base. 中文：轮询 /v1/upbit/latest-listing 获取 Upbit 最新上币（含合约地址和开盘时间）；用 /v1/upbit/events 按类型或代币筛选公告，交易前可查是否有警示或下架计划。每条事件附中文摘要 summary.zh。",
    },
    servers: [{ url: origin }],
    paths,
  };
}

function llms(origin) {
  const i = info(origin);
  return `# ${SERVICE}

> ${i.summary}

Pay per call with x402 (USDC on Base, payTo ${PAY_TO}). No API key, no signup. Source: ${i.source_code}. Free MCP: ${origin}/mcp

## Endpoints
${Object.entries(ROUTES).map(([p, r]) => `- GET ${origin}${p} — ${Number(r.price) / 1e6} USDC. ${r.description}${Object.keys(r.query).length ? ` Query: ${Object.entries(r.query).map(([k, v]) => `${k} (${v.description})`).join("; ")}.` : ""}`).join("\n")}
- GET ${origin}/v1/upbit/sample — free, 24h-delayed sample in the same format.

## Event types
${Object.entries(i.event_types).map(([k, v]) => `- ${k}: ${v.en} / ${v.zh}`).join("\n")}

${i.languages}

## 中文说明

${i.summary_zh}

通过 x402 按次付费（Base 链 USDC，收款地址 ${PAY_TO}），无需 API key 或注册。

${Object.entries(ROUTES).map(([p, r]) => `- GET ${origin}${p} — 每次 ${Number(r.price) / 1e6} USDC`).join("\n")}
- GET ${origin}/v1/upbit/sample — 免费样本（延迟24小时）

${i.disclaimer}
`;
}

// ── agent discovery: A2A agent card + free MCP endpoint ─────────────────────
function agentCard(origin) {
  const i = info(origin);
  return {
    name: SERVICE,
    description: i.summary,
    url: origin,
    version: "1.0.0",
    provider: { organization: SERVICE, url: origin },
    documentationUrl: `${origin}/llms.txt`,
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    skills: [
      { id: "upbit-latest-listing", name: "Latest Upbit listing", description: ROUTES["/v1/upbit/latest-listing"].description, tags: ["crypto", "upbit", "korea", "listing"], examples: [`GET ${origin}/v1/upbit/latest-listing?market=KRW`] },
      { id: "upbit-events", name: "Upbit trade notices", description: ROUTES["/v1/upbit/events"].description, tags: ["crypto", "upbit", "delisting", "warning"], examples: [`GET ${origin}/v1/upbit/events?symbol=APE`] },
    ],
    payment: i.payment,
    interfaces: { openapi: `${origin}/openapi.json`, mcp: `${origin}/mcp`, x402: `${origin}/.well-known/x402` },
  };
}

const MCP_TOOLS = [
  {
    name: "upbit_recent_events_delayed",
    description: "Free. Recent Upbit (Korea) trade notices as structured events with English and Chinese summaries: new listings, KRW market additions, delistings, investment warnings. Delayed by 24 hours; for real-time data use the paid x402 endpoints (see upbit_realtime_access).",
    inputSchema: { type: "object", properties: { type: { type: "string", description: "Optional comma-separated filter: new_listing, krw_market_added, market_added, delisting, warning, warning_extended, warning_lifted, caution" }, limit: { type: "integer", minimum: 1, maximum: 10, description: "Max events, default 5" } } },
  },
  {
    name: "upbit_realtime_access",
    description: "Free. How to get real-time Upbit listing and delisting events: paid HTTP endpoints, prices in USDC, and how to pay with x402 (USDC on Base, no API key).",
    inputSchema: { type: "object", properties: {} },
  },
];

async function handleMcp(req, url, ctx) {
  if (req.method === "GET" || req.method === "HEAD") return json({ name: SERVICE, transport: "streamable-http (POST JSON-RPC to this URL)", tools: MCP_TOOLS.map((t) => t.name) });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  let msg;
  try { msg = await req.json(); } catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
  if (Array.isArray(msg)) return json(await Promise.all(msg.map((m) => mcpOne(m, url, ctx))).then((r) => r.filter(Boolean)));
  const res = await mcpOne(msg, url, ctx);
  return res ? json(res) : new Response(null, { status: 202 });
}

async function mcpOne(m, url, ctx) {
  if (!m || m.id === undefined || m.id === null) return null; // notification
  const ok = (result) => ({ jsonrpc: "2.0", id: m.id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id: m.id, error: { code, message } });
  switch (m.method) {
    case "initialize":
      return ok({ protocolVersion: (m.params && m.params.protocolVersion) || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "korea-listing-signals", version: "1.0.0" }, instructions: "Free tools give 24h-delayed Upbit (Korea) notices and explain paid real-time access. Real-time data is sold per call over x402 (USDC on Base)." });
    case "ping": return ok({});
    case "tools/list": return ok({ tools: MCP_TOOLS });
    case "tools/call": {
      const name = m.params && m.params.name;
      const args = (m.params && m.params.arguments) || {};
      let data;
      if (name === "upbit_recent_events_delayed") {
        const types = String(args.type || "").split(",").map((s) => s.trim()).filter(Boolean);
        const limit = Math.max(1, Math.min(10, parseInt(args.limit || 5, 10) || 5));
        const events = await getEvents(ctx, { types, limit, delayHours: 24, details: 3 });
        data = { delayed_hours: 24, realtime: `${url.origin}/v1/upbit/events (x402, ${Number(ROUTES["/v1/upbit/events"].price) / 1e6} USDC)`, count: events.length, events };
      } else if (name === "upbit_realtime_access") {
        const i = info(url.origin);
        data = { endpoints: i.endpoints, payment: i.payment, how_to_pay: "Call the endpoint; it answers HTTP 402 with x402 payment requirements (v1 body and v2 PAYMENT-REQUIRED header). Sign an EIP-3009 USDC authorization with any x402 client (e.g. @x402/fetch, x402 Python) and retry with the X-PAYMENT or PAYMENT-SIGNATURE header.", docs: `${url.origin}/llms.txt`, disclaimer: i.disclaimer };
      } else return err(-32602, `Unknown tool: ${name}`);
      return ok({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data });
    }
    default: return err(-32601, `Method not found: ${m.method}`);
  }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (req.method === "OPTIONS") return new Response(null, { headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, HEAD, POST, OPTIONS", "access-control-expose-headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE" } });
    try {
      if (ROUTES[path]) return await handlePaid(req, url, path, ctx); // any method: probes may POST first
      if (path === "/mcp") return await handleMcp(req, url, ctx);
      if (path === "/.well-known/agent-card.json" || path === "/.well-known/agent.json") return json(agentCard(url.origin));
      if (path === "/robots.txt") return new Response(`User-agent: *\nAllow: /\n\n# For AI agents: ${url.origin}/llms.txt\nSitemap: ${url.origin}/sitemap.xml\n`, { headers: { "content-type": "text/plain; charset=utf-8" } });
      if (path === "/sitemap.xml") return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${["/", "/llms.txt", "/openapi.json", "/v1/upbit/sample"].map((p) => `<url><loc>${url.origin}${p}</loc></url>`).join("")}</urlset>`, { headers: { "content-type": "application/xml" } });
      if (req.method !== "GET" && req.method !== "HEAD") return json({ error: "method not allowed" }, 405);
      if (path === "/openapi.json") return json(openapi(url.origin));
      if (path === "/") return json(info(url.origin));
      if (path === "/llms.txt") return new Response(llms(url.origin), { headers: { "content-type": "text/plain; charset=utf-8" } });
      if (path === "/.well-known/x402") return json({ version: 1, resources: Object.keys(ROUTES).map((p) => url.origin + p), description: info(url.origin).summary });
      if (path === "/health") return json({ ok: true, time: new Date().toISOString() });
      if (path === "/v1/upbit/sample") {
        const events = await getEvents(ctx, { limit: 5, delayHours: 24, details: 2 });
        return json({ source: "upbit", delayed_hours: 24, note: "Paid endpoints are real-time. See /llms.txt", count: events.length, events });
      }
      return json({ error: "not found", see: url.origin + "/" }, 404);
    } catch (e) {
      return json({ error: "internal error", detail: String(e.message || e) }, 500);
    }
  },
};

// exported for local tests
export const _test = { parseTitle, parseBody, classify, paymentRequiredV2, requirementsV1, b64dec, b64enc };
