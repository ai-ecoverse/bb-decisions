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

- `questions`: choices only the user can make, such as scope, naming, licensing, priorities, or which of two agents' conflicting calls holds. Give 2 to 4 short `options` when the answers are predictable, and `recommended` for the one you would pick. The user often answers away from this thread and sees only the card, so attach what they have to look at:
  - `contextImages`: up to 4 pictures, short films, 3D models or recordings of what the question is about, shown above the options. Always add them when you ask the user to approve or judge something visual, such as screens, a design, an icon or a chart, or something to listen to, even if your reply shows them too.
  - `images`: only when the options are themselves pictures, films, models or recordings to choose from, such as three layouts or three sounds: one per option, in the same order. The options then show as a gallery, and a sound can be played without choosing it.
  - Give both as absolute file paths on this machine or http(s) URLs. A film (mp4, m4v, mov or webm) shows motion that a picture can't, and a model (glb or stl; usdz only opens as a file in a browser) can be turned; each can have 32 MB. A path that cannot be read refuses the card, so fix it and call again.
  - A recording (wav, mp3, m4a, aac, caf, aif, aiff or flac, 32 MB at most) plays in the card. Prefer wav, mp3 or m4a: Chrome plays neither caf nor aiff. Never write that the sounds are in the thread: the user can't hear them from the card then. The name of the file is shown as the recording's name, so give it one that says what it is, "Two glasses.m4a" and not "out3.m4a". Three sounds to choose from: `"options": ["Two glasses", "Wooden knock", "Soft bell"], "images": ["/x/Two glasses.m4a", "/x/Wooden knock.m4a", "/x/Soft bell.m4a"]`.
- `nextSteps`: work you propose but will not start without the user's go-ahead, because it is costly, risky, irreversible, or outside what they asked for, such as merging, deploying, deleting, or a new piece of work. Write each as one action you will take when the user clicks Run.
- `looseEnds`: things only the user can do, or must knowingly accept: a check that needs their device, account, or access; a risk they take on by moving on, such as a path nobody verified. Start each with what the user does, for example "Test Spaces sync on two devices" or "Accept shipping without a live Signal Desktop run".
  - Checking a loose end off sends you nothing by default. When you will go on once it is done, also quote it in `notifyWhenDone`, exactly as you list it: you then get the message "Done: …" when the user checks it off, and "Not done after all: …" if they uncheck it. Leave out items you have nothing to do after. Every new card replaces the old one, so quote the item again as long as you wait for it.
  - When a check can only be done on one kind of device, always say so in `looseEndDevices`: quote the item in `item`, exactly as you list it, with its `devices` (`iphone`, `ipad`, `mac`, `vision`, `watch`, `car`), such as `["iphone"]` for "Update the app in TestFlight" when it is the iPhone app, or `["iphone", "ipad"]` when either will do. The user then sees it on those devices, and folded away on the others. What is for the `watch` or the `car` shows on the iPhone too, since they go with it. Leave out an item that can be done anywhere, or when you aren't sure. A quote that matches no loose end refuses the card, and so does an unknown device.
  - Devices never make an item a new one: leave its words as they are when you add them. An item that begins with its device, such as "On your Mac, …" or "On the iPhone, …", gets it by itself, and the reply says so. Quote it with an empty list if it can be done anywhere after all. Quote the devices again on every new card.

LINKS

- Link what the user has to open, such as the page to sign in to, a pull request or a report. Write it in Markdown, as in any message, in the words of a question, a next step, a loose end or the `summary`: "Delete the expired invitation in [Users and Access](https://appstoreconnect.apple.com/access/users)".
- The user may read the card on a watch or have it read out, so the words have to make sense without the link. Link the words that name the page. Never write "click here", nor a bare address where words would do.
- Only https:// and http:// addresses work, at most four in one item. Any other address refuses the card, such as bb:// or the path of a file, and so does a picture in the text. An option takes no link; put it into the question.
- The limits on length count only the words, and only the words tell items apart: "Merge [PR 12](…)" and "Merge [PR 13](…)" are two items, "Merge [this](…)" twice is one. A quote of an item matches with or without its links.

ITEMS THE USER FINISHED

- An item is finished once the user answers it, runs it, checks it off, or hands it back to you. Do not list it again, in any wording.
- A card with an item that looks like a finished one is rejected: nothing is posted, the previous card stays, and the error names each pair. Leave the repeats out and call again.
- If a named item is different work, or must be done again, keep it in its list and quote it in `notRepeats`, exactly as you list it. Say in the item what is new. For a loose end, `relistLooseEnds` instead of `looseEnds` does the same.
- Posting the same items again unchanged within an hour also goes through, with every item open. Use it only when `notRepeats` is not available to you.
- Items still open on the current card are never repeats: list them again.

NOT CARD ITEMS

- Your own follow-ups: "fix anything CI turns up", "rebase once #1049 merges", "arm the PR when green", "clean up the worktree".
- Waiting on others: "waiting for the coordinator's OK", "follow-up for the coordinator".
- Notes and behaviour changes: "--scoop now fails with a message".

INPUTS

- `summary`: one or two plain sentences, links aside, on what happened and why the user is needed.
- With nothing left for the user, call it with only `summary`. That clears the card; then say "Nothing needs you" in your reply.

RETURNS
Each call replaces this thread's previous card, so list everything that is still open and nothing the user finished. Answers, "Run" on a next step, and hand-backs arrive here as new messages; treat each as the user's instruction. A checked-off loose end sends a message only if you quoted it in `notifyWhenDone`; otherwise the reply to your next post names it. When the user says something with a check-off or a hand-back, you get one message instead: the item as a quote, then "Done: …" or "Please take care of this: …" with their words, also without `notifyWhenDone`. A rejected call changes nothing: fix the card and call again.
