# A public board, and a card for your profile

A second publish target gives a public page its own board, key and privacy settings, from the same store and the same background job.

The target `public` is missing from your config at first, so `map init --target public` reads the Keychain account `public`, and that account is empty until you seat a key there. `CORLECTI_MAP_KEY` is refused for this command, because the config already holds the target `default` and a variable has one value. A Map key is shown once, so the sequence needs two keys, minted one after the other.

1. In [Corlecti Map](https://map.corlecti.com) (you need an account there) mint a key that may create boards. Copy it when it is shown.
2. Seat it under the account `public`: `security add-generic-password -U -s corlecti-meter -a public -T /usr/bin/security -w` (paste the key at the prompt). The same command with `-a "$USER"` would overwrite the key of the target `default`.
3. Make the board, nested under a board of your choice if you like:

   ```sh
   corlecti-meter map init --target public --board-name "AI Usage public"     # add --parent <board id> to nest it
   ```

4. Paste the element it prints into the `publish` list of `~/.config/corlecti-meter/config.json`. With no `publish` in the config yet, write `"publish": [ <the printed element> ]`. A config that has the single object `"publish": {…}` becomes a list by hand: the old object turns into the element named `default`.
5. In Corlecti Map mint a second key seated on that board, and seat it with the SAME command as in step 2 (`-U` replaces the first key): `security add-generic-password -U -s corlecti-meter -a public -T /usr/bin/security -w`. From now on `publish --target public` sends that key to that board.
6. Choose which projects the page names: `corlecti-meter projects public add <project...>`, and read the list with `corlecti-meter projects`. **For a card, or to name none, leave this step out.**
7. Publish: `corlecti-meter publish --target public`.
8. Share the board's public link from Corlecti Map itself (the board's sharing setting belongs to its owner).

The printed element is closed on purpose: `"projects": []`, `"byHour": false` (which also stops the hours table), `"hostLabel": "public"` and the `url` the board was made on. A board made from it shows no project name and no computer name until you loosen a key by hand. <!-- claim: public-line-closed --> Each target sends its own key to its own board. <!-- claim: own-key-own-board -->

```json config
{
  "publish": [
    { "name": "default", "boardId": "<board id of your full board>" },
    { "name": "public", "boardId": "<board id of the public board>", "projects": ["my-site"], "hostLabel": "public" }
  ]
}
```

With two or more targets every output line starts with `[<name>]`, and `CORLECTI_MAP_KEY` is refused: each target reads its own Keychain item. Host labels must be unique per board: two Macs with one label overwrite each other's rows (see [known limits](troubleshooting.md#known-limits-of-the-tables)). [security.md](security.md) has the per-target table and [configuration.md](configuration.md) every config key.

## A card for your GitHub profile or site

A card is a picture of one figure from the board, in a light and a dark version. Corlecti Map draws it anew after Meter has published; GitHub keeps its own copy, so it can be an hour or more behind.

**Never share the board `default` for it.** Whoever has the link can read the text blocks of a board, and those of `default` name your projects. Use the board of the target `public` above, with `"projects": []`: its text names no project, and the figures of all of them are summed up as `other`. What a visitor can read there: the cost, requests, prompts and tokens of today, of 7 and 30 days and of each month, by model, and the prompts and active days of each month. The rows of a table they do not see. If you do not want your cost public, do not share a board.

1. Make the target `public` as above **without step 6**, so that `"projects": []` stays, and publish it once. A project that was named once stays in the text of an older month until you delete that text in Corlecti Map.
2. In Corlecti Map open that board and press **Share**. Under “Who can open it” choose **Anyone with the link**, and press **Create a share link**.
3. Open the table `Activity by day` (prompts) or `Usage by day` (tokens, cost). Choose **Line chart** or **Number**, the column, its sum, and day or month. Bars and the table itself have no card.
4. In the table's panel press **Show headline on the public page**, then **Copy GitHub card** under it. A board shows at most four such figures.
5. Paste it into the README of the repository that has your user name, or into the HTML of your site. It is a picture with a link to the board.

To take it down press **Hide headline on the public page**. The card is empty within half an hour, on GitHub a little later.

These are clicks of yours in Corlecti Map: Meter shares nothing, and has no command for it. `corlecti-meter uninstall` leaves the board, its link and its card as they are.

## Ask an agent about a board

An agent that is connected to Corlecti Map reads the tables of your private board: Claude Code with a key for it, or claude.ai with the Corlecti Map connector. Ask which project, model or day cost the most, and what changed since last month. The board tells it how to read the figures ([how agents read it](how-agents-read-the-map.md)). It knows days, projects and models; single sessions are not on a board, ask `corlecti-meter session` for one.
