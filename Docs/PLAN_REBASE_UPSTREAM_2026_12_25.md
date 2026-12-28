# План: re-base overlay на upstream v2026.12.25 + сохранение альбома без Gallery Mode

**Дата:** 2026-12-26
**Ветка:** `rebase-upstream-v2026.12.25` (worktree `../Imagus-Mass-Download-Mod-rebase-1225`)
**База ветки:** `c5cc280` (`v2026.12.24.1`)
**Целевой upstream:** `v2026.12.25` = `52eb309c961e` (master совпадает с тегом)
**Статус:** Фазы 0–3 и §6 реализованы (2026-12-26/27), версия `2026.12.27.1`; патч `v2026.12.29.1` (2026-12-29) — фикс #29 и backport upstream 12.28.
24/24 статических гейта + `test/keybindings.test.mjs` (20/20) зелёные; CFT Chrome и FF smoke
пройдены. Ветка влита в `mv3-version` merge-коммитом `e982e1a`; релиз/тег/zip не публиковались
(нужна проверка в системном браузере).

Этот документ объединяет:

- общий план re-base (`Docs/MASS_DOWNLOAD_STRATEGY.md` §6, `Docs/PLAN_NEXT_RELEASE_2026-12-24.md` §0/§3);
- решение из `Docs/PLAN_PORT_1214_HOTKEYS_HINTS_2026-12-23.md` §7: upstream-фичи (keybindings,
  toolbar, UI) приходят через re-base, а не selective-port в старую базу;
- фичу issue #27: сохранение всего активного альбома прямо из hover/Full Zoom без открытия
  Gallery Mode, с кнопкой на тулбаре и переназначаемым хоткеем `Ctrl+Shift+S`;
- решение убрать скрытый `Shift+Q`/`Ctrl+Shift+Q` у массового скана.

## 0. Зафиксированные решения

1. **Цель re-base — `v2026.12.25`, а не `v2026.12.14`.** Тег `v2026.12.14` устарел: после него
   вышло 70 коммитов и релиз `v2026.12.25` (2026-12-25), в котором уже есть редактор хоткеев,
   новые toolbar-иконки, новая активация, cursor hints, тёмная тема и исправления #194–#199,
   #201. Перебазироваться на 12.14 сейчас означало бы сразу же начинать второй re-base.
2. **Никакого отдельного релиза фичи на старой базе.** Самодельный combo-ввод в старых
   Options и правка старой `key_action`-цепочки будут выброшены при re-base: upstream-редактор
   хоткеев уже умеет записывать любые комбинации, включая `Shift+Q`, проверять конфликты и
   мигрировать старые `keys`.
3. **Ядро сохранения альбома — overlay-код** (`_mdGalleryInstall` внутри маркерной секции
   `MASS-DOWNLOAD-HELPERS`). Оно переносится при re-base как часть `content-block.js` и может
   быть отдельным первым коммитом фичи уже на новой базе.
4. **Хоткеи и кнопка — интеграция с upstream v2026.12.25:**
   - `mass.downloadAll` (наше действие) — дефолт **только `ctrl+Q`**;
   - `save.saveAlbum` (новое действие) — дефолт **`ctrl+shift+S`**, контекст `popup && album`;
   - кнопка тулбара **`D`** с SVG-иконкой в стиле upstream 12.25; на не-альбомах скрыта;
   - пользователь может переназначить оба действия в редакторе хоткеев, в том числе вручную
     задать `Shift+Q`.
5. **Наш F-03 (closed shadow root) сохраняем.** Upstream 12.25 использует открытый
   `PVI.ROOT.shadowRoot`; наш overlay — `PVI.ROOT_SHADOW` (`mode: "closed"`). Это надо
   перенести на новую базу как отдельный адаптер, а не потерять при копировании upstream.

---

## 1. Что проверено в upstream на 2026-12-26

### 1.1. Ветка/релиз

- `hababr/Imagus-Reborn` master = `v2026.12.25` (`52eb309c961e`), pushed 2026-12-25.
- `v2026.12.14` (`48cf183aac`) → `v2026.12.25`: **70 коммитов**.
- Ключевые изменения 12.14 → 12.25 (по `git compare` и release notes):
  - редактор/реестр хоткеев (`common/keybindings.js`, `keybindings-legacy.js`,
    `options/shortcuts.js`, `test/keybindings.test.mjs`), `cfg.keys` заменён на
    `keybindings: {}` + `LegacyKeys.toOverrides/view`;
  - toolbar: SVG-иконки через CSS `mask-image`, новый режим `toolbar = 5` (expanded),
    кнопка/режим fullscreen (`F`), дефолт `hz.toolbarButtons = "XSOCFTIG#RP"`;
  - Sieve UI: редактирование правил сайта, hotkeys, regex testing, case-insensitivity;
  - новая активация «Enable until page reload», cursor hints icons, тёмная тема, темы/стили;
  - исправления popup/FZ/hover mark/rotated video/grants/сохранения настроек
    (PR #190, #194–#199, #201; коммиты `4a0fa320`, `a2045cd3`, `4cbf312b`, `a5ef3f15`,
    `f1016f05`, `4f441e7f`, `eadc6660` и др.);
  - асинхронный transform правил (`background/async_transform.js`, `lib/acorn.min.js`) уже
    присутствует в upstream 12.25 (наш A2-порт теперь надо сверить с upstream-версией, а не
    тащить свою копию).
- В `Imagus-Reborn-base/` тег `v2026.12.25` добавлен локально (`git fetch`), рабочее дерево
  клона не трогали.

### 1.2. Issues и PR upstream (проверено через GitHub API)

| Номер | Статус | Что важно для нас |
|---|---|---|
| #202 «New toolbar icon» | open | Про иконку расширения в панели браузера (PNG/Chrome), не про кнопки popup-тулбара. Не блокирует нашу `D`; upstream подтверждает, что toolbar-кнопки уже иконочные. |
| #191 «Questions about toolbar icons» | open | Пользователи хотят менять размер/цвет/буквы иконок через CSS; подтверждает, что новая кнопка должна быть обычной `button` с `class="icon-..."` и CSS `--icon`, а не текстовой буквой. |
| #200 «Option to toggle sidebar» | open | Пример запроса нового действия в реестре; в этот заход не берём. |
| #205 «Pre-caching images in albums» | open (26.12) | Отдельная фича предзагрузки; на сохранение альбома не влияет, в этот план не включаем. |
| #206 «Ability to save HLS video» | open (26.12) | HLS-сохранение — отдельная задача; в нашем album-save HLS/iframe-маркеры без `[0]` не становятся целями (как и в Gallery Save), а MSE-элемент пропускается с отчётом. |
| #179 Reddit CAP null + PR #203 | issue open, PR closed (не merged) | В 12.25 `createCAP()` вызывается безусловно в `create()` (с 9017cc0), но `album()` сам по себе всё ещё ожидает `PVI.CAP`; наш guard в `album()` сохраняем и проверяем на новой базе. PR #203 в тег не входит. |
| #64 «Asynchronous sieve run» | open | В 12.25 async transform уже в коде (`background/async_transform.js`, `transform_to_async`, `AsyncFunction`); issue открыт, но фича в теге есть. Сверяем с нашим A2, не дублируем. |
| PR #198, #199, #201 | closed/merged | Входят в 12.25; наши локальные правки grants/SieveUI/Options сверяем с ними, чтобы не тащить дубли. |
| PR #172, #151, #59 | open | В тег не входят; не импортируем без отдельного решения. |

Вывод по issues/PR: **открытые запросы не требуют менять целевой тег или ждать их**; новый
toolbar-дизайн и keybindings-редактор уже в 12.25, а HLS/pre-cache — отдельные будущие задачи.

---

## 2. Фактическая инвентаризация перед port (проверено по коду)

Это предварительная, но уже достаточная для планирования картина; полная таблица по каждому
локальному отличию — обязательный этап 0 перед копированием upstream.

### 2.1. Состав файлов

Сравнение `src-mv3-overlay` (47 файлов вне `lib/`) и upstream 12.25 (39 файлов вне `lib/`):

- **Есть только в upstream, надо добавить:**
  `background/bg_wrapper.js`, `common/grants.js`, `common/keybindings.js`,
  `common/keybindings-legacy.js`, `options/shortcuts.js`, `manifest_firefox.json` (см. ниже —
  в нашей двух-деревой раскладке он превращается в адаптацию манифестов, а не копируется
  как отдельный runtime-файл в дерево).
- **Есть только у нас, надо сохранить/перенести:**
  `mass-download/**` (`content-block.js`, `service-init.js`, `service-core.js`, `md-dnr.js`),
  `content/youtube-mse.js`, `vendor/mp4box.all.js`, `offscreen/**`,
  `options/popup.*`, `options/download-progress.*`, `content/styles_doc.css` (проверить назначение).
- **30 общих файлов различаются**, в том числе:
  `background/service.js`, `content/content.js`, `content/styles.css`, `common/app.js`,
  `data/defaults.json`, `data/locales.json`, `data/sieve.json`, `options/options.*`,
  `options/SieveUI.js`, все 14 локалей, манифесты. Это и есть основной объём инвентаризации.

### 2.2. Ключевые API/контракты upstream 12.25

Проверено чтением исходников `v2026.12.25`:

1. **Keybindings — статический реестр в замыкании.**
   `common/keybindings.js` создаёт `ACTIONS` и `actionById` внутри IIFE и экспортирует только
   готовые массивы/функции; публичного `registerAction()` нет. Чтобы добавить наши два
   действия, нужна **минимальная помеченная правка** `common/keybindings.js` в массиве
   `ACTIONS` (плюс, при необходимости, `keybindings-legacy.js` для миграции старого
   `keys.downloadAll`). Это надо явно внести в overlay-инвентарь, чтобы не потерять при
   следующем re-base.
2. **`LegacyKeys` не знает `downloadAll`.**
   В `DEFAULT_KEYS`/`keyBased` upstream 12.25 есть `gallery`, `hz_save`, `flipH` и т.д., но
   нет `downloadAll`. У наших пользователей в storage лежит `keys.downloadAll` (`"Q"` или
   кастомная буква). Без адаптера при первом запуске после re-base их выбор потеряется.
3. **`shortcut.chord(e)` уже есть в `common/app.js`.** Он возвращает канонический chord
   (`ctrl+shift+S`, с `meta`, `M1` и т.д.). Наш прежний план с самодельным combo-вводом
   отменяется: editor и matcher уже есть.
4. **Toolbar 12.25 иконочный.** `BUTTONS` в `content.js` использует `class="icon-..."`;
   стили `content/styles.css` задают `--icon` через SVG `mask-image` и
   `mask-size: contain`. Правило скрытия на не-альбомах:
   `#imagus-popup:not(.album) > #imagus-toolbar :is([data-action="gallery"], [data-action="goto"])`.
   Новую кнопку надо добавлять как `class="icon-download-album"`, а не как текстовую `D`;
   буква `D` остаётся только ключом в строке `toolbarButtons`.
5. **Дефолт toolbar и подсказки уже расходятся в upstream.**
   `defaults.json`: `"toolbarButtons": "XSOCFTIG#RP"`.
   `HZ_TOOLBAR_BTNS_TIP` в en содержит другой порядок (`XSOCTIG#RFP`), в ru — вообще старый
   `XSOCTIG#RP`; в остальных локалях тоже старые строки. При своём обновлении приведём
   подсказки к фактическому новому дефолту с `D` во всех локалях.
6. **Манифест/загрузка SW изменились.** У upstream появился `background/bg_wrapper.js`
   (Chrome SW: `acorn`, `keybindings`, `keybindings-legacy`, `grants`, `async_transform`,
   `service.js`), а Firefox использует `manifest_firefox.json` со списком `background.scripts`.
   Наша двух-деревая раскладка должна сохранить 3 канонические FF-дельты; нужно решить,
   оставляем ли `bg_wrapper.js` в Chrome-дереве (и добавляем в него `mass-download/*`) или
   оставляем наш `service.js` как SW с `importScripts`, но порядок зависимостей
   (`keybindings` до options/content/SW) обязателен в обоих деревьях.
7. **Shadow root.** Upstream 12.25 везде использует `PVI.ROOT.shadowRoot` (open). Наш F-03
   требует `PVI.ROOT_SHADOW = PVI.ROOT.attachShadow({ mode: "closed" })`. В re-base надо
   перенести F-03 на все новые места upstream (create, injectCss, getElementFromPoint,
   collapsible sidebar/PREVIEW/POSTVIEW и т.д.), а `_mdGalleryInstall`/`PVI.saveAlbum` писать
   в `PVI.ROOT_SHADOW`. Это отдельный пункт инвентаря и тестов.
8. **`onMessage` в upstream 12.25 — `async function (d)`** без `sender/sendResponse`.
   Наш mass-download hub требует `(d, sender, sendResponse)` и ответы для `downloadAll`/части
   команд. При вставке маркерных секций это надо сохранить и проверить тестами (см.
   `knowledge.md` про re-base hazard).
9. **`updatePrefs` в upstream 12.25 проще нашего.** У нас транзакционная очередь, `sieveRev`,
   grants/`grantUrls`, da и миграции; upstream уже содержит LEGACY-KEYS конвертацию
   `keys → keybindings` и sanitize. При re-base нужно перенести наш `updatePrefs`-адаптер
   поверх upstream-логики, не потеряв ни нашу очередь, ни upstream-миграцию.
10. **Локали.** В upstream 12.25 из старых ключей `HZ_SC_*` остались не все; `HZ_SC_MASS_DOWNLOAD`
    уже нет. Новые подписи действий редактора — `SC_ACTION_*`; для наших действий нужны
    новые ключи во всех 14 локалях (en/ru — переводы, остальные — минимум английский fallback;
    `test/keybindings.test.mjs` требует наличие английской подписи).
11. **Trusted input / F-03.** Upstream 12.25 вешает
    `win.addEventListener("keydown", PVI.key_action, ...)` напрямую и не проверяет
    `e.isTrusted` в `PVI.key_action`/`tbarClick`; наш F-03 требует trusted keydown
    (`common/app.js`) и trusted toolbar click. В re-base это надо сохранить на новом
    upstream-коде (bridge в `app.js` или guard внутри `key_action`/`tbarClick`), а также
    перенести `PVI.ROOT_SHADOW` (closed) вместо всех `ROOT.shadowRoot`.

---

## 3. План работ по фазам

### Фаза 0. Инвентаризация донора и фиксация базы (до копирования upstream)

1. Зафиксировать донор `c5cc280` и текущие незакоммиченные правки основной ветки не смешивать
   с re-base (они остаются в `mv3-version`; rebase-ветка/ worktree отдельные).
2. Составить таблицу **каждого** отличия `src-mv3-overlay` от upstream 12.25 вне
   `mass-download/` и наших новых файлов:
   - безопасные фиксы/фичи overlay: F-03 closed shadow, F-01/Firefox port, grants GRANTS-1/2,
     `sieveRev`, `mdWithExtension`/sanitizeFilename, CAP guard, hover/freeze fixes, YouTube MSE,
     generic albums, popup/progress/offscreen, `Port`/iframe адаптации, `updatePrefs`-очередь,
     курсорные подсказки/наши правки CSS и т.д.;
   - что upstream 12.25 уже содержит (async transform, keybindings, cursor hints, grants fix
     #201, CAP/createCAP, popup/FZ fixes #194–#197, Sieve UI #198/#199): не дублировать;
   - что удалить/заменить (старые `keys`, старый `key_action`, старые toolbar-стили, старые
     `options` key rows, старые дубли SieveUI и т.п.).
3. Зафиксировать smoke-минимум до re-base: текущие `node .unlazy/run-gates-issue26.mjs` (23/23)
   и lab-сценарии, которые должны остаться зелёными после.
4. Подготовить тестовый профиль для миграции `keys.downloadAll` → `keybindings` (значения
   `Q`, произвольная `K`, пустая строка, мышь/некорректное значение) и профиль со старым
   `toolbarButtons`.

**Выход фазы 0:** таблица «локальное отличие → судьба (оставить/адаптировать/удалить/уже в
upstream) → тест» — выполнена в `Docs/REBASE_INVENTORY_2026_12_25.md`. Baseline чистого
worktree: 23/23 PASS (для `verify-audit` скопирован локальный gitignored `Audit/`), upstream
keybindings tests 18/18 PASS. К фазам 1–3 переходить после фиксации инвентаризации.

### Фаза 1. Чистая база upstream 12.25 в двух деревьях

1. В ветке `rebase-upstream-v2026.12.25` разложить upstream 12.25 по нашей схеме:
   - `src-mv3-overlay/` — Chrome-манифест + общие файлы;
   - `src-mv3-overlay-firefox/` — те же файлы + FF-манифест (из `manifest_firefox.json`
     upstream, с нашими overlay-полями: popup, permissions, incognito, userScripts);
   - не тащить `manifest_firefox.json` как отдельный runtime-файл, если он не нужен нашей
     сборке; обновить `tools/md-ff-delta.mjs` только если каноническая дельта меняется
     осознанно (сейчас 3 файла: `manifest.json`, `background/service.js`,
     `mass-download/service-core.js`).
2. Вернуть/перенести толстый слой overlay:
   `mass-download/**`, `options/popup.*`, `options/download-progress.*`, `content/youtube-mse.js`,
   `vendor/mp4box.all.js`, `offscreen/**`, `md-dnr.js`, `content/styles_doc.css` (если нужен).
3. Вернуть `README.md`-раздел YouTube combined/`_YOUTUBE` и наши Docs/локали, не перетирая
   upstream-документацию без необходимости.
4. Подключить upstream-модули: `common/keybindings.js`, `keybindings-legacy.js`,
   `common/grants.js`, `options/shortcuts.js`, `background/bg_wrapper.js` (или адаптированный
   SW-порядок), `content/main_world.js`, `content/content.css`, `background/async_transform.js`,
   `lib/acorn.min.js`, `test/keybindings.test.mjs`.

### Фаза 2. Адаптеры overlay на базе 12.25

1. **SW/manifest:** взять upstream `background/bg_wrapper.js` как основу Chrome SW и добавить
   в его `importScripts` `mass-download/service-init.js`, `service-core.js`, `md-dnr.js`;
   в FF-манифесте тот же порядок: `acorn` → `keybindings` → `keybindings-legacy` →
   `grants` → `async_transform` → `mass-download/*` → `service.js`. Убрать дублирующие
   `importScripts` из `service.js`. UserScripts ensure оставить идемпотентным (3 дескриптора:
   `main_world.js`, `app.js` document_start, `content.js` с `common/keybindings.js`,
   `keybindings-legacy.js`, `grants.js`, `content.js`). Согласовать имя runtime-порта
   (`imagus` vs наш `imagus-content`) в `app.js`/`service.js`. Проверить `md-unit-smoke`
   ensure/descriptors и FF delta.
2. **`service.js`:** перенести наш транзакционный `updatePrefs`, `sieveRev`, `da` в
   `initTab`, case-ы mass-download и наши resolve/generic/YouTube MSE функции; встроить
   upstream LEGACY-KEYS миграцию `keys → keybindings`; сохранить наши миграции
   toolbar/старых дефолтов (адаптированные ниже). Grants перевести на upstream
   `common/grants.js` (удалить `mdCompileGrants`/`mdGrantHostRule`/`mdGrantMatches`).
   Не потерять `scriptMessages` новые ключи.
3. **`content.js`:** перенести 5 маркерных секций (`HELPERS`, `PROPERTIES`, `HOTKEY`,
   `MESSAGES`, `METHODS`) в новые anchors; синхронизировать `content-block.js` через
   `tools/sync-content-block.mjs`.
   - Вернуть F-03: `ROOT_SHADOW = ROOT.attachShadow({ mode: "closed" })` и заменить
     `PVI.ROOT.shadowRoot` во всех новых местах upstream на `PVI.ROOT_SHADOW`; вернуть
     trusted keydown и trusted `tbarClick` (в upstream 12.25 их нет).
   - Сохранить наш `onMessage(d, sender, sendResponse)`-hub с ответами `downloadAll` и
     mass-download командами, совместимый с upstream `async onMessage` и `Port`; объединить
     с `mdFinishResolved`/cancel/target guards, сохранив scan/Gallery fake-target ответы.
   - Перейти на upstream message-area/`displayMessages` (удалить наш `#imagus-message`);
     перевести `isUrlIgnored` на `Grants.matches`; оставить `async_transform.js`/
     `async_request.js` в наших усиленных версиях из инвентаризации.
   - Перенести наши локальные фиксы (find/cancel/target guards, CAP guard, generic albums,
     F-20 и т.д. — по таблице фазы 0); проверить/закрыть RuTracker-регрессию `chainOwns`
     по `PLAN_NEXT_RELEASE_2026-12-24.md` §1.
   - `MASS-DOWNLOAD-HOTKEY` теперь размещается как маленькая вставка в/рядом с
     `shortcutActions` (см. фазу 3), а не в старой `key_action`-цепочке.
4. **`common/app.js`:** `readCfg` upstream с `keybindings` + наш `da`; сохранить F-03 trusted
   keydown guard, наш Port reconnect/inbox/stats (согласовать имя порта) и `shortcut.chord`
   из upstream.
5. **Options:** взять upstream `options.html/js/css` + `shortcuts.js` (редактор хоткеев,
   темы, поиск), вынести наши `da_*`-настройки в **отдельную вкладку `Mass Download`**
   (`#mass_sec`; см. §3.6) вместо дописывания в конец `#settings_sec`, наложить
   наши `SieveUI`-правки (F-22 baseline/conflict check, `sieveRepository` input, export-sieve
   checkbox), экспорт/импорт (`pref_keys` включает `keybindings`, `keys`, `da`, опционально
   `sieve`/`sieveUpdateLast`/`sieveRepository`), оставить один вызов `options-init.js` (в
   upstream 12.25 он подключён дважды); удалить старые `keys_*`-поля и старую логику
   `prefs.keys` из `options.js`, оставив совместимость импорта старого JSON.
6. **`defaults.json`:** взять upstream-набор 12.25 (`keybindings: {}`, без объекта `keys`,
   новые `hz`-ключи), сохранить только реально используемые нашим overlay поля (`da`,
   `LDRdelay`/`LDRbgOpacity`/`LDRanimate` — используются нашим content, `toolbarButtons` с
   `D`, прочие из таблицы фазы 0).
7. **Локали:** взять upstream 12.25 как базу; вернуть наши `DA_*` (включая отсутствующие в
   `tr`), `SIV_REPO`, `PREF_EXPORT_SIEVE*`, `SIEVE_CONFLICT` и mod-строки; добавить новые
   ключи для нашей фичи (см. ниже) во все 14 локалей; исправить `HZ_TOOLBAR_BTNS_TIP`.
8. **`SieveUI.js`:** взять upstream 12.25 (новые edit-site-rule/fullscreen/keyboard shortcuts/
   regex testing) + перенести только реально ещё нужные локальные исправления из
   `Docs/REBASE_INVENTORY_2026_12_25.md` §2.6 (`_loadedJson`/F-22 baseline, точечный
   `getValue` guard); проверить импорт/экспорт старых правил и наши тесты.

### Фаза 3. Фича сохранения альбома (уже на 12.25)

#### 3.1. Ядро в `content.js` / `content-block.js`

- Внутри `_mdGalleryInstall` вынести из `doSave` общее ядро
  `_mdSaveAlbumItems(albumList, targets, mdByCell, opts)`:
  - выбор кандидатов: proven cell URL (только если сетка Gallery открыта для этого же
    `albumRef`), иначе первый не-`#` вариант, иначе первый; caption-fallback `videojs`;
  - `#`-маркер HD, дедуп `_normalizeUrlKey`, чанки по 25 (`downloadMass`);
  - последовательный резолв page-links через `_mdSerialized`/`_mdResolveCandidates`;
  - `reportSkippedItem` для неразрешённых и для YouTube MSE (причина
    `YouTube: use Save (720p+ with sound)`; проверять и `item._ytm`, и caption-маркер);
  - `openDownloadProgress` только при `!PVI.downloadAllActive`; `updateStatus{done:true}`
    после постановки всех в очередь; общий флаг `saving` для Gallery Save и прямого запуска;
  - Gallery Save сохраняет панель, выделение, `Resolving…`, `Queued ✓`, разблокировку.
- Добавить `PVI.saveAlbum()`:
  - требует активный popup (`PVI.state > 2 || PVI.LDR_msg`), `PVI.TRG.IMGS_album`, массив
    `PVI.stack[...]` длиной ≥ 2;
  - цели — те же валидные индексы альбома, что попадают в сетку Gallery (индекс 0 —
    метаданные; элементы с пустым `[0]`, включая iframe/HLS-маркеры без media URL, как и
    раньше не становятся целями);
  - при `saving` не запускает второй проход; возвращает `false`, если активного альбома нет;
  - `elementInfo.tag = 'album'`, статус `Album save: N item(s) queued.`;
  - по старту показывает `PVI.showMsg(_("ALBUM_SAVE_START"))`.
- Место вставки — внутри `MASS-DOWNLOAD-HELPERS` (и синхронно в `content-block.js`).
  Проверить, что новый `content.js` 12.25 задаёт `PVI.GLR`/`PVI.ROOT_SHADOW`/`PVI.stack`
  в том же контракте; если `ROOT_SHADOW` сохраняется через F-03 — использовать его.

#### 3.2. Keybindings-реестр

Минимальные помеченные вставки в upstream-файлы (отметить комментарием `IMAGUS-MD`, чтобы
найти при следующем re-base):

- `common/keybindings.js` в `ACTIONS`:
  - `{ id: "save.saveAlbum", group: "save", labelMessage: "SC_ACTION_SAVE_SAVE_ALBUM",
     when: "popup && album", defaults: ["ctrl+shift+S"] }` — рядом с `save.save`
    (приоритет после `save.save`, конфликтов с `save.save`/`copyUrl` нет);
  - `{ id: "mass.downloadAll", group: "general", labelMessage: "SC_ACTION_GENERAL_MASS_DOWNLOAD",
     when: "", defaults: ["ctrl+Q"] }` — глобальное действие, как старый `downloadAll`
    (доступно и без popup).
- `common/keybindings-legacy.js`:
  - в `DEFAULT_KEYS` добавить `downloadAll: "Q"`;
  - в `keyBased` добавить `"mass.downloadAll": [prefixed("ctrl+", "downloadAll")]`;
    пустое значение → без биндингов; `Q` → `ctrl+Q`; `K` → `ctrl+K`; **никаких**
    `shift+...`/`ctrl+shift+...` вариантов;
  - при желании добавить `downloadAll` в `VIEW_SOURCES` (если какой-то sieve-rule читает
    `cfg.keys.downloadAll`; сейчас в коде такого нет — проверить grep перед решением).
- `content.js` (маркерная секция `MASS-DOWNLOAD-HOTKEY` рядом с `shortcutActions`):
  - `"save.saveAlbum": function (e) { if (!PVI.saveAlbum) return false; return PVI.saveAlbum() === false ? false : undefined; }`
    (или прямой вызов с проверкой контекста; `runShortcutAction` уже проверяет `when`);
  - `"mass.downloadAll": function (e) { if (e && e.isTrusted === false) return false; PVI.mdStartDownloadAll(doc); }`
    — сохранить поведение trusted/повторного запуска; `mdStartDownloadAll` сам защищает
    активный скан.
- `shortcutActions` расширить после литерала (или внутри аккуратной вставкой), чтобы не
  разрывать upstream-код; `content-block.js` синхронизировать.

#### 3.3. Тулбар

- В `BUTTONS` upstream 12.25 добавить:
  `"D": { tag: "button", attrs: { class: "icon-download-album", "data-action": "savealbum", title: _("SAVE_ALBUM") } }`.
- В `tbarClick` добавить `case "savealbum": PVI.runShortcutAction("save.saveAlbum"); break;`
  (контекст `popup && album` проверяется реестром; из iframe тоже корректно).
- В `styles.css`:
  - новый `#imagus-toolbar .icon-download-album { --icon: url("data:image/svg+xml,...") }`
    в стиле существующих SVG-иконок (например, download-стрелка + стопка/рамка альбома);
  - расширить hide-селектор:
    `... :is([data-action="gallery"], [data-action="goto"], [data-action="savealbum"])`.
- `defaults.json`: `toolbarButtons = "XSDOCFTIG#RP"` (X S D O C F T I G # R P — D после S,
  F из 12.25 сохраняется). Обновить `HZ_TOOLBAR_BTNS_TIP` во всех 14 локалях; исправить
  upstream-разнобой (en `XSOCTIG#RFP`/ru старый дефолт) на фактический `XSDOCFTIG#RP`.
- Миграция в `service.js` (`onInstalled update`, как в текущем overlay, а не только
  upstream `previousVersion === 2026.11.29`):
  - для сохранённых `hz.toolbarButtons` из известных дефолтов
    `"XSOCGIRP"`, `"XSOCTGIRP"`, `"XSOCTIG#RP"`, `"XSOCFTIG#RP"` → `"XSDOCFTIG#RP"`;
  - кастомные строки не трогать;
  - тест: old default + custom unaffected.

#### 3.4. Локали и сообщения

Добавить во все 14 локалей (en/ru — реальные переводы, остальные — английский fallback, чтобы
`chrome.i18n.getMessage` не возвращал пустую строку):

- `SC_ACTION_SAVE_SAVE_ALBUM` — «Сохранить весь альбом» / “Save whole album”;
- `SC_ACTION_GENERAL_MASS_DOWNLOAD` — «Массовая загрузка с текущей страницы» /
  “Mass-download from the current page”;
- `SAVE_ALBUM` — title кнопки «Сохранить весь альбом» / “Save whole album”;
- `ALBUM_SAVE_START` — toast «Сохранение альбома…» / “Saving album…”;
- `scriptMessages` в `service.js` дополнить `SAVE_ALBUM`, `ALBUM_SAVE_START`;
- `HZ_TOOLBAR_BTNS_TIP` — новая строка `<b>D</b>` и фактический дефолт.
- Убрать/не использовать старые `HZ_SC_*`-строки, которых нет в 12.25; `HZ_SC_MASS_DOWNLOAD`
  заменяется `SC_ACTION_GENERAL_MASS_DOWNLOAD`.

#### 3.5. Документация

- README EN/RU: таблицы горячих клавиш:
  - `Ctrl+Q` — массовая загрузка страницы;
  - `Ctrl+Shift+S` — сохранить весь активный альбом без Gallery Mode;
  - кнопка `D` на тулбаре (только на альбомах);
  - упомянуть, что `Shift+Q` больше не скрытый дубль, а переназначается в редакторе.
- `Docs/DEV_GUIDE.md` / `knowledge.md` / `Docs/MASS_DOWNLOAD_STRATEGY.md`:
  - зафиксировать новые точки overlay-патча (keybindings ACTIONS, legacy migration, toolbar
    D, `_mdSaveAlbumItems`, F-03 closed shadow);
  - обновить anchor-таблицу для следующего re-base.

#### 3.6. Отдельная вкладка `Mass Download` в Options

Наши `da_*`-настройки (лимиты, фильтры, album mode, generic albums, progress tab и т.д.)
вынести из конца upstream `#settings_sec` в самостоятельную вкладку — это уменьшает
пересечение с upstream-настройками при следующих re-base и делает мод discoverable.

- **`options/options.html`:**
  - в `#nav_menu` добавить ссылку `<a href="#mass" data-lng="DA_MASS_DOWNLOAD"></a>` после
    upstream `Tools` (порядок: `Settings`, `Tools`, `Mass Download`, `Sieve`, `Grants`, `Info`);
  - обернуть весь текущий блок `DA_*` в `<section id="mass_sec" class="" style="display: none;">`
    (вместо вложения в `#settings_sec`); обернуть навигационную ссылку и секцию
    комментариями `IMAGUS-MD`, чтобы при следующем re-base переносить один блок.
- **`options/options.js`:** upstream-поиск и очистка поиска жёстко перечисляют вкладки:
  - `optionsPageSearch()`: добавить `mass_sec` в показ секций и
    `#mass_sec .prow` в селектор строк;
  - `clearOptionsSearch()`: добавить `"mass"` в список восстанавливаемых секций.
  - Остальное (`window.onhashchange`, `$("#" + hash + "_sec")`, `active_options_page`,
    Reset по активной секции) уже generic — проверить, что `#mass` работает без правок.
- **`options/options.css`:** проверить шесть ссылок в `nav_menu` (flex, фиксированная высота
  32px) на всех 14 локалях; при необходимости — минимальная правка ширины/переноса, не
  ломающая upstream-темы.
- **Локали:** использовать существующий `DA_MASS_DOWNLOAD`; добавить его в `tr`, где ключа
  сейчас нет, и проверить наличие во всех 14 локалях.
- **Поведение:** Reset на вкладке Mass Download сбрасывает только `da_*`-поля; на Settings
  больше не сбрасывает мод-настройки. Это осознанное изменение, проверить в lab.
- **Проверка:** переход по `#mass`, запоминание активной вкладки, поиск по `da_*`-полям и
  очистка поиска, Save/Reload, экспорт/импорт, Reset на обеих вкладках, все локали.

### Фаза 4. Тесты, гейты и приёмка

1. **Обязательные статические/unit-гейты:**
   - `node tools/md-marker-check.mjs` (после `sync-content-block`);
   - `node tools/md-ff-delta.mjs`;
   - `node tools/_chk_defaults.mjs` (обновить под `keybindings: {}`, новый toolbar default,
     отсутствие старого `keys`, наличие `da`);
   - `node tools/md-unit-smoke.mjs` — переписать старые локи `key_action`/`cfg.keys.downloadAll`/
     `options` key fields/ensure descriptors под 12.25; сохранить/адаптировать локи overlay;
   - `node tools/keybindings-smoke.mjs` (или адаптированный upstream `test/keybindings.test.mjs`):
     нормализация, resolution, conflicts, sanitize, migration `Q/K/empty`, отсутствие
     `shift+Q` по умолчанию, наличие `mass.downloadAll`, `save.saveAlbum`, все handler/label;
   - все `scripts/verify-*.mjs` / `tools/verify-*` / `node .unlazy/run-gates-issue26.mjs`
     (после обновления ожиданий, без удаления проверок);
   - `node --check` всех runtime JS (кроме reference `content-block.js`).
2. **Lab (CFT, без системного Chrome):**
   - чистая установка unpacked Chrome и FF-статические гейты; проверка, что все файлы
     загружаются, нет `Keybindings is not defined`, `LegacyKeys is not defined`,
     `mass-download` hub работает;
   - редактор хоткеев: действия `mass.downloadAll` (Ctrl+Q) и `save.saveAlbum` (Ctrl+Shift+S)
     видны, переназначаются (включая `Shift+Q` для mass.downloadAll и другую комбинацию для
     album save), конфликты отображаются, сохранение переживает reload, старый профиль
     `keys.downloadAll="Q"` и `"K"` мигрирует без потери;
   - `Ctrl+Q` запускает скан; `Shift+Q` и `Ctrl+Shift+Q` не запускают (если не назначены);
     `Ctrl+S`/`Ctrl+Shift+S` не конфликтуют;
   - обычный hover и Full Zoom: `Ctrl+Shift+S` и кнопка `D` запускают сохранение всего
     альбома, Gallery Mode не открывается, скан страницы не запускается; кнопка D видна
     только на альбоме; повторное нажатие не сбрасывает очередь;
   - Gallery Save Selected / Save All работают как раньше; проверенный `mdByCell` используется
     только для той же сетки;
   - lazy page-link альбом (e-hentai) резолвится последовательно; YouTube-псевдоальбом:
     MSE-элемент пропускается с отчётом, iframe/HLS-маркеры не отправляются как HTML/мусор;
   - tooltip/локали кнопки D, новый toolbar default и миграция старого профиля;
     кастомный toolbar не меняется;
   - Options: вкладка Mass Download (`#mass`) видна в nav, открывается по hash, поиск
     находит `da_*`-поля и корректно очищается, Reset сбрасывает только активную вкладку,
     Save/Reload/import/export сохраняют `da`, вёрстка nav проверена на 14 локалях;
   - upstream release smoke: Sieve UI, темы, toolbar/fullscreen, cursor hints, popup fixes,
     YouTube MSE preview/save, RuTracker fixture, масс-скан + Cancel + второй скан.
3. **Firefox:** статические гейты (`md-ff-delta`, parse/syntax, manifest scripts order) +
   доступный lab-прогон, если среда позволяет; иначе честно отметить ограничение.

---

## 4. Риски и контрольные точки

- **Главный риск — потеря наших адаптеров при замене upstream-файлов.** Защита: таблица
  фазы 0, маркеры/комментарии `IMAGUS-MD` в upstream-файлах, тесты на каждый адаптер.
- **F-03 / closed shadow.** Если просто взять upstream 12.25 content.js, откроется shadow
  root и сломаются тесты/безопасность; отдельный блок работ и тест `md-unit-smoke`.
- **Keybindings-реестр статичен.** Нельзя добавить действие внешним файлом без правки
  `common/keybindings.js`; это осознанный минимальный патч, его надо явно документировать.
- **Миграция `keys.downloadAll`.** `LegacyKeys` upstream её не знает; без правки
  `keybindings-legacy.js` старые пользовательские биндинги потеряются. Тесты на `Q/K/empty`.
- **Toolbar defaults/migration.** В upstream уже есть свой migration только для
  `previousVersion === "2026.11.29"`; наш overlay должен мигрировать свои старые дефолты на
  любом update. Кастомные строки не трогать.
- **Двойной объём работы.** Не делать combo-UI/старый key_action сейчас; вся обвязка — только
  в re-base-ветке. Это решение уже согласовано.
- **HLS/pre-cache (#205/#206)** не входят в эту фичу; не расширять scope, только не
  отправлять в downloadMass заведомо непригодные маркеры.
- **Options-поиск/сброс привязаны к списку вкладок.** Upstream `options.js` жёстко перечисляет
  `settings/tools/sieve/grants/info` в поиске и очистке; при добавлении `#mass_sec` без правки
  этих списков вкладка выпадет из поиска/восстановления. Правку помечать `IMAGUS-MD` и
  проверять lab-сценарием поиска/Reset.
- **Откат:** ветка отдельная, старый `mv3-version` с релизом `v2026.12.24.1` остаётся
  донором/точкой отката; старые `keys` в storage не удаляем, чтобы downgrade работал.

---

## 5. Порядок коммитов в ветке (предлагаемый)

1. `docs(rebase): combined rebase v2026.12.25 + album save plan` — этот файл.
2. `chore(rebase): import upstream v2026.12.25 base and overlay inventory` — после фазы 0/1.
3. `chore(rebase): port overlay adapters to 12.25` — SW/manifest/F-03/content markers/options/
   defaults/locales/SieveUI; все гейты зелёные на старом поведении.
4. `feat(options): move mass-download settings into a separate tab` — `#mass_sec`, nav link,
   search/clear-search adapter, locale check; lab-проверка вкладки/поиска/Reset.
5. `feat(album-save): extract shared album save core and PVI.saveAlbum` — ядро + тесты.
6. `feat(shortcuts): add save.saveAlbum and mass.downloadAll actions + legacy migration`.
7. `feat(toolbar): add album save button icon and defaults migration`.
8. `docs: update hotkey/toolbar documentation`.

**Критерий готовности re-base:** все статические гейты зелёные, keybindings tests зелёные,
lab-сценарии выше пройдены, FF-дельта соответствует канону, README/Docs обновлены, в
`common/keybindings.js`/`keybindings-legacy.js`/`defaults.json`/`content.js` отмечены все
`IMAGUS-MD`-адаптеры для следующего re-base.

---

## 6. Исправления по замечаниям приёмки (2026-12-26)

Статус: **реализовано (2026-12-26)**. Все пункты относятся к обоим деревьям
(`src-mv3-overlay/`, `src-mv3-overlay-firefox/`), кроме 3 канонических FF-дельт; после
правок обязательны `md-marker-check`, `md-ff-delta`, `verify-ui-config`, `md-unit-smoke`
и CFT-проверка. Незакоммиченные хотфиксы основной копии сохранены в `mv3-version`
коммитом `5262c20` и перенесены в эту ветку (`beb486a`).
Проверки реализации: 24/24 статических гейта (включая `md-unit-smoke`, `md-marker-check`,
`md-ff-delta`, `verify-ui-config`) и `keybindings-smoke` зелёные; CFT Chrome `--lang=ru-RU`:
27/27 подписей `#mass_sec` совпадают с `messages.json`, баннер ошибки компактный (59.5px,
antiquewhite), исчезает после регистрации скриптов и не возвращается после остановки опроса,
курсор range — `default`, resize-handle — `ns-resize`, SHA-256 иконок и logo/favicon — наши;
CFT beforeunload: без user activation диалога/предупреждения нет, после клика диалог есть;
FF свежий профиль (BiDi smoke) — без JS-ошибок.

### 6.1. Иконки расширения из нашего мода (приоритет: высокий)

- **Проблема:** импорт upstream 12.25 заменил `common/img/icon.png` и
  `common/img/icon-18.png` на upstream-ассеты (`a79113a7…`, `1c91f89c…`), поэтому в панели
  Chrome и в Options используется чужая иконка; иконки тулбара popup не трогаем (там upstream
  SVG + наша `icon-download-album` для `D`).
- **Что сделать:** вернуть в оба дерева файлы `common/img/icon.png` (15852 B) и
  `common/img/icon-18.png` (2277 B) из основной копии `mv3-version` (хеши
  `9fb1e233bd37…` / `5babf3997373…`), не заменять их upstream-версиями при следующем
  re-base. Проверить ссылки: `manifest.json` → `icons["128"]` / `common/img/icon.png`,
  `options/options.html` → favicon `../common/img/icon-18.png`,
  `options/options.css` → `.logo` `url(../common/img/icon.png)` (Chrome и FF).
- **Проверка:** хеши файлов в обоих деревьях равны основному моду и отличаются от upstream
  12.25; статический лок в `md-unit-smoke`/`verify-ui-config`; визуально в `chrome://extensions`
  и Options (Chrome + FF).

### 6.2. Сообщения о пользовательских скриптах в Options (приоритет: высокий)

- **Проблема:** upstream 12.25 переписал `options.css` на CSS-переменные/тёмную тему:
  `section.warning` стал `background: var(--surface-muted)` вместо прежнего компактного
  `antiquewhite`, а `#allow_scripts_message` находится над всеми вкладками. Логика
  `checkUserScripts()` при ошибке показывает баннер (`display:block`), а после выдачи
  разрешения меняет текст на `APP_READY`, красит в зелёный, но **не скрывает** баннер и
  останавливает таймер — сообщение «Отлично! Imagus Reborn MD готов к использованию»
  навсегда занимает место на каждой вкладке Options.
- **Дизайн:** вернуть компактный вид баннера нашего мода (как в `v2026.12.24.1`:
  `section.warning` с прежним фоном/отступами, не полноширинная карточка на пол-экрана,
  читаемая в светлой/тёмной теме), либо эквивалентный компактный баннер только в верхней
  части Options, не перекрывающий вкладки.
- **Поведение:** баннер ошибки показывается только пока разрешение не выдано; после
  успешного `chrome.userScripts.getScripts()` → `scripts.length > 0` баннер скрывается
  (`display:none`) или показывается коротким тостом и исчезает; таймер опроса
  останавливается, повторный показ на других вкладках исключён. Ошибки Chrome/FF
  (devmode/firefox) сохраняют свои тексты и ссылки.
- **Проверка:** CFT Chrome свежий профиль: Options до разрешения → баннер ошибки;
  разрешить user scripts → баннер исчезает/не занимает место, на всех вкладках
  (`settings/tools/mass/sieve/grants/info`) его нет; FF свежий профиль — ошибок нет,
  после гранта баннер скрыт; статический лок на `checkUserScripts` success path
  (`display = "none"`/таймер не перевзводится).

### 6.3. Локализация вкладки «Массовая загрузка» (приоритет: высокий)

- **Проблема:** upstream 12.25 `processLNG()` вставляет перевод через
  `insertHTML(els[l], string)` **без очистки** существующего текста (`els[l].textContent = ""`
  из нашего донорского `options.js` потеряна при rebase). В `#mass_sec` у `<label data-lng=…>`
  остался английский fallback-текст, поэтому в ru-RU получается смесь
  «Max Concurrent FiltersМакс. параллельных фильтров» и т.п.
- **Что сделать:** восстановить очистку текста перед вставкой перевода в `processLNG()`
  (`els[l].textContent = "";` перед `insertHTML`, как в `v2026.12.24.1`), либо убрать
  английские fallback-тексты из `<label data-lng=…>` (предпочтительно первый вариант — он
  лечит все элементы Options, не только Mass). Проверить все 27 `DA_*` ключей в `#mass_sec`
  в 14 локалях (ru/en — реальные переводы, остальные — согласованный fallback).
- **Проверка:** CFT с `--lang=ru-RU`: после загрузки Options текст каждой `label[data-lng]`
  в `#mass_sec` совпадает с `messages.json` (нет латинского fallback-префикса); поиск/очистка
  и переключение вкладок не возвращают английские подписи; статический лок на очистку
  `processLNG`/отсутствие fallback-текста у data-lng меток.

### 6.4. Курсор на горизонтальных ползунках (приоритет: низкий, делать вместе с 6.2/6.3)

- **Причина:** upstream 12.25 добавил глобальное правило
  `input[type="range"] { cursor: ns-resize; }`; в нашей версии 12.24.1 у `input[type="range"]`
  были только `height`/`vertical-align`, поэтому горизонтальные ползунки получили вертикальные
  стрелки `↕`.
- **Оценка (benefit / cost):** **исправлять стоит.** Все `input[type="range"]` в Options
  горизонтальные (вертикальных `writing-mode`/`slider-vertical` нет); правится одна строка CSS
  в обоих деревьях, риск минимальный, а видимый UX-дефект на каждом ползунке (в т.ч.
  «Громкость медиа по умолчанию (%)»). Вертикальный `ns-resize` нужен только ручкам
  изменения размера (`#sieve_container .resize-handle`) — их не трогать.
- **Что сделать:** убрать `cursor: ns-resize` у `input[type="range"]` (вернуть прежнее
  поведение по умолчанию), при желании `cursor: pointer`; оставить `cursor: ns-resize`
  только у вертикальных resize-handle.
- **Проверка:** CFT/визуально: курсор на `#hz_mediaVolume` и других range — обычная стрелка
  (не `ns-resize`); `#sieve_container .resize-handle` сохраняет `ns-resize`; статический лок
  в `verify-ui-config`/`md-unit-smoke` на отсутствие `ns-resize` в правиле
  `input[type="range"]`.

### 6.5. `beforeunload` в Options (приоритет: средний)

- **Проблема:** upstream 12.25 добавил в `options/options.js` безусловный
  `window.addEventListener("beforeunload", ...)` с `preventDefault()` при
  `hasUnsavedChanges()`. Chrome блокирует диалог, если у страницы не было user activation,
  и пишет в консоль `Blocked attempt to show a 'beforeunload' confirmation panel...`.
- **Решение (проверено в CFT):** не удалять обработчик, а гейтить его по User Activation:
  ```js
  window.addEventListener("beforeunload", function (e) {
      if (hasUnsavedChanges() && navigator.userActivation?.hasBeenActive) {
          e.preventDefault();
          e.returnValue = "";
      }
  });
  ```
  `hasUnsavedChanges()` остаётся источником «есть несохранённые правки»; `?.` даёт
  безопасный fallback (если API нет — просто не показываем диалог, без ошибки и warning).
- **Проверка:** CFT Chrome: программное изменение поля без user activation + reload →
  без диалога и без warning; реальный клик + изменение поля + reload → штатный
  `beforeunload`-диалог открывается и после подтверждения reload проходит без ошибок.
  Добавить статический лок в `md-unit-smoke`/`verify-ui-config` на наличие
  `userActivation?.hasBeenActive` в условии.

### 6.6. Порядок работ и приёмка

1. Внести 6.2–6.4 одним изменением Options-файлов (Chrome/FF зеркала), 6.1 — заменой
   PNG-ассетов в обоих деревьях.
2. Обновить тесты/локи (`md-unit-smoke`, `verify-ui-config`, при необходимости
   `tools/_chk_defaults.mjs` — без изменения дефолтов).
3. Прогнать 24 статических гейта + `keybindings.test.mjs`, затем CFT Options (ru-RU):
   Mass Download без смеси языков, warning до/после разрешения, скрытие после успеха,
   курсор ползунков, иконка расширения; FF — свежий профиль без JS-ошибок и с грантом.
4. Проверить, что `md-ff-delta` по-прежнему видит ровно 3 канонических файла.

---

## 7. Итог реализации (2026-12-27)

**Статические проверки:** 24/24 (`tools/md-unit-smoke.mjs`, `md-marker-check.mjs`,
`md-ff-delta.mjs`, `keybindings-smoke.mjs`, `_chk_defaults.mjs`, `verify-album-mode.mjs`,
`verify-phase1..5.mjs`, `scripts/verify-*.mjs`), `node --test test/keybindings.test.mjs` — 20/20.

**CFT Chrome (свежий профиль, только lab CFT):**
- чистый запуск без dev mode: SW не бросает unhandled rejection (фикс try-getter), Options
  показывает компактный баннер devmode; после dev mode/регистрации баннер скрывается,
  опрос останавливается, после снятия скриптов ошибка показывается снова и скрывается после
  регистрации;
- ru-RU: 27/27 подписей `#mass_sec` совпадают с `messages.json`; иконки/logo/favicon — наши
  (SHA-256), курсор range — `default`, живой `.resize-handle` — `ns-resize`; beforeunload:
  без user activation диалога/warning нет, после клика — диалог;
- hotkeys: конфликт `Ctrl+S` с `save.save` отображается, переназначение
  `mass.downloadAll → Shift+Q` и `save.saveAlbum → Alt+B` сохраняется после reload,
  `Shift+Q` запускает скан, `Alt+B` сохраняет generic-альбом, старый `Ctrl+Q` больше не
  запускает скан;
- Gallery Mode: `Save All` — 3 файла; `Save Selected` (1 ячейка) — ровно 1 файл;
  generic-альбом 25 изображений — 25/25; toolbar D + hover/FZ album save — 3 файла;
- Options: поиск/очистка `#mass_sec`, Ctrl+двойной Reset сбрасывает только активную секцию
  (обычный двойной клик = Reset all по подписи кнопки), Save/Reload, export JSON содержит
  `da`/`keybindings`, import сохраняет `da`, legacy JSON с `keys.downloadAll=K` мигрирует в
  `ctrl+K` и сохраняет `da`;
- Sieve UI: 850 правил загружены, поиск E-Hentai → 1 строка, редактор/полный экран работают,
  живой resize-handle — `ns-resize`; темы light/dark переключают `--surface`
  (`#ffffff`/`#202124`);
- масс-скан: Pause/Resume, Cancel (остановка файлов), второй скан после Cancel — 6/6 файлов;
- миграции: toolbar old defaults → `XSDOCFTIG#RP`, custom toolbar не трогается,
  `keys.downloadAll=Q/K` → корректные overrides.

**Firefox:** свежий профиль (BiDi) — JS-ошибок нет, Options открывается; грант/hover/сохранение
альбома проверялись ранее (completed 3). Ограничение среды: BiDi не управляет кликами в
`moz-extension://` Options и физическим путём загрузки; статические FF-гейты и дельта 3 файла
зелёные.

**Не проверено вживую (покрыто executed unit-локами):** реальные страницы e-hentai / RuTracker /
YouTube MSE (сетевые/аккаунтные ограничения лаборатории), а также живой рендер всех 14 локалей
(проверены ru/en + статические ключи). Релиз/тег и проверка в системном браузере не выполнялись
сознательно: лабораторное правило запрещает системный Chrome, а прошлый опыт требует проверки
релиза в реальном браузере.
