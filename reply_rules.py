#!/usr/bin/env python3
"""One list, two hooks.

`reply-rules.sh` (UserPromptSubmit) prints these terms into context BEFORE a
reply is drafted. `reply-rules-check.py` (Stop) checks the finished reply
against the same terms. Sharing the data means the pre-turn contract and the
post-turn check can never drift, so a term that blocks was always visible.

CLI: lint a draft before it reaches the screen.

    python3 ~/.omp/agent/reply_rules.py draft.md
    cat draft.md | python3 ~/.omp/agent/reply_rules.py
    python3 ~/.omp/agent/reply_rules.py --grade 8 --strictness strict draft.md

Exit 0 and prints OK when the draft passes (warn lines may follow). Exit 1 and
prints each block otherwise. `--list` prints the contract for `reply-rules.sh`.

Two tiers:

- BLOCK: fixed strings and regexes with near-zero false positives. Banned
  terms, sentence caps, the Flesch-Kincaid grade, dashes, HTML and tool tags,
  a preamble opener, a bare filename.
- WARN: checks a script gets wrong often enough that a person (or the judge)
  decides. Finance vocabulary, an "and" bullet, passive voice, a "There is"
  opener, an anonymous artifact, a long reply.
"""
import os
import re
import sys

# The RULES.md banned table, minus `key` and `right`: both fire on honest
# technical uses (API key, memo key, right-click, the right column) more
# often than on editorializing.
BANNED = [
    # editorializing adjectives
    "interesting", "important", "critical", "essential", "obvious",
    "seamless", "crucial", "vital", "robust", "natural", "useful", "simple",
    # hedges
    "roughly", "basically", "fundamentally", "in essence", "arguably",
    "somewhat", "fairly",
    # filler intensifiers
    "very", "really", "quite", "rather", "just", "actually", "simply", "truly",
    # limiting / negative framing (rule 11)
    "only", "can't", "cannot",
    # weak verbs
    "need", "needs",
    # future-tense facts (rule 5)
    "will be", "is going to",
    # cliches
    "load-bearing", "north star", "chokepoint", "guardrail",
    "low-hanging fruit", "moving the needle", "at the end of the day",
    # recap openers
    "bottom line", "in summary", "to wrap up", "all in all", "that said",
    "tl;dr",
    # throat-clearing
    "it should be noted", "it is worth mentioning", "needless to say",
    "of course",
    # long words when short ones fit
    "utilize", "subsequent", "demonstrate", "sufficient", "terminate",
    "prior to", "in order to",
]

# Known-good phrases stripped before the scan so they never false-trigger.
ALLOWLIST = [
    "right-click", "right now", "right away", "api key", "answer key",
    "keychain", "keyboard", "hotkey", "memo key", "just now",
]

# VOCAB.md: the finance term on the left never reaches a reader; the plain
# words on the right do. Warn tier: a capitalized match is a proper noun (the
# Transactions page) and is skipped.
VOCAB = {
    "transaction": "charge",
    "transactions": "charges",
    "outflow": "money out",
    "inflow": "money in",
    "recurring transaction": "regular bill",
    "categorization": "auto-label",
    "reconcile": "match",
    "dedupe": "match",
    "uncategorized": "not categorized",
    "cost basis": "what you paid",
    "market value": "what it is worth today",
    "unrealized gain": "profit on paper",
    "robo-advisor": "advisor",
    "chatbot": "advisor",
    "copilot": "advisor",
    "leverage": "use",
    "facilitate": "help",
    "consolidate": "combine",
    "regarding": "about",
    "transmit": "send",
}

# Positive framing (feedback memory, 2026-09-02): deliverable prose reframes
# these in positive wording ("X, rather than Y"). A reply uses them honestly
# in technical statements, so they warn here instead of blocking. Three lint
# passes once missed them in a deliverable because no checker named them.
NEGATIVE = ["not", "no", "but", "however"]
FILLER_SO = re.compile(r"(?:^|[.!?]\s+)So\b")

# Rule 12: an artifact named by role instead of by filename.
ANONYMOUS = [
    "the first script", "the second script", "the repair script",
    "the check script", "the tool", "the helper script",
]

PREAMBLE = re.compile(
    r"^(sure|great|okay|ok|certainly|absolutely|let me|i'll|i will|here's|"
    r"here is|good question)\b",
    re.I,
)
HTML_TAG = re.compile(r"</?(details|summary|br)\b", re.I)
TOOL_TAG = re.compile(r"<(AskUserQuestion|function_calls|invoke|antml:[a-z_]+)\b")
DASH = re.compile(r"[—–]")
# A filename with no backticks around it. `prose_only` already blanked every
# inline-code span, so any filename left standing is bare.
BARE_FILENAME = re.compile(
    r"(?<![\w./-])[\w-]+\.(md|py|rs|sh|json|toml|yml|yaml)\b(?![\w/])"
)
BULLET = re.compile(r"^\s*([-*]|\d+\.)\s")
BULLET_JOIN = re.compile(r"(\band\b|;|\s-\s)")
PASSIVE = re.compile(r"\b(is|are|was|were|be|been|being)\s+(\w+ed|\w+en)\b", re.I)
THERE_OPENER = re.compile(r"^\s*there (is|are|was|were)\b", re.I | re.M)

MAX_AVG_WORDS = 20   # RULES.md: sentences AVERAGE under 20 words
MAX_ONE_WORDS = 30   # any single sentence over this blocks outright
MAX_GRADE = 5.0      # Flesch-Kincaid grade ceiling for every reply
MAX_PROSE_LINES = 20  # global CLAUDE.md: under 20 lines unless asked for detail
BOX_CHARS = "─│┌┐└┘├┤┬┴┼╭╮╯╰═║╔╗╚╝▸▪◦●○━┃"
TABLE_RULE_CELL = re.compile(r"^[\s:-]*$")


def table_row_text(line):
    """A table row as prose: each cell its own sentence. "" for the rule row
    under the header, which holds marks alone."""
    cells = [cell.strip() for cell in line.strip("|").split("|")]
    if all(TABLE_RULE_CELL.match(cell) for cell in cells):
        return ""
    return " ".join(cell if cell[-1:] in ".!?:" else cell + "." for cell in cells if cell)


def prose_only(text):
    """Prose the rules govern: code fences, inline code, and ascii diagrams
    carry their own conventions and are dropped before the scan. A table's
    words count: a reply once put a third of its words in tables, and no
    check read them."""
    text = re.sub(r"```.*?```", " ", text, flags=re.DOTALL)
    text = re.sub(r"`[^`]*`", " ", text)
    kept = []
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith("|"):
            line = table_row_text(line)
        if not line:
            continue
        if any(c in line for c in BOX_CHARS):
            continue
        kept.append(line)
    return "\n".join(kept)


def has_term(term, text):
    """Whole-word, case-sensitive match of a fixed phrase."""
    return re.search(r"\b" + re.escape(term) + r"\b", text) is not None


def find_banned(prose):
    low = prose.lower()
    for phrase in ALLOWLIST:
        low = low.replace(phrase, " ")
    return [term for term in BANNED if has_term(term, low)]


def find_vocab(prose):
    """Finance terms with a plain-word swap, lowercase matches alone."""
    hits = []
    for term, plain in VOCAB.items():
        for match in re.finditer(r"\b" + re.escape(term) + r"\b", prose, re.I):
            if match.group(0)[0].isupper():
                continue
            hits.append(f"{match.group(0)} -> {plain}")
            break
    return hits


def first_prose_line(prose):
    for line in prose.splitlines():
        bare = bare_line(BULLET.sub("", line, count=1))
        if bare:
            return bare
    return ""


def bullet_joins(prose):
    return [
        line.strip()[:60]
        for line in prose.splitlines()
        if BULLET.match(line) and BULLET_JOIN.search(BULLET.sub("", line, count=1))
    ]


def syllables(word):
    """Vowel groups, minus a silent trailing e. A heuristic, not a dictionary;
    it errs the same way on every draft, so the cap stays comparable."""
    word = re.sub(r"[^a-z]", "", word.lower())
    if not word:
        return 0
    count = len(re.findall(r"[aeiouy]+", word))
    if word.endswith("e") and not word.endswith("le") and count > 1:
        count -= 1
    return max(1, count)


def bare_line(raw):
    """A line with its markdown marks blanked."""
    return re.sub(r"[*_#>]", " ", raw).strip()


def sentences(prose, english=True):
    """`(sentence, words)` pairs. A newline ends a sentence, so bullets never
    merge into one fake long sentence. Non-English counts accented letters."""
    word_pattern = r"[A-Za-z][A-Za-z'-]*" if english else r"[^\W\d_][\w'’-]*"
    for raw in prose.splitlines():
        for sent in re.split(r"(?<=[.!?:])\s+", bare_line(raw)):
            words = re.findall(word_pattern, sent)
            if words:
                yield sent, words


def reading_grade(prose):
    """Flesch-Kincaid grade over the prose, or None when it holds no words."""
    found = list(sentences(prose))
    if not found:
        return None
    words = [w for _, ws in found for w in ws]
    syllable_total = sum(syllables(w) for w in words)
    grade = 0.39 * len(words) / len(found) + 11.8 * syllable_total / len(words) - 15.59
    return round(grade, 1)


def sentence_stats(prose, english=True):
    """Per-sentence word counts, and the sentences over the single cap."""
    counts, overlong = [], []
    for sent, words in sentences(prose, english):
        counts.append(len(words))
        if len(words) > MAX_ONE_WORDS:
            snippet = sent.strip()
            if len(snippet) > 70:
                snippet = snippet[:67] + "..."
            overlong.append((len(words), snippet))
    return counts, overlong


def measured_blocks(prose, grade_ceiling, english=True):
    """The block tier's numbers: the reading grade and the sentence caps."""
    lines = []
    grade = reading_grade(prose) if english else None
    if grade is not None and grade > grade_ceiling:
        lines.append(
            f"Reading grade {grade:.1f}, and the ceiling is {grade_ceiling:.0f}. "
            "Use shorter words and shorter sentences."
        )
    counts, overlong = sentence_stats(prose, english)
    avg = (sum(counts) / len(counts)) if counts else 0.0
    if overlong:
        lines.append(f"Sentences over {MAX_ONE_WORDS} words (split each into two):")
        for count, snip in overlong[:4]:
            lines.append(f'  - {count} words: "{snip}"')
    if avg > MAX_AVG_WORDS:
        lines.append(
            f"Average sentence length {avg:.0f} words, and the ceiling is {MAX_AVG_WORDS}."
        )
    return lines


def pattern_blocks(prose, english=True):
    """The block tier's fixed strings: dashes, tags, and a bare filename in
    every language; banned words and a preamble opener in English."""
    lines = []
    if english:
        banned = find_banned(prose)
        if banned:
            lines.append("Banned words to cut or swap: " + ", ".join(sorted(set(banned))))
    if DASH.search(prose):
        lines.append("A dash (em or en) is in the prose. Split the sentence or use a comma.")
    tags = HTML_TAG.findall(prose)
    if tags:
        lines.append("HTML tags render as text here: " + ", ".join(sorted(set(tags))))
    tools = TOOL_TAG.findall(prose)
    if tools:
        lines.append("A tool tag typed as text: " + ", ".join(sorted(set(tools))))
    if english:
        opener = PREAMBLE.match(first_prose_line(prose))
        if opener:
            lines.append(f'The first line opens with "{opener.group(0)}". Lead with the answer.')
    bare_filenames = sorted(set(m.group(0) for m in BARE_FILENAME.finditer(prose)))
    if bare_filenames:
        lines.append("Filenames without backticks: " + ", ".join(bare_filenames))
    return lines


def blocks_for(prose, grade_ceiling, english=True):
    """The block tier: every hit is a rewrite."""
    return measured_blocks(prose, grade_ceiling, english) + pattern_blocks(prose, english)


def warns_for(prose, english=True):
    """The warn tier: a person or the judge decides."""
    lines = []
    if english:
        vocab = find_vocab(prose)
        if vocab:
            lines.append("Finance words with a plain swap (VOCAB.md): " + "; ".join(vocab))
        joins = bullet_joins(prose)
        if joins:
            lines.append(f"{len(joins)} bullet(s) joined by 'and', ';' or a dash. One claim per bullet?")
        passive = PASSIVE.findall(prose)
        if passive:
            sample = ", ".join(f"{a} {b}" for a, b in passive[:3])
            lines.append(f"Passive voice? {sample}")
        if THERE_OPENER.search(prose):
            lines.append('A sentence opens with "There is/are". Name the subject instead.')
        low = prose.lower()
        anon = [name for name in ANONYMOUS if has_term(name, low)]
        if anon:
            lines.append("Name the file, not its role: " + ", ".join(anon))
        negative = [t for t in NEGATIVE if has_term(t, low)]
        if FILLER_SO.search(prose):
            negative.append("so (sentence opener)")
        if negative:
            lines.append("Negative framing; reframe positively ('X, rather than Y'): "
                         + ", ".join(negative))
    prose_lines = [l for l in prose.splitlines() if l.strip()]
    if len(prose_lines) > MAX_PROSE_LINES:
        lines.append(f"{len(prose_lines)} lines of prose; the guide is {MAX_PROSE_LINES} unless detail was asked for.")
    return lines


def lint(text, grade_ceiling=MAX_GRADE, strictness="standard", language="English"):
    """`(blocks, warns)` for the chosen strictness and language.

    standard: the block tier fails, warnings advise.
    strict: warnings join the block tier.
    relaxed: only hard pattern checks block.
    Non-English replies skip English word checks and the Flesch-Kincaid grade.
    """
    english = language.strip().lower().startswith("en")
    prose = prose_only(text)
    if strictness == "relaxed":
        return pattern_blocks(prose, english), []
    blocks = blocks_for(prose, grade_ceiling, english)
    warns = warns_for(prose, english)
    if strictness == "strict":
        return blocks + warns, []
    return blocks, warns


def contract(grade_ceiling=MAX_GRADE, strictness="standard", language="English"):
    """The terms and caps as one block, for `reply-rules.sh` to print into
    context before a reply is drafted."""
    strictness_line = {
        "strict": "STRICTNESS: strict. Every warning below blocks too.",
        "standard": "STRICTNESS: standard. Only the block tier fails a reply.",
        "relaxed": "STRICTNESS: relaxed. Grade, sentence caps, and warnings do not block.",
    }[strictness]
    if not language.strip().lower().startswith("en"):
        return "\n".join([
            f"LANGUAGE: {language}. Reply in {language}.",
            f"SENTENCE CAPS: average under {MAX_AVG_WORDS} words, "
            f"no single sentence over {MAX_ONE_WORDS}.",
            "ALSO BLOCKED: an em or en dash; <details>/<summary>/<br>; a tool tag "
            "typed as text; a filename without backticks.",
            "English word checks and the Flesch-Kincaid grade are off.",
            strictness_line,
            "Code fences, inline code, and ascii diagrams are exempt. A table's "
            "words count toward every rule above.",
        ])
    return "\n".join([
        "BANNED TERMS (each one blocks the reply):",
        "  " + ", ".join(BANNED),
        f"SENTENCE CAPS: average under {MAX_AVG_WORDS} words, "
        f"no single sentence over {MAX_ONE_WORDS}.",
        f"READING LEVEL: Flesch-Kincaid grade {grade_ceiling:.0f} max, measured. "
        "Short common words. One idea per sentence.",
        "ALSO BLOCKED: an em or en dash; <details>/<summary>/<br>; a tool tag "
        "typed as text; a first line that opens with Sure/Let me/Here's/I'll; "
        "a filename without backticks.",
        "WARNED (fix when real): finance jargon from VOCAB.md (transaction -> "
        "charge, outflow -> money out); a bullet joined by 'and'; passive "
        "voice; a 'There is' opener; 'the tool' instead of its filename; "
        f"over {MAX_PROSE_LINES} lines of prose; negative framing "
        "(no/not/but/however, a 'So' opener) -> reframe as 'X, rather than Y'.",
        strictness_line,
        "Code fences, inline code, and ascii diagrams are exempt. A table's "
        "words count toward every rule above.",
    ])


def read_draft(argv):
    """The draft named by `argv`, or stdin when `argv` is empty."""
    if not argv:
        return sys.stdin.read()
    path = argv[0]
    if not os.path.isfile(path):
        sys.exit(f"reply_rules: no such file: {path}")
    with open(path, "r") as fh:
        return fh.read()


def parse_args(argv):
    """`--grade N`, `--strictness level`, and `--language name` before the draft path."""
    grade = MAX_GRADE
    strictness = "standard"
    language = "English"
    rest = []
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg == "--grade" and index + 1 < len(argv):
            try:
                grade = max(1.0, min(16.0, float(argv[index + 1])))
            except ValueError:
                pass
            index += 2
            continue
        if arg == "--strictness" and index + 1 < len(argv):
            candidate = argv[index + 1]
            if candidate in ("strict", "standard", "relaxed"):
                strictness = candidate
            index += 2
            continue
        if arg == "--language" and index + 1 < len(argv):
            language = argv[index + 1].strip() or "English"
            index += 2
            continue
        rest.append(arg)
        index += 1
    return grade, strictness, language, rest


def main():
    grade, strictness, language, argv = parse_args(sys.argv[1:])
    if argv[:1] == ["--list"]:
        print(contract(grade, strictness, language))
        return 0

    blocks, warns = lint(read_draft(argv), grade, strictness, language)
    print("\n".join(blocks) if blocks else "OK")
    for warn in warns:
        print("WARN: " + warn)
    return 1 if blocks else 0


if __name__ == "__main__":
    sys.exit(main())
