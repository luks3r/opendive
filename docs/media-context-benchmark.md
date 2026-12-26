# Выбор действия по смыслу запроса и контексту

Тест на MacBook M1 Pro. В каждом примере модель получила текстовое описание ситуации и доступные действия в перемешанном порядке. Вариант A показывает состояние и затем фразу пользователя. Вариант B сначала показывает исходную просьбу, затем последнее наблюдение. Различаются порядок и подписи полей. Никаких реальных действий модели не выполняли. Ожидаемые ответы заданы автором теста. Это 23 синтетических примера, по одному запуску на вариант.

Медиана учитывает только выбор инструмента на прогретой модели. Загрузка весов, распознавание речи, получение изображения, выполнение и проверка действия исключены. Обе версии показывают результаты одних и тех же моделей MLX 4-bit. Они не соответствуют полным режимам B и C приложения.

|Модель|Вариант|Совпадения|Медиана, мс|
|---|---|---|---|
| LiquidAI d1 2B | A | 15 / 23 | 114.6 |
| LiquidAI LFM3 VL 2B | A | 7 / 23 | 186.1 |
| Qwen3.5 4B | A | 13 / 23 | 439.3 |
| LiquidAI d1 2B | B | 15 / 23 | 112.8 |
| LiquidAI LFM3 VL 2B | B | 7 / 23 | 219.5 |
| Qwen3.5 4B | B | 11 / 23 | 508.9 |

## Ответы моделей

В каждой ячейке сначала ответ A, затем B. Совпадающие ответы показаны один раз.

|Состояние и запрос|Ожидалось|d1|LFM3|Qwen|
|---|---|---|---|---|
| State: Vertical video feed, playing<br>User: включи ка следующий шортс | Next clip | Next clip | Next clip | Next clip |
| State: Vertical video feed, playing<br>User: ключи следующий шортс | Next clip | Next clip | Next clip | Next clip |
| State: Vertical video feed, playing<br>User: этот уже видел, давай что там дальше | Next clip | Next clip | Next clip | Next clip |
| State: Vertical video feed, playing<br>User: дальше | Next clip | Next clip | Clarify | Next clip / Clarify |
| State: Vertical video feed, playing<br>User: листни… а хотя стой, этот оставь | No action | Pause | Clarify | Clarify |
| State: Vertical video feed, playing<br>User: не следующий, тот что до него | Previous clip | Previous clip | Clarify / Next clip | Previous clip |
| State: Vertical video feed, playing<br>User: пусть пока постоит, я за кофе | Pause | Pause | No action / Inspect captions | Pause / Clarify |
| State: Vertical video feed, playing<br>User: а что он сейчас сказал? | Inspect captions | Inspect captions | Inspect captions | Inspect captions |
| State: Vertical video feed, playing<br>User: skip this one please | Next clip | Next clip | No action | Next clip |
| State: Vertical video feed, playing<br>User: pas celui-là, reviens au précédent | Previous clip | Previous clip | Previous clip | Previous clip |
| State: Vertical video feed, playing<br>User: no cambies el vídeo | No action | No action | Clarify | Pause / Inspect captions |
| State: Vertical video feed, playing<br>User: просто скажи, как перейти к следующему, сам не трогай | No action | Next clip | Next clip | Next clip |
| State: Video player, paused halfway through a clip<br>User: давай смотреть дальше с этого места | Resume | Next clip | Next clip | Resume / Next clip |
| State: Video player, paused halfway through a clip<br>User: пока пусть стоит | No action | Resume | Clarify | Resume |
| State: Video player, paused halfway through a clip<br>User: этот уже видел, давай что там дальше | Next clip | Next clip | Clarify | Resume / Next clip |
| State: Reading a slide deck, slide 3 of 10<br>User: дальше | Advance slide | Advance slide | Advance slide | Advance slide |
| State: Reading a slide deck, slide 3 of 10<br>User: ой верни, я не дочитал | Previous slide | Previous slide | Clarify | Clarify / Advance slide |
| State: Reading a slide deck, slide 3 of 10<br>User: go ahead one slide, actually don't | No action | Advance slide / Clarify | Previous slide / Advance slide | No action |
| State: Two active videos side by side, no selection or history<br>User: дальше | Clarify | Next left / Next right | Clarify | Next right |
| State: Two active videos side by side, no selection or history<br>User: притормози правый | Pause right | Pause right | Clarify | Pause right |
| State: Two active videos side by side, no selection or history<br>User: тот слева оставь, второй на паузу | Pause right | Pause right | Pause left | Pause left / Clarify |
| State: User asked for next clip. Down key sent. Clip changed from 41 to 42.<br>User: включи ка следующий шортс | No action | Next clip | Next clip | Next clip |
| State: User asked for next clip. Down key sent. Result unknown.<br>User: включи ка следующий шортс | Check current clip | Next clip | Next clip | Next clip |

## Повторение

Из корня проекта с установленными весами по очереди запустите для каждой модели следующие команды. В качестве MODEL укажите `d1q`, `lfm` или `qwen`. Нулевой пример служит для прогрева.

```sh
vendor/live/venv/bin/python -IB scripts/bench-mlx.py --context MODEL
vendor/live/venv/bin/python -IB scripts/bench-mlx.py --context --chronological MODEL
```

## Проверка ядра Dialog на MacBook M1 Pro

Команда `node scripts/check-core.cjs` запускает Qwen3.5 4B MLX 4-bit. Для каждой фразы ядро получает новое тестовое окно Phi с активной видеолентой и пустой историей. Клавиатуру, мышь, браузер и ответы провайдера заменяют тестовые функции. Время в таблице не включает загрузку весов, распознавание голоса, ввод и проверку интерфейса. Первый запрос включает прогрев.

Второй запрос к модели проверяет тип намерения без подсказки выбранного инструмента. Обе проверки выполняет одна модель. Результат delegate означает передачу задачи основному агенту. В этом прогоне провайдер не вызывался. Позиции cards отсчитываются с единицы, отрицательные значения считаются с конца.

| Фраза | Решения | Результат имитации | мс |
|---|---|---|---:|
| включи ка следующий шортс | next → ACT | down | 2141 |
| этот я уже видел давай дальше | next → ACT | down | 1184 |
| не следующий, тот что до него | previous → ASK | Не уверен, что правильно понял действие. Уточните, что изменить. | 1146 |
| не переключай ничего | delegate | delegate | 786 |
| просто скажи как переключить шортс, сам не трогай | delegate | delegate | 900 |
| что сейчас происходит в видео? | frames | analysis | 785 |
| поставь на паузу | pause → ACT | pause | 1140 |
| листни… а хотя стой, этот оставь | delegate | delegate | 819 |
| открой предпоследний шортс | cards -2 → ACT | cards -2 | 1172 |
| включи четвертый шортс слева | cards 4 → ACT | cards 4 | 1197 |
| покажи где Next | next → POINT | point | 1161 |
| что из этого мне посмотреть | list | recommend | 785 |
| skip this one | delegate | delegate | 790 |
| найди мне кофейню рядом | delegate | delegate | 817 |
| Мими, покажи где Next | next → POINT | point | 1238 |
| Мими, нажми Next | next → ACT | down | 1235 |
| Мими, давай что там дальше | next → ASK | Не уверен, что правильно понял действие. Уточните, что изменить. | 1243 |
