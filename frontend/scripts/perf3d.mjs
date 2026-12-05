// 階段 B 效能量測：用真的瀏覽器（有 GPU 就用 GPU）量 3D 世界的 fps、draw call、體積。
// 用法：npm run build && npx vite preview --port 4173 &  然後  node scripts/perf3d.mjs [http://localhost:4173]
// 需要 playwright：npm i --no-save playwright && npx playwright install chromium
import { chromium } from "playwright";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";

const base = process.argv[2] || "http://localhost:4173";
const swift = process.env.SOFTWARE_GL === "1";
const browser = await chromium.launch({ args: swift ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(`${base}/orqy.html?debug`);
await page.waitForFunction(() => window.__oq3, null, { timeout: 30000 });
await page.waitForTimeout(2500);

const fps = (ms = 4000) => page.evaluate((ms) => new Promise((r) => { let n = 0; const t0 = performance.now(); const f = () => { n++; performance.now() - t0 < ms ? requestAnimationFrame(f) : r(n / (ms / 1000)); }; requestAnimationFrame(f); }), ms);
const info = () => page.evaluate(() => { const g = window.__oq3; return { calls: g.info.render.calls, triangles: g.info.render.triangles, geometries: g.info.memory.geometries, textures: g.info.memory.textures, renderer: g.getContext().getParameter(g.getContext().RENDERER) }; });

const out = { renderer: null, fps: {} };
out.fps.empty = await fps();

// 進行中的專案：4 個並行任務 + 貨車
await page.evaluate(() => {
  const T0 = Date.now(); window.__T0 = T0;
  window.__ev = (o) => window.__orqy.store.apply({ version: 1, project_id: "P", ...o });
  window.__ev({ event_id: "p", type: "project.created", timestamp: T0, payload: { title: "效能測試", brief: "", goal: "", acceptance: [], source: "real" } });
  const A = ["claude", "codex", "antigravity", "hermes", "opencode"];
  for (let i = 0; i < 5; i++) {
    const id = "D" + i, T = T0 + 10 + i * 3, a = A[i];
    window.__ev({ event_id: "c" + i, type: "task.created", timestamp: T, task_id: id, session_id: "S" + i, payload: { kind: "subtask", title: "任務" + i, department: "工程部", deps: [], input: "", agent: a, role: "工程師" } });
    window.__ev({ event_id: "a" + i, type: "task.assigned", timestamp: T + 1, task_id: id, session_id: "S" + i, payload: { agent: a, role: "工程師", harness: a } });
    window.__ev({ event_id: "s" + i, type: "task.started", timestamp: T + 2, task_id: id, session_id: "S" + i, payload: { attempt: 1, resumed: false } });
  }
});
await page.waitForTimeout(1500);
out.fps.normal = await fps();
out.normal = await info();
out.renderer = out.normal.renderer;

// 爆量：再湧入 300 個並行任務
await page.evaluate(() => {
  const A = ["claude", "codex", "antigravity", "hermes", "opencode"];
  for (let i = 5; i < 305; i++) {
    const id = "D" + i, T = window.__T0 + 100 + i * 3, a = A[i % 5];
    window.__ev({ event_id: "c" + i, type: "task.created", timestamp: T, task_id: id, session_id: "S" + i, payload: { kind: "subtask", title: "任務" + i, department: "工程部", deps: [], input: "", agent: a, role: "工程師" } });
    window.__ev({ event_id: "a" + i, type: "task.assigned", timestamp: T + 1, task_id: id, session_id: "S" + i, payload: { agent: a, role: "工程師", harness: a } });
    window.__ev({ event_id: "s" + i, type: "task.started", timestamp: T + 2, task_id: id, session_id: "S" + i, payload: { attempt: 1, resumed: false } });
  }
});
await page.waitForTimeout(1000);
out.fps.burst300 = await fps();
out.burst = await info();

// 重試 + 斷線重連
await page.evaluate(() => {
  for (let i = 0; i < 50; i++) {
    const id = "D" + i, T = window.__T0 + 9000 + i * 4;
    window.__ev({ event_id: "f" + i, type: "task.failed", timestamp: T, task_id: id, session_id: "S" + i, payload: { reason: "x" } });
    window.__ev({ event_id: "r" + i, type: "task.started", timestamp: T + 1, task_id: id, session_id: "S" + i, payload: { attempt: 2, resumed: false } });
  }
  window.__ev({ event_id: "x1", project_id: null, type: "system.connection", timestamp: window.__T0 + 20000, payload: { connected: false } });
  window.__ev({ event_id: "x2", project_id: null, type: "system.connection", timestamp: window.__T0 + 20500, payload: { connected: true } });
});
await page.waitForTimeout(1000);
out.fps.retryReconnect = await fps();
await page.screenshot({ path: "perf3d-burst.png" });

// 體積
const dist = join(process.cwd(), "dist/assets");
let total = 0, three = 0;
for (const f of readdirSync(dist)) {
  if (!/\.(js|css)$/.test(f)) continue;
  const gz = gzipSync(readFileSync(join(dist, f))).length;
  total += gz; if (f.startsWith("World3D")) three = gz;
  void statSync;
}
out.bundleGzipKB = { total: Math.round(total / 1024), world3d: Math.round(three / 1024) };
out.errors = errors;
console.log(JSON.stringify(out, null, 2));
await browser.close();
