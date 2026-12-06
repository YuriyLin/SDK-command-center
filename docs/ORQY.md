# ORQY Stage 1：互動式物流園區原型

這份說明交代三件事：為什麼這樣設計、畫面上的東西跟真實後端事件怎麼對應，以及示範模式和真實系統的界線在哪裡。

- 程式：`frontend/src/orqy/`（分支 `step4-ao-bridge`）
- 開發時開 `http://localhost:5173/orqy.html`，或在主介面輸入 `#/orqy`
- 可直接開啟的單檔版本：https://claude.ai/artifact/95k5CLVABWM7TdjF16a8Hc

## 1. 設計理念

**園區是唯一的主角，其他介面保持安靜。** 品牌色是低飽和的午夜藍 `#0F243B`、煙燻青 `#5E8E90`、霧藍 `#8FA7AE`、石灰褐 `#C7B9AC`、霧白 `#F5F2EE`。這些顏色只用來畫場景與建築，狀態另有一組色調：排隊、執行、等待、審查、完成、失敗。每個狀態旁邊一定有文字，不只靠顏色辨識。

字體分工：Sora 用在標題與數字，Inter 用在介面，JetBrains Mono 只用在 CLI 名稱、session ID、事件類型這類「機器的字」，Noto Sans TC 負責中文。

**動畫不能讓人誤會。** 規格書要求視覺物流狀態和任務狀態分開，這裡的做法是：

1. 任務狀態只由事件決定。車子開到哪裡，不影響任務是什麼狀態。
2. 進度只來自已知的完成數，例如子 agent 完成幾個、子任務驗收幾個，不畫推測出來的百分比。沒有完成數可以算的任務，就不畫進度條。
3. agent 回報完成，不等於完成。要由不同的 agent 獨立審查通過，任務才會打勾，追蹤頁才會出現「完成」里程碑。
4. 所有模擬出來的數字都標「模擬」，拿不到的資料標「無法取得」，兩者都不會偽裝成即時資料。
5. 開啟「減少動態」或系統的 prefers-reduced-motion 時，車輛停在路線中點，工作人員不再擺動，資訊量不變。

## 2. 園區語意（對照規格書第 4 節）

| 園區元素 | 系統概念 |
|---|---|
| 中央指揮總部 | Master Orchestrator：理解需求、拆解任務、建立 DAG |
| 檢查哨 | 人工核准關卡：計畫、預算、付費 API、高風險操作 |
| 任務倉庫 | Task Queue：等待依賴的貨箱與可以派送的貨箱分兩堆 |
| 五座工廠 | Agent Provider：Claude Code、Codex、Antigravity、Hermes、OpenCode。容量分別為 2、2、1、1、1 |
| 工作人員 | 一個執行中的 session 或子 agent，數量跟事件一致 |
| 大貨櫃與小貨箱 | 專案與子任務。退回重做的貨箱會掛紅色標籤 |
| 品質檢驗站 | 由不同於實作者的 agent 審查與驗收 |
| 組裝中心 | Integration：依依賴順序合併各工作樹 |
| 成品交付站 | 全部驗收後的交付與報告 |
| 紅色路線 | 退回修正（Revision） |

## 3. 架構

```
Mock Event Generator ──事件──▶ Store（reduce 成狀態）──▶ 物流世界、任務圖、追蹤、開發者、對話、Inspector
        ▲                                                          │
        └──────────── 核准、指令（暫停、進度…）◀───────────────────┘
```

- `model.ts`：事件格式與資料模型。父子階層用 `parentId`，依賴 DAG 用 `deps`，兩者分開。
- `store.ts`：所有畫面狀態都由事件 reduce 出來。重複的 `event_id` 會被丟掉，所以可以安全地斷線重連與重播。
- `mock.ts`：示範模式的「後端」。它決定什麼時候發生什麼事，但只透過事件告訴前端。
- `Park.tsx`：等角 SVG 場景，可以縮放、拖曳，點任何建築、車輛或工作人員都能查看細節。
- `views.tsx`、`Inspector.tsx`、`OrqyApp.tsx`：其餘介面。

**技術選擇。** 規格書建議 PixiJS、React Flow、Zustand、GSAP、xterm.js。Stage 1 沒有採用，改用 React + SVG，原因如下：

- 園區只有十幾棟建築、同時最多十幾台車和工作人員，SVG 的效能足夠。SVG 元素可以直接加上 `role="button"` 和鍵盤操作，無障礙支援比 canvas 容易。
- DAG 只有 13 個節點，依依賴深度排版就清楚，不需要 React Flow 的拖曳編輯。
- 狀態由單一 Store 管理，等同 Zustand 的角色，但不必多一個套件。
- 打包後的單檔約 330 KB，可以直接當成 Artifact 分享。

到了 Stage 3、真實專案的節點與事件量變大時，再把 Park 換成 PixiJS、任務圖換成 React Flow。Store 與事件格式不用改。

## 4. 規格書 Stage 1 的涵蓋範圍

| 規格項目 | 狀態 |
|---|---|
| 總部、五座工廠、倉庫、品檢站、組裝中心、交付站，另有檢查哨 | 已完成 |
| 移動的車輛、依 session 與子 agent 出現的工作人員、大小貨箱 | 已完成 |
| 11 種任務狀態、7 個階段，並顯示退回修正次數 | 已完成 |
| Inspector：ID、父子任務、Provider、模型、session、狀態、時間、依賴、輸入、產出、紀錄、tokens、成本、失敗原因 | 已完成，數字標「模擬」 |
| 任務圖（DAG） | 已完成：每列是一個功能，欄是依賴深度 |
| 事件紀錄 | 已完成，預設隱藏 agent 的逐行輸出 |
| 開始、暫停、重設、1×、2×、4× 速度 | 已完成 |
| 開發者檢視（終端機紀錄、產出、diff） | 已完成，diff 為示範內容 |
| 對話檢視與底部指令列 | 已完成。示範模式只認得「進度、暫停、繼續、重設、某個 agent 在做什麼」 |
| 訂單式追蹤（Dot Activity View） | 已完成，詳見第 5 節 |
| 左側導覽 8 項 | 指揮中心、專案、物流世界、Agents 可用，其餘標示為之後的 Stage |

## 5. 訂單式追蹤（Dot Activity View）

追蹤頁的呈現方式像追蹤網購訂單：

- 配送進度六站：已接單、規劃完成、製作中、組裝中、品檢中、已送達。
- 配送紀錄是里程碑時間軸，只記錄有意義的進展，每一筆都寫明誰做的、證據與限制。品檢沒過會顯示紅色叉叉與失敗的測試。
- 訂單內容列出目標、完成條件、範圍與預算。委派明細列出每個子任務的負責 agent 與狀態。交付後會附上交付報告。
- 分頁：執行中、等你決定、背景監看、已委派、已完成。「等你決定」的項目可以直接按核准。
- 持久化：專案與里程碑存在瀏覽器的 localStorage（`orqy_tracking_v1`），重新整理後仍在。跑到一半就重設的專案，會標成「已中止」保留下來。

接上真實後端後，追蹤資料改由 `backend/app/tracker.py`（SQLite）提供，localStorage 只是示範模式的替代品。後端已經有同樣的規則：沒有證據不能標 passed，有未解決的阻礙或決定就不能結案。

## 6. 事件與真實後端的對應

| ORQY 事件 | 真實來源（目前的後端） | 取得 |
|---|---|---|
| `project.created` | `POST /api/chat/start`；總管呼叫 `track_task_create` | 可以 |
| `task.created`、`task.decomposed` | `track_delegation`（每個子任務一筆）→ `tracker_item` | 可以 |
| `task.queued` | delegation 狀態為 queued | 可以 |
| `approval.requested`、`approval.resolved` | `track_decision_request`；`POST /api/tracker/decisions/{id}/resolve` 會把「[決定]」送回總管 | 可以 |
| `task.assigned`、`agent.started` | `POST /api/ao/workers`（`ao spawn --harness`）→ AO `session_created` | 可以 |
| `task.started`、`task.blocked` | AO `session_updated` 的 activity（active、blocked、waiting_input）；`ao report` 的 stuck、needs_input | 可以 |
| `agent.output` | `GET /api/ao/sessions/{id}/conversation` | 可以 |
| `subagent.*` | ORQY 另開的子 worker：`POST /api/v1/sessions` 帶 `parentSessionId`。Claude、Codex 內建的子 agent，AO 看不到 | 部分 |
| `task.completed`、`agent.stopped` | `ao report done`；session 的 `isTerminated` | 可以 |
| `review.*` | reviewer 角色的 worker；`track_milestone` 的 check 為 passed 或 failed，附 evidence | 可以 |
| `revision.requested` | `POST /api/ao/sessions/{id}/send` | 可以 |
| `artifact.*` | worker 的 worktree 分支。AO 沒有逐檔事件，需要讀 git | 部分 |
| `project.delivered` | `track_task_complete`（需要摘要與證據） | 可以 |
| tokens、cost | AO conversation 的 usage，要看各 CLI 有沒有回報 | 部分 |

## 7. 整合界線

1. **前端只吃事件，不直接呼叫 CLI。** 接上真實系統時，新增一個轉接器：讀 `/ws/live`（AO 的 SSE 事件加上 tracker 事件），轉成 ORQY 事件格式（`event_id`、`timestamp`、`project_id`、`task_id`、`session_id`、`version`、`payload`），交給同一個 Store。
2. **斷線與重播。** AO 的 SSE 有遞增的 `seq`，轉接器記住最後一個 `seq`，重連時用 `after=` 重播。Store 依 `event_id` 去重。
3. **示範與真實不混用。** 頂端的「示範模式」標籤只在用 Mock Generator 時出現。接上真實後端後，拿不到的欄位顯示「無法取得」，不會填入模擬值。
4. **園區只是投影。** 建築位置、車輛路線和動畫時間都是前端自己決定的視覺效果，不會寫回後端，也不會改變任務狀態。

## 8. 下一步

- Stage 2：寫 `/ws/live` 轉接器，用真實的 AO 與 tracker 事件驅動同一個畫面，並在 Yuriy 的電腦上實測。
- 把 ORQY 的視覺套用到現有的對話、任務、團隊頁面。
- 事件量變大後，評估改用 PixiJS 與 React Flow。

## 9. 階段 B：3D 物流世界 M0

物流世界多了 3D 版（React Three Fiber），右上角可以切換 2D／3D。SVG 園區保留，是正式的備援。

### 架構

```
Store（事件 reduce）──▶ world/project.ts 世界投影（畫面上該出現什麼）──┬─▶ Park.tsx（2D SVG）
                         world/layout.ts 穩定版面（地塊座標）           └─▶ world3d/（3D，延遲載入）
                         world/kit.json 建模參數 ──────────────────────────▶ tools/blender/orqy_kit.py（.glb）
```

- **世界投影共用**：2D 和 3D 都只畫 `projectWorld()` 算出來的實體（狀態牌、貨箱、工作人員、貨櫃、柵欄、車輛），所以兩邊的狀態一定一致。每個實體在 2D 帶 `data-oq`、在 3D 帶 `userData.oq`，測試把兩邊實際畫出來的東西拿來比。
- **參數式建模**：`kit.json` 定義每種建築的樓層、層高、屋頂（鋸齒、拱頂、山牆、平頂）、主色、裝卸口、倒角。五座工廠共用同一副骨架，只換主色。全部是程式產生的幾何，不用貼圖；共用品牌色材質，同色只建一次。建築不會動的零件會依材質合併（`world3d/static.tsx`），draw call 約減半。
- **動畫層與目標狀態分離**（`world3d/director.ts`）：任務狀態只看事件；動畫層只決定車子畫在哪裡。同路線同時出發的運送合併成一台車；同一個貨箱換下一趟時，新車從舊車的位置接過去，最多排 3 段，超過就直接跳到目標；重連、重新整理、背景分頁回來、落後太多都直接跳到目標，不補播。背景分頁停止渲染；「減少動態」時車輛停在路線中點（跟 2D 一樣），只在狀態改變時重畫。
- **穩定版面**（`world/layout.ts`）：地塊分配存在 localStorage（`orqy_layout_v1`）。新的 provider 只往東加地塊，原有建築座標永遠不變。
- **鏡頭**：等角正交鏡頭；拖曳平移、滾輪縮放；點建築會聚焦那一棟並打開 Inspector，「總覽」回到全景。狀態牌是覆蓋在 Canvas 上的一層 HTML，每幀投影位置。
- **備援**：沒有 WebGL（或網址加 `?nowebgl`）時自動顯示 SVG 園區並說明原因；3D 出錯時也會自動切回 2D。

順帶修了一個 Store 的問題：同一個貨箱在短時間內有好幾趟運送時（突發、重試），舊的一趟比新的晚抵達，會把貨箱「拉回」舊目的地。現在新的一趟會讓舊的作廢。

### 驗收方式

| 項目 | 怎麼確認 |
|---|---|
| 2D/3D 一致 | `npm test`：`world.test.tsx` 用兩份真實事件檔，每套用一個事件就比一次 2D 與 3D 實際畫出的實體；示範模式整趟與壓力事件也比 |
| 壓力 | `npm test`：1 秒 500 個事件、五座工廠滿載、同一任務重試 3 次、中途斷線 600ms 重連；每一幀檢查動畫層的車 = 目標狀態的車、排隊 ≤ 3 段、車在路線上，最後狀態等於乾淨重播。畫面上也有「壓力測試」按鈕 |
| 版面 | `npm test`：加入第 6、7 個 provider 後原有座標不變、不重疊、重新整理後一樣 |
| 備援 | `npm test`：沒有 WebGL 時顯示 SVG 園區、3D 按鈕停用；有 WebGL 時 Three.js 延遲載入 |
| 大小 | `npm run size`：3D chunk 壓縮後約 254 KB（上限 1.5 MB）；主程式 129 KB（加入 3D 前 126.8 KB），Three.js 不在主程式裡 |
| 效能 | 只能在實體 GPU 上量。開 `http://localhost:5173/orqy.html?fps`，或在 3D 右上角按「效能」，左上角會顯示 fps、最慢一幀、draw calls、三角形數。目標 ≥ 55 fps |

### 程式 vs Blender

`tools/blender/orqy_kit.py` 讀同一份 `kit.json`，用 Blender 的 bmesh 與真正的倒角產生 `tools/blender/out/orqy_kit.glb`（143 個物件、21 種材質、約 1.1 萬個三角形、617 KB，gzip 後 62 KB）。開發時開 `/kit-compare.html` 可以左右對照。

- 程式化（正式使用）：不用下載素材、狀態可以直接改顏色與亮燈、新 provider 自動長出一座工廠。
- Blender：倒角與細節更好做，適合之後量產精緻素材（階段 D 再決定），但每次改參數都要重新匯出。

執行：`blender -b -P tools/blender/orqy_kit.py -- --out tools/blender/out/orqy_kit.glb`，或安裝 `pip install bpy` 後 `python tools/blender/orqy_kit.py`。

## 10. 階段 C：工作流管理

目標、驗收條件、不做項目與停止條件見 `docs/GOAL-stage-c.md`。

### 新畫面

| 功能 | 在哪裡 | 資料從哪來 |
|---|---|---|
| 任務追蹤（持久化） | 「追蹤」頁。真實模式的清單來自 `GET /api/orqy/projects`（後端 SQLite 事件紀錄），打開舊專案會讀它的事件重建；示範模式仍用 localStorage | 事件紀錄 |
| 工作流（瓶頸） | 「工作流」頁：瓶頸卡片（每張附證據事件）、每個子任務的排隊／執行／等驗收時間、資料缺口、介入紀錄 | `bottleneck.ts`，只讀事件重建的狀態 |
| Agent Inspection | 「Agents」頁：每個 session 的 Provider、角色、子任務、狀態、錯誤、工具核准、事件時間軸；真實模式可讀 AO 對話紀錄 | `inspect.ts`；對話走 `GET /api/ao/sessions/{id}/conversation` |
| 人工介入 | Inspector 與 Agents 頁的「重試／停止／補充指示」；核准與決定沿用 | 真實：`POST /api/orqy/intervene`；示範：Mock |
| Workflow Replay | 頂端「重播」或左側「歷史」：時間軸拖曳、逐事件、播放、變速、關鍵事件跳轉；所有頁面都顯示重播那一刻的狀態 | `replay.ts`，獨立 Store、不寫 localStorage |

### 介入怎麼運作

- 停止：後端 kill 該委派的 worker session，再傳「[介入]」訊息給總管。
- 重試：傳「[介入]」訊息請總管重新派工（不會自動結束原 session）。
- 補充指示：傳訊息給 worker。
- 每次介入不論成功失敗都記成 `intervention.recorded` 事件。介入不改任務狀態，狀態等 AO 或追蹤器的後續事件。

### 補上的紀錄缺口

- `track_delegation` 新增 `depends_on`；`track_milestone` 新增 `delegation_ids`、`reviewer_delegation_id`。後端檢查：委派必須屬於同一任務；審查者必須是另一個已完成、不同 session 的委派；有審查者時 check 只能是 passed（要附證據）或 failed。
- 只有這種里程碑會產生 `review.passed`／`review.failed`，子任務才算驗收。審查員自己的委派不算進進度分母。
- 總管規則（`roles.py` 的 TRACKING_RULES）已更新，**要重新套用到 AO 專案才會生效**。
- 追蹤器事件的 id 改成帶任務 id（`trk:{task}:{seq}`），tracker.db 重建後新事件不會因為 id 撞到舊事件而被丟掉。

### 驗證

- `pytest`：60 個，含依賴與審查規則、專案清單（用階段 A 真實錄製）、介入 API（fake AO）、tracker.db 重建。
- `npm test`：77 個，含用 `real-run.ndjson` 驗證 5 個 session、401 錯誤、2 個沒有驗收的交付子任務、資料缺口；重播「跳到第 i 個 = 從頭套用到 i」；示範模式停止／重試。
- 合成資料 `fixtures/stage-c-synthetic.ndjson` 由真的 Tracker 規則＋轉換器產生，用來測新欄位，畫面上標「合成測試資料」。
- 在雲端用 fake AO + 真的後端 + 瀏覽器實測過補充指示與停止確實送到 AO。**沒有在真實 CLI 上測過**，那是本機驗收項目。
