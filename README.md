# トロッコアドベンチャー

2択クイズ（全5問・1問15秒）。正解でトロッコ前進、不正解・時間切れで奈落へ。4問目は正解でもフェイント演出。

- `npm install && npm run dev` → http://127.0.0.1:5173/ （使用中なら次のポート）
- `npm run build`
- 問題の追加: `src/data/questions.json`（形式は `src/data/README.md`）
- 操作: PC は ←/→ キーまたはクリック、スマホはタップ

## クレジット

- BGM: 魔王魂（`public/maou_bgm_fantasy12.mp3`）
- 効果音:
  - `public/correct.mp3` / `public/incorrect.mp3` … five-bomber-game の `public/audio/` から流用(元の配布元は未確認)
  - `public/falling-whistle.mp3` … `Motion-Falling_Whistle01-mp3.zip` 内の `Motion-Falling_Whistle01-5(Fast-Short).mp3`(配布元の記載が手元に無いため要確認。ファイル名の形式から効果音ラボ素材の可能性)
  - `public/splash.mp3` … `水バッシャ.mp3`(配布元の記載が手元に無いため要確認)

## 演出メモ

- 問題の提示: 看板が鎖で降りて揺れて止まる → 問題文を1文字ずつ表示(長文は速くなり最大約1.6秒) → 左右カードが順にスライド+バウンドで入る。**制限時間(15秒)はこの提示が終わってから開始**します。
- 正解時は正解カードが光ってから、カードと看板が流れるように退場して次の問題へ。一時停止中は演出も止まります。`prefers-reduced-motion` では提示演出を省略します。
- 不正解は奈落(レールが空中で途切れる)→ 落下 → 溶岩、4問目の正解はフェイント(同じ崖を橋渡り)。背景は Three.js(WebGL非対応時は CSS 背景)。
- クリア: 最後の正解後に洞窟の奥の財宝部屋(金貨・金塊・宝箱)へ到着し、巨大な「CLEARED」を表示(効果音は correct.mp3 を流用)。
