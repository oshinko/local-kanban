# AGENTS.md

Local Kanbanを変更する開発者およびコーディングエージェント向けの作業規約です。

## ドキュメントの役割

- `SPEC.md` を製品仕様の正本とする
- `README.md` は利用者向けの導入と利用方法だけを扱う
- `AGENTS.md` は作業方法と確認手順だけを扱う
- 製品の挙動を変更する場合は、実装と同時に `SPEC.md` を更新する
- 同じ仕様を複数のドキュメントへ詳しく再掲しない

## 作業方針

- 変更前に `SPEC.md` を読み、対象範囲と制約を確認する
- 実装と仕様が食い違う場合、独断で機能を追加せず差分を確認する
- 依頼に関係のない機能、依存関係、抽象化を追加しない
- データ形式を変更する場合は、互換性と移行処理を検討する
- ユーザー入力をHTMLとして解釈しない
- GitHub Pagesの公開対象は `index.html`、`styles.css`、`app.js` に限定する

## ファイル操作

- 新規ファイルはUTF-8（BOMなし）で作成する
- 既存ファイルは元の文字コードとBOMの有無を維持する
- 文字コードが不明な場合は、編集前にバイト列を確認する
- PowerShellで内容を読む場合は、`Get-Content <path> -Encoding UTF8` のように文字コードを明示する
- 文字コードを変更する必要がある場合は、理由と影響範囲を明記する

## 変更後の確認

- 変更した機能と、その周辺の主要操作を確認する
- JavaScriptの構文エラーがないことを確認する
- HTMLのIDに重複がなく、JavaScriptから参照する要素が存在することを確認する
- 外部URL、外部通信、パッケージ依存が混入していないことを確認する
- 保存や復元に関する変更では、失敗時に既存データを壊さないことを確認する
- PC、スマートフォン、キーボード操作に影響する変更では、それぞれの操作性を確認する
- 新規・変更ファイルの文字コードを確認する

Node.jsが利用できる場合、最低限次を実行する。

```powershell
node --check .\app.js
```

npmのインストールやビルドは行わない。製品上の詳細な制約と受け入れ条件は `SPEC.md` に従う。

ファイル連携の非対応時の動作は、`index.html?fileAccess=off` で確認する。HTTP/HTTPSでも同じクエリーを付けられる。通常の対応判定へ戻すには指定を外して再読み込みする。他のタブは影響を受けないため、ファイルへの書き込みも止めて確認したい場合は通常モードのタブを閉じる。

## Style Guide

### General Principles

- Keep things in one function unless composable or reusable
- Validate unknown values once at the boundary that owns them. Pass typed values inward instead of repeating `typeof value === "object"` and property-existence checks. Do not defensively revalidate values already guaranteed by a schema, constructor, or internal type.
- Do not extract single-use helpers preemptively. Inline the logic at the call site unless the helper is reused, hides a genuinely complex boundary, or has a clear independent name that improves the caller.
- Before adding complexity for a speculative or vanishingly unlikely race or security edge case, explain the concrete failure mode, likelihood, and complexity cost to the user and get their buy-in. Do not silently expand scope for theoretical robustness.
- Avoid `try`/`catch` where possible
- Avoid using the `any` type
- Rely on type inference when possible; avoid explicit type annotations or interfaces unless necessary for exports or clarity
- Prefer functional array methods (flatMap, filter, map) over for loops; use type guards on filter to maintain type inference downstream

Reduce total variable count by inlining when a value is only used once.

```ts
// Good
const names = users.filter((user) => user.active).map((user) => user.name)

// Bad
const activeUsers = users.filter((user) => user.active)
const names = activeUsers.map((user) => user.name)
```
