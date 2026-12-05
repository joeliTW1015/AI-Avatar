# 後續可以做的事

討論過、但還沒實作的點子。難度：**S** 半天內、**M** 1–3 天、**L** 一週以上。
完成的項目請從這裡移除（git 紀錄會保留歷史）。

## DBH 體驗（2026-10-02 討論）

- **流程圖（M）**：
  - 仿 DBH 每章結尾的分支流程圖，畫單一 session：每個回合一個節點，Rewind 產生分支。
  - 決策點（批准／拒絕、計畫核准、中斷）用不同圖示標出，失敗回合標紅。
  - 點節點可以跳到那一幕，或從那裡 Rewind。
  - 資料來源：transcript 的 `parentUuid` 鏈與既有 rewind 紀錄。
  - 入口：SessionBar 或 Ctrl+F 開一個全幅面板，DBH 淺色線條風格，節點逐一點亮的動畫。

## 省 token（2026-10-02 討論）

實測三天：Claude Code 本體約 $297（99% 以上；Opus 5.5 每回合平均讀取約 240 萬 token 的快取上下文），app 自己的小模型約 $0.65。所以重點是上下文大小、每次請求帶的工具，以及思考量。

- **上下文管理（M）**：
  - 提早自動壓縮，門檻可設（例如上下文用到 50–60% 就 compact）：用 CLI 的自動壓縮環境變數，或由 app 偵測門檻後送 `/compact`。
  - 上下文量表超過門檻時，Chloe 建議開新頁或先 compact。
  - 利：每次請求都會重讀整個上下文，這是最大的成本來源。
  - 弊：壓縮會遺失細節；開新頁要重新交代背景。
- **精簡工具與技能（S–M）**：
  - Work 頁的 avatar 音樂和場景工具改成 `alwaysLoad: false`，用 tool search 按需載入；Chat 頁維持常駐。
  - 每個專案可以各自關掉用不到的 skills 和 MCP server（延伸 `extensions.disabledSkills`）。
  - 利：每次請求少讀數千 token 的工具定義。
  - 弊：第一次用到時多一次查找，回應稍慢。
- **Chat 對話滾動摘要（M）**：
  - 閒聊頁的對話超過門檻（token 或回合數）時，用 Haiku 摘要舊內容，開新的輕量 session 接續；重要的事交給 Chloe 的記憶。
  - 利：閒聊的上下文不會無限長大。
  - 弊：舊對話的細節她會記不清。
- **effort 依任務自動調（S–M）**：
  - 簡單問答用 low、一般用 medium、複雜任務才用 high。由關鍵字或 Haiku 判斷，或只做成頁面預設加上手動切換。
  - 利：減少思考 token。
  - 弊：判斷錯時想得不夠深，可能要重做。
- 討論過但不採用：模型分流、簡潔輸出與少用子代理、快取改 5 分鐘、圖片縮小、旁白減量、記憶整併降頻。

## 媒體（2026-10-04 討論）

- **YouTube 播放器（M，先做 PoC）**：
  - 路線：渲染層放官方 embed（`youtube.com/embed/ID?enablejsapi=1`），用 postMessage 控制，不載入 IFrame API 腳本；貼網址或播放清單即可播。
  - **最大風險是 Error 153**：YouTube 的 embed 要求 Referer，正式版用 `file://` 載入不會帶。先做 PoC：用 `session.webRequest.onBeforeSendHeaders` 補 Referer（或改由本機 `http://localhost` 提供頁面），在打包後的 AppImage 實測能不能播。這步決定方案成不成立。
  - CSP 要加 `frame-src https://www.youtube-nocookie.com https://www.youtube.com`，照 CLAUDE.md 的規則只放行這兩個，不放寬其他項目。
  - 音訊拿不到 WebAudio 節點（跨來源 iframe），所以沒有統一的 gain：ducking 改用 `setVolume()` 自己做平滑；也做不了頻譜或隨音樂律動。
  - 要統一「現在播放」的來源，本地音樂和 YouTube 互斥，否則會同時出聲；播放器要放在常駐的主視窗，桌寵模式下 iframe 不能被暫停。
  - 之後再加：Music 面板的 YouTube 分頁、Chloe 的 `youtube_play/search/control` 工具（要同步放進 `avatarTools.ts` 白名單）、語音意圖（`musicIntent.ts`）、稍後再看／收藏、迷你視窗、學習模式的時間戳記書籤。
  - 搜尋：官方 Data API 要金鑰且有配額，先用貼網址；想要搜尋再用 yt-dlp 的 `ytsearch`。
  - 備案：yt-dlp 抽音訊走現有 `music://` 管線，整合最完整（ducking、音量、MCP 工具全部沿用），但違反 YouTube ToS、直連網址會過期、yt-dlp 要常更新，僅限個人使用。
  - 利：官方嵌入合規；弊：廣告、部分影片禁止嵌入（錯誤 101/150）、要有 fallback 提示。

## 學習模式（2026-10-18 討論）

- **瀏覽互動式 HTML/JS 網頁（M）**：
  - 現況：`.html`/`.js` 在 study 只能當原始碼看（`CodeReader`）；已有 `studydoc://<session>/<路徑>` 協定可提供資料夾內的檔案。
  - 做法：新增 `HtmlReader`，用 `<iframe src="studydoc://…">` 顯示，工具列「預覽 / 原始碼」切換；相對引用的 js、css、圖片自動走同一協定。
  - 安全：`sandbox="allow-scripts"`，不加 `allow-same-origin`，頁面碰不到 `window.avatar` 與 app DOM；CSP 加 `frame-src studydoc:`，`serveDocFile` 對 HTML 回應加專屬 CSP（只允許 `studydoc:`、`data:`、`blob:`，不連外網）。
  - 檔案變動沿用既有 `rev` 機制自動重新載入，AI 改完頁面即時更新。
  - 限制：CDN 函式庫（如 Chart.js）載不進來，需內嵌或做成開關；sandbox 下 `localStorage` 受限；iframe 內無法標註、高亮。
  - 之後再加：iframe 內選取文字問 Chloe（`postMessage` 橋接）。

## 遠端使用（2026-10-04 研究）

目標：用手機或筆電打開這個 APP 的介面，模型、TTS、STT、Claude Code 都還是跑在這台 PC 上。

**現況事實**
- 這台 PC 已經裝了 Tailscale 和 Sunshine（Sunshine 服務正在跑），所以「網路可達」和「遠端桌面」兩件事都不用從零開始。
- 渲染層（React + three.js）和主程序之間只有一條 IPC：`preload/index.ts` 約 122 個 `ipcRenderer` 呼叫、`main/index.ts` 約 117 個 `ipcMain.handle`，加上主程序主動推送的事件（`claude:event`、`avatar:event`、`music:state` 等，由 `send()` 扇出到每個視窗）。
- 檔案類資源走自訂協定：`avatar:`（角色與場景素材）、`music:`、`scene:`、`pdfjs:`、`studydoc:`。
- 3D 在渲染層的 WebGL 跑，語音由主程序合成後以 PCM 片段推給渲染層播放，口型和表情在渲染層算。

**三條路線**

1. **串流整個視窗（S，最快）**：Moonlight 連 Sunshine（已在跑），手機或筆電就是 PC 螢幕的遙控。
   - 利：幾乎零開發；3D 和語音都在 PC 上，手機不需要 GPU。
   - 弊：畫面是整個桌面或視窗的影像，不是為觸控設計的介面；Sunshine 要有一個真的視窗在畫面上（桌寵或主視窗）；延遲和畫質取決於網路；聲音走串流音訊（會和 PC 本機同時出聲，除非 PC 靜音）；輸入法與麥克風要另外處理。
   - 做法：Tailscale 讓手機在外網也連得到，Sunshine 設定檔限制只開給自己的裝置，必要時給 app 做一個「遠端模式」（固定視窗大小、隱藏不適用的介面）。

2. **Web 客戶端（M–L，正解）**：PC 上的主程序多開一個 HTTP + WebSocket 伺服器，同一份 React 介面在手機或筆電的瀏覽器上跑，WebSocket 取代 Electron IPC。
   - 工作項目：
     - 傳輸層：`window.api` 做成可替換的實作（Electron preload 或 WebSocket 轉接），`invoke` 對應請求回應，`on*` 對應訂閱；事件由 `send()` 同步送給遠端連線。
     - 主程序：HTTP 提供打包後的 renderer 靜態檔，並把 `avatar:` / `music:` / `scene:` / `pdfjs:` / `studydoc:` 對應到 HTTP 路由（`music:` 與 `studydoc:` 要保留 Range 支援）。
     - 驗證：必須有。這個 app 能執行 Claude Code、改檔案、核准權限，等於遠端 shell；至少要有高熵 token 或 Tailscale 身分，只綁 Tailscale 介面（不要綁 0.0.0.0），並做 Origin 檢查，防止別的網頁偷連本機。
     - 只能在 PC 上做的功能要隱藏或換掉：選資料夾對話框（`dialog`）、開檔案（`openFileSafely`）、截圖（`capturePage`）、桌寵、系統匣、開機畫面的服務啟動、`see_screen`、本機通知。
     - 麥克風（聽寫、對話模式）：瀏覽器要求 HTTPS 才給麥克風，Tailscale 有 `tailscale serve` / MagicDNS 憑證可用；錄音在手機端做，音訊傳回 PC 的 STT。
     - 語音播放：PC 合成後把 PCM 片段透過 WebSocket 送到手機播放，口型時間軸（phoneme track）隨片段一起送，維持現有格式即可；PC 本機要靜音或只播給有焦點的客戶端（現有的「只有顯示她的視窗播放」機制可延伸成「只有一個客戶端播放」）。
     - 音樂播放：同理，只有被選為「播放端」的裝置出聲。
   - 利：介面可以針對手機重排（單欄、觸控）；網路只傳 JSON 與音訊，不用傳影像；可以多裝置同時看。
   - 弊：工作量最大；每個新功能都要同時考慮遠端；3D 在手機上跑有風險（見下）。
   - 3D 的取捨：Chloe 是 448 根骨頭、多張 2048 貼圖（眼睛 4096×2048）的寫實 VRM，加上泛光、模糊背景、陰影；手機的 WebGL 可能吃力（發熱、掉幀）。可行的降階：手機版預設不顯示 3D（設定已有 `ui.showModel`），只留字幕、聲音和 LED 動畫；或載入較小的貼圖與較少的後處理；筆電通常沒問題。

3. **混合（M）**：手機上的介面只做「控制與對話」（Web 客戶端，不含 3D），需要看她時再用路線 1 的串流。工作量比路線 2 少，因為不用處理 WebGL 和口型。

**建議順序**
1. 先試路線 1（半天內可驗證）：Tailscale + Moonlight，確認網路、延遲和觸控操作的實際感受，決定值不值得做路線 2。
2. 路線 2 先做「唯讀 + 對話」的最小版本：WebSocket 傳輸層、token 驗證、文字對話、權限核准、待辦與提醒；再補語音、音樂和 3D。
3. 在傳輸層做好之前，不要新增只依賴 Electron 特有 API 的功能，至少把它們集中在少數幾個 `ipcMain.handle` 裡，之後才好隱藏。

**限制與風險**
- 安全是最大風險：遠端能核准 Claude Code 的權限請求，等於遠端執行指令。預設只允許 Tailscale 介面，不開公網，不做無驗證的模式；高風險請求（`isRisky()`）在遠端仍要明確確認。
- PC 要開機、app 要開著；睡眠或鎖定會中斷（Wayland 下 Sunshine 擷取也受鎖定畫面影響）。可以考慮常駐模式（無視窗的主程序）。
- 同時兩個客戶端控制同一個 session 時要決定誰的操作優先，以及事件、權限請求、`unread` 狀態怎麼同步。
- 單一實例鎖（`requestSingleInstanceLock`）與「只有顯示她的視窗播放」目前假設只有一兩個本機視窗。
- 手機瀏覽器的背景限制：切到別的 app 後音訊與 WebSocket 可能被暫停，提醒鈴聲不能只靠手機端播放。

## 對嘴與表情

- **NVIDIA Audio2Face-3D（L）**：開源模型，從聲音直接產生 52 個 ARKit 表情權重。要替 Chloe 做 52 個表情，並在本機多跑一個 GPU 服務（要確認 VRAM 夠不夠）。

## 渲染

- **貼圖增強（S → M）**：
  - 現況：臉、身體、手臂、洋裝的漫反射都是 2048²，眼睛 4096×2048，睫毛只有 128×512；轉檔流程沒有縮圖，2048 就是原始解析度，且以 JPEG 存放（`head_d` 只有 649 KB，壓縮痕跡可能比解析度更傷畫質）。臉大特寫時貼圖已接近 1:1，單純放大的收益有限。
  - **先做零成本的（S）**：`viewer.ts` 沒設 `anisotropy`，改成 `renderer.capabilities.getMaxAnisotropy()`，斜視角（側臉、頭髮）會清楚很多；順便檢查貼圖色彩空間與 mipmap。
  - **放大模型（M）**：新增 `services/avatar/upscale-textures.py`，漫反射（`*_d`）用 Real-ESRGAN／4x-UltraSharp（去 JPEG 噪點、邊緣更銳），輸出接回 `glb_to_vrm.mjs`，用 `chloe-avatar-pipeline` 的臉部對照圖比前後。只需 1–2 GB VRAM，可以和 app 同時跑。
  - 處理原則：法線（`*_n`）不能直接用 ESRGAN，會破壞向量，用雙三次放大後重新正規化，想加細節就疊一張毛孔 detail normal；粗糙度用雙三次；`hair_d`、`lashes_d`、`eyebrows_d` 的 RGB 與 alpha 分開處理；放大前先做 UV 島邊緣延伸，避免接縫光暈。
  - **擴散式細節（L，最後才試）**：SUPIR／StableSR／SDXL + ControlNet Tile，只對 `head_d`，denoise 約 0.2。能補毛孔和髮絲，但會身份漂移、UV 左右不一定對稱、不認得 3D 接縫；SDXL 需要約 8–10 GB VRAM，要先關 TTS 和 STT。
  - 注意：PyTorch 要 CUDA 12.8 以上（RTX 5060 Ti 是 Blackwell），目前沒有 `torch`／`realesrgan`／`diffusers`，要另建環境；輸出貼圖照樣是遊戲素材，只供個人使用、要 gitignore；4096 貼圖會讓 VRM 檔和載入時間變大，渲染端每張約多 85 MB VRAM。
- **下排牙齒偏棕（S）**：張嘴時下排牙齒和牙齦看起來又暗又黃，原作貼圖就是這樣；可以在 `glb_to_vrm.mjs` 調整 `mouth` 材質，或另外調亮下排牙齒的貼圖。
- **虹膜視差（M）**：Chloe 的 `eyes_d` 是極座標展開（上面眼白、中間虹膜、下面瞳孔），簡單的 UV 偏移做不出深度感，需要依眼球的 UV 投影另外寫 shader。
- **手臂和身體交界的接縫（S–M）**：上臂中段有一條淡淡的接縫（`arms` 和 `body` 兩個網格），可以在 Blender 轉換時合併法線，或把交界處的顏色做淡化。
- **膚色不均、偏紅（S）**：臉頰和鼻翼偏紅，和原作的瓷白膚色有差距，可以調整貼圖的色階或局部降低飽和度。
- **真實 3D 場景（M–L，部分需要使用者下載素材）**：目前的場景是 360° 照片（`assets/scenes/`）加上兩組程式產生的近景物件（城市夜景的落地窗、太空站），轉動或拉遠鏡頭時沒有空間感。分兩步：
  - **近景 3D 道具（M）**：遠景保留照片，她身邊放真的 3D 物件，例如咖啡廳的桌子和杯子、火爐住家的沙發和會閃爍的火光、花園的植物和石燈。素材用 Poly Haven 的 CC0 模型，可以用 API 直接下載，不用帳號。做法沿用 `stage/backdrop.ts` 的 rig 架構，物件隨場景淡入淡出。
  - **整套 3D 環境（L）**：少數重點場景（例如 DBH 的禪意花園）改成完整的 glTF 場景，需要使用者從 Sketchfab 等網站下載（要帳號，多為 CC-BY）。要注意：
    - 貼圖要壓成 KTX2，避免和 TTS／STT 搶 VRAM。
    - 每個場景要手動調整比例、光線和她的站位。
    - 鏡頭的縮放範圍要放寬，才看得到整個場景。
  - ~~Gaussian splatting~~ 已做（2026-10）：Settings › Background › 3D scans（Spark，`~/AI_Avatar/Scenes`，`fetch-splats.sh` 樣本）。大檔用 Spark LoD（`build-lod.sh` → .rad，分頁串流），位置／面向用舞台上的 Adjust 面板調。後續可做：Adjust 面板加背景色（scene.json `backdrop`）；匯入 streamed SOG（`lod-meta.json`，Spark 目前讀不了）。

## 角色

- **新角色 Connor（RK800）（M–L，需要使用者提供素材）**：
  - 素材：遊戲的 XPS 模型轉成 VRM（沿用 `chloe-avatar-pipeline`）、聲音擷取與微調（沿用 `voice-pipeline`）。
  - 角色設定：CyberLife 的協商型偵探仿生人，口吻冷靜、精準、任務導向，和 Chloe 的熱情接待形成對比。
  - 要另做 `persona.md`、預設罐頭台詞、表情強度調整（他的臉部骨頭與 Chloe 不同）。
  - 切換角色時的場景預設、LED 呈現、桌寵構圖也要對應他的身形。

## 動作

- **動捕動作（M，需要使用者下載素材）**：Mixamo（需要 Adobe 帳號）或 Bandai Namco Research Motion Dataset，轉成 VRMA，取代通用的待機動畫。
- **馬尾物理（S）**：在 `glb_to_vrm.mjs` 加 `VRMC_springBone`，指定頭髮骨頭鏈和頭部碰撞球。
- **手部 IK（M）**：讓手能精準放到指定位置，例如托下巴、比手勢。

## 語音與對話

- **桌寵置頂（等 COSMIC）**：Wayland 不讓 app 自己置頂，XWayland 的置頂請求 COSMIC 也不理；目前每次開桌寵都要右鍵上方列 → Sticky window，隱藏或最小化視窗都留不住這個設定。等 COSMIC 支援視窗規則或置頂快捷鍵（[cosmic-comp #2867](https://github.com/pop-os/cosmic-comp/issues/2867)）再接上。
- **全域語音快捷鍵（S–M）**：COSMIC 目前沒有 GlobalShortcuts portal，對話模式只能在 app／桌寵有焦點時開關。之後可改用 COSMIC 自訂快捷鍵跑一個透過本機 socket 通知 app 的小腳本，或等 portal 支援後用 Electron 的 `globalShortcut`。
- **中文語音（S–M）**：目前的聲音模型是英文訓練的，中文口音和音質要實測，可能需要另外微調。

## Claude Code 工作流

- **Claude Code 本體改用其他帳號來源（S）**：API key、Amazon Bedrock 或 Google Vertex（Agent SDK 支援，靠環境變數），在設定頁選擇。（小模型呼叫改 Gemini、Chat 頁改 Gemini／本地、工作頁改 Antigravity／OMP／OpenCode 已在 2026-12 完成。）
- **非 Claude 頁面的 rewind（M）**：ACP 後端沒有檔案檢查點；可由 app 在每則訊息前做 git 快照，rewind 時還原。
- **Chat 頁換來源時沿用對話（S）**：Gemini ↔ 本地共用 `userData/chats/<id>.jsonl`；Claude → API 第一次會匯入，但 API → Claude 不會帶過去。

- **記憶頁跟著選取的角色切換（S）**：設定頁的記憶區塊目前固定顯示「正在使用的角色」。

## 工程

- **打包（M）**：輸出 AppImage／deb 和桌面捷徑。
- **新環境安裝精靈（M）**：repo 裡不含遊戲素材，clone 之後要一步步安裝 GPT-SoVITS、轉換模型、擷取聲音，可以做成引導流程。
- **測試加 CI（M）**：單元測試 `reduceLog`、`parseChatReply`、`speakable`、`clampText`、settings 的 `diff`／`migrate`，加上 GitHub Actions 跑 typecheck 和 lint。
- **README（S）**：給 GitHub repo 的說明文件。

## 評估過但暫不採用

- **Unity HDRP**：渲染能力較強，但在 Linux 上無法把 Unity 視窗嵌進 Electron，使用者決定不走這條路。
- **Unreal／MetaHuman**：最寫實，但要整合一個獨立的 Unreal 程式、跟語音模型搶 GPU，而且 Chloe 要重建成 MetaHuman，成本太高。
- **動漫版 Chloe（VRoid Studio 加 AI 參考圖）**：可以避開恐怖谷，作為寫實路線走不下去時的備案。

## 3D 模型改用 MetaHuman（2026-10-10 評估）

**結論**：技術上可行，但是大工程（L，一週以上），視覺不一定比現在好。先做小驗證再決定，不要直接整個替換。

**目標要先釐清**
- 要「更寫實」：下面的難點 2、5 很可能抵銷效益。
- 要「更好的口型或表情」：直接強化 Chloe 現有的 `faceRig.ts` 便宜得多。

**可行路線：Windows 只做資產，執行仍在 Linux 的 three.js**
- Windows（本機雙系統）的 UE 建立或調整 MetaHuman 並輸出模型，再用 Blender 轉成 VRM/GLB，與現有 XPS → Blender → VRM 流程同型。
- 不採用 UE Pixel Streaming：App 得搬到 Windows，口型、場景、桌寵透明背景、3D 掃描背景都要重做。

**難點（由大到小）**
1. **臉部表情機制不同（最大工作量）**
   - MetaHuman 的臉是 UE 的 RigLogic，約 800 個關節加修正形狀，匯出後不一定帶得走。
   - 現有口型與表情是 13 個 viseme + jaw + VRM expression。
   - 要在 Blender 把臉烘焙成 blendshape（ARKit 52 或自訂），再對應到現有口型和情緒；能烘焙多完整、流失多少細節，要實測。
2. **畫質在 three.js 會打折**
   - 好看的來源（次表面散射皮膚、虹膜深度眼睛、動態皺紋貼圖、strand 毛髮）在 three.js 做不到同等品質。
   - 毛髮變髮片、皮膚偏塑膠，容易落入恐怖谷；現在風格化的 Chloe 反而穩。
3. **效能**
   - Chloe 已很重（448 骨、2K～4K 貼圖、泛光、模糊背景）。
   - MetaHuman 要用低階 LOD 並縮貼圖；桌寵與 3D 掃描背景會一起受影響。
4. **骨架與動畫重新對應**
   - MetaHuman 骨架對到 VRM humanoid；待機與手勢動畫，以及 `gestures.ts`、`faceRig.ts` 的姿勢疊加層都要重調。
   - 不得呼叫 `VRMUtils.combineSkeletons`（在新骨架上要重新驗證）。
5. **失去 Chloe / Connor 本人的臉**
   - MetaHuman 不是 DBH 角色的臉；用 Mesh to MetaHuman 餵遊戲頭部網格也只能近似。
   - 兩個角色各做一次，之前在遊戲臉部骨架上調好的表情要重做。
6. **授權與平台**
   - 印象中授權近年放寬到可用於其他引擎與 DCC，但條款會變：使用前務必讀 Epic 最新的 MetaHuman 授權條款。
   - MetaHuman Creator 與 Mesh to MetaHuman 主要在 Windows 上；每次換外觀或表情都要重開 Windows，迭代慢。

**建議的驗證（約 1～2 天）**
1. 在 Windows 用 UE 建一個 MetaHuman，輸出模型給 Blender。
2. 在 Blender 檢查臉的 blendshape 或關節數，能否烘焙成 ARKit 52。
3. 轉成 VRM 放進現在的 viewer，看畫質、幀率、嘴型。
4. 通過再決定是否為 Chloe / Connor 各做一次完整轉換。
