# Инвентаризация перед re-base на upstream v2026.12.25 (Фаза 0)

**Дата:** 2026-12-26
**Ветка:** `rebase-upstream-v2026.12.25`
**Донор:** `c5cc280` (`v2026.12.24.1`) — без незакоммиченных правок основной ветки
**Цель:** `v2026.12.25` = `52eb309c961e` (master == tag)
**Статус:** инвентаризация выполнена по реальному коду; продуктовые файлы ещё не менялись.

Сравнение делалось в три стороны:

- текущий overlay (`src-mv3-overlay` в ветке re-base);
- upstream `v2026.12.25` (цель);
- upstream `v2026.11.14` (последняя база, поверх которой собран текущий overlay) —
  чтобы отделить локальные доработки от изменений самого upstream.

---

## 0. Baseline и проверки до изменений

- Чистый worktree `rebase-upstream-v2026.12.25` на `c5cc280`:
  - `node tools/md-unit-smoke.mjs`, `md-marker-check`, `md-ff-delta`, `_chk_defaults`,
    `verify-album-mode`, `verify-phase1..5`, все `scripts/verify-*.mjs` — **23/23 PASS**.
    Для `scripts/verify-audit.mjs` в чистый worktree скопирован локальный
    gitignored-каталог `Audit/` из основного worktree (сам gate ожидает
    `Audit/archive/Audit.md`; это локальный артефакт, не продукт).
- Upstream `test/keybindings.test.mjs` на `v2026.12.25`: **18/18 PASS**.
- В основной ветке `mv3-version` остаются незакоммиченные правки прошлых задач; они не
  входят в донора `c5cc280` и не смешиваются с re-base.

---

## 1. Состав файлов

Сравнение `src-mv3-overlay` (47 файлов вне `lib/`) и upstream 12.25 (39 файлов вне `lib/`):

### 1.1. Файлы только в upstream — добавить/адаптировать

| Файл | Решение |
|---|---|
| `background/bg_wrapper.js` | Взять как основу загрузки Chrome SW; добавить импорт `mass-download/*` (см. §2.3). |
| `common/grants.js` | Взять upstream-модуль (`Grants.matches/isBlocked`); заменить наши самодельные grants-парсеры. |
| `common/keybindings.js` | Взять upstream (реестр действий, chord-нормализация, keymap). Наши действия добавить минимальными помеченными правками (см. план §3.2). |
| `common/keybindings-legacy.js` | Взять upstream; добавить миграцию `keys.downloadAll`; см. §2.7. |
| `options/shortcuts.js` | Взять upstream-редактор хоткеев. |
| `test/keybindings.test.mjs` | Взять upstream-тест, расширить кейсами `mass.downloadAll`/`save.saveAlbum`. |
| `manifest_firefox.json` | Не копировать как отдельный runtime-файл: использовать как источник для `src-mv3-overlay-firefox/manifest.json` (наша двух-деревая схема). |

### 1.2. Файлы только у нас — сохранить/перенести

`mass-download/{service-init,service-core,md-dnr,content-block}.js`,
`content/youtube-mse.js`, `vendor/mp4box.all.js` (+ LICENSE), `offscreen/{offscreen.html,offscreen.js}`,
`options/{popup.html,popup.js,download-progress.html,download-progress.js}`,
`content/styles_doc.css`.

- Первые группы — runtime overlay, переносятся целиком (кроме адаптеров к новому API).
- `content/styles_doc.css` ниоткуда в runtime не подключается (grep по репозиторию пуст) —
  проверить происхождение и, скорее всего, не переносить/удалить как мёртвый файл.

### 1.3. Общие файлы, различающиеся с upstream 12.25

30 файлов: `background/async_transform.js`, `background/service.js`, `common/app.js`,
`content/async_request.js`, `content/content.js`, `content/styles.css`,
`data/{defaults,locales,sieve}.json`, `manifest.json`, `options/{options.html,options.js,options.css,SieveUI.js}`,
все 14 `_locales/*/messages.json`, `common/img/icon*.png`.
(В `src-mv3-overlay-firefox` те же файлы, кроме трёх канонических FF-дельт; инвентаризация
общая, отдельно проверяется только FF-манифест/`service.js`/`service-core.js`.)

---

## 2. Пофайловая инвентаризация

Обозначения судьбы: **UP** — заменить upstream-версией 12.25; **KEEP** — перенести наше;
**ADAPT** — перенести и адаптировать к новому контракту; **DROP** — не переносить;
**LATER** — отдельная задача после re-base.

### 2.1. `common/app.js`

| Что у нас | Статус в 12.25 | Решение |
|---|---|---|
| `getMainWorldVar` | Уже есть в upstream | UP / удалить локальный дубль |
| `shortcut.chord(e)` | Уже есть в upstream 12.25; в нашем старом файле отсутствует | UP (это основа нового keybindings-диспетчера) |
| Безопасный Port: `useUserScriptPort`, `_ensurePort`, reconnect, inbox, `imagus-content`, D-5 delivery stats/`mdClassifySendError` | В upstream 12.25 свой более простой `Port` (`connect({name:"imagus"})`) | ADAPT: взять upstream-структуру, сохранить наши reconnect/inbox/stats и per-tab/frame поведение; согласовать имя порта с `service.js` |
| Trusted keydown bridge (`window.addEventListener("keydown", ... if (!event.isTrusted) return; catchEvent.onkeydown)`) | В upstream 12.25 удалён: `content.js` вешает `keydown` напрямую | ADAPT/F-03: сохранить trusted-фильтр для клавиатуры (bridge или guard в новом `key_action`) |
| `readCfg` запрашивает `da` | В upstream 12.25 список: `hz, keybindings, keys, tls, grants, grantUrls, sieve, sieveUpdateLast, sieveRepository` | ADAPT: upstream-список + `da` |
| `mdWithExtension`/filename? (проверено: в `app.js` нет) | — | — |

### 2.2. `background/async_transform.js`, `content/async_request.js`

| Что у нас | Статус в 12.25 | Решение |
|---|---|---|
| `async_transform.js`: наше расширение с лексическими scope-ами для XHR-приёмника и async-хелперов (`buildScopes`, `collectPatternNames`, `containsXhrNew`, `lookupBinding`) | В upstream 12.25 более старый `asyncFuncNames`-подход | KEEP и проверить на корпусе правил (84/84 + новые/локальные `IMGS_ASYNC`/explicit async) |
| `async_request.js`: `Object.defineProperty(Array.prototype, "mapAsync"/"forEachAsync", { configurable, writable, ... })` вместо прямого присваивания | В upstream 12.25 прямое присваивание | KEEP |

### 2.3. `background/service.js` и загрузка SW

| Что у нас | Статус в 12.25 | Решение |
|---|---|---|
| `bg_wrapper.js` отсутствует; Chrome SW = `service.js`, внутри `importScripts` acorn/async_transform/md-модулей | У upstream появился `background/bg_wrapper.js` (acorn → keybindings → keybindings-legacy → grants → async_transform → service.js); FF `manifest_firefox.json` перечисляет те же scripts | ADAPT: взять `bg_wrapper.js` как Chrome SW и добавить в его `importScripts` md-модули (`mass-download/*`) **или** оставить `service.js` SW с полным списком; выбрать один вариант и синхронно обновить Chrome manifest + FF `background.scripts`. Убрать дублирующие `importScripts` из `service.js`. |
| `mdRegisterContentPort`/`mdContentPorts`/`mdHasContentPort`/`mdWaitForContentPort`/`mdPostToContentPorts`/`mdSendToContent` (per tab/frame, Firefox wait/retry, Chrome fallback) | В upstream `userScriptPorts`/`onPortConnect`/`sendTabMessage`, но: глобальная проверка `userScriptPorts.size` и порт жёстко `"imagus"`; наш overlay использует порт `"imagus-content"` | ADAPT: сохранить наши per-tab/frame + wait/reconnect улучшения; привести имя порта к одному значению в `app.js` и `service.js`; проверить `from_frame`/`to_frame`/`new_frame` маршрутизацию |
| Транзакционный `updatePrefs`: `prefsMutex`, `prefsReady`, `mdGetDefaults`, `mdPrefOwn/Scalar/Array`, очереди сохранения | В upstream 12.25 простой `updatePrefs` + LEGACY-KEYS блок (`keys → keybindings`) и `sanitizeOverrides` | ADAPT (высокий приоритет): перенести наш merge/очередь/`sieveRev`/grants/da поверх upstream-кода; встроить upstream-миграцию `keys → keybindings`; не потерять `prefsReady` (F-19) |
| `sieveRev`, `mdBumpSieveRev`, `cacheSieve` hardening (`hardenSieveRes`, `hardenEhentaiChainState/Nextpage`, `hardenArtUntamedPagination`, `isSafeRegex`, `processLink`, `MD_SIEVE_*`), `jsDelivrMirror`/`sieveUrlFor`, `updateSieve` fallback/If-Modified/429 | В upstream 12.25 старая `updateSieve` без этих доработок | KEEP/ADAPT: перенести наши функции поверх нового `updateSieve`/`cacheSieve`; сверить с upstream-изменениями 12.25 |
| `mdCompileGrants`/`mdGrantHostRule`/`mdGrantMatches`/`mdGrantCache`; компиляция grants в `updatePrefs` | В upstream 12.25 вынесено в `common/grants.js` (`Grants.matches/isBlocked`) + фикс #201; `Grants.isBlocked` используется в SW/content | DROP наши парсеры; ADAPT: подключить `Grants`, сохранить формат хранения `grantUrls`/`grants` и порт-правила; обновить тесты GRANTS-1/2 на общий модуль |
| `ytPlayer`/`mdYtPlayerRequest`/DNR (`mdYtDnr*`, `MD_YT_MSE_RULE_*`, `mdYtMseCleanupTab`, `mdYtVisitorData`, `mdYtPlayerCache`), `mdYtPlayerMessage` | В upstream 12.25 нет | KEEP; проверить новый manifest/ права (DNR/permissions) |
| Resolve/generic-функции: `MD_RESOLVE_BODY_*`, `mdResolveBodyGet/Set`, `mdResolveFallbacks`, `mdRecordResolveFallback`, `mdResPatternFor`, `mdFetchViaTab`, `mdIsPrivateHost`, `mdGenericFetch`, `mdFetchPagePending/Seq`, `MD_FETCH_PAGE_ANSWER_MS`, `MD_GENERIC_FETCH_*`, `MD_FILENAME_HEAD_MS`, `MD_RESOLVE_FETCH_MS` | В upstream 12.25 нет | KEEP (наши generic/Pixiv/403-fallback/body-memo/лимиты) и сверить с upstream `resolve` |
| `mdWithExtension` и связанные filename-правила | В upstream 12.25 уже есть свои filename-фиксы, но наш `mdWithExtension` шире | Проверить diff после UP; KEEP наш более широкий вариант/тесты |
| `MD_USER_SCRIPTS` + идемпотентный ensure (`mdSameUserScript`, `mdDoRegisterContentScripts`, `mdRegistrationPromise`, `mdRegistrationAlreadyDone`, `mdWarnUserScriptsMissing`) | В upstream 12.25 `doRegisterContentScripts` делает `unregister()` + `register()` с 2 id; в `content.js` id теперь включает `common/app.js`, `keybindings.js`, `keybindings-legacy.js`, `grants.js`, `content.js`; `app.js` не отдельным descriptor, а в том же `content.js` | ADAPT: сохранить нашу идемпотентную ensure-логику (без окна unregister/register) и 3-descriptor раскладку `main_world.js`/`app.js`/`content.js` с обновлённым списком `js` (app.js остаётся trusted document_start; в content.js добавить keybindings/grants перед content.js); обновить locks и проверить, что нет `Port is not defined` |
| `handleMessage`/`onMessage`: наш hub с `(d, sender, sendResponse)`, MD-командами и async-ответами (`downloadAll`, `getDownloadStatus`, `getDownloadLog`, `reportSkippedItem` и т.д.) | В upstream 12.25 `handleMessage(message, sender, sendResponse)` и много новых case (`edit_site_rule`, `transform_to_async`, `toggle`, ...); Mass-download case-ов нет | ADAPT (высокий риск): взять новый upstream-роутер и влить наши MD cases/ответы; сохранить `mdAck`/port-доставку; проверить оба конца (sender/receiver) |
| Меню/контекст: `syncIgnoreElementMenu`, `ignoreMenuSync`, `mdWarnUserScriptsMissing`, `mdRegistration...`; upstream добавил `setupToolbarMenus`, `openEditSiteRule`, `enableRenaming/disableRenaming`, `sendStatus`, `keepAlive` | Новые upstream-функции; наш контекст ignore-list | ADAPT: перенести upstream меню (включая Edit site rule) + поверх наш ignore-element пункт; проверить порядок и локали |
| `mdGetDefaults` требует `fetch('/data/defaults.json')` через SW | В upstream 12.25 `updatePrefs` также читает defaults | Совместить с транзакционным updatePrefs |

### 2.4. `content/content.js`

Наши 5 маркерных секций (`MASS-DOWNLOAD-HELPERS/PROPERTIES/HOTKEY/MESSAGES/METHODS`) —
overlay-код; переносятся через `content-block.js` после замены upstream-файла. Ниже —
изменения **вне** маркеров.

| Что у нас | Статус в 12.25 | Решение |
|---|---|---|
| Generic albums: `MD_GENERIC_SCAN_CAP_DEFAULT`, `mdGenericAlbumsOn`, `mdGenericScanCap`, `mdGenericPageTimeout`, `mdGenericStatusSuffix`, `genericHoverAlbum`, generic-hover timers/state | В upstream 12.25 нет | KEEP/ADAPT: перенести в новый hover/find pipeline и в `MASS-DOWNLOAD-*` секции, где применимо |
| YouTube MSE runtime: `mdYtMse*`/`mdLoadYoutubeMse`/`mdLoadMp4Box`, `parseExtensionItem` (`_ytm`), `openVideojs` c `ytMseMeta`, properties `_ytMse/_ytMseMeta/_ytSaving/_ytDnr*`, `mdYtPlayer`, `start/stop/open/saveYoutubeMse`, `getSrc` fallback, `INIT`/`parseExtensionItem` hooks | В upstream 12.25 нет (кроме `parseExtensionItem` базового для HLS? проверить) | KEEP/ADAPT: совместить с новым `onVideojsReady`/`PREVIEW/POSTVIEW`/`showMsg`/video-controls 12.25; проверить `media-source`/`videojs` API |
| `_mdSkipYoutubeMseAlbumItem` | В upstream нет | KEEP (в marker HELPERS) |
| A1/A2/A3-порты: `serializeEvent`, `onIframeMessage`, `PVI.setState`, `transformToAsync`/`AsyncFunction`, `savePointerPos`, find/hover scroll/rotated video/FZ/album popup fixes (коммит `bc70db9`), cursor hints (`79bc7e7`) | Большая часть уже есть в upstream 12.25 (12.14/12.15–20 fixes; cursor hints улучшен `eadc6660`) | UP для уже вошедшего; DROP наши дубли cursor hints `#imagus-cursor`/JS/CSS (использовать новый upstream вариант с иконками/hovered); оставить только реально отсутствующие в 12.25 фиксы |
| Закрытый shadow root F-03: `PVI.ROOT_SHADOW = PVI.ROOT.attachShadow({ mode: "closed" })`, все `ROOT_SHADOW?.` | В upstream везде `PVI.ROOT.shadowRoot` (open) | ADAPT: перенести closed-root на все новые места upstream 12.25 (`create`, `injectCss`, `getElementFromPoint`, `elementsFromPoint`, `CUR`, `PREVIEW/POSTVIEW`, sidebar и т.д.); `_mdGalleryInstall`/`PVI.saveAlbum` работают через `ROOT_SHADOW` |
| Trusted клики/тулбар: `if (!e.isTrusted) return;` в `tbarClick`/`onMouseDown`, trusted keydown | В upstream 12.25 `tbarClick` без проверки, `content.js` сам вешает `keydown` без `isTrusted` | ADAPT/F-03: вернуть trusted guards в новой архитектуре (bridge `app.js` и/или guard в `key_action`/`tbarClick`) |
| `mdRuleContext` / временный `PVI.TRG` вокруг sync-вызова правила и nested `PVI.find` | В upstream 12.25 нет (в новом `onMessage` синхронный вызов `rule.res` и async-путь) | KEEP/ADAPT: сохранить защиту target для `[Extension]`/async-правил в новом `onMessage`/`shortcut` (см. `mdFinishResolved`) |
| `mdFinishResolved` (общий post-resolve, async/sync, filename memo, `res_owner`/`chainOwns`/`res_chain_trg`, album key by link, e-hentai nextpage, cancel guard `hoverCanceled`) | Upstream 12.25 `onMessage` async, но **без** наших `mdFinishResolved`/`chainOwns`/cancel-target guards; upstream `if (trg !== PVI.TRG) return` отбросил бы scan/Gallery fake targets | ADAPT (ключевой риск): объединить upstream async `onMessage` с нашим target-aware pipeline. Сохранить: `hoverCanceled`, `res_owner`/`chainOwns`, album key by link, filename memo, `trg !== PVI.TRG` только там, где это не scan/Gallery. **Учесть pending-фикс RuTracker из `PLAN_NEXT_RELEASE_2026-12-24.md` §1**: вложенный `find({src})` synthetic-target не должен забирать ownership у внешней `{loop}`-цепочки; после re-base прогнать e-hentai + RuTracker фикстуры |
| `replace()` null guard (`typeof http/addr !== "string"` → warn+return 1) | В upstream 12.25 всё ещё `http.slice(...)` без проверки | KEEP |
| `PVI.CAP` guard в `album()` | В upstream `create()` вызывает `createCAP()` безусловно, но `album()` всё ещё обращается к `PVI.CAP.style` без проверки | KEEP guard (безвреден, закрывает #179-путь) |
| `F-20`: не вызывать `PLAYER.src("")`/защита error-loop Video.js при fallback | Проверить, вошло ли в 12.25 (в `v2026.12.25` отдельного фикса не видно) | KEEP, прогнать lab-сценарий F-20 |
| `UPSTREAM-HARDENING` (replace/HVR/m_out/cancel и др. localized guards) | Часть уже upstream, часть нет | Сверить каждый guard после UP; перенести отсутствующие |
| `isUrlIgnored` с GRANTS-1/2 (`GRANTS-2` invalid regex guard, host/port/path) | В upstream 12.25 `isUrlIgnored` использует `Grants.matches` | UP/DROP локальный парсер; сохранить поведение/тесты через `Grants` |
| `PVI.MSG`/`showMsg`: один toast `#imagus-message`, всегда видим, кастомный CSS/z-index | В upstream 12.25 `#imagus-message-area`, очередь `.imagus-message`, настройка `hz.displayMessages` (`no-messages`), `FULLSCREEN`/`SC_FULLSCREEN` messages | UP: перейти на upstream message-area/displayMessages; удалить наш `#imagus-message` CSS; проверить все наши `PVI.showMsg` (MSE/save/album/debug) |
| Наш `styles.css`: cursor hints, `.scrolled`, rotated video, message CSS | В upstream 12.25 cursor/scrolled/rotated уже есть в новых версиях, message-area другой | UP `styles.css`; перенести только реально отсутствующие локальные селекторы (если найдутся), наш `#imagus-message` удалить |
| `GRANTS`/`PVI.CAP`/A2/A3 local tests и locks | — | Обновить `md-unit-smoke` под новую реализацию, не потеряв регрессионные сценарии |
| Прочее локальное: `mdGenericAlbums`, `mdHeld*`, `_mdGalleryInstall` и прочие marker-функции | В marker-секциях | Переносятся через `content-block.js`; после UP проверить anchors и `sync-content-block` |
| `PVI.shouldScroll`/`m_move`/`genericHoverAlbum` изменения (наши generic hover/close/scroll ветки) | В upstream 12.25 `shouldScroll` числовой/новый, generic отсутствует | ADAPT по фактическому diff после UP; не копировать старый блок целиком |
| `styles_doc.css` | В upstream нет | Проверить происхождение; вероятно DROP (не подключён) |

### 2.5. `options/options.html`, `options.js`, `options.css`

| Что у нас | Статус в 12.25 | Решение |
|---|---|---|
| `PREF_EXPORT_SIEVE` checkbox в меню экспорта (`prefs_export_sieve`) + `PREF_EXPORT_SIEVE_HINT` | В upstream 12.25 меню есть export/import, но чекбокса нет | KEEP/ADAPT: добавить checkbox в upstream-меню и учесть в `prefs(...)` |
| Input `sieveRepository` (`SIV_REPO`) в Sieve-секции | В upstream 12.25 input удалён, но `cfg.sieveRepository` используется в `SieveUI.js` (строка 1413) | KEEP/ADAPT: вернуть поле в Sieve-секцию + load/save; проверить `SieveUI.update`/repo |
| DA-блок (`da_*`, 121 строка) в конце `#settings_sec` | В upstream нет | Перенести в отдельную вкладку `#mass_sec` (новый пункт nav `#mass`), см. план §3.6 |
| DA CSS: `.da-hint`, `.album-mode-row/-opt/-hint/-note`, `[data-lng="DA_MASS_DOWNLOAD"]` стили; `.menu_check` | В upstream нет | KEEP/ADAPT в новый `options.css` (учитывать новые CSS-переменные/темы upstream; проверить ширину/перенос) |
| `hz_deactivate` option "Enable until page reload"; `toolbar` option 5; `hz_displayMessages`, `hz_useAnimations`, `hz_cursorHintsOnHovered`; keybindings editor | Появились в upstream 12.25 | UP (не переносить старые поля; `hz_cursorHints` уже в нашем дереве, у upstream есть свои настройки) |
| Старые `keys_*` поля и `keywords`/`keys_downloadAll` строка | В upstream заменены редактором хоткеев `#shortcut_editor` | DROP; перенести только наши действия в реестр (фаза 3) |
| `options.js`: старая логика `prefs.keys`, `keyHandler`, `keys_`-поля, старый options-search | В upstream новый `ShortcutEditor`, новый keybindings save/load, новый options search | UP базовой версии; DROP старое keys-поле/старый keyHandler |
| F-22 external SieveUI update conflict check: `_loadedJson`, `_externalSieve`, `SIEVE_CONFLICT`, проверка в `save()` | В upstream 12.25 нет (проверено в `options.js`) | KEEP/ADAPT: перенести baseline/confirm в новый `save()`/`SieveUI` load |
| `prefs_export_sieve`: `pref_keys` включает `da`, `sieve`, `sieveUpdateLast`, `sieveRepository`; импорт старого JSON с `keys` | В upstream `pref_keys = ["hz","keybindings","keys","tls","grants","grantUrls"]` | ADAPT: объединить списки (`da`, `keybindings`, `keys`, ... + опционально sieve/repo), сохранить совместимость импорта старого экспорта |
| `optionsPageSearch`/`clearOptionsSearch` (сейчас локальные копии с поиском по settings/tools/grants) | В upstream 12.25 свой поиск с жёсткими списками `["settings","tools","sieve","grants","info"]` | UP; затем добавить `mass`/`#mass_sec` в upstream-поиск/очистку (§3.6) |
| `sieveRepository` load/save и `SIEVE_CONFLICT`? (см. выше) | — | ADAPT |
| `options-init.js` | В upstream 12.25 файл есть, но в `options.html` подключён **дважды**; наш тест требует один вызов | Оставить один вызов (как сейчас) и проверить/адаптировать тест SAFE-THEME |
| `savePrefs`/импорт error handling: наш `Port.send` + alert vs upstream `chrome.runtime.sendMessage`/throw+alert | В upstream 12.25 уже есть обработка ошибок сохранения (#201); транспорт options страницы — `chrome.runtime.sendMessage` | UP/ADAPT: использовать upstream-обработку; наш `Port` в options не нужен, если upstream-путь работает; проверить импорт/ошибки |
| `options-init/theme` (`customCssOptions` localStorage sync) | Upstream 12.25 уже содержит `options-init.js`/тему; проверить эквивалентность (`applyCustomCssOptions`) | UP; сохранить только отсутствующие локальные детали (`localStorage.removeItem` на reset и т.п.) |

### 2.6. `options/SieveUI.js`

- В upstream 12.25 — крупное обновление (edit-site-rule, regex testing, keyboard shortcuts,
  case-insensitive regex, save-state fixes; +730/-87 строк относительно 11.14).
- Наши локальные правки относительно 11.14 (проверены диффом):
  - `_loadedJson`/baseline для F-22 — **KEEP** (в upstream 12.25 `_loadedJson` отсутствует);
  - `getValue` null guard в `prepareRules` — проверить на новом коде; если путь ещё возможен,
    **KEEP** точечно;
  - локальный `ruleForSearch`/поиск и keyboard-порядок — **DROP/сверить**: upstream 12.25
    переписал поиск и горячие клавиши SieveUI (`f1016f05`); не тащить старую реализацию;
  - `sieveRepository` input, export sieve — на уровне Options (§2.5);
  - `SieveUI.update`/`checkUpdate` и пр. — сверить с upstream; upstream уже добавил
    `SieveUI.checkUpdate` error handling? проверить при UP; наши фиксы из аудита переносить
    только если тесты/код показывают отсутствие.
- Итог: **UP** `SieveUI.js`, затем перенести F-22 baseline/check и точечные guard'ы,
  прогнать `verify-content`, `verify-ui-config`, lab Options/Sieve.

### 2.7. `data/defaults.json`, `data/locales.json`, `data/sieve.json`, локали

**`defaults.json`:**

- **UP**: upstream-набор 12.25: `hz` с `displayMessages/useAnimations/cursorHints...`,
  `keybindings: {}`, без старого объекта `keys`; `customCss` новый upstream-дефолт.
- **KEEP**: весь блок `da` (26 ключей) — сверить с upstream (его там нет);
  `hz.LDRdelay`, `hz.LDRbgOpacity`, `hz.LDRanimate` — используются нашим content
  (`content.js:3657-4362`); если после re-base эти ветки остаются — оставить.
- **ADAPT**: `hz.toolbarButtons`: upstream `XSOCFTIG#RP`; наш итоговый с `D` —
  `XSDOCFTIG#RP` (см. план §3.3). `hz.customCss` — взять upstream-значение.
- `hz.asyncRules`, `hz.cursorHints` уже есть в upstream/нашем; не дублировать.

**`data/locales.json`:** в upstream 12.25 добавлен `tr`; наш файл без `tr` —
**UP**.

**`data/sieve.json`:** наш 823 правила (база 11.14 + локальные) против 675 правил
upstream 12.25; 626 правил только у нас, 478 только у upstream, 144 общих изменены.
**НЕ заменять целиком** (потеряем e-hentai и множество правил, на которые завязаны
hardening/тесты); оставить наш `sieve.json` в re-base, обновление правил из upstream —
отдельная последующая задача (`LATER`).

**Локали (`_locales/*/messages.json`):**

- **UP** как базу: upstream 12.25 содержит новые `SC_ACTION_*`/`SC_GROUP_*`/`SC_CONTEXT_*`,
  удалил старые `HZ_SC_*` (в т.ч. `HZ_SC_MASS_DOWNLOAD`), добавил `FULLSCREEN`, темы и т.д.
- **KEEP/ADAPT** наши mod-ключи (отсутствуют в upstream): все `DA_*`, `SIV_REPO`,
  `PREF_EXPORT_SIEVE`, `PREF_EXPORT_SIEVE_HINT`, `SIEVE_CONFLICT`; проверить остальные
  onlyCurrent-ключи (старые `SC_HIRES`, `HZ_SC_TOGGLE` и т.п. — DROP, если не используются
  новым кодом); в `tr` сейчас отсутствуют многие DA/наши ключи — заполнить/fallback.
- **Добавить новые ключи фичи во все 14 локалей:** `SC_ACTION_SAVE_SAVE_ALBUM`,
  `SC_ACTION_GENERAL_MASS_DOWNLOAD`, `SAVE_ALBUM`, `ALBUM_SAVE_START`;
  `scriptMessages` в `service.js` дополнить `SAVE_ALBUM`, `ALBUM_SAVE_START`.
- `HZ_TOOLBAR_BTNS_TIP`: обновить во всех локалях (добавить `D`, фактический дефолт
  `XSDOCFTIG#RP`; заодно исправить upstream-разнобой `XSOCTIG#RFP`/старый ru).

### 2.8. Манифесты и `mass-download`

- `src-mv3-overlay/manifest.json` (Chrome) и `src-mv3-overlay-firefox/manifest.json`:
  - **KEEP** наши overlay-поля: `name` («Imagus Reborn MD»), version, `action.default_popup=options/popup.html`, permissions (`declarativeNetRequest`, `offscreen`, `storage`, `userScripts`/optional, alarms/downloads/history/contextMenus), `options_ui`, `content_scripts` css, Chrome `minimum_chrome_version`, FF gecko id/settings/incognito.
  - **ADAPT** upstream 12.25: Chrome `background.service_worker` (на `bg_wrapper.js`, если выбран этот путь) + `content/content.css`; FF `background.scripts` порядок: `lib/acorn.min.js`, `common/keybindings.js`, `common/keybindings-legacy.js`, `common/grants.js`, `background/async_transform.js`, md-модули (`mass-download/service-init.js`, `service-core.js`, `md-dnr.js`), `background/service.js`; добавить `userScripts` optional/notifications? решить по upstream/нашим потребностям; не копировать `manifest_firefox.json` в runtime.
  - `content/content.css` / `main_world.js` / `styles.css` / `common/img/icon*.png`: брать upstream-версии (иконки — проверить branding, если нужен свой логотип — заменить позже).
- `mass-download/**`: копировать из донора без изменений кода, затем проверить контракт с новым `service.js`/`content.js`/manifest (message commands, `mdWithExtension`/`fileName`, progress tab).
- `options/popup.*`, `download-progress.*`, `offscreen/**`, `youtube-mse.js`, `vendor/mp4box.all.js`: KEEP; проверить пути/разрешения/новый SW.

### 2.9. Тесты и локальные lock-и

**Обновить/переписать под 12.25:**

- `md-unit-smoke`:
  - старые locks `key_action`, `cfg.keys.downloadAll`, `Ctrl/Shift+Q`, `keys_`-поля options,
    `setPlayerSize`/cursor hints/старые `HZ_TOOLBAR_BTNS_TIP` тексты; ensure-тест ждёт 3 id,
    но `js`-состав дескрипторов изменится (`keybindings.js`, `keybindings-legacy.js`,
    `grants.js` в content.js descriptor); тесты grants-парсеров переписать на `Grants`;
  - toast host lock `#imagus-message` → upstream `#imagus-message-area`/`.imagus-message`;
  - F-03 locks: closed shadow (`!ROOT.shadowRoot`, `ROOT_SHADOW`), trusted keydown/toolbar click
    (после адаптации upstream-кода);
  - our locks, которые надо сохранить/адаптировать: mass-download/Gallery Save/generic albums/
    album mode/lazy albums/YouTube MSE+combined README/DNR/audio selection/parser, e-hentai
    chain/album, CAP, filename/mdWithExtension, F-20, F-19 prefsReady, etc.
- `tools/_chk_defaults.mjs`: новые default-ключи (`keybindings:{}`, отсутствие `keys`,
  toolbar string `XSDOCFTIG#RP`, `da`).
- `scripts/verify-*.mjs` / `tools/verify-*`: обновить проверки, которые ищут старые
  `keys_`/key_action/options-строки/toolbar-дефолт/`styles.css`; сохранить все проверки
  контрактов, не удалять.
- Добавить/адаптировать `tools` или `test` для keybindings (18 upstream tests + наши
  `mass.downloadAll`/`save.saveAlbum`, legacy `Q/K/empty`, отсутствие `shift+Q` по умолчанию).

**Проверки, которые точно остаются в силе:**

- `md-marker-check`, `md-ff-delta` (канон 3 дельты; проверить, не меняется ли состав
  канонических файлов после появления `bg_wrapper`/`keybindings` — вероятно, остаётся
  `manifest.json`, `background/service.js`, `mass-download/service-core.js`).
- `md-unit-smoke` для mass-download/generic/YouTube/e-hentai/audit-фиксов.
- lab smoke из `Docs/MASS_DOWNLOAD_STRATEGY.md` §8 + новые сценарии фичи.

### 2.10. Подготовка профилей/сценариев миграции (для lab)

Зафиксировать тестовые состояния storage до первого запуска новой сборки:

1. **`keys.downloadAll = "Q"`** (старый дефолт) → после update:
   `keybindings` без override для `mass.downloadAll`, действие работает по `Ctrl+Q`,
   `Shift+Q`/`Ctrl+Shift+Q` не сканируют.
2. **`keys.downloadAll = "K"`** (кастом) → `mass.downloadAll` = `["ctrl+K"]`,
   без shift-вариантов; проверить Options-редактор.
3. **`keys.downloadAll = ""`** → действие отключено (override `[]`) и не перехватывает
   `Ctrl+Q`; проверить, что сочетание не запускает скан.
4. **`keys` с произвольными другими кастомами** (например `gallery: "G"`, `hz_save: "J"`,
   mouse `openTab: "M1"`) → upstream `LegacyKeys` переносит их; наши `mass.downloadAll`
   не ломает остальные.
5. **`hz.toolbarButtons`**:
   - старый дефолт `XSOCTIG#RP` (и исторические `XSOCGIRP`/`XSOCTGIRP`) → новый дефолт
     с `D` и `F` (`XSDOCFTIG#RP`);
   - upstream-дефолт `XSOCFTIG#RP` (на случай промежуточного профиля) → тоже новый дефолт?
     проверить/зафиксировать решение;
   - кастомная строка (например `XSOCTIG#RP` без R? или с изменённым порядком) → не менять;
   - `toolbar = 4` (never) → кнопка D не показывается; на альбоме при `toolbar = 1/2/3/5`
     показывается по правилам upstream.
6. **Options export/import:** старый JSON с `keys` (Q/K/empty) импортируется в `keybindings`;
   новый экспорт содержит `keybindings` + `keys` + `da`; экспорт с `sieve` checkbox
   по-прежнему работает.
7. **Профиль без `keybindings` и без `keys`** (чистая установка) → defaults
   (`ctrl+Q`, `ctrl+shift+S`, toolbar `XSDOCFTIG#RP`, no overrides).

---

## 3. Итоговые решения по спорным местам (для фазы 1–3)

1. **`data/sieve.json`** — не заменять на upstream 12.25; наш 823-правильный набор
   сохраняется, синхронизация правил — отдельная задача.
2. **`common/grants.js`** — взять upstream; локальные `GRANTS-1/2` парсеры удалить после
   проверки паритета/порт-правил на общем модуле.
3. **Message/Toast** — перейти на upstream 12.25 `#imagus-message-area`/очередь/`displayMessages`;
   наш `#imagus-message` и его CSS удалить; наши `PVI.showMsg`-вызовы сохранить.
4. **`async_transform.js` / `async_request.js`** — оставить наши усиленные версии
   (scope resolution, non-enumerable mapAsync), проверить на корпусе правил.
5. **Service worker** — использовать upstream `bg_wrapper.js` + FF manifest scripts как основу,
   вписав md-модули; `service.js` оставить с нашим транспортом/очередью/фичами.
6. **F-03 (closed shadow + trusted input)** — обязательный адаптер на новый upstream-код;
   без него re-base не принимается.
7. **Вкладка `Mass Download`** — новый `#mass_sec` + nav `#mass` + правки поиска/очистки
   в `options.js`; см. общий план §3.6.
8. **Порядок дальнейших работ:** после этой инвентаризации можно переходить к фазе 1
   (копирование upstream 12.25 + перенос толстого слоя), но сначала желательно
   зафиксировать/закоммитить саму инвентаризацию и обновлённый план в ветке re-base.

---

## 4. Остаточные неопределённости (проверить в фазах 1–3)

- Точный набор guard'ов из `mdFinishResolved` vs новый upstream `onMessage` — свести в один
  поток без потери scan/Gallery fake-target ответов и без поломки RuTracker/e-hentai.
- Нужно ли сохранять наш `PVI.setState`/iframe state sync или upstream 12.25 уже покрывает
  его иначе (сверить lab iframe).
- Судьба `content/styles_doc.css` (не подключён; вероятно удалить).
- `hz.toolbarButtons = "XSOCFTIG#RP"` как промежуточный дефолт — мигрировать или считать
  кастомом (решить по нашим версиям).
- Какие из наших `md-unit-smoke` locks после перехода на upstream-архитектуру становятся
  дублями upstream, а какие остаются overlay-контрактом.
- Полный перечень локальных `content.js` guard'ов (226 diff-ханков против 11.14) —
  переносить по одному с тестом; не копировать старый `content.js` поверх 12.25.
