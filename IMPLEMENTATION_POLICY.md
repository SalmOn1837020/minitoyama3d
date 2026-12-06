# 実装方針

プロジェクト状態は **本番投入前**。公開前の仕様変更では、後方互換が必要な利用者や外部連携が確認された場合に互換処理を設ける。

| 判断対象 | 方針 |
| --- | --- |
| 地図・交通データの責務、実軌道と表示用オフセット | [地図と運行データ](policy_gates/map-data.md) |
| 公開設定・認証情報の取り扱い | [公開設定](policy_gates/public-config.md) |
| 依存管理・週次更新の検証 | [ビルドとテスト](policy_gates/verification.md) |

検証時は各 gate を `temp_gates/yyyy-mm-dd-hh-mm-ss/` にコピーし、確認結果を記録する。
