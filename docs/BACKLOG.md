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

## 對嘴與表情

- **NVIDIA Audio2Face-3D（L）**：開源模型，從聲音直接產生 52 個 ARKit 表情權重。要替 Chloe 做 52 個表情，並在本機多跑一個 GPU 服務（要確認 VRAM 夠不夠）。

## 渲染

- **下排牙齒偏棕（S）**：張嘴時下排牙齒和牙齦看起來又暗又黃，原作貼圖就是這樣；可以在 `glb_to_vrm.mjs` 調整 `mouth` 材質，或另外調亮下排牙齒的貼圖。
- **虹膜視差（M）**：Chloe 的 `eyes_d` 是極座標展開（上面眼白、中間虹膜、下面瞳孔），簡單的 UV 偏移做不出深度感，需要依眼球的 UV 投影另外寫 shader。
- **手臂和身體交界的接縫（S–M）**：上臂中段有一條淡淡的接縫（`arms` 和 `body` 兩個網格），可以在 Blender 轉換時合併法線，或把交界處的顏色做淡化。
- **膚色不均、偏紅（S）**：臉頰和鼻翼偏紅，和原作的瓷白膚色有差距，可以調整貼圖的色階或局部降低飽和度。
- **簡潔模式也套用後製（S）**：陰影、GTAO、bloom 目前只在主選單模式啟用。
- **真實 3D 場景（M–L，部分需要使用者下載素材）**：目前的場景是 360° 照片（`assets/scenes/`）加上兩組程式產生的近景物件（城市夜景的落地窗、太空站），轉動或拉遠鏡頭時沒有空間感。分兩步：
  - **近景 3D 道具（M）**：遠景保留照片，她身邊放真的 3D 物件，例如咖啡廳的桌子和杯子、火爐住家的沙發和會閃爍的火光、花園的植物和石燈。素材用 Poly Haven 的 CC0 模型，可以用 API 直接下載，不用帳號。做法沿用 `stage/backdrop.ts` 的 rig 架構，物件隨場景淡入淡出。
  - **整套 3D 環境（L）**：少數重點場景（例如 DBH 的禪意花園）改成完整的 glTF 場景，需要使用者從 Sketchfab 等網站下載（要帳號，多為 CC-BY）。要注意：
    - 貼圖要壓成 KTX2，避免和 TTS／STT 搶 VRAM。
    - 每個場景要手動調整比例、光線和她的站位。
    - 鏡頭的縮放範圍要放寬，才看得到整個場景。
  - Gaussian splatting（真實場景的 3D 掃描）寫實度最高但很吃 GPU，素材也少，等前兩步做完再評估。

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
- **喚醒詞（L）**：喊「Chloe」就開始聆聽。
- **中文語音（S–M）**：目前的聲音模型是英文訓練的，中文口音和音質要實測，可能需要另外微調。

## Claude Code 工作流

- **其他 AI 來源或 token（M）**：
  - Claude Code 本體改用 API key、Amazon Bedrock 或 Google Vertex（Agent SDK 支援，靠環境變數），在設定頁選擇帳號來源。
  - 旁白、Chat 輕量對話、翻譯、摘要這些小模型呼叫可以改走 OpenAI 相容 API 或本機 LLM（例如 Ollama），節省 Claude 用量。
  - 金鑰用 Electron `safeStorage` 加密存放，不寫進 settings.json 明文。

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
