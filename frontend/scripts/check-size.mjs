// 打包大小檢查（階段 B 驗收）：3D 程式與素材壓縮後 ≤ 1.5 MB；主程式（其他頁面）不因 3D 變大。
// 用法：npm run size（會先 build）
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const dir = new URL("../dist/assets/", import.meta.url).pathname;
const files = readdirSync(dir).filter((f) => /\.(js|css|glb|bin)$/.test(f));
const gz = (f) => gzipSync(readFileSync(join(dir, f)), { level: 9 }).length;
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

const three = files.filter((f) => f.startsWith("Scene3D"));
const main = files.filter((f) => f.startsWith("index") && f.endsWith(".js"));
const threeGz = three.reduce((n, f) => n + gz(f), 0);
const mainGz = main.reduce((n, f) => n + gz(f), 0);
// step4-ao-bridge（加入 3D 前）的主程式是 126.8 KB；階段 B 容許 15 KB 給 2D/3D 共用的世界投影與版面（142 KB）。
// 階段 C 加了工作流、Agent Inspection、介入與重播（約 13 KB），預算加 18 KB；重播用的事件檔另外拆成延遲載入
const MAIN_BUDGET = 160 * 1024, THREE_BUDGET = 1.5 * 1024 * 1024;

for (const f of files) console.log(`${f.padEnd(34)} ${kb(statSync(join(dir, f)).size).padStart(10)}  gzip ${kb(gz(f)).padStart(9)}`);
console.log(`\n3D（延遲載入）：${kb(threeGz)} / 上限 ${kb(THREE_BUDGET)}`);
console.log(`主程式：${kb(mainGz)} / 上限 ${kb(MAIN_BUDGET)}`);
let ok = true;
if (!three.length) { console.error("找不到 Scene3D chunk：3D 沒有被拆成延遲載入"); ok = false; }
if (threeGz > THREE_BUDGET) { console.error("3D 超過 1.5 MB"); ok = false; }
if (mainGz > MAIN_BUDGET) { console.error("主程式超過預算"); ok = false; }
if (readFileSync(join(dir, main[0]), "utf8").includes("WebGLRenderer")) { console.error("Three.js 被打包進主程式"); ok = false; }
process.exit(ok ? 0 : 1);
