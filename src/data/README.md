# 問題データ

`questions.json` に追加するだけで出題対象になります（出題は `question-sets.json` のセットごとに固定。選択肢の左右だけシャッフル）。

```json
{ "id": 23, "genre": "general", "question": "問題文?",
  "choices": [ { "label": "正解の選択肢", "emoji": "🗻", "image": "images/foo.png" }, { "label": "もう一方" } ],
  "answer": 0 }
```

- `choices` は必ず2つ。`answer` は正解の添字(0/1)。表示時に左右はシャッフルされます。
- `emoji` はカード中央の絵文字、`image` は `public/` 配下の相対パス(任意。指定すると絵文字より優先)。
- `big` は数字などを大きく表示したいとき(任意。`emoji` より優先、`image` よりは後)。
