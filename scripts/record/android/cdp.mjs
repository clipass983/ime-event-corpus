// Minimal CDP client (Node 22, no deps). Used ONLY for field setup,
// Start/Stop clicks and reading #out / field values. Never for text input:
// composition must come from the real keyboard app via adb taps/keyevents.
// Usage: node cdp.mjs eval '<js expression>'   (prints JSON of result)
//        node cdp.mjs list                     (prints /json/list)
const base = "http://127.0.0.1:9222";

async function targets() {
  const res = await fetch(base + "/json/list", { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error("json/list " + res.status);
  return res.json();
}

if (process.argv[2] === "list") {
  console.log(JSON.stringify(await targets(), null, 2));
  process.exit(0);
}

const expr = process.argv[3];
const list = await targets();
const page = list.find(t => t.type === "page" && t.url.includes("/capture")) ||
             list.find(t => t.type === "page");
if (!page) { console.error("no page target", JSON.stringify(list)); process.exit(1); }
console.error("target:", page.url);

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { const t=setTimeout(()=>rej(new Error("ws open timeout")),10000); ws.onopen=()=>{clearTimeout(t);res()}; ws.onerror=(e)=>{clearTimeout(t);rej(e)}; });
const result = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("cdp timeout")), 15000);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id === 1) { clearTimeout(timer); resolve(msg); }
  };
  ws.send(JSON.stringify({
    id: 1, method: "Runtime.evaluate",
    params: { expression: expr, returnByValue: true, awaitPromise: true },
  }));
});
ws.close();
const r = result.result;
if (r?.exceptionDetails) {
  console.error(JSON.stringify(r.exceptionDetails, null, 2));
  process.exit(1);
}
console.log(JSON.stringify(r?.result?.value ?? null));
