# План: порт upstream v2026.11.14 + issue #18 (баннер/вкладка/экспорт) — 2026-11-28

**Статус 2026-11-28: §3-5 (#18-1/2/3) и §1 (порт 11.14) РЕАЛИЗОВАНЫ, 17/17 гейтов, живые стенды
пройдены (баннер по-секундный на artuntamed, миграция тулбара end-to-end set-old→reload→mapped,
SieveUI `!`+red-feedback, экспорт-чекбокс оба состояния, copy-img/message — код+scriptMessages на
воркере, визуальный чек за владельцем). Один инцидент процесса: `git checkout HEAD -- service.js`
в середине порта стёр незакоммиченные изменения Chrome-дерева (восстановлено из FF-дерева + патчи;
урок — коммитить серию до любых checkout'ов).** Исходный план:
Базлис: наш HEAD `3bbee97` (релиз `v2026.11.05.1`), апстрим-диапазон `v2026.10.31...v2026.11.14`
(19 коммитов, 26 файлов, полный дифф: `.unlazy/up1114-range.diff`). Повод: issue
[#18](https://github.com/Sucotasch/Imagus-Mass-Download-Mod/issues/18) (4 пожелания) + апстрим-волна.

Пометки: **[V]** — проверено по коду/живой диагностикой сегодня; **[DEC]** — решение, принятое
в этом плане; **[P]** — живой стенд.

## 0. Что дала диагностика (факты, не предположения)

1. **Корень #18-1 подтверждён сканом на artuntamed** (профиль cft-md, залогинен, `scan-ab`-стиль
   триггера через popup): баннер в фазе скана обновляется **только на каждые 20 элементов**
   (`itemsScanned % 20 === 0`) — на медленном сайте это минуты с одним текстом. У kuzn123 (224
   элемента) между «Filtering complete. Found 224 items to process.» и первым обновлением прошло
   больше времени, чем он смотрел → «счётчика нет, только 224». Поллер же (1 с) умеет рисовать
   живые счётчики в ОБЕИХ фазах — но стартует только в `mdEnterTail` (конец walk'а).
2. **Скан на artuntamed НЕ фризится** — он медленный: walk 20→60/142 за 34 с, загрузки стримятся
   (completed 0→3), фаза scan→tail корректна, tail-баннер показывает «Downloaded 1 file(s) ·
   2 failed · 1 active · 17 queued · now: …» ровно как задумано. Первый 160-с «фриз» — серверная
   вариативность + %20-каденция, не код. (Повторяющийся `[rule 55] Cannot read properties of null
   (reading 'dateCreated')` — дрейф сита artuntamed, не наша регрессия.)
3. **Экспорт**: наш `prefs()` экспортирует `["hz","keys","tls","grants","grantUrls","da","sieve",
   "sieveUpdateLast","sieveRepository"]`; upstream на 11.14 — `["hz","keys","tls","grants",
   "grantUrls"]` (без сита). «Фильтры» из #18-3 = `sieve` (~900 КБ). Импорт у нас merge-style —
   конфиг без сита импортируется безопасно (сито не трогается); в чистый профиль без
   `sieveRepository` автозагрузка сита всё равно отработает (bundled seed).
4. **Upstream #164 (a62847b)** чинит ТОЛЬКО сторону тоггла: `grantsAdd` хранит `origin + "/"`
   (порт включён), `grantsRemove` матчит и `host + "/"`, и `origin + "/"`. Сам substring-матчер
   ими не чинен (issue остался открыт) — наш GRANTS-1 его закрывает. **Конфликт при порте**:
   `origin` содержит порт, а наш `mdGrantHostRule` якорит по hostname → правило
   `localhost:8080/` с их хранением никогда не сматчится. Решение — §2-GRANTS.

## 1. Порт v2026.11.14 (19 коммитов) — порядок и маппинг

| Коммит | Что | Наши файлы | Сложность |
|---|---|---|---|
| `581ed51`+`0fd9a37`+`99e66f2` | image copy action + popup message box (закрывает наш parked #165) | content.js (engine), styles.css, defaults(+1), локали | средняя |
| `a62847b`+`98c682e` | grants toggle: origin + state fix | service.js ×2 (FF-дельта!) | низкая+конфликт §2 |
| `f8f1cb3` | dragging fix (чинит наш 10.31-порт) | SieveUI.js | низкая |
| `acf18ff`+`bcc0b5e` | sieve search `!`-оператор + regex support | SieveUI.js, ace/mode-regex.js | низкая |
| `b4e5a86`+`2ac2216` | hotkeys handling + fz fix | content.js | средняя |
| `5b58d48` | FZ enabling/scaling animation | content.js, styles.css | низкая |
| `62d6d3c` | hovered video pausing | content.js | низкая |
| `c91dc90` | caption wrap state via hotkey | content.js, defaults(+1) | низкая |
| `ca3b2ee`+`3e6a604` | download domain substitution + custom filenames | service.js/content.js | средняя — сверить с нашим `mdWithExtension`/`sanitizeFilename` (пересечения не ожидаемы, но проверить) |
| `e1020ec` | textareas height | options.css | тривиально |
| `1b40df9` | переводы | 14 локалей ×2 дерева | механически |

Правила: движковые хунки content.js — вне наших маркер-секций (проверять при переносе);
`service.js` — синхронно оба дерева; после порта — `md-ff-delta` (3 файла), `md-marker-check`,
`verify-syntax`; наш `md-unit-smoke` (GRANTS-1 лок) обязан остаться зелёным, кейсы порта
дополняются port-case'ом (§2-GRANTS).

## 2. GRANTS×origin — конкретное решение [DEC]

Порт их `grantsAdd` (хранит `origin + "/"`) и `grantsRemove` (снимает и `host + "/"`, и
`origin + "/"`) **как есть** — точное сравнение строк их не ломает. Адаптация нашего матчера:
`mdGrantHostRule` разбирает `host[:port]/path`:

```js
const head = (slash === -1 ? grant.url : grant.url.slice(0, slash)); // "localhost:8080" | "x.com"
const colon = head.indexOf(":");
grant._host = head.slice(0, colon === -1 ? head.length : colon).toLowerCase();
grant._port = colon === -1 ? "" : head.slice(colon + 1).toLowerCase();
```

Матч: hostname-якорь (как сейчас) **и** `!._port || new URL(url).port === _port`.
Regexp-ветка и `*` без изменений. Лок: +2 кейса (`x.com:8080` матчит только порт 8080;
`x.com` матчит любой порт). `blockedRed/blockedCom`-проверки из живой диагностики остаются
контролем регресса.

## 3. #18-1 — единый писатель баннера [DEC, заземлено §0-1]

**Принцип: баннерную строку пишет ТОЛЬКО сессионный поллер (1 с), с начала скана.**

1. `service-core.js` ×2: `var mdLastWalkStatus = '';` (рядом с `mdScanPhases`);
   `handleUpdateStatus`: `mdLastWalkStatus = String(msg.status || '');` (до `sendToProgressTab`);
   сброс в `mdResetOutcomes()`; compact-payload: `walkStatus: mdLastWalkStatus`.
2. `content-block.js` ×2 (канон + синк маркеров):
   - старт скана (`PVI.downloadAllActive = true`): `PVI.mdPollSessionStatus(true);` — поллер
     владеет строкой с первого кадра (фаза `scan` наступает сразу: `handleDownloadAll` ставит
     initiator до сообщения в контент);
   - walk-блок `% 20`: **убрать** `_updateDownloadAllStatus(...)` и seq-механику, оставить
     `Port.send({cmd:'updateStatus', ...})` — теперь это источник `walkStatus` для поллера;
   - «Filtering complete…» (:1629-регион): **убрать** banner-write (walk тут же стартует и шлёт
     `updateStatus` с «Scanning 0/224…» при `itemsScanned===0`);
   - `mdEnterTail`: убрать `_updateDownloadAllStatus(scanDoneText)` (аудио-стоп и старт поллера
     остаются); финальная строка — как сейчас, терминальная ветка поллера не меняется;
   - стиль: спанам счётчиков `fontSize='18px'; fontWeight='700'` (цвета уже есть: done —
     `#a5d6a7`, fail — `#ef9a9a` — ровно «зелёный/цветной» из #18).
3. Последствия: один писатель → нет гонок; «Filtering complete…» исчезает из UI (п.1 #18);
   live-счётчик на странице с первой секунды (п.1 #18); walk-позиция обновляется раз в 20
   элементов (приемлемо: позиции меняются медленно именно на медленных сайтах); фаза `tail`
   рендерится как сейчас; терминал не меняется.

## 4. #18-2 — вкладка: убрать muted-тайл, пояснение в Details [DEC]

- `download-progress.html` ×2: убрать тайл `stats-filteredout` из primary; `<p id="listNote">` и
  `<p id="pendingNote">` перенести ВНУТРЬ `<details id="stats-details">`; фазовую строку
  `#mdPhaseLine` **сохранить** (это и есть live «D of N» из #18-1).
- `download-progress.js` ×2: убрать запись `statsFilteredOutEl` (элемент исчез); данные остаются
  в Save Log и Details (Prefiltered/Skipped).
- Последствия: primary = Downloaded / In progress / Failed — ровно прос.getServerенное; nothing
  else changes (js-refs на listNote/pendingNote валидны после переноса).

## 5. #18-3 — чекбокс «Include sieve» в экспорте [DEC]

- `options.html`: в `menu_dropdown` перед `prefs-export` строка
  `<label class="menu_check"><input type="checkbox" id="prefs_export_sieve"><span
  data-lng="PREF_EXPORT_SIEVE"></span></label>`; ключ локали `PREF_EXPORT_SIEVE` — en+ru
  («Include sieve rules» / «Включить правила сита»), остальные 11 — en-fallback (Chrome), добить
  при порт-мерже локалей 11.14.
- `options.js`: `case "prefs-export"` читает чекбокс и зовёт `prefs(0, 0, e, withSieve)`;
  `prefs()`: 4-й параметр; базовый набор `["hz","keys","tls","grants","grantUrls","da"]`,
  при `includeSieve` добавляются `"sieve","sieveUpdateLast","sieveRepository"`.
- Последствия: дефолтный экспорт = upstream-совместимый маленький бэкап (пожелание #18-3);
  чекбокс = полный бэкап с `_`-правилами; импорт merge-style безопасен в обе стороны; в чистом
  профиле без `sieveRepository` сито поднимется из bundled seed.
- Деревья: options.html/js — общие, байт-равны.

## 6. Порядок реализации и гейты

1. **#18-1** (banner unification) → гейты ×17 → живой стенд artuntamed (таймлайн баннера: счётчики
   меняются каждую секунду с начала скана) → коммит.
2. **#18-2** (tab cleanup) → гейты → скриншот вкладки → коммит.
3. **#18-3** (export checkbox) → гейты → стенд: экспорт без чекбокса (нет `sieve` в JSON) и с
   чекбоксом (`sieve` + `_CivitAI-*` внутри) → коммит.
4. **Порт v2026.11.14** (после 1–3: онTouchает те же деревья, но другие регионы; идти отдельной
   серией коммитов: движок+copy/message → grants×origin → SieveUI → локали) → гейты + GRANTS-лок
   с port-кейсами → стенды (options/SieveUI, copy action на странице, toggle на site с портом).
5. Релиз `2026.11.28.1` (или по счёту владельца) после живой проверки владельцем; ответ в #18 и
   дополнение в апстрим-#164.

**Не делать**: не трогать `maxConcurrentDownloads`/`data/sieve.json`; не убирать фазовую строку
вкладки; не убирать sieve из импорта; не «чинить» rule 55 artuntamed (чужое сито — их дрейф).
