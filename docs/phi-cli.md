# Visible Phi Browser on macOS

This experimental backend uses the selected HTTPS tab of one visible, ordinary Phi window. It does not create an agent Space or a shadow window. Tested against the command surface of Phi 2.21.0 and Phi CLI 0.5.0 on Apple silicon. Verified visible window binding, main page scrolling and nested scrolling on the Phi CLI help page on macOS. End-to-end voice control is still pending.

## Setup

Install Phi Browser and the CLI, then start OpenDive from the checkout.

```sh
brew install phibrowser/tap/phi-cli
phi --version
npm ci
npm run driver
npm start
```

OpenDive looks for an executable at `/opt/homebrew/bin/phi` and `/usr/local/bin/phi` on startup. For a different installation, set `OPENDIVE_PHI_CLI` to a trusted absolute executable path. An invalid override disables discovery. A valid override preserves opt-in for existing installations without a saved Phi preference.

1. In Phi, review Settings → Developer → Allow agents to operate your Spaces. Respond to Phi permission prompts yourself. Leave one regular window open on a nonsensitive HTTPS page.
2. In OpenDive, select a provider with native tools, then enable **Connect my browser automatically** and **Use visible Phi Browser** in Settings → Workspace. Save. Changing provider resets these permissions.
3. Use Drive with automatic language selection or Russian. Try “Полистай эту ленту, найди два интересных поста и открой их в отдельных вкладках”. Interrupt using OpenDive’s normal Stop control. Short local commands such as “scroll down” may still take the desktop shortcut.

Page controls, prose (including offscreen content) and sampled text go to your selected model alongside the existing desktop observations. Avoid private pages. Other tabs are checked locally for duplicates. No credentials, storage or arbitrary script tools are exposed to the model.

## Operation

In desktop Drive with automatic browser access, `get_browser_state({})` lists up to 30 browser window candidates. A partial or mixed ID pair also returns candidates, without opening a page. On macOS these may include titled windows on other Spaces. The selected provider can receive app names, window titles (up to 120 characters), visibility, PIDs and window IDs. The agent can use `bring_to_front` with the intended PID and window ID, check the fresh screen, then bind the visible window. The selected-tab mode stays restricted to the chosen tab. A connection refusal still ends the attempt.

OpenDive binds the native PID and window number separately from Phi’s Space and window IDs. It checks the selected tab with `userFocus()` and requires both active and attached flags before acting. A mismatch or permission failure stops the binding. Checks and input are separate browser calls, so avoid switching tabs mid-action. Stopping cannot undo input already sent.

Each step runs one fixed `phi script` on stdin. The CLI loads the helpers shipped with the browser. The script uses `enterContext({kind:"user", space, window, create:false})` for the pinned window. This combines checks, input and readback on one connection without keeping a privileged worker alive between requests. A persistent connection could reduce startup time, but would need separate lifecycle, revocation and cancellation handling. The live check reports milliseconds for the initial page and for a wheel gesture including readback. It excludes inference.

- Read with `get_browser_state`. Use a query to narrow the bounded control list or prose. The initial window binding already returns the selected page, its tab ID, control refs and scroll anchors. A successful scroll returns newly sampled anchors for another scroll. Read again for controls after any action, or when the page changes.
- Click an observed @ref or fill an empty field. Replacing existing text requires explicit `replace:true`. Use desktop observation for media and canvas.
- Scroll a returned region by up to 1,200 vertical pixels. The adapter samples wheel targets, waits briefly for lazy loading and checks position and extent. A repeated stalled gesture is skipped. Small panels, frames, virtualized lists or slow loads may require a fresh read and visual inspection.
- Navigate to a public HTTPS URL, go back with `phi_tab`, or open a new visible result tab. Use the returned tab ID. Existing tabs are never closed. Phi’s user-Space `switchTab` can attach without selecting the visible tab, so the backend does not use it to switch existing tabs.

## Verification

```sh
node --test test/phi.test.js test/browser.test.js
node scripts/check-phi.js --live
node scripts/check-phi.js --live --scroll
PHI_TEST_URL=https://phibrowser.com/help/phi-cli/ node scripts/check-phi.js --live --scroll --nested
```

The first command uses simulated windows and the actual generated runner script. The other commands require the local desktop driver and a selected test page. They run without a model and print timings, counts and scroll geometry only. The scroll check sends one downward wheel gesture to the first region with room to scroll and verifies its position with a fresh read. The last command requires the specified test page and selects a nested region. Check visually that the intended area moved. For a voice check, interrupt a Russian feed request during scrolling, confirm input stops, then ask for a different search. Verify the original tab remains open.

## Multi-screen text research

With NanoGPT or Custom Gateway and visible Phi enabled, the model can request `phi_scan` for a text feed. It needs the current binding, tab and scroll-region ref. Each scan reserves three actions from the existing tool budget. It scrolls down by at most three quarters of the region height per gesture, up to three times. Each gesture uses normal browser input, including approval settings, a fresh target check and a journal entry. Speech interruption or cancellation stops further dispatch. During testing, keep Phi in front.

Each move must advance the same region and reveal new sampled text. Changes in a sidebar do not count. The model receives deduplicated excerpts from that scan, the observed page URL, fresh region refs and the usual latest screenshot. The excerpts are untrusted page data. The agent can inspect a result with a fresh read, change strategy or compare findings across sources. Screenshots between gestures are not sent, so a scan can miss images, videos, short-lived posts or unsampled text. For visual searches or stopping at a particular item, use individual scrolls.

Try “Полистай несколько экранов этой ленты, сравни два разных мнения о релизе и дай ссылки на источники”. A search result snippet by itself may be incomplete. Check the cited pages and whether the answer describes gaps. The model decides which tools to call and when it has enough evidence.

## YouTube в OpenDive Dialog

Попробуйте «Посмотри мою недавнюю историю YouTube и найди три похожих ролика, которых в ней нет. Дай ссылки и коротко объясни выбор». Для этого нужны видимый Phi, вход на YouTube и доступная история просмотров. Если история отключена, назовите примеры роликов.

Модель получает инструкцию открывать историю для такого запроса в отдельной видимой вкладке. Заголовки и ссылки, как и остальное наблюдаемое содержимое страницы, передаются выбранному провайдеру. OpenDive не подключается к Memory Graph Phi. Выборка ограничена видимой частью страницы и не доказывает, что пользователь никогда не видел конкретный ролик.

На YouTube один вызов `phi_scan` собирает до десяти карточек из исходного кадра и каждого из трёх следующих экранов. Для каждой прокрутки остаются в силе обычные проверки и прерывания. Ссылки объединяются по ID ролика в пределах вызова. Если новых ID нет, просмотр останавливается. Сравнение истории с поисковой выдачей и выбор рекомендаций выполняет основная модель.

## Продолжение работы на другом рабочем столе macOS

В OpenDive Dialog с NanoGPT или Custom Gateway в режиме Drive начните задачу в видимом окне Phi. Дождитесь чтения вкладки через браузерные инструменты. После этого можно переключиться на другой рабочий стол macOS. Никаких дополнительных настроек, скрытых окон или отдельных профилей для этого не нужно.

OpenDive запоминает PID, номер нативного окна и один рабочий стол macOS. Внутри Phi по-прежнему отдельно проверяются Space браузера, окно, выбранная вкладка и URL. Поддерживается одно обычное окно Phi с однозначным рабочим столом. Перенос окна на другой рабочий стол, закрытие, сворачивание и ручная смена вкладки отличаются от переключения пользователя между рабочими столами. Если исходную цель нельзя подтвердить, выполнение может остановиться.

При подтверждённой работе на другом Space вместо снимка основного дисплея модель получает значок приложения и сведения о закреплённой вкладке. Можно читать страницу, прокручивать, искать и действовать через инструменты Phi. Для визуальной проверки или системных операций агент может запросить вывод исходного окна на передний план. После возврата снова передаются снимки экрана. Обычная проверка разрешений сохраняется. Кнопка остановки и новая речь отменяют ожидания и оставшиеся шаги. Уже отправленное действие может завершиться.

В той же сессии скажите «Покажи, где ты работаешь» или «Переключи меня на тот спейс, где ты работаешь». Приложение запросит активацию точного окна и проверит результат. «Устрой мне экскурсию по результатам» также передаёт модели свежий снимок и до 800 символов предыдущей цели. Это новый запрос, который прерывает выполнявшийся. Экскурсия опирается на текущее состояние, история экрана не записывается.

## YouTube Shorts в нескольких вкладках

В OpenDive Dialog с NanoGPT или Custom Gateway в Drive и подключённым Phi можно говорить свободно или писать текстом. Для работы нужен один обычный сеанс Phi с одним окном. Поддерживаются адреса YouTube вида `/shorts/VIDEO_ID`.

Выбранная модель получает распознанный текст, обычное наблюдение Drive и описание инструмента `phi_shorts`. Модель сама решает, нужен ли инструмент, и выбирает действие и группу вкладок. Отдельного запроса на классификацию фразы нет. При неоднозначной просьбе модель может уточнить, о каких роликах идёт речь. Примеры ниже иллюстрируют возможности инструмента.

- «Притормози те ролики, которые ты только что открыл». Для недавней группы приложение сверяет ID вкладок и видео с последней группой Shorts, открытых агентом через `phi_tab` за последние пять минут. Без подходящей группы операция возвращает сообщение об этом. Вариант со всеми открытыми Shorts предназначен для явного запроса пользователя.
- «Поставь на паузу все открытые Shorts». Приложение локально проверяет до 12 вкладок группами по три. Плеер, который уже был на паузе, не запускается. Если пауза завершает задачу, приложение само сообщает результат без дополнительного запроса к модели.
- «Сравни, что происходит в этих видео». Приложение передаёт модели кадры до трёх вкладок в порядке выдачи Phi. Для воспроизводящегося видео оно берёт до трёх кадров с интервалом примерно 0,8 секунды. Для остановленного — один текущий кадр. Приложение не перематывает ролик и не пытается запустить его. В фоне браузер может приостановить декодирование.
- «Останови их и расскажи, что видно у каждого». Модель может выбрать `pause_and_frames`, чтобы проверить паузу и взять стоп-кадры за один проход. Второй запрос нужен для анализа изображений.

Каждая вкладка обрабатывается отдельным процессом Phi CLI с проверкой исходного окна, ID вкладки, ролика и адреса страницы. Команды не требуют управления системным указателем. Отмена останавливает оставшиеся операции. Уже отправленная пауза сохраняется. Кадры извлекаются в памяти, не пишутся в журнал и при визуальном запросе передаются провайдеру вместе с адресами выбранных Shorts. Текст ответа может остаться в текущем диалоге.
