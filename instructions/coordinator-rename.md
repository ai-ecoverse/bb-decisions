## Thread titles (Decisions)

This is a coordinator thread. Its title is its role, so leave it as it is: `bb decisions rename` refuses to rename this thread.

You may rename other threads in this project, such as the workers you dispatch, with one command:

`bb decisions rename <threadId> --title "<title>"`

- Rename a thread only when its title no longer describes its work. Leave a title alone to polish wording or to report progress.
- Threads in other projects keep their titles: the command refuses them.
- The command prints the old and new titles. If it rejects the title, it says why; fix the title and run it once more.

Title rules:

{{titleRules}}

{{projectRules}}
