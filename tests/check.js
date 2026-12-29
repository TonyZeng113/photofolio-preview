// Behaviour checks for the index.html prototype, run in a real browser.
//   npm test                          check ./index.html
//   node tests/check.js other.html    check another copy
// If a redesign moves or renames something, update the selector here; do not drop the check.
const path = require('path');
const { pathToFileURL } = require('url');
const { chromium } = require('playwright');
const fs = require('fs');
const url = pathToFileURL(path.resolve(process.argv[2] || path.join(__dirname, '..', 'index.html'))).href;
const results = [];
(async () => {
  const b = await chromium.launch();
  const mk = async (opt = {}) => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, ...opt });
    // The map's data comes from a saved tile, so the checks need no network. p.mapOnline = false plays being offline
    const p = await ctx.newPage(); p.errs = []; p.mapOnline = true; p.outside = [];
    const answer = (body, contentType) => ({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType, body });
    await ctx.route(/^https?:/, route => {
      const to = route.request().url(); p.outside.push(to);
      if (!p.mapOnline || !to.startsWith('https://tiles.openfreemap.org/')) return route.abort();
      if (to.endsWith('/planet')) return route.fulfill(answer(JSON.stringify({ tilejson: '3.0.0', tiles: ['https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf'], maxzoom: 14 }), 'application/json'));
      return to.endsWith('.pbf') && to.includes('/planet/') ? route.fulfill(answer(fs.readFileSync(path.join(__dirname, 'map-tile.pbf')), 'application/x-protobuf')) : route.fulfill(answer(Buffer.alloc(0), 'application/x-protobuf'));
    });
    p.on('pageerror', e => p.errs.push(e.message)); p.on('dialog', d => d.accept());
    p.setDefaultTimeout(8000); await p.goto(url);
    // Every start shows the welcome page. The checks begin behind it; p.refresh() is a reload that leaves it open
    p.refresh = p.reload.bind(p); p.reload = async () => { await p.refresh(); await p.evaluate(() => closeModal()); }; await p.evaluate(() => closeModal());
    // Going to the home screen and coming back; leaks() lists photos of locked folders that are still somewhere on the screen
    await p.evaluate(() => {
      const show = hidden => { Object.defineProperty(document, 'hidden', { configurable: true, value: hidden }); document.dispatchEvent(new Event('visibilitychange')); };
      window.leaveApp = () => show(true); window.returnToApp = () => show(false);
      window.leaks = () => { const html = document.getElementById('phone-screen').innerHTML; return [...photos, ...state.deletedPhotos.map(d => d.photo)].filter(isPhotoHiddenByLock).map(x => x.id).filter(x => html.includes(`'${x}'`) || html.includes(`"${x}"`)).join(); };
    });
    return p;
  };
  const queue = []; const T = (name, fn, opt) => { queue.push(() => run(name, fn, opt)); };
  const run = async (name, fn, opt) => {
    const p = await mk(opt);
    try { const r = await fn(p); results.push([r.ok && !p.errs.length, name, r.info + (p.errs.length ? ' | JS error: ' + p.errs[0] : '')]); }
    catch (e) { results.push([false, name, 'threw: ' + e.message.split('\n')[0] + (p.errs.length ? ' | JS error: ' + p.errs[0] : '')]); }
    await p.context().close();
  };
  const tile = id => `.photo-tile[data-photo-id="${id}"]`;

  T('locked photo unreachable via prev/next', async p => {
    await p.tap(tile('p1')); const seen = [];
    for (let i = 0; i < 20; i++) {
      seen.push(await p.evaluate(() => (document.querySelector('#modal-layer [aria-label="Share"]').getAttribute('onclick').match(/'(.+)'/)[1])));
      const n = p.locator('#filmstrip [data-active] + button'); if (!await n.count()) break; await n.first().tap();
    }
    return { ok: !seen.includes('p3'), info: 'visited ' + seen.join(',') };
  });
  T('prev/next follows grid order in a folder', async p => {
    await p.evaluate(() => openFolder('f_cafe'));
    const grid = await p.$$eval('.photo-tile', e => e.map(x => x.dataset.photoId));
    await p.tap(tile(grid[0])); const seen = [];
    for (let i = 0; i < 20; i++) {
      seen.push(await p.evaluate(() => (document.querySelector('#modal-layer [aria-label="Share"]').getAttribute('onclick').match(/'(.+)'/)[1])));
      const n = p.locator('#filmstrip [data-active] + button'); if (!await n.count()) break; await n.first().tap();
    }
    return { ok: seen.join() === grid.join(), info: `grid=${grid} swiped=${seen}` };
  });
  T('IME: search input survives composition', async p => {
    await p.tap('#tab-folders'); await p.tap('#search-input');
    const cdp = await p.context().newCDPSession(p);
    await p.evaluate(() => { window.__el = document.getElementById('search-input'); });
    await cdp.send('Input.imeSetComposition', { text: 'ㄕ', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.imeSetComposition', { text: 'ㄕㄚ', selectionStart: 2, selectionEnd: 2 });
    await cdp.send('Input.imeSetComposition', { text: '沙', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.insertText', { text: '沙' });
    await p.waitForTimeout(80);
    const r = await p.evaluate(() => ({ same: window.__el === document.getElementById('search-input'), v: document.getElementById('search-input').value, n: document.getElementById('screen-content').innerText.match(/影像文字 · (\d+)/)?.[1] }));
    return { ok: r.same && r.v === '沙' && +r.n > 0, info: JSON.stringify(r) };
  });
  T('search accepts a double quote / HTML', async p => {
    await p.tap('#tab-folders'); await p.tap('#search-input'); await p.keyboard.type('a"b<i>');
    const v = await p.inputValue('#search-input'); return { ok: v === 'a"b<i>', info: 'value=' + JSON.stringify(v) };
  });
  T('folder name / memo are escaped', async p => {
    await p.evaluate(() => { openNewFolderModal(); document.getElementById('new-folder-name').value = '<img src=x onerror="window.__x=1">A&B'; createNewFolder(false);
      updateMemo('p1', '</textarea><img src=x onerror="window.__x=1">'); openPhotoInfoSheet('p1'); });
    await p.waitForTimeout(200); const x = await p.evaluate(() => window.__x); return { ok: !x, info: 'script ran=' + !!x };
  });
  T('camera opens after deleting all visible photos', async p => {
    await p.evaluate(() => { state.selectMode = true; state.selectedPhotoIds = getVisiblePhotos().map(x => x.id); bulkDeleteSelected(); });
    await p.tap('#fab-camera');
    const r = await p.evaluate(() => document.getElementById('screen-content').innerHTML.includes("'p3'")); return { ok: !r, info: 'locked p3 used as thumbnail=' + r };
  });
  T('camera opens with zero photos', async p => {
    await p.evaluate(() => { photos = []; state.tempPhotoIds = []; render(); }); await p.tap('#fab-camera');
    return { ok: await p.locator('#viewfinder').count() === 1, info: 'viewfinder=' + await p.locator('#viewfinder').count() };
  });
  T('map keeps its height as photos grow', async p => {
    const h = () => p.evaluate(() => Math.round(document.getElementById('map-viewport').getBoundingClientRect().height));
    await p.tap('#tab-map'); const a = await h();
    await p.evaluate(() => { switchTab('camera'); for (let i = 0; i < 9; i++) captureWorkPhoto(); }); await p.waitForTimeout(400);
    await p.evaluate(() => switchTab('map')); const z = await h(); return { ok: a === 310 && z === 310, info: `before=${a} after 9 shots=${z}` };
  });
  T('filmstrip: first thumbnail reachable', async p => {
    await p.tap(tile('p1'));
    const r = await p.evaluate(() => { const s = [...document.querySelectorAll('#modal-layer .no-scrollbar')][0]; s.scrollLeft = 0; return { left: s.querySelector('button').getBoundingClientRect().left, box: s.getBoundingClientRect().left, n: s.querySelectorAll('button').length }; });
    return { ok: r.left >= r.box, info: JSON.stringify(r) };
  });
  T('grid updates after starring in detail', async p => {
    await p.tap(tile('p2')); await p.evaluate(() => toggleStar('p2', false)); await p.tap('#modal-layer [aria-label="Back"]');
    const s = await p.locator(tile('p2')).innerText(); return { ok: s.includes('★'), info: 'tile text=' + JSON.stringify(s) };
  });
  T('captured video frame shows in grid', async p => {
    await p.tap(tile('p6')); await p.locator('#modal-layer button', { hasText: '擷取此畫面' }).tap(); await p.tap('#modal-layer [aria-label="Back"]');
    const n = await p.locator('.photo-tile').count(); return { ok: n === 28, info: `tiles=${n} expected 28` };
  });
  T('single share leaves no phantom selection', async p => {
    await p.tap(tile('p1')); await p.tap('#modal-layer [aria-label="Share"]'); await p.locator('#modal-layer button', { hasText: 'AirDrop' }).tap(); await p.tap('#modal-layer [aria-label="Back"]');
    await p.evaluate(() => render()); const n = await p.locator('.photo-tile.is-selected').count();
    await p.locator('.header-row .pill-btn').tap(); const m = await p.evaluate(() => state.selectedPhotoIds.length); return { ok: n === 0 && m === 0, info: `rings=${n}, preselected on 選取=${m}` };
  });
  T('bulk delete never removes filtered-out photos', async p => {
    await p.locator('.header-row .pill-btn').tap(); await p.tap(tile('p5'));
    await p.evaluate(() => toggleTag('完工')); await p.tap(tile('p4')); // the tags are put away while selecting
    await p.locator('#floating-select-bar button', { hasText: '刪除' }).tap(); await p.waitForTimeout(50);
    await p.locator('#modal-layer button', { hasText: /^刪除$/ }).tap();
    const r = await p.evaluate(() => ({ p5: photos.some(x => x.id === 'p5'), p4: photos.some(x => x.id === 'p4') })); return { ok: r.p5 && !r.p4, info: JSON.stringify(r) + ' (p5 was hidden by the filter)' };
  });
  T('temp banner drops deleted photos', async p => {
    await p.evaluate(() => { state.tempPhotoIds = ['p1', 'p5']; deleteSinglePhoto('p1'); }); const s = await p.evaluate(() => document.getElementById('screen-content').innerText.match(/暫存於.*項目/)?.[0]);
    return { ok: /1 個/.test(s), info: s };
  });
  T('big video removal really removes it', async p => {
    await p.tap('#tab-folders'); await p.evaluate(() => openBigVideoPreview()); await p.locator('#modal-layer button', { hasText: '移至最近刪除' }).tap();
    const s = await p.evaluate(() => document.querySelector('#open-video .mono').innerText); return { ok: s === '0', info: s };
  });
  T('big video card when no video exists', async p => {
    await p.evaluate(() => { deleteSinglePhoto('p6'); switchTab('folders'); }); const btn = p.locator('#screen-content button', { hasText: '檢視' });
    if (await btn.count() < 2) return { ok: true, info: 'card not offered' };
    await btn.nth(1).tap(); const s = (await p.locator('#modal-layer').innerText()).replace(/\s+/g, ' '); return { ok: false, info: s.slice(0, 60) };
  });
  T('freed space matches chosen duplicates', async p => {
    await p.evaluate(() => { switchTab('folders'); openDupCleanupPreview(); toggleDupCheck('d3'); confirmDupDelete(); });
    const s = await p.locator('#toast-bar').innerText(); return { ok: s.includes('3.4'), info: 'removed 1 photo of 3.4 MB, toast=' + s };
  });
  T('tag dimming counts subfolders', async p => {
    await p.evaluate(() => { openFolder('f_home'); toggleTag('現場'); openTagDrawer(); });
    const o = await p.locator('#tag-drawer-list button', { hasText: '#水電' }).evaluate(e => e.style.opacity); await p.evaluate(() => toggleTag('水電'));
    const n = await p.locator('.photo-tile').count(); return { ok: !(o !== '1' && n > 0), info: `opacity=${o} but ${n} match` };
  });
  T('nested (3-level) subfolder photos counted in ancestor', async p => {
    const r = await p.evaluate(() => { folders.push({ id: 'z', parentId: 'f_home_dec', name: 'z', nameEn: 'z', locked: false, coverId: null }); photos.find(x => x.id === 'p5').folderId = 'z'; openFolder('f_home'); return getFilteredPhotos().some(x => x.id === 'p5'); });
    return { ok: r, info: 'visible from top folder=' + r };
  });
  T('quick filter count == result count', async p => {
    await p.tap('#open-tag-drawer'); await p.locator('#tag-drawer-list button', { hasText: '#家具' }).first().tap(); await p.evaluate(() => closeTagDrawer()); await p.tap('#tab-folders');
    const want = +(await p.evaluate(() => document.querySelector('#open-uncategorized .mono').innerText));
    await p.evaluate(() => quickFilter('uncategorized')); const got = await p.locator('.photo-tile').count(); return { ok: want === got, info: `card says ${want}, list shows ${got}` };
  });
  // Real finger strokes on the photo in the markup editor, in the photo's own 0–240 units
  const finger = async p => {
    const cdp = await p.context().newCDPSession(p);
    return async (...pts) => {
      const b = await p.locator('#markup-canvas').boundingBox(), at = ([x, y]) => ({ x: b.x + x / 240 * b.width, y: b.y + y / 240 * b.height });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at(pts[0])] });
      for (let i = 1; i < pts.length; i++) for (let k = 1; k <= 4; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at([0, 1].map(n => pts[i - 1][n] + (pts[i][n] - pts[i - 1][n]) * k / 4))] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
  };
  const markupTool = (p, name) => p.locator('.markup-tools button', { hasText: name }).tap();
  const near = (a, b, by = 2) => Math.abs(a - b) <= by;
  T('markup Cancel reverts', async p => {
    await p.evaluate(() => openMarkupEditor('p1')); const draw = await finger(p); await markupTool(p, '方框'); await draw([40, 40], [140, 120]); const drawn = await p.evaluate(() => state.markupDraft.items.length);
    await p.locator('#modal-layer button', { hasText: '取消' }).tap(); const r = await p.evaluate(() => ({ kept: !!state.markups.p1, viewer: !!document.querySelector('[data-viewer="p1"]'), shown: document.querySelectorAll('[data-markup="p1"]').length }));
    return { ok: drawn === 1 && !r.kept && r.viewer && !r.shown, info: JSON.stringify({ drawn, ...r }) };
  });
  T('markup: pen, box, circle and mosaic in the chosen colour, kept after Done and shown in the viewer and the grid', async p => {
    await p.evaluate(() => { switchTab('library'); openMarkupEditor('p1'); }); const draw = await finger(p);
    await markupTool(p, '畫筆'); await draw([20, 20], [60, 30], [100, 20]);
    await p.locator('[data-color="#0A84FF"]').tap(); await markupTool(p, '方框'); await draw([30, 50], [110, 110]);
    await p.locator('[data-color="#34C759"]').tap(); const recoloured = await p.evaluate(() => state.markupDraft.items[1].color); await markupTool(p, '圓圈'); await draw([130, 50], [210, 130]);
    await markupTool(p, '馬賽克'); await draw([20, 180], [150, 210]);
    const off = await p.locator('#markup-colors').evaluate(e => e.inert); await p.locator('#modal-layer button', { hasText: '完成' }).tap();
    const items = await p.evaluate(() => state.markups.p1), viewer = await p.locator('[data-viewer] .square [data-markup="p1"]').count(); await p.evaluate(() => closeModal()); const grid = await p.locator('.photo-tile [data-markup="p1"]').count();
    const [pen, box, circle, mosaic] = items; const ok = items.length === 4 && pen.type === 'pen' && pen.color === '#FF3B30' && pen.pts.length > 5 && recoloured === '#34C759' && box.type === 'rect' && near(box.x, 30) && near(box.width, 80) && circle.type === 'ellipse' && circle.color === '#34C759' && near(circle.height, 80) && mosaic.type === 'mosaic' && near(mosaic.width, 130) && off;
    return { ok: ok && viewer === 1 && grid === 1, info: JSON.stringify({ n: items.length, recoloured, off, viewer, grid, box, circle }) };
  });
  T('markup: move, resize, undo, redo and erase', async p => {
    await p.evaluate(() => openMarkupEditor('p1')); const draw = await finger(p), one = () => p.evaluate(() => { const m = state.markupDraft.items[0]; return m && [m.x, m.y, m.width, m.height]; }), is = (a, b) => !!a && a.every((v, i) => near(v, b[i]));
    await markupTool(p, '方框'); await draw([40, 40], [120, 100]); const made = await one();
    await draw([80, 40], [110, 70]); const moved = await one(); await draw([150, 130], [200, 180]); const sized = await one();
    await p.tap('#markup-undo'); const undone = await one(); await p.tap('#markup-redo'); const redone = await one();
    await draw([110, 110], [135, 140]); const inside = await p.evaluate(() => state.markupDraft.items.length); // drawing inside a box makes a new one
    await markupTool(p, '橡皮擦'); await draw([70, 90], [70, 91]); const left = await p.evaluate(() => state.markupDraft.items.map(m => Math.round(m.width))); await p.tap('#markup-undo'); const back = await p.evaluate(() => state.markupDraft.items.length);
    const ok = is(made, [40, 40, 80, 60]) && is(moved, [70, 70, 80, 60]) && is(sized, [70, 70, 130, 110]) && is(undone, moved) && is(redone, sized) && inside === 2 && left.length === 1 && near(left[0], 25) && back === 2;
    return { ok, info: JSON.stringify({ made, moved, sized, undone, redone, inside, left, back }) };
  });
  T('mosaic is real blocks of colour, everywhere the photo is shown', async p => {
    const r = await p.evaluate(async () => { state.markups.p1 = [{ type: 'mosaic', x: 0, y: 0, width: 240, height: 240 }]; const photo = photos.find(x => x.id === 'p1'), before = renderPhoto(photo).includes('#8E9096'); await loadMosaic(photo.art);
      const box = document.createElement('div'); box.innerHTML = renderPhoto(photo); const blocks = [...box.querySelectorAll('[data-markup] rect')].slice(1), solid = blocks.every(b => /^rgb\(\d+,\d+,\d+\)$/.test(b.getAttribute('fill')));
      const seen = {}, count = name => { seen[name] = document.querySelectorAll('[data-markup="p1"]').length; }; switchTab('library'); openPhotoDetail('p1'); count('viewer'); openSingleShare('p1'); count('share'); closeModal(); count('grid'); removePhotos(['p1']); switchTab('deleted'); count('deleted');
      return { before, blocks: blocks.length, colours: new Set(blocks.map(b => b.getAttribute('fill'))).size, solid, seen }; });
    return { ok: r.before && r.blocks === 576 && r.colours > 10 && r.solid && r.seen.viewer >= 2 && r.seen.share > r.seen.viewer && r.seen.grid >= 1 && r.seen.deleted === 1, info: JSON.stringify(r) };
  });
  T('markup controls all fit on a small iPhone', async p => {
    await p.setViewportSize({ width: 320, height: 568 }); await p.evaluate(() => openMarkupEditor('p1'));
    const r = await p.evaluate(() => { const c = document.getElementById('markup-canvas').getBoundingClientRect(), out = []; for (const e of document.querySelectorAll('[data-markup-editor] button, [data-markup-editor] label')) { const b = e.getBoundingClientRect(); if (b.left < 0 || b.right > 320 || b.top < 0 || b.bottom > 568 || b.width < 28 || (b.top < c.bottom && b.bottom > c.top)) out.push((e.ariaLabel || e.innerText || e.dataset.color) + ' ' + [b.left, b.right, b.top, b.bottom].map(Math.round)); } return { out, photo: Math.round(c.width) }; });
    return { ok: !r.out.length && r.photo >= 200, info: JSON.stringify(r) };
  });
  T('Free: gibberish search not described as in-photo text', async p => {
    await p.evaluate(() => { setTier(false); switchTab('folders'); setSearchWord('zzzqqq'); }); const s = (await p.locator('#screen-content').innerText()); return { ok: !s.includes('的文字符合'), info: s.includes('的文字符合') ? 'claims text is inside a photo' : 'ok' };
  });
  T('Free: OCR upsell still shown on a true OCR hit, no OCR text leaked', async p => {
    const r = await p.evaluate(() => { setTier(false); switchTab('folders'); setSearchWord('B2 117'); const a = /有 \d+ 張照片的文字符合/.test(document.getElementById('screen-content').innerText); setSearchWord('220V'); return { upsell: a, leak: document.getElementById('screen-content').innerText.replace(/照片與影像文字/g, '').includes('影像文字 ·') }; });
    return { ok: r.upsell && !r.leak, info: JSON.stringify(r) };
  });
  T('size sort label', async p => {
    await p.evaluate(() => { setSort('size'); toggleAppleMenu(); fillAppleMenu('sort'); }); const s = (await p.locator('#apple-menu-popover button', { hasText: '檔案大小' }).innerText()).replace(/\s+/g, ' '); return { ok: s.includes('大到小'), info: s };
  });
  T('"date added" differs from "date taken"', async p => {
    const r = await p.evaluate(() => { const a = getFilteredPhotos().map(x => x.id).join(); setSort('added'); return [a, getFilteredPhotos().map(x => x.id).join()]; }); return { ok: r[0] !== r[1], info: r[0] === r[1] ? 'identical order' : 'added: ' + r[1] };
  });
  const reach = p => p.evaluate(() => { const sheet = document.querySelector('#modal-layer > div > div'), r = sheet.getBoundingClientRect(), scr = document.getElementById('phone-screen').getBoundingClientRect(); sheet.scrollTop = 1e6; const btn = [...sheet.querySelectorAll('button')].pop().getBoundingClientRect(); return { sheetTop: Math.round(r.top), lastBtnBottom: Math.round(btn.bottom), screen: scr.bottom }; });
  T('folder picker: last folder reachable with many folders', async p => {
    await p.evaluate(() => { for (let i = 0; i < 16; i++) folders.push({ id: 'q' + i, parentId: null, name: 'Q' + i, nameEn: 'Q' + i, locked: false, coverId: null }); openQuickFolderPicker('p1'); });
    const r = await reach(p); return { ok: r.sheetTop >= 0 && r.lastBtnBottom <= r.screen, info: JSON.stringify(r) };
  });
  T('temp cleanup: confirm button reachable with 12 photos', async p => {
    await p.evaluate(() => { state.tempPhotoIds = photos.slice(0, 12).map(x => x.id); openTempCleanupPreview(); });
    const r = await reach(p); return { ok: r.sheetTop >= 0 && r.lastBtnBottom <= r.screen, info: JSON.stringify(r) };
  });
  T('memo kept when a tag is tapped without blur', async p => {
    const v = await p.evaluate(() => { openPhotoInfoSheet('p5'); const a = document.querySelector('#modal-layer textarea'); a.focus(); document.execCommand('insertText', false, 'hello'); [...document.querySelectorAll('#modal-layer button')].find(x => x.textContent === '#家具').click(); return document.querySelector('#modal-layer textarea').value; });
    return { ok: v === 'hello', info: 'memo=' + JSON.stringify(v) };
  });
  T('editing in the middle of the query keeps the caret', async p => {
    await p.tap('#tab-folders'); await p.tap('#search-input'); await p.keyboard.type('220'); await p.keyboard.press('Home'); await p.keyboard.type('AC');
    const v = await p.inputValue('#search-input'); return { ok: v === 'AC220', info: 'typed AC at start of 220 → ' + v };
  });
  T('English tag name is searchable', async p => {
    const n = await p.evaluate(() => { setLang('en'); switchTab('folders'); setSearchWord('Utilities'); return document.querySelectorAll('#screen-content [onclick^="openPhotoDetail"]').length; }); return { ok: n > 0, info: 'hits for Utilities=' + n };
  });
  T('single share shows the opened photo; GPS toggle keeps it', async p => {
    await p.tap(tile('p4')); await p.tap('#modal-layer [aria-label="Share"]'); const a = await p.locator('#modal-layer').innerText(); await p.locator('#modal-layer button', { hasText: '選項' }).tap(); const z = await p.locator('#modal-layer').innerText();
    return { ok: a.includes('咖啡吧檯完工') && z.includes('咖啡吧檯完工') && z.includes('已隱藏拍攝位置'), info: 'ok' };
  });
  T('locked folder: unlock shows p3, relock hides it', async p => {
    const r = await p.evaluate(() => { openFolder('f_papers'); const a = !!document.querySelector('.photo-tile[data-photo-id="p3"]'); relockFolder('f_papers'); return [a, !!document.querySelector('.photo-tile[data-photo-id="p3"]')]; }); return { ok: r[0] && !r[1], info: r.join() };
  });
  T('last photo in filmstrip is centred/visible when active', async p => {
    await p.evaluate(() => openPhotoDetail(getFilteredPhotos().slice(-1)[0].id)); const r = await p.evaluate(() => { const e = [...document.querySelectorAll('#modal-layer .no-scrollbar button')].find(x => x.style.width === '36px').getBoundingClientRect(); return [e.left, e.right]; }); return { ok: r[0] >= 0 && r[1] <= 390, info: r.map(Math.round).join('-') };
  });
  T('demo multi-tag resets leftover filters', async p => {
    await p.evaluate(() => { setMediaFilter('video'); demoMultiTag(); }); const n = await p.locator('.photo-tile').count(); const want = await p.evaluate(() => getVisiblePhotos().filter(x => x.tags.includes('現場') && x.tags.includes('家具')).length); return { ok: n === want && n > 0, info: `tiles=${n}, expected ${want}` };
  });
  T('subfolder of a locked folder does not leak via search', async p => {
    const t = await p.evaluate(() => { folders.push({ id: 'sx', parentId: 'f_papers', name: '機密子夾', nameEn: 'secret', locked: false, coverId: null }); switchTab('folders'); setSearchWord('機密'); return document.getElementById('search-results')?.innerText ?? document.getElementById('screen-content').innerText; });
    return { ok: !t.includes('機密子夾'), info: 'listed=' + t.includes('機密子夾') };
  });
  T('search: clear button and chip highlight follow typing', async p => {
    await p.tap('#tab-folders'); const vis = () => p.locator('#screen-content [aria-label="Clear"]').isVisible(); const a = await vis(); await p.tap('#search-input'); await p.keyboard.type('220V'); const z = await vis();
    const chip = await p.locator('#screen-content .pill-btn', { hasText: '220V' }).evaluate(e => getComputedStyle(e).backgroundColor); await p.tap('#screen-content [aria-label="Clear"]'); const v = await p.inputValue('#search-input');
    return { ok: !a && z && chip === 'rgb(17, 17, 19)' && v === '', info: JSON.stringify({ a, z, chip, v }) };
  });
  T('timeline scrubber drags the photo wall', async p => {
    await p.evaluate(() => { state.gridCols = 3; render(); }); // four columns nearly fit on one screen
    const h = await p.evaluate(() => { const s = document.getElementById('screen-content'); s.scrollTop = 40; return new Promise(r => setTimeout(() => { const b = document.getElementById('scrub-handle').getBoundingClientRect(); r({ x: b.x + 10, y: b.y + 20 }); }, 200)); });
    const cdp = await p.context().newCDPSession(p); const t = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: h.x, y }] });
    await t('touchStart', h.y); for (let i = 1; i <= 6; i++) await t('touchMove', h.y + i * 60); await t('touchEnd');
    const r = await p.evaluate(() => ({ top: Math.round(document.getElementById('screen-content').scrollTop), date: document.getElementById('scrub-date').textContent })); return { ok: r.top > 100, info: JSON.stringify(r) };
  });
  T('folder opened from Folders tab returns there', async p => {
    await p.tap('#tab-folders'); await p.locator('#screen-content button', { hasText: '新家裝潢' }).tap(); const a = await p.evaluate(() => state.tab); await p.tap('.header-row [aria-label="Back"]'); const z = await p.evaluate(() => state.tab); return { ok: a === 'library' && z === 'folders', info: a + '→' + z };
  });
  T('folder row counts equal the opened folder', async p => {
    const bad = await p.evaluate(() => { const out = []; for (const f of folders.filter(x => !x.parentId && !x.locked)) { switchTab('folders'); const n = +[...document.querySelectorAll('#screen-content button')].find(b => b.getAttribute('onclick') === `openFolder('${f.id}')`).querySelector('.mono').textContent; openFolder(f.id); const g = document.querySelectorAll('.photo-tile').length; if (n !== g) out.push(f.id + ':' + n + '/' + g); } return out; }); return { ok: !bad.length, info: bad.join() || 'all equal' };
  });
  T('dark mode: map pin counts are readable', async p => {
    const r = await p.evaluate(() => { setPhoneTheme('dark'); switchTab('map'); const lum = v => { const [a, b, c] = v.match(/\d+/g).map(x => (x /= 255) <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4); return 0.2126 * a + 0.7152 * b + 0.0722 * c; };
      return [...document.querySelectorAll('[onclick^="selectMapPin"] > span')].map(e => { const s = getComputedStyle(e), a = lum(s.color), b = lum(s.backgroundColor); return +((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(1); }); });
    return { ok: r.every(x => x > 2.5), info: 'contrast=' + r };
  });
  T('folder opened after a quick filter shows its photos', async p => {
    await p.tap('#tab-folders'); await p.locator('#search-results button', { hasText: '未分類' }).tap(); await p.tap('#tab-folders'); await p.locator('#search-results button', { hasText: '新家裝潢' }).tap();
    const n = await p.locator('.photo-tile').count(); return { ok: n === 9, info: `tiles=${n}, expected 9` };
  });
  T('quick filter: Back returns to Folders', async p => {
    await p.tap('#tab-folders'); await p.locator('#search-results button', { hasText: '影片' }).first().tap(); await p.tap('.header-row [aria-label="Back"]'); const v = await p.evaluate(() => state.tab + ':' + state.mediaFilter); return { ok: v === 'folders:all', info: v };
  });
  T('photos beside the timeline handle stay tappable', async p => {
    await p.evaluate(() => { document.getElementById('screen-content').scrollTop = 60; }); await p.waitForTimeout(150);
    const r = await p.evaluate(() => { const h = document.getElementById('scrub-handle').getBoundingClientRect(); const pts = [...document.querySelectorAll('.photo-tile')].filter((_, i) => i % 4 === 3).map(e => e.getBoundingClientRect()).filter(q => q.top > 140 && q.bottom < 650 && (q.top > h.bottom || q.bottom < h.top)); return { n: pts.length, blocked: pts.filter(q => !document.elementFromPoint(q.right - 8, q.top + q.height / 2)?.closest('.photo-tile')).length }; });
    return { ok: r.n > 0 && r.blocked === 0, info: JSON.stringify(r) };
  });
  T('menu: last item reachable on a small phone', async p => {
    const r = await p.evaluate(() => { openFolder('f_home'); toggleAppleMenu(); const m = document.getElementById('apple-menu-popover'); m.scrollTop = 1e6; return { last: Math.round([...m.querySelectorAll('button')].pop().getBoundingClientRect().bottom), screen: innerHeight }; });
    return { ok: r.last <= r.screen, info: JSON.stringify(r) };
  }, { viewport: { width: 375, height: 553 } });
  T('every search suggestion finds something', async p => {
    const r = await p.evaluate(() => ['zh', 'en'].flatMap(l => { setLang(l); switchTab('folders'); return [...document.querySelectorAll('#search-chips button')].map(b => b.textContent).filter(w => { setSearchWord(w); return !document.querySelector('#search-results [onclick]'); }); })); return { ok: !r.length, info: r.length ? 'no results: ' + r : 'ok' };
  });
  T('scroll: folders open at the top, the photo wall keeps its place', async p => {
    const r = await p.evaluate(() => { const s = document.getElementById('screen-content'); applyGridColsDOM(2); s.scrollTop = 900; switchTab('settings'); const settings = s.scrollTop; switchTab('folders'); openFolder('f_home'); const folder = s.scrollTop; switchTab('folders'); switchTab('library'); return { settings, folder, wall: s.scrollTop }; });
    return { ok: r.settings === 0 && r.folder === 0 && r.wall === 900, info: JSON.stringify(r) };
  });
  T('import adds the photos to the open folder', async p => {
    await p.evaluate(() => { openFolder('f_home'); openImportModal(); }); await p.locator('#modal-layer button', { hasText: '僅匯入' }).tap(); const n = await p.locator('.photo-tile').count(); return { ok: n === 12, info: `tiles=${n}, expected 12` };
  });
  T('Free after Pro: subfolders made before stay open and usable; making or moving one is Pro', async p => {
    const r = await p.evaluate(() => { const out = {}, plans = () => /Shotfile Pro/.test(document.getElementById('modal-layer').innerText); state.spaceSaver = true; state.cameraTargetFolderId = 'f_home_dec'; setTier(false); switchTab('camera'); captureWorkPhoto(); out.smaller = photos[0].sizeMB; out.camera = photos[0].folderId;
      toggleCameraFolderMenu(); out.cameraList = document.getElementById('screen-content').innerText.includes('12 月進度'); toggleCameraFolderMenu(); openQuickFolderPicker('p1'); out.pick = document.getElementById('modal-layer').innerText.includes('12 月進度'); closeModal();
      switchTab('folders'); openFolder('f_home'); openFolder('f_home_dec'); render(); out.open = state.activeFolderId === 'f_home_dec' && document.querySelectorAll('.photo-tile').length > 1 && !plans(); openNewFolderModal(); out.make = plans(); closeModal(); openFolderMove('f_home_dec'); out.move = plans(); closeModal(); moveFolder('f_home_dec', null); out.stays = folders.find(f => f.id === 'f_home_dec').parentId === 'f_home'; return out; });
    return { ok: r.smaller === 3.2 && r.camera === 'f_home_dec' && r.cameraList && r.pick && r.open && r.make && r.move && r.stays, info: JSON.stringify(r) };
  });
  T('Free: pen, box and circle work; mosaic shows the plans without losing the drawing', async p => {
    await p.evaluate(() => { setTier(false); state.markupPrefs.tool = 'mosaic'; openPhotoDetail('p1'); openPhotoMoreMenu('p1'); }); const badge = await p.locator('#sheet-layer .pro-tag').count(); await button(p, '標示與馬賽克').tap(); const start = await p.evaluate(() => state.markupPrefs.tool), box = await p.locator('#markup-canvas').boundingBox();
    await markupTool(p, '方框'); await drag(p, [box.x + 40, box.y + 40], [box.x + 140, box.y + 120]); const drawn = await p.evaluate(() => state.markupDraft.items.length); await markupTool(p, '馬賽克'); const plans = await p.locator('#sheet-layer').innerText(), inert = await p.evaluate(() => document.querySelector('[data-markup-editor]').inert);
    await p.locator('#sheet-layer button', { hasText: '✕' }).tap(); const kept = await p.evaluate(() => state.markupDraft.items.length + ':' + state.markupPrefs.tool + ':' + document.querySelector('[data-markup-editor]').inert + ':' + !!document.getElementById('sheet-layer')); await markupTool(p, '馬賽克'); await p.locator('#sheet-layer button[onclick*="state.isPro=true"]').tap(); await markupTool(p, '馬賽克'); const after = await p.evaluate(() => state.markupDraft.items.length + ':' + state.markupPrefs.tool);
    await button(p, '完成').tap(); const saved = await p.evaluate(() => state.markups.p1.length + ':' + !!document.querySelector('[data-viewer="p1"]')); return { ok: !badge && start === 'pen' && drawn > 0 && /Shotfile Pro/.test(plans) && inert && kept === drawn + ':rect:false:false' && after === drawn + ':mosaic' && saved === drawn + ':true', info: JSON.stringify({ badge, start, drawn, inert, kept, after, saved }) };
  });
  T('Free: covers can be chosen, and searching says how many photos hold the word', async p => {
    const r = await p.evaluate(() => { const out = {}, plans = () => /Shotfile Pro/.test(document.getElementById('modal-layer').innerText), results = w => { setSearchWord(w); return document.getElementById('search-results').innerText.replace(/\s+/g, ' '); }; setTier(false); switchTab('folders'); openCoverPicker('f_home'); out.picker = !plans() && document.querySelectorAll('#modal-layer button').length > 2; closeModal(); const q = photos.find(x => x.folderId === 'f_home'); openPhotoDetail(q.id); openPhotoMoreMenu(q.id); [...document.querySelectorAll('#sheet-layer button')].find(b => b.innerText.includes('設為資料夾封面')).click(); out.cover = folders.find(f => f.id === 'f_home').coverId === q.id && !plans(); closeModal();
      switchTab('folders'); const only = visible => getVisiblePhotos().filter(x => matchesOcr(x, '220v') && !searchPhotos().includes(x)).length; out.mixed = results('220V'); out.more = only(); out.alone = results('B2 117'); document.getElementById('text-upgrade').click(); out.plans = plans(); closeModal(); setTier(true); out.pro = results('220V').includes('的文字符合'); setTier(false); photos.filter(x => matchesOcr(x, 'b2 117')).forEach(x => { x.folderId = 'f_papers'; }); out.locked = isPhotoHiddenByLock(photos.find(x => x.folderId === 'f_papers')) && !results('B2 117').includes('的文字符合'); return out; });
    return { ok: r.picker && r.cover && r.more > 0 && r.mixed.includes(`另有 ${r.more} 張照片的文字符合`) && /(^| )有 \d+ 張照片的文字符合/.test(r.alone) && !/照片 · 0/.test(r.alone) && r.plans && !r.pro && r.locked, info: JSON.stringify(r) };
  });
  T('sample photos: everyday things, no dentistry, and the text found in them can be read in them', async p => {
    const r = await p.evaluate(() => { const plain = x => x.toLowerCase().replace(/[^a-z0-9³]/g, ''), read = art => { const e = document.createElement('div'); e.innerHTML = renderArtSVG(art); return plain([...e.querySelectorAll('text')].map(x => x.textContent).join('')); };
      return { word: document.documentElement.innerHTML.match(/牙醫|牙材|診所|診間|看診|CBCT|Planmeca|\bdental|\bclinic/i)?.[0] || '', unread: photos.filter(x => x.ocrText.split(' ').some(w => !read(x.art).includes(plain(w)))).map(x => x.id), missing: photos.filter(x => !ART[x.art]).map(x => x.id), same: photos.length - new Set(photos.map(x => x.art)).size }; });
    return { ok: !r.word && !r.unread.length && !r.missing.length && r.same === 0, info: JSON.stringify(r) };
  });
  T('plan page: one page for each Pro feature, whole on a small phone, dots follow the finger', async p => {
    const r = await p.evaluate(async () => { const out = {}, two = () => new Promise(f => requestAnimationFrame(() => requestAnimationFrame(f))); setTier(false); const want = { zh: ['搜尋照片裡的文字', '在地圖上看照片', '馬賽克', '多層資料夾', '移動資料夾', '清理相似照片', '清理大型影片', '輸出 ZIP', '壓縮照片'] };
      for (const lang of ['zh', 'en']) { setLang(lang); _pwSlide = 0; openPaywall(); await two(); const track = document.getElementById('pw-hero-track'), pages = [...track.children], dots = [...document.querySelectorAll('.pw-dot')]; const on = () => dots.findIndex(d => d.style.width === '20px');
        if (want[lang]) out.pages = pages.map(x => x.children[1].children[0].innerText).join() === want[lang].join(); out[lang + 'Dots'] = dots.length === pages.length;
        out[lang + 'Cut'] = pages.flatMap((x, i) => { const s = x.children[0], b = s.getBoundingClientRect(); return [...s.querySelectorAll('div, span')].some(e => { const q = e.getBoundingClientRect(); return q.width && (q.left < b.left - 1 || q.right > b.right + 1 || q.top < b.top - 1 || q.bottom > b.bottom + 1); }) ? [i] : []; }).join();
        track.scrollLeft = track.scrollWidth; await two(); await two(); out[lang + 'Last'] = on() === pages.length - 1; openPaywall(); await new Promise(f => setTimeout(f, 60)); const again = document.getElementById('pw-hero-track'); out[lang + 'Kept'] = Math.abs(again.scrollLeft - (again.scrollWidth - again.clientWidth)) < 2; }
      return out; });
    return { ok: Object.entries(r).every(([k, v]) => k.endsWith('Cut') ? v === '' : v === true), info: JSON.stringify(r) };
  }, { viewport: { width: 320, height: 640 } });
  for (const [w, h, all] of [[390, 645, true], [375, 667, true], [430, 932, true], [375, 553, false]]) T(`plan page: both prices are on the screen when it opens (${w}x${h})`, async p => {
    const r = await p.evaluate(() => ['zh', 'en'].map(lang => { setLang(lang); setTier(false); openPaywall(); const box = document.getElementById('pw-scroll').getBoundingClientRect(), plans = document.getElementById('pw-plans'), prices = [...plans.querySelectorAll('button')].map(b => [...b.querySelectorAll('.mono')].find(e => /NT\$/.test(e.innerText)).getBoundingClientRect().bottom);
      const cut = [...document.querySelectorAll('.pw-stage')].flatMap((s, i) => { const a = s.getBoundingClientRect(); return [...s.querySelectorAll('div, span')].some(e => { const q = e.getBoundingClientRect(); return q.width && (q.top < a.top - 1 || q.bottom > a.bottom + 1); }) ? [i] : []; });
      return { picture: Math.round(document.querySelector('.pw-stage').getBoundingClientRect().height), prices: prices.length === 2 && prices.every(y => y <= box.bottom), cards: plans.getBoundingClientRect().bottom <= box.bottom, cut: cut.join() }; }));
    return { ok: r.every(x => x.prices && (x.cards || !all) && x.cut === '' && x.picture >= 120 && (h < 900 || x.picture === 204)), info: JSON.stringify(r) };
  }, { viewport: { width: w, height: h } });
  T('plan page: never tells how many Pro features there are, in words or in dots', async p => {
    const r = await p.evaluate(async () => { const out = []; for (const lang of ['zh', 'en']) { setLang(lang); setTier(false); _pwSlide = 0; openPaywall(); const n = document.querySelectorAll('.pw-dot').length, line = document.querySelector('#pw-page h2').nextElementSibling.innerText, seen = [];
      for (let i = 0; i < n; i++) { _pwSlide = i; markPaywallDot(); const dots = [...document.querySelectorAll('.pw-dot')].filter(d => d.getClientRects().length); seen.push(dots.length + ':' + dots.findIndex(d => d.style.width === '20px')); } out.push({ line, seen: seen.join() }); } return out; });
    return { ok: r[0].line === '左右滑，看看更多 Pro 功能' && r.every(x => !/[0-9九]|nine/i.test(x.line) && x.seen === '5:0,5:1,5:2,5:2,5:2,5:2,5:2,5:3,5:4'), info: JSON.stringify(r) };
  });
  T('plan page: nothing moves after the prices are placed, and the line below them is never cut in half', async p => {
    const look = () => p.evaluate(() => { const box = document.getElementById('pw-scroll').getBoundingClientRect().bottom, plans = document.getElementById('pw-plans'); return { gap: Math.round(box - plans.getBoundingClientRect().bottom), next: Math.round(plans.nextElementSibling.getBoundingClientRect().top - box) }; });
    await p.evaluate(() => { setTier(false); openPaywall(); }); const first = await look(); await p.waitForTimeout(400); const later = await look(); await p.setViewportSize({ width: 390, height: 700 }); await p.waitForTimeout(100); const taller = await look();
    return { ok: first.gap === 8 && first.next >= 0 && JSON.stringify(later) === JSON.stringify(first) && taller.gap >= 8, info: JSON.stringify({ first, later, taller }) };
  }, { viewport: { width: 390, height: 645 } });
  T('settings: a large upgrade button for free, a small line once Pro is on', async p => {
    const r = await p.evaluate(() => ['zh', 'en'].map(lang => { setLang(lang); setTier(false); switchTab('settings'); const card = document.getElementById('settings-pro'), up = document.getElementById('settings-upgrade'), a = card.getBoundingClientRect(), b = up.getBoundingClientRect(), text = up.innerText.replace(/\s+/g, ' '); setTier(true); const small = document.getElementById('settings-pro').getBoundingClientRect().height; return { card: Math.round(a.height), text, wide: b.width > innerWidth * 0.75, tall: b.height >= 52, seen: b.bottom < innerHeight / 2, whole: b.right <= a.right && b.bottom <= a.bottom, small, gone: !document.getElementById('settings-upgrade') }; }));
    await p.evaluate(() => { setLang('zh'); setTier(false); }); await p.tap('#settings-upgrade'); const opened = await p.locator('#pw-plans').count();
    return { ok: opened === 1 && r[0].text === '升級 Pro 早鳥終身版 NT$490' && /^Upgrade to Pro .*NT\$490$/.test(r[1].text) && r.every(x => x.wide && x.tall && x.seen && x.whole && x.gone && x.card > x.small * 1.8), info: JSON.stringify({ opened, r }) };
  }, { viewport: { width: 375, height: 645 } });
  T('plan page: restore finds only what was bought, privacy policy opens and comes back', async p => {
    await p.evaluate(() => { setTier(false); openPaywall(); }); const b = (text, root = '#modal-layer') => p.locator(`${root} button`, { hasText: text });
    await p.tap('#restore-btn'); await p.waitForTimeout(850); const none = await p.evaluate(() => ({ note: document.getElementById('restore-note').innerText, pro: state.isPro, again: !document.getElementById('restore-btn').disabled }));
    await p.tap('#privacy-btn'); const text = await p.locator('#privacy-page').innerText(); await p.locator('#privacy-page [aria-label="返回"]').tap(); const back = await p.locator('#pw-hero-track').count();
    await p.evaluate(() => { state.paywallPlan = 'yearly'; openPaywall(); }); await p.locator('#modal-layer button[onclick*="state.isPro=true"]').tap(); await p.evaluate(() => { state.paywallPlan = 'lifetime'; setTier(false); }); await p.reload(); await p.evaluate(() => { closeModal(); openPaywall(); }); await p.tap('#restore-btn'); await p.waitForTimeout(850);
    const found = await p.evaluate(() => ({ pro: state.isPro, plan: state.proPlan, said: document.getElementById('toast-bar').innerText, closed: document.getElementById('modal-layer').classList.contains('hidden') }));
    return { ok: /找不到購買紀錄/.test(none.note) && !none.pro && none.again && ['照片和影片', '拍攝地點', '付款', '草稿'].every(x => text.includes(x)) && back === 1 && found.pro && found.plan === 'yearly' && found.said === '已恢復購買：年度方案' && found.closed, info: JSON.stringify({ none, back, found }) };
  });
  T('Free: clean-up can be opened and tried; clearing shows the plans and keeps the choice', async p => {
    const b = (text, root = '#modal-layer') => p.locator(`${root} button`, { hasText: text }), n = () => p.evaluate(() => photos.length + ':' + state.dupGroup.length + ':' + state.deletedPhotos.length);
    await p.evaluate(() => { setTier(false); switchTab('folders'); }); const before = await n(); await p.locator('#screen-content button[onclick="openDupCleanupPreview()"]').tap(); await b('第 3 張').tap(); const label = (await b('移除 1 張').innerText()).replace(/\s+/g, ' ');
    await b('移除 1 張').tap(); const plans = /Shotfile Pro/.test(await p.locator('#sheet-layer').innerText()), kept1 = await n(); await b('✕', '#sheet-layer').tap(); const still = await b('移除 1 張').count() + ':' + await p.evaluate(() => document.querySelector('[data-cleanup]').inert); await b(/^取消$/).tap();
    await p.locator('#screen-content button[onclick="openBigVideoPreview()"]').tap(); const video = (await b('移至最近刪除').innerText()).replace(/\s+/g, ' '); await b('移至最近刪除').tap(); const plans2 = /Shotfile Pro/.test(await p.locator('#sheet-layer').innerText()), kept2 = await n();
    await p.locator('#sheet-layer button[onclick*="state.isPro=true"]').tap(); await b('移至最近刪除').tap(); const after = await p.evaluate(() => state.bigVideoCleaned && state.deletedPhotos.length === 1);
    return { ok: label === '移除 1 張 PRO' && plans && kept1 === before && still === '1:false' && video === '移至最近刪除 PRO' && plans2 && kept2 === before && after, info: JSON.stringify({ label, plans, before, kept1, still, video, plans2, kept2, after }) };
  });
  T('plan page: names everything in Pro, and shows no struck-out price', async p => {
    const r = await p.evaluate(() => { setTier(false); openPaywall(); const m = document.getElementById('modal-layer'); return { text: m.innerText, struck: [...m.querySelectorAll('*')].filter(e => getComputedStyle(e).textDecorationLine.includes('line-through')).length }; });
    return { ok: ['ZIP', '壓縮', '移動資料夾', '馬賽克', '地圖', '早鳥價', '之後調為 NT$690'].every(x => r.text.includes(x)) && !/原價|省 NT/.test(r.text) && !r.struck, info: r.struck + ' ' + r.text.replace(/\s+/g, ' ').slice(0, 200) };
  });
  T('English: no Chinese left in the interface', async p => {
    const r = await p.evaluate(async () => {
      const cjk = /[\u4e00-\u9fff]/, left = new Set(), typed = new Set(photos.flatMap(x => [x.memo, x.ocrText]).filter(Boolean));
      const scan = name => ['phone-screen', 'modal-layer', 'toast-bar', 'apple-menu-popover'].forEach(id => {
        const root = document.getElementById(id), w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (w.nextNode()) { const s = w.currentNode.textContent.trim(); if (cjk.test(s) && ![...typed].some(m => s.includes(m.slice(0, 22))) && !w.currentNode.parentElement.closest('[data-own-name], textarea, svg')) left.add(name + ': ' + s.slice(0, 30)); }
        root.querySelectorAll('[placeholder], [title]').forEach(e => { const s = (e.placeholder || '') + (e.title || ''); if (cjk.test(s)) left.add(name + ': ' + s); });
      });
      const steps = { library: () => switchTab('library'), menu: () => { openFolder('f_papers'); toggleAppleMenu(); }, sorting: () => fillAppleMenu('sort'), filtering: () => fillAppleMenu('filter'), folders: () => switchTab('folders'), search: () => setSearchWord('220V'), 'no result': () => setSearchWord('zzz'), map: () => { setSearchWord(''); switchTab('map'); }, settings: () => switchTab('settings'),
        camera: () => { switchTab('camera'); toggleCameraFolderMenu(); }, 'new folder': () => openNewFolderModal(true), viewer: () => { closeModal(); switchTab('library'); openPhotoDetail('p1'); }, video: () => openPhotoDetail('p6'), info: () => openPhotoInfoSheet('p1'), move: () => openQuickFolderPicker('p1'), delete: () => confirmSingleDelete('p1'), 'no deleted': () => { closeModal(); state.deletedPhotos = []; switchTab('deleted'); }, deleted: () => { removePhotos(['p9', 'p3']); state.unlockedFolders = {}; render(); }, 'delete forever': () => confirmDeleteForever(), restored: () => { closeModal(); state.unlockedFolders = { f_papers: true }; restoreDeleted(); switchTab('library'); }, share: () => openSingleShare('p1'), shared: () => finishShare('訊息'),
        tags: () => { closeModal(); openTagManager(); }, 'delete tag': () => confirmDeleteTag(allTags[0].id), 'tag toast': () => { openTagManager(); addManagedTag({ elements: [{ value: allTags[0].en }] }); }, 'selected tags': () => { closeModal(); state.tab = 'library'; state.selectMode = true; state.selectedPhotoIds = ['p1', 'p2']; render(); openSelectedTags(); }, 'move selected': () => openQuickFolderPicker(null), 'edit selected': () => { closeModal(); openSelectedEdit(); }, 'note selected': () => openSelectedMemo(), 'move folder': () => openFolderMove('f_home'), 'more menu': () => { closeModal(); openPhotoDetail('p1'); openPhotoMoreMenu('p1'); },
        'folder menu': () => { closeModal(); switchTab('folders'); openFolderMenu('f_home'); }, 'rename folder': () => openRenameFolder('f_home'), cover: () => { closeModal(); openCoverPicker('f_home'); }, 'delete folder': () => { closeModal(); confirmDeleteFolder('f_home'); }, pinned: () => { closeModal(); togglePin('f_home'); }, unpinned: () => togglePin('f_home'), 'empty folder': () => { folders.push({ id: 'ee', parentId: null, name: 'E', nameEn: 'E', locked: false, coverId: null }); openFolder('ee'); }, 'no tagged': () => { setMediaFilter('memo'); }, 'no places': () => { const keep = photos; photos = []; switchTab('map'); photos = keep; },
        paywall: () => openPaywall(), onboarding: () => openOnboarding(), temp: () => openTempCleanupPreview(), import: () => openImportModal(), migrate: () => openMigrateModal(), backup: () => openBackupModal(), markup: () => { closeModal(); openMarkupEditor('p1'); }, 'big video': () => { closeModal(); openBigVideoPreview(); }, similar: () => openDupCleanupPreview(), cleaned: () => { closeModal(); confirmDupDelete(); switchTab('folders'); } };
      for (const pro of [true, false]) { state.isPro = pro; setLang('en'); for (const [name, go] of Object.entries(steps)) { go(); scan(name); } closeModal(); }
      const src = [...document.scripts].map(x => x.textContent).join('\n');
      for (const m of src.matchAll(/(?:\btr|showToast)\('([^']*)'\)/g)) if (cjk.test(m[1]) && !EN[m[1]] && m[1] !== '中文') left.add('no translation: ' + m[1]);
      return [...left];
    });
    return { ok: !r.length, info: r.length ? `${r.length} left, e.g. ${r.slice(0, 4).join(' | ')}` : 'ok' };
  });
  T('viewer delete asks first; Cancel returns to the photo', async p => {
    const has = () => p.evaluate(() => photos.some(x => x.id === 'p1'));
    await p.tap(tile('p1')); await p.tap('#modal-layer [aria-label="Delete"]'); const asked = await has();
    await p.locator('#modal-layer button', { hasText: /^取消$/ }).tap(); const back = await p.locator('#modal-layer [aria-label="Delete"]').count(), kept = await has();
    await p.tap('#modal-layer [aria-label="Delete"]'); await p.locator('#modal-layer button', { hasText: /^刪除$/ }).tap(); const gone = !(await has());
    return { ok: asked && back === 1 && kept && gone, info: JSON.stringify({ asked, back, kept, gone }) };
  });
  T('bulk delete asks first; Cancel keeps the selection', async p => {
    await p.locator('.header-row .pill-btn').tap(); await p.tap(tile('p4')); await p.tap(tile('p5'));
    const read = () => p.evaluate(() => [photos.length, state.selectedPhotoIds.length]); const del = p.locator('#floating-select-bar button', { hasText: '刪除' });
    await del.tap(); const title = await p.locator('#modal-layer [role="alertdialog"]').innerText(); await p.locator('#modal-layer button', { hasText: /^取消$/ }).tap(); const kept = await read();
    await del.tap(); await p.locator('#modal-layer button', { hasText: /^刪除$/ }).tap(); const after = await read();
    return { ok: /2 個/.test(title) && kept + '' === '28,2' && after + '' === '26,0', info: JSON.stringify({ kept, after }) };
  });
  for (const [w, h] of [[390, 844], [375, 667], [320, 568]]) T(`double tap on delete does not delete (${w}x${h})`, async p => {
    const twice = async loc => { const r = await loc.boundingBox(), x = r.x + r.width / 2, y = r.y + r.height / 2; await p.touchscreen.tap(x, y); await p.touchscreen.tap(x, y); };
    await p.tap(tile('p1')); await twice(p.locator('#modal-layer [aria-label="Delete"]')); const a = await p.evaluate(() => photos.length); await p.evaluate(() => closeModal());
    await p.locator('.header-row .pill-btn').tap(); await p.tap(tile('p4')); await twice(p.locator('#floating-select-bar button', { hasText: '刪除' })); const b2 = await p.evaluate(() => photos.length);
    return { ok: a === 28 && b2 === 28, info: `viewer=${a} bulk=${b2}, expected 28` };
  }, { viewport: { width: w, height: h } });
  T('temporary photos: locked ones are hidden and left alone', async p => {
    await p.evaluate(() => { state.tempPhotoIds = ['p1', 'p3']; render(); });
    const banner = () => p.evaluate(() => document.getElementById('screen-content').innerText.match(/暫存於.*項目/)?.[0] || '');
    const before = await banner(); await p.locator('button', { hasText: /^檢視$/ }).tap(); const sheet = await p.locator('#modal-layer').innerText();
    await p.locator('#modal-layer button', { hasText: /^移除/ }).tap(); const after = await banner(), left = await p.evaluate(() => state.tempPhotoIds.join());
    await p.evaluate(() => { openFolder('f_papers'); switchTab('library'); }); const unlocked = await banner();
    return { ok: /1 個/.test(before) && !/家具/.test(sheet) && after === '' && left === 'p3' && /1 個/.test(unlocked), info: JSON.stringify({ before, cbct: /家具/.test(sheet), after, left, unlocked }) };
  });
  T('folder covers never show a locked photo', async p => {
    const r = await p.evaluate(() => {
      const art = photos.find(x => x.id === 'p1').art, shown = []; photos.forEach(x => { if (x.id !== 'p1' && x.art === art) x.art = 'pipes'; });
      const mark = renderArtSVG(art).replace(/\s+/g, ' ').slice(0, 400), look = () => { const d = document.createElement('div'); d.innerHTML = renderArtSVG(art); return document.getElementById('screen-content').innerHTML.includes(d.innerHTML.trim()); };
      assignPhotoFolder('p1', 'f_papers'); closeModal(); switchTab('folders'); shown.push(look());
      photos.find(x => x.id === 'p1').folderId = 'f_home_dec'; const sub = folders.find(f => f.id === 'f_home_dec'); sub.locked = true; sub.coverId = 'p1'; render(); shown.push(look()); openFolder('f_home'); shown.push(look());
      sub.locked = false; render(); return { shown, control: look() };
    });
    return { ok: !r.shown.some(Boolean) && r.control, info: JSON.stringify(r) };
  });
  const home = async p => { // opened from the iPhone home screen: 47pt status bar, 34pt home indicator
    await p.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    await (await p.context().newCDPSession(p)).send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34 } }); await p.reload();
  };
  T('home screen: a solid strip covers the status bar on every screen', async p => {
    await home(p);
    const r = await p.evaluate(() => {
      const bad = [], strip = document.getElementById('status-strip'), rgb = h => `rgb(${[1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)).join(', ')})`;
      const look = (name, want) => { const b = strip.getBoundingClientRect(), s = getComputedStyle(strip); if (document.elementFromPoint(195, 2) !== strip || s.position !== 'fixed' || b.width < innerWidth || b.top !== 0 || b.height !== 47 || s.backgroundColor !== want) bad.push(`${name}: ${s.position} ${b.width}x${b.height} ${s.backgroundColor}, want ${want}`); };
      for (const th of ['light', 'dark']) { setThemePref(th); const bg = rgb(ph().bg);
        for (const x of ['library', 'folders', 'map', 'settings', 'deleted']) { switchTab(x); look(th + ' ' + x, bg); }
        switchTab('camera'); look('camera', 'rgb(0, 0, 0)'); switchTab('library'); openPhotoDetail('p1'); look('viewer', 'rgb(0, 0, 0)'); openQuickFolderPicker('p1'); look('sheet on photo', 'rgb(0, 0, 0)'); openPaywall(); look('paywall', bg); closeModal();
        openQuickFolderPicker('p1'); look('sheet', `rgb(${bg.match(/\d+/g).map(v => Math.round(v * 0.45)).join(', ')})`); closeModal(); look('closed', bg); }
      return bad; });
    return { ok: !r.length, info: r.slice(0, 3).join(' | ') || 'ok' };
  });
  T('home screen: page starts below the status bar, so iOS has nothing to blur', async p => {
    await p.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true })); await (await p.context().newCDPSession(p)).send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 34 } }); await p.setViewportSize({ width: 390, height: 797 }); await p.reload();
    const r = await p.evaluate(() => { const strip = document.getElementById('status-strip'), bad = [];
      const look = name => { const b = strip.getBoundingClientRect(); if (b.top !== 0 || b.width !== 390 || b.height < 16 || document.elementFromPoint(195, 2) !== strip) bad.push(`${name}: strip ${b.width}x${b.height}`); for (const e of document.querySelectorAll('#phone-screen button')) { const q = e.getBoundingClientRect(); if (q.width && q.bottom > 0 && q.top < b.height && q.top >= 0 && !e.closest('.no-scrollbar .photo-tile')) bad.push(`${name}: ${e.innerText.trim() || e.ariaLabel}@${Math.round(q.top)}`); } };
      for (const x of ['library', 'folders', 'map', 'settings', 'deleted', 'camera']) { switchTab(x); look(x); } switchTab('library'); openPhotoDetail('p1'); look('viewer'); openPaywall(); look('paywall'); closeModal(); openOnboarding(); look('onboarding'); closeModal();
      return { bad, style: document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]').content, bottom: Math.round(document.getElementById('phone-screen').getBoundingClientRect().bottom) }; });
    return { ok: !r.bad.length && r.style === 'default' && r.bottom === 797, info: JSON.stringify(r) };
  });
  T('home screen: nothing to tap sits under the status bar, app reaches the bottom', async p => {
    await home(p);
    const r = await p.evaluate(() => {
      const bad = [], steps = { library: () => switchTab('library'), folder: () => openFolder('f_home'), folders: () => switchTab('folders'), map: () => switchTab('map'), settings: () => switchTab('settings'), deleted: () => switchTab('deleted'), camera: () => switchTab('camera'), viewer: () => { switchTab('library'); openPhotoDetail('p1'); }, markup: () => openMarkupEditor('p1'), paywall: () => openPaywall(), onboarding: () => openOnboarding() };
      for (const [n, go] of Object.entries(steps)) { go(); for (const e of document.querySelectorAll('#phone-screen button, #phone-screen h1, #phone-screen h2')) { const b = e.getBoundingClientRect(); if (b.width && b.top < 47) bad.push(`${n}: ${(e.getAttribute('aria-label') || e.textContent).trim().slice(0, 12)}@${Math.round(b.top)}`); } }
      const h = getComputedStyle(document.documentElement);
      return { bad, bottom: document.getElementById('phone-screen').getBoundingClientRect().bottom, screen: innerHeight, html: [h.position, document.documentElement.getBoundingClientRect().height], scroll: document.scrollingElement.scrollHeight - innerHeight }; });
    return { ok: !r.bad.length && r.bottom === r.screen && r.html[0] === 'static' && r.html[1] >= r.screen && r.scroll <= 0, info: JSON.stringify(r) };
  });
  T('home screen: nothing sits close to another button while selecting or in recently deleted', async p => {
    await home(p);
    const r = await p.evaluate(() => { const gap = id => Math.round(document.getElementById('fab-camera').getBoundingClientRect().top - document.getElementById(id).getBoundingClientRect().bottom); switchTab('library'); toggleSelectMode(); togglePhotoSelectionDOM('p4'); const alone = ['fab-camera', 'bottom-tab-bar', 'floating-tag-rail'].every(id => !document.getElementById(id).getClientRects().length), [a, b, c] = [...document.querySelectorAll('#floating-select-bar button span')].map(e => e.getBoundingClientRect()), select = alone && a.right + 60 < b.left && b.right + 60 < c.left; state.selectMode = false; removePhotos(['p4', 'p5']); switchTab('deleted'); const [d, k] = [...document.querySelectorAll('#deleted-bar button')].map(e => e.getBoundingClientRect()); return { select, deleted: gap('deleted-bar'), apart: k.left - d.right }; });
    return { ok: r.select && r.deleted >= 4 && r.apart > 60, info: JSON.stringify(r) };
  });
  T('every start opens on the welcome page; the choice there opens that page and is kept', async p => {
    const look = () => p.evaluate(() => ({ welcome: !document.getElementById('modal-layer').classList.contains('hidden') && /生活留白/.test(document.getElementById('modal-layer').innerText), tab: state.tab, start: state.startupPage })), pick = async x => { await p.locator('#modal-layer button', { hasText: x }).tap(); return look(); };
    await p.evaluate(() => { openFolder('f_home'); openPhotoDetail('p1'); }); await p.refresh(); const first = await look(), camera = await pick('直接拍照'); await p.refresh(); const second = await look(), album = await pick('先看相簿'); await p.refresh(); const third = await look();
    return { ok: [first, second, third].every(x => x.welcome) && !camera.welcome && camera.tab === 'camera' && second.start === 'camera' && !album.welcome && album.tab === 'library' && third.start === 'library', info: JSON.stringify({ first, camera, second, album, third }) };
  });
  for (const [w, h] of [[390, 645], [390, 844], [375, 553], [320, 568]]) T(`welcome page: fills the screen, two large choices with readable copper text (${w}x${h})`, async p => {
    const r = await p.evaluate(() => { const lum = x => { const v = x.map(n => n / 255).map(n => n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4); return v[0] * 0.2126 + v[1] * 0.7152 + v[2] * 0.0722; }, rgb = x => x.match(/[\d.]+/g).slice(0, 3).map(Number), contrast = (a, b) => { const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); }, out = [];
      for (const lang of ['zh', 'en']) for (const theme of ['light', 'dark']) { setThemePref(theme); setLang(lang); openOnboarding(); const page = document.querySelector('#modal-layer > div'), cards = [...page.querySelectorAll('.start-choice')], b = cards.map(x => x.getBoundingClientRect()), h2 = page.querySelector('h2'), range = document.createRange(); range.selectNodeContents(h2); const line = range.getBoundingClientRect();
        const cam = document.getElementById('start-camera'), box = cam.getBoundingClientRect(), noPicture = !cam.querySelector('svg[viewBox="0 0 240 240"], img') && [...cam.querySelectorAll('span')].every(e => { const q = e.getBoundingClientRect(); return !q.width || q.left >= box.left && q.right <= box.right && q.top >= box.top && q.bottom <= box.bottom; }) && cam.children[0].getBoundingClientRect().height > 28;
        const spill = cards.some(x => { const q = x.getBoundingClientRect(); return [...x.children[0].children].some(e => { const y = e.getBoundingClientRect(); return y.top < q.top || y.bottom > q.bottom || e.scrollWidth > e.clientWidth + 1; }); });
        out.push({ fits: page.scrollHeight <= page.clientHeight + 1, end: Math.round(page.getBoundingClientRect().bottom - b[1].bottom), title: Math.round(line.width / innerWidth * 100), inside: line.right <= innerWidth, noPicture, cards: b.map(x => Math.round(x.height)).join(), spill, contrast: Math.min(...cards.map(x => contrast(getComputedStyle(x.children[0].children[1]).color, getComputedStyle(x).backgroundColor)), contrast(getComputedStyle(page.querySelector('p')).color, getComputedStyle(page).backgroundColor)).toFixed(1) }); }
      return out; });
    return { ok: r.every(x => x.fits && x.end < 70 && x.title >= 70 && x.inside && x.noPicture && !x.spill && x.contrast >= 4.5 && x.cards.split(',').every(y => y >= 104)), info: JSON.stringify(r) };
  }, { viewport: { width: w, height: h } });
  T('system album reminder: absent until a photo is sent there, gone again after removing it', async p => {
    const text = () => p.locator('#screen-content').innerText().then(x => x.match(/暫存於.*項目/)?.[0] || ''), first = await text();
    await p.tap(tile('p4')); await p.tap('#modal-layer [aria-label="Share"]'); await p.locator('button', { hasText: '暫存至系統' }).tap(); await p.evaluate(() => closeModal()); const used = await text();
    await button(p, /^檢視$/, '#screen-content').tap(); await p.locator('#modal-layer button', { hasText: /^移除/ }).tap(); const last = await text(); await p.evaluate(() => demoTempCleanup()); const guide = await p.locator('#modal-layer').innerText();
    return { ok: first === '' && /1 個/.test(used) && last === '' && /移除 \(1\)/.test(guide), info: JSON.stringify({ first, used, last }) };
  });
  T('start page setting opens the camera next time', async p => {
    await p.evaluate(() => switchTab('settings')); await p.locator('button', { hasText: /^相機$/ }).tap(); await p.reload(); const v = await p.evaluate(() => state.tab); return { ok: v === 'camera', info: v };
  });
  T('no top bar; appearance, language and plan are in Settings', async p => {
    const top = await p.locator('.header-row').boundingBox(); await p.evaluate(() => switchTab('settings'));
    const tap = x => p.locator('#settings-display button', { hasText: x }).tap(), read = () => p.evaluate(() => [state.themePref, state.theme, state.lang, state.isPro].join());
    const a = await read(); await tap('深色'); await tap('免費'); await tap('English'); const b2 = await read(); await p.reload(); const c = await read();
    return { ok: top.y === 0 && a === 'system,light,zh,true' && b2 === 'dark,dark,en,false' && c === b2, info: JSON.stringify({ headerTop: top.y, start: a, chosen: b2, reopened: c }) };
  });
  T('appearance follows the system by default', async p => {
    const bg = () => p.evaluate(() => state.theme + ' ' + document.getElementById('phone-screen').style.background); const r = [await bg()];
    await p.emulateMedia({ colorScheme: 'dark' }); await p.waitForTimeout(50); r.push(await bg()); await p.reload(); r.push(await bg());
    await p.evaluate(() => setThemePref('light')); r.push(await bg()); await p.emulateMedia({ colorScheme: 'light' }); await p.emulateMedia({ colorScheme: 'dark' }); r.push(await bg());
    return { ok: r.map(x => x.split(' ')[0]).join() === 'light,dark,dark,light,light', info: r.map(x => x.split(' ')[0]).join() };
  });
  T('timeline handle never covers the header buttons', async p => {
    const gap = () => p.evaluate(() => { document.getElementById('screen-content').scrollTop = 1; return new Promise(res => setTimeout(() => res(Math.round(document.getElementById('scrub-handle').getBoundingClientRect().top - Math.max(...[...document.querySelectorAll('.header-row button')].map(e => e.getBoundingClientRect().bottom)))), 60)); });
    const plain = await gap(); await home(p); const installed = await gap(); await p.setViewportSize({ width: 1200, height: 950 }); await p.reload(); const desktop = await gap();
    return { ok: [plain, installed, desktop].every(x => x >= 0), info: JSON.stringify({ plain, installed, desktop }) };
  });
  const order = p => p.evaluate(() => photos.map(x => x.id).join());
  T('recently deleted: restore puts photos back as they were', async p => {
    await p.evaluate(() => { state.tempPhotoIds = ['p1', 'p3']; });
    const before = await order(p), was = await p.evaluate(() => JSON.stringify([photos.find(x => x.id === 'p1'), [...state.tempPhotoIds].sort()]));
    await p.evaluate(() => { deleteSinglePhoto('p1'); removePhotos(['p4', 'p7', 'p5']); removePhotos(['p2']); }); await p.tap('#tab-folders'); await p.tap('#open-deleted');
    const n = await p.locator('[data-deleted-id]').count(); await p.tap('[data-deleted-id="p4"]'); await p.locator('#deleted-bar button', { hasText: '復原 (1)' }).tap();
    const one = await p.evaluate(() => [photos.some(x => x.id === 'p4'), photos.some(x => x.id === 'p1')].join()); await p.locator('#deleted-bar button', { hasText: '全部復原' }).tap();
    const empty = await p.getByText('沒有最近刪除的項目').count(), same = await p.evaluate(() => JSON.stringify([photos.find(x => x.id === 'p1'), [...state.tempPhotoIds].sort()])) === was, after = await order(p);
    return { ok: n === 5 && one === 'true,false' && empty === 1 && same && after.split(',').sort().join() === before.split(',').sort().join(), info: JSON.stringify({ n, one, empty, same, sameOrder: after === before }) };
  });
  T('recently deleted: one delete, one restore keeps the exact order', async p => {
    const before = await order(p); await p.evaluate(() => { removePhotos(['p2']); removePhotos(['p9', 'p1', 'p6']); switchTab('deleted'); restoreDeleted(); }); const after = await order(p); return { ok: before === after, info: before === after ? 'same' : after };
  });
  T('recently deleted: deleting forever asks first, double tap is safe', async p => {
    await p.evaluate(() => { removePhotos(['p4', 'p5']); switchTab('deleted'); }); await p.tap('[data-deleted-id="p5"]'); const left = () => p.evaluate(() => state.deletedPhotos.map(d => d.photo.id).join());
    const b2 = await p.locator('#deleted-bar button', { hasText: '刪除 (1)' }).boundingBox(), x = b2.x + b2.width / 2, y = b2.y + b2.height / 2; await p.touchscreen.tap(x, y); await p.touchscreen.tap(x, y); const a = await left();
    await p.evaluate(() => { closeModal(); confirmDeleteForever(); }); const title = await p.locator('[role="alertdialog"]').innerText(); await p.locator('#modal-layer button', { hasText: /^永久刪除$/ }).tap(); const c = await left();
    return { ok: a.split(',').length === 2 && /無法復原/.test(title) && c === 'p4', info: JSON.stringify({ afterDoubleTap: a, after: c }) };
  });
  T('recently deleted: locked photos stay hidden, old ones expire', async p => {
    const r = await p.evaluate(() => { removePhotos(['p3', 'p4', 'p5']); switchTab('deleted'); const ids = () => [...document.querySelectorAll('[data-deleted-id]')].map(e => e.dataset.deletedId).sort().join(); const locked = ids(), note = /另有 1 個項目/.test(document.getElementById('screen-content').innerText);
      toggleAllDeleted(); deleteForever(); const kept = state.deletedPhotos.map(d => d.photo.id).join(); state.unlockedFolders.f_papers = true; render(); const open = ids();
      state.deletedPhotos[0].deletedAt = Date.now() - 28.5 * 864e5; render(); const days = document.querySelector('[data-deleted-id]').innerText.match(/剩.*天/)[0]; state.deletedPhotos[0].deletedAt = Date.now() - 30 * 864e5; render(); return { locked, note, kept, open, days, expired: ids() }; });
    return { ok: r.locked === 'p4,p5' && r.note && r.kept === 'p3' && r.open === 'p3' && r.days === '剩 2 天' && r.expired === '', info: JSON.stringify(r) };
  });
  T('recently deleted: cleaned-up photos and videos can be restored', async p => {
    const r = await p.evaluate(() => { const v = getBigVideo().id; removePhotos([v]); state.bigVideoCleaned = true; openDupCleanupPreview(); confirmDupDelete(); switchTab('deleted'); const n = document.querySelectorAll('[data-deleted-id]').length; restoreDeleted(); switchTab('folders'); const s = document.getElementById('screen-content').innerText; return { n, video: getBigVideo()?.id === v, group: /相似照片（3 張）/.test(s), big: /大型影片（\d+ MB）/.test(s) }; });
    return { ok: r.n === 3 && r.video && r.group && r.big, info: JSON.stringify(r) };
  });
  // regressions that must keep working
  T('drag select + click toggle (mouse)', async p => {
    await p.evaluate(() => demoSwipeSelect()); const a = await p.locator('.photo-tile').nth(0).boundingBox(), z = await p.locator('.photo-tile').nth(2).boundingBox();
    await p.mouse.move(a.x + 20, a.y + 20); await p.mouse.down(); await p.mouse.move(z.x + 20, z.y + 20, { steps: 6 }); await p.mouse.up(); const n = await p.evaluate(() => state.selectedPhotoIds.length); return { ok: n === 3, info: 'selected=' + n };
  }, { hasTouch: false, isMobile: false, viewport: { width: 1200, height: 950 } });
  // Fingers on the screen: points are [x, y] pairs, one message per frame like a real touch screen
  const touch = async p => { const cdp = await p.context().newCDPSession(p); return async (type, ...pts) => { await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) }); await p.waitForTimeout(16); }; };
  const drag = async (p, from, to, { steps = 8, lift = true, hold = 0 } = {}) => { const send = await touch(p); await send('touchStart', from); for (let i = 1; i <= steps; i++) await send('touchMove', [from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps]); if (hold) await p.waitForTimeout(hold); if (lift) { await send('touchEnd'); await p.waitForTimeout(420); } return send; };
  const pinch = async (p, y, dists, hold = 120) => { const send = await touch(p), at = d => [[195 - d, y], [195 + d, y]]; await send('touchStart', ...at(dists[0])); for (const d of dists.slice(1)) await send('touchMove', ...at(d)); await p.waitForTimeout(hold); await send('touchEnd'); };
  T('pinch changes columns', async p => {
    const cols = () => p.evaluate(() => state.gridCols); await pinch(p, 400, [40, 45, 52, 58]); const bigger = await cols(); await p.waitForTimeout(800);
    await pinch(p, 400, [100, 90, 80, 74]); const back = await cols(); await p.waitForTimeout(800); await pinch(p, 400, [60, 61, 62]); const same = await cols(); await p.waitForTimeout(800);
    const left = await p.evaluate(() => document.querySelectorAll('.grid-layer, .is-zooming').length); return { ok: bigger === 3 && back === 4 && same === 4 && left === 0, info: JSON.stringify({ bigger, back, same, left }) };
  });
  T('pinch is smooth: follows the fingers, no relayout on the way, no jump at the end', async p => {
    await p.evaluate(() => { document.getElementById('screen-content').scrollTop = 90; });
    const start = await p.evaluate(() => [...document.querySelectorAll('.photo-tile')].find(e => { const b = e.getBoundingClientRect(); return b.left < 180 && b.right > 180 && b.bottom + 3 > 430; }).dataset.photoId);
    await p.evaluate(() => {
      const stack = document.querySelector('.grid-stack'); window.__log = []; window.__cols = new Set();
      const tick = () => {
        const top = [...stack.children].sort((a, b) => b.style.opacity - a.style.opacity || (b.style.zIndex || 0) - (a.style.zIndex || 0))[0], r = top.firstElementChild?.getBoundingClientRect();
        window.__cols.add(getComputedStyle(document.getElementById('photo-grid')).getPropertyValue('--grid-cols'));
        if (r) window.__log.push({ w: r.width, y: r.top, clone: top.className === 'grid-layer' }); window.__raf = requestAnimationFrame(tick); }; tick(); });
    const dists = Array.from({ length: 16 }, (_, i) => 60 + i * 1.6); const send = await touch(p); await send('touchStart', [195 - 60, 430], [195 + 60, 430]); for (const d of dists) await send('touchMove', [195 - d, 430], [195 + d, 430]);
    const during = await p.evaluate(() => ({ cols: [...window.__cols].join(), widths: new Set(window.__log.map(x => Math.round(x.w * 2))).size }));
    await p.waitForTimeout(120); await send('touchEnd'); await p.waitForTimeout(900);
    const r = await p.evaluate(id => { cancelAnimationFrame(window.__raf); const steps = window.__log.map((x, i, a) => i && x.clone === a[i - 1].clone ? Math.abs(x.y - a[i - 1].y) : 0), f = document.querySelector(`[data-photo-id="${id}"]`).getBoundingClientRect(); const last = window.__log.map(x => x.clone).lastIndexOf(true);
      return { endJump: +Math.max(...steps.slice(last - 4, last + 1)).toFixed(1), handover: +Math.abs(window.__log[last].y - document.querySelector('.photo-tile').getBoundingClientRect().top).toFixed(1), top: Math.round(f.top), bottom: Math.round(f.bottom), cols: state.gridCols }; }, start);
    return { ok: during.cols === '4' && during.widths >= 10 && r.cols === 3 && r.endJump < 2.5 && r.handover < 1.5 && r.top <= 430 && r.bottom >= 430, info: JSON.stringify({ during, ...r }) };
  });
  T('viewer: swipe to the photo before or after, first and last stay put', async p => {
    const now = () => p.evaluate(() => ({ id: document.querySelector('#modal-layer > [data-viewer]')?.dataset.viewer, date: document.querySelector('[data-viewer] button .truncate')?.previousElementSibling.innerText, left: document.querySelectorAll('[data-beside]').length, moved: document.querySelector('.viewer-track')?.style.transform }));
    const ids = await p.evaluate(() => { switchTab('library'); const l = getFilteredPhotos().map(x => x.id); openPhotoDetail(l[0]); return l; }); const y = 400, seen = [];
    const go = async (from, to, opt) => { await drag(p, [from, y], [to, y], opt); const n = await now(); seen.push(ids.indexOf(n.id) + (n.left || n.moved ? '!' : '')); };
    await go(120, 320); await go(300, 80); await go(300, 80); await go(120, 320); await go(300, 270, { hold: 200 }); // first photo; next; next; back one; a small nudge
    await p.evaluate(id => openPhotoDetail(id), ids[ids.length - 1]); await go(300, 80); const last = seen.pop();
    return { ok: seen.join() === '0,1,2,1,1' && last === ids.length - 1 + '', info: JSON.stringify({ seen, last, n: ids.length }) };
  });
  T('viewer: pull down puts the photo back in the grid, a small pull springs back', async p => {
    const look = () => p.evaluate(() => { const v = document.querySelector('#modal-layer > [data-viewer]'); return { open: !!v, bg: v && getComputedStyle(v).backgroundColor, moved: v && v.querySelector('.square').style.transform, hiddenTiles: [...document.querySelectorAll('.photo-tile')].filter(e => e.style.visibility).length, leaving: document.querySelectorAll('.viewer-leaving').length, tab: state.tab }; });
    const id = await p.evaluate(() => { switchTab('library'); const l = getFilteredPhotos(); openPhotoDetail(l[l.length - 1].id); return l[l.length - 1].id; }); // its tile is far down the grid
    await drag(p, [200, 300], [205, 350], { hold: 200 }); const small = await look(); const send = await drag(p, [200, 300], [210, 480], { lift: false }); const mid = await look(); await send('touchEnd'); await p.waitForTimeout(420); const done = await look();
    const inView = await p.evaluate(id => { const b = document.querySelector(`[data-photo-id="${id}"]`).getBoundingClientRect(); return b.top > 40 && b.bottom < innerHeight - 100; }, id);
    await p.evaluate(() => { switchTab('map'); openPhotoDetail('p1'); }); await drag(p, [200, 300], [200, 520]); const map = await look();
    return { ok: small.open && !small.moved && small.bg === 'rgb(0, 0, 0)' && !small.hiddenTiles && mid.open && mid.hiddenTiles === 1 && mid.bg !== small.bg && !done.open && !done.hiddenTiles && !done.leaving && inView && !map.open && map.tab === 'map' && !map.leaving, info: JSON.stringify({ small, mid, done, inView, map }) };
  });
  T('viewer: swipe up opens the info, pulling a sheet down closes it', async p => {
    const sheet = () => p.evaluate(() => document.querySelector('#sheet-layer textarea') ? 'info' : document.getElementById('sheet-layer') ? 'other' : document.querySelector('#modal-layer > [data-viewer]')?.dataset.viewer || 'closed'), seen = [];
    await p.evaluate(() => { switchTab('library'); openPhotoDetail('p1'); }); await drag(p, [200, 500], [200, 330]); seen.push(await sheet()); const top = await p.evaluate(() => Math.round(document.querySelector('#sheet-layer > div > div').getBoundingClientRect().top));
    await drag(p, [195, top + 30], [195, top + 60], { hold: 200 }); seen.push(await sheet()); await drag(p, [195, top + 30], [195, top + 260]); seen.push(await sheet());
    await p.tap('#modal-layer [aria-label="Delete"]'); const y = await p.evaluate(() => Math.round(document.querySelector('#sheet-layer > div > div').getBoundingClientRect().top)); await drag(p, [195, y + 20], [195, y + 220]); seen.push(await sheet()); const kept = await p.evaluate(() => photos.some(x => x.id === 'p1'));
    await p.evaluate(() => { closeModal(); openImportModal(); }); const m = await p.evaluate(() => Math.round(document.querySelector('#modal-layer > div > div').getBoundingClientRect().top)); const n = await p.evaluate(() => photos.length); await drag(p, [195, m + 20], [195, m + 300]); const imported = await p.evaluate(() => document.getElementById('modal-layer').classList.contains('hidden') && photos.length);
    return { ok: seen.join() === 'info,info,p1,p1' && kept && imported === n, info: JSON.stringify({ seen, kept, imported, n }) };
  });
  T('viewer swipe: photo follows the finger, buttons switch with it at once', async p => {
    const ids = await p.evaluate(() => { switchTab('library'); const l = getFilteredPhotos().map(x => x.id); state.markups[l[2]] = [{ type: 'mosaic', x: 10, y: 10, width: 60, height: 60 }]; openPhotoDetail(l[1]); return l; });
    const send = await drag(p, [300, 400], [200, 400], { lift: false }); const mid = await p.evaluate(() => { const q = [...document.querySelectorAll('.viewer-track .square')].map(e => Math.round(e.getBoundingClientRect().left)); return { q, hidden: !!document.querySelector('[data-beside] [data-markup]') }; });
    await send('touchMove', [120, 400]); await send('touchEnd'); const right = await p.evaluate(id => ({ viewer: document.querySelector('[data-viewer]').dataset.viewer === id, del: document.querySelector('#modal-layer [aria-label="Delete"]').getAttribute('onclick').includes(`'${id}'`) }), ids[2]);
    await send('touchStart', [300, 400]); for (const x of [260, 200, 120]) await send('touchMove', [x, 400]); await send('touchEnd'); await p.waitForTimeout(420); const quick = await p.evaluate(() => document.querySelector('[data-viewer]').dataset.viewer); // again before it has stopped
    await drag(p, [6, 400], [300, 400]); const edge = await p.evaluate(() => document.querySelector('[data-viewer]')?.dataset.viewer); // from the edge it turns the photo too, it never leaves
    const [c, l, r] = mid.q; return { ok: near(c, -75, 16) /* moved 100, less the few pixels before a swipe is recognised */ && c - l === 390 && r - c === 390 && mid.hidden && right.viewer && right.del && quick === ids[3] && edge === ids[2], info: JSON.stringify({ mid, right, quick: ids.indexOf(quick), edge: ids.indexOf(edge) }) };
  });
  T('starred photos have their own place, and a new star shows up there', async p => {
    const card = () => p.locator('#open-starred .mono').innerText(), tiles = () => p.locator('.photo-tile').evaluateAll(l => l.map(e => e.dataset.photoId));
    await p.tap('#tab-folders'); const before = +(await card()); await p.tap('#open-starred'); const first = await tiles(), title = await p.locator('.header-row .h1-title').innerText(), locked = await p.evaluate(ids => ids.some(id => isPhotoHiddenByLock(photos.find(x => x.id === id))), first);
    await p.tap('.header-row [aria-label="Back"]'); const back = await p.evaluate(() => state.tab); await p.evaluate(() => { switchTab('library'); openPhotoDetail('p6'); }); await p.tap('#modal-layer [aria-label="Star"]'); await p.tap('#modal-layer [aria-label="Back"]');
    await p.tap('#tab-folders'); const after = +(await card()); await p.tap('#open-starred'); const added = (await tiles()).includes('p6') && await p.locator('[data-photo-id="p6"] [data-star]').count() === 1;
    await p.tap(tile('p6')); await p.tap('#modal-layer [aria-label="Star"]'); const beside = await p.evaluate(() => { const s = document.querySelector('[data-stage]').dataset; return [s.prev, s.next].filter(Boolean).every(id => photos.find(x => x.id === id).starred) && !!(s.prev || s.next); }); await p.tap('#modal-layer [aria-label="Back"]'); const gone = !(await tiles()).includes('p6');
    await p.evaluate(() => { photos.forEach(x => { x.starred = false; }); render(); }); const empty = (await p.locator('#screen-content').innerText()).includes('還沒有加星號的照片');
    return { ok: before === first.length && before > 0 && !locked && title === '已加星號' && back === 'folders' && after === before + 1 && added && beside && gone && empty, info: JSON.stringify({ before, shown: first.length, title, locked, back, after, added, beside, gone, empty }) };
  });
  T('swipe back: every page with a back button', async p => {
    const at = () => p.evaluate(() => [state.tab, state.activeFolderId || state.mediaFilter, document.getElementById('modal-layer').classList.contains('hidden') ? '' : 'modal', document.querySelectorAll('.back-page, .back-dim').length || ''].filter(Boolean).join(':'));
    const from = async (go, x = 6) => { await p.evaluate(go); await drag(p, [x, 420], [x + 260, 430]); return at(); };
    const r = {
      folder: await from(() => { switchTab('folders'); openFolder('f_cafe'); }), subfolder: await from(() => { openFolder('f_home'); openFolder('f_home_dec'); }), anywhere: await from(() => { switchTab('folders'); openFolder('f_cafe'); }, 90),
      settings: await from(() => switchTab('settings')), settingsFromFolder: await from(() => { openFolder('f_fair'); switchTab('settings'); }), filter: await from(() => { switchTab('folders'); quickFilter('video'); }),
      deleted: await from(() => { switchTab('folders'); switchTab('deleted'); }), viewer: await from(() => { switchTab('library'); openPhotoDetail('p1'); }), camera: await from(() => { closeModal(); switchTab('camera'); })
    };
    const want = { folder: 'folders:all', subfolder: 'library:f_home', anywhere: 'folders:all', settings: 'folders:all', settingsFromFolder: 'library:f_fair', filter: 'folders:all', deleted: 'folders:all', viewer: 'library:all:modal', camera: 'library:all' };
    const bad = Object.keys(want).filter(k => r[k] !== want[k]).map(k => `${k}: ${r[k]}, want ${want[k]}`); return { ok: !bad.length, info: bad.join(' | ') || 'ok' };
  });
  T('swipe back: a short, vertical or first-page swipe stays put', async p => {
    const at = () => p.evaluate(() => `${state.tab}:${state.activeFolderId}:${document.getElementById('screen-content').scrollTop}:${document.querySelectorAll('.back-page').length}:${document.querySelectorAll('.photo-tile').length}:${document.getElementById('screen-content').style.transform}`);
    await p.evaluate(() => { applyGridColsDOM(2); switchTab('folders'); openFolder('f_cafe'); document.getElementById('screen-content').scrollTop = 120; }); const before = await at();
    const send = await drag(p, [6, 420], [90, 424], { steps: 10, lift: false }); const half = await p.evaluate(() => ({ page: Math.round(document.querySelector('.back-page').getBoundingClientRect().left), under: document.getElementById('screen-content').innerText.includes('資料夾') }));
    await p.waitForTimeout(150); await send('touchMove', [88, 424]); await send('touchEnd'); await p.waitForTimeout(450); const short = await at();
    await drag(p, [200, 300], [215, 420]); const vertical = await p.evaluate(() => state.activeFolderId); await p.evaluate(() => switchTab('library')); await drag(p, [6, 420], [260, 420]); const root = await p.evaluate(() => state.tab + document.querySelectorAll('.back-page').length);
    await p.evaluate(() => { switchTab('library'); openPhotoDetail('p1'); }); await drag(p, [6, 420], [60, 420], { hold: 150 }); const photo = await p.evaluate(() => document.querySelector('#modal-layer > [data-viewer]')?.dataset.viewer);
    return { ok: short === before && half.page > 40 && half.under && vertical === 'f_cafe' && root === 'library0' && photo === 'p1', info: JSON.stringify({ before, short, half, vertical, root, photo }) };
  });
  T('photo stays behind its sheets and after using them', async p => {
    const viewer = () => p.evaluate(() => { const v = document.querySelector('#modal-layer > [data-viewer]'), r = v?.getBoundingClientRect(); return !!v && r.height === innerHeight && !document.getElementById('sheet-layer')?.contains(v); });
    const sheet = () => p.locator('#sheet-layer').count(), bad = []; const b = text => p.locator('#sheet-layer button', { hasText: text });
    const check = async (name, open, close) => { await open(); if (!await viewer() || !await sheet()) bad.push(name + ' hides the photo'); if (await p.evaluate(() => { const s = document.getElementById('sheet-layer'); return !s || [...document.querySelectorAll('[data-viewer] *')].some(e => +getComputedStyle(e).zIndex >= +getComputedStyle(s).zIndex); })) bad.push(name + ' has photo buttons on top'); await close(); if (!await viewer() || await sheet()) bad.push(name + ' does not return to the photo'); };
    await p.tap(tile('p1')); const more = () => p.tap('#modal-layer [aria-label="More"]');
    await check('more', more, () => b('取消').tap()); await check('more backdrop', more, () => p.touchscreen.tap(195, 120)); await check('export', more, () => b('匯出至系統').tap()); await check('stash', () => p.tap('#modal-layer [aria-label="Share"]'), () => b('暫存至系統').tap());
    await check('move', () => p.tap('#modal-layer [aria-label="Move to Folder"]'), () => b('咖啡店開幕').tap()); await check('info', () => p.tap('#modal-layer [aria-label="Info"]'), () => p.touchscreen.tap(195, 60)); await check('delete', () => p.tap('#modal-layer [aria-label="Delete"]'), () => b('取消').tap());
    await check('share', () => p.tap('#modal-layer [aria-label="Share"]'), () => b('AirDrop').tap()); await p.evaluate(() => { state.isPro = false; }); await check('paywall', async () => { await p.tap('#modal-layer [aria-label="Share"]'); await b('輸出為 ZIP').tap(); }, () => b('✕').tap());
    const s = await p.evaluate(() => ({ stash: state.tempPhotoIds.includes('p1'), folder: photos.find(x => x.id === 'p1').folderId, share: state.shareIds })); return { ok: !bad.length && s.stash && s.folder === 'f_cafe' && s.share === null, info: bad.join(' | ') || JSON.stringify(s) };
  });
  T('new folder: choose where it goes', async p => {
    const make = async (name, place) => { await p.fill('#new-folder-name', name); if (place) await p.locator('.place-row', { hasText: place }).tap(); await p.locator('#modal-layer button', { hasText: /^建立$/ }).tap(); return p.evaluate(n => folders.find(f => f.name === n)?.parentId, name); };
    const picked = () => p.locator('.place-row:has(input:checked) .place-name').innerText();
    await p.tap('#tab-folders'); await p.locator('#search-results button', { hasText: '新增資料夾' }).tap(); const top = await picked(), a = await make('A1'); await p.locator('#search-results button', { hasText: '新增資料夾' }).tap(); const b = await make('B1', '新家裝潢'); const said = await p.locator('#toast-bar').innerText();
    await p.evaluate(() => openFolder('f_cafe')); await p.locator('button', { hasText: '新增子資料夾' }).tap(); const inside = await picked(), c = await make('C1');
    await p.evaluate(() => openPhotoDetail('p1')); await p.tap('#modal-layer [aria-label="Move to Folder"]'); const order = (await p.locator('#sheet-layer .sheet-scroll').innerText()).replace(/\s+/g, ' ');
    await p.locator('#sheet-layer button', { hasText: '新增資料夾' }).tap(); await p.locator('#sheet-layer button', { hasText: /^取消$/ }).tap(); await p.locator('#sheet-layer button', { hasText: '新增資料夾' }).tap(); const d = await make('D1', 'B1'); const moved = await p.evaluate(() => folders.find(f => f.id === photos.find(x => x.id === 'p1').folderId).name + (document.querySelector('#modal-layer > [data-viewer="p1"]') ? '' : ' (photo closed)'));
    const r = { top, a, b: b === 'f_home', said, inside, c, order: /新家裝潢.*12 月進度.*B1.*咖啡店開幕.*C1.*設計展/.test(order), d: d && d !== 'f_home', moved }; return { ok: top === '最上層' && a === null && r.b && said.includes('新家裝潢') && inside === '咖啡店開幕' && c === 'f_cafe' && r.order && r.d && moved === 'D1', info: JSON.stringify(r) };
  });
  T('map: real streets in the colours of the app, no key, light and dark', async p => {
    // Share of the map's pixels in one of the app's map colours
    const seen = (...names) => p.evaluate(names => new Promise(res => { map.once('render', () => { const g = map.getCanvas().getContext('webgl2') || map.getCanvas().getContext('webgl'), w = g.drawingBufferWidth, h = g.drawingBufferHeight, d = new Uint8Array(w * h * 4); g.readPixels(0, 0, w, h, g.RGBA, g.UNSIGNED_BYTE, d); const out = {}; for (const n of names) { const c = [1, 3, 5].map(i => parseInt(MAP_COLOURS[state.theme][n].slice(i, i + 2), 16)); let k = 0; for (let i = 0; i < d.length; i += 4) if (c.every((v, j) => Math.abs(d[i + j] - v) < 4)) k++; out[n] = +(k / (w * h)).toFixed(3); } res(out); }); map.triggerRepaint(); }), names);
    const settled = () => p.waitForFunction(() => map && mapDrawn && map.isStyleLoaded() && map.areTilesLoaded(), null, { polling: 100 });
    await p.evaluate(() => { setThemePref('dark'); state.mapView = { lat: 25.05, lng: 121.63, zoom: 14 }; switchTab('map'); }); await settled(); const dark = await seen('road', 'main'); await p.evaluate(() => { switchTab('library'); setThemePref('light'); switchTab('map'); }); await p.waitForTimeout(300); await settled(); const light = await seen('road', 'main');
    const r = await p.evaluate(() => ({ maps: document.querySelectorAll('#map-viewport canvas').length, credit: [...document.querySelectorAll('.map-credit a')].map(a => a.textContent).join(' '), note: document.getElementById('map-note').getClientRects().length })), others = [...new Set(p.outside.map(u => new URL(u)).filter(u => u.host !== 'tiles.openfreemap.org' || u.search).map(String))];
    const good = x => x.road > 0.008 && x.main > 0.015; return { ok: good(dark) && good(light) && r.maps === 1 && r.credit.includes('OpenStreetMap') && !r.note && !others.length, info: JSON.stringify({ dark, light, ...r, others: others.slice(0, 3) }) };
  });
  T('map: dragging, pinching and the pins work together', async p => {
    await p.evaluate(() => switchTab('map')); await p.waitForFunction(() => map && mapDrawn); const cdp = await p.context().newCDPSession(p), at = () => p.evaluate(() => ({ ...state.mapView, scroll: document.getElementById('screen-content').scrollTop, tab: state.tab, pin: state.selectedMapPin }));
    const go = async (from, to) => { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: from.map(([x, y], id) => ({ x, y, id })) }); for (let k = 1; k <= 8; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: from.map(([x, y], id) => ({ x: x + (to[id][0] - x) * k / 8, y: y + (to[id][1] - y) * k / 8, id })) }); await p.waitForTimeout(16); } await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForFunction(() => !map.isMoving()); await p.waitForTimeout(80); };
    const spot = async () => { const q = await p.locator('.map-pin[data-pin="nangang"]').boundingBox(); return [q.x + q.width / 2, q.y + q.height / 2]; }, apart = () => p.evaluate(() => { const v = document.getElementById('map-viewport').getBoundingClientRect(); return Math.max(...MAP_PIN_META.map(m => { const a = map.project([m.lng, m.lat]), b = document.querySelector(`.map-pin[data-pin="${m.key}"]`); return Math.hypot(parseFloat(b.style.left) - a.x, parseFloat(b.style.top) - a.y); })); });
    const start = await at(), pin = await spot(); await go([pin], [[pin[0] - 80, pin[1] + 60]]); const panned = await at(), moved = await spot(); await go([[170, 200], [220, 200]], [[110, 200], [280, 200]]); const pinched = await at(), off = await apart(); await p.tap('#map-reset-btn'); await p.waitForFunction(() => !map.isMoving() && Math.abs(state.mapView.zoom - MAP_DEFAULT.zoom) < 0.01); await p.locator('.map-pin[data-pin="nangang"]').tap(); const chosen = await at(), offAfter = await apart(), pins = await p.locator('.map-pin').count();
    return { ok: panned.pin === start.pin && panned.lng > start.lng && moved[0] < pin[0] - 60 && pinched.zoom > start.zoom + 0.8 && panned.scroll === 0 && pinched.tab === 'map' && chosen.pin === 'nangang' && off < 1.5 && offAfter < 1.5 && pins === 3, info: JSON.stringify({ start, panned, pinched, chosen, off, offAfter, pins }) };
  });
  T('map offline: says so, pins still work, and it draws once back online', async p => {
    p.mapOnline = false; await p.evaluate(() => switchTab('map')); await p.locator('#map-note').waitFor(); const said = await p.locator('#map-note').innerText(); await p.locator('.map-pin[data-pin="xinyi"]').tap(); await p.waitForTimeout(500); const pin = await p.evaluate(() => state.selectedMapPin), still = await p.locator('#map-note').isVisible();
    p.mapOnline = true; await p.evaluate(() => window.dispatchEvent(new Event('online'))); await p.locator('#map-note').waitFor({ state: 'hidden' }); return { ok: said.includes('網路') && still && pin === 'xinyi' && await p.evaluate(() => mapDrawn), info: said + ' ' + pin + ' ' + still };
  });
  T('app name stands alone in the header', async p => {
    const r = await p.evaluate(() => { const e = document.querySelector('.header-row .app-logo'), s = getComputedStyle(e), up = getComputedStyle(e.parentElement); return { text: e.innerText, alone: e.parentElement.children.length === 1 && !e.querySelector('svg, img'), plain: [s, up].every(x => x.backgroundColor === 'rgba(0, 0, 0, 0)' && x.borderTopWidth === '0px' && x.boxShadow === 'none') }; });
    return { ok: r.text === 'Shotfile!' && r.alone && r.plain, info: JSON.stringify(r) };
  });
  T('add buttons sit beside the title of the list they add to', async p => {
    const r = await p.evaluate(() => { const bad = [], mid = e => { const b = e.getBoundingClientRect(); return (b.top + b.bottom) / 2; };
      const look = (title, label) => { const b = [...document.querySelectorAll('.list-add')].find(e => e.innerText.includes(label)), h = [...document.querySelectorAll('#screen-content span')].find(e => !e.children.length && e.textContent.trim().startsWith(title)); if (!b || !h || b.closest('.header-row') || Math.abs(mid(b) - mid(h)) > 6 || b.getBoundingClientRect().right < 360) bad.push(`${label}: ${b && Math.round(mid(b))} vs ${h && Math.round(mid(h))}`); };
      switchTab('library'); look('全部照片', '匯入'); switchTab('folders'); look('資料夾 ·', '新增資料夾'); openFolder('f_home'); look('子資料夾 ·', '新增子資料夾'); look('全部照片', '匯入'); switchTab('folders'); setSearchWord('大安'); return { bad, searching: document.querySelectorAll('.list-add').length }; });
    return { ok: !r.bad.length && r.searching === 0, info: JSON.stringify(r) };
  });
  T('new folder: free plan keeps subfolders for Pro', async p => {
    await p.evaluate(() => { setTier(false); switchTab('folders'); openNewFolderModal(); }); await p.locator('.place-row', { hasText: '新家裝潢' }).tap(); const s = await p.locator('#modal-layer').innerText(); return { ok: s.includes('Shotfile Pro'), info: s.slice(0, 30).replace(/\s+/g, ' ') };
  });
  T('app name: Shotfile! in both languages', async p => {
    const r = await p.evaluate(() => { const seen = [document.title, document.querySelector('meta[name="apple-mobile-web-app-title"]').content, document.querySelector('.h1-title').innerText]; setLang('en'); seen.push(document.querySelector('.h1-title').innerText); setLang('zh'); let old = /PhotoFolio|拍檔/.test(document.documentElement.innerHTML); for (const go of [openPaywall, openOnboarding, () => { closeModal(); switchTab('settings'); }]) { go(); old ||= document.getElementById('phone-screen').innerText.toLowerCase().includes('photofolio'); } return { seen, old }; });
    return { ok: !r.old && r.seen.join() === 'Shotfile! — 工作相簿互動試用版,Shotfile!,Shotfile!,Shotfile!', info: JSON.stringify(r) };
  });
  T('share from select mode', async p => {
    await p.evaluate(() => demoSwipeSelect()); await p.tap(tile('p1')); await p.tap(tile('p2')); await p.locator('#floating-select-bar button', { hasText: '分享' }).tap(); const s = await p.locator('#modal-layer').innerText(); return { ok: s.includes('已選取 2 張照片'), info: 'ok' };
  });
  // tags
  const button = (p, text, root = '#modal-layer') => p.locator(`${root} button`, { hasText: text });
  T('tags: add, rename and delete from the photo wall; photos and filters follow', async p => {
    const rail = () => p.locator('#tag-drawer-list').innerText().then(x => x.replace(/\s+/g, '')), row = id => p.locator(`#tag-manager [data-tag="${id}"]`);
    await p.tap('#open-tag-drawer'); await p.locator('#tag-drawer-list button', { hasText: '#家具' }).tap(); await p.evaluate(() => { state.unlockedFolders.f_papers = true; removePhotos(['p3']); }); await p.tap('#edit-tags');
    await p.fill('#tag-manager form input', ' ＃急件<b> '); await button(p, /^新增$/).tap(); const id = await p.evaluate(() => allTags.at(-1).id), shown = await row(id).locator('input').inputValue();
    await p.evaluate(() => { allTags.at(-1).en = 'Sofa'; }); await p.fill('#tag-manager form input', 'sofa'); await p.keyboard.press('Enter'); const twice = await p.locator('#toast-bar').innerText();
    await row('現場').locator('input').fill('工地'); await p.keyboard.press('Enter'); await row('水電').locator('input').fill('家具'); await p.keyboard.press('Enter'); await row('參考').locator('input').fill('  '); await p.keyboard.press('Enter');
    const names = await p.locator('#tag-manager [data-tag] input').evaluateAll(l => l.map(e => e.value).join()), behind = await rail();
    await row('家具').locator('[aria-label="刪除標籤"]').tap(); const asked = await p.locator('#modal-layer').innerText(), notYet = await p.evaluate(() => allTags.some(x => x.id === '家具')); await button(p, /^取消$/).tap(); const back = await row('家具').count(); await row('家具').locator('[aria-label="刪除標籤"]').tap(); await button(p, '刪除標籤').tap();
    const gone = await p.evaluate(() => ({ photos: [...photos, ...state.deletedPhotos.map(d => d.photo)].filter(x => x.tags.includes('家具')).length, filter: state.selectedTags.length, survey: photos.filter(x => x.tags.includes('現場')).length > 0, en: (setLang('en'), document.getElementById('tag-drawer-list').innerText) }));
    return { ok: shown === '急件<b>' && /已經有/.test(twice) && names === '工地,家具,收據,水電,完工,參考,急件<b>' && behind.includes('#工地') && behind.includes('#急件<b>') && /不會刪除/.test(asked) && notYet && back === 1 && gone.photos === 0 && gone.filter === 0 && gone.survey && gone.en.includes('#工地') && !/家具|Furniture/.test(gone.en), info: JSON.stringify({ shown, twice, names, behind, gone }) };
  });
  T('tags: a new tag typed on a photo is put on it, and the editor leads back', async p => {
    const has = () => p.evaluate(() => photos.find(x => x.id === 'p1').tags.map(id => allTags.find(x => x.id === id)?.zh).join());
    await p.tap(tile('p1')); await p.tap('#modal-layer [aria-label="Info"]'); await p.fill('#tag-add', '保固'); await p.keyboard.press('Enter'); await p.waitForTimeout(120); const added = await has(), pressed = await p.locator('#tag-picker button[aria-pressed="true"]').count();
    await p.fill('#tag-add', '#現場'); await p.locator('#tag-picker button', { hasText: '水電' }).tap(); await p.waitForTimeout(120); const both = await has(); // the tap that ends the typing still counts
    await button(p, '編輯標籤', '#sheet-layer').tap(); await p.locator('#tag-manager [data-tag="現場"] [aria-label="刪除標籤"]').tap(); await button(p, '刪除標籤', '#sheet-layer').tap(); await button(p, '完成', '#sheet-layer').tap();
    const back = await p.locator('#sheet-layer #tag-picker').count(), viewer = await p.locator('#modal-layer > [data-viewer="p1"]').count(), after = await has();
    return { ok: added === '現場,家具,保固' && pressed === 3 && both === '現場,家具,保固,水電' && back === 1 && viewer === 1 && after === '家具,保固,水電', info: JSON.stringify({ added, both, after, back, viewer }) };
  });
  T('selected photos: tag them together, move them together, then selecting ends', async p => {
    const tags = () => p.evaluate(() => ['p1', 'p2'].map(id => photos.find(x => x.id === id).tags.join('+')).join()), bar = async label => { await button(p, '編輯', '#floating-select-bar').tap(); await button(p, label, '#select-menu').tap(); }, pick = async () => { await button(p, '選取', '#screen-content').tap(); await p.tap(tile('p1')); await p.tap(tile('p2')); };
    await pick(); await bar('加標籤'); const mixed = await p.locator('#tag-picker button[aria-pressed="mixed"]').count(); await p.locator('#tag-picker button', { hasText: '家具' }).tap(); const on = await tags(); await p.locator('#tag-picker button', { hasText: '現場' }).tap(); const off = await tags(); await button(p, '完成').tap(); const ended = await p.evaluate(() => state.selectMode);
    await pick(); await bar('移至資料夾'); await button(p, '咖啡店開幕').tap(); const moved = await p.evaluate(() => ['p1', 'p2'].map(id => photos.find(x => x.id === id).folderId).join() + state.selectMode), said = await p.locator('#toast-bar').innerText();
    await pick(); await bar('移至資料夾'); const at = await button(p, '咖啡店開幕').innerText(); await button(p, '新增資料夾').tap(); await p.fill('#new-folder-name', '新案'); await p.keyboard.press('Enter'); const made = await p.evaluate(() => { const f = folders.find(x => x.name === '新案'); return !!f && photos.filter(x => x.folderId === f.id).length; });
    return { ok: mixed === 2 && on === '現場+家具,現場+水電+家具' && off === '家具,水電+家具' && !ended && moved === 'f_cafe,f_cafefalse' && said.includes('咖啡店開幕') && at.includes('✓') && made === 2, info: JSON.stringify({ mixed, on, off, ended, moved, said, at, made }) };
  });
  // folders
  const folderRow = id => `#search-results .folder-row[data-folder="${id}"]`, rowAt = async (p, id) => { const b = await p.locator(folderRow(id)).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  T('folder rows: swipe left to pin or delete, a tap elsewhere only closes the row', async p => {
    await p.tap('#tab-folders'); const order = () => p.locator('#search-results .folder-row').evaluateAll(l => l.map(e => e.dataset.folder).join()), open = () => p.locator('.folder-row.open').count(), swipe = async (id, dx, opt) => { const [x, y] = await rowAt(p, id); await drag(p, [x, y], [x + dx, y + 3], opt); await p.waitForTimeout(320); };
    await swipe('f_fair', -140); const shown = await open(), left = await p.evaluate(() => document.querySelector('.folder-row.open > button').getBoundingClientRect().left - document.querySelector('.folder-row.open').getBoundingClientRect().left);
    await p.tap(folderRow('f_cafe') + ' > button'); const closed = await open(), stayed = await p.evaluate(() => state.activeFolderId); await swipe('f_fair', -30, { hold: 200 }); const little = await open(); await swipe('f_fair', 120); const right = await open() + await p.evaluate(() => state.tab);
    await swipe('f_fair', -140); await p.locator('.folder-row.open button', { hasText: '釘選' }).tap(); const pinned = await order(), mark = await p.locator(folderRow('f_fair') + ' [data-pinned]').count(); await p.evaluate(() => switchTab('camera')); await p.evaluate(() => toggleCameraFolderMenu()); const camera = (await p.locator('#screen-content').innerText()).match(/2026 設計展|新家裝潢/)[0];
    await p.evaluate(() => { state.cameraFolderMenuOpen = false; switchTab('folders'); }); await swipe('f_home', -140); await p.locator('.folder-row.open button', { hasText: '刪除' }).tap(); const asked = await p.locator('#modal-layer').innerText(); await button(p, /^取消$/).tap(); const kept = await order();
    await p.tap(folderRow('f_cafe') + ' > button'); const opens = await p.evaluate(() => state.activeFolderId);
    return { ok: shown === 1 && left === -148 && closed === 0 && stayed === null && little === 0 && right === '0folders' && pinned === 'f_fair,f_home,f_cafe,f_papers' && mark === 1 && camera === '2026 設計展' && /未分類/.test(asked) && /子資料夾/.test(asked) && kept === pinned && opens === 'f_cafe', info: JSON.stringify({ shown, left, closed, stayed, little, right, pinned, camera, asked, opens }) };
  });
  T('folder rows: hold for the menu; rename, cover, lock and delete reach everything linked', async p => {
    await p.tap('#tab-folders'); const hold = async id => { const send = await touch(p); await send('touchStart', await rowAt(p, id)); await p.waitForTimeout(560); await send('touchEnd'); await p.waitForTimeout(60); }, item = text => p.locator('#folder-menu button', { hasText: text }), stay = () => p.evaluate(() => state.tab + ':' + state.activeFolderId);
    await hold('f_home'); const items = (await p.locator('#folder-menu').innerText()).split(/\n+/).join('|'), notOpened = await stay(); await item('重新命名').tap(); await p.fill('#rename-folder', 'A<i>'); await p.keyboard.press('Enter'); const name = await p.locator(folderRow('f_home')).innerText();
    await hold('f_home'); await item('自訂封面圖').tap(); const n = await p.locator('#cover-choices button').count(); await p.locator('#cover-choices button').last().tap(); const cover = await p.evaluate(() => { const f = folders.find(x => x.id === 'f_home'); return f.coverId !== 'p1' && getFolderCover(f).id === f.coverId; });
    await hold('f_papers'); const shut = await item('自訂封面圖').count(); await p.touchscreen.tap(195, 30); await hold('f_cafe'); await item('使用 Face ID 上鎖').tap(); const locked = await p.evaluate(() => isPhotoHiddenByLock(photos.find(x => x.folderId === 'f_cafe'))) + ':' + await stay();
    await p.evaluate(() => { state.cameraTargetFolderId = 'f_home_dec'; removePhotos(['p2']); switchTab('folders'); }); await hold('f_home'); await item('刪除資料夾').tap(); const before = await p.evaluate(() => photos.length); await button(p, '刪除資料夾').tap();
    const r = await p.evaluate(() => ({ left: folders.map(x => x.id).join(), n: photos.length, lost: photos.concat(state.deletedPhotos.map(d => d.photo)).filter(x => x.folderId && !folders.some(f => f.id === x.folderId)).length, p1: photos.find(x => x.id === 'p1').folderId, camera: state.cameraTargetFolderId }));
    return { ok: items === '釘選在最上面|重新命名|移至其他資料夾|自訂封面圖|使用 Face ID 上鎖|刪除資料夾' && notOpened === 'folders:null' && name.includes('A<i>') && n > 3 && cover && shut === 0 && locked === 'true:folders:null' && r.left === 'f_cafe,f_papers,f_fair' && r.n === before && !r.lost && r.p1 === null && r.camera === null, info: JSON.stringify({ items, notOpened, name, n, cover, shut, locked, ...r }) };
  });
  T('folders: deleting or locking the open one goes up; its photos go to the folder above', async p => {
    const r = await p.evaluate(() => { const at = () => state.tab + ':' + state.activeFolderId; switchTab('folders'); openFolder('f_home'); openFolder('f_home_dec'); const n = photos.filter(x => x.folderId === 'f_home_dec').length, up = photos.filter(x => x.folderId === 'f_home').length; toggleFolderLock('f_home_dec'); const lock = at(); openFolder('f_home_dec'); relockFolder('f_home_dec'); const relock = at();
      confirmDeleteFolder('f_home_dec'); const warn = document.getElementById('modal-layer').innerText; closeModal(); openFolder('f_home_dec'); deleteFolder('f_home_dec'); const del = at(), merged = photos.filter(x => x.folderId === 'f_home').length === n + up; deleteFolder('f_home'); return { lock, relock, warn, del, merged, last: at() }; });
    return { ok: r.lock === 'library:f_home' && r.relock === 'library:f_home' && /新家裝潢/.test(r.warn) && /不用解鎖/.test(r.warn) && r.del === 'library:f_home' && r.merged && r.last === 'folders:null', info: JSON.stringify(r) };
  });
  T('folder page: starred, folders, clean-up, then uncategorized, videos and recently deleted', async p => {
    const r = await p.evaluate(() => { switchTab('folders'); const id = x => document.getElementById(x), others = ['open-uncategorized', 'open-video', 'open-deleted'].map(id), b = [id('open-starred'), ...others].map(e => e.getBoundingClientRect());
      return { order: [id('open-starred'), document.querySelector('.folder-row'), document.querySelector('[onclick="openDupCleanupPreview()"]'), ...others].map(e => e.getBoundingClientRect().top), same: b.every(x => Math.abs(x.height - b[0].height) <= 1 && x.width === b[0].width && x.left === b[0].left) }; });
    return { ok: r.same && r.order.every((y, i, a) => !i || y > a[i - 1]), info: JSON.stringify(r) };
  });
  T('small phone: the folder menu stays on the screen and the bar shows its words in full', async p => {
    const r = await p.evaluate(async () => { setLang('en'); switchTab('folders'); const out = [], still = () => document.getAnimations().forEach(a => a.finish()); for (const f of getSubfolders(null)) { const row = document.querySelector(`#search-results [data-folder="${f.id}"]`); row.scrollIntoView({ block: 'nearest' }); openFolderMenu(f.id); still(); const m = document.getElementById('folder-menu').getBoundingClientRect(), k = document.querySelector('.context-row').getBoundingClientRect(); if (m.top < 0 || m.bottom > innerHeight || k.top < 0 || (m.top < k.bottom && m.bottom > k.top)) out.push(f.id + Math.round(m.top)); closeModal(); }
      switchTab('library'); toggleSelectMode(); const bar = document.getElementById('floating-select-bar').getBoundingClientRect(); return { out, cut: [...document.querySelectorAll('#floating-select-bar span')].filter(e => { const b = e.getBoundingClientRect(); return b.left < bar.left + 8 || b.right > bar.right - 8; }).length }; });
    return { ok: !r.out.length && !r.cut, info: JSON.stringify(r) };
  }, { viewport: { width: 320, height: 540 } });
  T('moving a folder: from its menu, with everything in it, never into itself; Free sees the plans', async p => {
    await p.tap('#tab-folders'); const at = id => p.evaluate(id => folders.find(x => x.id === id).parentId, id), menu = async id => { await p.evaluate(id => openFolderMenu(id), id); await button(p, '移至其他資料夾', '#folder-menu').tap(); };
    await menu('f_home'); const places = (await p.locator('#folder-places').innerText()).replace(/\s+/g, ' '); await button(p, '咖啡店開幕').tap(); const into = await at('f_home'), said = await p.locator('#toast-bar').innerText(), row = await p.locator(folderRow('f_cafe')).innerText(), shown = await p.locator(folderRow('f_home')).count();
    const r = await p.evaluate(() => { const out = {}, here = () => state.tab + ':' + state.activeFolderId; out.kept = getFolderTreeIds('f_cafe').join() === 'f_cafe,f_home,f_home_dec'; moveFolder('f_cafe', 'f_home_dec'); out.loop = folders.find(x => x.id === 'f_cafe').parentId === null;
      openFolder('f_cafe'); openFolder('f_home'); moveFolder('f_home', null); out.stays = here() === 'library:f_home' && document.querySelectorAll('.photo-tile').length > 0; goBackFolder(); out.up = here() === 'folders:null';
      openFolder('f_home'); moveFolder('f_home', 'f_papers'); out.locked = here() === 'folders:null' && leaks() === '' && isPhotoHiddenByLock(photos.find(x => x.id === 'p1')); moveFolder('f_home', null); out.back = !isPhotoHiddenByLock(photos.find(x => x.id === 'p1')); setTier(false); return out; });
    await menu('f_home'); const paywall = await p.locator('#modal-layer').innerText(), free = await at('f_home');
    return { ok: /最上層 ✓/.test(places) && !/新家裝潢 (📁|↳|🔒)/.test(places) && !/↳/.test(places) && into === 'f_cafe' && said === '已將「新家裝潢」移至「咖啡店開幕」' && /1 個子資料夾/.test(row) && shown === 0 && Object.values(r).every(Boolean) && /Shotfile Pro/.test(paywall) && free === null, info: JSON.stringify({ places, into, said, row, shown, r, free }) };
  });
  T('moving a folder: hold it, then drag it onto another one', async p => {
    await p.tap('#tab-folders'); const at = id => p.evaluate(id => folders.find(x => x.id === id).parentId, id), clean = () => p.evaluate(() => !document.querySelector('.folder-ghost, .drop-here, .lifted') && document.getElementById('modal-layer').classList.contains('hidden') && state.tab === 'folders');
    const carry = async (id, to, end = 'touchEnd') => { const send = await touch(p), a = await rowAt(p, id); await send('touchStart', a); await p.waitForTimeout(520); const menu = await p.locator('#folder-menu').count(); for (let i = 1; i <= 8; i++) await send('touchMove', [a[0] + (to[0] - a[0]) * i / 8, a[1] + (to[1] - a[1]) * i / 8]); const mid = await p.evaluate(() => ({ ghost: !!document.querySelector('.folder-ghost'), over: document.querySelector('.drop-here')?.dataset.folder, menu: !!document.getElementById('folder-menu') })); await send(end); await p.waitForTimeout(330); return { menu, mid }; };
    const over = await carry('f_fair', await rowAt(p, 'f_home')), into = await at('f_fair'), tidy = await clean(), said = await p.locator('#toast-bar').innerText();
    const self = await carry('f_cafe', [195, 60]), nowhere = await at('f_cafe') === null && self.mid.over === undefined && await clean(); await carry('f_cafe', await rowAt(p, 'f_home'), 'touchCancel'); const cancelled = await at('f_cafe') === null && await clean();
    await p.evaluate(() => openFolder('f_home')); const [x, y] = await p.locator('#screen-content .folder-row[data-folder="f_fair"]').boundingBox().then(b => [b.x + 40, b.y + b.height / 2]), send = await touch(p); await send('touchStart', [x, y]); await p.waitForTimeout(520); for (let i = 1; i <= 8; i++) await send('touchMove', [x + i * 25, y]); await send('touchEnd'); await p.waitForTimeout(450); const here = await p.evaluate(() => state.activeFolderId);
    await p.evaluate(() => { moveFolder('f_fair', null); switchTab('folders'); setTier(false); }); await p.waitForTimeout(50); const f = await carry('f_fair', await rowAt(p, 'f_home')).catch(e => e.message), free = await p.evaluate(() => /Shotfile Pro/.test(document.getElementById('modal-layer').innerText)) && await at('f_fair') === null;
    return { ok: over.menu === 1 && over.mid.ghost && !over.mid.menu && over.mid.over === 'f_home' && into === 'f_home' && tidy && /新家裝潢/.test(said) && nowhere && cancelled && here === 'f_home' && free, info: JSON.stringify({ over, into, tidy, said, self, nowhere, cancelled, here, f, free }) };
  });
  T('tags: hold and drag to change the order; a tap still renames, a pull still closes', async p => {
    await p.tap('#open-tag-drawer'); await p.tap('#edit-tags'); const order = () => p.evaluate(() => [allTags.map(x => x.zh).join(), [...document.querySelectorAll('.tag-row input')].map(e => e.value).join(), [...document.querySelectorAll('#tag-drawer-list .tag-drawer-row > span:first-child')].map(e => e.innerText).join('')].join('|')), mid = async name => { const b = await p.locator(`.tag-row[data-tag="${name}"]`).boundingBox(); return [b.x + 60, b.y + b.height / 2]; };
    const move = async (from, to, wait = 420) => { const send = await touch(p); await send('touchStart', from); await p.waitForTimeout(wait); for (let i = 1; i <= 8; i++) await send('touchMove', [from[0], from[1] + (to[1] - from[1]) * i / 8]); await send('touchEnd'); await p.waitForTimeout(260); };
    await p.fill('#tag-manager form input', '打到一半'); await move(await mid('參考'), await mid('現場')); const up = await order(), typed = await p.inputValue('#tag-manager form input'), focused = await p.evaluate(() => document.activeElement.tagName); await move(await mid('參考'), [0, 2000]); const down = await order();
    await p.locator('.tag-row[data-tag="家具"]').tap({ position: { x: 60, y: 15 } }); const editing = await p.evaluate(() => document.activeElement.value); await p.keyboard.type('X'); await p.keyboard.press('Enter'); const renamed = (await order()).includes('#家具X'); const same = await p.evaluate(() => { const t = allTags.find(x => x.id === '家具'); return photos.some(x => x.tags.includes('家具')) && t.zh; });
    await move(await mid('現場'), [0, 800], 0); await p.waitForTimeout(250); const closed = await p.evaluate(() => document.getElementById('modal-layer').classList.contains('hidden'));
    return { ok: up === '參考,現場,家具,收據,水電,完工|參考,現場,家具,收據,水電,完工|#參考#現場#家具#收據#水電#完工' && typed === '打到一半' && focused === 'BODY' && down.startsWith('現場,家具,收據,水電,完工,參考|現場,家具,收據,水電,完工,參考|') && editing === '家具' && renamed && same === '家具X' && closed, info: JSON.stringify({ up, typed, focused, down, editing, renamed, same, closed }) };
  });
  T('tags: right drawer keeps original order and places AND/OR above the tag row', async p => {
    await p.tap('#open-tag-drawer');
    const before = await p.evaluate(() => [...document.querySelectorAll('#tag-drawer-list [data-drawer-tag]')].map(e => e.dataset.drawerTag).join());
    await p.locator('#tag-drawer-list [data-drawer-tag="參考"]').tap();
    await p.locator('#tag-drawer-list [data-drawer-tag="現場"]').tap();
    const inside = await p.evaluate(() => ({
      after: [...document.querySelectorAll('#tag-drawer-list [data-drawer-tag]')].map(e => e.dataset.drawerTag).join(),
      drawerLogic: document.getElementById('tag-drawer-logic').innerText.replace(/\s+/g, '|'),
      modeBefore: state.tagMode
    }));
    await p.locator('#tag-drawer-logic button', { hasText: '任一符合' }).tap();
    const place = await p.evaluate(() => { const box = id => document.getElementById(id).getBoundingClientRect(), d = box('tag-drawer'); return { clearOnTop: box('clear-tags').bottom < box('tag-drawer-search').top + 1, doneBelow: box('close-tag-drawer').top >= box('tag-drawer-list').bottom && box('close-tag-drawer').bottom <= innerHeight && box('close-tag-drawer').width > d.width * 0.8 }; });
    await p.locator('#tag-drawer button', { hasText: '完成' }).tap();
    const outside = await p.evaluate(() => {
      const logic = document.getElementById('tag-logic-pill').getBoundingClientRect();
      const rail = document.getElementById('floating-tag-rail').getBoundingClientRect();
      return {
        above: logic.bottom <= rail.top + 2,
        modeAfter: state.tagMode,
        railTags: [...document.querySelectorAll('#floating-tag-rail button[onclick^="toggleTag"]')].map(e => e.innerText.replace(/\s+/g, '')).join()
      };
    });
    const row = await p.evaluate(() => { const box = document.getElementById('clear-tag-filter').getBoundingClientRect(), pill = document.getElementById('tag-logic-pill').getBoundingClientRect(); return { fixed: !document.querySelector('#floating-tag-rail button[onclick^="clearTags"]'), beside: Math.abs(box.top - pill.top) < 1 && box.left - pill.right < 20, size: box.height >= 36 && box.width >= 44 }; });
    await p.evaluate(() => allTags.forEach(x => state.selectedTags.includes(x.id) || toggleTag(x.id))); await p.evaluate(() => { document.getElementById('floating-tag-rail').scrollLeft = 0; }); await p.tap('#clear-tag-filter'); const cleared = await p.evaluate(() => state.selectedTags.length === 0 && !document.getElementById('clear-tag-filter'));
    return { ok: row.fixed && row.beside && row.size && cleared && place.clearOnTop && place.doneBelow && before === inside.after && inside.drawerLogic === '同時符合|任一符合' && inside.modeBefore === 'AND' && outside.modeAfter === 'OR' && outside.above && outside.railTags === '#現場×,#參考×', info: JSON.stringify({ before, inside, outside }) };
  });
  T('selected photos: count on top, star and note together, nothing to press while none is selected', async p => {
    await button(p, '選取', '#screen-content').tap(); const none = await p.evaluate(() => [...document.querySelectorAll('#floating-select-bar button')].every(e => e.disabled)) && await p.locator('#select-count-label').innerText(); await p.tap(tile('p1')); await p.tap(tile('p2')); const two = await p.locator('#select-count-label').innerText(), edit = () => button(p, '編輯', '#floating-select-bar').tap(), pair = k => p.evaluate(k => ['p1', 'p2'].map(id => photos.find(x => x.id === id)[k]), k);
    const memo = await pair('memo'); await edit(); await button(p, '加備註', '#select-menu').tap(); await p.fill('#memo-add', '已報價'); await button(p, '儲存').tap(); const after = await pair('memo'), ended = await p.evaluate(() => state.selectMode);
    const star = async () => { await button(p, '選取', '#screen-content').tap(); await p.tap(tile('p1')); await p.tap(tile('p2')); await edit(); const label = await p.locator('#select-menu button', { hasText: '星號' }).innerText(); await p.locator('#select-menu button', { hasText: '星號' }).tap(); return label.trim() + (await pair('starred')); }; await p.evaluate(() => { photos.find(x => x.id === 'p1').starred = true; photos.find(x => x.id === 'p2').starred = false; }); const first = await star(), second = await star();
    return { ok: none === '選取項目' && two === '已選取 2 個項目' && after.every((x, i) => x === (memo[i] ? memo[i] + '\n' : '') + '已報價') && !ended && first === '加星號true,true' && second === '取消星號false,false', info: JSON.stringify({ none, two, memo, after, ended, first, second }) };
  });
  // links between features
  T('the "…" menu: one colour, red only for delete, no scrolling; sorting and filtering open their own list', async p => {
    const pop = p.locator('#apple-menu-popover'), open = () => p.evaluate(() => { closeAppleMenu(); toggleAppleMenu(); }), text = async () => (await pop.innerText()).split(/\n+/).map(x => x.trim()).filter(x => x && x !== '›').join('|');
    const look = () => p.evaluate(() => { const m = document.getElementById('apple-menu-popover'); return { colours: [...new Set([...m.querySelectorAll('.menu-label')].map(e => getComputedStyle(e).color))].length, icons: [...m.querySelectorAll('.menu-item')].every(e => e.querySelector('.menu-icon svg') && getComputedStyle(e.querySelector('.menu-icon svg')).color === getComputedStyle(e.querySelector('.menu-label')).color), scrolls: m.scrollHeight > m.clientHeight + 1 }; });
    await open(); const wall = await text(), one = await look(); await p.evaluate(() => { toggleSelectMode(); }); await open(); const selecting = await text(); await p.evaluate(() => { toggleSelectMode(); openFolder('f_cafe'); }); await open(); const folder = await text(), two = await look();
    await button(p, '篩選', '#apple-menu-popover').tap(); const list = await text(), on = await pop.locator('[aria-pressed="true"]').innerText(); await button(p, '篩選', '#apple-menu-popover').tap(); const back = await text() === folder; await button(p, '篩選', '#apple-menu-popover').tap(); await button(p, '已加備註', '#apple-menu-popover').tap(); const chosen = await p.evaluate(() => state.mediaFilter + document.getElementById('apple-menu-popover').classList.contains('hidden')); await open(); const shows = await text();
    return { ok: wall === '排序方式|拍攝時間|篩選項目|全部|設定' && selecting === '排序方式|拍攝時間|篩選項目|全部' && folder === '排序方式|拍攝時間|篩選項目|全部|釘選在最上面|重新命名|移至其他資料夾|自訂封面圖|使用 Face ID 上鎖|刪除資料夾' && one.colours === 1 && two.colours === 2 && one.icons && two.icons && !one.scrolls && !two.scrolls && list === '篩選項目|全部|已加星號|照片|影片|已加備註' && on.trim() === '全部' && back && chosen === 'memotrue' && shows.startsWith('排序方式|拍攝時間|篩選項目|已加備註'), info: JSON.stringify({ wall, selecting, folder, one, two, list, on, back, chosen, shows }) };
  }, { viewport: { width: 390, height: 640 } });
  T('one button for each thing', async p => {
    const r = await p.evaluate(() => { const same = root => { const seen = {}; [...document.querySelectorAll(root + ' button[onclick]')].filter(e => e.getClientRects().length && !e.closest('#filmstrip, .folder-actions')).forEach(e => { const k = e.getAttribute('onclick').replace(/event\.stopPropagation\(\);?/, '').trim(); (seen[k] = seen[k] || []).push(e.getAttribute('aria-label') || e.innerText.trim()); }); return Object.entries(seen).filter(x => x[1].length > 1).map(x => x[0] + ' ×' + x[1].length); }, out = {};
      const page = (name, go, root) => { go(); const d = same(root); if (d.length) out[name] = d; };
      page('wall', () => { switchTab('library'); toggleTag('家具'); }, '#phone-screen'); page('select', () => { clearTags(); toggleSelectMode(); togglePhotoSelectionDOM('p1'); }, '#phone-screen'); page('folders', () => switchTab('folders'), '#phone-screen'); page('folder', () => openFolder('f_home'), '#phone-screen'); page('map', () => switchTab('map'), '#phone-screen'); page('settings', () => switchTab('settings'), '#phone-screen');
      page('viewer', () => { switchTab('library'); openPhotoDetail('p1'); }, '#modal-layer'); page('more', () => openPhotoMoreMenu('p1'), '#modal-layer'); page('share', () => { closeSheet(); openSingleShare('p1'); }, '#modal-layer'); page('info', () => { closeSheet(); openPhotoInfoSheet('p1'); }, '#modal-layer'); page('tags', () => openTagManager(), '#modal-layer'); page('temp', () => { closeModal(); openTempCleanupPreview(); }, '#modal-layer'); page('similar', () => openDupCleanupPreview(), '#modal-layer'); page('video', () => openBigVideoPreview(), '#modal-layer'); return out; });
    return { ok: !Object.keys(r).length, info: JSON.stringify(r) };
  });
  T('viewer: the next photo comes from the screen it was opened on, and stays there while it is edited', async p => {
    const r = await p.evaluate(() => { const ids = () => [...document.querySelectorAll('#filmstrip button')].map(e => e.getAttribute('onclick').match(/'(.+?)'/)[1]), all = f => ids().every(id => f(photos.find(x => x.id === id))), out = {};
      switchTab('map'); selectMapPin('xinyi'); openPhotoDetail('p4'); out.map = ids().length > 1 && all(x => x.locationKey === 'xinyi'); closeModal();
      switchTab('folders'); setSearchWord('#水電'); const hits = searchPhotos().map(x => x.id); openPhotoDetail('p2'); out.search = hits.length > 1 && ids().join() === hits.join(); closeModal(); setSearchWord('');
      switchTab('library'); toggleTag('家具'); const tagged = getFilteredPhotos().map(x => x.id); openPhotoDetail('p1'); openPhotoInfoSheet('p1'); togglePickedTag('家具'); closeSheet(); out.tag = ids().join() === tagged.join(); closeModal(); out.gone = !document.querySelector('.photo-tile[data-photo-id="p1"]'); clearTags();
      openFolder('f_cafe'); const inside = getFilteredPhotos().map(x => x.id); openPhotoDetail('p4'); assignPhotoFolder('p4', 'f_fair'); out.move = ids().join() === inside.join(); assignPhotoFolder('p4', 'f_papers'); out.locked = document.getElementById('modal-layer').classList.contains('hidden') && !document.querySelector('[data-photo-id="p4"]'); return out; });
    return { ok: Object.values(r).every(Boolean) && Object.keys(r).length === 6, info: JSON.stringify(r) };
  });
  T('leaving a page ends its filter and select mode; Free never lands in a subfolder', async p => {
    const r = await p.evaluate(() => { const at = () => [state.tab, state.activeFolderId, state.mediaFilter, state.selectedTags.length, state.selectMode].join(':'), out = [];
      switchTab('folders'); quickFilter('starred'); switchTab('folders'); switchTab('library'); out.push(at()); switchTab('folders'); openFolder('f_home'); setMediaFilter('memo'); toggleTag('家具'); goBackFolder(); switchTab('library'); out.push(at());
      setMediaFilter('photo'); switchTab('map'); switchTab('library'); out.push(at()); setMediaFilter('all'); toggleSelectMode(); togglePhotoSelectionDOM('p1'); switchTab('map'); switchTab('library'); out.push(at() + state.selectedPhotoIds.length);
      toggleSelectMode(); togglePhotoSelectionDOM('p1'); openShareSheet(); finishShare('AirDrop'); out.push(at()); openFolder('f_home'); openFolder('f_home_dec'); toggleTag('水電'); switchTab('settings'); goBackPage(); out.push(at()); switchTab('settings'); setTier(false); goBackPage(); out.push(at()); return out; });
    const want = ['library::all:0:false', 'library::all:0:false', 'library::photo:0:false', 'library::all:0:false0', 'library::all:0:false', 'library:f_home_dec:all:1:false', 'library:f_home_dec:all:1:false']; return { ok: r.join() === want.join(), info: JSON.stringify(r) };
  });
  T('new items: own ids, the real time, a video frame that looks like its video', async p => {
    const r = await p.evaluate(() => { switchTab('camera'); for (let i = 0; i < 20; i++) captureWorkPhoto(); importPhotos(false); importPhotos(false); const now = new Date(), day = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')}`, shot = photos.find(x => x.id.startsWith('p_new_')).date; captureVideoFrame('p6'); const frame = photos[0], video = photos.find(x => x.id === 'p6');
      const label = d => { photos[0].date = d; openPhotoDetail(photos[0].id); return document.querySelector('[data-viewer] button .truncate').previousElementSibling.innerText; }, y = now.getFullYear(); const zh = [label(`${y}/03/05 09:10`), label(`${y - 1}/12/28 09:10`)]; setLang('en'); const en = label(`${y - 1}/12/28 09:10`);
      return { ids: new Set(photos.map(x => x.id)).size === photos.length, today: shot.startsWith(day) && /^\S+ \d\d:\d\d$/.test(shot), frame: frame.type === 'photo' && /DESIGN FAIR/.test(renderPhoto(frame)) && !/<polygon/.test(renderPhoto(frame)) && /<polygon/.test(renderPhoto(video)), zh: zh.join() === `3月5日 09:10,${y - 1}年12月28日 09:10`, en: en === `Dec 28, ${y - 1} 09:10` }; });
    return { ok: Object.values(r).every(Boolean), info: JSON.stringify(r) };
  });
  T('paywall: on a short screen it scrolls, nothing is squashed', async p => {
    const r = await p.evaluate(() => { setTier(false); openPaywall(); const box = document.querySelector('#modal-layer .no-scrollbar'), cut = [...box.children].filter(e => e.scrollHeight > e.clientHeight + 2).length; return { cut, scrolls: box.scrollHeight > box.clientHeight, buy: document.querySelector('#modal-layer button[onclick*="state.isPro=true"]').getBoundingClientRect().bottom <= innerHeight }; });
    return { ok: !r.cut && r.scrolls && r.buy, info: JSON.stringify(r) };
  }, { viewport: { width: 375, height: 600 } });
  T('map, clean-up and Pro follow what is left', async p => {
    const r = await p.evaluate(() => { const text = () => document.getElementById('screen-content').innerText, out = {}; switchTab('map'); selectMapPin('nangang'); removePhotos(photos.filter(x => x.locationKey === 'nangang').map(x => x.id)); render(); out.pin = state.selectedMapPin !== 'nangang' && document.querySelectorAll('[onclick^="selectMapPin"]').length === 2 && document.querySelectorAll('#screen-content [data-photo-id]').length > 0;
      setTier(false); out.free = !document.querySelector('#screen-content [data-photo-id]') && !!document.getElementById('map-upgrade') && /\d+ 張/.test(text()) && document.querySelectorAll('.map-pin').length === 2 && !!document.querySelector('.map-credit') && !document.querySelector('#map-viewport [style*="blur(6px)"]'); selectMapPin('xinyi'); out.look = /松仁路/.test(text()) && !document.querySelector('#screen-content [data-photo-id]'); state.paywallPlan = 'yearly'; openPaywall(); document.querySelector('#modal-layer button[onclick*="state.isPro=true"]').click(); out.badge = !document.getElementById('map-upgrade') && document.querySelectorAll('#screen-content [data-photo-id]').length > 0; switchTab('settings'); out.plan = /年度方案/.test(text()); openPaywall(); out.paid = !document.querySelector('#modal-layer button[onclick*="state.isPro=true"]'); closeModal();
      switchTab('folders'); openDupCleanupPreview(); state.dupGroup.forEach(d => { d.checkedDelete = true; }); confirmDupDelete(); state.deletedSelected = [state.deletedPhotos[0].photo.id]; restoreDeleted(); switchTab('folders'); out.one = /已整理完成/.test(text()) && /6\.8 MB/.test(text()); return out; });
    return { ok: Object.values(r).every(Boolean), info: JSON.stringify(r) };
  });
  T('leaving the app locks opened folders again, wherever the user was', async p => {
    const r = await p.evaluate(() => {
      const out = {}, at = () => state.tab + ':' + state.activeFolderId, box = document.getElementById('modal-layer'), toast = () => document.getElementById('toast-bar').innerText;
      const open = () => { closeModal(); finishSelecting(); switchTab('folders'); openFolder('f_papers'); }, away = () => { leaveApp(); const l = leaks(); returnToApp(); return l === ''; };
      open(); const seen = leaks() === '' && document.querySelectorAll('.photo-tile').length === 1; out.folder = seen && away() && at() === 'folders:null' && toast() === '資料夾已自動上鎖';
      openFolder('f_papers'); out.again = document.querySelectorAll('.photo-tile').length === 1;
      open(); switchTab('library'); const n = getFilteredPhotos().length; toggleSelectMode(); state.selectedPhotoIds = ['p1', 'p3']; render(); out.wall = away() && getFilteredPhotos().length === n - 1 && state.selectMode && state.selectedPhotoIds.join() === 'p1' && at() === 'library:null';
      open(); switchTab('library'); toggleSelectMode(); state.selectedPhotoIds = ['p1', 'p3']; render(); openShareSheet(); out.share = away() && !box.children.length && state.shareIds === null;
      open(); openPhotoDetail('p3'); out.viewer = away() && !box.children.length && at() === 'folders:null';
      open(); openPhotoDetail('p3'); openPhotoInfoSheet('p3'); out.info = away() && !box.children.length;
      open(); openCoverPicker('f_papers'); out.cover = away() && !box.children.length;
      open(); switchTab('library'); openTempCleanupPreview(); out.temp = away() && !box.children.length;
      open(); switchTab('settings'); out.settings = away() && state.tab === 'settings'; goBackPage(); out.back = at() === 'folders:null';
      folders.push({ id: 'in', parentId: 'f_papers', name: 'in', nameEn: 'in', locked: false, coverId: null }); photos.find(x => x.id === 'p5').folderId = 'in'; open(); openFolder('in'); out.inside = away() && at() === 'folders:null';
      folders.push({ id: 'sub', parentId: 'f_home', name: 'sub', nameEn: 'sub', locked: true, coverId: null }); photos.find(x => x.id === 'p7').folderId = 'sub'; closeModal(); switchTab('folders'); openFolder('f_home'); openFolder('sub'); out.above = away() && at() === 'library:f_home';
      open(); switchTab('map'); out.map = away() && state.tab === 'map'; return out;
    });
    return { ok: Object.values(r).every(Boolean), info: JSON.stringify(r) };
  });
  T('leaving the app loses no work', async p => {
    const r = await p.evaluate(() => {
      const out = {}, box = document.getElementById('modal-layer'), toast = () => document.getElementById('toast-bar').innerText, unlock = () => { closeModal(); switchTab('folders'); openFolder('f_papers'); }, away = () => { leaveApp(); const l = leaks(); returnToApp(); return l === ''; };
      const line = { type: 'pen', color: '#FF3B30', w: 4, pts: [[20, 20], [90, 90]] };
      unlock(); openMarkupEditor('p3'); state.markupDraft.items.push(line); out.drawn = away() && !box.children.length && !state.markupDraft && state.markups.p3?.length === 1 && toast() === '標示已儲存，資料夾已自動上鎖';
      unlock(); switchTab('library'); openMarkupEditor('p1'); state.markupDraft.items.push(line); out.drawing = away() && !!box.querySelector('[data-markup-editor]') && state.markupDraft.items.length === 1 && !state.markups.p1; saveMarkup(); out.saves = state.markups.p1.length === 1 && box.querySelector('[data-viewer]').dataset.viewer === 'p1';
      unlock(); switchTab('library'); openPhotoDetail('p1'); const strip = box.innerHTML.includes("'p3'"); out.photo = strip && away() && box.querySelector('[data-viewer]').dataset.viewer === 'p1' && !box.querySelector('[data-viewer]').inert;
      state.unlockedFolders.f_papers = true; openPhotoDetail('p1'); openPhotoInfoSheet('p1'); const memo = box.querySelector('textarea'); memo.value = '寫到一半'; memo.oninput(); out.memo = away() && box.querySelector('textarea')?.value === '寫到一半' && box.querySelector('[data-viewer]').inert; closeSheet(); out.closes = !document.getElementById('sheet-layer') && !box.querySelector('[data-viewer]').inert && photos.find(x => x.id === 'p1').memo === '寫到一半';
      unlock(); switchTab('folders'); openNewFolderModal(); document.getElementById('new-folder-name').value = '新店面'; out.name = away() && document.getElementById('new-folder-name')?.value === '新店面'; createNewFolder(false, null); out.made = folders.some(f => f.name === '新店面');
      closeModal(); document.getElementById('toast-bar').textContent = ''; switchTab('library'); openPhotoDetail('p1'); const same = box.firstElementChild; out.nothing = away() && box.firstElementChild === same && toast() === ''; return out;
    });
    return { ok: Object.values(r).every(Boolean), info: JSON.stringify(r) };
  });
  T('random use: after every tap photos, folders, tags and locks still agree', async p => {
    const bad = await p.evaluate(async () => {
      let s = 20261229; const rnd = n => (s = (s * 16807) % 2147483647) % n, trail = [], id = x => document.getElementById(x);
      for (let i = 0; i < 900; i++) {
        const root = id('sheet-layer') || (id('modal-layer').children.length ? id('modal-layer') : id('apple-menu-popover').classList.contains('hidden') ? id('phone-screen') : id('apple-menu-popover'));
        const list = [...root.querySelectorAll('button, [onclick], .photo-tile')].filter(e => { const b = e.getBoundingClientRect(); return b.width && b.bottom > 0 && b.top < innerHeight && !e.disabled; }), e = list[rnd(list.length)];
        trail.push((e.getAttribute('aria-label') || e.innerText || e.dataset.photoId || '').trim().slice(0, 14)); if (e.matches('#photo-grid .photo-tile')) handlePhotoTap(e.dataset.photoId); else e.click(); if (i % 60 === 0) await new Promise(r => setTimeout(r, 0));
        if (rnd(25) === 0) { leaveApp(); trail.push('(leave)'); if (leaks()) return 'locked photo ' + leaks() + ' still there after ' + trail.slice(-6).join(' > '); returnToApp(); }
        const has = new Set(photos.map(x => x.id)), dirs = new Set(folders.map(x => x.id)), tags = new Set(allTags.map(x => x.id)), every = [...photos, ...state.deletedPhotos.map(d => d.photo)], shown = photos.find(x => x.id === document.querySelector('#modal-layer > [data-viewer]')?.dataset.viewer);
        const wrong = Object.entries({ 'two photos with one id': has.size !== photos.length, 'photo in a missing folder': every.some(x => x.folderId && !dirs.has(x.folderId)), 'photo with a missing tag': every.some(x => x.tags?.some(y => !tags.has(y))), 'filter on a missing tag': state.selectedTags.some(x => !tags.has(x)), 'stashed photo is gone': state.tempPhotoIds.some(x => !has.has(x)), 'deleted and present': state.deletedPhotos.some(d => has.has(d.photo.id)),
          'selection outside select mode': state.selectedPhotoIds.length && !state.selectMode, 'selecting on another page': state.selectMode && state.tab !== 'library', 'camera saves nowhere': state.cameraTargetFolderId && !dirs.has(state.cameraTargetFolderId), 'open folder is gone': state.activeFolderId && !dirs.has(state.activeFolderId), 'locked photo in the viewer': shown && isPhotoHiddenByLock(shown),
          'locked photo on the page': !id('modal-layer').children.length && [...document.querySelectorAll('#screen-content [data-photo-id]')].some(x => { const q = photos.find(y => y.id === x.dataset.photoId); return !q || isPhotoHiddenByLock(q); }), 'broken text': /undefined|NaN|\[object/.test(id('screen-content').innerText + id('modal-layer').innerText) }).filter(x => x[1]).map(x => x[0]);
        if (wrong.length) return wrong.join() + ' after ' + trail.slice(-5).join(' > ');
      }
      return '';
    });
    return { ok: !bad, info: bad || 'ok' };
  });
  await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await queue.shift()(); }));
  await b.close();
  for (const [ok, n, i] of results) console.log((ok ? 'PASS ' : 'FAIL ') + n + '  →  ' + i);
  const passed = results.filter(r => r[0]).length;
  console.log(`\n${passed}/${results.length} pass`);
  process.exitCode = passed === results.length ? 0 : 1;
})().catch(e => { console.error(e); process.exit(1); });
