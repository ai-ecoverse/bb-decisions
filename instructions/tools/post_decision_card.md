Put a decision card on the user's homepage and above this thread's composer, listing only what the user must decide or do. Use it for decisions that would otherwise be buried in a long report.

USE WHEN

- The user has to decide, approve, or do something before part of this work can go on.
- Something is held for the user's OK, even when the rest of your report says nothing needs them.

CHOOSING BETWEEN TOOLS

- Use `AskUserQuestion` when you cannot continue at all until the user answers. Use this card when you can end the turn and wait.
- Work you will do anyway is not a card item. Do it now, or, when it waits on CI, a merge, a release, or another thread, snooze or schedule a callback and say so in your reply.
- Something another agent or thread should do goes to that thread as a message, not on the card.
- Status, caveats, and FYIs go in your reply.

WHAT BELONGS IN EACH LIST
For every item, ask: if the user ignores it, does work stall, or does a risk stay unaccepted? If neither, leave it out.

- `questions`: choices only the user can make, such as scope, naming, licensing, priorities, or which of two agents' conflicting calls holds. Give 2 to 4 short `options` when the answers are predictable, and `recommended` for the one you would pick. For a visual choice, such as layouts, mockups, icons or screenshots, add `images`: one per option, in the same order, as absolute file paths on this machine or http(s) URLs. The options then show as a gallery the user can enlarge; a path that cannot be read refuses the card, so fix it and call again.
- `nextSteps`: work you propose but will not start without the user's go-ahead, because it is costly, risky, irreversible, or outside what they asked for, such as merging, deploying, deleting, or a new piece of work. Write each as one action you will take when the user clicks Run.
- `looseEnds`: things only the user can do, or must knowingly accept: a check that needs their device, account, or access; a risk they take on by moving on, such as a path nobody verified. Start each with what the user does, for example "Test Spaces sync on two devices" or "Accept shipping without a live Signal Desktop run".

CHECKED-OFF LOOSE ENDS

- A loose end the user checked off stays off, on later cards too. Do not list it again; rewording it does not bring it back.
- The reply names what the user checked off since your last post, and which of your new loose ends it matched to a checked-off one.
- If something new came up and the user really has to do it again, put it in `relistLooseEnds` instead of `looseEnds`, and say in the text what is new.
- If the reply matched a loose end that is different work, post the card again with that item in `relistLooseEnds`.

NOT CARD ITEMS

- Your own follow-ups: "fix anything CI turns up", "rebase once #1049 merges", "arm the PR when green", "clean up the worktree".
- Waiting on others: "waiting for the coordinator's OK", "follow-up for the coordinator".
- Notes and behaviour changes: "--scoop now fails with a message".

INPUTS

- `summary`: one or two plain sentences on what happened and why the user is needed.
- With nothing left for the user, call it with only `summary`. That clears the card; then say "Nothing needs you" in your reply.

RETURNS
Each call replaces this thread's previous card, so list everything that is still open and nothing the user finished. Answers, "Run" on a next step, and hand-backs arrive here as new messages; treat each as the user's instruction. A checked-off loose end sends no message; the reply to your next post names it.
