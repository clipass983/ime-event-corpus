import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const page = await readFile(new URL("../capture/index.html", import.meta.url));
const port = Number(process.env.PORT || 4173);
createServer((request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(page);
}).listen(port, () => {
  console.log(`capture page: http://localhost:${port}/`);
});
