# @ai-ecoverse/bb-plugin-decisions

## Unreleased

- The history of decisions also finds older cards of threads that have nothing stored about
  them any more: those whose card was cleared before finished items were remembered, and
  those from when the plugin had another id. It looks for them once after the update, adds
  what is missing and leaves the rest as it is. `bb decisions history reread` does it again
  by hand and says how many items it added. What you purge from now on stays out. Where the
  history is empty or you purged some of it before, only the command looks for them.
- `bb decisions history` lists every item of the decision cards with its project, thread,
  options and recommendation, what you said and how long it took you, and counts how often
  you took the recommendation, in a time and before. An item without an answer says so. The
  history is kept for everyone from this update on, for 400 days and 20,000 items at most,
  on bb's server only, and it stays when a thread is deleted. What the threads still have
  from before is read back once. Keys and passwords are taken out, and pictures and other
  files are not kept. `bb decisions history purge` deletes it.
- A weekly review of your decisions, off by default. Once a week, on Monday at 8:00 unless
  you choose another time, a thread reads what you said on decision cards and suggests an
  update of the rules learned from it. A small script decides first: with fewer than 10 newly
  answered questions there is no thread that week. The prompt can be replaced in the settings.
- The learned rules are a part of bb's custom instructions between two marks, 1,500
  characters at most by default. `bb decisions learned suggest` asks you on a card that says
  what is added, changed and dropped, with the whole new text to unfold. Only "Use it" there
  lets `bb decisions learned apply` write it, and what you wrote around the marks stays as it
  is. `bb decisions learned restore` brings the former rules back. Until you say yes to a
  first text there are none.
- Words can go along when a loose end is checked off or handed back: `answerQueue` and
  `bb decisions answer` take them as `text`. The agent gets one message, the item as a quote
  with its links, then "Done: …" or "Please take care of this: …" with the words, and undo
  takes back both. Until now the words were dropped. Each entry of `listQueue` has its text in
  that form as `quote`, for the Audio plugin.
- Decision cards also take recordings (wav, mp3, m4a, aac, caf, aif, aiff, flac), up to 32 MB
  each, wherever they take pictures. One has a play button, its name, which is that of its
  file, and its length. When the options are sounds, each can be played without choosing it,
  and only one plays at a time. `listQueue` calls them `recording` in `kind`, with `name` and
  `seconds`, and `decision-image` serves them like films, for DoubbleVision.
- A "?" or "#" in the name of a card's file no longer hides its ending, as in "Take #2.wav".
- Questions, next steps, loose ends and the summary of a decision card can have links, written
  in Markdown: "Review [PR 12](https://…)". A bare web address is one too, also on cards that
  are open already. On the page the words open in a new tab, and a click on them does nothing
  else. Everywhere else the text is plain words: `listQueue` has the links beside it as `links`
  and `detailLinks`, the cards of `listDecisions` as `links` and `summaryLinks`, for
  DoubbleVision. Only https and http work; any other address refuses the card, and so does a
  link in an option. Lengths, ids and repeats go by the plain words.
- A loose end can say which devices it can be done on. Agents name them in the new
  `looseEndDevices` of `post_decision_card`, and one that begins with "On your Mac, …" or
  "On the iPhone, …" has its device by itself, also on cards that are open already. The
  Decisions list shows what is for the device it is open on and folds the others into
  "2 on other devices" at its end. What is for the watch or the car is for the iPhone too,
  as in DoubbleVision. A thread's card shows all, with a small sign of the device.
  `listQueue` and the cards' items have them as `devices`, for DoubbleVision.
- On a phone the Decisions list ends above the composer's fade, which hid its last line.
- Decision cards also take short films (mp4, m4v, mov, webm) and 3D models (glb, stl, usdz),
  up to 32 MB each, wherever they take pictures. A film plays in the card with the browser's
  controls and a model turns with the pointer; nothing moves by itself. `listQueue` calls them
  `film` and `model` in `kind`, and `decision-image` answers `Range` requests and has a film's
  still with `still=1`.
- `listCovers`, `listQueue` and `bb decisions cover` say which languages a thread is written
  in: those of the files it changed, or its project's until it changed five. DoubbleVision
  draws threads without a picture by them. Open threads are read once more for this after
  the update.
- `listIssues` and `bb decisions issues` go by the `origin` a project's checkout has now. bb
  keeps the address from when the project was made, so a project that moved to a fork since
  had the issues of the upstream.
- `listSinceRead` and `bb decisions since-read` say how much a thread did since you last read
  it: the calls it made, spread over the time since, its commits, and the lines it added and
  removed, also those not committed yet. DoubbleVision sizes the tiles of threads at work by it.
- `listUpNext` says what the project of each automation is called (`projectName`), and has the
  title of an archived thread that an automation names, where it said "thread".
- `listQueue` has the colour, the thumbnail and the creation date of each thread that waits,
  and of its coordinator, so that widgets and a watch show a thread as the app does.
- `listUpNext` and `bb decisions up-next` say what goes on and what comes, small enough for
  a widget: the threads at work with their colour and expected end, the next automations
  that start an agent, the next snoozes to end, and how many threads work or have news.
- `listQueue` says how many drafts have failing checks (`pulls.draftFailing`), and so do
  coordinators' metrics (`prDraftFailing`), since they are in both numbers.
- `listQueue` also counts the open pull requests whose checks passed (`pulls.passing`) and
  those merged in the last 24 hours (`mergedLastDay`), and so do coordinators' metrics
  (`prPassing`, `prMergedLastDay`). They come from what GitHub is asked anyway, once an
  hour. Until the first reading after the update they are null.
- A thread's cover has `createdAt`, when the thread was created. DoubbleVision gives new
  threads more textures. Older ones keep theirs until it draws them by their languages.
- A thread has its colour from its creation, and only you change it. Before, it came from
  the name at first, then from a picture, and a pinned coordinator had another one for as
  long as it was pinned. Threads that exist keep the colour they show now.
- `listIssues` and `bb decisions issues` list the open issues of a project's repository, the
  latest news first. A fork without issues of its own has those of its parent.
- `listProjectStates` tells an app when each project was last used, also if all its threads
  are archived by now, and whether its repository is archived on GitHub. That comes with
  the daily question for the projects' pictures, without a call more.
- `listWords` gives an app the words that several of your threads use, such as "cdp", so
  that its keyboard doesn't correct them. They are found once an hour along with the
  topics. `bb decisions words` prints them.
- An agent can ask to be told when you check off a loose end: it quotes the item in
  `notifyWhenDone` of `post_decision_card` and gets a message when you check it off, or
  uncheck it again. Other loose ends are still checked off silently.
- The totals of open issues and pull requests in the queue, and the backlog of
  `listWork`, leave out repositories you can only read, such as the upstream of a fork.
  The row of a coordinator that looks after one still counts them.
- A question on a decision card can show pictures of what it is about above its
  answers, such as the screens to approve: up to four files or web addresses, as
  `contextImages`. Until now a card took pictures only as answers, one for each.
  Agents are told to attach them when they ask you to approve something visual, and
  the queue passes them on to apps.
- Shorter texts in the settings and in what the plugin says when something is no longer
  open or a search is incomplete. The public address for GitHub webhooks has to be one
  of your own: bb connect addresses (`*.getbb.app`) can't receive them.
- Covers go along with their threads: the newest picture you sent or the agent showed
  comes first, and a file shown again is copied again. Before, the first picture stayed
  in front for good, and yours always came before the agent's. The colour still stays.
- `searchWork` says whether an open pull request waits in GitHub's merge queue
  (`inMergeQueue`) and why an issue was closed (`reason`: `completed` or
  `not_planned`), and `bb decisions search` prints both.
- `listWork` says when every issue, pull request and thread of the last week opened and
  was finished, and which coordinator looks after it, for an app to draw the backlog
  from. It comes from the hourly reading of GitHub, without a call more, and is made for
  slow connections: 3,500 items take about 30 KB, and an app that has the latest is
  told so. Renovate's pull requests and dashboards are left out.
- `listProjectPictures` gives each project a small picture for an app's lists: the
  social preview of its GitHub repository, else the first picture of its readme, else
  the icon of the repository's owner. GitHub is asked once a day, for all repositories
  together.
- Rising topics and search suggestions, for an app's search screen. `listTopics` says
  what you work on more this week than in the four weeks before, each topic with its
  threads. `suggestSearch` completes what is typed, with topics and with phrases that
  several threads share. From a terminal: `bb decisions topics` and
  `bb decisions suggest "<letters>"`. Both are found once an hour on the bb server's
  own machine, from titles, first messages and what you typed, and topics are named
  with words of their titles. A setting that is off by default has Claude Code's
  smallest model name them, for which it sends titles to Claude.
- Covers: a colour and up to six small pictures for each thread, for apps to draw its
  header with. The pictures are those you sent, those the agent showed or looked at,
  and those of the project's readme; the colour comes from them, or from the name.
  Pinned coordinators get colours that can be told apart. `listCovers` lists them,
  each coordinator row has its own as `cover`, and `setCover` or
  `bb decisions cover <thread> --picture <file> --hue <0-359>` chooses them by hand.
- A question of a worker stays in the queue while its coordinator snoozes itself.
  The snooze takes the workers along, and the queue took that for a snooze of the
  user's.
- Start a coordinator in one go: `bb decisions coordinator <thread> --start` marks
  the thread, names it "<project> Coordinator" and sets up an hourly check, a bb
  automation of its own that can be paused. `bb decisions coordinator-brief
  [<project>]` prints the brief to start it with, and an app uses
  `coordinatorSetup` and `startCoordinator`. The check reminds the coordinator of
  its rounds when people did something in its GitHub repositories or a worker is in
  trouble, and once a day otherwise. It leaves a coordinator alone that is at work
  or was within the hour, and ends with the thread. Two settings replace the brief
  and the reminder.
- `listCoordinators` says which bb projects each coordinator looks after
  (`projectIds`).
- Words typed about a next step reach the agent with the step they are about, and
  the step leaves the queue. Until now the agent got the bare words, and the step
  came back as if nothing had been said. The agent may offer it again.
- `listCoordinators` names each coordinator (`title`) and says whether it or one of
  its workers is at work (`isWorking`), by the same rule as the queue's count. An app
  can list them without loading all threads.
- One item of a decision card can be put off until a time, without snoozing its
  thread: `answerQueue` takes `later` with `until`, and from a terminal it is
  `bb decisions answer <entry> --action later --until <time>`. The queue lists
  such items under `later`, and the card shows them with a way to bring them back.
- A next step on a decision card can be dismissed: the agent is told to leave it
  until you ask for it. Until now the card only had "Run".
- Find pull requests and issues of your projects' repositories by title or number,
  with their state, their checks and the thread that works on each:
  `bb decisions search "<words>"`, or `searchWork` for an app. Projects
  with open threads are searched first, and the answer doesn't wait long for the
  others: it says when a part is missing.
- One queue for everything that waits for you, in the same order on every device:
  threads that failed or stand still, questions, secrets, approvals and plans,
  next steps to start, and things only you can do. An answer is held on the server
  for 5 seconds and can be taken back until it goes out, from any device; a held
  answer survives a restart of the plugin and is never sent twice. Commands can be
  allowed or refused, and a plan can be started or sent back with a wish. Clients
  use `listQueue`, `answerQueue` and `undoAnswer`; from a terminal it is
  `bb decisions queue`, `answer` and `undo`. The Decisions list stays as it was.
- The queue says when a thread **stands still**: its last message leaves work open,
  and for 30 minutes nothing in its family ran, asked, or had a time to go on.
- A coordinator that looks after several projects shows them all in its row:
  `bb decisions coordinator [<threadId>] --projects "Alpha,example-org/beta"`
  takes bb project ids, project names and GitHub repositories, with or without a
  bb project. Counts are added up, and the sparkline and drain estimate are
  worked out over all the projects' work together. The tooltip lists each
  project's numbers; a yellow `!` says a project is missing from the total. A
  repository counts once, and is read once an hour however many rows list it.
  `--projects auto` clears the list. Rows without one stay as they were.
- A card that lists something you already finished is rejected, and the agent is
  told what you did and when. That covers loose ends you checked off, questions
  you answered, steps you ran and items you handed back, in the last 30 days and
  in similar words. The agent leaves the item out, or confirms with `notRepeats`
  (or `relistLooseEnds`) that it is different or has to be done again; posting the
  same items again unchanged also lists them. Nothing is checked off silently any
  more, items that are still open are never rejected, and unchecking a loose end
  forgets it. The comparison is by shared words, on your machine.
- The Decisions list ends with a **Snoozed** count: how many threads are parked
  and when the next one wakes, alongside the decisions rather than among them.
  A snoozed family counts once. `bb decisions snooze` reports the same tally.
- Coordinator rows keep their height during status updates. Personal keeps
  showing known PR counts while GitHub refreshes them.
- Personal coordinators now show open questions and distinct PRs linked to
  threads archived in the last 14 days, grouped by PR state. They cover roots
  and children in Personal and projects without their own coordinator. Their
  sparkline shows time to archive. Other coordinators without a GitHub repository
  show their archived workers. Isolated days appear as dots. A coordinator
  without a report shows **No status yet**.
- Coordinators that snooze themselves fold into the shelved group, now called
  **More Coordinators**, unless they have an open question.
- Root thread rows and thread menus offer **Make coordinator** / **Not a
  coordinator**, the same override as `bb decisions coordinator --set`.
- Coordinator rows show their open questions as a yellow `? N`.
- The Coordinators shelf sorts hardest first: open issues, PRs and threads
  blended with the last week's median time to resolution.
- The README has screenshots.
- With **Let agents name threads**, a coordinator keeps its own title and may
  rename the other threads in its project with
  `bb decisions rename <threadId> --title "<title>"`. It cannot rename itself
  or threads in other projects.

## 0.1.0

Forked from GTD Sidebar 0.6.0 (smsunarto/bb-plugins) as its own plugin, `decisions`.

### Minor Changes

- A Decisions section on the homepage lists the threads that need you:
  failures (Retry, Dismiss), open questions answered in place, decision
  cards, turns that stopped mid-task (Continue), and unread turns idle past
  a threshold. The selected project's decisions come first, then every
  other project. The same list opens as "Decision inbox" from the right
  panel's New tab, and a thread's open card shows in the context row above
  its composer.
- A `post_decision_card` agent tool (setting "Let agents post decision
  cards", off by default) puts questions, next steps and loose ends on a
  card. Answers, Run and Hand back reach the agent as messages. A question
  may carry one image per option, drawn as a gallery with a full-size viewer.
- Long-lived coordinator threads are found from their behaviour (age,
  dispatched workers, turns started by automations and wakes) and share the
  Captains shelf as "Coordinators". Each row shows open, draft and failing
  PRs, open issues with a drain estimate, a 14-day median time-to-resolution
  sparkline, and a status line from `set_coordinator_status` or, optionally,
  Claude Haiku. Quiet coordinators fold into Shelved; a pinned one stays on
  Pinned. `bb decisions coordinator <thread> [--set on|off|auto]` explains
  or overrides the verdict.

### Patch Changes

- A coordinator's folded row no longer shows a worker's unread turn, which
  opening the coordinator could never clear.

- Captains hidden with Captain's Hide menu item move to a Shelved group at
  the bottom of the Captains shelf, folded by default; unfold it to see and
  open them. A hidden Captain with a Needs you item stays in the main list
  until it clears. The list draws from this browser's copy of Captain's
  `hiddenCaptains` answer until the answer lands, so nothing jumps at first
  paint.

### Patch Changes

- A folded shelf's header shows only its name, such as `SlopCop` instead
  of `SlopCop (13)`. Screen readers still hear the count, and a folded
  shelf with asks keeps its needs-you badge. A shelf name too long for the
  sidebar ends in an ellipsis instead of wrapping.

- Renaming a thread in place no longer saves or cancels on the Enter or
  Escape that confirms a Chinese, Japanese or Korean input-method candidate
  in Safari, which sends that key after composition ends. Ported from bb
  desktop-v0.51.0 (get-bb/bb#7793).

- Double-clicking a row no longer opens its inline rename, so clicking the
  open thread's row again, or clicking twice, only opens it. Rename stays in
  the row's right-click menu (Shift+F10 from the keyboard).

- On a phone, New thread and Settle move from icon buttons in the open
  thread's header into the header's "…" menu, as its rows after bb's "Open
  workspace in …" rows, and the "…" menu shows again. They are bb 0.48's
  header thread actions (`placement: "header"`) in place of the retired
  `experimental_threadHeaderAction` slot, which logged a warning on every
  reload. Settle shows only while the inbox is mounted and the thread can
  settle; elsewhere bb's own Archive row stays. The desktop header is
  unchanged.
- bb 0.51 cleanups: the list no longer reads the host's deprecated
  `searchQuery` (bb always passes `""`; the quick palette owns thread search),
  hidden Review and Arena worker lists are read 500 rows a page instead of
  unbounded, and "GTD Sidebar: settle thread" registers through
  `app.commands.register` instead of the deprecated `commandPaletteAction`.
  No visible change.
- Settling a plain thread moves its row to Settled as soon as bb's archive
  request goes out. Before anything is drawn, the sidebar reads bb's
  "confirm before archiving" setting and asks bb whether anything follows
  the thread into the archive: children (hidden ones included), threads
  sourced from it, or its archive cascade. Only with confirmation off and
  nothing following does it settle the thread itself; every other settle,
  and the open thread, runs bb's own Archive as before. While a request for
  a thread is on its way, its Settle and Un-settle wait. A failed or lost
  answer is checked against bb, and the row shows what bb reports. "Thread
  archived" offers Undo only when this window's request archived the
  thread, and Undo restores every thread bb archived with it.
- Background agents no longer rename threads. Codex's memory-consolidation
  agent renamed threads to "Consolidate agent memories" after their turn
  ended. A thread's agent now renames it only while a turn runs, once per
  request, and the naming instruction addresses only the agent answering the
  user.

- Threads are now named by their own agent. Each root thread's agent sets the
  title with one `bb gtd-sidebar rename --title "<title>"` call on its first
  request, and again only when the work clearly changes direction. Its
  instructions carry the title rules and the project's naming rules, so it
  looks nothing up first. GTD no longer runs Codex on prompts to name threads,
  so automatic naming needs no Codex login. The setting is now **Let agents
  name threads**.

- Thread naming now follows your project naming rules reliably. The prompt
  used to list them among the thread content it marked as data to ignore; they
  now come first, with the naming rules, and each part of the thread content
  sits in its own tag. Titles write identifiers and ticket IDs as they appear,
  put a ticket ID first, and use the language of the request.

- The thread list shares one right-click menu and one touch sheet between its
  rows instead of mounting a menu per row. A row no longer adds a document key
  listener (one per row on desktop, two on a phone), so typing anywhere in bb
  no longer runs a handler for every thread in view.

- A right-clicked row stays highlighted while its menu is open, and the menu
  scrolls inside a window too short to hold it.

- The phone's long-press sheet opens beside the row with room for all its
  actions: below a row in the top half of the screen, above one in the bottom
  half, and on a short screen the row slides to make room before the sheet
  has to scroll. The lifted row is the row itself, other plugins' badges
  included. One blur now sits behind the sheet instead of two stacked.

- On a tablet, holding a row for half a second opens its menu, at iOS's timing
  instead of the previous 700 ms.

- Other plugins' row badges draw as chips under the title, and the card no
  longer draws its own pull request number beside the title, so a pull request
  shows once, through GitHub PR Status's badge.

- The machine menu opens and closes instantly, without animation.

- Switching between the Code and Bots tabs shows their groups at once instead of
  sliding each one in.

- The machine menu lists only persistent machines bb still knows. Threads on
  deleted machines no longer add a `host_…` entry each, and disposable
  sandboxes such as Boat stay out of the menu.

- A title the auto-namer is still writing uses bb's own working sweep, which
  the browser animates off the main thread. The old shimmer repainted on the
  main thread every frame and stalled whenever bb was busy, such as during a
  thread switch. With reduced motion on, the title dims instead of sweeping.

### Minor Changes

- GTD Sidebar now draws bb's navigation, Search included, as a list above the
  thread list: 28px rows of an icon and a label, in the order bb gives them,
  with hidden items under More and Customize navigation choosing which rows
  show. On phones the rows are 44px and scroll within about 40% of the drawer
  while More stays pinned below them, leaving the rest to the threads. The
  drawer opens with the current row in view.

- Add a Bots shelf above Next Action while the separate Bots plugin is enabled:
  each bot is a group of its conversations drawn as GTD cards. Thread menus gain
  Fork and New conversation in worktree for bot conversations. Bots, their CLI
  (`bb bots`), tools, and Info rows live in the Bots plugin, which imports the bots
  GTD stored before the split.
- Keep GTD's own inbox look and motion on bb 0.48.1's plugin backend. Requires bb
  0.48.1. Family folds move to this plugin's `expandedThreads` preference, so they
  follow every open window but no longer bb's built-in Thread list. Dropping a row
  onto another re-parents it through bb's SDK, with the same checks as before.
- Shelf headers drop their chevron; the folded count marks a folded shelf, and the
  divider runs to the row's edge.
- A tall group, such as a large project on the Settled shelf, slides open and
  closed only across the part of the list on screen, instead of jumping hundreds
  of pixels a frame. A slide that long lands in about 180ms, so its rows show up
  about as fast as before. Closed from its pinned header, the rows on screen hold
  still while the part scrolled past drops away, and scrolling during an opening
  slide shows the whole group at once.
- Opening a shelf or group slides and fades its threads in over 200ms instead of
  350ms, so they read about 75ms sooner after the click. Closing keeps its pace.

- Every thread row is one line. The two-line card is gone, along with the
  **Compact thread rows** and **Show agent icons** settings it needed. Project,
  branch and agent show in the row's hover details.

- Choose visible machines from a persistent checkbox menu. Use **Only** to focus
  one machine or **All machines** to reset; open windows stay in sync. New
  machines and threads without a known host remain visible.

- Remove Cursor Projects coordination, its sidebar rail and panels, shared-context
  tools, and subscriptions. Native threads remain in the ordinary inbox.

- Restore bb's native thread actions in the desktop right-click menu. Settle and
  Snooze stay first, and Archive stays excluded. Add Open in split, Copy thread
  link, Mark read/unread, and Rename alongside Pin and Delete.
- Every shelf now groups its threads by project once more than one project is in
  view. A 32px header names the project, folds the group, and shows
  `needs-you / total` while folded; hovering it reveals a new-thread button for
  that project. Shelf headers stick while their rows scroll. The repo
  chip is gone from every row: the project lives in the group header (and on a
  card's second line), and a remote thread leads with its machine's globe
  instead. Pinned threads keep their own shelf above Next Action, grouped like the
  rest.
- Shelves now order by arrival instead of last update. A thread enters Pinned,
  Next Action, or Waiting at the top when it lands there and holds its place
  while it stays: a turn starting, a read, a rename, or subthread activity no
  longer reshuffles the list. Snoozed sorts by when you snoozed it and Settled
  by when it settled, both newest first.
- Project groups follow bb's own project order in every shelf, with the personal
  project last, so the same project sits in the same slot everywhere. A group
  header's right-click menu gains **Move up** and **Move down**, which reorder
  the project in bb itself rather than in the plugin.
- The Pinned shelf now follows bb's own pinned order — the same order the
  built-in sidebar drags by — instead of an arrival stamp. A pin moved in either
  sidebar ranks identically in both, and the shelf re-reads it when bb reports a
  pin change. Rows hold their arrival place only until bb's pin keys load.
- Settle is now bb's archive. The check button, the card menu, and a new
  **GTD Sidebar: settle thread** row in bb's quick palette archive the thread, and
  bb's Undo toast brings it back. The Settled shelf is now a view of bb's archive:
  it lists every thread archived in the last 24 hours, however it was archived, and
  un-settle unarchives it in bb. The automatic un-settle on new activity is gone;
  lifecycle rows without a snooze are removed on the next start.

- Folding a family now writes the `collapsedThreads` preference of bb's
  built-in Thread list plugin instead of session state, so a fold made here
  shows in bb's built-in sidebar, a fold made there shows here within a few
  seconds, and both survive a reload. Folded project groups stay session
  state: bb has no per-shelf project key.
- Drag a row onto another row to nest it there, or onto a project group header
  to lift it back to the top level. The drop is bb's own parent change
  (`threads.update({ parentThreadId })`), so bb's sidebar follows it, and a
  folded family opens to show what just landed in it. A row cannot drop onto
  itself, its current parent, its own descendants, or a thread in another
  project; the backend refuses the same cases. Space, the arrows, and Escape
  drive the same move from the keyboard. bb's drag-to-split keeps every drag
  that leaves the sidebar. Built on dnd-kit. Desktop only.
- Drag a project group header onto another group in the same shelf to reorder
  its project: the group lands where it was dropped, the shelves draw the move
  at once, and bb's own `reorderProject` write makes it real — so every shelf
  and `bb project list` agree on the new order, and a project with no rows in
  view is jumped identically from every shelf. The personal project's group
  never drags and nothing lands after it. The header's **Move up**/**Move
  down** menu stays as the keyboard path. The drag shares the row-nesting
  context, discriminated by payload kind, so a group can never read as a
  thread and a thread can never reorder a project. Desktop only.

### Patch Changes

- A thread asking you something, such as an Ask User Question card or a
  permission approval, now sits at the top of Pinned for as long as it asks,
  ahead of the threads you pinned. Once you answer it goes back to its usual
  shelf. A subthread that asks brings its family along.
- A new **Let threads snooze themselves** setting gives agents a
  `snooze_this_thread` tool. An agent waiting on CI, a review, or another
  person can snooze its own thread until a time, for some minutes, or until the
  one-click snooze's adaptive wake time, and can watch a pull request to come
  back sooner. The snooze starts when the agent's turn ends, so the turn's own
  last message does not wake it. Off by default; it applies from each thread's
  next session. When the snooze runs out, the agent gets a new turn
  to check on what it was waiting for, unless the user or a pull request
  change brought the thread back first.
- Every active row, a working one in Waiting included, now shows a **Pin**
  (or **Unpin**) button on hover beside Snooze and Settle. It is bb's own pin,
  the same as the menu's. With the Thread limit plugin, pinning is also how a
  thread's turns skip the concurrency limit.
- A thread whose only live work is background commands leaves Waiting once
  every one of them has run for 30 minutes. A dev server, a watcher, or a
  poll no longer holds its thread in Waiting until it exits; the thread moves
  to Next Action and can be snoozed, and its row still shows the command
  running. A newer command, a turn, a workflow, a background agent, a plan,
  or a goal keeps it in Waiting as before.
- The one-click snooze shows the same "Snoozed until …" toast with **Undo** as
  a preset snooze, with the wake time the backoff ladder picked.
- Snoozing a parent now parks its non-fork descendants together. Quick snooze
  applies the same adaptive backoff step and wake time to the family; waking it
  clears their snoozes together.
- Folds work again on bb 0.46, which moved the fold list out of bb's
  `sidebar.collapsedThreads` UI preference. Reading the old key failed every
  fold read and write, so folds did not persist and every window retried the
  read after any UI preference change. With Thread list turned off, families
  keep the folds read earlier in the same session, and the backend checks
  Thread list less often, down to every 30 s, until it answers again.
- Snooze, Wake, and the snooze toast's **Undo** now move the thread and its
  subthreads on the click instead of after a backend round trip and a re-read.
  Writes reach the backend in the order they were made, and a failed write
  puts the family back and says why.
- Hidden Review and Arena worker changes now share one read per 250ms instead
  of one read each, at most 1 s behind a steady stream of changes, and only a
  reconnect re-reads on a connection change.

- The machine globe, and the machine name on a card's second line, now mark
  only threads on another machine. An empty **Local machine** setting means
  bb's primary host, so a single-machine sidebar shows no globes.
- The open thread is now the only row that looks selected. It takes bb's
  selection layer (`--state-active`), and hovered rows share the project
  header's hover fill. Pressing the open row on touch, lifting it into the
  long-press menu, or dragging a thread onto it keeps its selection.
- A long-pressed card on touch now lifts above the menu's scrim instead of
  vanishing while the menu is open.
- The long-press sheet now takes the theme's popover and hairline colours, so a
  dark bb on a light OS no longer draws a white sheet. It keeps clear of the
  notch and home indicator, widens to fit its longest label, shows a fill under
  a pressed item, and fades instead of zooming under Reduce Motion.
- Snooze and Settle now appear on hover or keyboard focus only. A click, or a
  tap on a tablet, no longer leaves them showing over the row's status. Touch
  reaches them through the row's menu. A card's second line stays visible while
  they show. A parked row's restore button replaces its status instead of
  drawing over it, and Wake now uses the menu's alarm-clock icon.
- Every shelf header is now a heading, so screen readers can jump to Waiting,
  Snoozed, and Settled. Shelf chevrons point down when open and right when
  folded, like other disclosures. All shelf rules end on the same edge, and
  touch shelf headers are 40px tall.
- A two-line card's fold chevron now sits on its title line instead of between
  the title and the second line.
- A tapped project header on a touch screen no longer stays tinted, and a press
  fills the header or its **+** while the finger is down. Keyboard focus on a
  folded header shows its fold chevron, and screen readers hear its count as
  "5 threads, 2 need you" instead of "2 / 5".
- The project scope picker's chevron now sits beside its label, with the
  machine picker at the right edge. A long project name ends in an ellipsis.
  Both pickers show a focus ring under keyboard focus but not after a mouse
  pick, stay filled while open, and have 40px items on phones.
- On a phone, nested Snoozed and Settled rows now step in 16px per level like
  cards, so a title clears its fold chevron and a family keeps its columns when
  it moves between shelves.
- A touch press now tints its row after 100ms, so a scroll flick no longer
  flashes the row under the finger. Holding a row no longer brings up iOS's link
  callout, and the long-press menu lifts a copy that keeps the row's chevron,
  title, status, and restore button in place.
- Renaming a thread on a phone no longer zooms the page, and phone rows draw
  their age labels in a readable tint instead of a faint ghost.
- Screen readers now hear a row's status, age, or wake time after its title,
  and "Unread response" only once. An open Snoozed or Settled thread is marked
  as the current page, like an open card.
- Shift+F10 or the Menu key opens a focused row's or project header's
  right-click menu, so pin, rename, delete, and **Move up**/**Move down** have
  a keyboard path on macOS too.
- A project header's right-click menu now draws on the same translucent,
  blurred surface as a thread's. Both menus take their rim from the theme's
  border colour.
- Snoozing a thread now shows a toast with its wake time, "Snoozed until
  tomorrow, 9:00 AM", and an **Undo** that wakes it and its subthreads. A
  second snooze replaces the toast. The Snooze button and menu item read
  "Snooze until tomorrow".
- A two-line card whose title is cut off now shows the full title in a tooltip
  on hover or keyboard focus. A title that fits gets no tooltip.
- Machine globes no longer take red, amber, green, or purple, which read as
  error, attention, success, or merged beside a status glyph. bb Monokai gives
  them six identity hues (`--machine-1` to `--machine-6`). Other themes fall
  back to matching light and dark hues that keep 3:1 contrast on the selected
  row.
- No two machines share a globe color until there are more than six. Colors
  are assigned across bb's whole machine list instead of hashed per machine,
  and the GitButler panel colors its machine globes the same way.
- Match the touch project header's corner radius to the 12px thread rows.

- Machine-scoped inboxes now keep repository group headers visible even when
  only one repository remains in view. A persistent folder toggle beside the
  machine picker can disable or restore repository grouping for the sidebar.
  The project selector stays available in either grouping mode, and toggling
  groups preserves the selected project.
- Mobile rows now draw the compact desktop row: the project chip leads the title,
  and the trailing slot shows status or age with activity counts and the PR number
  beside it. The agent icon leaves the mobile row, as it already does on compact
  desktop rows.
- The browser-side warm-start cache is gone. The shelves wait for the plugin's own
  rows the same way they already wait for the Settled shelf, and the entries earlier
  versions left under `gtd-sidebar:v1:*` in `localStorage` are removed the first
  time this version loads. Provider names and marks now come from bb's own cached
  roster instead of a plugin round trip.

- Renamed to **Decisions**, plugin id `decisions`, CLI `bb decisions`. It installs as a separate plugin, so GTD Sidebar's snoozes, cards and settings do not carry over.
- Builds on its own: the shared UI kit, instruction loader and test helpers it uses are vendored under `vendor/`.

# Earlier history: @smsunarto/bb-plugin-gtd-sidebar

## [0.6.0](https://github.com/smsunarto/bb-plugins/compare/gtd-sidebar/v0.5.1...gtd-sidebar/v0.6.0) (2026-10-21)

### Features

- **gtd-sidebar:** choose which machines show in the thread list; preserve visibility across windows ([7d36a2d](https://github.com/smsunarto/bb-plugins/commit/7d36a2dc03bf0095cbd6b42497f6229b54a2ce6f))

- **gtd-sidebar,kitchen-sink:** native haptics on long press and send; CSS blur menus ([9865bcf](https://github.com/smsunarto/bb-plugins/commit/9865bcfd0769110ec49b8439af9950313c33da26))
- **gtd-sidebar:** adopt bb 0.44 sidebar APIs and port thread-list parity ([abc2211](https://github.com/smsunarto/bb-plugins/commit/abc221165322c3790af1a229ce1fcf36784d27cf))
- **gtd-sidebar:** draw bb's row jump keys and read the worktree flag ([c12af29](https://github.com/smsunarto/bb-plugins/commit/c12af292f259029fa21b8c29c73293fc399ab6dc))
- **gtd-sidebar:** draw the queued-message glyphs ([15db145](https://github.com/smsunarto/bb-plugins/commit/15db14559624501527a17d5cc9bfcfc99134f491))
- **gtd-sidebar:** keep a thread Waiting while its hidden Arena workers run ([5bc82a4](https://github.com/smsunarto/bb-plugins/commit/5bc82a44d7e90aacae1524e8845de3648cc11d17))
- **gtd-sidebar:** liquid-glass thread menus ([eae260c](https://github.com/smsunarto/bb-plugins/commit/eae260cae8624508bd69d653d3e786576e08d529))
- **gtd-sidebar:** start Settled project groups folded ([9fa3be7](https://github.com/smsunarto/bb-plugins/commit/9fa3be7dc33cd7734ef1ca2bc38aa20b6fe1dc6e))

### Bug Fixes

- **game-studio:** narrow resolved workspace path before slot lookup ([#145](https://github.com/smsunarto/bb-plugins/issues/145)) ([20e7c83](https://github.com/smsunarto/bb-plugins/commit/20e7c838ef0fc6b2171deb63a896ea578f0b424d))
- **gtd-sidebar,gitbutler:** give every machine its own globe color ([3d93d16](https://github.com/smsunarto/bb-plugins/commit/3d93d16201d1ad0fb265419f430ae7968edfd3d2))
- **gtd-sidebar:** align mobile and desktop thread menus ([488bba2](https://github.com/smsunarto/bb-plugins/commit/488bba2107e5023a698122a6fc5f8b5f49ea2d96))
- **gtd-sidebar:** expose project new-thread action on mobile ([3c4d6a9](https://github.com/smsunarto/bb-plugins/commit/3c4d6a9fd98668d6cda52a92212e7f646e4d4a30))
- **gtd-sidebar:** include composer chip context in thread titles ([c2cc2ae](https://github.com/smsunarto/bb-plugins/commit/c2cc2ae18088d731b8c2fe8e01e7577a07c620a6))
- **gtd-sidebar:** keep parents waiting on hidden reviews ([d2219a2](https://github.com/smsunarto/bb-plugins/commit/d2219a28f31ea1b29a88740b11c5cd43d5e36245))
- **gtd-sidebar:** name threads through bb 0.44's Codex transport ([ae2577e](https://github.com/smsunarto/bb-plugins/commit/ae2577ec0b5ea9a6a4ac8f92cac5c214b23b6099))
- **gtd-sidebar:** preserve titles for prose keep replies ([fedd5cc](https://github.com/smsunarto/bb-plugins/commit/fedd5cc8df62f2c74aaedbc6c2fa7f5eb00dca73))
- **gtd-sidebar:** read folds from Thread list and make snooze optimistic ([72d1163](https://github.com/smsunarto/bb-plugins/commit/72d1163edaacdef0aecc9cc34b8e42c1d49cf2dc))
- **gtd-sidebar:** refresh only shelves affected by deletion ([1a7ed19](https://github.com/smsunarto/bb-plugins/commit/1a7ed19f3748d661060b2de35aa1e799ba51b563))
- **gtd-sidebar:** satisfy the SDK 0.5.9 sidebar thread shape ([4089838](https://github.com/smsunarto/bb-plugins/commit/408983815dd8d8ad0ab88f90f4b866ae372f56a1))
- **gtd-sidebar:** separate subthread arrows from tree guides ([e749b6c](https://github.com/smsunarto/bb-plugins/commit/e749b6cf43d8e67f1944cf253d9a3cd9eb5c137e))
- **gtd-sidebar:** show unread activity in mobile status slots ([3056c29](https://github.com/smsunarto/bb-plugins/commit/3056c2951a7ff14ca025380b489ea60a9e1f3ce1))
- **gtd-sidebar:** snooze thread families together ([654681d](https://github.com/smsunarto/bb-plugins/commit/654681d034f5e25b7d987f0c8ed8a3c4118a72aa))
- **gtd-sidebar:** use GPT-6-Luna for thread titles ([b31c309](https://github.com/smsunarto/bb-plugins/commit/b31c3094cd7bec04c77feaaea72f792310af29de))
- **plugins:** name offline hosts and bound cross-host fan-out ([fefe3a4](https://github.com/smsunarto/bb-plugins/commit/fefe3a4bfd7942df85a0475c0c69fce880b6dfe7))
- **scott-engineering:** stop Arena rewrites repeating card labels ([69a5eb8](https://github.com/smsunarto/bb-plugins/commit/69a5eb8eaafc43c3d44c61e05bcc24ea6c6d2776))

### Performance Improvements

- **gtd-sidebar:** measure title overflow with one shared observer ([1dc8402](https://github.com/smsunarto/bb-plugins/commit/1dc84023bef57bfa56e265026c190e34281ac7ad))
- **gtd-sidebar:** re-render only the rows that changed ([dabcfba](https://github.com/smsunarto/bb-plugins/commit/dabcfba6a946acd04da2812a019a920dcf1710f8))
- **gtd-sidebar:** style rows without :has() ([ac68121](https://github.com/smsunarto/bb-plugins/commit/ac68121ad3e0eca3557ebaadbad982c53497fe47))
- **gtd-sidebar:** window the thread list ([4c48b6d](https://github.com/smsunarto/bb-plugins/commit/4c48b6d7747558820b6d8c475b559792c11c938e))

## [0.5.1](https://github.com/smsunarto/bb-plugins/compare/gtd-sidebar/v0.5.0...gtd-sidebar/v0.5.1) (2026-09-22)

### Bug Fixes

- **gtd-sidebar:** prevent clean-install frontend build failures ([f387dee](https://github.com/smsunarto/bb-plugins/commit/f387dee883cdcec50506ffbc953bfaca59589e76))

## [0.5.0](https://github.com/smsunarto/bb-plugins/compare/gtd-sidebar/v0.4.2...gtd-sidebar/v0.5.0) (2026-09-15)

### Features

- **bb-kit:** support core and plugin dev workflows ([3e2ac94](https://github.com/smsunarto/bb-plugins/commit/3e2ac94a0408d6256f3ccc1e97c3f87858c25299))
- **gtd-sidebar:** add compact rows and nested thread families ([b881625](https://github.com/smsunarto/bb-plugins/commit/b881625d16f77c56222c21d0cd47d3cbe9c2adb8))
- **gtd-sidebar:** add Projects coordination and subscriptions ([db8aa6b](https://github.com/smsunarto/bb-plugins/commit/db8aa6b9458816e9024f4b0555f8f5b74bbcf402))
- **gtd-sidebar:** add thread naming ([2b79e63](https://github.com/smsunarto/bb-plugins/commit/2b79e6335b8ff3e73867bff51e7a629cd056c736))
- **gtd-sidebar:** allow collapsing the Waiting shelf ([b50472c](https://github.com/smsunarto/bb-plugins/commit/b50472ca872c7f2f68c9002e9a0951f2c0aef58f))
- **gtd-sidebar:** bring back the Settled shelf as a view of bb's archive ([8b7387d](https://github.com/smsunarto/bb-plugins/commit/8b7387da9b440d6d170c9929b6d3514241beb8be))
- **gtd-sidebar:** color machine filters and repo chips ([adc5809](https://github.com/smsunarto/bb-plugins/commit/adc5809d79b7316f1d0fd4cd72ef820c6bac348e))
- **gtd-sidebar:** compact mobile thread cards ([6f632d9](https://github.com/smsunarto/bb-plugins/commit/6f632d97970626ff55dce53959f261b824d44294))
- **gtd-sidebar:** drag a thread onto another to nest it ([948b878](https://github.com/smsunarto/bb-plugins/commit/948b878ceca7a23be7519fa7c80ccd00b3306507))
- **gtd-sidebar:** drag project groups to reorder ([ab648f1](https://github.com/smsunarto/bb-plugins/commit/ab648f10b4123935218ba37e28c079d15510ee8d))
- **gtd-sidebar:** draw mobile rows like compact desktop rows ([b35e4a8](https://github.com/smsunarto/bb-plugins/commit/b35e4a8d2081baba0769ffa23b0493e96b33dfc4))
- **gtd-sidebar:** drive the Settled shelf off bb's archive change feed ([5da90c7](https://github.com/smsunarto/bb-plugins/commit/5da90c74f94f1170a141c7fe02886ffd3734d357))
- **gtd-sidebar:** drop the computer icon from local repo chips ([4114f49](https://github.com/smsunarto/bb-plugins/commit/4114f496c863aac0def235956ed5aa1bf1a16408))
- **gtd-sidebar:** fold families through bb's sidebar.collapsedThreads preference ([1b62fec](https://github.com/smsunarto/bb-plugins/commit/1b62fec62e230d517791c24f42da88c2e2caec18))
- **gtd-sidebar:** group every shelf by project ([29cef45](https://github.com/smsunarto/bb-plugins/commit/29cef454519ca98303be1d877e7edcd735688ebf))
- **gtd-sidebar:** improve scoped titles with compact context ([78aab5b](https://github.com/smsunarto/bb-plugins/commit/78aab5bb544a5372e0222442fec7eaea21b1de0a))
- **gtd-sidebar:** iOS long-press frosted menu on mobile ([08559f4](https://github.com/smsunarto/bb-plugins/commit/08559f4f91a2d3ca7041a58f4f64169e40b69424))
- **gtd-sidebar:** keep a family in Waiting while any subthread works ([aaf6048](https://github.com/smsunarto/bb-plugins/commit/aaf60483ce24f8c9011d7b7ed02334fd9003e25d))
- **gtd-sidebar:** make optional enhancements opt-in ([8afde85](https://github.com/smsunarto/bb-plugins/commit/8afde851d1f3991de1874d14cec75fe8ede65433))
- **gtd-sidebar:** make settle an alias for bb's archive and add it to the palette ([b97aaab](https://github.com/smsunarto/bb-plugins/commit/b97aaabbc215b4481e4ca49da0aa417bfecd95d2))
- **gtd-sidebar:** move project grouping to plugin settings ([5d35274](https://github.com/smsunarto/bb-plugins/commit/5d35274698b355f8468b9e72dc1d254c8843df5f))
- **gtd-sidebar:** order project groups by bb project order + move up/down ([b3a848e](https://github.com/smsunarto/bb-plugins/commit/b3a848eed860a63eee0d8f82110c2f407e95ae32))
- **gtd-sidebar:** order the Pinned shelf by bb's pinSortKey ([98ddfc2](https://github.com/smsunarto/bb-plugins/commit/98ddfc210bacbd8278448fa344bfaa539f2fc160))
- **gtd-sidebar:** refresh titles after user turns ([a010c7a](https://github.com/smsunarto/bb-plugins/commit/a010c7abd71b744951e67db905e6a353aaeb765d))
- **gtd-sidebar:** remove the parent thread header chip ([db1ec16](https://github.com/smsunarto/bb-plugins/commit/db1ec161a4965c04dcd264d9f812004e9d56377a))
- **gtd-sidebar:** reorder compact menu actions and drop archive ([6883c93](https://github.com/smsunarto/bb-plugins/commit/6883c93ea2ce81b4281c2305cb207a58d62748d5))
- **gtd-sidebar:** restore native thread context actions ([4a2f1d2](https://github.com/smsunarto/bb-plugins/commit/4a2f1d2e9e2237224277316c15b7d945a59ab134))
- **gtd-sidebar:** share existing checkouts in Projects ([ce917ea](https://github.com/smsunarto/bb-plugins/commit/ce917ea73ce4c4b8dc8684329f56bfd95fec8950))
- **gtd-sidebar:** shimmer titles while naming ([ba4ef46](https://github.com/smsunarto/bb-plugins/commit/ba4ef461070135fc95530f32876192591743a977))
- **gtd-sidebar:** sort every section by recent activity ([fe8556a](https://github.com/smsunarto/bb-plugins/commit/fe8556acee521fa8c4edd1b0964b8efa0b012f11))
- **gtd-sidebar:** sort shelves by arrival/snoozed/settled time ([bdb72f9](https://github.com/smsunarto/bb-plugins/commit/bdb72f97c079bbe32d0d2af4372d3a366923a511))
- **gtd-sidebar:** support project title instructions ([9da1aa8](https://github.com/smsunarto/bb-plugins/commit/9da1aa888849fe28e3a497b696da891dea941945))
- **gtd:** improve GTD Sidebar mobile usability ([#110](https://github.com/smsunarto/bb-plugins/issues/110)) ([b288159](https://github.com/smsunarto/bb-plugins/commit/b288159709a3eb258f53916aaab8edc83f230c6c))
- **kitchen-sink:** route native composer submissions ([142d037](https://github.com/smsunarto/bb-plugins/commit/142d0373484f9a1795f87cb0b9e238f039389105))

### Bug Fixes

- **gtd-sidebar:** align desktop menu with mobile ([171806d](https://github.com/smsunarto/bb-plugins/commit/171806d62174b2b2d2e731ce038d031453c0ebd4))
- **gtd-sidebar:** align menu and highlight with shared layer styling ([d4ad410](https://github.com/smsunarto/bb-plugins/commit/d4ad4100a62773d5a8c8667ef78e98f0264795a1))
- **gtd-sidebar:** align thread and repository columns ([c4cdaca](https://github.com/smsunarto/bb-plugins/commit/c4cdaca28a25596e22a91fccbb07842759173444))
- **gtd-sidebar:** ask for sentence-case thread titles ([97878eb](https://github.com/smsunarto/bb-plugins/commit/97878eb2b43cadd99e8b699c93b466a0a7a72040))
- **gtd-sidebar:** bundle private inference dependency at build time ([1b83f5c](https://github.com/smsunarto/bb-plugins/commit/1b83f5c5c1b67b28565c621bfe751dc631264d35))
- **gtd-sidebar:** clarify sidebar tree affordances ([3cf9e76](https://github.com/smsunarto/bb-plugins/commit/3cf9e765185688ea1e4ba5332d6985da33e4e3f8))
- **gtd-sidebar:** control repository groups ([63581b5](https://github.com/smsunarto/bb-plugins/commit/63581b5377c8f3694608a66e0fd6e1daaf7f4090))
- **gtd-sidebar:** enlarge folder and chevron targets on mobile ([521e81f](https://github.com/smsunarto/bb-plugins/commit/521e81fee1089458749f7ba9c249a97a0386cde3))
- **gtd-sidebar:** focus next thread after settle ([18d6c74](https://github.com/smsunarto/bb-plugins/commit/18d6c74d46415babc341e079fa22950167a6c08d))
- **gtd-sidebar:** harden subscriptions and refresh paths ([ffa655a](https://github.com/smsunarto/bb-plugins/commit/ffa655a266a277c83d9b619e11a9240ff3d48f19))
- **gtd-sidebar:** indent compact rows by the group indent they render under ([f2a1414](https://github.com/smsunarto/bb-plugins/commit/f2a14148158371481c89a5ffca983ee1f403df56))
- **gtd-sidebar:** keep host SDK out of frontend helpers ([8f280c6](https://github.com/smsunarto/bb-plugins/commit/8f280c67018164f7e4d7c4e466ee65073836659b))
- **gtd-sidebar:** keep project filter available with groups ([44d64f1](https://github.com/smsunarto/bb-plugins/commit/44d64f17a9cffc005e450032a633baaffdacbaf0))
- **gtd-sidebar:** keep settles authoritative ([244c4a7](https://github.com/smsunarto/bb-plugins/commit/244c4a72c4cf3251bb4c5fe713ef30eb206b2dec))
- **gtd-sidebar:** keep tree guide color stable across row states ([ce60528](https://github.com/smsunarto/bb-plugins/commit/ce60528e1acbd0dd91bafd91f84e8a7c7e7a470d))
- **gtd-sidebar:** make row highlights immediate and reduce sheet blur ([7fb2a11](https://github.com/smsunarto/bb-plugins/commit/7fb2a110767eeee5ffce2da6d9e11bffd3867159))
- **gtd-sidebar:** match project group row height ([ad289ab](https://github.com/smsunarto/bb-plugins/commit/ad289ab393eea95b697d8179ffda140992c26670))
- **gtd-sidebar:** match touch project header radius to thread rows ([415a6f2](https://github.com/smsunarto/bb-plugins/commit/415a6f239fa62732ff82fe93866f470f51fa2f09))
- **gtd-sidebar:** open settled threads ([7350ed3](https://github.com/smsunarto/bb-plugins/commit/7350ed34f8c68f9b5c515c4903209773ac8597a8))
- **gtd-sidebar:** remove move section menu ([f6c81d6](https://github.com/smsunarto/bb-plugins/commit/f6c81d6615fd7742eed1944433615c3112098479))
- **gtd-sidebar:** render Project agents as subthreads ([3f98836](https://github.com/smsunarto/bb-plugins/commit/3f98836c86b96c7d5704e4012878274c5142be30))
- **gtd-sidebar:** scope the settle advance to the settled row's own shelf ([1b3a9b6](https://github.com/smsunarto/bb-plugins/commit/1b3a9b6d0c21d162f1903cbdb751d2f6f83bd3e4))
- **gtd-sidebar:** show folders off hover and reduce nesting ([4b75a26](https://github.com/smsunarto/bb-plugins/commit/4b75a261f139bcd5b9a949e1be6ebf8e4d8ebb70))
- **gtd-sidebar:** show newest waiting entries first ([1f30711](https://github.com/smsunarto/bb-plugins/commit/1f30711f4ed2eec3ddf0af98ce14c87816e3d394))
- **gtd-sidebar:** sort each section by the clock it can answer for ([70168ae](https://github.com/smsunarto/bb-plugins/commit/70168aef75565db89890257f5b9fb8c423835661))
- **gtd-sidebar:** sort projectless threads after every project group ([576f328](https://github.com/smsunarto/bb-plugins/commit/576f328a03fc37fc445713174f205f0b3d8e8fa6))
- **gtd-sidebar:** start local titles right after the disclosure column ([86e86ff](https://github.com/smsunarto/bb-plugins/commit/86e86ff9bdce344a5c2f12b47cc6a0c2ecb476e1))
- **gtd-sidebar:** support bb 0.41 ([2c97e1a](https://github.com/smsunarto/bb-plugins/commit/2c97e1ac7d3d52a03d399dc9e0404841ab13e3fe))
- **gtd-sidebar:** synchronize committed context editor state ([b12863e](https://github.com/smsunarto/bb-plugins/commit/b12863e804e908f7013d8c1abc2a0f8f0f12c6e4))
- **gtd-sidebar:** use Luna for thread naming ([1259aca](https://github.com/smsunarto/bb-plugins/commit/1259acaa32d2bce1815daccbcfbdb7571cefb407))
- **gtd-sidebar:** wait for naming rules and retry supported model ([7775ca3](https://github.com/smsunarto/bb-plugins/commit/7775ca3993727176bac51744a3cf4605cabc2fca))
- **gtd-sidebar:** wake snoozes that elapsed while the rendered clock was stale ([094ff8c](https://github.com/smsunarto/bb-plugins/commit/094ff8c85f9d96fc8315d38dc09ec00272191f7c))
- **tooling:** clear repository quality gates ([4155137](https://github.com/smsunarto/bb-plugins/commit/41551375c36ac22a83daef851e065a8cf9c33151))
- **vimium:** settle the focused child pane ([ef2ccfd](https://github.com/smsunarto/bb-plugins/commit/ef2ccfd81e5ee6e764a12544b3797b6097bc3ea4))

### Performance Improvements

- **gtd-sidebar:** add refresh snapshot equality checks ([b782355](https://github.com/smsunarto/bb-plugins/commit/b782355cfa83b74431c80d2bb736c1d334c4bb6d))

## 0.4.2

### Patch Changes

- 3da36f5: Support bb 0.40. The engines floor moves to the tested bb release (`>=0.40.0 <1.0.0`) and the plugin is built against plugin SDK 0.4.21.
- 14254e6: Show the applied GitButler virtual branch instead of `gitbutler/workspace` on thread cards. When several virtual branches are applied, show their count rather than guessing one.

## 0.4.1

### Patch Changes

- 1432728: Support bb 0.39. The engines range is no longer pinned to one minor: it now floors at the tested bb release and excludes only the next major (`>=0.39.0 <1.0.0`), so future bb minors load without a plugin update. Built against plugin SDK 0.4.8.

## 0.4.0

### Minor Changes

- 1e0165e: Rename the plugin from t3sidebar to GTD Sidebar, id `gtd-sidebar`.

  bb keys a plugin by the id it derives from the package name, so this installs as
  a separate plugin rather than an update: install `gtd-sidebar`, then uninstall
  `t3sidebar`. Settled and snoozed shelves live in the old plugin's database and
  do not carry over. Releases are now tagged `gtd-sidebar/vX.Y.Z`.

  The warm-start cache moves to `gtd-sidebar:v1:*` in `localStorage`, and the
  first successful write removes the `t3sidebar:v1:*` entries — bb's uninstall
  does not clear web storage, and after the rename nothing else ever would.

## 0.3.0

### Minor Changes

- 1896f82: Compact the inbox. The thread card drops to two lines — title and status, then
  project, branch, activity, PR and agent — for 52px instead of ~75px. Slim rows,
  shelf headers and the project scope picker each lose a few pixels with them.
  The meta line sits one full step below the title in both size and tint, and
  cards keep a real gap rather than a hairline.

  Add a **Show the agent icon on each card** setting, on by default. Turning it off
  drops the trailing agent glyph and gives the branch that space back.

  Keep the project scope picker's track clear. It dropped its border width but kept
  `border-input`, so a theme that keys a field background off that class painted a
  filled well behind a control meant to read as a label.

### Patch Changes

- 186c131: Make the release tag installable. Every import the server bundle pulls in at
  runtime is now a real `dependencies` entry, so `bb plugin install` from a git
  tag resolves it. The previous tags built only inside this workspace, where a
  hoisted `node_modules` supplied what the manifests had left out as devDependencies —
  a fresh checkout of the tag failed the build with `Could not resolve "zod"`.

## 0.2.0

### Minor Changes

- b3ed493: Require bb 0.38 and take the SDK types from the published `@get-bb/plugin-sdk`
  package. `engines.bb` is now `>=0.38.0 <0.39.0`, so an older bb no longer
  installs these plugins.

  Agent Proxy gains a `routingStrategy` setting (`round-robin`, `fill-first`, or
  `weighted-round-robin`) that it writes to the core `config.yaml`. Pick
  `fill-first` to keep several Claude OAuth accounts from rotating away the
  upstream prompt cache.

- 65ececd: Release the runtime, presentation, notification, theme, and thread workflow updates.
