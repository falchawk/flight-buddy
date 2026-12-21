# Flight Buddy（オフライン対応 運航前ブリーフィング PWA）

旧版（Render + サーバー取得）の作り直しです。**サーバーはありません。**

- アプリ本体は静的ファイル（GitHub Pages）。
- データは Grok Bot が地上で作る「パック」（`data/`）。ボットが `scripts/build_pack.py` で作って commit/push します。
- アプリは一度オンラインで開くと、アプリ本体と最新パック（画像含む全ファイル）を端末の Cache Storage に保存します。
  以降は機内モードでも全タブ表示できます。最新パックと、図の画像まで全部そろっていた1つ前のパックを端末に保持します。
- **コア先行（v1.9.83〜）**: 新しいパックは、まず JSON（wx・notam・brief・flights・atis・airports…）と選んだ空港のファイルだけ取って登録・表示し（数秒）、図の画像は裏で続きを取ります。取得中の図は「取得中」、新しいコマが届くまで前のパックのコマを出している図は「古いコマ」の印が付き、全コマがそろった図から新しいコマに切り替わります（途中で切れても空白にしない・オフラインでも直近でそろっていた図を表示）。未完了のパックは `fb.packs.v2` に入れ、旧版のアプリからは見えません。
- **画像は可逆 WebP（v1.9.83〜）**: パック作成時に PNG を可逆 WebP に変換します（`scripts/webp_lossless.py`）。デコードして RGBA が元 PNG とバイト単位で一致し、かつ小さくなる時だけ採用し、それ以外は PNG のまま。非可逆圧縮は使いません。変換結果は `data/.cache/webpmap.json` に記録し、新しい／変わった画像だけ変換します（環境変数 `FB_NO_WEBP=1` で無効）。半透明画素（アルファが 0 でも 255 でもない）がある PNG は、Pillow では一致しても Chrome の canvas getImageData で RGB が最大十数ずれるため PNG のまま残します。
- ID・パスワードはアプリにもリポジトリにも置きません（MetAir 等のログインはボット側だけ）。

## タブ
| タブ（旧版と同じ順） | 内容 | 状態 |
|---|---|---|
| MAP | 空港の天候区分（VFR/MVFR/IFR/LIFR）を地図（同梱の Natural Earth＋オンライン時は Esri 背景タイル・地名）に表示。経緯線（旧版と同じ：拡大すると 10°→5°→2°→1°）、現在地、鹿島スタジアム（公式エンブレム。ヘッダーのロゴも同じ）。天候区分は日本の航空法（施行規則第5条第4号）優先、MVFR/LIFR だけ FAA 基準（scripts/flightcat.py） | 簡易版（航路線・NOTAM影響は未対応） |
| DUTY | 日付・会社・便番号・バッファ・メモ（端末内保存） | 動作 |
| WX | 旧版の8分類（地上天気図／衛星画像／レーダーエコー／三十分大気解析／高層天気図／下層悪天／Windy／AIRPORT）。AIRPORT > METAR TAF ATIS に空港ごとの METAR（過去分つき）・TAF・ATIS。IFR/LIFR の要因だけ赤 | 動作（Windy はオンライン専用、ATIS は SWIM ステージング待ち） |
| BRIEF | ボットのブリーフ本文 | 動作 |
| FLIGHTS | 会社別時刻表からの便名検索 | 未対応（時刻表データ無し。タブに「未対応」表示） |
| NOTAM | 選んだ空港・直近 3H/1D/1W/ALL（パック作成時点からさかのぼり、発行がその期間内のものだけ表示。期間外は件数を表示）、空域、地上図（滑走路・誘導路にNOTAMを重ねる） | 動作（SWIM） |
| AIRPORT | 運用状況・使用滑走路・遅延・飛行場警報（SWIM）、標高・磁気偏差・滑走路・周波数（SWIM AIP）、日の出日没 | 動作 |
| TAS | ISA 固定の TAS 早見表、kt⇔km/h | 動作（完全オフライン） |
| MANUALS | 規程類。OM の Turbulence 強度判定基準など（項目は順次追加）。サブタブ「飛行中のFP変更」は、飛行中にフライトプラン（Company Clearance）を変えるときの電子チェックリスト（選ぶと次の問いが下に出る・燃料と天候の計算・選択は端末に保存） | 動作 |
| SETTINGS | 空港（端末ごと）、保存済みパック（表示の自動/ライト/ダークはヘッダーのボタン）。ヘッダーの「SYNC」（全体更新）で新しいパックを確認。（「WX だけ更新」ボタンは v1.9.16 で廃止）|

ヘッダーに ONLINE/OFFLINE、パックの経過時間、ステータス行に「パック作成時刻（JST/UTC）・最新か保存済み表示か・SAMPLE 有無」を常時表示します。3 時間超で注意、12 時間超で警告バナー。

## 自動更新（ボット用）

ルーティンから15分ごと（JST の毎時 02/17/32/47 分）に次を実行します（終了コード 0=成功/スキップ、1=失敗。最後に1行サマリー）。

```bash
python3 /workspace/flight-buddy/scripts/auto_update.py
```

- 空港: `config/pack_config.json` の `airport_set: "japan_all"`（aviationweather.gov に登録された国内の METAR/TAF 局すべて）＋ `extra_airports` ＋ 同期 issue の空港。
- 図: `scripts/charts.py` が気象庁・MetAir（/pict/ 直リンク）・n-kishou から **plain HTTP で並列取得**（ブラウザ不要）。
  画像は内容アドレス（`data/blobs/<sha256>.<ext>`）でパック間共有。タイムスタンプ入り URL は再取得しない（`data/.cache/urlmap.json`）。
  端末も新しい画像だけダウンロード（差分）。今回取れなかった種類・地域・高度は前回分を「前回分」印付きで引き継ぎ。
  - 三十分大気解析: 断面図 航空路10＋経度10、平面図 FL410・FL390〜FL110・FL090（ソースは奇数FLのみ、FL400/FL100 は存在しない。既定 FL390／断面 福岡-東京）。
    ANALYSIS＝気象庁 直近6時刻、FORECAST＝MetAir 解析最新時刻から +6h まで。平面図・断面図とも、時刻スライダーから離れたあと「最新」で最新 ANALYSIS に戻せる（高度・断面の選択はそのまま。すでに最新なら押せない）。
  - ひまわり（赤外/可視/水蒸気）: 気象庁 bosai の日付入りタイル（`himawari/data/satimg/targetTimes_fd.json` の最新 basetime、フルディスク z5・10分毎・観測の約5分後に公開）を Pillow で日本域（117–152E, 20–47.5N）に切り出して合成し、海岸線・県境（気象庁 `tile/jma/transparent-cities`）・経緯線・右下に JST 時刻を重ねる。直近2時間。タイルが取れない時だけ旧 `mscweb/.../jpn_*.jpg`（日付なしで毎日上書きされるため Last-Modified が枠の時刻以降のものだけ採用）にフォールバック。雲頂高度: 直近2時間（10分毎）。
  - 高層天気図 › 福岡FIR解説報（FBJP の右隣）: 気象庁 航空気象情報「全国航空気象解説報（福岡FIR）」`https://www.data.jma.go.jp/airinfo/data/pict/ajpn_cmnt/qyya83.png`（ページ: `awfo_ajpn_cmnt_fukuokafir.html`、ログイン不要の公開画像）。1日2回（16時台・4時台 JST）。URL に日付が無いので 15分ごとに HEAD で ETag/Last-Modified を見て、変わった時だけ本文を取得。掲載時刻はファイルの Last-Modified、ISSUED/VALID は画像内。
  - 下層悪天予想図: 東日本（fbtk）を上、西日本（fbos）を下に積んで表示。
  - 地上天気図 ASAS/FSAS24/FSAS48 と AUPQ35/78・FXJP854・FXFE502/5782 は、気象庁のベクター PDF（`yoho/data/wxchart/quick/{ASAS_COLOR,FSAS24_COLOR_ASIA,FSAS48_COLOR_ASIA}.pdf`、`bosai/numericmap/data/nwpmap/*_{00,12}.pdf`）を pdftoppm で長辺3000px の可逆 WebP（各 0.3〜1.1MB）にして使用。ETag/Last-Modified が変わった時だけ取得（15分ごとは HEAD のみ）。基準時刻は bosai 一覧の発表時刻つきファイル名と PDF の Last-Modified を突き合わせて決定。PDF が取れない／bosai の方が新しい時だけ従来の PNG（600×512）にフォールバック。ビューアはピンチ・ホイールで原寸の12倍まで拡大可。
  - AUPQ35/78 は `scripts/aupq_mark.py`（PyMuPDF。`pip install --target ~/.local/share/fb-pylib pymupdf`）で PDF に日本の海岸線（オレンジ・半透明・細線。`scripts/aupq_japan_coast.json`＝Natural Earth 10m）と低気圧 L（赤。PDF 内では太さ1.13の折れ線 (0,0)→(0,8)→(4.5,8)）を重ねてから画像にする。投影（140E 中心の極ステレオ）は実 PDF の経緯線と海岸線で較正済みで、毎回、図の海岸線との一致率を検査（0.6 未満なら描かない）。失敗時・PyMuPDF 無しは原図（原図の画像も別キーでキャッシュ）。高気圧 H も青で上書き（既定 on。環境変数 `FB_AUPQ_MARK_H=0` で off）。トラフ線は AUPQ の PDF に描かれていない（線の太さは 0.28/0.57/0.85/1.13 の黒のみで、トラフ専用の線種・色が無い）ので検出・描画しない。
  - 降水ナウキャスト/雷/今後の雨は気象庁 rain.html と同じ `bosai/rain/data/*/time.json`（5分/10分毎）の最新を使用（約5分遅れ）。ナウキャスト/雷/今後の雨: 全国＋19地域（地図・境界線を重ね表示）。
- SWIM: `/workspace/fb-staging/notam/<ICAO>.json`（USV001 応答）、`atis.json`（LGV062 応答）、`profile/<ICAO>.json`（LGV220 応答）を
  そのまま置けば整形して取り込みます（`{"fetchedAt":"…Z","response":<応答>}` 形式も可）。6時間（ATIS は1.5時間）より古いものは使いません。
  認証情報はこのリポジトリでは扱いません。
- ブリーフ: `/workspace/fb-staging/brief.md` が前回より新しければ採用。そうでなければ前回の本文を引き継ぎ（アプリに「前回のブリーフ（作成時刻）」と表示）。`autoText`（自動サマリー）は毎回生成。
- NOTAM: 整形済み `/workspace/fb-staging/notam.json` があればそれを優先（無ければ上記 SWIM 応答から）。DUTY: `/workspace/fb-staging/duty.json` があれば採用。
- 中身（METAR/TAF本文・図・ブリーフ・NOTAM）が前回と同じならパックを作らず公開もしない（`changed=no pushed=no`）。
- 公開: `data/` を `pack-data.tar.gz` にして GitHub Release `pack-data` の asset を差し替え、`Deploy Pages` workflow を起動。
  **データは git の履歴に入らない**ので、15分ごとに更新してもリポジトリは肥大化しません。
- 540 秒で強制中断（通常は1分前後）。多重起動はロックでスキップ。`--no-publish`（作るだけ）、`--force`（変化が無くても作る）。

### 空港の選択（端末ごと）
- **パックに入れない空港**（`config/pack_config.json` の `exclude_airports`・2026-12-06）: METAR を出す観測が無く、SWIM・AWC・Ogimet のどこからも METAR が取れなかった国内15空港（RJAM・RJBH・RJCR・RJCS・RJCY・RJDK・RJDO・RJFW・RJNN・RJTD・RJTX・RODE・ROHF・RORA・RORH）と、海外4空港（LFBF・OIII・OLBA・VYNT）。MAP・SETTINGS・パック収録空港・SWIM 対象・DUTY の時差表から外れ、端末に保存済みの選択に残っていても起動時に外します（`js/pack.js` の `REMOVED_AIRPORTS`）。
- ボットはパックの全空港（国内の観測空港＋海外）を毎回取得します。端末（アプリ）は SETTINGS で選んだ空港の分（`ap/<ICAO>.json`）と共通の図だけをダウンロードします。
- 設定は端末内。空港を増やすとオンライン時にその空港の分だけ追加でダウンロードします（Botへの同期操作は不要）。表示順は旧版と同じ北→南です。

### AIRPORT タブの空港情報の出所
- 国内：標高・磁気偏差（AD 2.2）、滑走路（AD 2.12：長さ×幅・真方位・PCR・路面）、周波数（AD 2.18）は **SWIM AIP の AD 2 PDF** から（`fetchers/swim/aipAd2.js`）。
  目次（1リクエスト）を毎回確認し、PDF の URL（AIRAC 日付入り）が変わった空港だけ取り直します。目次が変わった時だけ ETag を HEAD で確認して AMDT の差し替えも拾います。PDF 本文は `aip-text/` にキャッシュ（パックには入れない）。
- AIP に無い空港（海外・一部国内）や AIP から読み取れなかった項目は、NOAA（aviationweather.gov）の値を「参考 (NOAA)」と明記して表示します。

### 手動でパックを作る
```bash
python3 scripts/build_pack.py [--brief FILE] [--swim-dir DIR] [--airports RJTT,RJFF] [--notam-file F] [--duty-file F] \
  [--brief-if-newer] [--skip-if-unchanged] [--no-fetch-charts] [--workers 16] [--charts-dir DIR --allow-restricted] [--keep 3]
```
（`build_pack.py` は data/ に書くだけ。公開は `auto_update.py` が行います。）

### デプロイ方式
GitHub Pages は **GitHub Actions デプロイ**（`.github/workflows/pages.yml`）。main への push か workflow_dispatch で、
main のアプリ＋Release asset のデータを組み合わせて公開します。ブランチ方式の「1時間10ビルド」ソフト上限は Actions デプロイには適用されません。

## パック形式（schema `flight-buddy-pack/1`）

```
data/
  latest/manifest.json      最新パックの目録（アプリが最初に見る。no-store で取得）
  previous/manifest.json    1つ前の目録
  index.json                保持中パック一覧
  packs/<packId>/           不変（同じURLの中身は変わらない）
    manifest.json
    wx.json  notam.json  airports.json  brief.json  charts.json
    charts/<画像>
```

`manifest.json`:
```json
{
  "schema": "flight-buddy-pack/1",
  "packId": "20261118T073517Z",
  "generatedAt": "2026-11-18T07:35:17Z",
  "base": "data/packs/20261118T073517Z/",
  "airports": ["RJTT", "RJFF"],
  "sample": true,
  "duty": null,
  "sections": {"wx": "wx.json", "notam": "notam.json", "airports": "airports.json", "brief": "brief.json", "charts": "charts.json"},
  "files": [{"path": "charts/x.png", "bytes": 1234, "sha256": "…", "type": "image/png"}],
  "totalBytes": 25177,
  "previousPackId": null
}
```

- `wx.json`: `{source, fetchedAt, airports: {ICAO: {ok, fetchedAt, metar:[{raw, obsTime, fltCat}], taf:{raw, issueTime, validFrom, validTo}, error, carriedOver?}}}`
- `notam.json`: `{ok, source, note, airports: {ICAO: {items:[{id, issued, effectiveFrom, effectiveTo, text}]}}}`
- `airports.json`: `{source, airports: {ICAO: {name, iata, lat, lon, elevationFt, magdec, runways[], freqs[], sun[], operatingHours, approaches, notes}}}`
- `brief.json`: `{ok, text, author, writtenAt}`
- `charts.json`: `{charts:[{id, title, category, file, validTime?, validTimeHint?, source, restricted, sample, note?}], skippedRestricted:[…]}`

アプリはファイルを 1 つずつ取得して sha256 を検証し、全部揃った時だけ「保存完了」とします（中途半端なパックは表示しない）。

## アプリを更新した時
`sw.js` の `VERSION` を上げてください（アプリ本体は cache-first のため）。新しいファイルを追加したら `SHELL` 配列にも追加。

## MetAir の図について（重要）
MetAir（気象庁 航空気象情報提供システム）は登録利用者向けです。ユーザーが MetAir から個別に利用許可を得たため（2026-11-18）、
`config/pack_config.json` の `include_restricted: true` で MetAir 図を既定で含めています。許可が無くなったら `false` に戻してください。

MetAir 画像を載せたい場合の選択肢:
1. GitHub Pro 等で **private リポジトリ + Pages** にする（Pages の公開範囲は要確認。Enterprise の private Pages ならアクセス制限可）。
2. Cloudflare Pages + Cloudflare Access など、本人だけが見られるホスティングにする。
3. 公開してよい図（気象庁ホームページの公開図など。出典明記）だけを `restricted:false` で入れる。

アプリ側は相対パスだけで動くので、どのホスティングでもそのまま動きます。`config/pack_config.json` の `public_repo` を `false` にすれば restricted 図を既定で含めます（非公開ホスティングの時だけ）。

## ローカル確認
```bash
python3 -m http.server 8000   # → http://localhost:8000/
```

## 取得頻度（国内／海外）
- **SWIM 空港詳細（空港プロファイル）は 2026-11-24 から完全に停止**（`config/swim.json` の `profileEnabled=false`。航空局の了承まで、どこからも問い合わせない。画面は「空港詳細（SWIM）は現在停止中です。」、METAR/TAF は AWC→Ogimet）。
- 国内空港: METAR/TAF（SWIM→AWC→Ogimet）・ATIS・図は15分ごと（SWIM はエラーを返した空港はそのサービスに6時間問い合わせず、データを返せない空港（空港詳細の RJBH・RJNN・RJTD・RJTX・ROHF など。`/workspace/fb-staging/swim-airport-state.json`）には問い合わせない（2026-11-24。止めた空港は前回の成功分を取得時刻つきで表示し、古すぎれば一言の説明だけ）。ATIS は LIVE ポラーが5分以内に取っていればそれを使い、重ねて問い合わせない）、NOTAM は6時間ごと（00/06/12/18時 JST の予定時刻以降の最初の回）、空港情報（SWIM AIP・NOAA）と時刻表は1日1回（4時台）。
- 海外空港（日本の航空会社が過去・現在に使った148空港）: METAR/TAF は1時間ごと（毎正時以降の最初の回＝:02 の回）、空港情報（NOAA）は週1回（月曜 4時台 JST）。取らない回は前回パックの値と取得時刻をそのまま引き継ぐ（カードには各空港の取得時刻と経過を表示）。ATIS・NOTAM は対象外。
- 実行は :02/:17/:32/:47 なので、予定時刻（00:00・04:00・04:30・毎正時）は「予定時刻以降の最初の回」で取る（例: 00:00 の NOTAM は 00:02 の回）。
- AWC の METAR 照会は12時間分（夜間閉鎖の空港で観測が3〜12時間前の場合も観測時刻つきで表示）。Ogimet の `NIL`（観測なし）は報として扱わない。


## 気温の鉛直分布（WX > AIRPORT > 「気温の鉛直分布」サブタブ。飛行場時系列の隣：逆転層）
- WX > AIRPORT のサブタブ（METAR TAF ATIS／飛行場時系列／気温の鉛直分布）。空港は飛行場時系列と同じ選び方（SETTINGS で選んだ空港。10空港以下はチップ、超えるとセレクト）。サブタブはパックに依らず端末側で追加する。
- 地上〜約40,000ft（200hPa）の**気温（青）と露点温度（緑の破線）**を折れ線で描き（サウンディング風）、高さとともに気温が上がる層（0.2℃以上）を赤で強調。要約・地表の気温−露点差・時刻スライダー（現在〜+29時間）・注記・出典1行（Open-Meteo、CC BY 4.0）。縦軸は 10,000ft より下を広く、それより上を等間隔で約40,000ftまで（地面近くの逆転と、上層の気温変化の両方を見やすくする）。下層は 975・900・800hPa を含めて細かく出す。
- データは Open-Meteo（無料・認証なし）の予報モデル。**観測ではない**。気温：2m・80m・180m と 1000/975/950/925/900/850/800/700/600/500/400/300/250/200hPa（ジオポテンシャル高度つき）。露点温度：2m と 1000/975/950/925/900/850/800/700/600/500/400hPa（80m/180m の露点は Open-Meteo に無い。300/250/200hPa の露点は非常に乾燥しており、MSM 上層に相対湿度が無いため取得していない）。空港の標高より下の気圧面は使わない。地面近くの薄い逆転は弱く出る・出ないことがある（画面にも注記）。
- 取得は `scripts/inversion.py`。パックの全空港（国内＋海外）を3分割して（96＋96＋94）62秒あけて取る。JST の 00/04/08/12/16/20 時ちょうど以降、最初のパック作成で取る（4時間等間隔。08:00 の枠は朝の BRIEF 08:30 より前）。43変数＝1地点4.3、1回約1,230（1分あたり約413）、1日6回で約7,380（上限 1分600・1日10,000）。失敗は前回分を引き継ぎ（STALE 表示）、同じ枠の中で30分あけて1回だけ再試行。再試行を含めても JST 1日あたり最大おおよそ8回分（約9,840）まで。パック作成は失敗しても続く。
- 保存は空港別ファイル `ap/<ICAO>.json` の `inv`（系列はカンマ区切りの文字列）。signature には入れない。判定・描画は `js/inversion.js`（端末内、オフライン可）。ラジオゾンデ実測は重ねていない（無登録で安定して使える取得元がないため）。
- テスト: `python3 scripts/test_inversion.py` / `node scripts/test_inversion.js`

## ALT TREND（WX のサブタブ：人気の巡航高度）
- 画面は英語のみ（KANTO-KYUSHU / KANTO-KINKI / JAPAN SEA × WB/EB、1H/2H/3H、FLIGHTS）。WX のサブタブは明示的に2行（1行目 BRIEF と ALT TREND、2行目 地上天気図〜AIRPORT）を1つのピルグループにまとめ、横スクロールせず全部見える。一段下（ASAS/FSAS、予想時刻、1H/2H/3H など）は小さいセグメントとして区別する。
- 集計は箱の常駐プロセス `scripts/alt_trend.py --loop`（通常の Python。モデル・LLM は呼ばない。認証なし）が約5分ごとに作る。
  - 取得: adsb.fi opendata v3（半径250NM を4地点、1.5秒間隔）。失敗した地点だけ adsb.lol（無鍵は1日500回なので上限150回）。失敗が続けば指数バックオフ（最大30分）。
  - 巡航: 気圧高度 > FL200、|VS| ≤ 500fpm、GS ≥ 200kt、MCP 高度が出ていれば現在高度から700ft以内。FL は1000ft単位に四捨五入。同じ高度で4分以上（2スナップショット以上）続いた便だけ。1便は同じ FL で1回だけ数える。
  - 経路: adsb.lol の公開経路表（vrs-standing-data.adsb.lol の routes.csv / airports.csv）を `/workspace/fb-alt-state/routes_jp.json` に保存（1日1回更新）。便名で引く。
    KANTO（RJTT/RJAA/RJAH）－九州（RJF*・RJD*。ROAH は含めない）、KANTO－近畿（RJOO/RJBB/RJBE/RJBD）は経路の向きで WB/EB。位置・針路は裏取りだけ（位置の範囲、目的地方位との差100°以内、半円方向の一致）。
    JAPAN SEA は国内線で巡航位置が日本海の海域（海岸線の多角形）にあるもの。方向は針路（000-179=EB、180-359=WB）。国際線・経路不明・多区間便は数えず、`otherCruiseFlights` に件数だけ入れる。
  - 観測は6時間保持。直近1/2/3時間の集計と、実際に集められた分数（coveredMinutes）を `alt_trend.json` に書く。
- FL の行をタップすると、その高度を実際に巡航していた便の一覧（便名・出発-到着・同じ高度で見えた時間帯 JST）が行の下に開く（もう一度タップで閉じる。1H/2H/3H を切り替えても開いたまま）。明細は `alt_trend.json` の各 WB/EB の `ac`（`{FL: [[便名, 出発, 到着, 最初の時刻, 最後の時刻（epoch秒）], …]}`、`fl` の件数と同数）。全便・全回廊が対象（絞り込みなし）。`ac` のない古いパックでは行はタップできず従来の表示のまま。
- 配信: `build_pack.py` が `alt_trend.json` をパックに入れる（manifest `sections.altTrend`。signature には入れない＝この JSON だけでは新パックを作らない）。壊れていれば前回パックの分を引き継ぐ。
- 常駐の維持: `scripts/auto_update.py`（15分ごと）が毎回 `alt_trend.ensure_running()` を呼び、止まっていれば（ハートビートが20分以上止まっていても）再起動。`scripts/alt_trend_start.sh` でも手動起動できる。
  状態は `FB_ALT_STATE`（既定 `/workspace/fb-alt-state`、obs.json / routes_jp.json / alt_trend.json / collector.log）。ボックス交換後は pull して auto_update が走れば再開（観測の蓄積は最初からやり直し）。
- 状態確認: `python3 scripts/alt_trend.py --status`、テスト: `python3 scripts/test_alt_trend.py` / `node scripts/test_alttrend.js`。

## 近リアルタイム気象（ATIS / METAR / SPECI / TAF）
- 15分パックとは別に、箱側のポラー（`scripts/wx_live_poller.py`）が国内の全空港（pack の japan_all の RJ**/RO**）を取り、Cloudflare Worker + KV 経由でアプリへ渡す。路線や SETTINGS 既定などの部分集合には絞らない。
- 2026-11-24（航空局から SWIM 空港詳細へのエラー多発の連絡を受けて）から：METAR/SPECI・TAF は **AWC だけ**（SWIM の空港詳細はポラーから一切呼ばない）。ATIS は SWIM（対応23空港を1リクエスト）で、**前回の問い合わせから120秒以上**あけた時だけ。エラーを返した空港は6時間問い合わせない。SWIM へは auto_update と同じ swim ロックの中だけで問い合わせる。
- 間隔：pollSeconds 120 秒（AWC は約40空港ずつ METAR・TAF 各1リクエスト）。ポラーは箱上の通常プロセスで、モデルや LLM は呼ばない。
- アプリは `js/wx-relay-config.js` の URL が空のあいだ無効。設定後は画面が表示中かつオンラインのとき約 60 秒ごと（再表示・オンライン復帰ですぐ）にリレーを見に行き、**報の発表時刻がパックより新しいときだけ**置き換える（古くはしない）。発表時刻が無い報（ATIS CLOSE など）は取得時刻で比べ、パックの取得の方が新しいスナップショットならパックを使う。報ごとに LIVE / PACK を表示。LIVE は取得から1時間半以内のときだけ（それ以上は STALE。パック全体の3時間注意バナーとは別）。SPECI は強調。
- 最後に受信した LIVE 報は端末（localStorage）に残す。機内オフラインやアプリ再起動後も、より古いパックへは戻さない。オフライン中は「LIVE 受信 N分前」。オンラインに戻ると自動更新を再開。
- 手順・再起動は `relay/README.md`。秘密情報はリポジトリに置かない。
## 天候区分の基準（空港別）

- 通常：IFR は 視程 < 5,000m または シーリング < 1,000ft（航空法施行規則第5条第4号）。MVFR/LIFR だけ FAA。
- 告示空港（同号イ・ロの括弧書き＝管制圏内で国土交通大臣が告示で指定した空港。8km/450m）：IFR は 視程 < 8,000m または シーリング < 1,500ft、MVFR は 8,000m〜5SM・1,500〜3,000ft、LIFR は FAA のまま。
  **2026-11-18 確認：指定の告示は無く、指定空港は 0 件**（AIP Japan ENR 1.2 §1.2 は全空港 5km/300m。調布・但馬・天草は告示776号で「圏外の空港に 5km/300m を適用」する別の指定）。
  告示が出たら `js/vmc-designated.js` の `strict` に ICAO を足すだけで、地図・バッジ・IFR 赤・パック分類（scripts/flightcat.py が同じファイルを読む）・凡例が切り替わる。

## BRIEF の作り方（自動／手動）
- 自動：15分ごとのルーティン（:02/:17/:32/:47）が毎回 `python3 scripts/brief_request.py wait-start` を呼び、`GO`（終了コード 0）なら本文を書いて `publish --kind auto`（`NOT-YET`・`SKIP` は終了コード 10 で書かない）。書き始めは次の2つの条件のうち早く満たされた方。
  - 乗務便がある日：その日の最初の運航便（FLT）の STD の 2 時間 30 分前にアプリで見られるようにする。書き始めは、「見たい時刻（初便 STD − 2 時間 30 分）− 45 分」以前で最も近い :00/:15/:30/:45 のパック更新が終わった後。例：SFJ72 が 07:00 発なら見たい時刻は 04:30、03:45 の更新の後に書き始める（07:10 発でも 03:45）。
  - 8時のTAF：優先26空港から RJDC（山口宇部）・RJBE（神戸）を除いた24空港すべてに、07:45 JST 以降に発表された今日のTAF（23Z＝08:00 JST 発表）がそろったら書き始める。TAF はパックと LIVE（`/workspace/fb-staging/wx-live.json`）の両方で確かめる。そろわない空港がある日は、08:30 になったらそこまでに届いた分で書く。乗務便が無い日はこの条件だけ。
  - 今日の `duty_default.json` が無い、または今日の分でない日は、8時のTAFの条件だけで判定する。
  - 書き始めの条件を満たしても、パック更新が動いていれば、その更新が終わってから `GO` を返す。
  - 書き始めが遠いときはすぐ `NOT-YET`。近いとき（待つ更新の15分前以降、または 07:47 以降）は30秒ごとに確かめ、最大22分待つ。
  - `GO` を出した回から14分の間は、ほかの回は `SKIP claimed`。公開できずに失敗したら、次のルーティン回（約15分後）が `GO` を出し直す。
  - 今日 03:00 JST 以降に手動（`publish --kind manual`）があれば作らない。今日すでに自動を作っていても作らない。
  - BRIEF の METAR/SPECI・TAF・ATIS は、パックと LIVE のうち発出時刻が新しい方を使う（同時刻は SWIM ＞ MetAir ＞ AWC）。`python3 scripts/brief_request.py wx-merged [--icao ...] [--text]` で空港ごとの新しい方を出せる。
  - `duty_default.json` は 00:02 の更新で取得（05:02 に再確認）。古い `should-run-auto` は以前の判定（初便の3時間前）のまま残っている。
- 本文は Markdown。見出し・箇条書き・太字・`コード`・**表（Markdown 表）**・**画像**に対応。表は幅が広ければ横スクロール（小さめの文字）。
- **画像の書き方**：図（PNG/JPG）を `/workspace/fb-staging/brief-img/NAME.png` に置き、本文に `![説明](brief-img/NAME.png)` と1行で書く（NAME は英数字と `. _ -` だけ）。
  `publish` は本文が参照する画像だけをパックに入れる（図と同じ内容アドレス blob＝`data/blobs/<sha256>.png`。オフラインで見られる）。参照されない古い画像は publish のたびに削除。
  参照先が無ければ公開せず終了コード 7。画像の合計が 1.5MB 超（1枚 300KB 超も）は警告。アプリでは画像をタップすると全画面で拡大（ピンチ・ドラッグ可）。
- BRIEF の見出し（上のバー）に出るのは本文の作成時刻と「自動／手動」だけ。本文に作成時刻・資料一覧は書かない。「選択空港サマリー」カードは本文の上に常に出る。
- 手動はチャットでボットに頼みます（`publish --kind manual`）。アプリに依頼ボタンや暗証番号の入力はありません。
- アプリは本文の作成時刻と「自動／手動」を表示します（brief.json の writtenAt・kind）。

## DUTY の自動入力（iFlight）

- `scripts/duty_fetch.py`：StarFlyer iFlight Lite の主アカウントだけから、**今日（JST）の運航便（FLT）**を取り、`/workspace/fb-staging/duty_default.json` に書く（便乗 DHD・待機・宿泊・休日は対象外）。認証情報は環境変数（`SFJ_IFLIGHT_USERNAME` / `SFJ_IFLIGHT_PASSWORD`）だけで、リポジトリ・パック・ログには出さない。
- `auto_update.py`：00:00 JST 以降の最初の回（00:02）と 05:00 JST 以降の最初の回（05:02）に取得（失敗時は60分後に再試行）。パックに `duty_default.json`（日付・航空会社・便番号・出発/到着空港・出発/到着時刻だけ）を入れる。乗員名・社員番号・アカウント名・機体記号などは入らない（`build_pack.py` が許可リストで絞る）。
- アプリ：パックの日付が今日で、その日この端末で便の追加/削除/日付変更をしていなければ、DUTY の日付と便を自動入力して「自動入力（iFlight）」を表示。手動編集した日は「手動」で、次の日まで手動の内容を維持する。

## 黄砂・PM2.5（軽量版）
- WX › レーダーエコーのサブタブ（黄砂・PM2.5を丸ごと移設。サブタブの構成とコマ規則はそのまま）。
- 黄砂：予測 日本域（いまに一番近い時刻＋その先3時間ごとの4コマ、計5コマ）と 観測実況（視程）（当日の1枚だけ。早朝で当日分がまだ無い時は取れる一番新しい1枚で、何日の分かをラベルに表示）。
- PM2.5：1つの「PM2.5」タブに2つのサブタブ。「実況」＝そらまめ君の最新1枚、「予測」＝VENUS 日本周辺の「いま以降で一番早い時刻」から3時間ごと5コマ（12時間先まで、過去のコマは無し。パック作成後に時刻が過ぎたコマもそのまま表示）（混ぜない）。東アジアは取らない。
- 取るのは必要な画像だけ（リスト／ヘッダを予定の回に見て、必要な枚数だけ取得）。ヘッダの「SAMPLE含む」はサンプルが無いので出さない。
