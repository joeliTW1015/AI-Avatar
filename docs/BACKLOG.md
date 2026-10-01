# 後續可以做的事

討論過、但還沒實作的點子。難度：**S** 半天內、**M** 1–3 天、**L** 一週以上。
完成的項目請從這裡移除（git 紀錄會保留歷史）。

## 對嘴與表情

- **NVIDIA Audio2Face-3D（L）**：開源模型，從聲音直接產生 52 個 ARKit 表情權重。要替 Chloe 做 52 個表情，並在本機多跑一個 GPU 服務（要確認 VRAM 夠不夠）。

## 渲染

- **下排牙齒偏棕（S）**：張嘴時下排牙齒和牙齦看起來又暗又黃，原作貼圖就是這樣；可以在 `glb_to_vrm.mjs` 調整 `mouth` 材質，或另外調亮下排牙齒的貼圖。
- **虹膜視差（M）**：Chloe 的 `eyes_d` 是極座標展開（上面眼白、中間虹膜、下面瞳孔），簡單的 UV 偏移做不出深度感，需要依眼球的 UV 投影另外寫 shader。
- **手臂和身體交界的接縫（S–M）**：上臂中段有一條淡淡的接縫（`arms` 和 `body` 兩個網格），可以在 Blender 轉換時合併法線，或把交界處的顏色做淡化。
- **膚色不均、偏紅（S）**：臉頰和鼻翼偏紅，和原作的瓷白膚色有差距，可以調整貼圖的色階或局部降低飽和度。
- **簡潔模式也套用後製（S）**：陰影、GTAO、bloom 目前只在主選單模式啟用。

## 動作

- **動捕動作（M，需要使用者下載素材）**：Mixamo（需要 Adobe 帳號）或 Bandai Namco Research Motion Dataset，轉成 VRMA，取代通用的待機動畫。
- **馬尾物理（S）**：在 `glb_to_vrm.mjs` 加 `VRMC_springBone`，指定頭髮骨頭鏈和頭部碰撞球。
- **手部 IK（M）**：讓手能精準放到指定位置，例如托下巴、比手勢。

## 語音與對話

- **全域語音快捷鍵（S–M）**：COSMIC 目前沒有 GlobalShortcuts portal，對話模式只能在 app／桌寵有焦點時開關。之後可改用 COSMIC 自訂快捷鍵跑一個透過本機 socket 通知 app 的小腳本，或等 portal 支援後用 Electron 的 `globalShortcut`。
- **喚醒詞（L）**：喊「Chloe」就開始聆聽。
- **中文語音（S–M）**：目前的聲音模型是英文訓練的，中文口音和音質要實測，可能需要另外微調。

## Claude Code 工作流

- **用量歷史回填（S）**：從 `~/.claude/projects/*.jsonl` 的 transcript 回填舊的用量紀錄（目前只記錄功能上線之後的）。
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
