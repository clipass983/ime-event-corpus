// Static server for the repo + two POST sinks used by wrapper.html:
//   POST /__save  -> out/raw.json   (the capture page #out JSON)
//   POST /__state -> out/state.json (live field/box/status snapshot)
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const types = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };
await mkdir("out", { recursive: true });
createServer(async (req, res) => {
  if (req.method === "POST" && (req.url === "/__save" || req.url === "/__state")) {
    let body = "";
    for await (const chunk of req) body += chunk;
    await writeFile(req.url === "/__save" ? "out/raw.json" : "out/state.json", body);
    res.end("ok");
    return;
  }
  let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (path.endsWith("/")) path += "index.html";
  try {
    const data = await readFile(join(".", normalize(path)));
    res.writeHead(200, { "content-type": types[extname(path)] || "application/octet-stream" });
    res.end(data);
  } catch { res.writeHead(404); res.end("not found"); }
}).listen(8000, "127.0.0.1", () => console.log("serving on 8000"));
