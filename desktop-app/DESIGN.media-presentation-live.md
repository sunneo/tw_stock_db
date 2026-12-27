# /media-presentation-live:直播講解(新聞播報員版)

形式像 `/edit-media-presentation`(同在 deck 模組、共用 FaEditHost 斜線指令註冊),但不是先做好整份簡報再播:
拿到使用者第一份主題/資料/手稿後像直播一樣即時生成——每一張講稿都是新的、臨陣磨槍,講這張的同時想下一張怎麼表達更好。

## 入口與範例

- `/media-presentation-live 用直播的方式講解……(素材或主題)`、「AI 當老師,我當聽眾」。
- 範例:氣象新聞(伸展台版面)、財經新聞(主播桌)、本週週報/測試狀況(虛擬螢幕版面)、Happy New Year/聖誕節開場。
- 按「停止」= 對主播送出「該進入結尾了」:生成結尾張(重點回顧+謝謝收看),之後 phase=done。播放形式像錄影(字幕+跑馬燈 LIVE ticker+張數)。

## 即時生成流程(骨架已實作,deck_live.js)

`createSession(req)` → 反覆 `planNext(session)`(或 host 注入 `opt.generate(session)` 接模型/代理人):
每張含 title/bullets/narration/expression/layout/visual(SVG)。生成時帶脈絡:上一張標題(關聯句「承接上一張……」)、
未用的查證事實與貼上素材優先插入。下一步接既有零件:media-presentation 代理人的 search(找新聞/網路)、
find_photo、generate_image、render_chart、SVG 生成,講這張時背景預生成下一張(lookahead 1)。

## 週報場景:動態加料(已實作入口)

照稿念無聊 → 三個即時插入通道,都進下一張並由主播講出來:

1. **即時查證插入** `insertFact(session,{text,source})`:當下調查到的最新消息附來源,下一張標「即時查證」+出處,講稿明說跟上一張的關聯。
2. **highlight/投影筆標註層**:畫面上的 canvas 標註層,投影筆/滑鼠畫重點(黃色筆跡,annotations 存 session,可清除;之後錄影匯出要燒進畫面)。
3. **動態素材貼上** `pasteMaterial(session,{text,url,image})`:貼上文字/連結/圖片,下一張「剛貼上的素材」直接分享。畫面輸入框 Enter 插入(帶「來源:」=查證,否則素材),也支援直接 paste。

## Avatar(可選)

- 現在:SVG 向量主播(`avatarSvg(expression,mouth,blink)`),一張圖組多種表情(neutral/smile/serious/surprise/think)、眉眼嘴可控。
- 之後:blender/three 3D 人偶(接 deck_stage3d/viewer3d)五官控制,同一組 expression/mouth 參數介面。
- TTS 同步:speechSynthesis 播講稿,boundary 事件重置嘴型相位,無 boundary 時依時間開合;眨眼隨機。之後接既有 TTS provider 時改用音量包絡驅動 mouth。
- 可關閉主播(只剩畫面+字幕)。

## Layout(三種,已實作切換)

- `desk` 主播桌:主播在桌前面對鏡頭,主題子母畫面在右。avatar 高 72%(等比例 aspect-ratio 245/300),手肘在 SVG y=253,桌高 11.3%=(300-253)/300*72%,桌緣正好頂住手肘、前臂平放桌面。
- 英語老師(english)=大波浪金髮女武神:翅膀頭飾(兩側羽翼+金環紅寶石)、銀鎧甲(胸甲金邊+肩甲+護腕),保留 ABC 標記;「女武神/valkyrie」也可選到她。
- `stage` 氣象伸展台:主播小小站在超大背景前(氣象預設)。
- `screen` 虛擬螢幕:主播在旁、虛擬螢幕在右可互動標註(週報預設,投影筆畫在螢幕上)。
- 講一講切實際畫面:visual 可換成照片/圖表/生成圖(接 find_photo/generate_image 後)。

## 檔案

- `renderer/src/deck/deck_live.js`:純函式核心+mount 畫面(UMD,node 可測)。
- `renderer/src/deck/deck_live_host.js`:斜線指令註冊+覆蓋層;embed-code-ui.js 併入 DECKEDIT 區塊。
- 測試:`scripts/deck-tests/deck_live.test.js`。

## Avatar 狀態表情(效能/技術問題也要演)

線上 AI 卡住時主播不裝沒事,用表情表達並等它恢復:`thinking`(思考泡泡,生成中)、
`rate-limited`(不知所措眼神往旁邊飄+冒汗+尷尬,generate 超過 8 秒或回 429/rate limit 時,
ticker 明說「線上 AI 忙碌中,主播先等一下」,講稿道歉後用手邊資料繼續)、`error`(同款冒汗,其他失敗)。
等待動作:生成中主播掏出沙漏看沙漏完(8 秒沙 animate 下落),漏完還沒好就尷尬把沙漏倒過來(rate-limited 表情+冒汗),一好瞬間把沙漏收回桌下(hide 往下縮)再開講。恢復後下一張自動回正常表情。

## 未竟(如實)

- generate 尚未接模型/搜尋/生圖(本機樣板臨陣磨槍);查證目前靠使用者/上層把查到的塞進 insertFact。
- 錄影匯出(像錄影播放的存檔)、3D avatar、TTS 音量包絡嘴型、標註燒進匯出,皆待後續。
