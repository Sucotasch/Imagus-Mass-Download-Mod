# План: порт upstream v2026.12.14 двумя слоями (2026-12-18)

**Ветка:** `port-upstream-v2026.12.14`, создана от релиза `v2026.12.18.1` (`a161b1e`).
**Статус:** A1–A4 выполнены на ветке (A3: `4cbf312` отложен без lab-репро; Firefox проверен статическими гейтами, живой FF-прогон не делался).

## 0. Фактическая база

- Наш текущий релиз `v2026.12.18.1` уже содержит:
  - идемпотентный ensure регистрации userScripts (`Port is not defined`, `0805551`);
  - безопасные бэкпорты `fe54ca1`: `PVI.CAP` в `album()` (#179), скрытие hover-метки при `TRG === null` (`412c6a4`), синхронную тему Options (#190, `e88d1ec`), санитизацию имён файлов (#182);
  - наши прежние отличия: F-01 Firefox-порт, GRANTS-1/2, `keepAlive` не возвращаем, generic hover delay/close, mass-download overlay, `mdWithExtension`.
- Наша база — `v2026.11.14` (`d6fca04`), а не `v2026.11.29`. До 12.14 не хватает **двух** волн:
  - `11.14 → 11.29`: 18 коммитов;
  - `11.29 → 12.14`: 61 коммит;
  - плюс `12.14 → master`: 11 коммитов (не релиз) и открытые PR `#197/#196/#195/#194`.
- Проверено на нашем `data/sieve.json` (823 правила, 446 JS `res`):
  - upstream-трансформер `async_transform.js` + `acorn.min.js` успешно преобразует и компилирует **84 из 84** правил с синхронным `XMLHttpRequest.open(..., false)` — ошибок нет;
  - наш `sieve.json` побайтно совпадает с upstream `v2026.11.14`;
  - upstream-сид `v2026.11.29` (`9651ac8`) — это не мелкое обновление: удалено 626 старых ключей (включая `E-Hentai|Exhentai-x-q-p`), добавлено 478 новых; **целиком заменять сид нельзя** (потеряем e-hentai и др. правила, на которые завязаны наши hardening-патчи).
- Upstream `#64` (sync XHR) всё ещё open, но автор правила подтвердил улучшение на Twitter после трансформера. `#141` (HLS/DASH) остаётся open и портом не закрывается.
- `#183` (двойное расширение) у нас уже покрыт более широким `mdWithExtension()` и тестами; отдельно портить не нужно.
- `9a0d4ee` (grants) у нас уже сильнее (GRANTS-1/2); `58c6ada` (reinit после sieve) не нужен — у нас `sieveRev` и stale-refresh без reinit во время скана.

## 1. Принципы порта

1. Сначала ядро/безопасность/совместимость, потом UI-фичи.
2. Не тащим upstream-архитектуру, которая ломает наш overlay/mass-download или требует переписывания `cfg.keys`/наших настроек, без отдельной выгоды.
3. Наш `data/sieve.json` не заменяем целиком; новые правила/обновления — отдельной задачей после проверки.
4. Не копируем version-specific миграции upstream (`previousVersion === "2026.10.31"/"2026.11.29"`) вслепую; новые ключи defaults подхватываются нашим `updatePrefs`, миграции добавляем только под нашу нумерацию и только если меняем дефолт.
5. Каждый этап заканчивается продуктовыми гейтами и целевым lab-тестом; mass-download скан и наши фиксы (`generic hover delay`, `Port` ensure, `CAP` fix, filename sanitize) не должны регрессировать.

## 2. Слой 1 — `11.14 → 11.29` + необходимые хвосты 12.14

### A1. Транспорт, iframe, MAIN-world (PORT, обязательный фундамент)

**Коммиты:** `527f106`, `aa90b45`, `19b0740`, `61181de`, `48d677c` (идея fallback), `6b593d7` (уже покрыт нашим ensure), `6e6f7b8`/`88df4d0` — отдельно в A3.

**Решение:** портируем, но адаптируем под наш F-01 и ensure:

- убираем page-visible `window.postMessage`/`vdfDpshPtdhhd` для iframe и `isFrame`/`preload`/`toggle`;
- iframe → родитель: `chrome.runtime.sendMessage({cmd:"from_frame", ...})`, сервис маршрутизирует `to_frame`/`new_frame` по `frameId`;
- в `common/app.js` добавляем `getMainWorldVar` + `content/main_world.js` (MAIN world, `document_start`), в ensure — третий дескриптор `main_world.js` (`world:"MAIN"`), с тем же сравнением/обновлением;
- наш Firefox-порт `mdContentPorts` сохраняем, но:
  - добавляем Chrome-fallback: если в user-script world нет `chrome.runtime.onMessage`, `Port` работает через runtime-порт (как upstream #177), а `mdSendToContent`/`sendTabMessage` выбирает порт **по конкретному tab/frame**, а не по глобальному `userScriptPorts.size` (в upstream это может отправить сообщение не в ту вкладку, если порт есть только в другой);
  - порт `imagus-content` и наш reconnect/wait сохраняем;
- добавляем `content/content.css` через `content_scripts.css` в обоих манифестах (как `61181de`);
- убираем `catchEvent.onmessage`/`winOnMessage`; `Port.listen` остаётся единственным каналом; `PVI.iFrame` берём из `hello` (`isIframe`), а не из postMessage.

**Зачем:** закрывает page-forgeable канал (наша философия безопасности), выравнивает `app.js`/`service.js` с upstream для будущих портов, даёт основу для async/main_world/iframe.

**Риски/гейты:**
- unit: `md-unit-smoke` — ensure с 3 дескрипторами (healthy/partial/changed/stale), fallback при отсутствии `chrome.runtime.onMessage`, `from_frame`/`to_frame`/`new_frame` маршрутизация по frameId, отсутствие `postMessage` в iframe-путях;
- lab: синтетическая страница с iframe (Chrome + Firefox): hover в iframe показывает popup в родителе, координаты/клики/клавиши работают, закрытие/сброс синхронизированы;
- lab: обычный hover + mass-scan на synth-галерее не сломан, `Port is not defined` не возвращается; регистрация scripts = `app.js`, `content.js`, `main_world.js`.

### A2. Async rules transform (PORT, высокий benefit)

**Коммиты:** `d27f4da`, `47a0714`, `5fb6e42`, плюс `7d84c80` (filename memo) и `53b8217`/`9bd70b2` (отмена во время resolve) — они нужны для корректного async `onMessage`.

**Решение:** портируем `lib/acorn.min.js`, `background/async_transform.js`, `content/async_request.js`, `background/bg_wrapper.js` (Chrome) / порядок scripts в FF manifest; `transform_to_async` в сервисе; `hz.asyncRules` в defaults/options/locale; в content — `onMessage` async, `transformToAsync`, `AsyncFunction`, `await rule.res`.

**Улучшения против upstream:**
- в сервисе `asyncRequest` загружаем как promise и `await` его в `transform_to_async`, чтобы холодный старт не давал ложную ошибку «Async request code not loaded» и не откатывал правило в sync;
- наш `hardenSieveRes` (e-hentai/ArtUntamed) остаётся до трансформа; после `await rule.res` сохраняем `PVI.CNT.filename` в `trg.IMGS_filename`, проверяем `trg === PVI.TRG` (не открывать попап после отмены/ухода), не теряем наш `res_chain_trg`/`chainOwns`;
- fallback на sync `Function` при ошибке трансформа/компиляции сохраняем;
- `asyncRules` по умолчанию **true** (как upstream) только после прохождения гейтов; выключатель в Options остаётся.

**Зачем:** закрывает `#64` (зависание вкладки на 84 sync-XHR правилах, включая Twitter/Instagram/YouTube), убирает главный источник фризов.

**Риски/гейты:**
- unit: все 84 sync-XHR `res` из нашего `sieve.json` трансформируются и компилируются (тест на корпусе, не на одном примере); fallback при битом коде; async-гонка отмены;
- lab: Twitter/Instagram/e-hentai (или synth sync-XHR fixture) — hover не блокирует main thread, результат совпадает с sync; mass-scan на synth-галерее с async-правилом проходит;
- отдельно проверить, что наш `E-Hentai|Exhentai` hardening + `EH-NEXTPAGE` не ломается после трансформа.

### A3. Точечные engine-фиксы (PORT по одному, только после проверки)

**Коммиты/кандидаты:**

| Кандидат | Решение | Условие/гейт |
|---|---|---|
| `88df4d0` + `6e6f7b8` find logic (media elements/source retrieval) | PORT после адаптации | не ломает наш generic/mass find; lab на synth/colorsuper/pixiv/reddit |
| `53b8217` + `9bd70b2` popup cancel during resolving | PORT вместе с A2 | тест: медленный resolve + уход/сброс не открывает попап |
| `7d84c80` filename memo | PORT вместе с A2 | тест: filename из `res` переживает async/смену фокуса; наш `mdWithExtension` не затронут |
| `4cbf312` album popup while frozen (master) | PORT только после lab-репро | наш `m_over` отличается (generic close, нет cursor hints); нужен отдельный сценарий, иначе отложить; lab-репро не получено — отложено |
| `331d5bc` title attribute | проверить lab | не ломает подавление нативного tooltip; иначе отложить |
| `a2045cd` video controls (#187) | не портить сейчас | баг 12.14; на нашей базе не воспроизведён; проверить, если появится |
| `ba49726`/`667e13f` videojs | отложить | #141 не закрывает, меняет выбор качества; нужен отдельный тест HLS/DASH |
| `a8efa69` middle click | отложить | зависит от upstream toolbar/keys; наш key handling иной |
| `7f32fbb` range wheel | можно взять в low-risk | только Options, отдельный тест UI |

**Не берём из 11.29:**
- `0b4c6ab` (popup CSS/FZ rewrite), `4ec6f63` (toast queue), `fc6151d` (zoom factors), `667e13f` — конфликтуют с нашим overlay/CSS и `LDR*`; в текущем виде не нужны;
- `9651ac8` — сид не заменяем (см. §0);
- `2fd3b61` — build script upstream MV2, не наш;
- `5d50e3a`/`c111ba6`/`cca6f02`/`U-1..U-3` — уже в нашем дереве.

### A4. Defaults / Options / Locales / Docs

- В `defaults.json`: добавляем только реально используемые ключи (`hz.asyncRules`, при необходимости `hz.displayMessages`/`useAnimations` не берём, если не берём UI); **оставляем** `LDRdelay`, `LDRbgOpacity`, `LDRanimate` — наш `content.js` их использует.
- Options: добавляем `hz_asyncRules` (и новые поля только для взятых фич), локали — минимум `en`/`ru`, остальные по возможности из upstream (наш fallback уже работает; проверить `verify-ui-config`).
- Миграции: upstream `previousVersion === "2026.10.31"/"2026.11.29"` не копируем; для нового ключа достаточно `updatePrefs`; если меняем дефолт существующего — пишем отдельную миграцию под наши версии.
- `knowledge.md` — фиксируем факты и отклонённые пункты.

## 3. Слой 2 — `11.29 → 12.14` (фичи, выборочно)

### B1. Keybindings editor/registry (PR #184) — НЕ портируем в этом проходе

**Причина:** 525+607+189 строк новых файлов + переписывание Options/content key handling; конфликт с нашим `keys.downloadAll`, `Ctrl+Q`, текущими полями `keys_*` и mass-download UI; миграция `onInstalled` рассчитана на upstream-версии. Выгода для нашего overlay ниже стоимости и риска.
**Что делаем вместо:** сохраняем `cfg.keys`; если позже понадобятся actions из upstream UI (fullscreen/preview/toolbar), добавляем маленький action-адаптер, а не весь редактор. Решение пересмотреть после стабилизации ядра.

### B2. UI-пакет 12.14 — не блоком, только отдельные фичи при явной необходимости

Не портируем сейчас: `7aa4e5f` (click/mousedown rewrite), `1589344` cursor hints, `e43180f`/`c58d7c3` toolbar icons/expanded, `12d15fa` preview/postview, `36d318c` gallery styles, `59d55d2` fullscreen styles, `97c83a6`/`03723af`/`cf625ab`/`9ed0524`/`e42d326` options styles, `86b20ec` CSS vars/dark theme, `8ee4d82` SieveUI edit-site-rule/fullscreen.
**Причина:** это связный UI-слой, завязанный на keybindings/click rewrite/CSS; порт блоком даст конфликт с нашим overlay и массу регрессий. Открытые PR `#197/#196/#195/#194` — как раз фиксы регрессий этого слоя; если брать UI позже, брать вместе с ними.
**Возможные отдельные фичи позже (после ядра):**
- `a5bdfb0` fullscreen toggle — можно адаптировать под наши `cfg.keys` без редактора;
- `12d15fa` preview/postview — только если нужен визуальный апгрейд;
- `8ee4d82` SieveUI edit-site-rule/fullscreen — отдельная задача, не блокирует ядро.

### B3. Остальное из 12.14

- `9a0d4ee` grants — не нужен (наш GRANTS-1/2 сильнее).
- `58c6ada` reinit tabs после sieve — не нужен (наш `sieveRev`).
- `6b593d7` duplicate registration — уже покрыт ensure.
- `949647d` change defaults on next update — не нужен без toolbar/новых дефолтов.
- `47a0714`/`5fb6e42` — входят в A2.
- `f5d73a1`/`6bbed2c` — уже покрыты нашим `mdWithExtension`/`sanitizeFilename` (проверено в v2026.12.18.1).
- `e88d1ec`, `412c6a4` — уже в v2026.12.18.1.

## 4. Порядок выполнения и гейты

1. **A1** транспорт/iframe/main_world → `md-unit-smoke`, `verify-*`, `md-ff-delta`, lab iframe Chrome+Firefox, lab hover + mass scan.
2. **A2** async rules + filename memo + cancel resolve → корпус 84/84, fallback, lab Twitter/Instagram/e-hentai или synth sync-XHR, mass scan.
3. **A3** find logic и точечные фиксы по таблице; каждый — отдельный коммит с тестом; `4cbf312` только при lab-репро.
4. **A4** defaults/options/locales/docs, полный прогон всех гейтов, релиз ветки (версия по дате, после проверки).
5. **B** — только после приёмки ядра; отдельные подветки/PR, не смешивать с A.

## 5. Открытые вопросы для владельца

1. Подтверждаем ли отказ от keybindings editor и UI-пакета 12.14 в первом проходе (делаем только A1–A4)?
2. Нужен ли `4cbf312` (popup при смене элемента под курсором) в A3 — если lab воспроизведёт наш `m_over`-баг, или откладываем?
3. Нужен ли `7f32fbb` (wheel/step для range в Options) как low-risk polish?
