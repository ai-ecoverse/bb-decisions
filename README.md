# Decisions

![Paper trains run on while one waits at a red signal beside a big lever](https://raw.githubusercontent.com/ai-ecoverse/bb-decisions/main/docs/hero.webp)

**A decision inbox for bb.** Your threads keep working; Decisions shows you only the ones waiting on you, and lets you clear them where you see them.

- **Homepage Decisions list.** Failed threads (Retry, Dismiss), open questions you answer in place, decision cards from agents, turns that stopped mid-task (Continue), and unread turns idle past a threshold. The project selected in the composer comes first, then every other project. The same list opens from the right panel's **New tab → Decision inbox**, and a thread's open card sits above its composer until you deal with it. A **Snoozed** count closes the list, with the next wake time, so a quiet inbox still says where the other threads went; a snoozed family counts once, and `bb decisions snooze` prints the same tally.
- **Decision cards.** Agents call `post_decision_card` with questions, next steps and loose ends. Answers, **Run** and **Hand back** go back to the agent as messages. Checking off a loose end does so when the agent asked for it with `notifyWhenDone`, or when you say something with it. One that can only be done on an iPhone, say, is listed there and folded away everywhere else; see [Devices](#devices). The words of an item can have links, to the page or the pull request it is about; see [Links on a card](#links-on-a-card). A question can show up to four pictures of what it is about above its answers, such as the screens to approve, and carry one image per option, shown as a gallery. All of them open full size. In place of a picture there can be a short film (mp4, m4v, mov, webm), which plays in the card, or a 3D model (glb, stl), which turns with the pointer; a usdz model opens as a file. Or a recording (wav, mp3, m4a, aac, caf, aif, aiff, flac), with a play button, its name and its length; when the options are sounds, playing one doesn't choose it. A film, a model or a recording can have 32 MB.
- **What you decided, and what follows from it.** A history of every item and your answer that outlasts the threads, and, if you turn it on, a weekly review that suggests rules for all agents. See [The history of your decisions](#the-history-of-your-decisions) and [Learned from decisions](#learned-from-decisions).
- **Covers.** Each thread's colour, pictures and languages, for apps to draw its header with. See [Covers](#covers).
- **Rising topics and search suggestions.** What you work on more than before, and phrases that complete a search of your threads, for an app's search screen. See [Rising topics](#rising-topics-and-search-suggestions).
- **One queue for every device.** The same open items in one fixed order, for apps and widgets and on the command line, with answers you can take back for a few seconds. See [The queue](#the-queue).
- **Coordinator rows.** Long-lived coordinator threads are recognised from how they behave: their age, the worker threads they dispatch, and how many of their turns automations and snooze wakes start. Each row shows open questions (a yellow `? 2`), open, draft and failing PRs, open issues with a drain estimate, a 14-day median time-to-resolution sparkline, and a status line. The hardest projects, by backlog and resolution time, sort to the top; quiet and snoozed ones fold into **More Coordinators**. Make any root thread a coordinator, or take one off, from its row or its thread menu.
- **An action-oriented sidebar.** Threads grouped by who acts next: Pinned, Coordinators, Next Action, Waiting, Snoozed and Settled, with snooze, settle, PR badges and thread families. The sidebar comes from Scott Sunarto's [GTD Sidebar](https://github.com/smsunarto/bb-plugins/tree/main/plugins/gtd-sidebar); its full reference is in [docs/GTD_SIDEBAR.md](docs/GTD_SIDEBAR.md).

![The homepage Decisions list beside the sidebar's Coordinators](docs/media/decisions-home.jpg)

| Coordinators in the sidebar                                                                                                                                                                         | A design question as a gallery                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![Coordinator rows with open questions, PR and issue counts, resolution-time sparklines and status lines; quiet and snoozed coordinators under More Coordinators](docs/media/decisions-sidebar.jpg) | ![A decision card whose options are three settings-page mockups, with a loose end and a homescoop triage card below](docs/media/decisions-cards.jpg) |

![A coordinator thread with its open decision card above the composer, and the Decision inbox in the right panel](docs/media/decisions-thread.jpg)

## Install

```sh
bb plugin install git:github.com/ai-ecoverse/bb-decisions
```

Needs bb 0.51 or later. Decisions replaces the sidebar thread list: bb's **Automatic** choice picks it, or choose **Decisions (Inbox)** under **Settings → Appearance → Sidebar thread list**.

Decisions shares its thread list, agent tools (`snooze_this_thread`) and CLI behaviour with GTD Sidebar, so run one of them, not both. Moving from GTD Sidebar is a fresh start: bb keys a plugin's storage by its id, so snoozes, open decision cards, coordinator overrides and settings stay with `gtd-sidebar`.

## Agent tools

| Tool                     | Offered to                                               | What it does                                                                                                                                            |
| ------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `post_decision_card`     | Every thread, with **Let agents post decision cards** on | Puts the user's open questions, go-ahead steps and loose ends on the homepage and above the composer. Calling it with only a `summary` clears the card. |
| `set_coordinator_status` | Coordinator threads, with the same setting on            | Sets the one-line status under the coordinator's name in the sidebar.                                                                                   |
| `snooze_this_thread`     | Every thread, with **Let threads snooze themselves** on  | Takes the thread out of the inbox until a wake time or a pull request change.                                                                           |

The tool descriptions live in [instructions/tools](instructions/tools).

## CLI

```sh
bb decisions coordinator [<thread>]               # is it a coordinator, and why
bb decisions coordinator <thread> --set on|off|auto   # or the row's Make coordinator button
bb decisions coordinator [<thread>] --projects "Alpha,example-org/beta"   # auto to clear
bb decisions coordinator-brief [<project id>]     # what a new coordinator starts with
bb decisions coordinator <thread> --start         # make it the coordinator, with an hourly check
bb decisions coordinator-check <thread> --dry-run # would the check remind it now, and why
bb decisions snooze [<thread>] --minutes 90 [--pr <url>]
bb decisions shelve <thread> --shelf automation
bb decisions rename [<thread>] --title "<title>"
bb decisions queue [--json]                       # everything that waits for you
bb decisions answer <entry> --value <option> [--text "<words>"] [--picture <file>] [--hold 5]
bb decisions answer <entry> --action run|done|handBack|retry|continue|ask|allow|allowAlways|deny|decline
bb decisions answer <entry> --action done --text "<words>"   # about a loose end, sent with it as a quote
bb decisions answer <entry> --action later --until <time>  # puts one item of a card off
bb decisions undo <answer>                        # while the answer is still held
bb decisions cover [<thread>] [--json]            # a thread's colour, pictures and languages
bb decisions cover <thread> --picture <file|hash|auto> --hue <0-359|auto>
bb decisions search "<words>" [--limit 10] [--json]   # PRs and issues, by title or number
bb decisions issues <project id> [--limit 20] [--json]   # its open issues, the latest news first
bb decisions topics [--limit 8] [--refresh] [--json]  # what you work on more than before
bb decisions suggest "<letters>" [--limit 6] [--json] # completes a search of your threads
bb decisions up-next [--coordinator <thread>] [--json] # who is at work, and what comes next
bb decisions since-read [<thread>] [--json]           # what it did since you last read it
bb decisions words [--json]                           # what a keyboard shouldn't correct
bb decisions history [--since <day>] [--until <day>] [--kind question|next|loose] [--json]
bb decisions history reread                       # look for older cards once more, add what is missing
bb decisions history purge [--since <day>] [--until <day>] --yes   # delete what is kept
bb decisions learned show [--text|--json]             # the rules learned from your decisions
bb decisions learned suggest --file <text> --why "<words>"   # ask on this thread's card
bb decisions learned apply                            # write what the user said yes to
bb decisions learned restore                          # bring the former rules back
bb decisions review-check --dry-run                   # would the weekly review start now
```

## Starting a coordinator

A coordinator is a thread with a brief, a mark and an hourly check:

```sh
bb decisions coordinator-brief <project id> > brief.md
bb thread spawn --project <project id> --title "Alpha Coordinator" --prompt-file brief.md
bb decisions coordinator <thread> --start
```

An app does the same with `coordinatorSetup` and `startCoordinator`. The check is a bb automation of the project, so you can see its runs, pause it or delete it. It reminds the coordinator of its rounds (issues to dispatch, stuck PRs, the merge queue, finished workers, other threads) when something happened since the last reminder: a commit on the default branch, an issue or PR that a person changed, or a worker that failed or has been silent for two hours. Bots and release commits don't count. A quiet project gets one reminder a day. A coordinator that is at work, worked within the hour or has a message waiting is left alone. If GitHub doesn't answer, that is not taken for quiet: a reminder comes after four hours. The check ends when the thread is archived, deleted or taken off.

The brief and the reminder are in [instructions](instructions), and two settings replace them with your own.

## Finding PRs and issues

`listIssues` has the open issues of one project's repository, those with the latest news first, for DoubbleVision's page for a new thread. The repository is the `origin` of the project's checkout as it is now; if its machine doesn't answer, the one bb has on record. A fork with issues turned off has those of the repository it was forked from, and `isUpstream` says so. GitHub is asked once a minute at most for each repository.

`searchWork` finds pull requests and issues by the words in their title, or by number, in the GitHub repositories of your bb projects and nowhere else. Each comes with its state, its checks and the thread that works on it, whether an open pull request waits in the merge queue, and whether a closed issue was completed or not planned. The repositories of projects with open threads are searched first, up to 50 of them, and the others at the same time in searches of their own. The answer waits 2 seconds for the others, and 6 at most for the first ones. A number is only looked for in the first ones and in what the plugin knows already. If a part is missing, `failure` says so next to the results; ask again and the late ones are there. An answer is kept for a minute, and GitHub gets at most 60 searches a minute. Queries are never logged.

## The backlog over time

For an app that draws the backlog: `listWork` returns when every issue, pull request and thread opened and was finished. All that are open are there, however old, and those finished in the last seven days. Its cache tag is `work`.

The times are pairs of minutes: from the opening before to this one, and from this opening until it was finished, or `-1` while it's open. The first counts from `start`. `groups` holds them by kind: `issues`, `pulls` (open or merged), `dropped` (pull requests closed without a merge) and `threads`. Everything is in one group only, so the groups add up to the whole backlog, and `coordinators` says which groups each one looks after. Two coordinators can share a repository. A thread belongs to the coordinator it works for, else to the one that looks after its project, else to Personal.

Pass the `key` of the last answer as `known`, and `work` is null if nothing changed. Issues and pull requests come from the hourly reading of GitHub and threads from bb as they are now; `readAt` says how old the oldest reading is. `key` is null until GitHub was read once. Left out are repositories you can only read, coordinators' own threads, hidden threads, and Renovate's pull requests and dashboards. One reading has the dates of 200 open issues for each repository, the oldest and the newest; those between are spread evenly. It has the 500 pull requests and the 500 issues that were finished last in two weeks.

## Rising topics and search suggestions

For an app's search screen: `listTopics` returns the topics that rise this week, to show before anything is typed, and `suggestSearch` completes what is typed. Their cache tag is `topics`. Both answer from what was found last: once an hour, and a minute after the first start. Until then `foundAt` is null and there are no suggestions. Queries are never logged.

**Topics.** A topic is at least four threads, open or settled, whose titles and first messages use the same words. Its name is what many of its titles have in common and few others have. Topics that the same words tell from all other threads are one, and a topic is left out if no name stands in at least a third of its titles. It rises if it has a clearly larger share of your work this week than in the four weeks before, and at least three of its threads worked this week. `threadIds` lists its threads, so an app can show them without a search, `days` counts those that worked on each of the last 14 days, and `id` stays the same while most of the threads stay together. With fewer than 30 threads there are no topics. Coordinators' threads are in none, since they are about everything.

**Suggestions.** Up to two topics come first, then phrases of one to four words that several threads share in their titles, their first messages or what you typed to them. A suggestion with a `topic` stands for that topic's threads; the `text` of any other is what to search for. What agents, automations and scripts write to a thread after its first message is left out, and so are rules that many threads are started with. The lists of words that are too common to suggest are English.

**Words.** `listWords` returns the words that at least three threads have in their titles or first messages, in lower case and the most common first, 10,000 at most. An app can keep its keyboard from correcting them. What you typed to a thread later doesn't count, since a typo you often make would come back there. Common words are among them: whether a keyboard knows one is for the device to say.

**Where it happens.** In the plugin's worker on the bb server's own machine, from the visible threads with news in the last 90 days, 1,500 at most. The plugin's database keeps the first message of each (6,000 characters), what you typed to it (200 messages of 400 characters) and the hours it was given work in. Those of a deleted thread go at once. Nothing is sent anywhere, unless you choose `claude-haiku` for **Names of rising topics**: then up to 12 titles of each new topic and the names of its projects go to Claude Code's smallest model, once an hour at most. Its names read better, and topics that it finds mixed are left out.

## The queue

`listQueue` returns everything that waits for you, sorted on the server, so an app, a widget and a watch show the same thing. Its cache tags are `queue` and `covers`. The field `covers` has the hue, the thumbnail and the languages of each thread named in it; see [Covers](#covers).

| Order | Kind                                     | What it is                                            | Actions                                                                                             |
| ----- | ---------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1     | `stuck`, `failed`                        | A thread that stands still, or whose last turn failed | `continue` (stuck), `retry` (failed), `ask` with text, `done` to leave it                           |
| 2     | `question`, `secret`, `approval`, `plan` | An agent waits for an answer                          | `answer`; `allow`, `allowAlways`, `deny`; for a plan also `run`, or text to send it back; `decline` |
| 3     | `ready`                                  | A next step from a decision card                      | `run`, `ask` with text that reaches the agent with the step's name, `handBack` for "not now"        |
| 4     | `loose`                                  | Something only you can do                             | `done`, `handBack`, both with text that reaches the agent below the item as a quote                 |

Within a group, the entry that holds up the most threads comes first, then the oldest. A `secret` entry only says that one is asked for; its value never goes through the queue. An `approval` without options has to be answered in its thread. bb can't pass words along with a refused plan, so the text follows as a message right after; the agent may still ask what to change before it reads it.

**Pictures.** `contextImages` are pictures of what a question is about, to show above its options, each with its `image` and its `size` in pixels, or null where that isn't known. An option can have an `image` of its own. An `image` is a web address or the path of a file. A file is loaded from `/api/v1/plugins/decisions/http/decision-image`, with the entry's `threadId`, its `source.itemId` as `itemId`, and `contextIndex` for the place in `contextImages` or `index` for that of the option. Add `since` as `v`, because a new card uses the same ids again.

**Films and models.** An `image` can also be a film or a 3D model; its `kind` is then `film` or `model`, and without a `kind` it's an image. `decision-image` gives them with their own type and answers `Range` requests. With `still=1` it gives a film's still as a JPEG, whose size is the film's `size`. It needs `ffmpeg` on the thread's machine: without it `size` is null and the still a 404, as always for a model. For a film on the web no still is made.

**Recordings.** An `image` of the `kind` `recording` is something to listen to. It has two more fields: `name`, the file's name without its folder and ending, and `seconds`, how long it is, or null where that isn't known: without `ffprobe` on the thread's machine, or for a web address. Its `size` is null. Show the `name` of one in `contextImages`; for an option its `label` says enough. `decision-image` gives it with its own type and answers `Range` requests, and `still=1` is a 404. In `listDecisions` the entries of an item's `contextImages` have the same fields, and `recordings` has them for its `images`, one per option, with null for one that is no recording.

```json
{
  "image": "/x/Two glasses.m4a",
  "size": null,
  "kind": "recording",
  "name": "Two glasses",
  "seconds": 1.8
}
```

**Devices.** `devices` says where a loose end can be done: `iphone`, `ipad`, `mac`, `vision`, `watch` or `car`, and any one of them is enough. Empty means anywhere. The list is the same for all devices, under `entries` and `later`, so whoever shows or counts it leaves out what is for others. What is for the watch or the car is for the iPhone too. No number that the plugin itself returns includes loose ends. See [Devices](#devices).

**Links.** `links` says which words of `text` are a link, and `detailLinks` the same for `detail`: `at` and `length` count UTF-16 units, and `url` is https or http. They are in order and never overlap, there are four at most, and both lists are empty where there are none. Only entries of a decision card have any. The texts themselves are plain words, so they can be shown or read out as they are. See [Links on a card](#links-on-a-card).

```json
{
  "text": "Delete the expired invitation in Users and Access",
  "links": [{ "at": 33, "length": 16, "url": "https://appstoreconnect.apple.com/access/users" }]
}
```

**Quotes.** `quote` is the `text` as a Markdown quote, with its links in it and `> ` before each line. Put it above the user's words, with an empty line in between, in a message to the thread that is about the entry. With `done` or `handBack` on a loose end the plugin does that itself: `text` goes to the thread as one message, and `undoAnswer` takes back both. Without `text` nothing changes. A server without `quote` ignores the `text` there.

```text
> Delete the expired invitation in [Users and Access](https://appstoreconnect.apple.com/access/users)

Done: There were two, I deleted both.
```

After a hand-back it is `Please take care of this: ` and the words.

**Later.** `later` with an `until` puts one item of a decision card off: a question, a step or a loose end. The thread and the rest of its card stay where they are. Until then the item is under `later` instead of `entries`, also when the agent lists it again in the same words. `now` brings it back early. Anything else is put off by snoozing its thread.

**Holding.** `answerQueue` keeps an answer for `holdSeconds` (5 by default, at most 10) and returns its `answerId`; `undoAnswer` takes it back until it goes out. Every device sees it under `held` meanwhile. The first answer to an entry wins. Before sending, the entry is read again: if it was answered elsewhere, the held answer is dropped. Held answers survive a restart of the plugin. One that was just going out when the plugin stopped is not sent again; its entry shows up again if it is still open.

**Stands still.** A thread is `stuck` when its last message says that work is left ("I'll go on once the build is through", "I've snoozed until Monday") and, for 30 minutes, no thread in its family has run, asked you something, or had a snooze, an automation or a queued message to go on with. A message that leaves the next move to you doesn't count, and neither does a turn without a message. The phrases are English. If automations can't be read, nothing is called stuck.

**`waiting`.** The open threads below the one that asks, at any depth, that stand idle with work of their own left (their last message says so), ask nothing themselves and have no snooze, automation or queued message to wait for.

`short` is an agent's own label or a text of at most 32 characters, never a cut one, and otherwise null. `pulls` and `issues` add up the repositories your coordinators look after, without those you can only read; a coordinator's own row still counts them. `pulls.failing` counts drafts too, and `pulls.draftFailing` says how many, for a chart that has each pull request once. `pulls.passing` counts only the open ones whose checks passed: one whose checks still run, or that has none, is in neither. `mergedLastDay` has those merged in the 24 hours before GitHub was last read, once an hour. They come from the same requests as the other numbers, and are null while one of the repositories hasn't been read for them. `mergedLastHour` is null for now: once an hour is too coarse for it.

## Links on a card

An agent writes a link as in any message, in Markdown, in the text of a question, a next step, a loose end or the summary: `Delete the expired invitation in [Users and Access](https://appstoreconnect.apple.com/access/users)`. A bare web address is a link too. In the browser it opens in a new tab, and a click on it does nothing else on the card.

The plugin takes the Markdown out when the card is posted. From then on the text is plain words, and the links stand beside it. The messages to the agent, the queue, `short` and what is compared to find repeats all have the plain words; only a [quote](#the-queue) has the links again. `bb decisions queue` prints the address below the text.

**What a card is refused for.** Its agent is told why:

- An address that isn't https or http, such as `bb://`, `bbvision://`, `mailto:` or a file's path. So is one that isn't complete, that has a space in it or more than 2,048 characters.
- More than four links in one text.
- A link in an option of a question, whose words are sent back as the answer. It belongs in the question.
- A picture (`![words](address)`), and a link in the words of another one. Pictures go in `contextImages`.
- Too long a text. The limits of 200, 300 and 600 characters count the plain words only. A bare address is its own words, so it counts.

**How the text is read:**

- Only links are taken out. All other Markdown stays as it is written, such as `**`, and so do brackets with a backslash before them, which make no link. In the words of a link a backslash before a bracket goes.
- There are no links in code, so `` `[words](address)` `` stays as it is. That is also the way to write something that only looks like one.
- `[](address)` has its address as its words, and so has `<address>`. The title in `[words](address "title")` is left out.
- A bare address ends before punctuation that belongs to the sentence, and before a bracket that wasn't opened in it. Bare addresses of other kinds, such as `s3://bucket`, are words and no link.
- `url` is spelled as a browser does it: `https://example.com` becomes `https://example.com/`, and an umlaut is encoded.

**What an item is.** Only its plain words count: an item that gets a link, or another one, keeps its id in the queue, stays put off if it was, and doesn't come back once it is finished. Quotes in `looseEndDevices`, `notifyWhenDone`, `notRepeats` and `relistLooseEnds` match with or without the Markdown.

**Cards from before.** They are read the same way when they are listed, so an address in them is a link too, and nothing stored is changed for it. What would refuse a new card stays there as it was written, and of more than four links the first four work. An item keeps the id it had, even if its text had Markdown in it.

## The history of your decisions

`bb decisions history` lists every item that was on a decision card: its project and thread, its kind, the options and the recommendation, what you did, your words, and how long it took you. `--since` and `--until` take a day or a time. An item with an answer belongs to the time of its answer, any other to all the time it waited. Without an answer it says so, and is neither a yes nor a no. The last lines say how often you took the recommendation, in that time and before. An option with words after it counts as that option. `--json` has the same.

**What is kept, and how to clear it.** For 400 days, and 20,000 items at most: the texts of items and options, your answers (500 characters of each), the times, and the names of the thread and its project. It is kept for everyone, also with the weekly review off, in the plugin's database on bb's server and nowhere else. It stays when bb deletes the thread. What looks like a key or a password is taken out first, and pictures, recordings and other files are not kept. `bb decisions history purge --yes` deletes all of it, or with `--since` and `--until` a part.

**From before.** What was on cards before this was recorded is read back once, 45 seconds after the first start or when the history is first asked for, up to 10,000 calls and messages of each thread. Until that is through, `isComplete` is false. An item whose card is gone by then has no time until the answer.

A thread can have had a card although nothing is stored about it any more: it was cleared before finished items were remembered, or it was posted when the plugin still had another id. Such a thread is read if it was active in the last 400 days and has an answer to a card among its messages, or a card among its latest 100 calls. A loose end that was checked off there has no answer, since nothing tells.

An installation that read the past back before these threads were included does it once more after the update, unless its history is empty or something was deleted from it: nothing says then what you purged. `bb decisions history reread` does it by hand and says how many items it added. Both add what is missing and change nothing that is there. What you purge after the update stays out.

## Learned from decisions

Agents can learn from your answers what to recommend and what not to ask any more. Such rules are a part of bb's custom instructions, which every agent reads. The part stands between two marks, each on a line of its own, exactly like this:

```text
<!-- begin: learned from decisions -->
## Learned from decisions

- Recommend the smaller change.
<!-- end: learned from decisions -->
```

**What is changed.** Only what is between the marks, heading included. Everything around them stays as it is, to the last character. A part that you put there by hand is taken as the rules there are. Without marks, a new part is added at the end, and `restore` takes it away again without a trace. If a mark is missing, there twice, in the wrong order or not exactly as above, nothing is written, and the command says which line is wrong.

**How much fits.** 1,500 characters between the marks, or what you set. bb takes 4,096 for all of the instructions, so the rules get less if your own text leaves less. When they are full, a new rule has to take the place of an old one or be merged with it.

**Nothing without your yes.** `learned suggest` checks a new text and puts a question on the card of the thread it is run from. It says what is added, changed and dropped, as the plugin works it out, and has the whole new text to unfold; `listQueue` has all of that in `detail`. `learned apply` takes no text. It writes the text of that question, and only if:

- you answered it with the option "Use it". Any other words are a correction, also "Use it" with something after it, and so is anything said in the chat;
- it is the last suggestion, and it wasn't used yet;
- the instructions are still those it was made from, both your own text and the rules.

`learned restore` puts back what was between the marks before the last change, and a second time takes that back.

**The weekly review** is off until you turn on **Weekly review of decisions**. Then a bb automation of the Personal project, which you can see and pause, runs `bb decisions review-check` every full hour. That is a small script without an agent. On the day and at the time you chose, by the clock of bb's server, it starts a thread in Personal with your default model there, unless:

- fewer than 10 questions were answered since the last review. Next steps, loose ends and the review's own questions don't count. They add up over the weeks that are left out;
- the question of the last suggestion still waits on a card. A settled thread doesn't count as waiting.

If bb is off at that time, the review starts within the first hour that it is on again, and several missed weeks are one review. There is one at most for each date, also after a change of the day or if you turn it off and on. After turning it on, the next date is the first. If the thread can't be started, the next hour tries again.

The thread compares the week with the time before, and suggests at most one new text. If nothing is worth changing, it says so in one line. What it goes by is in [instructions/weekly-review.md](instructions/weekly-review.md); a setting replaces it with your own.

## Devices

An agent says in `looseEndDevices` which loose ends of its card can only be done on some kinds of device, with each one quoted as it lists it:

```json
{
  "looseEnds": ["Update the app in TestFlight", "Sign the CLA"],
  "looseEndDevices": [{ "item": "Update the app in TestFlight", "devices": ["iphone", "ipad"] }]
}
```

A card with a device that isn't known, or a quote that matches none of its loose ends, is refused, and the agent is told why. Questions and next steps have no devices, since they can be answered anywhere.

If the agent doesn't say, a loose end that clearly begins with its device has it by itself: "On your Mac, …", "On the iPhone, …", and the same for iPad, Vision Pro and watch, with "your" or "the" and a comma right after. This goes for cards that are open already too. The reply to the agent names these items, and an empty list of devices takes them back. "On your Mac, iPhone and iPad, …" isn't clear, so it shows everywhere, and nothing else in the text is looked at.

Devices don't make an item another one. It keeps its id in the queue, stays put off if it was, and doesn't come back once it is finished.

In a browser, the Decisions list shows what can be done on the device it is open on: a Mac, an iPhone or an iPad. What is for the watch or the car counts as for the iPhone too, since they go with it, but not the other way round. An iPad that says it is a Mac is told by its touch screen. On any other machine only what can be done anywhere is listed. A line at the end, such as "2 on other devices", unfolds the rest, to tick off what was done over there; it counts nowhere else. A thread's own card above its composer shows everything, with a small sign for each device.

## Since you last read it

`listSinceRead` takes up to 60 thread ids and says how much each did since you last read it, or since it began if you never did. `calls` counts the tools it called, and `bars` spreads them over 60 stretches of the time since, each as long. `work` has its commits and lines: commits written since then that no other branch of the remote has, and all that isn't committed yet, new files too. Lock files, snapshots and files that grew by more than 5,000 lines are left out. It's null without a Git repository. `bb decisions since-read` prints the numbers.

Of a thread's events, only the starts of calls are read, and only new ones the second time. A thread that went unread for long has its latest 4,000 or so. An answer is kept for 20 seconds. Git runs on the thread's own machine and takes no locks there.

## Up next

`listUpNext` returns what goes on and what comes, for a widget: the threads at work with when they began, when each is expected to be done and its colour (`running`, up to 8), the automations that start an agent next, each with its project's name (up to 12), and the snoozes that end next (up to 12). `omitted` counts the others, `active` all threads at work and `unread` the pieces of work with news. With a `coordinatorId` it's only what belongs to that coordinator, by the rule of the queue. Times are ISO 8601 in UTC. `automations` is null if they couldn't be read, and a `hue` if the colours couldn't be. It's the one that `covers` has. `bb decisions up-next` prints it.

It says what DoubbleVision says in its empty Inbox. [test/up-next-cases.json](test/up-next-cases.json) has the cases that both are tested with, so change them together. The rules for who works, what comes and who wakes are all here. Two are the app's to repeat, as they change while a widget shows: `expectedEnd` moves on with the clock, and snoozes that end around the same time are one mark, by the days of the reader's time zone.

It reads bb's list of open threads and its automations, and the plugin's own database. If an automation names an archived thread by its id, that thread's title is looked up. GitHub isn't asked.

## Covers

A cover is what an app draws a thread's header with: a colour, up to six small pictures, what it is written in, and when the thread worked. `listCovers` gives those of all open threads (cache tag `covers`), and each row of `listCoordinators` carries its own as `cover`. The record holds hashes only. A picture is at `picturePath` plus its hash and never changes, so it can be cached for good. With six pictures on each of 200 threads the list is 130 kB. The covers are read in the background, one thread at a time, 20 seconds after the plugin starts, after each turn and once an hour. Apps are told of new ones at most every 10 seconds, and at once when you choose one.

**Pictures.** One you chose comes first, then those you sent and those the agent showed you, the newest first, then those it looked at, those of the project's readme, and the larger ones in its repository. A file shown again is copied again, as it may have changed. Banners and plain grey pictures go last; badges, logos and icons are left out. `total` is how many the thread has, or null while older parts of it are unread.

**Colour.** `hue` is an OKLCH hue from 0 to 359; an app picks the lightness and chroma, so that text stays readable on it. A thread has it from its creation, from the name of its project, or its own in Personal, with neighbouring hues for the threads of one project. From then on it stays: neither a picture, a new name nor pinning changes it, only you do. Archived threads keep it when their pictures go. Threads from before that rule have the colour they showed then; `hueFrom` says where that came from.

**Languages.** `languages` has up to three, the largest first, each with its share from 0 to 1, for an app to draw a thread without a picture by. From the fifth changed file on it's what the thread changed, before that what its project consists of: the files Git keeps there, by size, read once a day on the project's machine. A language below a tenth is left out, and so are pictures, lock files and what others wrote. JSON, YAML and the like count only where there is nothing else. The names are those of `LANGUAGES` in `lib/covers-contract.ts`; related ones share a name, such as TypeScript with TSX. It's empty for a thread in Personal that changed nothing.

**By hand.** `setCover`, or `bb decisions cover <thread> --picture <file> --hue 210`. A picture leaves the hue as it is. `auto` goes back to the plugin's picture, or to the hue the thread had.

**What it keeps.** Copies are JPEG files with a longest side of 900 pixels, without the original's metadata, in the plugin's data folder:

| Limit                           | Value                                                                         |
| ------------------------------- | ----------------------------------------------------------------------------- |
| Pictures of a thread            | 6, and with a chosen one 7                                                    |
| All copies together             | 150 MB; the longest settled, then the longest quiet threads lose theirs first |
| After a thread is settled       | 90 days; with a deleted thread they go at once                                |
| Remembered pictures of a thread | 2000 names, without a copy                                                    |
| An original                     | 25 MB and 50 megapixels at most, 500 × 200 pixels at least                    |

**Reading them.** Files are read on the thread's machine, one at a time. PNG and JPEG need nothing else. For WebP, GIF, HEIC, AVIF and SVG the plugin uses `ffmpeg`, `rsvg-convert` or macOS's `sips` if they are there, for at most 10 seconds each, and leaves the picture out if not. The same goes for interlaced PNGs. A copy that fails, as on a busy machine, is tried again at once and then each hour, ten times in all. An SVG becomes pixels without loading anything it refers to. A picture on the web is only fetched when the project's readme shows it: over `https`, from public addresses, with at most 3 redirects, 10 MB and 10 seconds.

## States of projects

`listProjectStates` tells an app what bb's list of open threads doesn't. `archivedThreadUsedAt` is when something last happened in one of the project's archived threads, or null without any; when it was archived doesn't count. `isArchived` says whether the project's repository is archived on GitHub. It is read once a day, in the same question as the pictures.

## Pictures of projects

`listProjectPictures` gives an app's lists a small picture for each project (cache tag `project-pictures`): its `hash`, its size, and whether it is a `picture` or an `icon`. It comes from the same place as a cover's, `picturePath` plus the hash. A project without any is left out.

In this order: the social preview its repository's owner uploaded on GitHub (the one GitHub makes up by itself doesn't count), the first picture of the readme in the project's folder that isn't a badge, a logo, a banner or grey, and the icon of the repository's owner. A project without GitHub has its readme's or none.

They are found in the background, 40 seconds after the plugin starts and then as needed, looked at each hour. GitHub is asked through `gh` at most once a day for each repository, for up to 100 of them in one question, so private repositories work too. An owner's icon is loaded once for all projects. While GitHub or a machine doesn't answer, the pictures stay as they are, and it is asked again in the next hour. The same goes for a picture that doesn't load. Copies are JPEG files with a short side of 200 pixels and a long one of at most 600; a see-through logo gets a white ground, or a dark one if it is drawn in white. All else is as with covers.

## Settings

Under **Settings → Plugins → Decisions**. The ones Decisions adds to GTD Sidebar's:

| Setting                                                          | Default       | Effect                                                                                                                                                                                                                 |
| ---------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Let agents post decision cards (`agentDecisionCards`)            | Off           | Offers `post_decision_card`, and `set_coordinator_status` to coordinators.                                                                                                                                             |
| Decisions: idle minutes (`decisionIdleMinutes`)                  | 30            | How long an unread turn without a card waits before it joins the Decisions list.                                                                                                                                       |
| Coordinator status lines (`coordinatorStatusModel`)              | `off`         | `claude-haiku` rewrites a coordinator's last message into its status line with Claude Code's smallest model on the bb server's machine (no tools, settings or saved session). `off` uses the message's first sentence. |
| Names of rising topics (`topicNames`)                            | `off`         | `claude-haiku` has Claude Code's smallest model name them, from up to 12 titles of each new topic and the names of its projects. `off` uses words that the titles share, and nothing leaves the bb server's machine.   |
| Brief for new coordinators (`coordinatorBrief`)                  | Empty         | What `coordinator-brief` and `coordinatorSetup` give instead of the built-in brief. `{{project}}`, `{{projectId}}` and `{{repository}}` are filled in.                                                                 |
| Hourly reminder for coordinators (`coordinatorReminder`)         | Empty         | What the check sends instead of the built-in reminder. `{{projects}}` and `{{snoozeMinutes}}` are filled in.                                                                                                           |
| Weekly review of decisions (`weeklyReview`)                      | Off           | Once a week, a thread reads your answers and suggests an update of the [learned rules](#learned-from-decisions).                                                                                                       |
| Weekly review: day, time (`weeklyReviewDay`, `weeklyReviewTime`) | Monday, 08:00 | When it starts, by the clock of bb's server.                                                                                                                                                                           |
| Learned rules: most characters (`learnedRulesLimit`)             | 1500          | From 200 on. Less if your own text leaves less of the 4,096.                                                                                                                                                           |
| Prompt for the weekly review (`weeklyReviewPrompt`)              | Empty         | What the thread gets instead of the built-in prompt. `{{since}}`, `{{until}}`, `{{answers}}` and `{{limit}}` are filled in.                                                                                            |

Coordinator rows read GitHub through the `gh` CLI on the bb server once an hour. A **Personal** coordinator covers Personal and every project without its own coordinator. Its open count and 14-day sparkline include both top-level threads and subthreads. Each thread counts toward its own project, whoever started it. Assigning a coordinator to a project removes that project's entire history from the Personal row.

The Personal row groups distinct PRs linked to threads archived in the last 14 days by their current GitHub state (open, draft, merged or closed without merging). Hover over the badges for the total. Decisions checks GitHub PR links in each thread's last report and PRs opened on its saved branch during the thread's lifetime. A link can refer to a PR someone else opened. The yellow `? N` counts unanswered questions on the coordinator and open threads in its scope, including individual questions in a group.

Other projects without a GitHub repository show the coordinator's direct workers across projects. Both kinds of thread sparkline show the daily median time from creation to archive. Pinned coordinators keep their details in **Pinned**.

A coordinator that looks after several projects can show all of them. `bb decisions coordinator <thread> --projects <list>` takes bb project ids, project names and GitHub `owner/repo` slugs, separated by commas; a repository needs no bb project of its own. The list replaces the thread's own project, so name that one too if it should count. Issues and PRs are added up, and the sparkline and drain estimate are worked out over the work of all the projects together. Renovate's Dependency Dashboard issue is left out of all of these numbers, since nobody can resolve it. A repository counts once even when two listed projects share it. Hover over the counts for the numbers per project. A yellow `!` means some project is not in the total, and the tooltip says which and why: a repository that stops answering keeps its last numbers for a day, marked with their age. Without `--projects` the command shows the list, and `--projects auto` clears it. Listed projects no longer belong to the Personal row.

## Develop

```sh
bun install
bun run typecheck
bun run test        # needs Node 22.6+
bun run lint
bb plugin build .
bb plugin install ./   # a local path source: edit, build, `bb plugin reload decisions`
```

`vendor/` holds the parts of `@bb-plugins/ui`, `@bb-plugins/instructions` and `@bb-plugins/testing` this plugin uses, copied from [smsunarto/bb-plugins](https://github.com/smsunarto/bb-plugins) so the repository builds on its own.

## Credits

The sidebar is Scott Sunarto's GTD Sidebar from [smsunarto/bb-plugins](https://github.com/smsunarto/bb-plugins), itself forked from bb's `t3sidebar` example; this repository keeps its history. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [docs/GTD_SIDEBAR.md#credits](docs/GTD_SIDEBAR.md#credits). MIT licensed.
