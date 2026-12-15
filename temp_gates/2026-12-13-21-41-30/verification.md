# Gate: ビルドとテスト

## 目的

週次の GTFS 更新で運行計算と配信用ビルドを検証できる状態を保つ。

## 判定条件

- [x] 依存の変更は既存の npm 運用に合わせ、`package-lock.json` から `npm ci` で再現できる。
- [x] Mapbox トークンを設定していない環境で `npm test` と型チェックを含む `npm run build` が成功する。

## 不合格条件

運行計算のテストやデータ更新に Mapbox の認証が必要になる。

## 判定

YES

`maplibre-gl` を `package.json` / `package-lock.json` に追加し、`VITE_MAPBOX_ACCESS_TOKEN` 未設定環境で `npm test`（全74件成功）および `npm run build`（`tsc --noEmit` と Cloudflare Worker / Client 本番ビルド）が正常に完了することを確認した。
