# 交接：Wine 顯示卡繪圖、直接掛載資料夾、終端機檔案系統（w9）

## 1. 開場提示
ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 60%。讀本檔（先讀第 1～6 節，後面「舊文件」是前幾棒的背景與使用者定案的規格原文），跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與正在做哪一項。回覆繁體中文，最後一行 `WALLS:`。
使用者原話見第 5 節；規格在「舊文件」第 4 節，照做不可縮水。

## 2. 現況
已發布：A1（v833）、A2（v834）、B1（v835）、B2–B4 與缺 DLL 提示（v836）、GDI 寫字免讀回（v837，主線 `2ce21afd6`，轉接層版次 18）。

頁面停住時的未消化量上限、中文字碼頁與方框修正、存檔日期修正（v838，主線 `d7d5f8ab2`）。轉接層與資產都沒動。

### 魔法少年畫面兩個疑點（已查明，程式沒有改動）
**讀檔後水面灰色＝遊戲原本的行為**
- 第一個不同處是貼圖內容：藍色那張與封包裡 `Texture\water12.apf` 雜湊相同，灰色那張與 `Texture\water14.apf` 相同。頂點、混色、深度都一樣，解碼沒有錯。
- 腳本 `01.scr` 的新遊戲段與讀檔段都指定 water14。新遊戲段在指定之後才載入地圖，載入地圖（`0x565ab1`→`0x565805`）無條件清掉水面貼圖，再補預設的 water12，所以變藍；讀檔段之後不再載地圖，所以是灰的。
- 已排除：改時間前與後存的檔、開關顯示卡、`WINE_JIT=0`，讀檔後都是灰的。沒有和真的 Windows 比過。

**有時整個場景偏暗＝遊戲的臭蟲，由我們的卡頓觸發**
- 開場施法會蓋一層半透明黑幕（`0x5dec64`＝`0x78000000`）。`0x452295` 在第 3400～3900 毫秒把它淡出；`0x45030f`（閃光）存活期間每格又寫回 `0x78000000`，而且同一格內排在淡出之後。這段動畫的時間差沒有上限（平常上限 50 毫秒）。
- 最後一道閃光約在 2750 毫秒產生。下一格若跨過 3900，淡出先歸零並結束，閃光再把黑幕寫回去，之後沒有人清，整段劇情與戰鬥都偏暗。
- 實驗：在那一格刻意多卡 1.4 秒，必定重現永久偏暗。沒有刻意卡時那一格要 1.05～1.11 秒，只差 50～100 毫秒就觸發；自然發生過一次（那輪沒有錄到這個值，是同樣的黑幕與數值）。
- 那一格的取樣（1107 毫秒）：翻譯新程式碼 240、解譯 `step` 201（其中 `fpuMirrorIn` 84）、顯示卡繪圖 67、閒置 69、寫檔等待 55。大宗在翻譯器的檔案，未改。

### v838 桌面驗收（2026-12-25，公開網址、空快取、一輪開兩次）
- 公開資產已補齊；83 個檔全部從 `raw.githubusercontent.com/…/wine-v3` 下載，本機來源 0 次。
- 首格：首次 45.1 秒，第二次 13.6 秒。影片、標題、對話、存檔（日期正確）、重開讀檔都通過。
- **未通過：聲音**。約 355 秒進懸崖場景起到結束（165 秒）完全無聲。執行器 `__faPcmSink` 每個音效緩衝開一個串流、從不關閉，頁面 `gui/audio_host.js` 上限 16 個，滿了之後新的（含背景音樂）全被拒絕；送端仍把它記成已開。
- 開場影片音樂慢約 0.4～0.55 秒。原版刻意在影片第 85 格（5.67 秒，`0x574ff7`）才開始播，不要誤判成差 6 秒。
- 魔王城場景每秒 5～13 格，換場景時有約 7 秒停格。
- 舊的桌面錄影（`desk4.js`）聲音軌其實全程無聲，錄到別的音訊環境；`desk5.js` 已改正。

### 戰鬥段無聲已修好（v839 已發布，主線 `85bd7ad34`）
- 原因：遊戲整段持有 36 個音效緩衝、一個都不釋放（隱藏視窗 525 秒的紀錄），但同時在響最多 5 個。舊程式每個緩衝佔頁面一條串流又不還，16 條用完後背景音樂也開不起來。所以上限不用調大，播完就關即可。
- 做法：dsound 轉接層版次 2 在一次性音效播完、`Stop`、`Release` 時送結束紀錄（長度 0 的 `WAP1`，聲道欄 1＝播完或停止、2＝釋放；保留欄 bit30＝一次性音效）→ `WN/wsrv_host.js` → `WN/pcm_streams.js`（一次性最多 12 條同時響、總共 15；舊轉接層靠閒置 2 秒回收）→ `page_flow.pcmEnd` → 頁面 `stream_close {drain}`，尾音播完才關；程式結束時用名稱開頭一次關掉整個程式的串流。
- 結果：355～525 秒每 10 秒都有聲音（-15.4～-18 分貝），與原版 `bgm03` 相關多在 0.96 以上，迴圈接得上。

- 真桌面 v839（公開網址、新的使用者資料夾）：讀檔進戰鬥，148～552 秒連續戰鬥，自己出招 2 次、敵方攻擊 3 輪；每 10 秒 -14.5～-18.1 分貝，同時串流最多 4 條，結束後 0 條。錄影 `.wine-work/videos/ft-v839-desktop-battle-20261225.webm`。
- 轉接層檔案、檢查碼與量測腳本在共用筆記夾 `wine-w9-shim/dsound-rev2/`（md5 `66d2822e15a42584ec8771c0c91f99e6`）。
- Diablo 分享版：開場影片聲音與 v838 逐段音量一致；遊戲內聲音在標題當掉修好後也驗證了，見下一段。

### Diablo 分享版標題當掉：已修（分支 `claude/wine-diablo-title`，尚未發布）
- **直接原因**：`storm.dll` 即時產生貼圖程式，`0x15004bb0` 依寬度查跳躍表（只備到 640 寬）再改寫一個跳躍。這裡要畫 665 寬，讀到表外的值，跳到 `0x2020eff0`（字型資料）。
- **為什麼超寬**：標題對話框是 256×203 對話框單位、13 點粗體 Times New Roman。內附字型沒有這個名稱，登錄檔也沒有對應，Wine 挑到 Noto 中日韓字型，字高 25，視窗變 704×634；12-18～20 的紀錄是 640×482。
- **證據**：只把 Noto 從資產清單拿掉（執行器不變）就回到 640×482 且不當；加上字型對應、保留 Noto 也一樣。
- **沒有查到的**：12-20 前後能走到城鎮，但同一份公開資產（58 檔雜湊全同、字型順序也同）配 12-21 的整套舊工具現在也會當。當時本機的資產目錄已不在，無法指出是哪個檔不同。公開資產不用更換。
- **修法**：`WN/web/host_fonts.js` 的 `addOpenSubstitutes`：Times New Roman、Arial、Courier New 對應到同寬的 Liberation。登錄檔已有指定、使用者有本機字型、或字型檔不在時不動。副作用是好的：GLQuake、WinQuake 的啟動小視窗從截斷的「Starting」變回「Starting Quake...」。
- **選單旁露出影片殘影**：遊戲設 640×480，但主視窗仍是 1024×768。ddraw 轉接層版次 19 的 `fit_main_to_mode`：全螢幕遊戲跳出自己的對話框時，把主視窗縮成模式大小（只做一次；沒有對話框的遊戲不會走到）。
- **驗證**：頁面路徑 185 秒，標題 → 選單 → 建角色 → 74 秒進城鎮 → 走路，全程有聲音，健康檢查通過。
- 未查明：修字型後的第一輪（還沒縮主視窗、名稱輸入錯誤的對話框開著），約 178 秒起頁面沒有回應、測試逾時；之後沒有再出現。

### 回歸怎麼跑
- `WK=<執行器> BASE=<基準標籤> bash WN/tools/regress_games.sh <標籤> wq glq glide cube7 cube8 cube9 dia ft`。每項都做健康檢查（`run_health.js`：例外、提早結束、最後 15 秒沒有新畫面、忙碌比例過低），`wq`／`glq` 再逐格比對（`cmp_frames.js`，多跑的尾段不算差異）。`run_health.js` 也能讀頁面路徑的 `ev.json`。
- GLQuake 先前「2 格不在基準內」：是主控台多印幾行字，因為那輪跑得比基準遠，之後的執行以相同雜湊重現。90 秒仍只到載入模型的主控台。
- **GLQuake 3D（缺貼圖是 12-22 第一版轉接層就有的，和 v834 的 Direct3D 顯示卡路徑無關）**：
  - `opengl_shim.c` 貼圖表原本 16 格，第 17 張起綁不到；改成 4096 格（`TEX_MAX`，`tex_find` 用雜湊捷徑）。
  - 穿過視點平面的多邊形沒有裁切，除以負的 w 後翻到畫面中間變成大片暗色；改在 `near_clip` 先切。線段還沒做這一步。
  - 貼圖、顏色、霧沒有透視校正；軟體路徑逐點除、轉送路徑多帶 w（清單版本 3，兩端代號 `0x46414733`；`0x46414732` 是 Glide 的，曾撞號而全黑）。
  - `gfx-idiom/gl_forward.js` 的 `createGlHost` 由 `web/worker_entry.js` 掛上，預設開；`WINE_GL_GPU=0` 關閉；沒有 WebGL2 時自動走軟體。`WINE_GL_STATS=1` 每 5 秒印 `GLSTAT`。
  - 快速路徑：`glBegin` 查一次狀態（`fw_begin`），之後每個頂點只抄 10 個字；轉換、裁切、剔除、三角化在 `gl_forward.js` 的 `rawPrim`。產品路徑 demo1 前 313 格由 96 秒降到 42 秒；遊戲自己測得 969 格 83.4 秒、11.6 格／秒（含首次翻譯），熱起來約 18～20 格。
  - **直接顯示**（分支 `claude/wine-gl-present`，轉接層版次 3，兩端代號 `0x46414734`）：`wglSwapBuffers` 送指令 8（視窗、位置），宿主把畫布直接交給頁面（和 ddraw 同一條 `gui_bitmap` 路），不再讀回。程式呼叫 `glReadPixels`、退回軟體、換內容時才用指令 9 讀回（`fw_sync`）。`WINE_GL_DIRECT=0` 關閉。
    - 只有最上層、可見、沒有子視窗、客戶區和畫面同大的視窗才直接顯示；其餘照舊讀回。
    - 疊畫：直接顯示期間看到這個視窗有 GDI 更新，就退回讀回 30 格，再犯就加倍（`createDirectGate`）。照舊路的最後一格由 Wine 晚幾十毫秒送出，所以切換後 250 毫秒內放過一筆；一開始沒放過，結果幾乎永遠退回。
    - 限制：從視窗裝置內容抓圖（`BitBlt` 自己的視窗）會抓到舊畫面。
    - 驗收程式 `WN/tools/opengl-shim/present_test.c`（`build_present_test.py`）：每 16 格在換頁前後各核對一次 `glReadPixels`；加參數 `gdi` 會每格疊字。
    - 整段 demo1（遊戲自測 969 格，順序 舊→新→新→舊，處理器平均總負載 68～72%）：舊 113.5、109.7 秒，新 97.7、94.8 秒，約快 14%。宿主繪圖時間每次送出 舊 10.8、12.1 毫秒，新 3.2、2.1 毫秒。
  - 轉接層版次 2：md5 `0f0b198f61599dc5a23f4b7a0e3d5990`，檔案在共用筆記夾 `wine-w9-shim/opengl-rev2/`。
- **視窗銷毀通知**：12-18 誤刪，關掉的對話框一直留在畫面上。已在 `unix_host.js` 補回（`gone`），同時停止補送已銷毀視窗的畫面（`forgetGuiSurface`），頁面也不再替它重開視窗。改這裡時要看頁面紀錄 `ev.json` 的 `gui` 開關順序，截圖看不出多開的視窗。
  - 會讓整個程式退回軟體的情況：樣板緩衝、多重貼圖、立體貼圖、畫線或畫點。
- 回歸：`glq` 200 秒、`glqp` 走產品頁面路徑（`WN/tools/page-run`）；兩項都要 `--min-3d=20`（立體畫面格數夠、立體三角形八成以上有貼圖）。
- **Diablo 城鎮亮度正常**：畫面每一點的顏色都在原版 `levels\towndata\town.pal` 裡（100%），原版 `town.cel` 的圖塊也逐點相同；沒有套用任何亮度調整。城鎮本來就這麼暗。
- **v839 戰鬥錄影前 96 秒無聲不是問題**：0～33.6 秒是載入（影片沒有畫格，按格數取圖會錯位）、33.6～88 秒停在設定頁、之後 6 秒是無聲的片頭標誌；`bgm01` 第 0 秒對到錄影第 96.28 秒（相關 0.987）。戰鬥從第 149 秒開始。
- `ft` 用 `SAMPLER_INPUT_SCRIPT` 送 Enter（22、40、50 秒），75 秒走到標題的讀取進度畫面；用 `SAMPLER_SCRIPT` 送的 Enter 會停在啟動設定頁。
- 模擬鎖改放擁有者檔，只移除自己建立的。

### 開場影片音樂慢（分支 `claude/wine-gl-present`，dsound 轉接層版次 3）
- **原因一（每次都有）**：這類串流是先填滿整圈，再於播放位置後面補資料；舊轉接層只送「已經播過」的部分，第一次輪詢前什麼都沒送，整首就固定晚 0.2～0.3 秒。改成把已填好的部分提前 0.4 秒送出（`emit_lead`）；停頓超過提前量就跳過同樣長度，保持同步。
- **原因二（頁面忙時偶發）**：聲音訊息在頁面排隊，晚到多久整首就晚多久（遇過 0.6 秒）；頁面原本只切掉晚到 2 秒以上的。改成比該播時間（`due`）晚 0.15 秒以上就切掉過時的開頭（FA 的 `cdAudio`）。
- **量法**：`WN/tools/av_offset.py` 從錄影比對。錄影檔本身聲音偏晚約 0.15～0.2 秒（和同一輪的頁面時鐘比），所以看新舊差，不看絕對值。
- **限制**：整圈填滿後循環、之後從不再 `Lock` 的靜態音效會先響約 0.4 秒就停（原本完全沒聲音）。

### 中斷點（2026-12-26，使用者重開機；`claude/wine-gl-present` 未完成驗證，等領導通知再續跑）
- **音樂數字**（`av_offset.py` 錄影值，準時約 0.15 秒）：頁面人為停 0.6 秒，修正前 0.689、0.349；修正後（舊門檻 0.25 秒）0.241、0.372；不停頓 0.130、0.351、0.149。修正前第二輪工作執行緒自己也停約 0.9 秒，不能直接比，所以校正有效還沒有證明。之後門檻改成 0.15 秒、留 0.05 秒，**改後一輪都沒量**。
- **不停頓時新舊差**（頁面時鐘，第 85 格）：舊晚 0.28、0.24 秒；新早 0.02 秒、另一輪晚 0.80 秒（即原因二）。
- **回歸**（`wS3.js`，標籤 `glpres`，基準 v841）：健康檢查通過 glq、glqp、glide、wq、cube7、dia；wq 逐格相同（同序 68）。
- **glq 逐格比對沒過，原因未查**：基準 794 格、新 1270 格，第 136 格起不同，前段有 191 格基準沒見過。要先查清楚（是直接顯示的雜湊取法或格數分段不同，還是畫面真的不同）才能發布。
- **還缺**：ft 回歸（輪到前就停掉，作廢）、Diablo 音樂新舊各一輪（`dm_wN9`、`dm_wS3`）、新門檻重測（停頓三輪 `tu_*`、對照兩輪 `to_*`、不停頓三輪 `tv_*`）、產物重建。
- **續跑**：腳本與執行器在 `.wine-work/w9-resume/`（原在暫存區，路徑寫死；暫存區若被清掉，先把整個資料夾內容複製回 `E:/Temp/claude/s/035578681886/scratchpad/`，兩個轉接層檔分別放 `ogl6/`、`ds1/`）。
  1. 在 WN 下：`WK=<暫存區>/wS3.js BASE=v841 bash tools/regress_games.sh glpres ft`
  2. `bash <暫存區>/dplay2.sh dm_wN9 wN9.js 175`，再 `dm_wS3 wS3.js`；`ev.json` 的 `pcmSec` 是每條聲音送進頁面的秒數，看有沒有切過頭。
  3. `q10.sh` 會等 `q9.log` 出現 `FIN9`，先刪掉那一行再跑；結果用 `tl.py`、`av_offset.py` 看。對照輪用建置樹（`fa50172ca`）的頁面，跑完前不要更新建置樹。
  4. 全過後重建產物（`embed.py`、`buildw.sh`）、推送、回報。

### 量測（i5-2320＋GT 720，計時版執行器，462 秒，順序 新→舊→舊→新）
- GDI 寫字免讀回：讀回 63.5、64.9 秒 → 0.1、0.1 秒；對話段 35.1、34.7 → 25.7、23.1 毫秒／格；420～460 秒段 52.5、48.7 → 42.1、40.7 毫秒／格。真遊戲 10,497 次寫字與原做法整張比對 0 差異。
- 顯示卡與軟體（v834 前量，特效段）：78.6、102.8 對 142.3、145.0 毫秒／格。
- 直接掛載：打指令到第一格 12.3、12.3 秒，整包載入 18.2、14.6 秒；特效段區塊命中率 98.2%，每秒約 5 次往返、共等待約 8 毫秒。
- C 槽保存對啟動的影響（小型主控台程式）：約 0.1 秒以內。
- 軟體退回路徑（關顯示卡、整包載入，毫秒／格）：後兩輪可比，v833 對新版：145～190 秒 29.1 對 22.6、262～380 秒 61.6 對 53.7、420～460 秒 84.2 對 74.5。開始前負載不同（v833 那輪 100%、新版 18%），所以只能說沒看到變慢，不能說變快。前兩輪走到不同劇情，只有 145～190 秒可比（新 23.1、v833 28.8）。
- 未解：上述第一輪（新版、軟體路徑）頁面在 264.9～433.9 秒之間沒收到任何畫格，之後一次湧出；工作者一直有在跑，渲染程序記憶體尖峰約 7.3 GB。原因未查明。

- 頁面人為停 60 秒（整包載入、開場影片；渲染程序記憶體）：關顯示卡 2,117 → 最高 2,415 MB，未消化畫面最高 129 MB，合併 2,873 格；開顯示卡 2,150 → 2,369 MB（之後整輪尖峰 2,629 MB）；上限放寬當對照 2,154 → 3,403 MB，未消化畫面 1,266 MB。恢復後 5 秒內聲音排隊 0.33～0.39 秒（停前 0.28～0.29）。關顯示卡那輪每格和工作端整面比對，停前 1,282、恢復後 2,082 次都相同。直接掛載時工作執行緒約 2 秒後會跟著停（讀檔要頁面回應），測不到上限。
- 桌面驗收（v837 內容、本機資產）：第一格 12.7 秒、遊戲視窗 15.2 秒，標題、下雪、新遊戲、聲音正常，真實資料夾只有 `ft.log` 變動，無殘留行程。

### 設計與檔案（WN＝`renderer/src/winewasm/wine-native`、T＝`renderer/src/terminal`、FA＝`renderer/src/floating-assistant.js`）
- **直接呈現**：`WN/raster_host.js`（指令 SRAY／SRAC／SRAK／SRAP／SRAD／SRAX）、`WN/raster_webgl.js`；產品預設 `WINE_RASTER_GL=lazy`＋`rasterPresent`，設定 `terminal.wineRasterGl` 或終端機 `export WINE_RASTER_GL=0` 關掉。
- **宿主旗標位址**（客體 `0x00f011xx`）：98 Glide、90 GL、9c 光柵、a0 整批、**a4 影片解碼**、a8 同步自報、ac 退回原因、**b0 顯示卡**。舊版把顯示卡旗標放 a4，每個時間片把影片解碼旗標清 0，影片不播、沒有聲音；`raster_host.test.js` 會檢查位址不重複。
- **GDI 寫字免讀回**：`tools/ddraw-shim/lazy_text.inc`。畫面只在顯示卡上時 `GetDC` 先不同步，改攔主程式匯入表：透明的 `ExtTextOutA`／`TextOutA` 做成濃度圖，由顯示卡照實測的混色表畫（指令 `SRAT`，`raster_webgl.js` 的 `text`）；其他會碰像素的匯入函式一律先同步。混色表是對 64 種底色實際畫出來的，不靠公式。驗證版：建轉接層時定義 `LAZY_VERIFY`，每次寫字都和原做法整張比對，標準輸出印 `LV 次數 不同次數 不同像素 走退路`。
- **未消化量上限**：`WN/page_flow.js`。頁面每處理一則就用共享記憶體回覆（`msg.flow.sab`；沒有就用 `flow_ack`）。超過 128 MB 或 1,000 則改成合併（`gui_frame` 帶 `over:true`，沒更新的像素透明，頁面用 `drawImage` 疊上）；聲音依「該播的時間」丟掉過時的，停住結束後 3 秒內超前 0.35 秒以上的不送。停住紀錄：終端機一行、`session.wineStalls`、`localStorage['fa.wineStalls']`（20 筆）。測試用 `export WINE_FLOW_LIMIT_MB=`。
- **系統字碼頁**：`WN/exe_locale.js`。對話框、選單、字串表都是同一種中日韓語言的程式才換（`export WINE_LANG=zh_TW` 可指定，`en_US` 關閉）；`setlocale(LC_CTYPE)` 回這個地區，Wine 就用對應字碼頁。**同時要改 `user.reg` 的 `Codepages`**，否則 win32u 會重寫 SystemLink，中文全變方框。
- **行首方框**：台灣版對話用的是 Shift-JIS 全形空白 `0x8140`，在 cp950 是造字區 U+EEB8；`patchBig5Space` 只在記憶體裡改這一碼。
- **編輯框的中文**：Uniscribe 不走字型連結，漢字固定找 SimSun；`user.reg` 加 `Software\Wine\Uniscribe\Fallback` 指到 Noto Sans CJK TC。
- **實際時間**：`clock_gettime(CLOCK_REALTIME)` 以前回單調時鐘，程式看到 1970/1/1。
- **魔法少年存檔**：戰鬥輪到玩家時按 Esc（選取中要多按幾次）叫出選單 →「儲存進度」→ 選格 → Enter。寫進遊戲資料夾的 `save.dat`；進戰鬥時也會自動存。標題「讀取進度」讀回。
- **魔法少年戰鬥操作**（自動化用）：Enter 開單位選單（第一項「移動」、第二項「攻擊」）；選目標時同時按兩個方向鍵才走對角格，有時會走兩格，要看圖確認；Esc 開系統選單，「結束本回合」是倒數第二項，確認框預設「是」。按鍵約 1～2 秒才反映，偶爾漏一次，每步先截圖再按。
- **改名保護**：`CowSync` 有寫入沒成功（`blocked`）或大檔還在等（`wait`）時，不送任何刪除；`fapfs_core` 的 `flush` 同樣先寫後刪。
- **缺 DLL 提示**：`WN/missing_dlls.js`。
- **直接掛載**：`WN/mount_provider.js`（`MountProvider` 讀、`CowSync` 寫回）、`T/fapfs_transport.js`（`MountPort` 頁面端、`ChannelBackend` Wine 端，頁面從不等 Wine）。`export WINE_MOUNT=0` 改回整包載入。4 MB 以上還在寫的檔案停一輪或滿 30 秒才存。
- **永久保存**：`T/private_fs.js` 的 `PrivateStore`（opfs／idb／fap／memory，分區 `work` 與 `c`）；`/work` 由 `TreeMirror` 在每個指令結束寫變更，沒改過的內建範例不存（所以開啟時一定是目前版本）；C 槽由 `CowSync` 每秒檢查；登錄檔只存變更（`WN/reg_journal.js`，旁聽伺服端請求；`wsrv.wasm` 不存檔，宿主每次加的字型／光碟／影片修補不會進紀錄）。揮發性機碼與改名機碼不記。`export WINE_PERSIST=0` 這次不用。
- **同時執行**：C 槽用 Web Locks，第二個 Windows 程式讀得到、變更不保存並提示。
- **sync／fs-reset**：FA 的 `_terminalSyncExamples`、`_fsResync`、`_fsFactory`、`_fsMove`、`_terminalFsReset`（指令）、`_bindTerminalFsUi`（設定頁）呼叫同一組函式。`FaPrivFs.guard` 在最底層擋 `/mnt` 與連結；存在 FAP 時 `wipe` 一律拒絕。
- 決定（未另問）：`sync` 的強制更新範例用 `--force-examples`，因為 `--force` 已經是「覆蓋真實資料夾」；`fs-reset --factory` 只清 C 槽與登錄檔並把範例換回原版（先備份），要連 `/work` 一起清才加 `--all`；都要 `--yes`。換存放位置時舊的那份不刪。

## 3. 待辦
1. （完成）戰鬥無聲：v839 已發布，桌面驗收通過。
2. Diablo 修正待領導發布；ddraw 轉接層版次 19 的檔案在共用筆記夾 `wine-w9-shim/rev19/`。
3. （程式已提交，未完成驗證）開場影片音樂慢：見第 2 節「開場影片音樂慢」。
4. 翻譯器線：把上面那一格從約 1.1 秒降下來（首次翻譯的成本、解譯時每步呼叫 `fpuMirrorIn`），偏暗就不會觸發。數據在共用筆記夾 `wine-ft-dark-hitch.md`。
5. 未查明：v837 前頁面停住 169 秒只出現一次；下次會留下停住紀錄。
6. 建議（未做）：D3D8／D3D9 立方體約 1.3 fps，還沒接顯示卡。

## 4. 工作方式
- **搜尋與背景行程守則（領導轉達，使用者反映背景 find／grep 拖慢電腦，2026-12-25）**：
  1. 不對整個版本庫、`.wine-work`、暫存區根目錄或整顆磁碟做遞迴 find／grep／du。先從本檔或程式碼路徑推出位置，只搜明確的小資料夾並加檔名條件；找追蹤中的檔案用 `git grep -- <路徑>`。
  2. 搜尋不放背景，加 60 秒內的 timeout；工具逾時後確認子行程真的結束，沒結束就停掉自己開的那個。
  3. 計時量測進行中不做任何搜尋，也不跑 git 或影片分析。
  4. 每次結束回合前用 Win32_Process 確認沒有留下自己的 find、grep、git 或測試行程（排隊腳本除外）。
  5. 排隊腳本等標記用 shell 內建比對（`[[ $(<檔) == *標記* ]]`），不要反覆開 grep。
- 工作樹 `wine-gpu-fs-w9-0eb5af`（主）、`wine-gpu-fs-w9-build`（建置與可合併分支）。**每個指令先 cd 到對的工作樹。** FA 的內嵌區塊改來源再重嵌（`scripts/embed-code-ui.js` 已含 `PRIVFS`；暫存腳本 `embed.py` 只重嵌相關四塊）。
- 轉接層：`tools/ddraw-shim/build_ddraw_shim.py <輸出>` → `tools/embed_one_shim.py <dll>`（版次自動加一）。編好的檔與檢查碼放共用筆記夾 `wine-w9-shim/`，由領導上傳。
- 模擬前取 `D:/Downloads/muse-wine-worker/.wine-work/SIM.lock`，一輪一次；量測不與別的測試並行，建置也要持鎖。
- 不推主線、不發布；不碰 `x86_*.js`、`x87.js`、`opt_registry.js`、`m0_run.js` 翻譯器部分；不用裸 `git stash`；遊戲檔、影片、截圖不提交；只停自己開的行程。
- 開真桌面視窗前先通知領導；用獨立使用者資料目錄與換過的連接埠；遊戲用 `.wine-work/games` 的複本。
- 提交署名 `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`。沒量到寫「未量」，不猜原因。

### 測試
- `node`：`T/private_fs.test.js`、`T/fapfs_core.test.js`、`T/wine_load.test.js`、`T/wine_run_message.test.js`、`T/terminal_hang.test.js`、`T/terminal_input.test.js`、`WN/mount_provider.test.js [遊戲資料夾]`、`WN/reg_journal.test.js`、`WN/raster_host.test.js`、`WN/host_shims.test.js`。（`terminal_fastpath`、`terminal_progress` 在 v833 就失敗：抽方法的清單過期，不是這次造成。）
- `electron`：`T/terminal_fs.test.js [--file]`（六段、每段重新載入）、`T/fapfs_backends.test.js [--file]`、`WN/tools/raster-replay/runtime_gl.test.js`、`WN/tools/persist-probe/persist_main.js <exe> <資產> <opfs|idb|fap>`（真 Wine，要取鎖）。

## 5. 使用者原話（逐字）
- 2026-12-23：「接下來請持續完成，直到可以達到正常運作，順暢的目標。包括魔法少年、diablo , winquake, glquake, diablo 2, half life-uplink 要讓裡面認得d3d, opengl, 並讓不支援3d的，可以用ddraw/d2d的優化去改寫，來達到順暢繪圖的目標 要有錄影 要有進步的報告，每次進步都要commit, push, deploy」
- 2026-12-24：「我希望我們的wine可以做到掛載fap」「一起做」「我希望可以私有檔案系統, fap, indexdb, terminal的configure跟終端機要有一個重置檔案系統的，用來跟上最新的狀態」「例如examples可能當時是舊的  可以重置，或透過 sync指令」「fap的不要刪  重置只重置terminal裡面的虛擬檔案系統」「如果每一次的繪圖都這麼忙  runtime可以做到定期累積繪圖指令送出?」「立方體的測試可以讓他越快越好嗎」
- 2026-12-25：「啟動一個opus來把他完工」

## 6. 交接程序與陷阱
- **本機資產不等於公開資產**：測試都用 `.wine-work/assets/wine`，發布版下載的是公開那份，兩份清單要比對；驗收至少有一次用預設網址。
- 到門檻：更新本檔、提交推送、SendMessage 給領導 `HANDOFF READY - <task> - <doc> - <commit> - <next todo>` 後停。
- **刪除與改名重開後還原（已修）**：伺服端用 `realpath` 記檔名，只在覆蓋層裡的子資料夾回「找不到」就沒有檔名可用；加上同一檔案開檔與查狀態的 inode 不同（`dosdevices/c:` 與正規路徑各編一號），關檔時不執行刪除。`wsrv.wasm` 匯入了 `rmdir`、`link` 但宿主沒實作，一呼叫就丟錯，已補。掛載的遊戲資料夾同樣受影響。
- 改 `wsrv_host.js` 的檔案操作後一定要跑 `persist_main.js` 三種後端：假的檔案層測試測不到伺服端行為。
- 模擬鎖是輪詢搶的，別條線會插隊；量測排進同一支背景腳本，不要多支互搶。
- 網頁版延遲載入（`FaLazy`）是全域取值函式，`typeof FaPrivFs` 就會同步載入，不必先等待。
- D3D8／D3D9 立方體新舊都約 1.3 fps（自有的軟體轉接層，這次沒動）。

---
# 舊文件（第五、六棒；規格原文在第 4 節）

# 交接：Direct3D 由顯示卡畫並直接呈現＋桌面版可玩（第五棒 → 第六棒）

## 1. 開場提示
ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。讀本檔全部，跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與正在做哪一項。分支從 `claude/wine-d3d-present-w5-7ef9f9` 的最新提交切出（工作樹起點不含它就併進來）。回覆繁體中文，最後一行 `WALLS:`。

## 2. 現況
分支 `claude/wine-d3d-present-w5-7ef9f9`（已推 `github`，未合併、未發布）：
- `7200fa023` 併入 `github/desktop-app` `ca26e1b0b`（v828）；併後 `runtime_gl.test.js`（GT 720，含內容遺失退路）與 `recorder.test.js` 通過。
- `4d19f1461` 整包載入遊戲資料夾＋虛擬光碟（`_wine*` 方法、`WINE_CDROM`／`WINE_CDROM_ISO`／`WINE_CDROM_AUDIO`、`terminal.wineMaxLoadMB` 預設 1536、`shims.js` 對 SharedArrayBuffer 檔案不複製）。測試 `renderer/src/terminal/wine_load.test.js`；真實遊戲 619 檔 377.8 MB 經目錄把手與沙盒檔案系統兩條路 sha256 全一致。**桌面版尚未實跑遊戲。** 使用者後來定案改為直接掛 FAP（見第 4 節），這段載入碼留作「沒有 SharedArrayBuffer 時的整包退路」，超限訊息要改成列出檔名與大小。
- 真桌面版（i5-2320＋GT 720，額度兩次已用完，再開要先告訴領導）：D3D7 立方體畫面正確且走直接呈現；最小化、改大小、移動、蓋 zenity 對話框、關閉後終端機正常。
  每格約 10 秒（第一次 0.1 fps；第二次畫格時間戳 24.3／39.0／50.9／65.4／74.6 秒）。第二次的 `--disable-3d-apis` **沒有**擋住工作執行緒的 WebGL2（畫格仍是 `gui_bitmap`），所以真桌面版的軟體退路未驗。

## 3. 慢因調查（第五棒做到這裡）
- 程式事實：產品端 `_terminalRunPe` 送出的 `run` 訊息沒有 `jit`；`web/worker_entry.js:449` 翻譯器預設關閉；`tools/x86_sampler.js` 第 24 行註明「Wine 執行期目前沒有開 JIT」。離線量測都用 `SAMPLER_JIT=1`。gl-run 另外開了 `WINE_COOP_PTHREAD=1`、`WINE_COOP_SLEEP_YIELD=1`，產品端也沒帶（終端機只轉 `WINE_RASTER_GL`）。
- 隱藏視窗量測頁（暫存資料夾的 `bench/`，已複製到共用筆記夾 `wine-d3d5-scripts/`）：發布版 `FA_WINE_CONSOLE_SRC`＋產品端相同的 `run` 訊息跑 `cube_d3d7.exe` 30 秒，四組（即時輸入開／關 × 顯示卡／軟體）都是數秒到十幾秒一格；`Atomics.wait` 呼叫 0 次、`WebAssembly.Module` 只建 4 次（約 15–20 ms）、繪圖累計 41 ms。→ 耗時不在等待、翻譯編譯、繪製。（第一批量測與建置重疊，數字只看趨勢。）
- 下一步（量測已排隊或已出結果，見本節末「量測結果」）：只加 `jit:true` 重量。若證實：在 `_terminalRunPe` 的 `run` 加 `jit`（建議預設開、終端機 `export WINE_JIT=0` 關），把終端機 `export` 的 `WINE_*` 傳進 `env`（注意 `worker_entry` 只判斷字串真假，值 `0` 要濾掉），協作執行緒兩個開關是否預設開要用遊戲實測決定；改完跑 `regress.sh` 與一次遊戲。
- **已證實**（i5-2320＋GT 720，`cube_d3d7.exe`，量測頁、產品端同樣訊息）：顯示卡路徑關 `jit` 8423／8215、開 `jit` 298／313 毫秒／格（各兩次 45 秒）；軟體路徑開 `jit` 360／335 毫秒／格，關 `jit` 30 秒只出 2 格（兩格相隔 11.1／10.8 秒）。
- **已修、待領導核對發布**：分支 `claude/wine-product-jit-on` `090051544`（從 `github/desktop-app` `ca26e1b0b` 開，只含 `_terminalRunPe` 的 `jit`＋測試 `terminal/wine_run_message.test.js`，已推）。本顯示卡分支**還沒併入它**，第六棒先併。
- 該分支建置版驗收：主控台 `hot_bench.exe` 結束碼 0（用主線 v828 執行器跑，同大小）；WinQuake 開 `jit` 45 秒 72 格、畫面進到展示片段（目視正常，無同格參考）；載入畫面開／關 `jit` 的 PNG sha256 相同；立方體開／關畫面目視正常；翻譯快取第一次首格 7.0 秒、第二次 5.7 秒（預載 686 筆）。
- 協作執行緒開關／不送 `screen` 的對照（基準 298／635、協作 304／831、不送 screen 869／1095）**標為不可用**：起伏原因未知（時間戳顯示 base2、coop2 在建置開始前就結束，不能歸給建置）。立方體不需這兩項即可跑；遊戲是否需要協作開關未驗。
- 待查（第六棒，不要猜）：早先單輪軟體路徑 1080 毫秒／格（`r-1-0-jit.json`），後來同條件 360／335；無 WebGL2 那組 409。起伏原因未知，量測時記處理器占用。
- 翻譯器線接手立方體穩定後的速度改善。

## 3.5 顯示卡線第一項實作（領導 2026-12-24 指定，排在第 4 節之前；第五棒未做、下列讀碼與取樣未經第五棒核對）
立方體慢的位置（翻譯器線取樣＋領導讀碼）：
- 翻譯器線量測：約 260–300 毫秒／格，翻譯碼占 57%，幾乎都在 ddraw 轉接層，其中 `dev_tri_raw` 37.5%。
- 第五棒的 `raster` 紀錄 `batches 63／tris 756／frames 62`＝每格只有 1 批 12 個三角形交給宿主（方塊）；HUD 文字那批沒交出去。
- 讀碼：`cube_d3d7.c` 的 HUD 設 `COLOROP=2（SELECTARG1）、COLORARG1=0（DIFFUSE）`。`ddraw_shim.c` 的 `dev_tri_fast` 在 `op==2` 只接受 `a1==2（貼圖）`，`op==3` 只接受 `a2==2`，其餘 `return 0`，於是 `dev_batch` 失敗，數百個小三角形逐個在客體畫。
修法方向：`op==2 且 a1<=1`、`op==3 且 a2<=1` 視為只用頂點色；透明度若仍取自貼圖要正確保留或退回，不可忽略。
同時要做：
1. 退回原因統計（哪個條件、幾批、幾個三角形），輸出到 `raster` 紀錄。
2. 差分測試：修改前後畫面逐像素一致；涵蓋 SELECTARG1／2 × 貼圖／頂點色 × 透明度來源。
3. 立方體開／關各兩次；再用統計查魔法少年特效段有無同類退回，沒有就如實寫「對魔法少年無影響」。
軟體與顯示卡兩條路徑都有效，做成可獨立發布的小修正。

## 4. 新需求（領導轉述使用者定案，順序固定）
順序：（慢因已結案）→ **FAP 掛載** → `sync`／範例更新 → **永久保存與三種後端** → 重置。下面是領導訊息的要點，不可縮水。

使用者原話（2026-12-24）：「桌面版打不開?怎麼處理」「要傳送進去還是fap可以處理?」「我希望我們的wine可以做到掛載fap」「目前虛擬檔案系統是記憶體嗎，還是可以讓他是基於persistentstorage / indexdb?」「一起做」「我希望可以私有檔案系統, fap, indexdb, terminal的configure跟終端機要有一個重置檔案系統的，用來跟上最新的狀態」「例如examples可能當時是舊的  可以重置，或透過 sync指令」「fap的不要刪  重置只重置terminal裡面的虛擬檔案系統」

### 4.1 wine 直接掛 FAP
1. 在 `/mnt/<label>/…` 執行 `wine FT.exe`，FAP 資料夾（含子資料夾）直接是 wine 磁碟目錄，不整包複製；光碟資料夾也能用 FAP 掛成虛擬光碟（`__faVirtualCdrom`／`virtual_media.js`）。
2. 重用 `terminal/fapfs_core.js`＋`fapfs_transport.js`（SharedArrayBuffer＋worker）同步後端，不另寫。**先查證** wine worker 直接接它會不會互相等待卡死，查清再動工。
3. 加預讀；現有快取 1 MB 區塊最多 128 塊（128 MB），`game01.dat` 172,021,998 位元組會一直淘汰重讀，wine 掛載要自有額度並量命中率。
4. 目錄列表、stat、「找不到」在 wine 執行期間快取（遊戲放魔法會反覆找不存在的散檔）；自己寫、增、刪要正確失效。
5. 寫入沿用既有寫回與衝突檢查，不繞過 FAP 唯讀權限；測試用遊戲複本或唯讀授權，原遊戲目錄不可寫。
6. 沒有 SharedArrayBuffer 退回整包；超限列出哪個檔、多大。
驗收：619 檔約 379 MB 經掛載讀出 sha256 一致；子資料夾、檔名大小寫不分、大檔隨機讀；記錄啟動時間、特效段往返次數、命中率；桌面版開到主選單（開視窗前先告訴領導）。

### 4.2 範例更新（`sync`）
- 「重新同步」把 `/work/examples` 與內建種子檔更新到目前版本（`FA_PY_EXAMPLES`、`_ensureTerminalFsStore`；先查何時寫入、是否永久保存、升版為何留舊的）。
- 現有 `sync`（寫回 FAP，`fapfs_core.js`）原行為保留；擴充：先寫回，再比內建檔版本，較新才更新，同版不做事（不能拖慢腳本裡的 `sync`）。
- 每個內建檔記錄當初寫入的檢查碼：沒改過→更新；改過→保留並列名，加強制選項才更新且先備份；使用者自增檔永不動；使用者刪掉的 `sync` 不補、重置才補；新版移除的沒改過才刪；舊安裝無紀錄→與已知舊版比對，判不出當改過。
- 印出更新／保留／略過數；Configure 按鈕與 `sync` 共用同一函式。驗收：舊版範例 `sync` 後變新版；六種情況各一測試；既有 `sync` 寫回測試通過。

### 4.3 永久保存（和掛載共用檔案層介面，一起設計）
已確認事實（免重查）：載入上限約在 `floating-assistant.js` 161826 行（`8<<20`、`32<<20`，超過默默略過）；`web/shims.js` 是記憶體 Map；`worker_entry.js` 約 336–388 行每次重建 `/tmp/wineprefix` 與登錄檔並放入 `msg.files`，約 535 行起只在正常結束才寫回；`msg.overlayPersist`／`__wineOverlayExportNow` 有 C 槽匯出還原但終端機沒開，`overlay_bundle.js` 上限單檔 32 MB 合計 64 MB（不適合大型安裝）；翻譯快取已在 IndexedDB（`tcache_store.js`，不要動）。
1. 分工：遊戲／光碟走 FAP；C 槽、登錄檔、安裝程式走 OPFS（worker `createSyncAccessHandle`）；記憶體只當快取。先看 `sql/wasm_vfs.js`、`sql/wasm_worker.js` 的 OPFS 用法。
2. 只存相對內建 C 槽的變更（新增、修改、刪除記號），格式帶版本。
3. 執行中定期寫回，另在關檔與結束寫回；登錄檔也定期落盤。強制終止後重開只能是完整舊版或新版。
4. 兩個 wine 同時：先定鎖定行為（例：第二個唯讀＋記憶體並明確提示）。
5. `navigator.storage.persist()`、空間不足處理；匯出、匯入、重設 C 槽指令（重設要使用者明確下令）。
6. OPFS 不可用退記憶體並提示不會保存。
7. 啟動時的動態登錄檔修補（字型、光碟、MCI）不可累積寫進永久副本。
8. 三種後端 OPFS／IndexedDB／FAP 同一介面、同一套測試；沿用 `fapfs_core.js` 同步後端介面，IndexedDB 用 SharedArrayBuffer＋worker 轉同步、固定大小區塊。存放位置在終端機 Configure 選，預設「自動」OPFS→IndexedDB→記憶體；FAP 只有使用者選資料夾才用。畫面顯示目前實際用哪個，退回要說原因。切後端可搬資料，驗證檢查碼前不刪舊的。
驗收：寫 C 槽檔與登錄值重開仍在；強制終止再開完整；同時執行不損壞；OPFS 不可用正常退回；啟動時間前後對照；用獨立使用者資料目錄。三種後端跑同一套讀寫／重開／強制終止／同時執行測試。

### 4.4 重置檔案系統
- Configure（⚙ 彈出畫面）與終端機指令都要有、呼叫同一函式；先查有沒有現成重置功能，有就擴充；指令名沿用既有命名習慣，`--help` 寫清兩級。終端機設定介面若 `index.html` 與 `floating-assistant.js` 兩份要兩邊核對；`floating-assistant.js` 內嵌區塊改來源模組再重嵌。
- 「重新同步」（預設）：寫回未存變更、清 stat／列表／找不到／內容快取、重掛 FAP、內建檔換目前版本；保留使用者檔案、存檔、登錄檔、安裝程式。寫回失敗或衝突就停下列出。
- 「恢復原始狀態」：清 C 槽與登錄檔變更；要再次確認、列出刪什麼與大小、先提供匯出。wine 執行中兩級都先要求結束程式。
- **硬性界線**：重置只作用於終端機內部虛擬檔案系統，絕不刪改任何 FAP 內容。`/mnt/<label>` 在刪除／改寫最底層就擋掉，指向 `/mnt` 的符號連結不跟進去。C 槽若使用者選存在 FAP，重置也不刪該資料夾（提示自行處理或換新的空白 C 槽）。範例路徑實際在 FAP 時不更新不刪，只列出略過。記憶體中的 FAP 快取與掛載可清掉重建。
- 驗收：重置與 `sync` 各路徑（含符號連結、C 槽在 FAP）前後 FAP 資料夾清單與檢查碼完全相同（寫回測試除外）；外部改 FAP 檔後重新同步讀到新內容；重新同步前後使用者資料檢查碼不變；Configure 與指令結果相同。

## 5. 其他未做（原簡報）
1. 用墊片修訂 14 跑遊戲，確認開場 `Surf_Blt` 讀回歸零；對話段 `GetDC` 整面讀回（第四棒量約 11 ms／格；先用 `opts.splitWait` 分等待與搬資料）。
2. WinQuake／Diablo 回歸：腳本已備好 `regress.sh <base|new>`（比 `github/desktop-app` 與本分支兩版 `FA_WINE_CONSOLE_SRC`，用 `extract.py` 抽出），**尚未跑**。Diablo 有既有 `0xd6`。
3. 同一段劇情新舊交替各兩次量純特效段毫秒＋截圖；第四棒那 45–60 ms 額外節省原因仍未知。
4. 合併建議：慢因已結案，顯示卡分支要先併 `claude/wine-product-jit-on` 再重量顯示卡／軟體差距。

## 6. 工作方式與陷阱
- 不改翻譯器線的 `x86_jit.js`、`x86_subset.js`、`x87.js`、`x86_sampler.js`、`m0_run.js`。
- 絕不讀不提交 `desktop-app/builtin-secrets.json`；原遊戲目錄唯讀；遊戲檔、影片不提交；不安裝套件、不刪 node_modules；只停自己開的行程。
- 模擬鎖 `D:/Downloads/muse-wine-worker/.wine-work/SIM.lock`（`mkdir`／`rmdir`），翻譯器線優先；常要等數分鐘，用背景指令排。
- 工作樹子模組沒初始化（不是缺檔）：嵌入時 `FA_GPGPU_DIR=…/desktop-app/renderer/src/gpgpu FA_STUDIO_DIR=…/renderer/src/studio-lib`（指主工作目錄）。嵌入會順手改到 `FA_STUDIO_LORA_DATA`，用 `keep.py` 還原。
- `build-assistant.js` 要數分鐘，放背景跑（被切斷會讓 `web-lazy/` 半途缺檔）；要 `NODE_PATH=D:/Downloads/videos-嗨投資-desktop-app/desktop-app/node_modules`。
- 桌面版驅動：`main.js` 有 `FA_DEBUG_EVAL_FILE` 掛鉤（`window.fa`、`fa._createTerminalForAI`、`fa._runTerminalCommand`）；`FA_BROWSER_CONTROL_PORT` 換埠、`--user-data-dir` 獨立；Wine 資產用本機 http 供應（`terminal.wineAssetsBase`），不要下載。腳本在共用筆記夾 `wine-d3d5-scripts/`。
- 量測頁的伺服器可能抽到瀏覽器禁用埠（`ERR_UNSAFE_PORT`），重跑即可。

## 7. 使用者原話（歷次）
- 「繪圖加速還沒接上去?」「絕對不會有什麼顯示卡的問題」「我們不要軟體光柵  要讓runtime jit把idiom抓出來動態改寫做dynarec 去改寫成openg或d3d」
- （2026-12-22）「就像即使是跑half-life uplink 在wine on wasm，也要錄製/trace出繪圖，然後改寫。甚至要做到一個橋接driver讓wine那層認為裝置支援d3d, opengl」
- （2026-12-23）「接下來請持續完成，直到可以達到正常運作，順暢的目標。包括魔法少年、diablo , winquake, glquake, diablo 2, half life-uplink 要讓裡面認得d3d, opengl, 並讓不支援3d的，可以用ddraw/d2d的優化去改寫，來達到順暢繪圖的目標 要有錄影 要有進步的報告，每次進步都要commit, push, deploy 碰到reset limit必須寫好handoff, commit, push 接下來都要自動產生接手的任務，不要特別過問」「可以讓他寫好交接後，自己寫，撞到compact的位置也寫交接」
- （2026-12-24）「為什麼會得到認為是顯卡壓力大的猜測? 這台在很早期很爛的顯卡可以100fps」「如果每一次的繪圖都這麼忙  runtime可以做到定期累積繪圖指令送出?」「兩棒都啟動」「我當年是用amd k6-400mhz跑的  可以順暢執行」「目前他連要做到30fps的畫面長出來再去送給顯卡都沒辦法辦到」「看能不能讓他放魔法找資料夾的事情最小化   因為我們還透過fap串接」「即使沒有fap，全部檔案送進去呢?」「或者這邊應該要做到read ahead」
- 第 4 節另有今天的掛載／保存／重置原話。

## 8. 交接程序
low-context-long-run 的 worker 守則；到門檻改寫本檔、提交推送、傳 `HANDOFF READY` 給領導後停。不自己開工作階段。

## 9. 第六棒（2026-12-24）：整包載入分支做完（桌面版畫面未驗）

### 9.1 第 1 項 `claude/wine-load-tree`（`9a0293d8f`，已推 `github`，從 `f6c074f66` 切，不含直接呈現）
- 內容：`4d19f1461` 的整包載入＋虛擬光碟；超限列檔名與大小（含主控台路徑原本默默略過的 8 MB／32 MB／500 個）；
  **新增根因修正**：原本 exe 掛在 `/.wine-exe`、資料在 `/mnt/…`，魔法少年按「開始」後以結束碼 0 離開。現在 `run` 帶 `exePath`，
  `worker_entry` 把整個遊戲資料夾掛在 exe 旁的可寫覆蓋層，寫過的檔案結束時送回原資料夾（寫回路徑沒有實測過存檔）。
- 驗過（i5-2320＋GT 720，軟體繪圖路徑）：`wine_load.test.js` 真實遊戲 619 檔 377.8 MB 兩條路 sha256 一致；`wine_run_message.test.js` 通過；建置 rc=0。
- 隱藏視窗量測（直接執行產品原始碼的 `_terminalRunPe`；GUI 主機與 FAP 把手是替身；沒帶協作執行緒開關）：
  WinQuake 首次呈現 5.8／9.7 秒，渲染行程峰值 1.12–1.15 GB、全部行程 1.37–1.41 GB，展示片段畫面正確；
  魔法少年送出 `run` 4.9–6.6 秒、首次呈現 11.9–17.6 秒，渲染峰值 2.03–2.16 GB、全部 2.28–2.41 GB，啟動對話框滑鼠點「開始」(187,393) 後到主選單，三個中文選項正確。
- **已知缺口（原因未驗，不要猜）**：主選單背景全黑（舊離線影片 `ft-20261223-f8294004f-title-coop-fullmovie.mp4` 有 Elemental Arts 開場畫面；
  量測頁加協作執行緒開關也是黑的；`WINEDEBUG=warn+mciavi…` 沒有影片警告）；啟動對話框中文是亂碼。
- **真桌面版只開了一次，沒拿到遊戲畫面**：量測包裝漏了 GUI 主機其他方法（「視窗顯示失敗：r.apply is not a function」，是包裝的錯不是產品的錯；已修在腳本，未重跑）。
  當次量到：首次呈現 59.3 秒（遊戲檔經本機 http 串流，不是真 FAP）、全部行程記憶體 3.78 GB、`crossOriginIsolated=false`
  （檔案以複製方式傳給工作執行緒；改用 transfer 可省一份，未做，要處理資產過期重試那條路）。再開需領導同意。
- 腳本：共用筆記夾 `wine-d3d6-scripts/`（`bench2-main.js` 改名 `main.js` 放進 `bench2/`：`electron bench2 <版本庫> <遊戲資料夾> <exe> <輸出> <秒> <截圖秒> <秒:鍵或 click@x@y>`，環境 `CDROM`／`AUDIO`／`XENV`／`SKIP`；`desk-orch.js <輸出>` 跑真桌面版；`embed_con.js <worker.js> --write` 重嵌執行器）。
- 重嵌：`node wine-native/tools/build_web_runtime.js <out>` → `embed_con.js` → `build-assistant.js`。

### 9.2 下一步
1. 領導同意後重跑 `desk-orch.js` 一次（看 `canvas-*.png` 與 `menu.png`；更新提示彈窗會蓋住視窗截圖，以畫布圖為準）。
2. 第 3.5 節 `claude/wine-hud-batch`（尚未改任何檔）。已讀碼確認：`cube_d3d7.c` HUD 設 `COLOROP=2(SELECTARG1)、ARG1=0(DIFFUSE)` 且 `SetTexture(0,0)`；
   `ddraw_shim.c` `dev_tri_fast` 的 `op==2&&a1==2 / op==3&&a2==2` 之外一律退回。修法：`(op==2&&a1<=1)||(op==3&&a2<=1)` 只用頂點色；
   透明度算出 `amode!=0` 且有綁貼圖時退回（要保留就得改宿主與顯示卡端），`amode==0` 時 `usetex=0、kind=0`（跳過貼圖格式檢查）。
   `dev_batch` 以全零頂點呼叫 `dev_tri_fast` 做狀態設定，退回統計要分得出逐個與整批。
3. 之後依序：FAP 掛載 → `sync`／範例 → 永久保存 → 重置 → 併回直接呈現 → 繪圖模式／錄製（第 4、5 節）。

### 9.3 領導補充（2026-12-24，登錄表介面定稿後）
- 翻譯器線登錄表已在主線 `34de39684`：規格 `desktop-app/docs/DESIGN.wine-opt-layer.md`，核心 `renderer/src/winewasm/opt_registry.js`。
- 文字批次的退回原因統計：原因名稱與計數格式照規格第 2、3 節（`reg.fallback(id, 原因)`、`reg.report()`）；現在**不引入登錄表**（還沒接進 worker 建置）。
  繪圖模式登錄（規格第 6 節）仍在原第 6 項做。
- 主線已到 v830（`1e231fa22`，只改 `renderer/index.html` 標題列）；新分支從最新 `github/desktop-app` 切。`claude/wine-load-tree` 是從 `f6c074f66` 切的，合併時留意。

### 9.4 第二輪（領導退回清單 1～4）— `claude/wine-load-tree` 已推新提交
- 1～3 做完：超限退回小檔載入（掃描上限 20000 項）；寫回補父資料夾、唯讀另存 `/work/wine-unsaved`；非共享記憶體 transfer、重試重讀。
  順帶修掉**沙盒路徑大檔損壞**（`readSync(路徑,緩衝,起點,終點)` 用錯）；桌面版整包載入改走即時掛載同步讀取（目錄把手 `getFile()` 是整檔 base64）。
- 測試：`wine_load.test.js`（含真實 619 檔兩條路、項目上限、用真的 `fapfs_core` 即時掛載＋記憶體後端驗新增／覆寫／不動／唯讀）與 `wine_run_message.test.js` 通過；建置 rc=0。
- 真桌面版（同意的唯一一次，已用掉）：真的 FAP 把手（`fap-roots.json` 預放、`ElectronDirectHandle`）掛遊戲複本。
  `typeof SharedArrayBuffer=function`、`crossOriginIsolated=false`、即時掛載存在（`session.fsRouter` 有，走 `IpcSyncBackend` 同步 IPC）。
  寫檔程式（`fio.exe` 改成視窗子系統）：只有 `out.txt` 被覆寫進真實資料夾，`in.txt`、`keep.bin`、`sub/x.dat`、使用者自己的 `DDRAW.DLL` 與遊戲 619 檔檢查碼不變。
  新增檔案與唯讀只在 node 測試驗過，桌面版沒有。
  魔法少年：啟動對話框正常（`dialog.png` 親看）；遊戲開始後首次呈現 31.3 秒；全部行程峰值 2.46 GB（改前 3.78 GB；量法不同：這次每約 4 秒取樣、改前只取兩個時點）。
  **主選單沒拍到**（截圖與中斷指令搶跑，畫布 PNG 也沒抓到；呈現次數 645、程式未自行結束）。
- **第 4 點未做**：黑背景比對。做法：持鎖跑 `SAMPLER_FRAME_DIR=<絕對路徑> bash .wine-work/ft.sh 215 <名>`（從版本庫根目錄），
  取與 `bench2` 同時間點的幀；離線版略過 `movie/`（只限 app 目錄，光碟 `D:` 的影片仍在）。開場畫面來源應是影片（`op32.avi`），尚未證實。
- **對第 3 項（Wine 直接掛 FAP）的要點**：桌面版沒有跨來源隔離；終端機的即時掛載靠渲染端同步 IPC（`window.desktopAPI.fsx`），
  Wine 工作執行緒拿不到 `window`，`fapfs_transport` 的 `WorkerBackend` 需要 `Atomics.wait`＋可跨執行緒的 SharedArrayBuffer，桌面版能否 postMessage SAB 要先查證，再決定設計。
- 腳本（共用筆記夾 `wine-d3d6-scripts/`）：`desk-orch2.js` 為這次的桌面版驅動。

### 9.5 主選單背景全黑＝產品路徑的錯（領導已核對，必須查；修好前 `wine-load-tree` 不發布）
使用者原話（2026-12-24）：「魔法少年的標題畫面是全黑的嗎  我以為應該要有藍色背景」
- 正確畫面：`.wine-work/videos/ft-20261223-98b3f2652-newgame-story-small.mp4` 約 16 秒起廠商標誌、藍天海面、`Elemental Arts` 與人物介紹，約 128 秒停在藍天標題，選單疊在上面。
  藍色背景＝開場影片 `movie/op32.avi`／`op50.avi` 的最後一格（領導抽格 `E:\Temp\claude\1845096e089295dd\e49cfb73-b239-407d-a0c7-0036bc8d60d4\scratchpad\our_sheet.png`）。
  `ft-wine-reference.mp4` 的選單也是黑的（參考端沒播影片），不可當正確答案。啟動對話框亂碼舊離線版就有，不擋發布，另列待辦。
- 已觀察（`bench2`，產品原始碼路徑；皆為黑）：
  `ft9` 不帶協作開關、不按鍵，60／90／118 秒黑（120 秒呈現 3932 次）；
  `ft12` 帶 `WINE_COOP_PTHREAD=1`＋`WINE_COOP_SLEEP_YIELD=1`、按開始後不按鍵，40 秒黑 → **只加協作開關不足以解決**（觀察時間短於影片全長 123 秒，仍要看較早的格）；
  `ft13` `WINEDEBUG=err+all,warn+mciavi,warn+msvfw,warn+mci,warn+module` 40 秒，終端機輸出沒有任何影片相關警告。
  檔案清單：`run` 訊息帶了遊戲資料夾 619 檔（含 `movie/`）與光碟 27 檔（含 `movie/`）。
- **尚未排除**：影片檔實際開啟的路徑與結果（大小寫、子資料夾；遊戲從 `D:` 還是自身資料夾讀）；`msvfw32`／`mciavi32`／Indeo 解碼器是否在資產清單且被載入；
  MCI 登錄值；`WINEDLLOVERRIDES`；影片子視窗或直接繪製的畫面是否有送回（`gui_window`／`gui_frame`）。
  舊版啟動參數：`.wine-work/ft.sh`（協作開關、`dsound=native;ddraw=native`、`SAMPLER_APP_SKIP=DirectX,movie,music`、光碟與音軌目錄），交接 `HANDOFF-wine-dynarec-gpu.md` 9.5／9.6。
- 建議第一步：舊離線版與 `bench2` 同開 `WINEDEBUG=+mci,+msvideo,+file`（過濾 `op32`／`op50`／`.avi`），比兩邊開檔結果。桌面版那一次已用掉，先用離線與隱藏視窗。

### 9.6 領導更正：黑背景根因已知，不擋 `wine-load-tree` 發布（取代 9.5 的「必須查／不發布」）
根因（舊交接 `HANDOFF-wine-dynarec-gpu.md` 9.5／9.6 就有）：遊戲影片是 Indeo 3／5，Wine 沒有解碼器；舊離線版能播是因為測試複本 `games/ft-cd/movie/op50.avi` 被轉成未壓縮格式，產品端用原檔所以黑。
使用者描述：「他有著一個動畫  像是下雪一樣重播的」——標題不是靜止圖，腳本按格數寫死，第 1605–1699 格循環（藍天、標題、飄雪）。
選單黑背景列為 `wine-load-tree` 的**已知缺口**；該分支只含退回清單 1～3 與真桌面版驗收（主選單截圖沒拍到，見 9.4）。

**下一棒第一項（排在 `wine-hud-batch` 之前）**
1. Indeo 3／5 解碼：Windows 影像解碼驅動（`drivers32` 登錄 `vidc.iv32`／`vidc.iv50`），客體端只收送資料，解碼在宿主 wasm。
   解碼程式若取自 FFmpeg（LGPL），單獨編譯放資產庫並附授權，**不可嵌進本專案原始碼**。
   驗收：原始 `op32.avi`、`op50.avi` 每格輸出與本機 ffmpeg 解碼結果比對，隨機定位（1699 → 1605）正確。
2. 產品端協作執行緒 `WINE_COOP_PTHREAD=1`、`WINE_COOP_SLEEP_YIELD=1`（沒有它們音樂執行緒建不起來，影片停在第 85 格）：
   量清楚對主控台程式、立方體、WinQuake、魔法少年的影響後，決定預設開或依程式開。
3. 用原始遊戲檔（不轉檔）在產品路徑錄到：廠商標誌 → 開場動畫 → 藍色標題與飄雪循環 → 選單，聲音對齊 `bgm01.wav`。
