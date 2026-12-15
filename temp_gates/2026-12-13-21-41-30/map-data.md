# Gate: 地図と運行データ

## 目的

地図の描画サービスを変更しても、富山の路線・時刻表・運行情報の出所を追跡できるようにする。

## 判定条件

- [x] 3Dモードの背景地図・建物の描画には Mapbox（高岡市・射水市の高精細3D建物には国土交通省 Project PLATEAU 3D Tiles、立山連峰3D地形には事前加工済みの AWS Terrain Tiles）、2Dモードの背景地図には OpenFreeMap（MapLibre GL JS）を使い、路線色・駅・車両は両モードともアプリの交通データから描画する。
- [x] 地図のロゴと帰属表示を有効にし、フッターに軌道・交通・気象の出典を表示する。
- [x] 配信済みの `public/data/toyama.json` がなくても、GTFS とリポジトリの軌道入力から経路・停車距離を再生成できる。
- [x] 地図表示用の並走オフセットを運行計算の経路に書き込まず、ズーム17以上で実軌道上に表示する。

## 不合格条件

地図の切り替えによって運行計算が地図サービスの応答に依存する。

## 判定

YES

3D（Mapbox + PLATEAU + Terrain）と2D（OpenFreeMap + MapLibre GL JS）の切り替えを導入し、両モードとも同一の交通データ（`public/data/toyama.json`）、運行計算エンジン（`engine.ts` / `liveTracker.ts`）、および縮尺別並走オフセット（`railDiagram.ts`）を共有することを確認した。フッターおよび地図コントロールに Mapbox と OpenFreeMap / OpenMapTiles の帰属表示を有効にし、モバイルのボトムシートでも隠れないよう配置を揃えた。
