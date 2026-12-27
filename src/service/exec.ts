import { execFile } from "node:child_process";
import type { Exec } from "../secrets/index.js";

// The one runner that really starts `launchctl` and `security`. Only the registration in `src/cli/index.ts` and the hook's
// `src/hook/run.ts` import it: every command takes its `exec` as a required argument, so a test that forgets one cannot reach
// the machine.

export const LAUNCHCTL = "/bin/launchctl";

export const realExec: Exec = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { encoding: "utf8", timeout: 30_000 }, (error, stdout, stderr) => {
      if (error) {
        const said = stderr.trim().slice(0, 200);
        // the exit status travels with the error: `deleteKey` tells "no such item" (44) from a failure by it
        reject(
          Object.assign(new Error(`${file} ${args[0] ?? ""} failed${said === "" ? "" : `: ${said}`}`), {
            code: error.code,
          }),
        );
      } else resolve({ stdout });
    });
  });
