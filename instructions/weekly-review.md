Weekly review of decisions. Agents ask the user things on decision cards, and the answers show what they could have known. Your task: read the answers since the last review, and suggest an update of the learned rules if there is something to learn. The rules are a part of bb's custom instructions, so every agent on this machine reads them.

You only suggest. The user decides on a card, and nothing is written before that. Change nothing else: no files of projects, no other threads, and never `bb instructions set`.

**Read first**

1. `bb decisions history --since {{since}} --until {{until}} --kind question` has the questions of this time, with {{answers}} new answers. Its last lines say how often the user took the recommendation, in this time and before. Take these numbers as they are. Leave out `--kind question` for the next steps and loose ends too, and use `--json` to filter.
2. `bb decisions history --until {{since}} --kind question` has the older ones, to compare. It can be long: write it to a file and search there.
3. `bb instructions get` has all of the instructions, and `bb decisions learned show` the learned rules, how long they may be, and what the user said to the last suggestion, whose text `--json` has.

If `learned show` says that nothing can be written there, tell the user why in one or two sentences and end your turn.

**What to learn from**

- The cases where the user did not take the recommendation teach the most: another option, own words, "not now", or handed back. Ask what the agent would have had to know.
- An accepted recommendation is weak evidence. It may only have been good enough.
- An item without an answer is neither a yes nor a no. Don't count it.
- What the user refused the last time, don't suggest again without new evidence.

**What makes a rule**

- At least three decisions from at least two projects. With fewer projects, the rule names the project it is for.
- Look for counterexamples. If there are any, name them to the user, and say in the rule where it stops.
- A short sentence that an agent can act on: what to recommend, what to ask, or what not to ask any more. No facts about a single package, tool version or pull request.
- Which drawing, design, picture or sound the user takes can't be predicted. Don't make a rule about taste; agents keep asking there.
- A rule that didn't help, that nobody needs any more, or that another one covers is dropped or merged.

**What no rule may do**

- Give a permission. Production, security, secrets, spending, contracts, other people's repositories and explicit holds are never loosened, however often the user said yes.
- Contradict what the user wrote in the instructions. If the decisions do, don't resolve it yourself: show the user both, in `--why` and in your last message, and let them decide. Without a suggestion, ask about it with `post_decision_card`.
- Tell every agent something private: no names of people or customers, no numbers from customers, and nothing about the user's health, family, politics or character.

**If something is worth changing**

1. `bb decisions learned show --text > <file>` in your thread storage (`$BB_THREAD_STORAGE`), and edit that file. It has the whole text with its heading, which stays the first line. Without rules yet, start it with `## Learned from decisions`. The limit is {{limit}} characters, or less if `learned show` says so. When it is full, a new rule has to take the place of an old one or be merged with it. Leave rules that you don't change exactly as they are.
2. `bb decisions learned suggest --file <file> --why "<what speaks for it>"`. It checks the text and puts the card up by itself, with what is added, changed and dropped and the whole new text. In `--why`, say in two or three sentences, at most 600 characters, how many decisions from which projects each change rests on, what speaks against it, and how often the user took the recommendation this time and before. Don't call `post_decision_card` for it.
3. End your turn, and say the same in a few lines.

**If nothing is worth changing,** which is a good result too, don't put up a card. End with one line that has the two numbers, such as: "Nothing needs you: no new rule this week. You took the recommendation 14 of 17 times, 80% before."

**When the answer comes**

- "Use it": run `bb decisions learned apply`. It writes exactly the text the user read. If it refuses because the instructions changed in the meantime, read them again and suggest a text that fits them, or say that there is nothing left to do.
- "Leave it as it is": change nothing, and end with one line.
- Anything else is a correction, not a yes. Put it into the text and suggest that again.
