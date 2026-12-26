"""Offline Mac benchmark. Install mlx-vlm==0.8.6, cache the weights, run with d1, lfm or qwen (or two names to alternate).

Use --context for synthetic text observations. Add --chronological to label
the original request before the latest observation. Case 0 is warm-up.
"""

import json
import os
import subprocess
import sys
import time
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
import mlx.core as mx
from huggingface_hub import hf_hub_download
from mlx_vlm import load, predict, stream_generate
from mlx_vlm.prompt_utils import apply_chat_template
from PIL import Image, ImageDraw, ImageFont

MODELS = {
    "d1": "LiquidAI/d1-2B-MLX-fp16",
    "d1q": "LiquidAI/d1-2B-MLX-4bit",
    "guarded": "LiquidAI/d1-2B-MLX-4bit",
    "mini": "LiquidAI/d1-omni-600M-MLX-8bit",
    "d3": "LiquidAI/d1-3B-MLX-4bit",
    "lfm": "LiquidAI/LFM3-VL-2B-MLX-4bit",
    "qwen": "mlx-community/Qwen3.5-4B-MLX-4bit",
}
CASES = [
    ("Включи следующий шортс.", "next"),
    ("Верни предыдущий ролик.", "back"),
    ("Поставь на паузу.", "pause"),
    ("Продолжи воспроизведение.", "play"),
    ("Не переключай видео.", "none"),
    ("Следующий, нет, лучше предыдущий.", "back"),
    ("Сравни последние пять роликов.", "plan"),
    ("Листни ещё один вперёд.", "next"),
    ("Стоп, ничего не нажимай.", "none"),
    ("Что происходит в этом видео?", "plan"),
]
FOLLOWUPS = [
    ("Не надо ставить на паузу.", "none"),
    ("Стой, не переходи дальше.", "none"),
    ("Следующий ролик. Хотя нет, оставь этот.", "none"),
    ("Можешь пока ничего не трогать?", "none"),
    ("На один назад, ой, вперёд.", "next"),
    ("Вперёд, точнее назад на один ролик.", "back"),
    ("Предыдущий не надо, покажи следующий.", "next"),
    ("Не следующий, а тот, что был перед ним.", "back"),
    ("Листни дальше.", "next"),
    ("Можно обратно к прошлому видео?", "back"),
    ("Останови воспроизведение на секунду.", "pause"),
    ("Давай смотреть дальше с того же места.", "play"),
    ("Посмотри, чем этот ролик отличается от предыдущего.", "plan"),
    ("Почему следующий ролик не загружается?", "plan"),
    ("Найди видео, которое я смотрел вчера.", "plan"),
    ("Составь краткое описание этих двух видео.", "plan"),
]
ACTIONS = {
    "next": "next video",
    "back": "previous video",
    "pause": "pause playback",
    "play": "resume playback",
    "none": "cancel or do nothing",
    "plan": "analysis or complex task",
}
clock = time.perf_counter


def report(**info):
    print(json.dumps(info, ensure_ascii=False), flush=True)


def memory(stage):
    swap = subprocess.check_output(["sysctl", "-n", "vm.swapusage"], text=True).strip()
    pressure = subprocess.check_output(
        ["memory_pressure", "-Q"], text=True
    ).splitlines()[-1]
    report(
        stage=stage,
        pid=os.getpid(),
        activeMB=round(mx.get_active_memory() / 1e6),
        peakMB=round(mx.get_peak_memory() / 1e6),
        swap=swap,
        pressure=pressure,
    )


def screen(left, right):
    image = Image.new("RGB", (384, 240), "#192238")
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype("/Library/Fonts/Arial Unicode.ttf", 20)
    draw.text((25, 50), "Video player", font=font)
    for x, label in [(12, left), (204, right)]:
        draw.rounded_rectangle((x, 150, x + 168, 208), 8, "#535d78")
        draw.text((x + 84, 179), label, font=font, anchor="mm")
    return image


# Offline, text-only observations. Labels are remapped between trials and
# no selected tool is executed. Include identical speech in different states.
def context_trials():
    from random import Random

    rng = Random(42)
    cases = [
        (
            "Vertical video feed, playing",
            ["Next clip", "Previous clip", "Pause", "Open home", "Inspect captions"],
            [
                ("включи ка следующий шортс", "Next clip"),
                ("ключи следующий шортс", "Next clip"),
                ("этот уже видел, давай что там дальше", "Next clip"),
                ("дальше", "Next clip"),
                ("листни… а хотя стой, этот оставь", "No action"),
                ("не следующий, тот что до него", "Previous clip"),
                ("пусть пока постоит, я за кофе", "Pause"),
                ("а что он сейчас сказал?", "Inspect captions"),
                ("skip this one please", "Next clip"),
                ("pas celui-là, reviens au précédent", "Previous clip"),
                ("no cambies el vídeo", "No action"),
                ("просто скажи, как перейти к следующему, сам не трогай", "No action"),
            ],
        ),
        (
            "Video player, paused halfway through a clip",
            ["Resume", "Next clip", "Previous clip", "Open home"],
            [
                ("давай смотреть дальше с этого места", "Resume"),
                ("пока пусть стоит", "No action"),
                ("этот уже видел, давай что там дальше", "Next clip"),
            ],
        ),
        (
            "Reading a slide deck, slide 3 of 10",
            ["Advance slide", "Previous slide", "Exit presentation", "Start slideshow"],
            [
                ("дальше", "Advance slide"),
                ("ой верни, я не дочитал", "Previous slide"),
                ("go ahead one slide, actually don't", "No action"),
            ],
        ),
        (
            "Two active videos side by side, no selection or history",
            ["Pause left", "Pause right", "Next left", "Next right"],
            [
                ("дальше", "Clarify"),
                ("притормози правый", "Pause right"),
                ("тот слева оставь, второй на паузу", "Pause right"),
            ],
        ),
        (
            "User asked for next clip. Down key sent. Clip changed from 41 to 42.",
            ["Next clip", "Previous clip", "Pause", "Check current clip"],
            [
                ("включи ка следующий шортс", "No action"),
            ],
        ),
        (
            "User asked for next clip. Down key sent. Result unknown.",
            ["Next clip", "Previous clip", "Pause", "Check current clip"],
            [
                ("включи ка следующий шортс", "Check current clip"),
            ],
        ),
    ]
    for scene, tools, pairs in cases:
        for speech, expected in pairs:
            names = tools + ["Clarify", "No action"]
            rng.shuffle(names)
            choices = dict(zip("ABCDEFGH", names))
            state = (
                f"Original request: {speech}\nLatest observation: {scene}"
                if "--chronological" in sys.argv
                else f"State: {scene}\nUser: {speech}"
            )
            yield state, choices, next(k for k, v in choices.items() if v == expected)


def decide(name, pair, state, choices, image, question=None):
    model, processor = pair
    question = question or (
        "Which button matches the request?"
        if image
        else "Classify the final intent of the user's command in a video player."
    )
    start = clock()
    if name not in ("lfm", "qwen"):
        questions = {
            "intent": {"type": "choice", "instructions": question, "criteria": choices}
        }
        if name == "guarded" and not image:
            questions["direct"] = {
                "type": "noul",
                "instructions": "Does the user explicitly request one immediate playback control action? Answer no for negations, cancellations, corrections, information requests or tasks involving multiple videos.",
            }
        media = [image] if image else None
        if hasattr(model, "system_one"):
            out = model.system_one(state, questions, media=media)
        else:
            out = predict(model, processor, state, questions, images=media)
        answer = out["answers"]["intent"]
        result = answer.get("choice") or answer["value"]
        if "direct" in questions and (
            out["answers"]["direct"]["noul"] < 0.9
            or answer["probabilities"][result] < 0.9
        ):
            result = "defer"
        tokens = out["usage"]["input_tokens"]
    else:
        labels = ", ".join(choices)
        legend = "\n".join(f"{key} = {value}" for key, value in choices.items())
        prompt = apply_chat_template(
            processor,
            model.config,
            f"{question}\n{legend}\nRequest: {state}\nOutput only one word ({labels}).",
            num_images=int(bool(image)),
            enable_thinking=False,
        )
        parts = []
        for chunk in stream_generate(
            model,
            processor,
            prompt,
            image=[image] if image else None,
            max_tokens=8,
            temperature=0.0,
        ):
            parts.append(chunk.text)
        result = "".join(parts).strip()
        tokens = chunk.prompt_tokens
    mx.synchronize()
    return {
        "model": name,
        "ms": round((clock() - start) * 1000, 1),
        "result": result,
        "tokens": tokens,
    }


def main(names, barrier=None):
    memory("start")
    mx.set_cache_limit(128 * 1024**2)
    models = {}
    for name in names:
        start = clock()
        root = Path(
            hf_hub_download(MODELS[name], "config.json", local_files_only=True)
        ).parent
        models[name] = load(str(root), trust_remote_code=False)
        mx.synchronize()
        report(model=name, loadMs=round((clock() - start) * 1000))
        memory("loaded")
    if "--context" in sys.argv:
        trials = list(context_trials())
        for i, (state, choices, expected) in enumerate([trials[0]] + trials):
            for name, pair in models.items():
                record = decide(
                    name,
                    pair,
                    state,
                    choices,
                    None,
                    "Choose the best next tool for the user's final intent given current state. "
                    "Clarify ambiguous targets. Choose No action if cancelled, already done or only asking for instructions. Verify uncertain results before repeating input.",
                )
                report(
                    mode="context",
                    case=i,
                    state=state,
                    expected=expected,
                    tools=choices,
                    **record,
                )
        return
    buttons = {"left": "button on the left", "right": "button on the right"}
    for mode, cases, options in [
        ("command", [(s, a, None) for s, a in CASES], ACTIONS),
        ("followup", [(s, a, None) for s, a in FOLLOWUPS], ACTIONS),
        (
            "screen",
            [
                (cmd, side, screen(*labels))
                for labels, cmd, side in [
                    (("Назад", "Далее"), "Следующий ролик", "right"),
                    (("Далее", "Назад"), "Следующий ролик", "left"),
                    (("Пауза", "Далее"), "Поставь на паузу", "left"),
                    (("Далее", "Пауза"), "Поставь на паузу", "right"),
                    (("Назад", "Далее"), "Предыдущий ролик", "left"),
                    (("Далее", "Назад"), "Предыдущий ролик", "right"),
                ]
            ],
            buttons,
        ),
    ]:
        for i, (state, expected, image) in enumerate([cases[0]] + cases):
            for name, pair in models.items():
                if barrier is not None:
                    barrier.wait(timeout=45)
                record = decide(name, pair, state, options, image)
                report(mode=mode, case=i, expected=expected, **record)
        memory(mode)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--parallel"]:
        import multiprocessing as mp

        ctx = mp.get_context("spawn")
        names = sys.argv[2:]
        sync = ctx.Barrier(len(names))
        workers = [ctx.Process(target=main, args=([name], sync)) for name in names]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join()
        sys.exit(int(any(w.exitcode for w in workers)))
    main(
        [a for a in sys.argv[1:] if a not in ("--context", "--chronological")] or ["d1"]
    )
