# Local Kanban

「付箋を3つの箱に投げるだけ」をコンセプトにした、個人用のKanbanボードです。

`ToDo`、`Doing`、`Done` の3列でカードを管理します。カードデータは利用中のブラウザ内だけに保存され、サーバーへ送信されません。

## 公開版

https://oshinko.github.io/local-kanban/

## 使い方

リポジトリをダウンロードし、`index.html` をブラウザで直接開きます。インストールやビルドは不要です。

カードは同じファイルを同じブラウザで開いたときに復元されます。ファイルの保存場所や名前を変えると、ブラウザによっては別の保存領域として扱われることがあります。大切なカードは、画面上部の「エクスポート」から定期的にJSONファイルへ書き出し、バックアップとして保管してください。

エクスポートしたJSONファイルは「インポート」から現在のボードへ追加できます。

## ドキュメント

- [SPEC.md](./SPEC.md): 機能、画面動作、データ形式の正式な仕様
- [AGENTS.md](./AGENTS.md): 開発時の作業規約と確認手順

## 開発

アプリは `index.html`、`styles.css`、`app.js` で完結しています。npm、外部ライブラリ、ビルド処理は使用しません。

Node.jsが利用できる場合は、JavaScriptの構文を確認できます。

```powershell
node --check .\app.js
```

## GitHub Pages

`main` ブランチ上のアプリ本体またはworkflowが変更されると、`.github/workflows/deploy-pages.yml` がGitHub Pagesへ公開します。ドキュメントだけの変更では実行されず、必要な場合は手動実行できます。

初回のみ、GitHubリポジトリの `Settings` → `Pages` → `Build and deployment` → `Source` で `GitHub Actions` を選択してください。

GitHub Pagesで利用する場合も、カードデータはそのブラウザ内だけに保存されます。
