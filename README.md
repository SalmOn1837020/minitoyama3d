# minitoyama3d

富山県の公共交通を 3D（Mapbox）および 2D（OpenFreeMap）地図に表示するアプリです。

## ローカルでの起動

Node.js 24 で次のコマンドを実行します。

```sh
npm ci
cp -n .env.example .env.local
```

3D 地図を使う場合は、Mapbox アカウントでブラウザー用の公開トークン（`pk.` で始まる値）を作成し、`.env.local` の `VITE_MAPBOX_ACCESS_TOKEN` に設定してから `npm run dev` を実行します。公開トークンが未設定でも、トークン不要の 2D 地図（OpenFreeMap + MapLibre GL JS）でそのまま起動できます。URL 制限を使う場合は、開発用トークンに `http://localhost:5173`、本番用トークンに配信先の URL を許可してください。[Mapbox のトークン管理](https://docs.mapbox.com/accounts/guides/tokens/)・[OpenFreeMap](https://openfreemap.org/)

## 路線の位置と更新

鉄道・市内電車・万葉線は OpenStreetMap の軌道を停車順にたどります。鉄道の駅位置は路線別の停車ノードと国土数値情報の駅データを使います。バスは各便の公式 GTFS 経路を使い、道路・進行方向を確認できた区間には `data/bus/road-segments.json` の道路頂点を補います。[OpenStreetMap contributors（ODbL）](https://www.openstreetmap.org/copyright)・[国土交通省 国土数値情報「鉄道データ」2025年版](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html)

広域では並走する鉄道・市内電車の表示間隔を広げ、分岐で徐々に実際の線路へ戻します。ズーム17以上では実座標を表示します。[Mini Tokyo 3D の路線生成](https://github.com/nagix/mini-tokyo-3d/blob/master/src/loader/features.js)・[ラインのオフセットに関するスライド](https://speakerdeck.com/nagix/gong-gong-jiao-tong-detatoapurizhi-zuo-mini-tokyo-3d-nochu-qi-zhi-zuo-guo-cheng-wozhen-rifan-ru?slide=20)

黒崎から最勝寺に向かう便と、市民病院から黒部駅前に向かう便は、実車の位置記録と乗り場資料を照合しました。対象の進行方向・元の経路点・乗り場座標・出典は `data/bus/boarding-approaches.json` にあります。週次更新で対象区間の経路点が変わった場合は事業者の新しい経路を使います。[とやまロケーションシステム](https://buscatch.jp/rt3/unko_map.php?id=chitetsu&all=1)・[黒部市の公共交通オープンデータ](https://www.city.kurobe.toyama.jp/category/page.aspx?servno=10951)

`npm run data:update` は GTFS を取得し、保存済みの軌道・道路データから配信用データを再生成します。`data/rail/` の軌道自体を更新する場合は、`node scripts/fetch-rail-osm.mjs --refresh` と `node scripts/fetch-tram-tracks.mjs` を実行してから `npm run data:build` を実行してください。鉄道の取込には `unzip` を使います。

## ビルドと検証

`npm test` でテストを、`npm run build` で型チェックと本番ビルドを実行します。公開トークンが未設定でも両方を実行でき、アプリを開くと OpenFreeMap による 2D 地図で動作します。

Cloudflare に配信するときは、フロントエンドの**ビルド環境**に `VITE_MAPBOX_ACCESS_TOKEN` を設定します。値は生成した JavaScript に含まれるため、設定変更後は再ビルドして配信します。地図の利用は Mapbox アカウントの地図読み込み回数に計上されます。[Vite の環境変数](https://vite.dev/guide/env-and-mode)・[Mapbox GL JS の料金](https://docs.mapbox.com/mapbox-gl-js/guides/pricing/)
