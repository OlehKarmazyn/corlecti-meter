// The launchd job: `node app/cli.js sync --scheduled` every `tickSeconds` and once at load, logging under ~/Library/Logs.
// The command itself runs the full sync once per `service.intervalSeconds`, and between two of them only reads the limits and
// looks which sessions wait (`src/cli/sync.ts`).
// ProcessType is Standard, not Background: macOS throttles a Background job's CPU and disk so hard that one sync took 3-15
// minutes instead of well under one on a large store, so a click on "Sync now" found it still running. launchd gives a job
// a bare PATH and never the shell's nvm, so the program is the absolute node path.

export interface PlistSpec {
  label: string;
  nodePath: string;
  cliPath: string;
  /** launchd's StartInterval: how often the scheduled command looks whether anything is due */
  tickSeconds: number;
  stdoutPath: string;
  stderrPath: string;
}

/** What a launchd job gets for PATH: the system directories only. */
export const JOB_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

const escapeXml = (text: string): string =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

export const unescapeXml = (text: string): string =>
  text
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");

const str = (text: string): string => `<string>${escapeXml(text)}</string>`;

export function renderPlist(spec: PlistSpec): string {
  const program = [
    spec.nodePath,
    "--disable-warning=ExperimentalWarning",
    spec.cliPath,
    "sync",
    "--scheduled",
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${str(spec.label)}
  <key>ProgramArguments</key>
  <array>
${program.map((item) => `    ${str(item)}`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    ${str(JOB_PATH)}
  </dict>
  <key>StartInterval</key>
  <integer>${spec.tickSeconds}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Standard</string>
  <key>StandardOutPath</key>
  ${str(spec.stdoutPath)}
  <key>StandardErrorPath</key>
  ${str(spec.stderrPath)}
</dict>
</plist>
`;
}
