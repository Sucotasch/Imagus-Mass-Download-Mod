# План: порт из upstream 2026.12.14 — редактор хоткеев и индикаторы колеса/зума (2026-12-23)

**Статус:** этап A (индикаторы `cursorHints`) портирован 2026-12-23 в оба дерева и проверен в lab;
этап B (редактор хоткеев) не начат, код не менялся.
**Повод:** автор issue #25 спросил, почему не портированы «новый UI для горячих
клавиш» и «индикация зума/прокрутки альбомов» из IR 2026.12.14.

## 1. Что именно есть в upstream 2026.12.14

Проверено по тегу `v2026.12.14` (`48cf183a`) и истории PR/коммитов.

### 1.1. Индикаторы действий колеса/зума (`cursorHints`)

Коммиты: `15893442` (feat(cursor): add cursor hints for current wheel action),
`054d79b7` (lastEvent tracking). В более позднем master есть улучшение
`eadc6660` (иконки активатора, `cursorHintsOnHovered`), но в 12.14 его нет.

Что делает:
- В shadow root попадает `#imagus-cursor` — круглая подсказка у курсора.
- В full-zoom показывает иконку:
  - лупа/зум — когда колесо управляет зумом;
  - вертикальные стрелки — когда колесо листает альбом;
  - горизонтальные стрелки — когда колесо ищет видео (timeline/volume).
- При `markOnHovered` в режиме cursor (`cr`/`both`) и `hz.cursorHints` может
  показывать иконку зума у наведённой миниатюры вместо смены курсора.
- Скрывается при drag, hide/reset, скрытии idle-курсора, уходе мыши;
  не показывается над iframe.
- Настройка `hz.cursorHints` (default `true`), чекбокс в Options, строка
  `HZ_CURSORHINTS` (переводы уже есть во всех 14 локалях upstream).
- CSS: `#imagus-cursor` + `.show/.zoom/.scroll/.scroll-h/.hover`, правило
  `#imagus-popup.dragging ~ #imagus-cursor`.

Зависимости в нашем дереве:
- У нас уже есть `markOnHovered`, `PVI.lastTRGStyle.cursor`,
  `PVI.galleryState`, `PVI.DIV.classList "dragging"`, `hideIdleCursor`,
  shadow-root overlay (`PVI.ROOT_SHADOW`), `#imagus-popup`/`#imagus-hover`.
- Нет `PVI.CUR`, `#imagus-cursor` CSS, `PVI.lastEvent`, `setCursorHint`.
- `PVI.shouldScroll` у нас возвращает `boolean`, а upstream 12.14 — `0/1/2`
  (0 — не скролл, 1 — альбом, 2 — видео/сик). Менять ядро колеса целиком
  необязательно: можно оставить текущий `shouldScroll` и вычислять вид
  подсказки отдельным helper'ом по тем же условиям, либо аккуратно ввести
  числовой результат с адаптацией всех вызовов (у нас свои ветки gallery/
  pileWheel/масс-скана — предпочтителен отдельный helper).
- Коммит 12.14 заодно вынес `computeStyles()` из `create()`; для самих
  подсказок это не обязательно — достаточно добавить `CUR`, измерить `wh`
  и не трогать существующий расчёт `PVI.DBOX`.

**Вывод:** возможно как отдельная небольшая фича; не требует порта
`PREVIEW/POSTVIEW` или всего UI-пакета 12.14.

### 1.2. Редактор хоткеев (PR #184, merge `98e20b25`)

Коммиты PR: `e0cbd00c`, `8d45e3b0`, `623633fb`, `aa5e25c9`, `ba752055`,
`db06fd51`, `f1f77bf3`, `53c06e74`, `baed7bbe`, `508a9aa8`, `b284cc28`,
`c35777f9`, `c2295eb1`, `7f1da6ad`; позже в 12.14 вошли
`d28b996f` (popup.hide+cancel → popup.reset), `efa23ba5` (убрать
shiftFallback), `e42d3264`/`9ed05248` (заметки редактора). После 12.14:
`4a0fa320` (контекст popup.reset) и master-изменения SieveUI.

Объём PR: **28 файлов, +2958/−1191**, в т.ч.:
- `common/keybindings.js` — ~526 строк: 56 действий в 8 группах, default-
  биндинги, контексты (`pending/popup/visible/fullZm/album/video/image/
  singleArrowSeek`), нормализация chord'ов, resolution, conflict/shared
  analysis, sanitize/overrides.
- `common/keybindings-legacy.js` — ~190 строк: конвертация старого `keys`
  в overrides (миграция), обратное read-only представление `cfg.keys` для
  sieve-правил (`[EXT]` читает `cfg.keys.hz_open`).
- `options/shortcuts.js` — ~608 строк: редактор со строками действий,
  записью клавиш/мыши/модификаторов, поиском, фильтрами, конфликтами,
  reset.
- `content/content.js` — ~397/−262: `shortcutActions` вместо if-цепочки
  `key_action`, контекст, keymap, прямые вызовы действий из toolbar/wheel/
  right-click, modifier taps.
- `options/options.js/.html/.css`, `common/app.js`, `background/service.js`,
  `bg_wrapper.js`, `manifest_firefox.json`, `defaults.json`, 14 локалей,
  `test/keybindings.test.mjs` (~265 строк).

Ключевые свойства:
- В хранилище появляется `keybindings` — только overrides изменённых
  действий; старый `keys` не изменяется и не удаляется (downgrade работает).
- Первый запуск/импорт старого экспорта конвертирует `keys` в overrides;
  `Keybindings.sanitizeOverrides` сохраняет неизвестные ID.
- Экспорт включает и `keybindings`, и `keys`; импорт понимает оба формата.
- `cfg.keys` больше не настройка, а frozen view из keymap для sieve-правил.
- По умолчанию поведение совпадает со старым (плюс задокументированные
  точечные исправления PR: точные модификаторы, «пустые» клавиши проходят
  на страницу, Ctrl+стрелки не всплывают и т.п.).

## 2. Совместимость с нашим форком: где будут конфликты

### 2.1. Индикаторы (`cursorHints`) — конфликтов мало

- `content/content.js` в обоих деревьях: добавить `CUR`, `lastEvent`,
  `setCursorHint`, вызовы в `m_move`/`m_over`/`onWheel`/keyup/скрытии/
  drag/create; адаптировать `ROOT_SHADOW` и наши `shouldScroll`-ветки.
- `content/styles.css` (байт-идентичен в двух деревьях): блок
  `#imagus-cursor`; проверить z-index и порядок детей shadow root
  (`PVI.DIV` и `PVI.CUR` — соседи, иначе `~` не сработает).
- `data/defaults.json` (оба дерева): `hz.cursorHints: true`.
- `options/options.html` (оба дерева): чекбокс `hz_cursorHints`.
- Локали: `HZ_CURSORHINTS` во все 14 (готовые переводы upstream 12.14).
- Наши особенности: `shouldScroll` уже учитывает gallery/pileWheel/видео —
  подсказка должна отражать фактическое поведение нашего колеса, а не
  слепо копировать upstream-условия; при iframe/масс-скане не мешать.

### 2.2. Хоткеи — основной объём адаптации

1. **Наш масс-даунлоад-хоткей.** Сейчас `cfg.keys.downloadAll` (`Q`) с
   отдельной веткой в `key_action` (Ctrl/Shift+Q) и маркерной секцией
   `>>> MASS-DOWNLOAD-HOTKEY` в `content.js` ↔ `mass-download/content-block.js`.
   Будет отдельное действие реестра (`mass.downloadAll` или `mod.downloadAll`)
   с дефолтами, покрывающими текущее поведение, и обработчиком внутри
   `shortcutActions`; маркерную секцию синхронизируем `sync-content-block`.
   Старое `keys.downloadAll` должно попасть в legacy-миграцию и в `cfg.keys`-
   view, чтобы кастомные значения пользователей не потерялись.
2. **content.js сильно разошёлся.** У нас 436 КБ против 198 КБ upstream:
   масса модовых вставок (mass-download, YouTube MSE, generic albums,
   исправления гонок). Нельзя просто заменить файл: переносим только
   shortcut-часть, сохраняя `keyup_freeze`, наши действия (`M`, downloadAll,
   resize mode и т.д.), проверяя каждый путь.
3. **Инъекция контент-скриптов.** У нас `chrome.userScripts.register` с
   отдельными дескрипторами `main_world.js`, `app.js` (document_start) и
   `content.js` (document_idle). Нужно добавить `common/keybindings.js` и
   `common/keybindings-legacy.js` в `content.js` descriptor перед
   `content.js` (или отдельными файлами в том же порядке), обновить
   ensure-тесты `md-unit-smoke` (сейчас ждут ровно 3 id).
4. **Service worker / Firefox.** В Chrome `background/service.js` загружает
   части через `importScripts`; в Firefox `manifest.json` — список
   `background.scripts`. Добавить оба новых файла в оба дерева (FF manifest
   уже входит в разрешённую дельту из 3 файлов).
5. **`updatePrefs`.** У нас свой транзакционный merge с `sieveRev`,
   `cachedPrefs`, grants, da-настройками. Миграцию `keys→keybindings` и
   `Keybindings.sanitizeOverrides` встроить в него, не сломав очередь
   сохранений и обновление сита.
6. **Options.** У нас свой `options-init.js`, секция mass-download,
   `keys_downloadAll`, поиск/фильтр `options.js`, свои CSS-правки.
   Нужно:
   - подключить `common/keybindings.js` и `options/shortcuts.js`;
   - заменить старый список `keys_*` на `#shortcut_editor`, сохранив наши
     настройки и обновлённый список fixed-жестов;
   - `options.js`: `ShortcutEditor.init/load/getOverrides`, сохранять
     `keybindings`, не трогать generic-сбором полей редактор, включить
     `.shortcut-row` в поиск/фильтры, добавить `keybindings` в экспорт;
   - перенести блок `.shortcut-*` CSS из upstream (~360 строк); наши
     CSS-переменные/темы не конфликтуют (shortcut-CSS не использует var).
7. **Локали.** В upstream 12.14 уже есть переводы новых SC_* на все 14
   языков (включая ru). Старые подписи `HZ_SC_*`/`SC_...`, которые
   использовались только старыми полями, можно удалить после проверки, что
   они больше нигде не используются; наши `DA_*` и mod-строки сохраняем.
8. **Defaults и тесты.**
   - `defaults.json`: убрать объект `keys`, добавить `keybindings: {}`
     (как upstream); наш `_chk_defaults.mjs` сейчас проверяет
     `keys.downloadAll === 'Q'` — обновить на проверку реестра/keybindings.
   - `md-unit-smoke.mjs`: локи на старую `key_action`-цепочку, `cfg.keys.
     downloadAll`, список userScripts-дескрипторов и `cfg.keys`-guard в
     options — переписать под новый диспетчер.
   - Добавить порт `test/keybindings.test.mjs` (node:test/assert, без
     зависимостей) или адаптировать в `tools/`: resolution, migration,
     conflicts, sanitize, unknown ids, наш `mass.downloadAll`.
   - `md-marker-check` / `md-ff-delta` / все `verify-*` прогнать; для FF
     живого прогона нет — только статические гейты + пометка в отчёте.
9. **Поведенческие изменения PR #184** (осознанные): точные модификаторы
   для части хоткеев, «пустые» клавиши проходят на страницу, Ctrl+стрелки
   `preventDefault`, перекрытые старые ключи работают, Ctrl-варианты
   работают во время загрузки попапа; popup reset объединён. Их надо
   принять/проверить тестами, а не считать регрессией.

## 3. Предлагаемый порядок работ

### Этап A — индикаторы `cursorHints` (отдельный коммит/PR)

1. Взять baseline 12.14 (не `eadc6660`, чтобы не тащить
   `cursorHintsOnHovered` и новые иконки; улучшение можно добавить позже
   отдельно).
2. В `content.js`: `PVI.CUR`, `PVI.lastEvent`, `setCursorHint` с адаптацией
   под `PVI.ROOT_SHADOW` и наш `shouldScroll`; вызовы в create/hide/reset/
   m_move/m_over/onWheel/keyup/drag/album; при необходимости helper
   `wheelHintKind(e,target)`.
3. CSS `#imagus-cursor` в оба дерева; проверить порядок детей shadow root.
4. `defaults.json` + чекбокс Options + `HZ_CURSORHINTS` во все локали.
5. Проверки:
   - unit/static: дефолт, наличие CSS/опции/локали, `md-unit-smoke`,
     `verify-ui-config`, `verify-content`;
   - lab Chrome: full-zoom картинка (zoom), край/альбом (scroll),
     видео/timeline (scroll-h), Ctrl/Shift/Alt меняют иконку при движении
     и keyup, drag прячет, reset/hide прячет, `markOnHovered=cr`, iframe,
     выключенная опция возвращает обычный курсор; обычный ховер и
     масс-скан не затронуты.
6. Риск: только визуальный оверлей; при `pointer-events:none` и z-index
   как у popup не должен перехватывать клики. Проверить на страницах с
   shadow DOM/iframe.

### Этап B — редактор хоткеев (отдельная ветка, несколько фаз)

**B0. Подготовка (без смены поведения).** Копируем `keybindings.js` и
`keybindings-legacy.js` из v2026.12.14 + нужные follow-up фиксы
(`d28b996f`, `efa23ba5`, `e42d3264`, `9ed05248`, `4a0fa320`; не тащим
master-only `general.editSiteRule`), добавляем `mass.downloadAll` в
реестр и legacy-таблицу. Подключаем файлы в options/SW/content-userScripts
(и FF background scripts). Портируем `test/keybindings.test.mjs`, добавляем
кейсы нашего действия. Поведение ещё старое; гейты зелёные.

**B1. Хранилище/миграция.** `defaults.json` → `keybindings: {}`; в
`updatePrefs` (оба дерева) — конвертация `keys` при первом запуске и
импорте, sanitize overrides, сохранение старого `keys`; `readCfg` в
`app.js` включает `keybindings`; `cfg.keys = LegacyKeys.view(keymap)` в
content для `[EXT]` sieve-правил. Тесты миграции: стоковые keys → без
overrides; кастомные буквы/модификаторы/мышь → правильные chords; наш
`downloadAll` → `ctrl/shift+<key>`; unknown action ids сохраняются;
import/export old/new/downgrade. Обновить `_chk_defaults`.

**B2. Диспетчер в content.** Заменить `key_action` на `shortcutActions` +
`shortcutContext`/`resolveShortcut`/`runShortcutAction`; перенести
обработчики один-в-один, сохранить наши `M`/`downloadAll` (в маркерной
секции), прямые вызовы из toolbar/wheel/right-click/меню. Проверить
`keyup_freeze`, `scOffInInput`, iframe-форвардинг действий, модификатор-
тапы. Обновить smoke-локи; прогнать сценарии поведения.

**B3. Options UI.** Подключить `shortcuts.js`, заменить поля, добавить CSS
и локали, интегрировать сохранение/загрузку/импорт/экспорт и поиск.
Проверить запись клавиш/мыши/модификатора, stop/cancel, reset/reset all,
фильтры, конфликты/shared, our mass-download ярлык и то, что наша
mass-download секция и соседние настройки не сломались.

**B4. Финальная валидация.** Все гейты (`md-unit-smoke`,
`md-marker-check`, `md-ff-delta`, `_chk_defaults`, `verify-*`, новый
keybindings-тест), живой прогон в lab Chrome (обычные действия, Save,
альбомы/видео, toolbar/wheel/right-click, миграция существующего профиля,
mass-download hotkey/popup, options UI), системный браузер — по запросу
перед релизом; FF — статические гейты (живой FF-прогон ограничен средой).

## 4. Оценка сложности и последствий

- **Индикаторы:** средняя/низкая, автономна, ~150–250 строк JS/CSS в
  основном из upstream + опция/локали; 1 компактный этап, риск низкий.
- **Редактор хоткеев:** высокая сложность и высокий регрессионный
  surface — это не одна правка, а ~3–4 тыс. строк нового/заимствованного
  кода и замена всего клавиатурного диспетчера. Основная работа — не
  переписать код upstream, а адаптировать его к нашим модовым вставкам,
  userScripts-регистрации, `updatePrefs`, options UI и тестам.
- **Последствия для пользователей:** кастомные хоткеи автоматически
  мигрируют; старые `keys` остаются для отката; новые дефолты и
  конфликт-анализ в Options; `Ctrl+Q`/`Shift+Q` массового скана должны
  остаться рабочими и появиться в редакторе; Save (`Ctrl+S`) и текущие
  действия сохраняют дефолты, но проверяются отдельным тестом.
- **Не тянем:** `PREVIEW/POSTVIEW`, новые toolbar-иконки/Fullscreen,
  click/mousedown rewrite, CSS-пакет 12.14 и `eadc6660` — только по
  отдельному запросу. Иначе снова получим конфликтный UI-блок.

## 5. Рекомендация

1. Сначала сделать и проверить **индикаторы `cursorHints`** — быстрый,
   самостоятельный и заметный ответ на вопрос автора issue.
2. Затем **редактор хоткеев** отдельной веткой по фазам B0–B4, с
   обязательными тестами миграции и поведения; без релиза до отдельного
   подтверждения и проверки в реальном браузере.

## 6. Этап B: предварительные решения и проверка последствий (2026-12-23)

> **ОТКЛОНЕНО (2026-12-23):** этот раздел — selective-port upstream PR #184 в наш
> старый overlay-форк. Он противоречит overlay-философии (`DEV_GUIDE.md` §0/§5,
> `MASS_DOWNLOAD_STRATEGY.md`) и не является планом работ. Актуальный план —
> раздел 7.

Ниже — решения, зафиксированные до начала кодирования этапа B. Для каждого:
что делаем, почему, чем платим и как проверяем.

### D1. База порта

- Берём состояние `v2026.12.14` (PR #184 уже в теге) и добавляем только
  `4a0fa320` — контекст `popup.reset: "pending || popup"`.
  В теге уже есть `d28b996f` (popup.reset), `efa23ba5` (без shiftFallback),
  `e42d3264`/`9ed05248` (заметки редактора).
- Не берём master-only `general.editSiteRule` и SieveUI-шорткаты
  (`8ee4d820`, `f1016f05`), а также `30411fe1` (save-alert sync):
  они относятся к функциям/экранам, которых у нас нет.
- **Последствия:** редактор соответствует 12.14, которое видел автор issue;
  не тянем зависимости 12.15+; меньше конфликтов в `options.js`.
- **Проверка:** сравнение импортированных файлов с тегом + один фикс;
  список действий/групп совпадает с upstream 12.14, кроме осознанно
  исключённых/добавленных ниже.

### D2. Не тащить действия для непортируемых функций

- Исключаем из реестра `view.fullscreen` (fullscreen toggle из `a5bdfb03`,
  его у нас нет), а также `fullscreen`/`fullscreen2` из legacy-таблиц
  `keybindings-legacy.js`.
- **Последствия:** клавиша `F` не начинает внезапно перехватываться;
  в редакторе нет мёртвого действия; текущие пользователи ничего не теряют
  (в нашем форке этих полей в `defaults.json`/Options не было).
  Если позже портируем fullscreen-фичу — добавим действие и миграцию.
- **Проверка:** тест «у каждого действия есть handler и English label»;
  отсутствие `view.fullscreen`/`PVI.toggleFullscreen` в списках; старые
  дефолты/экспорт не содержат fullscreen-полей.

### D3. Наш масс-даунлоад-хоткей

- Новое действие `general.massDownload`:
  - группа `general`, `when: ""` (должен работать и без открытого попапа);
  - дефолты `["ctrl+Q", "shift+Q", "ctrl+shift+Q"]` — точно повторяют
    старую ветку `key === cfg.keys.downloadAll && (ctrlKey || shiftKey)`;
  - label — существующий `HZ_SC_MASS_DOWNLOAD` (13 локалей уже имеют
    перевод; в `tr` добавить строку/fallback); старые HZ_SC_* подписи не
    удалять, пока они нужны нашему действию.
- Обработчик в `content.js` (внутри маркерной секции
  `>>> MASS-DOWNLOAD-HOTKEY`, синхронно в `content-block.js`):
  `PVI.mdStartDownloadAll(doc)` с той же проверкой trusted/повторов, что и
  раньше; без `PVI.downloadAllActive` обходного пути.
- Legacy-миграция:
  - `keys.downloadAll === "Q"` (дефолт) → overrides пустые;
  - `keys.downloadAll === "K"` → `["ctrl+K", "shift+K", "ctrl+shift+K"]`;
  - пустая строка → override `[]` (отключено);
  - plain `Q` по-прежнему остаётся `view.flipVertical` (дефолт), как было:
    старый код не запускал масс-скан по plain Q.
- **Последствия:** `Ctrl+Q` (README), `Shift+Q` и `Ctrl+Shift+Q` работают
  как раньше, теперь видны и переназначаемы в редакторе; конфликтов с
  дефолтами нет; пользовательские `keys.downloadAll` переносятся.
  `cfg.keys.downloadAll` после порта не читается ни правилами сита, ни UI,
  поэтому в `LegacyKeys.view` его отдельно не восстанавливаем (но старый
  `keys` в storage остаётся для downgrade/экспорта).
- **Проверка:** unit-тесты миграции для Q / произвольной буквы / пусто /
  мышиного значения; live Ctrl+Q, Shift+Q, Ctrl+Shift+Q, plain Q на
  картинке-альбоме; поведение при повторном нажатии и при активном скане.

### D4. Хранилище, defaults и миграция

- В `data/defaults.json` (оба дерева): убрать объект `keys`, добавить
  `"keybindings": {}` (как upstream). Старые `keys` в storage не удалять и
  не перезаписывать.
- В `updatePrefs` обоих деревьев (наш транзакционный merge):
  - до цикла defaults: если пришёл `prefs.keys` и нет `keybindings` —
    конвертировать `LegacyKeys.toOverrides(prefs.keys)`; если в storage нет
    `keybindings`, но есть `keys` — конвертировать сохранённые;
  - `keybindings` сохранять целиком (замена, не deep merge) через
    `Keybindings.sanitizeOverrides(...)`;
  - unknown action id из будущих версий сохранять (sanitize это делает);
  - `cachedPrefs`/`initTab.hello.prefs` включают `keybindings` рядом с
    `keys`; `readCfg()` в `common/app.js` запрашивает оба ключа.
- В content после `PVI.keymap = Keybindings.createKeymap(cfg.keybindings)`
  выставлять `cfg.keys = LegacyKeys.view(PVI.keymap)` — `[Extension]`
  продолжает читать `cfg.keys.hz_open` (view отдаёт `""`).
- Options export: `pref_keys` включает `keybindings` и `keys`; импорт
  старого файла с одним `keys` конвертируется в `updatePrefs`.
- **Последствия:** существующие кастомные хоткеи переезжают один раз;
  fresh install получает `keybindings: {}`; downgrade на старую версию
  видит старые `keys` (но не видит новые изменения из редактора — это
  осознанная цена апстрим-схемы). `_chk_defaults.mjs` и smoke-локи,
  ожидающие `keys.downloadAll`, обновляются на проверку `keybindings` и
  реестра.
- **Живое применение:** как и другие `hz`-настройки, новые хоткеи
  подхватываются на уже открытых вкладках только после перезагрузки
  страницы (сейчас `savePrefs` рассылает `prefsChanged` только для `da`);
  в lab-тестах перезагружать вкладку после Save в Options. Это не новая
  регрессия, но стоит явно проверить и записать в Docs.
- **Проверка:** тесты миграции (стоковые keys → без overrides; кастомные
  буквы/модификаторы/мышь; пустые значения; неизвестные ID сохраняются;
  import old/new; `keys` после миграции не изменён); ручной экспорт/импорт;
  проверить, что новый `keybindings` не ломает наш `sieveRev`/очередь
  сохранений и `cachedPrefs` после рестарта SW.

### D5. Загрузка модулей во все контексты

- Chrome userScripts: оставляем три id (`main_world.js`, `app.js`,
  `content.js`), но в дескриптор `content.js` кладём файлы в порядке
  `common/keybindings.js` → `common/keybindings-legacy.js` →
  `content/content.js` (document_idle); `app.js` уже отдельный
  document_start. `mdSameUserScript` увидит изменение `js` и обновит
  регистрацию без окна unregister/register.
- Chrome SW: добавить `importScripts('../common/keybindings.js',
  '../common/keybindings-legacy.js')` в начало `background/service.js`.
- Firefox: добавить эти два файла в `background.scripts` манифеста FF
  перед `background/service.js` (FF event page без importScripts).
- Options: подключить `common/keybindings.js`, `options/shortcuts.js` перед
  `options.js` (после `app.js`; наш `options-init.js` остаётся первым).
- **Последствия/риски:** страницы, уже открытые до обновления расширения,
  получат новый content.js только после перезагрузки/обновления инъекции;
  ensure-тест `md-unit-smoke` должен ожидать 3 id и новый список `js`;
  FF-манифест остаётся в разрешённой 3-файловой дельте.
- **Проверка:** `md-unit-smoke` (ensure healthy/changed/stale), чистая
  загрузка unpacked в lab (Chrome), `md-ff-delta`, отсутствие ошибок
  `Keybindings is not defined`/`LegacyKeys is not defined` во всех
  контекстах.

### D6. Диспетчер в `content.js`

- Портировать из 12.14: `shortcutActions`, `shortcutContext`,
  `resolveShortcut`, `runShortcutAction`, `loadKeymap`, обработчики
  модификатор-тапов (`trackModifierTap`, `cancelModifierTap`,
  `keyup_modifierTap`), новый `key_action`, клавиатурные хелперы
  (`isTextInput`, `seekMediaBy`, `changeMediaVolume`, `changeMediaSpeed`,
  `stepMediaFrame`, `setResizeMode`). Наши `keyup_freeze`/`keyup_pause`
  сохраняем/сверяем с upstream (в 12.14 `pauseKey` используется для hold).
- Клавиатурный ввод: НЕ добавлять второй `keydown`-listener (у нас уже
  есть trusted-listener в `common/app.js`, вызывающий
  `catchEvent.onkeydown`). Добавить trusted-`keyup`-путь для нового
  `key_action` (в `app.js` или отдельным listener в content) так, чтобы не
  было двойной обработки; проверить `isTrusted`.
- Заменить синтетические `PVI.key_action({which:...})` на прямые действия:
  - wheel volume/seek → `runShortcutAction("media.volumeUp/Down/forward/back")`;
  - toolbar `goto` → `runShortcutAction("album.jump")`;
  - правый клик full-zoom → `runShortcutAction(view.fullZm || e.shiftKey ? "view.fullZoomOtherMode" : "view.fullZoom")`;
  - mouseup M1/M3/M4 в `releaseFreeze` — оставить как upstream (новый
    `key_action` умеет mouse chord);
  - iframe-сообщения: поддержать `d.shortcutAction` →
    `runShortcutAction` + `key_action` для keydown, сохранив нашу
    A1-маршрутизацию `from_frame`.
- Наш `MASS-DOWNLOAD-HOTKEY` — внутри `shortcutActions`, маркерная секция
  обновляется в обоих файлах через `sync-content-block`; `md-marker-check`
  должен остаться зелёным.
- **Последствия:** это самая рискованная часть — меняется вся обработка
  клавиш. Поведенческие отличия PR (точные модификаторы, пустые клавиши
  проходят странице, Ctrl+стрелки `preventDefault`, shadowed keys,
  Ctrl-варианты во время загрузки, объединённый `popup.reset`) принимаем
  осознанно и проверяем тестами. Наш `M` mute, resize-клавиши, Save,
  full-zoom, pause-hold, iframe и mass-хоткей должны сохраниться.
- **Проверка:** unit/эквивалентные сценарии + живой lab:
  Save Ctrl+S (реально скачивает), copy image/url, open tab/background/window,
  full-zoom Z/Enter/Shift, album arrows/Home/End/Shift+End, resize 1-5/0,
  video Space/hold/Space+Ctrl/M/Ctrl+Arrows/Shift+Arrows/Shift+0-9/frames,
  rotate/flip/hiRes/caption/history/prefs/toggleSite/preload,
  toolbar buttons, wheel volume/seek/album, right-click full-zoom,
  mass Ctrl+Q/Shift+Q/Ctrl+Shift+Q, контекст text input, iframe.

### D7. Options UI

- Заменить старый список `keys_*` на `#shortcut_editor` (как в 12.14),
  сохранив наши секции mass-download, Grants, Sieve, Info и
  `options-init.js`. Добавить/портировать CSS `.shortcut-*` (~360 строк,
  он не использует CSS-переменные и не конфликтует с нашими темами).
- В `options.js`:
  - удалить ветку `prefs.keys[...]` и `prefs.keys.hz_open = ""`; при save
    добавлять `prefs.keybindings = ShortcutEditor.getOverrides()`;
  - вызывать `ShortcutEditor.init/load` и перерисовывать редактор при
    смене `singleArrowTimeJumpInAlbum` и `actTrigger`;
  - игнорировать `#shortcut_editor` в `onValueChange`, поиске/фильтрах и
    старом `keyHandler` (последний удалить/ограничить);
  - в save/import/export и `pref_keys` включить `keybindings`; save-кнопка
    должна реагировать на изменения редактора (проверить наш dirty-механизм
    и `save_button` alert);
  - поиск Options должен находить `.shortcut-row`/`.shortcut-group`.
- Локали: перенести новые `SC_*` сообщения из 12.14 (в upstream они уже
  переведены на все 14 языков — 372 ключа/локаль); удалять старые
  `HZ_SC_*`/`SC_*` только после grep, **оставив** `HZ_SC_MASS_DOWNLOAD`.
  Наши `DA_*` и кастомные строки сохраняются.
- **Последствия:** пользователи видят новый редактор вместо старых полей;
  старые `keys`-настройки в Options больше не редактируются напрямую, но
  мигрированы при первом запуске; импорт старого экспорта работает.
  Options-страница становится тяжелее по DOM (56+ действий), но нагрузка
  только на Options, не на страницы.
- **Проверка:** lab Options Chrome: открыть, поиск, фильтры, запись
  клавиши/мыши/одиночного модификатора, stop/cancel, удаление/reset/reset
  all, conflict/shared, save → reload → значения сохранились, импорт
  старого JSON с кастомными keys, экспорт содержит оба ключа,
  `verify-ui-config`, `md-unit-smoke`.

### D8. Тесты и критерии готовности

- Отдельный тест реестра/миграции (`tools/keybindings-smoke.mjs` или
  адаптация `test/keybindings.test.mjs`): нормализация, resolution,
  контексты, конфликты, sanitize, unknown ids, миграция legacy, наш
  `general.massDownload`, отсутствие `view.fullscreen`, все id имеют
  handler и label.
- Обновить `tools/md-unit-smoke.mjs` (старые локи на `key_action`,
  `cfg.keys.downloadAll`, `keys_` в options, userScripts-дескриптор) и
  `tools/_chk_defaults`/`verify-ui-config` при необходимости.
- Прогнать все гейты + live lab матрицу D6/D7 + проверить Pawchive/YouTube
  MSE/Save после смены диспетчера; перед релизом — системный браузер по
  отдельному запросу. Firefox — статические гейты (живой FF-прогон
  ограничен средой).
- **Rollback:** код не релизится до проверки; старые `keys` остаются в
  storage; при откате на предыдущую версию её `key_action` продолжит
  работать с `keys` (потеряются только новые правки, сделанные в
  редакторе).

### D9. Порядок и go/no-go

1. B0 (модули + тесты без смены поведения) → все гейты зелёные.
2. B1 (storage/migration/defaults) → тесты миграции + ручной экспорт/импорт.
3. B2 (диспетчер content) → эквивалентные сценарии D6; при любом
   расхождении в Save/mass/toolbar/wheel/iframe — стоп и разбор до
   перехода к Options.
4. B3 (Options UI) → lab-сценарии D7.
5. B4 — полный прогон гейтов и живая проверка; релиз только по отдельной
   команде.

## 7. Пересмотр по overlay-философии (2026-12-23)

После замечания владельца перечитаны `Docs/DEV_GUIDE.md` (§0, §4, §5, §6, §8, §9–§10)
и `Docs/MASS_DOWNLOAD_STRATEGY.md`. Раздел 6 отклонён: ручной перенос upstream
PR #184 в наш старый base — это не «порт фичи», а создание второго форка
upstream-кода (`content.js`, `options.js/html`, `service.js`, новые
`keybindings*`/`shortcuts.js`) с исключением действий, своими тестами и
последующим ручным сопровождением при каждом обновлении upstream. Это прямо
противоречит правилам:

- overlay = **тонкий слой mass-download поверх чистого upstream**; свежий
  upstream + копия `mass-download/` и мод-файлов + ~15 хирургических адаптеров;
- нельзя переписывать upstream-ядро и накапливать локальную копию его UI;
- при росте upstream-фичи правильный путь — **re-base** по процедуре
  `MASS_DOWNLOAD_STRATEGY.md` §6, а не selective-port в старую базу.

### 7.1. Основной путь: re-base overlay на upstream v2026.12.14

1. Отдельная ветка; зафиксировать текущий overlay как донора адаптеров.
2. Взять чистый upstream `v2026.12.14` в `src-mv3-overlay/` (эталон — в
   `Imagus-Reborn-base/`).
3. Перенести толстый слой мода целиком: `mass-download/**`,
   `options/popup.*`, `options/download-progress.*`.
4. Заново наложить только адаптеры A–Q из `MASS_DOWNLOAD_STRATEGY.md`,
   обновлённые под 12.14:
   - SW: `importScripts` MD-модулей + MD cases в router + `da` в `initTab`;
     миграция `keys → keybindings` и `LegacyKeys` приходят из upstream — не
     пишем свои.
   - Content: только 5 маркерных секций. `MASS-DOWNLOAD-HOTKEY` теперь
     маленькая вставка в `shortcutActions` (действие для нашего
     mass-download; один пункт реестра — такой же тонкий адаптер, как
     `keys.downloadAll` сегодня); `MESSAGES`/`METHODS`/`HELPERS`/`PROPERTIES`
     остаются; upstream `key_action`/`shortcutActions`/helper'ы **не
     переписываем**.
   - `common/app.js`: только `"da"` в `readCfg`; `keybindings` уже upstream.
   - `defaults.json`: только блок `da` + при необходимости default нашего
     действия; `keybindings` и редактор — upstream.
   - Options: upstream редактор и его CSS/локали не трогаем; добавляем только
     нашу секцию `da_*`, `popup`/`progress` и строки `DA_*`; старое поле
     `keys_downloadAll` заменяется пунктом нашего действия в реестре.
   - Manifest: только `name`, `default_popup`, permissions overlay; FF-дельта
     остаётся ровно 3 канонических файла.
5. Проверить, какие наши локальные фиксы ещё не вошли в upstream (например
   F-20/Pawchive, если тег 12.14 их не содержит), и перенести их отдельными
   маленькими патчами поверх чистого upstream, а не тащить весь старый
   `content.js`.
6. Прогнать все гейты + живые smoke-сценарии re-base (§8
   `MASS_DOWNLOAD_STRATEGY`: hover, Download All, Ctrl+Q или его новый
   эквивалент, прогресс, Cancel, второй скан, настройки `da`, Referer-хосты,
   YouTube MSE, Pawchive) и проверить, что адаптеры не используют удалённые
   поля `cfg.keys` кроме read-only `LegacyKeys.view` для `[EXT]`.

**Последствия re-base:** приходит весь upstream 12.14 (редактор хоткеев,
индикаторы, preview/postview, toolbar/fullscreen, click-rewrite, темы/UI),
поэтому это отдельный полноценный этап с регрессионным прогоном, а не
побочный эффект «порта хоткеев». Зато после него overlay снова тонкий, а
будущие обновления upstream поддерживаются штатной процедурой re-base.

**Обязательная предварительная инвентаризация:** перед стартом re-base
получить список локальных отличий от `Imagus-Reborn-base/`/11.14 вне
маркерных секций (наши багфиксы, YouTube MSE, F-20, правки масс-скана,
локальные UI/локали) и решить по каждому: переносить как адаптер/маленький
патч или удалить, потому что upstream 12.14 уже содержит исправление.
Без этой инвентаризации re-base не начинать.

### 7.2. Если re-base сейчас не готовы принять

- **Не портировать редактор хоткеев в старый overlay вообще.** Это
  upstream-фича 12.14; честный ответ автору issue: редактор и остальной
  UI 12.14 придут с re-base, а не отдельным форком.
- Индикаторы `cursorHints` уже сделаны как маленькая хирургическая вставка
  (этап A); их можно оставить до re-base, где их заменит upstream-версия.
- Продолжать только багфиксы/мелкие overlay-задачи; крупные upstream-фичи
  (hotkey UI, fullscreen/preview, SieveUI-фичи) — только через re-base.

### 7.3. Что отменяется из раздела 6

- Ручной перенос `keybindings.js`, `keybindings-legacy.js`, `shortcuts.js` и
  переписывание `content.js`/`options.js`/`service.js` в старом base.
- Самостоятельное вырезание/добавление действий реестра, свои тесты
  миграции `keys`, свои правки CSS/локалей редактора — всё это должно
  прийти из upstream при re-base (кроме одного тонкого overlay-действия
  mass-download).
- Оценки и решения D1–D9 считать черновиком, не руководством к действию.
