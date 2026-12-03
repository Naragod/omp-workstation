# Writing rules

These rules cover UI copy, error text, help text, READMEs, and any prose we hand over. The reply gate checks them.

## Priority: clarity beats brevity

A clear draft is the goal. A short draft serves that goal, never the reverse.

The winner is the shortest draft that gives the fact **and lands on the first read**. It is rarely the shortest draft of all. If a cut sends the reader back, put the words back. Spend more words when they buy a clear read. A worked example buys one. So does a code snippet, a contrast, or a sharp picture.

The twenty rules below sit underneath this one. When a rule and clarity conflict, clarity wins, and the rule bends.

## The twenty rules

### 1. Lead with the answer
The first line of a section gives the answer. A reader who stops there still has the point. When you want an answer or an act, ask a plain question. "How do we make a service key?" beats a soft line like "we ask for your help."

### 2. Concrete over abstract
Name the thing. Give the number. "Cuts cold start from 800 ms to 120 ms." Not "improves speed." "1,400 rows." Not "many rows."

### 3. Active voice
Say who does the thing. Then say what it does. "The parser rejects the row." Not "the row is rejected by the parser."

### 4. Plain words
`use` not `utilize`. `help` not `facilitate`. `about` not `regarding`. `send` not `transmit`.

### 5. Present tense
Write in the now. "The parser halts." Not "the parser will halt." Save the future for a thing that has yet to happen.

### 6. One claim per bullet
A bullet joined by `and`, `;`, or `—` is two bullets. Split.

### 7. No editorializing
State the fact, let the reader judge. Banned words below.

### 8. Cut until removing one more word loses information *or* clarity
Cut the sentence. Read it again. If the meaning holds, the cut stays. The line must still land on the first read. Stop when the next cut loses meaning. Stop when the reader has to go back. The right length gives the fact and no more. That is often shorter than the first draft. Now and then it runs longer. A worked example or a contrast earns its words. In a request, cut the mission lines. Let the real question carry the point.

### 9. Strong verbs and nouns over weak ones with modifiers
Pick the one word that carries the meaning. "Jeff sprinted across the gym." Not "Jeff moved swiftly across the training grounds." A weak verb with an adverb is a strong verb in hiding. A fancy noun is a plain one in a coat.

### 10. Grade 5 reading level ceiling
A ten year old reads the draft and gets it. Measure the grade, never guess it. Pick the shorter word when one fits. Use `use`, not `utilize`. Use `next`, not `subsequent`. Keep sentences under 20 words on average. Split a sentence that holds two ideas. Skip nested clauses.

### 11. Speak in the positive
Say what can happen, not what can't. Frame every point toward the path forward. Turn a limit into a forward question: replace "I cannot do X" with "Can we do Y instead?" A dead-end becomes a next step. Drop "only".

### 12. Name artifacts by filename
Name each file by its real name, in backticks. "The `remediation.sql` script fixes all five findings." Not "the repair script fixes all five findings." The reader finds the file from that one line. "The first script" sends them back to hunt through earlier text.

### 13. Attribute all work to "we"
Say "we". Cut every word for AI, agents, Claude, or bots. Redo the line, or drop it. "A separate agent re-ran the checklist" becomes this. "We re-ran the checklist." "Three review agents found 17 defects" becomes this. "Review found 17 defects. We fixed all 17."

### 14. Behavior over backstory
Say what a file does. Leave out where it came from. Who wrote it, how it was made, what it took the place of: all of that stays out. Keep it when it proves a thing the reader must trust. "`preflight_data.sql` holds one check per new rule, 136 in all" gives the fact. A paragraph on the program that wrote the file slows it down. A count proof earns its lines. The rule count in the code matches the query count in the script.

### 15. Plain structure, precise vocabulary
The grade bar in rule 10 shapes your sentences. It never touches a trade word. Keep the exact noun. Make the words around it plain. Write "database migration files", not "update files". Write "SQL scripts", not "check scripts". A soft noun loses meaning and buys nothing.

### 16. No dashes in user-facing copy
The em dash and en dash never appear in a string a user reads: UI labels, error text, help text, window titles. Split the sentence in two, or use a comma. "Account off. 12 charges removed." Not "Account off, with a dash before the count." A range reads "Jan 1 to Feb 3". The reply checker fails on a hit, allow-listing the `format.dash` key, which holds the glyph itself. Rule 8's contrast form applies to prose deliverables, never to shipped UI copy.

### 17. Titles name the subject
A title names the product, the version, and the scope. "Example App 2.10.1 Staging Release." Not "Example App 2.10.1 database update, report, 2026-08-03." Drop the genre word: report, summary, notes. Drop the date. Drop the subtitle. The page shows what kind of page it is.

### 18. Turn a measure into a count of real things
A percent states a shape. A count states what happens to the reader. Write the measure, then the count it stands for. "The labeler writes 87 labels on its own. Twelve of them land wrong." Not "precision of applied is 86.2%." Rule 2 asks for concrete words. This asks for the count behind the figure.

### 19. Anchor a strange figure to one the reader holds
A strange figure takes a known one beside it. "That file holds 321 billion weights. Ours holds 9 billion." Not "that file is 321B." The second number does the work. Pick one the reader already holds.

### 20. Explain a cause as a picture, then name the term
Say what happens in the world first. Name the code after, so the sentence lands before the label does. "The thinking switch ships inside the weights file. Our runtime renders its own template, so that switch never flips. The flag is `enable_thinking`." Not "`enable_thinking` never resolves, since `render_chat` spans the C API's fixed template list." Rule 12 still holds: the real name appears, at the end.


## Banned words

| Category | Examples |
|---|---|
| Editorializing adjectives | interesting, important, key, critical, essential, natural, right, useful, simple, obvious |
| Hedges | roughly, basically, fundamentally, in essence, arguably, somewhat, fairly |
| Filler intensifiers | very, really, quite, rather, just, actually, simply, truly |
| Filler connectors | also → cut it. "CI also runs on pushes" reads "CI runs on pushes". |
| Clichés | load-bearing, north star, chokepoint, guardrail, low-hanging fruit, moving the needle, at the end of the day |
| Recap openers | bottom line, in summary, to wrap up, all in all, that said |
| Throat-clearing | it should be noted, it is worth mentioning, needless to say, of course |
| Future-tense facts | will be, will go, will halt, is going to → present tense |
| Weak verbs | need, needs → requires, must |
| Long words when short ones fit | utilize → use, subsequent → next, demonstrate → show, sufficient → enough, terminate → end, prior to → before, in order to → to |
| Limiting / negative framing | only; can't / cannot → reframe as "can we do Y instead?" (Rule 11) |
| AI attribution | agent, AI, Claude, model, automated reviewer → attribute to "we" (Rule 13) |
| Anonymous artifacts | "the first script", "the repair script", "the tool" → the real filename in backticks (Rule 12) |

Scan every draft for these. Each hit gets rewritten or removed.

## Self-edit checklist

Walk the draft once. Each check you fail is a rewrite, never a polish.

- [ ] The first line of each part gives the answer.
- [ ] No banned word from above appears (grep the file).
- [ ] Every point says what can happen. Drop "only". A limit reads as "can we do Y?" (rule 11).
- [ ] Every number cites a source or gets deleted.
- [ ] No bullet contains `and`, `;`, or `—`.
- [ ] No "Bottom line", "In summary", "TL;DR" unless the doc exceeds 1500 words.
- [ ] Each row of a table answers *so what?*, never *what is it?*
- [ ] Read each paragraph aloud. A stumble is a rewrite, not a polish.
- [ ] Sentences average under 20 words. Pick the next-shorter word when one fits.
- [ ] A draft within 2% of any word cap was padded. Cut again.
- [ ] Read each part once at reader speed. If you went back, put the cut words back.
- [ ] A worked example stayed in when it earns its words. So did a code snippet. So did a contrast.
- [ ] Every file, script, and tool appears by its real filename in backticks.
- [ ] All work reads as "we". Zero mentions of AI, agents, or bots.
- [ ] A back story stays when it proves a thing the reader must trust. If not, the file's own work carries the part.
- [ ] Trade words stay exact. The words around them carry the grade.
- [ ] No em dash or en dash appears in any string a user reads (rule 16).
- [ ] The title names the product, the version, and the scope. No genre word. No date.
- [ ] Every measure carries the count of real things it stands for (rule 18).
- [ ] Every unfamiliar figure sits beside a figure the reader owns (rule 19).
- [ ] Every cause reads as a picture first, with its code name after (rule 20).

## Examples — real revisions

| Before | After | Rule |
|---|---|---|
| "LiteLLM is the load-bearing scaffolding, not the product." | "LiteLLM provides the plumbing." | 4, 7 |
| "Building those is the interesting work." | (deleted) | 7 |
| "Every AI grading call Example App makes will go through one place we control." | "Every AI grading call from Example App goes through one proxy." | 3, 5 |
| "Rails 7's `encrypts` is the natural fit." | "Rails 7's `encrypts` macro applies." | 7 |
| "Pre-call / post-call hook system" | "Pre-call and post-call insertion points — saves a custom middleware framework" | 2 |
| Closing "Bottom line" paragraph that repeated earlier content | (deleted) | 8 |
| "Jeff moved swiftly across the training grounds." | "Jeff sprinted across the gym." | 9, 10 |
| "We will subsequently demonstrate that the proxy halts the call." | "The proxy halts the call." | 4, 5, 8, 10 |
| "It should be noted that the data is stored locally." | "Data stays on your machine." | 4, 7, 10 |
| "We are unable to find where to create one." | "Where in the dashboard do we create a service key?" | 1, 11 |
| "...which requires a service key." | "How do we generate a service key?" | 1 |
| "We can only read pay stubs here." | "This reads as a bank statement, not a pay stub. Export a CSV from your bank instead." | 11 |
| "The repair script fixed all five findings." | "The `remediation.sql` script fixed all five findings." | 12 |
| "Three review agents attacked the plan and found 17 defects." | "Review found 17 defects; we fixed all 17." | 13 |
| "A small Ruby program wrote the check script by parsing the migration files." | "`preflight_data.sql` holds one check per new rule — 136 in all." | 14 |
| "Two of the six update files change zero rows." | "Two of the six database migration files change zero rows." | 15 |
| "Example App 2.10.1 database update — report (2026-08-03)" | "Example App 2.10.1 Staging Release" | 17 |
| "precision of applied is 86.2%" | "The labeler writes 87 labels on its own. Twelve land wrong." | 18 |
| "GLM 5.3 is 321B." | "GLM 5.3 carries 321 billion weights. Ours carries 9 billion." | 19 |
| "`enable_thinking` never resolves, since `render_chat` spans the C API's fixed template list." | "The thinking switch ships inside the weights file. Our runtime renders its own template, so that switch never flips. The flag is `enable_thinking`." | 20 |

## Pushback patterns

- **No thesis named?** Read the source first. Identify the single load-bearing claim. The first paragraph drafted is the thesis.
- **Word cap?** Treat it as a ceiling. Stop when the content is complete. Padding to hit the cap fails rules 1 and 8.
