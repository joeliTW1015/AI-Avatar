# CyberLife Assistant (AI Avatar)

AI 開發代理與對話夥伴的桌面前端（Electron + React + three.js）：左邊是 3D VRM 角色（預設 Chloe，也內建 Connor），右邊是工作、閒聊或研讀面板。角色不念全文，只在關鍵時刻用自己的個性以英文語音＋繁體中文字幕做簡短回應。介面採底特律變人風格（淺色 HUD／Tokyo Night 深色主題／毛玻璃）。

> 個人專案，非官方、與 Quantic Dream／Sony／Anthropic／Google 無關。「Detroit: Become Human」、CyberLife、Chloe、Connor 等名稱與設定屬其權利人；本 repo 只有程式與自寫的角色文字，**不含任何遊戲素材**。

## 多模型與多代理架構

不再綁定單一服務，各區塊可各自選擇來源、隨時切換：

| 用途 | 預設來源 | 可切換／備援來源 |
|---|---|---|
| **Work／Study 頁（寫程式與研讀）** | Antigravity（`agy acp`） | OpenCode（免費模型，免帳號）、OMP（本地模型 `omp acp`）、Claude Code |
| **Chat 頁（與角色閒聊）** | Gemini API（Flash） | 本地模型（OpenAI 相容／`llm-ctl`）、Claude |
| **小模型呼叫（旁白、記憶、翻譯、commit 訊息等）** | Gemini API（Flash-Lite，與 Chat 分開配額） | 自動備援：OpenCode 免費模型 → 已載入的本地模型；或切回 Claude |
| **已停用 Claude（`Claude retired`）** | 關閉 | 打開後既有 Claude 頁自動轉往預設引擎並帶入對話、全介面隱藏 Claude |

- **跨引擎對話交接**：每個 Work／Study 頁都會保存精簡對話紀錄（`userData/transcripts/<id>.jsonl`，舊 Claude 頁會自動從磁碟匯入）；切換引擎時會在紀錄上方顯示前情與分隔線，並把遺漏的回合附在下一則訊息前。
- **Antigravity 深度整合**：支援依模型顯示對應思考等級與 Orchestrator 分組、任務進行中即時 steering（補充／糾正）、`Plan` 模式互動式 Plan Review（預覽 Markdown／Revise with notes／Approve 並自動切模式執行）、`agy remote-control` 背景常駐遠端控制、`Terminal`（`agy --resume`），以及 `agy usage --json` 即時 5 小時／每週配額與 Context 量表。

## 先看這裡：clone 之後你需要自己補的東西

為了避免著作權問題，下面這些**沒有放進 repo**，第一次跑會缺，請自己準備（缺了 app 仍能開，只是對應功能沒有）：

| 缺什麼 | 影響 | 怎麼補 |
|---|---|---|
| **AI 代理／金鑰（擇一以上）** | 無法送出工作或對話 | 安裝並登入 [Antigravity CLI (`agy`)](https://antigravity.google/)、OpenCode、OMP 或 Claude Code；在 **Settings → Speech → Services** 填入免費 Gemini API key（Google AI Studio）供小模型與 Chat 使用 |
| **3D 模型** `characters/<角色>/model.vrm` | 舞台上沒有角色，顯示 `MODEL LOAD FAILED` | 放你自己有權使用的 VRM 1.0（例如 VRoid Studio 做的）。檔名在 `character.json` 的 `model` |
| **聲音** `characters/<角色>/voice_ref.wav` + 逐字稿 | 沒有 TTS，角色只動嘴＋字幕 | 錄一段自己的 3–10 秒乾淨人聲，逐字稿填進 `character.json` 的 `voice.promptText`；再 `npm run tts:install`、`npm run tts`（GPT-SoVITS，需要 NVIDIA GPU） |
| **語音輸入（可選）** | 沒有麥克風輸入／喚醒詞 | `npm run stt`（faster-whisper） |
| **背景場景** `assets/scenes/` | 沒有 3D 場景背景，用純色 | `services/scenes/fetch-scenes.sh`（Poly Haven CC0 + NASA）；3D 高斯潑濺掃描 `services/scenes/fetch-splats.sh`（存於 `~/AI_Avatar/Scenes/`），請遵守各來源授權 |
| **音樂** `~/AI_Avatar/Music/` | 音樂列是空的 | 放自己的音樂，或 `services/music/fetch-placeholder.sh`（Incompetech，CC-BY，需標示） |
| **介面音效、CyberLife 標誌** | 用內建合成音效、沒有遊戲標誌 | 這些是遊戲素材，repo 不提供。自己有的話放 `characters/_shared/sfx/`、`characters/_shared/brand/`（已 gitignore）；`services/sfx`、`services/brand` 的腳本是作者個人用的，用不用自己決定、自負授權責任 |

你可能還要**改**：

- **角色與人設**：`characters/chloe/`、`characters/connor/` 是依遊戲角色寫的人設（只有文字）。要散佈你自己的版本，建議複製成新角色並改名、改 `persona.md`（見下方「自訂角色」）
- **App 名稱與圖示**：`apps/desktop/src/shared/app.ts`、`apps/desktop/electron-builder.yml`、`apps/desktop/build/icons/`、`resources/icon.png`
- **你自己的設定**：存在 `~/.config/ai-avatar/`、`~/AI_Avatar/`（不在 repo 內）；每個人的記憶、對話、設定都是各自的
- `AGENTS.md` 與 `.agents/skills/`（`.claude/skills` 是指向它的連結）是作者給 AI coding agent（Antigravity、Claude Code）用的開發筆記，可以直接刪掉或改成你的

需要：Node.js、至少一個 AI 代理或 Gemini API key；語音功能另需 Python 與 NVIDIA GPU。

快速開始：

```bash
npm --prefix apps/desktop install
npm run dev
```

打包成 AppImage 並安裝桌面啟動器（輸出至 `~/Applications/CyberLife_Assistant.AppImage`）：

```bash
services/desktop/install.sh
```

## 架構

```
apps/desktop/               Electron + React + three.js + Spark (3DGS)
  src/main/backend/         ACP client (agy / opencode / omp)、API Chat (Gemini / Local)、跨引擎交接 handoff.ts
  src/main/claude/          Claude Agent SDK session、分頁管理 (pages.ts)、配額追蹤 (limits.ts)、avatar MCP 工具
  src/main/llm/             Gemini REST、OpenCode 免費備援、OpenAI 相容本地端點、llm-ctl 顯存管理
  src/main/study/           研讀模式：PDF/Markdown/Code/圖片/Office 轉檔、背景全文索引、標註與筆記匯出
  src/main/narrator/        旁白：事件判斷、小模型一句話摘要、記憶與互動關係 (bond)
  src/main/tts/             GPT-SoVITS api_v2 client（含音素對嘴與句級串流）
  src/renderer/src/stage/   VRM 舞台（表情、對嘴、LED、視線、360° 場景與 3D 掃描），部分移植自 Amica（MIT）
  src/renderer/src/study/   VS Code 風格多頁籤／分欄研讀工作區
  src/renderer/src/hud/     導覽列、Objective、量表、權限轉盤、Plan Review、Sessions/Git/Usage/Extensions/Settings
  src/renderer/src/gamepad/ 遊戲手把導覽與震動回饋
characters/<name>/          character.json、persona.md、model.vrm、animations/、voice_ref.wav
services/                   tts/、scenes/、music/、sfx/、avatar/、desktop/（安裝與打包腳本）
```

- 預設角色 Chloe：語音說英文、字幕顯示繁體中文（設定頁可切換為 Connor 或調整語言）
- TTS 沒開時只顯示字幕，角色照樣會動嘴；也可在左上角關閉 **3D** 舞台改為省資源的語音環模式

## 功能與操作

環境變數：

| 變數 | 用途 |
|---|---|
| `AVATAR_CWD` | 啟動時的預設專案資料夾（預設是家目錄） |
| `AVATAR_CHARACTER` | 覆寫要載入的角色（平常在設定頁切換） |
| `AVATAR_CHARACTERS_DIR` | 角色資料夾放在別處時使用 |

三種分頁模式（`Ctrl+T` 開新頁、`Ctrl+W` 關閉、`Ctrl+Tab`／`Ctrl+1…9` 切換，支援拖曳排序）：

- **Work**：在專案資料夾裡執行 AI coding agent（Antigravity／OpenCode／OMP／Claude Code），支援權限模式（Ask／Accept Edits／Plan／Auto）、即時 steering（進行中直接輸入補充或糾正）、互動式 Plan Review、Remote Control 與 Terminal 接續。
- **Chat**：與角色直接對話（Gemini／本地模型／Claude），可使用網路搜尋、音樂、場景、待辦與提醒工具，並支援 **English Learning** 英文練習模式。
- **Study**：開啟單一檔案或整個教材資料夾（PDF、Markdown、程式碼、圖片、Office 文件自動轉 PDF），支援分欄預覽、全文搜尋（`Ctrl+Shift+F`）、快速開檔（`Ctrl+K`）、選字翻譯／解釋／朗讀／高亮／筆記、出題測驗與 Markdown 筆記匯出。

版面與快捷鍵：

- 舞台左上：Sessions（`Ctrl+O`）、專案路徑、Timers、Pet 桌寵模式（`Ctrl+P`）、3D 舞台開關、音量、Settings（`Ctrl+,`）、`⋯` 選單（Git `Ctrl+G`、Extensions `Ctrl+E`、Usage `Ctrl+U`、背景調整）；下方為音樂列、待辦清單（To-do）與提醒倒數
- 舞台右上：目前任務（Objective）、關係／不穩定度提示與系統通知（含配額不足一鍵切換備援）
- 舞台下方：狀態燈、TTS／STT 燈號、Context／5 小時／每週用量條（自動跟隨目前頁面引擎與模型群組，點擊開 Usage 面板）
- 右側：Session bar（權限模式、Engine／Source、Model、Effort、Terminal、Remote）、紀錄面板（支援 Markdown、KaTeX 數學式與 Mermaid 圖表）、輸入列
- 鏡頭：拖曳旋轉、滾輪縮放、右鍵平移、雙擊回到預設取景

常用互動：

- **送出與中斷**：`Enter` 送出，`Shift+Enter` 換行，`Esc` 中斷；任務進行中可直接輸入補充／糾正（steering）
- **語音輸入與連續對話**：`Ctrl+M` 單次聽寫（辨識後由小模型潤飾）；`Ctrl+Shift+M` 連續對話模式（支援插話與語音批准）；說出喚醒詞（如 `"Hey Chloe"`／`"Hey Connor"`）免按鍵喚醒
- **Usage 面板（`Ctrl+U`）**：支援 `Mins`（過去 `1H`／`3H`，每 5 分鐘一格）、`Hours`、`Days` 檢視，可切換 **Tokens／Cost**，並依 **By source**、**By model**、**By project** 與 **App overhead** 分項統計
- **Git 面板（`Ctrl+G`）**：檢視 branch／領先落後、變更檔（勾選 stage）、最近 commit；「Generate message」自動產出 commit 訊息並一鍵 Commit & Push
- **Extensions 面板（`Ctrl+E`）**：管理 MCP 伺服器、Skills、Plugins、AGENTS.md／CLAUDE.md 與 Hooks
- **斜線指令與附件**：輸入 `/` 叫出指令選單並可釘選常用指令；`+` 鈕、拖放檔案或貼上圖片即可附加
- **權限轉盤**：方向鍵選擇、`Enter` 確認、`Esc` 拒絕（↑ 允許這次、→ 本次對話允許、← 請對方先說明、↓ 拒絕）

## 設定頁

右上角齒輪或 `Ctrl+,`。App 偏好存在 `~/.config/ai-avatar/settings.json`，角色相關的存回角色資料夾，左側支援即時搜尋：

- **Character（角色）**：Profile（角色、名字、個性）、Memory & bond（共享記憶、關係與不穩定度）、Voice clone（參考音與候選試聽）、Canned lines（罐頭台詞）
- **Speech（語音）**：Speaking（語言、字幕、語速、串流）、Dictation（麥克風、喚醒詞、潤飾）、Talk mode（連續對話、插話、語音批准）、Services（TTS／STT 啟動管理、小模型 Gemini API key／Flash-Lite／OpenCode 與本地模型自動備援）
- **Sound（聲音）**：Volume（語音、音樂、介面音效音量與 ducking）、Reminder alarm（提醒鈴聲與音量）
- **Display（畫面）**：Appearance（淺色／深色／跟隨系統、毛玻璃）、Background（內建場景與 3D 掃描背景匯入／調整）、Music library、Avatar（對嘴、視線）、CyberLife（開機畫面與音效、章節卡、▲▼ 提示）、Controller（遊戲手把鍵位與震動）、Pet mode（桌寵大小）
- **AI & Agents（模型與代理）**：Coding agents（預設引擎、權限模式、資料夾、各代理 CLI 路徑、`Claude retired` 總開關）、Chat & Study（對話來源、Gemini／本地模型設定）、Narrator（旁白開關與時機）、Narrator prompt（模板與還原）、Notifications、Budget（配額與費用提醒）

## 語音（GPT-SoVITS 與 STT）

```bash
npm run voice         # 同時啟動 TTS（9880）與語音辨識 STT（9881）
npm run stt           # 只啟動語音辨識（faster-whisper large-v3-turbo）
```

```bash
npm run tts:install   # 第一次：clone、建立 venv（CUDA 12.8）、下載預訓練模型，約數 GB
npm run tts           # 啟動 127.0.0.1:9880
```

參考音有兩種來源：

- 自己錄：在角色資料夾放一段 3–10 秒的乾淨人聲 `voice_ref.wav`，逐字稿填到設定頁（或 `character.json` 的 `voice.promptText`）
- 從影片擷取（僅限個人使用，不要散佈）：

```bash
services/tts/install.sh --with-uvr5   # 第一次：去背景音模型，約 520 MB
uv tool install yt-dlp
services/tts/extract-voice.sh "<影片網址或本機音檔>" <角色> en
```

微調（聲音更像、更乾淨；訓練時先停掉 TTS 伺服器）：

```bash
services/tts/train-voice.sh <角色>    # v2ProPlus，SoVITS 8 epoch + GPT 15 epoch，約數分鐘
```

權重會放在 `characters/<角色>/voice/models/`，並寫進 `character.json`；app 切到該角色時會自動載入。`voice_ref.wav` 與 `voice/` 都已列入 `.gitignore`。

## 3D 角色模型（XPS → VRM）

`characters/chloe/model.vrm` 由遊戲擷取的 XPS 檔轉出（僅限作者個人使用，已排除在 git 之外，repo 不提供；你可以用自己的 VRM 取代）：

```bash
services/avatar/convert-xps.sh chloe    # 需要 Blender（預設 ~/.local/opt/blender/blender）
```

- `xps_to_glb.py`（Blender 無頭執行）：匯入骨架與網格、A-pose 轉 T-pose、用遊戲原本的臉部骨頭擺出嘴型／眨眼／情緒並烘成 blendshape；表情強度在檔案最上方的 `EXPRESSIONS` 表調整
- `glb_to_vrm.mjs`：加上 VRM 1.0 的 humanoid 骨架對應、表情綁定與眼球 look-at
- 太陽穴 LED 使用模型本身的網格，依狀態變色：藍＝待命、黃＝處理中、紅＝需要注意

## 自訂角色

複製 `characters/chloe` 的 `character.json` 和 `persona.md` 到 `characters/<名字>/`，修改：

- `character.json`：名字、模型、動作檔、語音與喚醒詞設定、`lines`（覆寫預設的罐頭台詞，key 例如 `ack`、`permission`、`tool:Bash`）
- `persona.md`：個性描述，會放進旁白與對話的 system prompt
- 動作檔用 VRMA；`idle` 會循環播放，其餘（`greeting`、`peaceSign`、`modelPose`）由旁白觸發

## 素材授權

- `characters/_shared/animations/*.vrma` 與 `stage/` 內部分程式：[semperai/amica](https://github.com/semperai/amica)（MIT）
