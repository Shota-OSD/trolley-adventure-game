# トロッコアドベンチャー

2択クイズ（全5問・1問15秒）。正解でトロッコ前進、不正解・時間切れで奈落へ。4問目は正解でもフェイント演出。

- `npm install && npm run dev` → http://127.0.0.1:5173/ （使用中なら次のポート）
- `npm run build`(公開用。base は `/trolley-adventure-game/`)
- 公開URL: https://shota-osd.github.io/trolley-adventure-game/ (main への push で GitHub Actions が GitHub Pages にデプロイ)
- 問題の追加: `src/data/questions.json`（形式は `src/data/README.md`）
- 操作: PC は ←/→ キーまたはクリック、スマホはタップ

## クレジット

- BGM: 魔王魂（`public/maou_bgm_fantasy12.mp3`）
- 効果音:
  - `public/correct.mp3` / `public/incorrect.mp3` … five-bomber-game の `public/audio/` から流用(元の配布元は未確認)
  - `public/falling-whistle.mp3` … `Motion-Falling_Whistle01-mp3.zip` 内の `Motion-Falling_Whistle01-5(Fast-Short).mp3`(配布元の記載が手元に無いため要確認。ファイル名の形式から効果音ラボ素材の可能性)
  - `public/game-over.m4a` … five-bomber-game の `public/audio/game-over.m4a`(47秒)の最後の8秒を切り出して流用(GAME OVER 表示時に音量0.5で再生)
  - `public/splash.mp3` … `水バッシャ.mp3`(配布元の記載が手元に無いため要確認)

## 演出メモ

- 問題の提示: 看板が鎖で降りて揺れて止まる → 問題文を1文字ずつ表示(長文は速くなり最大約1.6秒) → 左右カードが順にスライド+バウンドで入る。**制限時間(15秒)はこの提示が終わってから開始**します。
- 正解時は正解カードが光ってから、カードと看板が流れるように退場して次の問題へ。一時停止中は演出も止まります。`prefers-reduced-motion` では提示演出を省略します。
- 不正解は奈落(レールが空中で途切れる)→ 落下 → 溶岩、4問目の正解はフェイント(同じ崖を橋渡り)。背景は Three.js(WebGL非対応時は CSS 背景)。
- クリア: 最後の正解後に洞窟の奥の財宝部屋(金貨・金塊・宝箱)へ到着し、巨大な「CLEARED」を表示(効果音は correct.mp3 を流用)。

## 結果の演出(ネタバレ防止)

選択後の溜めが終わったら、正誤に関係なく全問が「崖の予兆(レールが途切れる・先が暗くなる、長さは毎回ランダム)」に入ります。結果は演出の最後まで画面・音・カード色に出しません。

- 不正解 / 時間切れ: そのまま崖を越えて落下 → 溶岩に突入。突入の瞬間に着水音 → 不正解の表示 + `incorrect.mp3` → GAME OVER。
- 正解(約25%): 落下の途中、溶岩の手前で下から線路がせり上がって助かる。助かった瞬間に正解の表示 + `correct.mp3`。
- 正解(残り): 崖の手前で橋が組み上がって渡り切る。橋が現れた瞬間に正解の表示 + `correct.mp3`。
- WebGL 非対応時は「助かる」は発動せず、橋(時間で結果確定)になります。
- 確認用: URL に `?rescue=1` を付けると、正解のたびに必ず「助かる」が発動します(例: `http://127.0.0.1:5173/?rescue=1`)。`?rescue=0` で「助かる」を無効化(橋のみ)できます。
- カウントダウン音: 残り10秒以下で秒が変わるたびに WebAudio のビープ(10〜6秒は 784Hz・gain 0.55、5秒以下は 1175Hz・gain 0.75。`src/main.tsx` の `BEEP_GAIN_NORMAL` / `BEEP_GAIN_URGENT` で調整)。ファイブボンバーから移植。音源ファイルは不要。

※ 番組のスクリーンショットなどの参照画像(`reference/`)は著作物のため、リポジトリには含めていません(`.gitignore`)。落下音・着水音・正解/不正解音の配布元は要確認です。

## BGM・音量の調整値(`src/main.tsx`)

- `BGM_VOLUME = 0.4` / `BGM_FADE_MS = 500`: GAME OVER の表示時と CLEARED の表示時にBGMを0.5秒でフェードアウトして止める(落下中は維持)。リトライ/タイトルからの開始では最初から再生し直す。
- `GAMEOVER_VOLUME = 1.0` / `GAMEOVER_GAIN = 1.8`: ゲームオーバー音は要素音量1.0 + WebAudio の GainNode 1.8倍(DynamicsCompressor でクリップ防止)。CLEARED の正解音(`correct.mp3`)は音量1.0。
