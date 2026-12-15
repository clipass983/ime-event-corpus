# ime-event-corpus

CJK入力の実機IMEイベント列コーパス、CI用リプレイfixture、そしてその
トレースで挙動を固定した小さいEnterガードです。

## なぜ

変換確定のEnterでチャットが送信されてはいけません。ルールは誰でも
知っていますが、テストできません。`keydown`、`compositionstart/update/end`、
`beforeinput`、`input` の順序と `isComposing`、旧来の `keyCode 229` は
OS、ブラウザ、IME、モバイルキーボードで違い、バージョンでも変わります。
自動テストの `fill()` は変換経路を通りません。

AIは一般論を説明できます。特定の実機が実際に何を送ったかは分かりません。
その証拠がこのコーパスです。

## 中身

- `traces/` — 環境と課題ごとのイベント列JSON。`synthetic-*` は手書きの
  例で、明記しています。本命は実機トレースです。
- `capture/index.html` — キャプチャページ。固定課題を実IMEで入力すると
  トレースJSONをダウンロードできます。アップロードは一切ありません。
- `src/index.js` — 依存ゼロのEnterガード。
- `src/replay.js` — トレースの検証とCI用リプレイ。

## ガードの使い方

```js
import { attachEnterHandler } from "ime-event-corpus";

const detach = attachEnterHandler(textarea, () => sendMessage());
```

変換確定のEnterでは送信されません。候補選択直後の本当のEnterは即送信
されます。Shift+Enterは改行です。

## トレースの貢献（主な貢献）

1. `capture/index.html` を開く（または `npm run capture`）。
2. OS、ブラウザ、IMEを記入し、課題を選ぶ。
3. Startを押し、固定の課題文だけを入力し、Stopを押す。
4. JSONをダウンロードして `traces/` に置き、プルリクエストを出す。

1環境が1プルリクエストです。個人情報は入力しないでください。

## 正直な限界

- コーパスは小さいところから始まります。価値は環境が増えるほど上がります。
- syntheticトレースは例であり証拠ではありません。明記しています。
- ガードは参照実装です。フレームワーク側で正しく処理できているなら、
  トレースでそれを証明してください。

## ライセンス

MIT
