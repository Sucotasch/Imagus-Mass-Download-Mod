# План: режимы разворачивания альбомов + отдельная фаза (2026-11-29)

**Статус: реализовано 2026-11-29** (G36–G42 met). Код: pref + radio/select + live sync, same-path
`current`, отдельная фаза альбомов, диагностика; live-стенды и UI-синк проверены. Предусловие
закоммичено: walk-retry 200 мс (`310095c`).

## 1. Цель и не-цели

**Цель.** Пользователь явно выбирает, что делать с альбомами при массовом скане:
- **Visible only** — только элементы страницы (быстро);
- **Current gallery** (дефолт) — разворачивать альбом только текущей галереи (тот же путь
  `/g/<gid>/<hash>/`, `?p=` игнорируется), чужие галереи со страницы не трогать;
- **All albums on this page** — разворачивать все альбомы страницы (фронт/листинги/Pagetual;
  медленно, это осознанный выбор).

**Не-цели.** Глобальные капы на скан; изменение ховер-альбома и Gallery Save (они всегда полные);
изменение поведения rule34 (альбомов нет).

## 2. Настройка и UI

**Pref:** `da.albumMode` (`"visible" | "current" | "all"`), дефолт `"current"` в
`data/defaults.json` (оба дерева).

**Options (полные объяснения):** radio-карточки в секции mass-download:
- `PREF_ALBUM_MODE` — «Album expansion»
- `PREF_ALBUM_MODE_VISIBLE` + hint: «Scans only the elements on this page. Fastest; albums and their
  other pages are not expanded. Example: a gallery page → only its visible thumbnails.»
- `PREF_ALBUM_MODE_CURRENT` + hint: «Expands the album of the gallery you are viewing, all its pages.
  Links to other galleries (front page, listings) are ignored. Recommended.»
- `PREF_ALBUM_MODE_ALL` + hint: «Expands every album on the page, including other galleries and
  Pagetual-loaded pages. Can queue thousands of images; you can stop the scan anytime.»
- Отдельная строка: «Hover albums and Gallery Save always show/select the full album; this setting
  affects the mass scan only.»

**Popup (быстрое переключение):** под `#downloadAllBtn` — нативный `<select id="albumMode">` с тремя
пунктами и строка-пояснение выбранного режима; ссылка «More…» на секцию options. Выбор сразу
сохраняется (`savePrefs`), пояснение меняется.

**Синхронизация.** Один pref на оба места:
- `savePrefs({da:{albumMode}})` → SW `updatePrefs` → broadcast `{cmd:'prefsChanged', da:{albumMode}}`
  в вкладки (контент обновляет `cfg.da.albumMode`; текущий скан использует снимок, см. §3);
- options-страница слушает `chrome.storage.onChanged` и обновляет радио, если pref изменили из popup;
- при открытии options значения читаются из storage (как сейчас).

**Локали:** en/ru полностью, остальные — en-fallback (как остальные новые ключи). Ключи: 4 UI +
3 hint + `DA_ALBUM_MODE_HOVER_NOTE`.

**Предупреждение:** «All albums» помечается как медленный режим; строка-предупреждение в options и
в popup-пояснении. Без модального confirm — остановка уже есть.

## 3. Логика скана

**Снимок режима:** в `downloadAll` `PVI.mdAlbumMode = cfg.da.albumMode` (на весь скан). Смена
режима во время скана применяется к следующему скану; popup показывает «applies to the next scan»,
если скан активен (по `getDownloadStatus`).

**Чистая функция** (HELPERS, исполняется в smoke):
```
_mdAlbumModeAllows(mode, albumUrl, pageUrl) -> boolean
```
- `visible` → false
- `all` → true
- `current` → same page path: сравнить `origin + pathname` (без query/hash); для e-hentai это
  `/g/<gid>/<hash>/` у альбома и страницы; фронт `/` → false, листинг → false.
- Некорректный/пустой url → false (fail closed).

**Точка применения:** альбомная ветка `onResolved` (`albumList`): если режим не разрешает —
пропустить элементы альбома и не увеличивать total; статус walk не меняется. Если разрешает —
элементы идут в **альбомную очередь** (см. §4), а не прямо в `downloadAllQueue`.

**Ховер/Save:** не проходят через эту функцию (полные).

## 4. Отдельная фаза альбомов

- `PVI.mdAlbumQueue` (массив) + `PVI.mdAlbumTotal/Added`.
- В альбомной ветке: разрешённые элементы → `mdAlbumQueue` (с дедупом `mdAlbumQueued` и
  `_mdAlbumItemNeedsResolve`), `mdAlbumTotal++`; НЕ в `downloadAllQueue`.
- Когда видимый `downloadAllQueue` опустел:
  - если `mdAlbumQueue` не пуст — статус `Expanding albums ${done}/${total}…` (через `updateStatus` →
    поллер), перенос по одному в `downloadAllQueue`, `processNextInQueue`; `downloadAllActive`
    остаётся true, вкладка «не safe to close» (фаза `scan` в воркере, существующий hint);
  - после опустошения — существующие финальные пути (groups/no-groups), `contentScanDone`.
- Диагностика: `tWalkMs` остаётся временем видимого walk; новое `tAlbumMs` + `albumItems` в
  `mdScanDiagnostics` (числа; блок в Saved Log).
- Баннер: «Scan complete. Visible items queued. Expanding albums N/M…» — долгая часть названа явно.
- Остановка скана очищает обе очереди (существующий stop).

## 5. Файлы

| файл | изменение |
|---|---|
| `data/defaults.json` ×2 | `da.albumMode: "current"` |
| `options/options.html` ×2 | radio-карточки + hints + note |
| `options/options.js` ×2 | загрузка/сохранение radio, storage-listener |
| `options/popup.html` ×2 | select + hint + More… |
| `options/popup.js` ×2 | load/save prefs, hint, «next scan» |
| `_locales/{en,ru}/messages.json` ×2 | 8 ключей |
| `content/content.js` + `mass-download/content-block.js` ×2 | pure function, снапшот режима, альбомная очередь/фаза |
| `tools/md-unit-smoke.mjs` | исполняемые кейсы pure function, UI/defaults parity, фаза |
| `scripts/verify-ui-config.mjs` | наличие контролов/дефолта |

## 6. Гейты (unlazy ledger; G36+)

- **G36:** `da.albumMode` есть в defaults (оба дерева, значение `current`), options-радио и
  popup-select имеют те же три значения; `verify-ui-config` + smoke.
- **G37:** `_mdAlbumModeAllows` исполняется: visible=false; current=true для `/g/1/x/?p=3` при
  странице `/g/1/x/`, false для `/g/2/y/` и `/`; all=true; пустой url=false. Red-first: функции нет
  до правки.
- **G38:** Живой стенд e-hentai галерея: `Visible only` → найденные элементы только видимые
  (нет album-страниц в total); `Current gallery` → весь альбом; `All albums` → то же на детальной
  странице (отличие проверяется на фронте).
- **G39:** Живой стенд e-hentai фронт: `Current gallery` → знаменатель walk не растёт от альбомов
  чужих галерей (нет `[Imagus album]`-разворотов в очередь); `All albums` → растёт (и это
  ожидаемо). Снимок: total до/после 10 с.
- **G40:** Отдельная фаза: при альбоме >видимых в баннере появляется `Expanding albums N/M…`,
  `_mdTabSafeToClose` в этой фазе false, после — обычный финал; скан можно остановить.
- **G41:** Popup-select и options-радио синхронны: выбор в popup → `da.albumMode` в storage → при
  открытых options радио обновилось (storage-listener), и наоборот; контент получает
  `prefsChanged` (текущий скан использует снапшот).
- **G42:** rule34 не затронут: свежий скан 41–43 файла, 0–1 failed, 0 death (как в текущем
  retry-этапе); режим альбомов на него не влияет.

## 7. Риски/края

- **Same-path** для `current`: e-hentai/типовые галереи — путь; сайты с id в query (front-controller)
  могут не распознаться как «своя галерея» → альбом не развернётся (fail closed). Это безопаснее
  ложного разворота; в hint — «current gallery» и пример.
- **Pagetual**: подгруженные страницы листинга в `all` дают много альбомов — ожидаемо; статус
  «Expanding albums» и остановка.
- **Огромный альбом** (1000+): разворачивается (выбор пользователя), идёт фазой; без капа.
- **Смена режима во время скана**: снапшот; следующий скан.
- **Локали**: 8 ключей en/ru; остальные — en-fallback, добить при следующем порте.
- **Ховер/Save не затронуты** — явная строка в UI, иначе будет жалоба.

## 8. Порядок исполнения

0. Коммит проверенного walk-retry (200 мс) + доки/локи (отдельно).
1. `da.albumMode` + pure function + снапшот + unit-гейты G36/G37.
2. Options radio + popup select + locales + storage-listener + G41 (UI).
3. Альбомная очередь/фаза + G38–G40 (live).
4. Полный прогон 17 гейтов + `md-marker-check`/`md-ff-delta` + live rule34/e-hentai.
5. Доки: `knowledge.md`, этот план (статус), `Docs/PLAN.md`, ledger G36–G42.

## 9. Находки при реализации (2026-11-29)

* **`chrome.storage.local` хранит prefs как JSON-СТРОКИ**, а не объекты: SW-шный `cfg.set`
  делает `JSON.stringify` каждого ключа. Первый UI-тест показал `stored=null` и «радио не
  обновилось», хотя pref сохранялся. Теперь popup и storage-listener options делают `JSON.parse`;
  любой новый прямой читатель storage обязан делать то же (SW `cfg.get` уже парсит).
* **Generic-загрузчик options не умел radio**: `load()` ставил `fld.value`, а не `fld.checked`.
  Добавлена ветка load/save для radio (иначе выбранный режим не отображался бы и сохранялся бы
  последним из трёх). Лок в smoke.
* **`mdAlbumDone` оказался мёртвым** (счётчик считался по `mdAlbumTotal - queue.length`) — удалён,
  чтобы не плодить несогласованные счётчики.
* **Popup не объяснял смену режима во время скана.** Добавлена строка «Applies to the next scan
  while one is running» (`DA_ALBUM_MODE_NEXT_SCAN`), проверяется через `getDownloadStatus`.
* **Фаза альбомов не успевает за 26 с** на 33 страницах с retry — это ожидаемо (каждая страница
  ~0.3 с + повтор); 50-секундный прогон завершился «Analysis complete. Found 54 total items».
  Отдельного бага нет, но таймаут тестов должен учитывать фазу.
* **Кап/лимит не добавляли** (по решению): `All albums` на фронте/листинге — осознанно медленный,
  с фазой и остановкой.
