# CyberLife Assistant (AI Avatar)

Claude Code 的圖形前端：左邊是 3D VRM 角色，右邊是工作紀錄。角色不念全文，只在關鍵時刻用自己的個性講一句摘要。介面走底特律變人風格的淺色 HUD。

> 個人專案，非官方、與 Quantic Dream／Sony／Anthropic 無關。「Detroit: Become Human」、CyberLife、Chloe、Connor 等名稱與設定屬其權利人；本 repo 只有程式與自寫的角色文字，**不含任何遊戲素材**。

## 先看這裡：clone 之後你需要自己補的東西

為了避免著作權問題，下面這些**沒有放進 repo**，第一次跑會缺，請自己準備（缺了 app 仍能開，只是對應功能沒有）：

| 缺什麼 | 影響 | 怎麼補 |
|---|---|---|
| **3D 模型** `characters/<角色>/model.vrm` | 舞台上沒有角色，顯示 `MODEL LOAD FAILED` | 放你自己有權使用的 VRM 1.0（例如 VRoid Studio 做的）。檔名在 `character.json` 的 `model` |
| **聲音** `characters/<角色>/voice_ref.wav` + 逐字稿 | 沒有 TTS，角色只動嘴＋字幕 | 錄一段自己的 3–10 秒乾淨人聲，逐字稿填進 `character.json` 的 `voice.promptText`；再 `npm run tts:install`、`npm run tts`（GPT-SoVITS，需要 NVIDIA GPU） |
| **語音輸入（可選）** | 沒有麥克風輸入／喚醒詞 | `npm run stt`（faster-whisper） |
| **背景場景** `assets/scenes/` | 沒有 3D 場景背景，用純色 | `services/scenes/fetch-scenes.sh`（Poly Haven CC0 + NASA）；3D 掃描 `services/scenes/fetch-splats.sh`，請遵守各來源授權 |
| **音樂** `~/AI_Avatar/Music/` | 音樂列是空的 | 放自己的音樂，或 `services/music/fetch-placeholder.sh`（Incompetech，CC-BY，需標示） |
| **介面音效、CyberLife 標誌** | 用內建合成音效、沒有遊戲標誌 | 這些是遊戲素材，repo 不提供。自己有的話放 `characters/_shared/sfx/`、`characters/_shared/brand/`（已 gitignore）；`services/sfx`、`services/brand` 的腳本是作者個人用的，用不用自己決定、自負授權責任 |

你可能還要**改**：

- **角色與人設**：`characters/chloe/`、`characters/connor/` 是依遊戲角色寫的人設（只有文字）。要散佈你自己的版本，建議複製成新角色並改名、改 `persona.md`（見下方「自訂角色」）
- **App 名稱與圖示**：`apps/desktop/src/shared/app.ts`、`apps/desktop/electron-builder.yml`、`apps/desktop/build/icons/`、`resources/icon.png`（目前是簡單的自繪三角形圖示）
- **你自己的設定**：存在 `~/.config/ai-avatar/`、`~/AI_Avatar/`（不在 repo 內）；每個人的記憶、對話、設定都是各自的
- **Claude 登入**：沿用本機已登入的 `claude`（Claude Code），沒有的話先安裝並登入
- `AGENTS.md` 與 `.agents/skills/`（`.claude/skills` 是指向它的連結）是作者給 AI coding agent（Claude Code、Antigravity）用的開發筆記，可以直接刪掉或改成你的

需要：Node.js、已登入的 Claude Code；語音功能另需 Python 與 NVIDIA GPU。

快速開始：

```bash
npm --prefix apps/desktop install
npm run dev
```

## 架構

```
apps/desktop/            Electron + React + three.js
  src/main/claude/       Agent SDK session（串流、權限回呼、中斷）
  src/main/narrator/     旁白：什麼時候講話、用 Haiku 摘要成一句話
  src/main/tts/          GPT-SoVITS api_v2 client
  src/renderer/src/stage VRM 舞台（表情、嘴型、LED、視線），部分移植自 Amica（MIT）
  src/renderer/src/hud   OBJECTIVE、提示、context 量表、權限轉盤、紀錄面板
characters/<name>/       character.json、persona.md、model.vrm、animations/、voice_ref.wav
services/tts/            GPT-SoVITS 安裝／啟動腳本
```

- Claude Code 透過 `@anthropic-ai/claude-agent-sdk` 執行，沿用本機 `claude` 的登入，也會讀 `~/.claude` 與專案的設定（AGENTS.md／CLAUDE.md、權限規則等）
- 預設角色 Chloe：語音說英文、字幕顯示繁體中文（設定頁可改）
- TTS 沒開時只顯示字幕，角色照樣會動嘴

## 使用

環境變數：

| 變數 | 用途 |
|---|---|
| `AVATAR_CWD` | 啟動時的專案資料夾（預設是家目錄；也可以在右上角切換） |
| `AVATAR_CHARACTER` | 覆寫要載入的角色（平常在設定頁切換） |
| `AVATAR_CHARACTERS_DIR` | 角色資料夾放在別處時使用 |

版面：

- 舞台左上：Sessions（`Ctrl+O`）、專案路徑、Git（`Ctrl+G`）、Extensions（`Ctrl+E`）、Settings（`Ctrl+,`）
- 舞台右上：目前任務（Objective）與提示
- 舞台下方：狀態燈、Context／5 小時／本週用量條（hover 看重置時間）
- 右側：權限模式（Ask／Accept Edits／Plan）、模型、effort、工作紀錄、輸入列
- 鏡頭：拖曳旋轉、滾輪縮放、右鍵平移、雙擊回到預設取景

操作：

- Enter 送出，Shift+Enter 換行，Esc 中斷
- 語音輸入：輸入框的麥克風鈕或 `Ctrl+M` 開始／結束錄音；辨識後由小模型去贅字、加標點，填入輸入框（設定頁可改成直接送出）。需先 `npm run stt`
- Git 面板：看 branch／upstream／領先落後、變更檔（勾選 stage）、最近 commit；「Generate message」讓 AI 依變更與 repo 風格寫訊息，「Commit & Push」一鍵完成
- Extensions 面板：MCP 伺服器狀態與工具、啟用／停用、重新連線、新增（stdio／HTTP／SSE）與移除；Skills 啟用／停用、新增；Plugins 啟用／停用
- 斜線指令：輸入框打 `/` 或按左邊的 `/` 鈕叫出清單（↑↓ 選、Enter 執行、Tab 補全）；星號釘選的指令會變成輸入框上方的一鍵按鈕
- 附件：`+` 鈕、拖放檔案、或貼上圖片。圖片與 PDF 直接送給 Claude，其他檔案以路徑附上讓 Claude 自己讀
- Session bar：切換模型與 effort（即時生效、會記住）；`SESSIONS`（`Ctrl+O`）依資料夾列出所有對話，可開啟舊對話接著聊、開新對話、重新命名、刪除
- 權限轉盤：方向鍵選擇、Enter 確認、Esc 拒絕
  - ↑ 允許這一次
  - → 本次對話都允許（Claude 有提供規則時才會出現）
  - ← 先說明原因（拒絕並請 Claude 解釋後再問）
  - ↓ 拒絕
- 權限模式：逐步確認／自動接受編輯／只做規劃

## 設定頁

右上角 `SETTINGS` 或 `Ctrl+,`。App 偏好存在 `~/.config/ai-avatar/settings.json`，角色相關的存回角色資料夾。

- **Character**：切換角色、名字、個性（persona.md）、參考音與逐字稿、擷取出的候選參考音、罐頭台詞（語音＋字幕）
- **Voice**：說話語言、字幕語言、只顯示翻譯／翻譯＋原文、語速、音量、GPT-SoVITS 位址、試聽
- **Narrator**：開關、模型、長度上限、哪些時機說話、旁白 prompt 模板（可還原預設）
- **Claude Code**：模型、預設權限模式、預設專案資料夾、附加 system prompt（按「開始新對話」生效）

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

權重會放在 `characters/<角色>/voice/models/`，並寫進 `character.json`；app 切到該角色時會自動載入。

擷取流程：UVR5 去背景音 → 切片 → Whisper 辨識 → speaker embedding 只留主要說話者 → 挑出前 5 段候選參考音（第 1 段自動套用，其餘可在設定頁切換）。完整資料集留在 `characters/<角色>/voice/dataset/`，之後可拿來微調。`voice_ref.wav` 與 `voice/` 都已列入 `.gitignore`。

## Chloe 模型（XPS → VRM）

`characters/chloe/model.vrm` 由遊戲擷取的 XPS 檔轉出（僅限作者個人使用，已排除在 git 之外，repo 不提供；你可以用自己的 VRM 取代）：

```bash
services/avatar/convert-xps.sh chloe    # 需要 Blender（預設 ~/.local/opt/blender/blender）
```

- `xps_to_glb.py`（Blender 無頭執行）：匯入骨架與網格、A-pose 轉 T-pose、用遊戲原本的臉部骨頭擺出嘴型／眨眼／情緒並烘成 blendshape；表情強度在檔案最上方的 `EXPRESSIONS` 表調整
- `glb_to_vrm.mjs`：加上 VRM 1.0 的 humanoid 骨架對應、表情綁定與眼球 look-at
- 太陽穴 LED 使用模型本身的網格，依狀態變色：藍＝待命、黃＝處理中、紅＝需要注意

## 自訂角色

複製 `characters/chloe` 的 `character.json` 和 `persona.md` 到 `characters/<名字>/`，修改：

- `character.json`：名字、模型、動作檔、語音設定、`lines`（覆寫預設的罐頭台詞，key 例如 `ack`、`permission`、`tool:Bash`）
- `persona.md`：個性描述，會放進旁白模型的 system prompt
- 動作檔用 VRMA；`idle` 會循環播放，其餘（`greeting`、`peaceSign`、`modelPose`）由旁白觸發

## 素材授權

- `characters/_shared/animations/*.vrma` 與 `stage/` 內部分程式：[semperai/amica](https://github.com/semperai/amica)（MIT）
