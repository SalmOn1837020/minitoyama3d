# minitoyama3d

富山県の公共交通を 3D 地図に表示するアプリです。

## ローカルでの起動

Node.js 24 で次のコマンドを実行します。

```sh
npm ci
cp -n .env.example .env.local
```

Mapbox アカウントでブラウザー用の公開トークン（`pk.` で始まる値）を作成し、`.env.local` の `VITE_MAPBOX_ACCESS_TOKEN` に設定してから `npm run dev` を実行します。URL 制限を使う場合は、開発用トークンに `http://localhost:5173`、本番用トークンに配信先の URL を許可してください。[Mapbox のトークン管理](https://docs.mapbox.com/accounts/guides/tokens/)

## ビルドと検証

`npm test` でテストを、`npm run build` で型チェックと本番ビルドを実行します。公開トークンが未設定でも両方を実行でき、アプリを開くと設定案内を表示します。

Cloudflare に配信するときは、フロントエンドの**ビルド環境**に `VITE_MAPBOX_ACCESS_TOKEN` を設定します。値は生成した JavaScript に含まれるため、設定変更後は再ビルドして配信します。地図の利用は Mapbox アカウントの地図読み込み回数に計上されます。[Vite の環境変数](https://vite.dev/guide/env-and-mode)・[Mapbox GL JS の料金](https://docs.mapbox.com/mapbox-gl-js/guides/pricing/)
