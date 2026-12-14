import argparse
from pathlib import Path

from mlx_lm import generate, load


DEFAULT_MODEL = "mlx-community/Qwen3-4B-Instruct-2507-4bit"
DEFAULT_INPUT_FILE = Path.home() / "Downloads" / "sermonizer-arabic" / "test1.txt"
OUTPUT_DIR = Path.home() / "Downloads" / "sermonizer-english-local"

GLOSSARY = """\
- صوت ربنا: the voice of the Lord
- ربنا: the Lord
- ملك إسرائيل: the king of Israel
- رئيس الجند: the commander of the army
- الوباء: the plague
- الاستعلاء: pride or arrogance, depending on context
"""


def main():
    parser = argparse.ArgumentParser(description="Translate a local Arabic sermon transcript.")
    parser.add_argument(
        "transcript",
        nargs="?",
        type=Path,
        default=DEFAULT_INPUT_FILE,
        help=f"Arabic transcript .txt file (default: {DEFAULT_INPUT_FILE})",
    )
    parser.add_argument(
        "--model",
        default=DEFAULT_MODEL,
        help=f"MLX model repository or local path (default: {DEFAULT_MODEL}).",
    )
    parser.add_argument("--output", type=Path, help="Save the translation to this file.")
    args = parser.parse_args()
    input_file = args.transcript.expanduser()
    output_file = (
        args.output.expanduser() if args.output else OUTPUT_DIR / input_file.name
    )

    if not input_file.exists():
        raise SystemExit(
            f"Could not find the Arabic transcript: {input_file}\n"
            "Pass the correct transcript path after translate_test.py."
        )

    arabic = input_file.read_text(encoding="utf-8").strip()
    if not arabic:
        raise SystemExit(f"The transcript file is empty: {input_file}")

    print(f"Loading local translator: {args.model}")
    model, tokenizer = load(args.model)
    translation = translate_text(model, tokenizer, arabic)

    output_file.parent.mkdir(parents=True, exist_ok=True)
    output_file.write_text(translation + "\n", encoding="utf-8")
    print(f"\nSaved translation to: {output_file}\n")
    print(translation)


def translate_text(model, tokenizer, arabic, max_tokens=1200):
    messages = [
        {
            "role": "system",
            "content": (
                "Translate Egyptian colloquial and Modern Standard Arabic sermon text "
                "into clear, natural English subtitles. Preserve the speaker's meaning "
                "and church vocabulary. Keep the preacher, quoted speakers, and people "
                "in the story distinct. Preserve who performs each action. Use [unclear] "
                "for garbled phrases you cannot translate confidently. Do not add facts, "
                "explanations, or Bible verses that are not in the Arabic. Keep each "
                "subtitle phrase concise. Return only the English translation."
            ),
        },
        {
            "role": "user",
            "content": (
                f"Use this glossary when the terms occur:\n{GLOSSARY}\n"
                "Translate this Arabic sermon transcript:\n\n"
                f"{arabic}"
            ),
        },
    ]

    prompt = tokenizer.apply_chat_template(
        messages,
        tokenize=False,
        add_generation_prompt=True,
        enable_thinking=False,
    )
    return generate(
        model,
        tokenizer,
        prompt=prompt,
        max_tokens=max_tokens,
        verbose=False,
    ).strip()


if __name__ == "__main__":
    main()
