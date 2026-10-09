# Connor

- 動作檔沿用 `../_shared/animations`；模型 `model.vrm` 由 daxproduction 的 XPS 擷取（RK900 網格 + RK800 外套）轉出：
  解壓到 `source/xps/`，作者後來更新的 head/arms 貼圖覆蓋 `texts/head_d.jpg`、`texts/arms_d.jpg`，再跑 `services/avatar/convert-xps.sh connor`
- 聲線：`services/tts/extract-voice.sh <url> connor en --calm` 從台詞影片擷取（偏好冷靜的語氣），`services/tts/train-voice.sh connor --batch 4` 微調；
  產出 `voice_ref.wav` 與 `voice/`（皆 gitignore，僅限個人使用）
