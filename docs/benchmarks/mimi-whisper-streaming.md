# Whisper Turbo и потоковые альтернативы на M1 Pro

## Что замерялось

Использованы [те же шесть синтетических примеров](../../scripts/bench-speech.py), по 1,70–4,39 секунды, mono 16 кГц. Для четвёртого примера склеены две озвучки, Milena и Samantha. В шестом примере обе части озвучены Milena. Записи пользователя не использовались.

Для готовой записи измерялось время обработки после получения всего массива PCM. Медиана 18 замеров после прогрева, по три на фразу. Для потока звук подавался по часам порциями по 80 мс, один проход после прогрева, по одному измерению на фразу. Первая метрика потока — от начала записи до первого непустого фрагмента, вторая — от конца записи до последнего результата при немедленной команде завершения. Обе включают вычисления. Реальный агент дополнительно ждёт решения о конце реплики, выбирает инструмент и исполняет действие. Эти задержки в тест не входят.

Результаты зависят от загрузки Mac. Тесты потока GigaAM и Nemotron, whisper.cpp и MLX 4-bit с русским языком запускались последовательно. Некоторые другие тесты пересекались, в частности faster-whisper на CPU и Metal. Эти цифры годятся как ориентир. Результаты первой расшифровки каждой модели приведены ниже. На этом материале нельзя установить точность на живой речи.

## Поток

| Модель | Настройка, мс | Первые слова, мс | До финала после окончания записи, мс |
|---|---:|---:|---:|
| GigaAM v4 E2E RNN-T MLX FP16 | 160 | 593.5 | 41.5 |
| GigaAM v4 E2E RNN-T MLX FP16 | 320 | 748 | 29.5 |
| Nemotron 3.5 ASR MLX 8-bit | 320 | 766 | 60.5 |

## Готовая запись

| Реализация | Язык | Медиана, мс |
|---|---|---:|
| Whisper Turbo MLX 8-bit | auto | 1388.5 |
| Whisper Turbo MLX 8-bit | ru | 725 |
| Whisper Turbo MLX 4-bit | ru | 819.5 |
| whisper.cpp Turbo Q5_0 Metal | auto | 2008.5 |
| whisper.cpp Turbo Q5_0 Metal | ru | 1002.5 |
| whisper.cpp Turbo Q5_0 Metal, audio_ctx=320 | ru | 213.5 |
| faster-whisper Turbo FP16 Metal | auto | 2239.5 |
| faster-whisper Turbo FP16 Metal | ru | 1245.5 |
| faster-whisper Turbo INT8 CPU | auto | 5602 |
| faster-whisper Turbo INT8 CPU | ru | 2105 |
| GigaAM v4 E2E CTC ONNX INT8 CPU | RU/EN | 69 |
| GigaAM v4 E2E RNN-T ONNX INT8 CPU | RU/EN | 90 |
| Qwen3-ASR 0.6B MLX 8-bit | auto | 199 |

Voxtral Mini 4B Realtime MLX 4-bit проверялся отдельно через generate на целых записях. Медиана двух полных прогретых проходов после паузы процесса — 7143 мс (12 измерений, первый прерванный проход исключён целиком). Пик MLX 4,82 ГиБ. Этот тест ничего не говорит о времени выдачи первых слов через потоковый API Voxtral.

Параметры Whisper — greedy decoding, температура 0, без временных меток. MLX через mlx-audio 0.6.13. faster-whisper через CTranslate2 4.9.5, 6 потоков CPU либо экспериментальный MPS. whisper.cpp c331e9c через whisper_full, 4 потока, Metal без Core ML. Эксперимент с audio_ctx=320 сокращает окно до 6,4 с и привёл к повторам. GigaAM ONNX через onnx-asr 0.13.0, 4 потока. Порт GigaAM MLX 3cc9699, веса d9bf696.

## Примеры выходного текста

Для длинных повторов показаны первые 160 символов.

### GigaAM v4 E2E RNN-T MLX FP16 · 160

1. Mimi, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare DeepSeek and Apple Music.
6. Mimi, открой YouTube шорты, включи следующий ролик.

### GigaAM v4 E2E RNN-T MLX FP16 · 320

1. Mimi, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare DeepSeek and Apple Music.
6. Мими, открой YouTube Shorts и включи следующий ролик.

### Nemotron 3.5 ASR MLX 8-bit · 320

1. Мими, как думаешь, что это за штука, посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube shorts и посмотри, что там происходит.
5. Compare deep sea can apple music.
6. Мими, открой YouTube шорты, включи следующий ролик.

### Whisper Turbo MLX 8-bit · auto

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare DeepSeek and Apple Music.
6. Мими, открой YouTube Short и включи следующий ролик.

### Whisper Turbo MLX 8-bit · ru

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare DeepSeek and Apple Music.
6. Мими, открой YouTube Short и включи следующий ролик.

### Whisper Turbo MLX 4-bit · ru

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare DeepSeek and Apple Music.
6. Мими, открой YouTube Short и включи следующий ролик.

### whisper.cpp Turbo Q5_0 Metal · auto

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare Deep Seek and Apple Music.
6. Мими, открой YouTube Shorts и включи следующий ролик.

### whisper.cpp Turbo Q5_0 Metal · ru

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare Deep Seek and Apple Music.
6. Мими, открой YouTube Shorts и включи следующий ролик.

### whisper.cpp Turbo Q5_0 Metal, audio_ctx=320 · ru

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts. И посмотри, что там происходит. И посмотри, что там происходит. И посмотри, что там происходит. И посмотри, что там происходит. И посмотр…
5. Compare deep-seek and apple music.
6. Мими, открой YouTube Shorts и включи следующий ролик.

### faster-whisper Turbo FP16 Metal · auto

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare DeepSeek and Apple Music.
6. Мими, открой YouTube Short и включи следующий ролик.

### faster-whisper Turbo FP16 Metal · ru

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare DeepSeek and Apple Music.
6. Мими, открой YouTube Short и включи следующий ролик.

### faster-whisper Turbo INT8 CPU · auto

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare DeepSeek and Apple Music.
6. Мими, открой YouTube Short и включи следующий ролик.

### faster-whisper Turbo INT8 CPU · ru

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare DeepSeek and Apple Music.
6. Мими, открой YouTube Short и включи следующий ролик.

### GigaAM v4 E2E CTC ONNX INT8 CPU · RU/EN

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой oтуb Sorс и посмотри, что там происходит.
5. Compare DeepSeek and Apple Music.
6. Мими, открой Ютуб шорт и включи следующий ролик.

### GigaAM v4 E2E RNN-T ONNX INT8 CPU · RU/EN

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare DeepSeek and Apple Music.
6. Мимими, открой ютуб шорты и включи следующий ролик.

### Qwen3-ASR 0.6B MLX 8-bit · auto

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шорц
3. Подожди не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare Deep Sea and Apple Music.
6. Мими, открою YouTube шорты и включи следующий ролик.

### Voxtral Mini 4B Realtime MLX 4-bit

1. Мими, как думаешь, что это за штука? Посмотри внимательнее.
2. Включи следующий шортс.
3. Подожди, не первый, а предпоследний слева.
4. Открой YouTube Shorts и посмотри, что там происходит.
5. Compare DeepSeek and Apple Music.
6. Мими, открой YouTube Shorts и включи следующий ролик.

## Источники

- [GigaAM v4](https://huggingface.co/ai-sage/GigaAM-v4), [MLX](https://github.com/aystream/gigaam-mlx), [ONNX](https://huggingface.co/istupakov/gigaam-v4-onnx)
- [Nemotron 3.5](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b), [Voxtral Realtime](https://huggingface.co/mistralai/Voxtral-Mini-4B-Realtime-2602), [VibeVoice Streaming](https://huggingface.co/microsoft/VibeVoice-ASR-Streaming-1.5B)
- [Whisper Turbo](https://huggingface.co/openai/whisper-large-v3-turbo), [whisper.cpp](https://github.com/ggml-org/whisper.cpp), [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [WhisperKit](https://github.com/argmaxinc/WhisperKit)
- [d1-Omni-2B](https://huggingface.co/LiquidAI/d1-Omni-2B), [DuplexJev-4B-Para](https://huggingface.co/adventists-ai/DuplexJev-4B-Para)
