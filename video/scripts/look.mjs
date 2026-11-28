// Dev helper: screenshots of console routes (paired session injected, never printed) at 1600x900.
//   OUT=<dir> node scripts/look.mjs /#/signals /#/receipts ...
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launch } from "./cdp.mjs";
const BASE = process.env.BASE || "http://127.0.0.1:5173";
const TOKEN_FILE = process.env.GLINT_TOKEN_FILE;
const b = await launch({ width: 1600, height: 900 });
await b.goto(BASE + "/video/scripts/blank.html", 1500);
if (TOKEN_FILE) await b.js(`localStorage.setItem('glint.sessionToken', ${JSON.stringify(readFileSync(TOKEN_FILE, "utf8").trim())}); 1`);
for (const r of process.argv.slice(2)) {
  await b.goto(BASE + r, 6000);
  const name = r.replace(/[^a-z0-9]+/gi, "_") || "root";
  await b.shot(join(process.env.OUT, `${name}.png`));
  console.log("=====", r, "\n", (await b.js("document.body.innerText")).slice(0, +process.env.N || 1500));
}
console.log(b.consoleLines.slice(0, 10));
b.close();
