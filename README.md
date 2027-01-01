# 動画ちぢめ

動画をDiscordの10MB以下に縮小するWebアプリです。変換はすべてブラウザー内で行い、動画はどこにも送信しません。

- 上限サイズ：10MB / 50MB / 500MB / 自由に指定
- 優先することを選択：バランス / スマホ向け / 画質 / 大きさ / なめらかさ
- 長さに合わせて解像度とフレームレートを自動で選択（手動でも指定可）
- 画面の切り抜き（自由・16:9・9:16・1:1・4:3）
- 使う時間の切り出し、音声の削除
- 上限を超えたら、収まるまで自動で再調整

最新のChrome、Edge、Safariを推奨します。

## 手元で動かす

ビルドは不要です。

```bash
python3 -m http.server 8000
```

http://localhost:8000 を開きます（ファイルを直接開いても動きません）。

## ファイル

- `index.html` / `style.css` / `app.js`：画面と変換処理
- `crop.js`：切り抜き枠の操作
- `plan.js`：ビットレートと解像度の計算
- `vendor/`：[Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.8 と `@mediabunny/aac-encoder` 1.66.8（ライセンスは同フォルダー内）
- `fonts/`：見出し用の[Dela Gothic One](https://github.com/syakuzen/DelaGothic)（OFL、使う文字だけを抜き出したもの）
