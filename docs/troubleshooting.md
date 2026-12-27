# Troubleshooting

Symptom, cause, fix. Messages are quoted as the code prints them. Exit codes: 0 ok, 1 failure while working (or a block refused while the rest was written), 2 refusal before any work (bad usage, bad config, no key, no store).

## First look

| Look at | How |
|---|---|
| what is wrong, and the command that mends it | `meter doctor` (it only looks: no database is made and none is changed) |
| the store, the zone, the lock, the targets | `meter doctor --all` |
| what a publish would do | `meter publish --dry-run`: `would create` and `would update` lines for the text blocks, `would create <table>` and `would add` / `would change` / `would delete` key lines for the tables, `refused:` lines, no write |
| what the background job said | `~/Library/Logs/corlecti-meter/sync.out.log` and `sync.err.log` |
| whether the job is loaded | `launchctl print gui/$(id -u)/com.corlecti.meter` |
| what the menu bar reads | the file `status.json` next to the store; `meter status --dry-run` prints what it would hold |

## What `meter doctor` says to fix

| Check | It says | Why, and the fix |
|---|---|---|
| Claude Code logs | `none at <dir> yet` | Claude Code has not written a chat there. Use it once, then `meter sync`. Another folder: `claudeDir` in the config |
| Claude Code logs | `Claude Code keeps them in <dir> (CLAUDE_CONFIG_DIR), Meter reads <dir>` | the variable `CLAUDE_CONFIG_DIR` moved Claude Code's folder. Meter does not follow it, since the background job never sees your shell's variables: put `"claudeDir": "<dir>"` into the config (the command makes the file, or opens the one you have), then `meter sync` |
| Claude Code logs | `<path> cannot be opened, so its chats are in no figure` | the folder is there and this user may not list it, often after a copy or a command run with `sudo`. The command gives you the right to read it; for files of another user it needs `sudo` in front |
| Reading them | `N files or folders could not be opened` | the last read left them out, so the totals may be low. `meter sync` reads again and names each: [Files the job could not read](#files-the-job-could-not-read) |
| Reading them | `last read N hours ago, expected every 15 minutes` | three intervals, and at least an hour, went by without a read. `meter sync` reads now; `sync.err.log` says what the job met |
| Reading them | `the history was made by an older version` | the next read brings it up to date. When the installed copy is older than this program, `meter install` comes first: an older copy cannot open a newer history |
| Reading them | `the file at <path> is not a history of Meter` | another file lies where the history goes. Finder shows it: move it away, or set another `dbPath`. With a copy of the history in `backups/`, its first bytes may have been overwritten: then `meter restore` moves the file aside and [puts the copy back](#putting-a-copy-of-the-history-back). `meter setup` stops here and changes nothing. `doctor` exits 1 |
| Reading them | `the history at <path> is damaged` | SQLite cannot read it. A sync that met damaged pages leaves a note, and `doctor` then reads every page, which takes some seconds for a large history. With a copy in `backups/`, `meter restore` moves the damaged file aside and puts the copy back ([below](#putting-a-copy-of-the-history-back)). Without one: put a backup in its place, or move it away, and the next read starts a new one from the logs that are still there |
| Reading them | `this user may not open <path>, which may be whole` | a `sudo meter sync` made the file root's, for example, or its rights were changed. The line says whose it is and gives the command that makes it yours. `meter restore` refuses until then: there may be nothing to put back |
| Reading them | `<path> is a link to <target>, which is not there` | the history is on a disk that is not connected: connect it. Until then nothing is read or written, and no new history begins. When the disk is lost for good, remove the link: then the history counts as gone and `meter restore` puts a copy back |
| Reading them | `the history is gone: <path> is missing` (or `is empty`) | the file vanished and its copies are still there, so nothing is read or written until you decide: [put a copy back](#putting-a-copy-of-the-history-back) or start anew. `doctor` exits 1, `meter setup` stops here |
| Copy of the history | `could not be made: needs N GB free, M GB is` | a copy is made only with twice the size of the history free on its disk. Make room, then `meter sync`. The background job tries again after a day |
| Copy of the history | `could not be made: <another reason>` | the disk or the history could not be read or written. The copies made before stay. `meter sync` tries at once and says what it meets |
| Copy of the history | `the newest is N days old, although the logs were read ...` | a copy is due every 7 days: `meter sync` makes one |
| Copy of the history | `the copy made ... holds N requests and L limit readings, the history M and K` | neither is ever deleted, so the history has lost some, or an older Meter began a new one. `meter restore` puts the copy back; the line says what goes aside with the history. To keep the history as it is, delete that copy from `backups/`: the line goes with it |
| Copy of the history | `a copy holds more than the history, but it cannot be put back` | that copy, named in the line, is damaged. Finder shows the folder: delete it, or take a whole one from Time Machine |
| Copy of the history | `Putting it back would lose requests, so it is not offered` | that copy has more limit readings than the history and fewer requests. Delete it from `backups/` to end the line, or put it back all the same with `meter restore --from <path>` |
| Copy of the history | `One of another history is there too` | nothing to do: a copy from before this history was begun. Meter never removes it. Delete it yourself when you do not need it |
| Copy of the history | `<folder> is a symbolic link` (or `cannot be opened by this user`) | Meter writes no copy through a link, and changes no format without a copy: put a real folder in its place |
| Reading them | `the history at <path> is held by another program` | a database tool has it open for itself: `lsof <path>` names it |
| Reading them | `Claude Code X logs only partly read: totals may be low, update Meter` (also in the menu and in `status.json`) | Claude Code's log format is not documented, and a new version may have changed it. The records behind it are left out of every total, never counted as zero; sometimes only the rest of a chat shows that answers are missing. `npm i -g corlecti-meter@latest`, then `meter install`. If you have the newest version already, open an issue with this line: the release that knows the format reads the logs again, as far as Claude Code still keeps them. The line goes with the first read of a version that understands them all, or seven days after the last read that met such a record |
| Program | `the installed copy is not whole: <file> is missing` | a file of the copy was deleted: `meter install` writes it again |
| Program | `the installed copy is X, this program is Y` | npm updated the program, the job still runs the copy: `meter install` |
| Command | `the terminal does not know the word meter yet` | npm put it into a folder outside your `PATH`, as with `npm i -g --prefix ~/.local`. Run the line it prints and open a new terminal window. Until then type the whole path, `~/.local/bin/meter` |
| Git | `not found` | Meter then finds the root of a project from its folders, stores no remote, and asks git again at every read. `xcode-select --install` installs the git of macOS |
| Background job | `cannot start: the Node it runs is gone` | the version the job names was removed (nvm, Volta, asdf, or a job installed by an older Meter with Homebrew): `meter install` writes the one in use |
| Background job | `installed, but macOS is not running it` | `meter install` loads it again |
| Background job | `its last run could not finish everything (exit code N)` | A board or another computer was not reached, or something failed. Another computer that is only switched off ends the run this way too. `sync.err.log` says which, and `meter sync` runs the same now. The next run of the job, within 5 minutes, clears the line when it goes well |
| Menu bar | `its menu cannot run anything: the Node it names is gone` | as for the job: `meter install` |
| Menu bar | `SwiftBar has no plugin folder yet` | SwiftBar asks for a folder, and its window does not show `~/Library`. Run the line `doctor` prints: it sets the folder and opens SwiftBar |
| Menu bar | `SwiftBar reads <folder>` | the plugin file lies in another folder: `meter setup` puts it into that one |
| Status line | `the Node it runs is gone (<path>)` | the same for the status line: `meter statusline install`. A line of your own that Meter wraps runs without it |
| Notifications | `switched on, but none comes when a session is done or waits: ...` | the switch is on and the hook of Claude Code is not there, not whole, or switched off by `disableAllHooks`: run the line `doctor` prints |
| Chats are kept | `cleanupPeriodDays ... is not a whole number of days` | Claude Code takes 1 or more: edit the file |
| Prices | `<model> has no price yet` | its tokens are counted apart and its cost is left out: `npm i -g corlecti-meter@latest` (with the prefix, if you used one). If you have the newest version already, the price comes with the next one |

Where the table says `meter install` and the background job or the menu bar file was left out, `doctor` names `meter setup --job no` or `meter setup --menu-bar no` instead: it writes the same again and keeps that part out, which `meter install` would add.

### Putting a copy of the history back

`meter restore` puts a copy of the history in its place. Without a flag it takes the one `meter doctor` offers; `--from <path>` takes another one from the folder `backups`, a poorer one too, after it has said what is lost. No other command runs it.

1. `meter restore --dry-run` says which copy it would take, what the history holds now, what the copy lacks and where that goes. Nothing is written.
2. `meter restore` says the same and asks for one yes. It reads every page of the copy before anything is moved, keeps the old files as `meter.db.old-<time>` (with `-wal` and `-shm`, if they are there), and then gives the copy the name of the history. Nothing is deleted and nothing is overwritten. That takes some seconds for a large history.
3. `meter sync` reads again what Claude Code's logs still hold since the copy was made. Limit readings are in no log: those recorded after the copy are only in `meter.db.old-<time>` from now on.
4. Keep `meter.db.old-<time>` as long as you may want those readings, or requests whose logs Claude Code has deleted. Meter never removes it; deleting it by hand deletes them for good.

`another meter run is in progress`: it does not wait for a sync; run it again when that has ended. When it was cut off in the middle, run it again too: it goes on from where the files are. A half-made copy it finds is kept as `meter.db.old-<time>-new`, which you can delete.

To start anew on purpose instead, move the folder `backups` away: without copies beside it, a missing history is a first run.

The copies are on the same disk as the history and do not survive the loss of that disk. Up to two weekly ones and one from before a change of format are kept, each as large as the history was when the copy was made. One made before an update can be several times larger than the history is now; `meter doctor` says when it can go.

An old reading of the plan limits is no fault and has no command: Claude Code gives a new one with its next answer, on a Pro, Max or Ultra plan. When another status line replaced the one of Meter, the check `Status line` says so.

`setup: the input ended before an answer` (exit 2) means that nobody could type: a script or an agent ran it. Nothing is changed. Give the answers as flags; the message prints the line.

## Refusals of `publish`, `sync` and `reprice --publish`

| Message | Cause | Fix |
|---|---|---|
| `no Map key: set CORLECTI_MAP_KEY, or seat it in the Keychain with: security add-generic-password ...` (exit 2) | the target has no key in `CORLECTI_MAP_KEY` or in its Keychain item | run the printed command; its `-a` is the target name, and for the target `default` it is `"$USER"` |
| the same message, or a server answer of 401 or `Board not found`, for a key you did store | the key is under the wrong account (`-a`) or is seated on another board | `security find-generic-password -s corlecti-meter -a <target>` (without `-w`, so it prints the item's attributes and never the key) shows whether the item exists; re-seat the key under the right account with `security add-generic-password -U -s corlecti-meter -a <target> -T /usr/bin/security -w`. A key seated by hand under another account name is not found by the target `default` any more |
| `the Keychain did not answer for account "<name>" (exit status N), so its key could not be read; ...` (exit 2) | the key may well be there: the login Keychain is locked, access was denied, or `security` did not end within 10 seconds. In a sync only this target is refused | unlock the login Keychain (Keychain Access) and run it again; storing the key a second time does not help |
| `CORLECTI_MAP_KEY is set but the config has several publish targets` (exit 2) | one variable cannot say which target it belongs to; `meter map init --target <new>` counts the new target as one more, so it meets this refusal on a config with one target | `unset CORLECTI_MAP_KEY`; every target reads its own Keychain item: seat the key under `-a <new>` first, as the public board steps ([public-board.md](public-board.md)) say |
| `no board id: put publish.boardId in config.json` (exit 2) | the target has no board | `meter map init`, then paste the printed line into `~/.config/corlecti-meter/config.json` |
| `` The logs are not read yet. Run `meter sync`, then this again. `` | there are logs, and nothing has read them yet. `query` and `report` exit 2; `dashboard` still writes its page, empty | `meter sync`. Right after `meter setup` the background job is reading them, and the line says to wait a minute |
| `no store at <path>; run meter ingest first` (exit 2) | the store file is missing | `meter ingest` |
| `the history is gone: <path> is missing, and N copies of it are in <folder>. Nothing is written.` (exit 1) | the store vanished or is empty, and an empty one must not take its place in silence. Every command that needs it says so | `meter restore` [puts a copy back](#putting-a-copy-of-the-history-back) |
| `no copy of the history could be made before its format changes: <reason>. Nothing is changed.` (exit 1) | Meter was updated and the store has the older format: it is changed only after a copy is made. `sync` and `publish` stop before anything else; the background job tries again after an hour | put the reason right (free space, a `backups` that is a link), then `meter sync` |
| `the history could not be brought to the new format: <reason>. Nothing is changed. Put that right, then run `meter sync`` (exit 1) | the change of the format failed: no free space for it, or a check of the new tables against the old ones did not hold. The store is as it was | put the reason right, then `meter sync` |
| `the history has the format of an older version of Meter. Run `meter sync` once: ...` (exit 1) | `query`, `report`, `projects` or `dashboard` was asked for figures before anything brought the store to the new format | `meter sync`, or wait for the background job |
| `the history is being brought up to date. Run this again in a minute` (exit 1) | the same while another run is changing the format | wait |
| `copy of the history: <reason>; the last good copy stays` (exit 1) | the weekly copy failed, or the folder `backups` cannot be opened; the rest of the sync is done | as `meter doctor` says under `Copy of the history` |
| `copy of the history: an older copy holds more, or is of another history` | a copy was made, and one beside it does not fit it | `meter doctor` says which, with both numbers |
| ``No Claude Code logs found at <dir>. Use Claude Code once, then run `meter sync`.`` | Claude Code has left no transcript and no prompt history there. `ingest` and `sync` exit 2 when the folder is missing and 0 when it is only empty; `query` and `report` exit 2; `dashboard` still writes its page, empty | use Claude Code once. Another folder: `claudeDir` in the config |
| `no transcripts ingested yet (is the projects folder empty, missing or unreadable?)` (exit 2) | the store has no ingested file; running `meter ingest` again changes nothing until a transcript exists | check `claudeDir` (default `~/.claude`) and that `projects/` holds `.jsonl` files |
| `store prices are version (none) but this build embeds Y; run meter ingest ...` (exit 1) | a store that `meter limits` created and no ingest has stamped yet: `projects` and `status` refuse it | `meter ingest` (it stamps the store without flagging a republish); `meter reprice` would flag one |
| `store prices are version X but this build embeds Y; run meter sync ...` (exit 1) | the meter was updated and its price table changes no figure the history has: a new model, or a price that holds from after the newest request of its model | `meter sync`, or wait: the background job takes them at its next start, within five minutes |
| `store prices are version X but this build embeds Y; run meter reprice ...` (exit 1) | the build moved to a newer price table that changes a figure: a price of a known model was changed or taken out, or one was added that holds from a time the history already has requests of. The job ends its log with this line and the menu names the command | `meter reprice`, then `meter reprice --publish` to rewrite the history on the boards |
| `the history was made by a newer version of Meter (schema N, this one knows M) ...` (exit 1) | npm updated Meter and the new version has read the logs, while the background job is still the old copy; or this `meter` is an older one | `npm i -g corlecti-meter@latest`, then `meter install`. Until then the old copy reads and writes nothing, and the menu bar goes out of date |
| `another meter run is in progress` (exit 1) | a `sync` holds the instance lock | wait for it; a lock of a dead process or an earlier boot is taken over by itself |
| `publish.url must be https` | the target `url` is another scheme | set an https URL |
| `publish skipped: no board configured` (exit 0) | publishing is not configured: local-only use | nothing to fix |
| `` refused: <table>: <date>: a changed row would lower what the table holds (requests, input); the row is not sent; run `meter publish --allow-shrink` to overwrite `` (exit 1) | a row built now holds fewer requests or tokens than the table does: a rebuilt store, another Mac, logs Claude Code deleted, or a changed `hostLabel`. Not this: prompts that got a reply since the last publish leave `Prompts by day`'s row without a model lower, and it is sent as long as the date's model rows lose nothing; nor a request that Meter now places in another project (a lower `other` beside a higher listed project), which is sent as long as that date's rows of the same host, tool and model together lose nothing. The refusal holds the whole table for that run, so a date that grows beside a held date does not double-count | read the line: it names the fields. If the lower figure is right, `meter publish --allow-shrink`; with several targets the line names `--target <name>`. `sync` never takes the flag, so the background job repeats the line until you run it |
| `` refused: <table>: <date>: the rows now built for this date hold less than the table's (requests); the table keeps its rows; run `meter publish --allow-shrink` to replace them `` (exit 1) | a settings change (a new time zone) moves counts between rows or dates, so the new rows hold less than the old keys that would be deleted | `meter publish --allow-shrink` replaces the old rows with the new ones; without it the table keeps its rows and nothing doubles |
| `` --from is no longer used: the current and the previous month are written on every publish and the data tables always hold every day; drop the flag (a zone change needs `meter publish --allow-shrink`) `` (exit 2, no request) | the flag of the old window of months | drop `--from` |
| `refused: October 2026: this block is on the board but this store never wrote it; ...` (exit 1, the rest is written) | a month or Activity block that another store wrote (another Mac, a rebuilt store); it may hold more than this store knows | leave it, or take it over with `meter publish --allow-shrink` |
| `refused: <table>: <date>: the table rejected the row (<reason>)` (exit 1) | Map rejected a row; it is not ledgered and the old row on that date is kept | read the reason; the next run sends the row again |
| `refused: <table>: <date>: project looks like a path; set an aliases entry for it` (also `host ... set hostLabel`, `model ...`, `... holds a control character`, `the row key is N characters, over 200`, `the stored row is N bytes, over 4096`) (exit 1) | a row built from the store cannot be published as it is; it is refused by name and never shortened, the good rows beside it are sent | follow the setting the line names: an `aliases` entry for the project, a shorter `hostLabel`; no setting fixes a model |
| `refused: <table>: a table of this board (<ids>) carries the label corlecti-meter:<slot>@1 but not the columns this build writes; it is left alone and no table is made` (exit 1) | a table of the board has the meter's label with other columns (a hand edit, or a table of a newer build) | leave it; remove or relabel that table in Map, then publish again |
| `refused: <table>: the table has more rows than a read-back follows; it is left alone` (also `... answers with columns other than the ones this build writes`, `... an unexpected shape`, `... cannot be read back in full`) (exit 1) | a fresh store reads the table back to learn what is already there, and the table is bigger or different from what the meter wrote | the table is left alone; check the table in Map, or report it |
| `warning: the table "<title>" (<id>) is not on the map any more; its rows are kept and still written; restore its block from the board's Data tables menu` | the table's block was deleted from the board; the data is still there | restore the block from the board's Data tables menu |
| `warning: N tables of this board carry the label corlecti-meter:<slot>@1 (<ids>); using <id>` | two tables of one board carry the meter's label and columns | the meter takes the attached one; delete the other in Map |
| `tables <Table>: This table is full: it holds 10000 of 10000 rows. Delete rows to make room.` or `tables <Table>: This account already holds the most data tables its plan allows.` (exit 1) | a Map limit; this target's table step stops, the other targets and the text blocks still run | make room in Map; the next run goes on |
| `tables: <Map's sentence>` for a 401 or 402 (exit 2) | the key or the plan is refused by Map | the same fixes as the key rows above; only this target stops |
| `` this board has no "AI Usage — Corlecti Meter" root: run `meter map init` first `` (exit 1) | the board is not a meter map; no table is made on a foreign board | `meter map init --board-id <id>` |
| `refused: <title>: the content is N bytes, over the 64 KB block body; not sent` (exit 1) | a text block is over the size limit, see [Size](#size); only `Pricing & basis` can come near it | no setting shortens it; the other blocks and the tables are written. Report it |
| `ingest: could not read <path>; it will be tried again next run` (exit 1) | a transcript, or a folder of them, could not be read: what it holds is in no total | fix the permission: the next run tries again |
| `ingest: no logs in <dir>` (exit 2) | `--root` takes the folder that holds `projects/`, not `projects/` itself; the line names the folder above when the logs are there | `meter ingest --root ~/.claude`, or no `--root` at all |
| `ingest: N files left for a later run: a folder they name cannot be read ...` (exit 1) | a transcript names a folder the process may not read | see [Files the job could not read](#files-the-job-could-not-read) |

## Files the job could not read

The background job runs without the consent macOS gives your terminal, so it may be kept out of a project folder (the usual case: a project under `~/Documents`), and git may fail on a repository whose `.git`, or whose main checkout behind a worktree, the job may not open. The meter does not guess a project for such a file: the file is left out of the skip-list and its requests are stored by no run until one can read them.

| Sign | Meaning | What to do |
|---|---|---|
| `ingest: N files left for a later run: a folder they name cannot be read ...` in `sync.err.log`, `meter sync` exits 1, `status.json` has the warning `N source files or folders were left unread (no access); usage totals may be incomplete — see troubleshooting`, and `meter doctor` prints `unread source files: N` | the requests of those files are in no total (menu, `meter query`, published blocks) until a run reads them. The count is rewritten by every run and the warning goes when a run leaves none. The menu bar plugin does not show `status.json` warnings yet | give the node binary of the job Full Disk Access (System Settings, Privacy & Security), or run `meter ingest` from a terminal that may read the folder. The files are left for the next run that can read them, and that run stores them |
| one project shows no new prompts although you work there, the others do | `history.jsonl` is one file for every project: the prompts of a project folder the job may not read are held back (never stored under a guessed name), those of the other projects are stored. The file counts as one of the unread files and is read again by every run until access returns; then the held-back prompts arrive in one run, each once | the same remedy |
| after a job run `meter projects` shows a name that is a transcript slug, or one project with `roots: 2` | rows an older build stored with the transcript slug as the project root stay under the slug: an unchanged file is skipped, and when the file grows the old requests keep the slug and the new ones get the git root; no command repairs it. Starting the store again is no remedy: Claude Code deletes old logs, so a rebuilt store loses the history that only the store holds | grant access before the first job run (then, after the first job run, `meter projects` shows no new names) |

## A remote is not reached

A remote (config `remotes`) is pulled over ssh before every real ingest. When the pull fails, the run says `remote <label>: not reached (<why>); its last copy is counted` on stderr (in `sync.err.log` for the job), exits 1, and the menu bar shows `<label>: not reached since <time>` in grey until a pull works (a machine that is off is not an error, so the title does not turn red). The local ingest and the rest of the run go on, and the usage of the remote's last copy stays counted.

| `<why>` | Meaning | What to do |
|---|---|---|
| `ssh failed` | ssh could not connect or log in: the machine is off or asleep, the name does not resolve, or the key is refused | `ssh -o BatchMode=yes <ssh> true` from a terminal must work without a prompt. Wake the machine, or set `"enabled": false` while it is away |
| `timed out` | the copy took more than 30 minutes, or no data moved for 120 seconds | a slow link on the first pull of a large history: run `meter ingest` by hand once |
| `rsync not found` | there is no `rsync` on this Mac's `PATH` | macOS ships `/usr/bin/rsync`; restore it |
| `rsync exit <n>` | rsync stopped: often no `rsync` on the remote, or a `claudeDir` that does not exist there (a missing `history.jsonl` or `projects/` alone is not an error) | install rsync on the remote; check that `claudeDir` names its Claude Code folder |
| `copy folder could not be made` | the folder `<support folder>/remotes/<label>/` cannot be created (a file stands in its place, or the folder may not be written) | remove what stands there, or fix the folder's permissions |

**`remote <label>: <n> symbolic links of its Claude Code folder were not copied`.** The pull takes no symbolic link, so a project folder that was moved to another disk of the remote and linked back is not counted, though the same link on this Mac is followed. The pull itself worked and the exit code is 0. On the remote, put the folder back under `projects/`, or mount it there (`mount --bind` on Linux) in place of the link. `find ~/.claude/projects -type l` on the remote names them.

**The background job and ssh keys.** The job runs from launchd, not from your terminal: it has no ssh agent of your login session. Use a key that needs no passphrase for this host, or one stored in the macOS Keychain (`UseKeychain yes` and `AddKeysToAgent yes` in `~/.ssh/config`), and accept the host key once from a terminal (`BatchMode=yes` never asks). A pull that works from a terminal and fails only in the job is this case.

A remote folder that `pathMap` maps onto a folder of this Mac is resolved like a local one, so the same macOS privacy rules apply to it ([Files the job could not read](#files-the-job-could-not-read)).

## Plan limits are not current

With `limits.oauthUsage` on, each real `meter sync` asks the usage endpoint for the subscription's limit use (not within ten minutes of a success). When a run gets no figures it says `limits: <reason>; the last figures are kept` on stderr (in `sync.err.log` for the job) and exits 1; the menu bar shows `Plan limits: <reason> since <time>` in red, the dashboard says the figures are not current, and the last good figures stay with their age. The rest of the run goes on. An expired token is not a failure of the run: it says `limits: skipped: token expired — open Claude Code` and exits 0, and the menu shows the same state.

| `<reason>` | Meaning | What to do |
|---|---|---|
| `token expired — open Claude Code` | Claude Code's access token has passed its `expiresAt`; the meter never refreshes it, since that would sign Claude Code out | run Claude Code once (any prompt); the next sync picks up the fresh token |
| `no Claude Code sign-in in the Keychain` | there is no item `Claude Code-credentials` for your user | sign in to Claude Code on this Mac |
| `Keychain refused` | `security` could not read the item: the macOS dialog was denied or not answered within a minute | run `meter limits --dry-run` from a terminal and click Always Allow; or in Keychain Access, item `Claude Code-credentials` › Access Control, add `/usr/bin/security` |
| `the Claude Code sign-in is not in the expected form` | the item holds no `claudeAiOauth.accessToken` (another Claude Code version, or an API-key login) | sign in with the subscription account in Claude Code; else switch the module off |
| `HTTP 401` | the endpoint refused the token (revoked, or a login of another kind) | run Claude Code once; if it stays, sign out and in again in Claude Code |
| `HTTP 429` | the endpoint's rate limit | wait; the next run tries again |
| `HTTP <other>` | the endpoint failed or moved | wait a run; if it stays, the endpoint may have changed: switch the module off |
| `endpoint unreachable` | no network, or no answer within 15 seconds; a reset or refused connection is tried twice first, and the line on stderr names the system's error code, e.g. `(ECONNRESET)` | check the network; the next run asks again |
| `unexpected answer` | the answer is not JSON, or has no `five_hour` / `seven_day` with a numeric figure: the unofficial endpoint changed | switch the module off (`"enabled": false`) and look for a newer meter |
| `sign-in not read` | the token reader failed in a way it does not name | run `meter limits --dry-run` to see it again |
| `stale` | the running week's newest reading is over 24 hours old, there was work after it or the logs were not read since, and the endpoint is off (an old figure of the endpoint counts too: an upgrade from a build without `limits.oauthUsage` leaves it off): Claude Code has not run, or its status line is not the meter's (`meter doctor`), since then | run Claude Code once, or type the figure claude.ai shows: `meter limits record <percent>` |
| `stage failed` | the limits stage itself stopped (the store could not be written, or something unexpected); the line before it in the log names the error | run `meter limits` from a terminal to see it again |

Every reason but `stale` is the endpoint's, shown only with `limits.oauthUsage` on and only until a newer reading of the endpoint arrives. `meter limits` refuses (exit 2) while `limits.enabled` is off, and it reads the Keychain only with `limits.oauthUsage`.

### No notification comes

Run `meter notify test` (or the menu's `Settings › Notifications › Send a test`). It says which way the sample went.

| What you see | Cause | Fix |
|---|---|---|
| `Sent by Meter's own app`, and nothing appears | macOS does not let Corlecti Meter notify, or a Focus is on | System Settings › Notifications › Corlecti Meter: allow it. The entry is there after the first test. The first one only brings the question |
| the notification still has SwiftBar's or Script Editor's icon | the app with Meter's icon is not there: the install is from before it, or `install` said it could not make it | `meter install` |
| `Sent through SwiftBar`, and nothing appears | macOS does not let SwiftBar notify, or a Focus is on | System Settings › Notifications › SwiftBar: allow it. The entry is there after the first test. The first one only brings the question of macOS (Options › Allow): run the test again after it |
| `Sent through macOS itself`, and nothing appears | the same, for the program that shows it then | System Settings › Notifications › Script Editor. Or start SwiftBar: `meter doctor` says whether it shows Meter |
| sent through SwiftBar: a click opens the page, and SwiftBar says `SwiftBar is already running` | SwiftBar 2.1.1 takes the click for a second start | Dismiss: until then the rows of its menu are grey. The window may lie behind the browser; the SwiftBar icon in the Dock brings it up. SwiftBar's source has the correction already; it comes with a version after 2.1.1 |
| `notify test: ...` and exit 1 | the program that shows it failed | the line says why |
| the sample appears, but no notice came at 80% | the switches are off, the one at 80% was given in that window already (the one about speed does not count), or no reading arrived in the last 15 minutes | `meter config get limits.notify.fiveHour`; `meter limits` shows the newest reading; `sync.out.log` has a `notify:` line for each one that was given |
| the 5-hour limit burned fast, and no notice said so | its switch is off; less than 15% (`limits.notify.speedPoints`) went in 10 minutes; at that pace the limit would have lasted until its reset; 80% was used already, or the notice at 80% came first; or it was given once in that window | `meter config set limits.notify.speed true`, or `Settings › Notifications` in the menu; `meter config set limits.notify.speedPoints 10` makes it speak earlier. It needs two readings 5 to 20 minutes apart ([when it comes](configuration.md#notifications)) |
| an agent waited for long, and no notice said so | `notify.asleepMinutes` is not set; that wait was spoken of already; the Mac slept in between, which starts the count again; or the session waits for you, which is what `notify.sessionAsks` is for | `meter waiting` shows who waits now, or says why it cannot be told; `meter config set notify.asleepMinutes 45`, or `Settings › Notifications` in the menu. `sync.err.log` has a `waiting:` line when a full sync could not tell |
| a session ended or asked, and no notice said so | `notify.sessionDone` or `notify.sessionAsks` is off; the hooks are not connected (`hooks` of `notify` in `status.json`); you were at its app; it runs in iTerm2, Ghostty or Kitty, where Claude Code notifies; or one of [the other rules](configuration.md#notifications) | `meter config set notify.sessionDone true`, `meter hooks install`; `sync.err.log` has a `hook:` line when one failed |
| a notice about a session that is fine | a background command that is a server: it is spoken of once. Or the session works through a `claude -p` run whose log was not read yet | nothing; [waiting.md](waiting.md#how-sure-it-is) says what cannot be known |

In `sync.out.log` a run that ends with `sync: limits only` took in plan limits between two full syncs, and one with `sync: sessions only` wrote `status.json` anew because other sessions wait than before. A run with neither to do leaves no line.

### No dollar figure in "This week by product"

The table shows a dash in every ≈ API $ cell and names the reason under it ([configuration.md](configuration.md#plan-limits) says how the figure is made):

| Reason | What to do |
|---|---|
| `Claude Code used under 5% of the limit this week, too small a base for an estimate` | nothing: the figure comes back once Claude Code has used 5% of the week's limit |
| `the meter's records start after this week's window began` | nothing: a store younger than a week cannot price the whole window; the next week's window is covered |
| `this week has tokens of a model without a price` | update the meter (a newer price table); the next sync prices those tokens. If it asks for `meter reprice`, run it: the new table changes a figure you already have |
| `the meter measured no Claude Code cost in this week's window` | run `meter sync` (the store may not hold this week's logs yet); with remotes, check that each one is reached |
| `the split has no Claude Code row` | nothing to do: the endpoint did not report Claude Code this week |

No table at all while the 7-day figure is there: the endpoint's answer had no split, or one of another shape (the sync log then says `limits: by product: <n> skipped (unexpected shape)`).

## The dashboard on claude.ai shows no figures

The artifact page (`meter dashboard --artifact <dir>`, published by the owner of the board) holds no figure: it reads the board when it opens, with the viewer's claude.ai connector named `Corlecti Map`. The text it shows says what to do.

| The page says | Cause | Fix |
|---|---|---|
| `This page reads the owner's Corlecti Map board through your claude.ai connector named Corlecti Map. This view has no connector, so it shows no figures.` | the page was opened where the platform gives no connector (no viewer, or a view without connectors) | open the page in claude.ai while signed in |
| `Reconnect Corlecti Map in claude.ai Settings → Connectors.` | the connector's sign-in expired (`needs_reauth`) | reconnect it in Settings → Connectors |
| `Add (or choose) the Corlecti Map connector in claude.ai Settings → Connectors.` | the viewer has no `Corlecti Map` connector, or has not chosen one (`server_not_connected`, `selection_required`, `server_not_found`) | add or choose it in Settings → Connectors |
| `Reading the board is not allowed in this view.` | the page's capabilities were not declared, or a policy or a switch blocks them (`not_in_manifest`, `blocked_by_policy`, `not_granted`, `capability_disabled`, `capability_removed`) | the publisher declares the contents of `capabilities.json` for the page again |
| `Reading the board needs your approval.` and an `Approve` button (above the figures when some are already shown) | the platform asks before a read (`approval_required`) | press `Approve` |
| `the board has no usage table this page can read`, followed by `: <reason>` when the table exists but was refused (for example `required column "cost_usd" is missing`) | the board has no `Usage by day` table of this meter, or its columns changed | run `meter sync` once; then `meter publish --dry-run` lists the tables |
| `the board answered in an unexpected shape`, `the board did not answer; shown as of <time>` | a reply that is not a Map `map-datasets@1` answer, or the server was down (one retry is made); the last good figures stay | wait; the page reads again within five minutes |

The page also lists a table it refused (`the table is larger than this page reads`: more than 100 pages of 200 rows) in its header.

## Size

A text block body holds at most 64 KB (`MAX_BLOCK_BYTES` in `src/contract/period.ts`). A period block is a few kilobytes, so only `Pricing & basis` can come near the limit. A block over it is refused alone with the cause `size`; the others are written and the run exits 1. The history is not in a text block: it is in the two tables, where one stored row is at most 4096 bytes and one key at most 200 characters (a row over either is refused by name, see [Refusals](#refusals-of-publish-sync-and-reprice---publish)).

## Known limits of the tables

- **Host labels must be unique per board.** The `host` cell is part of every row key and the meter reads back and deletes only its own host's rows (this computer's and its remotes'). Two Macs with one label overwrite each other's rows. Give each Mac its own `hostLabel` in `config.json`, and pull a remote from one Mac only.
- **Never pull a remote that mirrors this Mac's `~/.claude`.** A request seen on two hosts is stored once, but prompts and 429 events are kept per host, so a remote that holds a copy of this Mac's logs counts those prompts and rate-limit hits twice.
- **`Activity by day` and the hour figures are not split by host.** The prompts and requests per day of every host are summed under this computer's label; only `Usage by day` (and a record's `rows`) carry a row per host, and only on a target with `"projects": "all"` and no `hostLabel` of its own. On a busy day a record's `other` row can sum several hosts and carries this computer's label.
- **A `hostLabel` change on a fresh store leaves the old label's rows.** The meter deletes only the keys of its own ledger; a store that has never written under the old label does not know those rows, so they stay on the table beside the new ones. Delete them in Map by hand.
- **A zone change, or any change that moves counts between rows, lands only with `meter publish --allow-shrink`.** The background `sync` never lowers history, so until you run the flag by hand it repeats the `refused:` line and the table keeps its old rows.
- **`Activity by day.requests` is empty before the first request in your store.** A day with prompts from before it has no value there, not `0`.
- **Only the current and the previous month are rewritten.** An older month block keeps what it showed when the month after it ended; a month written before the tables still carries its JSON.

## Projects, targets and the public board

| Topic | What to know |
|---|---|
| target-shaped config | `publish` is one object (the target `default`) or a list of named targets. Adding a second target is by hand: turn the object into a list, with the old object as the element `"name": "default"`, and paste the new element next to it |
| `meter map init --target <name>` | prints a CLOSED element: `"projects": []`, `"byHour": false` (which also stops the hours table), `"hostLabel": "<name>"` and the `url`. A board made from it shows no project name and no computer name until you loosen a key by hand |
| `meter projects [--json]` | lists every display name of the store with its 30-day cost and `on` or `off` for each target; `meter projects <target> add <name...>` and `remove` change one target's list (`--dry-run` shows the result). `remove` on a target that publishes `"all"` is refused: write a list by hand once |
| one key per target | `security add-generic-password -U -s corlecti-meter -a <target> -T /usr/bin/security -w`; the target `default` uses `-a "$USER"`, so the same command with `-a "$USER"` for another target overwrites the key of `default` |
| `byHour` | `false` leaves `days[].by_hour` out of the period records and stops the `Requests by hour` table; `tables` (see [Configuration](configuration.md)) switches each optional table of a target |
| `hostLabel` | a target's `hostLabel` replaces the computer name in the `host` cell of every row. It must be unique per board, and a change on a fresh store leaves the old label's rows (see [Known limits](#known-limits-of-the-tables)) |

**Known limitation: `meter projects <target> remove X` can leave X public.** The command exits 0 and writes the new list. The rows of X already in `Usage by day` are replaced by `other` rows only when no figure of that date drops: a date that the no-shrink guard refuses (the store holds less than the table: a rebuilt store, another Mac) keeps its rows, so X stays in them until `meter publish --allow-shrink` lowers them. The refusal is loud: `publish` and `sync` exit 1 on every run with a `refused: Usage by day: <date>: ...` line, but only the launchd log carries it, and the menu bar shows the failed run of the target. Read `sync.err.log` after a `remove`.

**Two roots, one display name.** The list is by display name, so two project roots that carry one name are published summed under an allowlisted name. `publish` and `sync` say so on stderr every run (`warning: display name "x" is shared by N roots; this target lists it, so their usage is published summed under it`), and `meter projects` marks the name `shared by N roots`. Give the roots different names with `aliases` in `config.json` if you want them apart.

## The menu bar

No icon at all:

| What you see | Cause | Where to look |
|---|---|---|
| SwiftBar runs, `meter doctor` says that it shows Meter, and there is no icon in the menu bar | macOS itself may be hiding it, and `doctor` cannot see that. macOS 26 and later has a switch per app; on a Mac with a notch an item without room is not drawn. We have not reproduced either: these are the places to look | System Settings › Menu Bar, under `Allow in the Menu Bar`: is SwiftBar on? Then quit a few other menu bar apps, to see whether the icon appears when there is room beside the notch |

The title turns red and the menu says why:

| Line | Cause | Fix |
|---|---|---|
| `config: <path> is not valid JSON. A copy from before meter's last change is at <path>.bak.` (or a bad value named by its key, with the same sentence) | `config.json` was edited by hand after the last `meter menubar` or `meter projects`, which left the copy beside it | fix the key the message names, or restore the copy: `cp <path>.bak <path>` |
| `status.json is missing or unreadable`, `... from another version of the meter` | the file is absent, broken or written by another build | `meter doctor` names what to mend; else `meter status`, and `meter install` after a build change |
| `Out of date — updated <age>` (or `— last sync <age>`) | nobody rewrote `status.json` for 3 times the job interval: the Mac slept through the runs (launchd skips them; the job runs again on wake), the job is dead (the `node` path of an nvm install changed), or its status stage refuses and keeps the old file (a price table that changes a figure: the submenu then says `Meter's prices changed` and names `meter reprice`; or an update of Meter that `meter install` did not follow: the submenu then says `Meter was updated, the background job was not`, and `meter install` is the fix) | its submenu: `Sync now`; if it stays red, `Open the job log` and `Show the job in Terminal`; `meter sync` in a terminal shows the refusal; `meter install` again after a node upgrade |
| `Settings file has an error` (red, in place of `Out of date`) | the menu is out of date and the last line of the job log (written after `status.json`) is a refusal of `config.json` (an invalid file or a bad key); the meter never repairs the file itself | open its submenu: the line names the key or the file; `Open config.json` opens the file (shown only when the path is plain), fix the named key and click `Sync now`. When the line mentions a copy, `config.json.bak` beside the file is `config.json` as it was before meter's last change: `cp config.json.bak config.json` restores it. Any `meter` command prints the same refusal. A value that a newer Meter allows and the installed copy does not is refused in the same words: `meter install` is then the fix |
| `Nothing is published: a setting is not known to this copy of Meter` (red) | `config.json` holds a key or a word that the installed copy does not know (`unknownSettings` in `status.json`). Logs are read and notices given; nothing is sent, because the key may be one that holds something back. The switches of the menu are grey meanwhile | after an update of Meter: `meter install` renews the copy. A typing error: the submenu names the key and the nearest one; correct it in `config.json`, then `Sync now` |
| `New logs could not be read; these are the earlier figures` (on the page) | the reading behind `Open dashboard` wrote no new page, or was cut off | `meter dashboard --refresh` in Terminal says why |
| `Syncing… started <age>` (grey, in place of `Sync now`) | a sync holds the instance lock right now; the figures change when it ends. A click on `Sync now` made while a run is going is answered by a full sync on the job's next tick (at most 5 minutes) | wait; a full sync takes about a minute. After half an hour the row is `Sync now` again; if it keeps coming back, look in the job log |
| `Notifications do not come: <reason>` (red; since when is in its submenu) | a notification is switched on, and the last one could not be shown, or it could not be told which sessions wait | `meter doctor` names the command: `meter notify test`, or `meter waiting`. The line goes when a notification is shown again. macOS hides one it has no permission for without telling the program, so that case is not seen: [No notification comes](#no-notification-comes) |
| `node or app copy is gone` | the node binary or the app copy the job runs has vanished | `meter install` |
| a target line `refused ...` or `failed ...` | the last real `sync` of that target did not succeed | the same messages as in the table above; `meter sync` shows them |
| `Last read: ... ago` in red | the last successful read of the logs is older than 7 days; Claude Code deletes old transcripts after its retention period, so a long gap loses days | run `meter sync` and check the job |
| `Claude Code X logs only partly read: totals may be low, update Meter` (red) | the log format of a new Claude Code is not known to this version | `npm i -g corlecti-meter@latest`, then `meter install`: see `Reading them` under [What `meter doctor` says to fix](#what-meter-doctor-says-to-fix) |
| `warnings` of `status.json` | any other warning, such as `unpriced model "x": N tokens carry no logged cost` is in the file but is not shown in the menu | `meter status --dry-run` prints them |

Lines that are not failures:

| Line | Meaning |
|---|---|
| `Plan limits: 7d 63% ⚠ · …` in the menu (not in the title) | at the average pace of the running week so far, the 7-day limit may not last until it resets; the first line of the submenu says it as the page does, with a day only late in the week ([why](forecast.md)). Without the ⚠ that line may be `The weekly limit: it will be close`. Both go when the shown 7-day reset is another one (a new week) |
| `Plan limits: no current reading`, `7 days: no current reading` | the reset of the last reading has passed, so its percentage says nothing about now; the next answer in Claude Code brings a new one |
| `Plan limits:` figures newer than the last sync | the status line's `spool/last.json` holds a newer reading than `status.json`: the menu shows it (the same reset keeps the higher figure) |
| `Settings › <name> › Publish to this board` | ticked while the target is on; a click runs `meter config set publish.<name>.enabled true\|false`, then `meter status`. A target that is off reads `<name>: off` in the group |
| `No Claude Code logs yet: use Claude Code once, then Sync now` | nothing was ever read and Claude Code has left no log in `~/.claude` (`noLogs` in `status.json`); the title stays neutral. A `claudeDir` set in the config that is not there is still red |
| `Settings › No board configured: the figures stay on this Mac` | no target has a board id, so nothing is published; `Run setup…` can make a board |
| `Targets · …` instead of `Maps · …` | one of the targets is a `file` target |

Clicking a project of a target that publishes `"all"` shows nothing and changes nothing: `meter projects` refuses to remove from `"all"`. Turn the target into a list once by hand.

## Refusals of `config set`

Exit 2, the file unchanged:

| Message | Fix |
|---|---|
| `config set: the config has no publish target "<name>"` | the name is not in `publish`; `meter config get` lists the targets |
| `config set: unexpected argument "<key>": <key> is changed by: …` | the key has a command of its own (`meter menubar`, `meter projects`, `meter map init … --write`) |
| `… is not a setting of config set …; edit config.json` | paths, `service`, `remotes`, `aliases`, `.kind`, `.dir`: edit the file |
| a key path and `expected …` | the value does not fit the key (`planPriceUsd` above 0, a boolean as `true` or `false`) |
| the wording of `limits.oauthUsage` and `to turn it on anyway: …` | add `--yes` once you have read it |

## Install and uninstall

| Symptom | Cause | Fix |
|---|---|---|
| `<what> is <path>, which lies under ~/Documents: macOS does not let a background job read there` (exit 2; the same for `~/Desktop`, `~/Downloads` and iCloud Drive, `~/Library/Mobile Documents`) | a path the job needs (`dbPath`, `statusPath`, `appDir`, the plugin folder) is under a folder macOS keeps background jobs out of | move it with `config.json` or the matching `METER_*` variable |
| `install: --db is not accepted` (also `--config`; `--json` is refused the same way) | the job reads the default config and takes no flags | set it in `~/.config/corlecti-meter/config.json` |
| `METER_DB is set in this shell, and the background job will not have it` | an environment path in your shell would make the install differ from what the job runs | unset it, or set the path in the config |
| `appDir ... is not empty and was not made by meter install` (exit 2) | the folder has no install marker: a copy from an earlier build, or yours | remove the folder by hand once, then `meter install` |
| `uninstall` says `kept ... (no install marker: meter did not install it)` | the same marker rule | remove that folder by hand |
| `install: the files are in place but the job did not load after 3 attempts: ... Bootstrap failed: 5: Input/output error` (exit 1) | launchd had not finished unloading the previous job; `install` already waits a second and tries three times | wait a few seconds and run `node dist/cli.js install` again: a rerun is safe |
| the job stays loaded after `uninstall` | a failing `launchctl bootout` is swallowed (it is also the normal "not loaded" case) | `launchctl print gui/$(id -u)/com.corlecti.meter`; `launchctl bootout gui/$(id -u)/com.corlecti.meter` |
| a Keychain item stays after `uninstall` | the target was removed from the config before `uninstall`, which deletes the items of the current targets | `security delete-generic-password -s corlecti-meter -a <name>` |
| the menu bar is always red with `status.json is missing or unreadable`, and `statusPath` holds a `}` | the plugin reads its path with a shell default that ends at the first `}` | use a path without `}` |
| `node <app>/cli.js uninstall` run from the installed copy | the plan then takes the app folder's own listing for the build, so files of an older build stay and are named `kept ...`; `install` is refused from there (no plugin template beside it) | run `install` and `uninstall` from the clone: `node dist/cli.js uninstall` |
| the job logs grow | `~/Library/Logs/corlecti-meter/sync.out.log` and `sync.err.log` are never rotated | empty them by hand when they are large |
| `meter install` run with `sudo` | it is not refused: it writes into root's launchd domain and root's home | run it as your own user |
| `uninstall` says `nothing is installed` | there is no app copy, plist, menu bar file or log, and no job was running | nothing to do |
| `settings.json` `holds bytes that are not UTF-8 text` or `names "<key>" twice` | meter would change those bytes, or guess which of the two counts | save the file as UTF-8, or take one of the two out |
| `statusline install: ... is a symbolic link` or `lies in the git work tree` (exit 2) | meter writes no `settings.json` that is a link or tracked | add the printed snippet by hand to the file the link points at |
| `statusline install: ... statusline.js is not there: run \`meter install\` first` | the app copy is older than the status line, or missing | `meter install`, then `meter statusline install` |
| `meter doctor --all` says `status line: node <path> is gone` | that version of Node was removed | `meter statusline install` rewrites the node path |
| the status line is empty, your own line too, and `doctor` finds nothing | the Node it runs is there and cannot start, for example after Homebrew moved a library it needs | run that Node by hand to see why; `meter statusline install` once `node` works again |
| `statusline uninstall` says `kept ...: the status line is not the one meter installed` | the line was changed after install | restore by hand: the line meter replaced is printed |
| no `limits-*.jsonl` in `spool/` after a prompt | the line is not installed, the spool folder is missing, or the plan reports no limits (only Pro, Max and Ultra plans do, after the first answer) | `meter doctor`; `meter statusline install` creates the folder |
| `Corlecti Meter needs Node 22.15 or later; this is Node <version>.` (exit 1) | an older Node lacks a part of `node:sqlite` that the meter uses | install Node 22.15 or later, then run the command again; run `meter install` once more so that the job uses the new Node too |
| `ExperimentalWarning: SQLite is an experimental feature` | Node's `node:sqlite`; `dist/cli.js` hides it, so it shows only from a script that imports the build | harmless; `node --disable-warning=ExperimentalWarning <script>` silences it |

## Numbers that look wrong

| Looks like | Is |
|---|---|
| `cost_usd` is `null`, `n/a` in the menu | everything in that scope is unpriced: the model has no price in `pricing/anthropic.json`; its tokens are in `unpriced_tokens`. A null is not zero |
| the trend of a month in progress is strongly negative | it compares with the whole previous month; only closed periods give a like-for-like percentage |
| `output` tokens are low | transcripts record a placeholder for streamed output; the store keeps the largest value it saw, so output is a lower bound |
| a day before the first run is missing | Claude Code deletes old transcripts; the store is the durable copy from the day the meter first ran |
| a continued session looks double-counted | it is netted: the successor's own cost is its figure minus its predecessor's |
| a session forked with `/branch` or `claude --fork-session` costs less than Claude Code's `/usage` says in it | that figure starts at the cost of the session it was forked from; Meter counts the shared work once, in the first session, and prices the fork's own requests from the log |
