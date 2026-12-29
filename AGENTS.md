# Shotfile! 協作規則

這個 repo 由 Antigravity 和 Claude 共同修改。兩邊看不到對方的工作進度，**GitHub 是唯一的最新版**。

- `index.html`：主要原型（單檔、無建置步驟）
- `lib/maplibre-gl.js`：地圖程式（MapLibre 5，別人的程式，不要改），打開地圖頁才載入
- `styles.html`、`sage-layouts.html`、`nav-layouts.html`：風格與版面提案，僅供比較
- `main` 會直接發布到 https://tonyzeng113.github.io/photofolio-preview/

## 每次開工前

1. `git fetch origin`，從最新的 `origin/main` 開新分支：
   - Antigravity 用 `antigravity/<主題>`
   - Claude 用 `claude/<主題>`
2. 查看還沒合併的分支和 PR。對方正在改同一段時，先告訴使用者，不要同時改。

## 收工時

1. 執行 `npm test`，全部通過才推。
2. 推送前再 `git fetch origin` 一次。`main` 有新版就先合併進自己的分支，再重跑測試。
3. 推上 GitHub 並開 PR，等 GitHub Actions 檢查通過。
4. Claude 的 PR 檢查通過後直接合併到 `main`，讓線上永遠是最新版（使用者已同意）。Antigravity 的 PR 由使用者決定何時合併。

## 不可以做的事

- 直接推到 `main`，或 force push
- 拿自己手上的舊檔整份覆蓋 `index.html`；一律在最新版上做小範圍修改
- 解衝突時丟掉對方的改動；無法兩邊都保留時，先問使用者
- 為了讓測試通過而刪除或略過檢查。改版讓測試找不到元素時，更新選取器

## 分工

- **Antigravity**：版面、視覺、動畫
- **Claude**：功能邏輯、測試、合併前檢查

## 容易改壞的地方

| 規則 | 原因 |
| --- | --- |
| 打字時只更新 `#search-chips` 和 `#search-results`，不可重建 `#search-input` | 重建輸入框會讓注音、拼音打不出字 |
| 使用者輸入的文字（資料夾名稱、備註、搜尋字）放進 HTML 前要經過 `esc()` 或 `folderName()` | 否則引號會破版，輸入的程式碼會被執行 |
| 要顯示給使用者的照片，從 `getVisiblePhotos()`、`getFilteredPhotos()`、`getTempPhotos()` 或 `getFolderCover()` 取，不直接用 `photos` | 直接用 `photos` 會露出上鎖資料夾的內容 |
| 刪除照片的按鈕要先開 `openDeleteConfirm()` | 避免誤刪工作照片 |
| 刪除照片一律用 `removePhotos(ids)` | 會移到「最近刪除」，並清掉暫存與選取清單裡的殘留 |
| 計算資料夾內容用 `getFolderTreeIds(id)` | 涵蓋所有層級的子資料夾 |
| 新增介面文字時用 `tr('中文')`，並在 `EN` 補上英文 | 否則切到英文時會混到中文 |
| `#status-strip` 要維持固定、滿版、不透明，不可移除或包進其他容器 | iOS 26 起，主畫面開啟的 App 頂端少了它就會被系統模糊 |
| 狀態列樣式維持 `default`，不可改回 `black-translucent` | 內容延伸到狀態列底下，iOS 26 起就會被模糊；改動後要重新加入主畫面才生效 |
| 頂端留白用 `var(--safe-top)`，浮動操作列的位置用 `var(--bar-bottom)`，不寫死數字 | 否則會被瀏海或相機按鈕擋住 |
| 顯示照片一律用 `renderPhoto(p)`，不直接用 `renderArtSVG(p.art)` | 否則標示會消失，馬賽克蓋住的內容會在縮圖或分享預覽裡露出來 |
| 切換深淺色用 `setThemePref()`，不直接改 `state.theme` | 使用者可能選「跟隨系統」 |
| 看照片時跳出的選單用 `openSheet()` / `closeSheet()`，不用 `openModal()` / `closeModal()` | 照片要留在背景，關掉後回到同一張 |
| 改每排張數的動畫走 `gridZoom`（`createGridZoom()`），過程中只動 `transform` 和 `opacity` | 途中重新排版會卡頓 |
| 新增有返回鍵的頁面時，也要加進 `getBackStep()`；大圖除外 | 從左邊往右滑才能返回。大圖只用往下滑返回，左右滑（包含從邊緣開始）只換照片，否則會誤觸（使用者指定） |
| 大圖的手勢都在 `initViewerSwipe`（左右換頁、往下收回、往上看資訊），放開手指時就先切換或關閉，再播動畫 | 動畫播完才切換的話，途中按刪除會刪到上一張 |
| 大圖上不放 ‹ › 箭頭 | 使用者指定，用滑動取代 |
| 底部選單的外層要有關閉用的 `onclick`，內層用 `onclick="event.stopPropagation()"` | 往下拉關閉（`initSheetPull`）靠這個結構判斷 |
| 列出資料夾用 `getFolderTree()` 或 `getSubfolders(id)`，每一列用 `renderFolderRow(f)` | 子資料夾排在所屬資料夾下面、釘選的排最前面；左滑（釘選、刪除）和長按選單才會一致 |
| 離開 App 時由 `lockOnLeave()` 把打開過的上鎖資料夾鎖回去，並關掉彈出視窗；有文字輸入框的視窗會留著 | 使用者指定。新的彈出視窗如果有輸入框又會顯示照片，要在 `lockOnLeave()` 裡另外處理，否則上鎖的照片會留在畫面上 |
| 刪除資料夾用 `confirmDeleteFolder(id)` | 照片不會跟著刪除，會移到上一層或「未分類」 |
| 標籤的新增、改名、刪除用 `addTag()`、`renameTag()`、`deleteTag()`，顯示用 `tagName(tg)` | 照片、篩選、最近刪除裡的標籤要一起更新 |
| 左右滑會看到哪些照片由 `getDetailPhotos()` 決定，依打開照片的頁面（照片、地圖、搜尋）而定；新增可以打開照片的頁面時要加進去 | 否則會滑到不相關的照片 |
| 新照片、資料夾、標籤的編號用 `newId('字首')`，時間用 `timeNow()` | 用 `Date.now()` 時，同一瞬間會產生重複編號 |
| 同一個畫面上，一個功能只放一個按鈕 | 使用者指定；測試「one button for each thing」會檢查 |
| 資料夾頁的順序：搜尋 → 已加星號 → 資料夾 → 空間整理 → 未分類、影片、最近刪除 | 使用者指定 |
| 搬移資料夾用 `moveFolder(id, 上層 id 或 null)`；入口是長按選單，以及長按後拖到另一個資料夾上（`initFolderRows`） | 會擋掉搬進自己裡面，並在搬進上鎖資料夾時離開畫面。新增子資料夾和移動是 Pro 功能，免費版會看到方案頁 |
| 標籤的順序就是 `allTags` 的順序，在編輯標籤裡長按拖曳調整（`initTagSort`） | 照片頁的標籤列和選標籤的畫面會跟著同一個順序 |
| 選單的每一列都用 `renderMenuItem()`，圖示在左、只用一種文字顏色，紅色只給刪除；不同類別之間放 `MENU_GAP`。排序和篩選各一列，點進去再選（`fillAppleMenu()`） | 使用者指定，顏色太雜、選單太長會看不清楚 |
| 地圖用 MapLibre 加 OpenFreeMap 的圖磚，不需要金鑰。不要換回 CARTO（現在要金鑰，會整片顯示 API KEY REQUIRED），也不要用 Facebook 的圖磚（查不到開放給其他 App 的授權）。左下角的來源標示和連結是授權條件，不能拿掉 | 使用者的手機上曾經整張地圖顯示不出來 |
| 地圖的顏色都在 `MAP_COLOURS`，跟著 App 的深淺色；高速公路用淡赤銅，其他都用灰階 | 使用者指定，地圖要配合整個 App，照片標記才明顯 |
| 整個 App 只有一張地圖（`map`），`render()` 之後由 `mountMap()` 放回去，不要每次重建 | 重建會閃白，手機也會很快用完繪圖資源 |
| 選取照片時，底部只有「分享｜編輯｜刪除」（`renderSelectBar()`），三個要分開；新的批次功能加進「編輯」選單（`openSelectedEdit()`） | 使用者指定，太靠近會誤按刪除。「最近刪除」的刪除和復原也要放在兩側 |
| Pro 只有這 9 項：搜尋照片裡的文字、在地圖上點開照片、馬賽克、新增子資料夾、移動資料夾、清理相似照片、清理大型影片、輸出 ZIP、壓縮照片。其他全部免費，照片和資料夾數量不設上限 | 使用者決定 |
| 方案頁（`openPaywall` 的 `slides`）每個 Pro 功能一頁，增減 Pro 功能時一起增減 | 使用者指定 |
| 空間整理免費版也能點進去看、能勾選，只有清除按鈕要 Pro（按鈕旁有 PRO） | 使用者指定，讓人先看懂怎麼運作 |
| 示範照片、資料夾、標籤、說明文字都用一般人的日常（新家、咖啡店、收據、設計展），不要出現牙科或其他專業行話、品牌名。圖在 `ART`，`ocrText` 只寫圖裡真的看得到的字，每張照片一張圖 | 使用者指定，App 給一般大眾用 |
| 標籤頁：「清除」在上面，「完成」是最下面的大按鈕 | 使用者指定 |
| 隱私權政策的內容在 `PRIVACY`，每一句都要符合 App 實際的做法，功能有變就要改 | 上架要用，不能寫錯 |
| Pro 到期後，已經有的子資料夾照常打開和使用，不能擋 | 使用者指定，否則會覺得自己的分類被扣住 |
| 價格不畫線、不寫「原價」：NT$690 還沒真的賣過，寫「早鳥價，之後調為 NT$690」 | 避免不實標價 |
| App 內中英文都叫「Shotfile!」，付費版叫「Shotfile Pro」；中文名「拍檔」只用在 App Store 頁面 | 使用者指定 |
| 左上角的 Shotfile! 只有文字（赤銅「!」），不加圖示、膠囊底、點點或外框 | 使用者指定，加了會像按鈕 |
| 新增類按鈕（匯入、新增資料夾、新增子資料夾）用 `.list-add`，放在該清單標題的右邊，不放頂端列 | 使用者指定，放在頂端不直觀 |
| `photofolio-prefs` 和網址維持不變 | 改了會遺失使用者的設定、舊連結也會失效 |
| `closeModal()` 會重新繪製畫面 | 在彈出視窗裡的修改才會反映到底下的畫面 |

## 做成 App 時再處理

- 上鎖的資料夾從外面取消上鎖、改名或刪除時，要先通過 Face ID
- 自動上鎖要在 App 進入背景時執行，不是變成非使用中時（跳出 Face ID 或拉下通知中心也會變成非使用中）；切換 App 的預覽畫面要遮住，不能露出上鎖的照片
- 頂端要跟原生一樣：照片延伸到時間列底下並逐漸模糊，標題和按鈕保持清楚。用系統的 scroll edge effect，不用自己畫的漸層。網頁版從狀態列下方開始，做不到這個效果，只在標題列後方模糊

## 測試

```
npm install
npx playwright install chromium   # 第一次才需要
npm test
```

每次推送，GitHub Actions 也會自動執行同一套檢查。
