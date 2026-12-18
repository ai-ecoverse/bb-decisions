Set this long-lived coordinator thread's status line: the short text under its name in the user's sidebar, next to the project's PR and issue counts.

USE WHEN

- A reminder, automation run or report changes what the project is waiting on.
- At the end of each coordinator turn, when the line you set last is no longer true.

INPUTS

- `headline`: one short line on the project's state, such as "Queue 2744 when green" or "Blocked on the npm token". No trailing period. Put what moves next or what blocks it first.

RETURNS
Confirms the update. The sidebar shows the newest headline; a later turn without a call falls back to the first sentence of your last message.
