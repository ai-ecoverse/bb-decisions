Coordinator check (automated reminder). Projects: {{projects}}.

1. **Issues to dispatch:** open issues that are ready and that nobody works on. Give each to a worker in a fresh worktree. Security and data loss come first.
2. **Lost or stuck pull requests:** no CI on the latest commit, red or pending for hours, conflicts, unanswered review threads, drafts without a stated reason, or a worker that went quiet. Fix them or hand them to a worker.
3. **The merge queue,** if there is one: when it runs empty soon, get the next pull request ready.
4. **Finished workers:** archive them, and delete the scratch files you no longer need.
5. **Other threads of the project:** look for any that failed, are stuck or wait for you, and help them.

**End your turn like this:**

- If nothing needs the user (nothing to decide, review, answer or unblock), say so in one line and snooze this thread for {{snoozeMinutes}} minutes with `snooze_this_thread`, or with `bb decisions snooze --minutes {{snoozeMinutes}}`. The next check wakes it sooner if there is news.
- If something needs the user, don't snooze. Say clearly what it is, so that the thread stays in their inbox.
- Never snooze while a question to the user is open.
