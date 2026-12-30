// Serves one folder on localhost: the only update feed of this check.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";
const [folder] = process.argv.slice(2);
createServer((request, response) => {
  const file = join(folder, basename(decodeURIComponent(new URL(request.url, "http://localhost").pathname)));
  const found = existsSync(file) && statSync(file).isFile();
  console.log(new Date().toISOString().slice(11, 19), request.method, request.url, request.headers.range?.slice(0, 60) ?? "", found ? 200 : 404);
  if (!found) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-length": statSync(file).size, "content-type": "application/octet-stream" });
  if (request.method === "HEAD") response.end(); else createReadStream(file).pipe(response);
}).listen(47711, () => console.log("feed ready"));
