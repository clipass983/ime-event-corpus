# ime-event-corpus

> **アーカイブ済み（2026-12-21）。** このプロジェクトは終了し、保守も
> 貢献受付も行っていません。2026-12-21までに記録したトレース18件は
> 参考としてそのまま残しています。

[English](README.md)

CJK入力の実機IMEイベント列コーパス、CI用リプレイfixture、そしてその
参考実装のEnterガードです。現在は実機記録が2件（Chrome 159／Windows 11／Microsoft IMEと、Safari／iOS 18.7／iPhone）、VM自動記録が11件（Linux Chrome/Firefox×fcitx5 mozc/hangul/pinyin、Windows Chrome/Edge×Microsoft IME日韓、macOS Chrome/Kotoeri）、Androidエミュレータ1件（Gboard）、iOSシミュレータ1件（Safari）、合成例が3件です。自動記録の詳細は [docs/automation.md](docs/automation.md)。トレースは出所ごとに `traces/device/`（実機・投稿先）、`traces/vm/`・`traces/emulator/`・`traces/simulator/`（仮想環境で本物のIMEを通した自動記録）、`traces/synthetic/`（手書き例）に分けて保存します。他の実機環境はすべて募集中です。

## なぜ

変換確定のEnterでチャットが送信されてはいけません。ルールは誰でも
知っていますが、テストできません。`keydown`、`compositionstart/update/end`、
`beforeinput`、`input` の順序と `isComposing`、旧来の `keyCode 229` は
OS、ブラウザ、IME、モバイルキーボードで違い、バージョンでも変わります。
自動テストの `fill()` は変換経路を通りません。

AIは一般論を説明できます。特定の実機が実際に何を送ったかは分かりません。
その証拠がこのコーパスです。

## 中身

- `traces/` — 出所別（device/vm/emulator/simulator/synthetic）の
  イベント列JSON。本命は実機トレースです。
- `capture/index.html` — キャプチャページ。固定課題を実IMEで入力すると
  トレースJSONをダウンロードできます。アップロードは一切ありません。
- `src/index.js` — 依存ゼロのEnterガード。
- `src/replay.js` — トレースの検証とCI用リプレイ。

## ガードの使い方

```js
import { attachEnterHandler } from "ime-event-corpus";

const detach = attachEnterHandler(textarea, () => sendMessage());
```

確定と送信の判定は推測です。50ミリ秒の待ち時間や候補選択の判定で誤送信や
送信漏れが起こり得ます。キーイベントがない場合は判定できません。

## トレースの貢献（主な貢献）

1. `capture/index.html` を開く（または `npm run capture`）。
2. 言語（ja）、OS、ブラウザ、IMEとバージョンを記入し、課題を選ぶ。
3. Startを押し、固定の課題文だけを入力し、Stopを押す。
4. 途中の文字列、キー、端末情報に個人情報がないか確認し、「Submit via GitHub」を押す。JSONがコピーされ、ファイル名 `traces/device/<id>.json` 入力済みのGitHub画面が開くので、1回貼り付けてプルリクエストを出す（ダウンロード不要）。

PRに候補の選び方と各Enterの意図を書いてください。日本語で大丈夫です。個人情報は入力しないでください。

## 正直な限界

- コーパスは小さいところから始まります。価値は環境が増えるほど上がります。
- syntheticトレースは例であり証拠ではありません。明記しています。
- ガードは参照実装です。フレームワーク側で正しく処理できているなら、
  トレースでそれを証明してください。

## ライセンス

MIT
