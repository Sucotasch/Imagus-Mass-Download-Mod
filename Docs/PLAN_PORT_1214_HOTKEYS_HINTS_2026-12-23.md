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
