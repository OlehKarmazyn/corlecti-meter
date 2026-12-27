# The Corlecti Map board, after the setup

The person does this part, because it needs a key. The key goes into **their own terminal**, never into the chat.

1. They sign in at https://map.corlecti.com (a free account is enough) and make a key that may create boards. It is shown
   once.
2. They type these lines one by one. The first and the third wait for a key, and nothing shows while it is typed. For the
   third they make a second key, one that opens only the new board: this is the key the background job uses.

   ```sh
   read -rs CORLECTI_MAP_KEY && export CORLECTI_MAP_KEY
   corlecti-meter map init --board-name "AI Usage" --write
   security add-generic-password -U -s corlecti-meter -a "$USER" -T /usr/bin/security -w
   unset CORLECTI_MAP_KEY
   ```

3. When they are back, `corlecti-meter doctor` names the board in "Leaves this Mac". If it does not, ask what the second line
   printed.

What is sent: from now on the background job sends the daily figures every hour, project names included. To see it before it
goes, they run `corlecti-meter publish --dry-run`. To send only chosen projects, or none of the names, see
[the settings](https://github.com/OlehKarmazyn/corlecti-meter/blob/main/docs/configuration.md#publish-targets). Plan limits
stay on this Mac until they run `corlecti-meter config set limits.publish true`.

To stop: `corlecti-meter config set publish.default.enabled false`. The board stays theirs; Meter never deletes it.
