import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Exec } from "../secrets/index.js";
import { NOTIFIER_ICNS } from "./notifier-icon.js";

// The small app that shows Meter's notices. macOS draws a notification with the icon and the name of the app that sends it,
// and it sends nothing with another app's picture: so `meter install` makes an app of its own on this Mac, from the applet
// template every macOS has, with a delegate of ours. A click comes back with the notification's data only to an app whose
// delegate is there before the launch ends, which an `osacompile` applet's is not. Signed for this Mac only, no Apple account.

export const CP = "/bin/cp";
export const OSACOMPILE = "/usr/bin/osacompile";
export const PLUTIL = "/usr/bin/plutil";
export const CODESIGN = "/usr/bin/codesign";
export const TEMPLATE = "/Library/Application Support/Script Editor/Templates/Cocoa-AppleScript Applet.app";

/** Its name in the notification and in System Settings › Notifications. */
export const NOTIFIER_NAME = "Corlecti Meter";
/** macOS keeps the permission to notify under this id: a change would make it ask again. */
export const NOTIFIER_ID = "com.corlecti.meter.notifier";

/** The script the template's menu names as the app's delegate. */
const DELEGATE = "CocoaAppletAppDelegate.scpt";

export const notifierPath = (appDir: string): string => join(appDir, `${NOTIFIER_NAME}.app`);

/** Whether the app was made whole, and the way it is made now: one of the older make has no delegate. */
export const notifierMade = (appDir: string): boolean =>
  existsSync(join(notifierPath(appDir), "Contents", "Resources", DELEGATE));

/** What the template says of itself that the app of the notices has no use for; which of them are there differs by macOS. */
const UNUSED_KEYS = [
  "CFBundleIconName",
  "CFBundleDocumentTypes",
  ...[
    "AppleEvents",
    "AppleMusic",
    "Calendars",
    "Camera",
    "Contacts",
    "HomeKit",
    "Microphone",
    "PhotoLibrary",
    "Reminders",
    "Siri",
    "SystemAdministration",
  ].map((name) => `NS${name}UsageDescription`),
];

// Started with a title, a text and maybe a key it shows them, the key as the notification's data. Started by a click on a
// notification, or clicked while it still runs, it runs `open.sh` with that key and takes the notification away. Started with
// nothing it opens the page. It ends by itself. The text arrives as arguments of the process: it is data, never a part of the
// script. `note` is a reserved word of AppleScript: a parameter of that name loses the data of the launch.
const SCRIPT = `use framework "Foundation"
use framework "AppKit"
use scripting additions

script CocoaAppletAppDelegate
	property parent : class "NSObject"
	-- the keys of the clicks answered: macOS may tell of the click that started the app a second time
	property answered : {}

	on applicationWillFinishLaunching:aNotification
		current application's NSUserNotificationCenter's defaultUserNotificationCenter()'s setDelegate:me
	end applicationWillFinishLaunching:

	on applicationDidFinishLaunching:aNotification
		set clicked to missing value
		try
			set clicked to aNotification's userInfo()'s objectForKey:"NSApplicationLaunchUserNotificationKey"
		end try
		if clicked is not missing value then
			my answer(clicked)
		else
			set argv to (current application's NSProcessInfo's processInfo()'s arguments()) as list
			if (count of argv) > 2 then
				set shown to current application's NSUserNotification's alloc()'s init()
				shown's setTitle:(item 2 of argv)
				shown's setInformativeText:(item 3 of argv)
				if (count of argv) > 3 then shown's setUserInfo:(current application's NSDictionary's dictionaryWithObject:(item 4 of argv) forKey:"key")
				current application's NSUserNotificationCenter's defaultUserNotificationCenter()'s deliverNotification:shown
			else
				my openFor("")
			end if
		end if
		my performSelector:"done:" withObject:(missing value) afterDelay:2
	end applicationDidFinishLaunching:

	on userNotificationCenter:aCenter didActivateNotification:clicked
		my answer(clicked)
	end userNotificationCenter:didActivateNotification:

	on answer(clicked)
		set heldKey to ""
		try
			set held to clicked's userInfo()'s objectForKey:"key"
			if held is not missing value then set heldKey to held as text
		end try
		current application's NSUserNotificationCenter's defaultUserNotificationCenter()'s removeDeliveredNotification:clicked
		if answered contains heldKey then return
		set end of answered to heldKey
		my openFor(heldKey)
	end answer

	on openFor(heldKey)
		try
			do shell script "/bin/sh " & quoted form of POSIX path of (path to resource "open.sh") & " " & quoted form of heldKey
		end try
	end openFor

	on done:sender
		current application's NSApp's terminate:me
	end done:

	on applicationShouldTerminate:sender
		return current application's NSTerminateNow
	end applicationShouldTerminate:
end script
`;

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

export interface NotifierParts {
  appDir: string;
  /** what a click runs: the node of the install and the installed program */
  nodePath: string;
  cliPath: string;
}

/** Where the app is made before it takes its place; one that is still there is what a killed run left. */
const buildFolder = (appDir: string): string => join(appDir, ".notifier-build");

/**
 * Makes the app anew, beside the one there, and puts it in its place only when it is whole and signed: a step that fails, or a
 * run that dies, leaves the app of before as it was. The error says which program failed.
 */
export async function buildNotifier(exec: Exec, { appDir, nodePath, cliPath }: NotifierParts): Promise<void> {
  const work = buildFolder(appDir);
  try {
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    // the app takes its name from its file name, so it is made under the real one
    const app = notifierPath(work);
    try {
      // -X: without the extended attributes, which `codesign` refuses
      await exec(CP, ["-R", "-X", TEMPLATE, app]);
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error);
      throw new Error(`macOS's applet template ${TEMPLATE} could not be copied: ${said}`);
    }
    const resources = join(app, "Contents", "Resources");
    if (!existsSync(join(resources, DELEGATE))) {
      throw new Error(`macOS's applet template ${TEMPLATE} has no ${DELEGATE}`);
    }
    // ours in place of the template's delegate, and nothing in the script it would run
    const scripts: [string, string, string][] = [
      ["delegate.applescript", SCRIPT, join(resources, DELEGATE)],
      ["main.applescript", "", join(resources, "Scripts", "main.scpt")],
    ];
    for (const [name, source, compiled] of scripts) {
      writeFileSync(join(work, name), source);
      await exec(OSACOMPILE, ["-o", compiled, join(work, name)]);
    }
    writeFileSync(join(resources, "applet.icns"), Buffer.from(NOTIFIER_ICNS, "base64"));
    const program = `exec ${quoted(nodePath)} ${quoted(cliPath)}`;
    writeFileSync(
      join(resources, "open.sh"),
      `[ -n "$1" ] && ${program} notify open "$1" >/dev/null 2>&1\n${program} dashboard --open --refresh >/dev/null 2>&1\n`,
    );
    // a newer macOS takes the icon from a catalogue of the compiled app before `applet.icns`
    rmSync(join(resources, "Assets.car"), { force: true });
    // the template's languages; `Base.lproj` holds the menu that names the delegate
    for (const name of readdirSync(resources)) {
      if (name.endsWith(".lproj") && name !== "Base.lproj") {
        rmSync(join(resources, name), { recursive: true });
      }
    }
    const plist = join(app, "Contents", "Info.plist");
    for (const key of UNUSED_KEYS) {
      try {
        await exec(PLUTIL, ["-remove", key, plist]);
      } catch {
        // this macOS writes no such key
      }
    }
    await exec(PLUTIL, ["-replace", "CFBundleIdentifier", "-string", NOTIFIER_ID, plist]);
    await exec(PLUTIL, ["-replace", "CFBundleName", "-string", NOTIFIER_NAME, plist]);
    await exec(PLUTIL, ["-replace", "CFBundleDisplayName", "-string", NOTIFIER_NAME, plist]);
    // no icon in the Dock while it runs
    await exec(PLUTIL, ["-replace", "LSUIElement", "-bool", "true", plist]);
    // the changes above broke the signature the template had
    await exec(CODESIGN, ["--force", "--sign", "-", app]);
    rmSync(notifierPath(appDir), { recursive: true, force: true });
    renameSync(app, notifierPath(appDir));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Removes the app and what a killed build left; false when there was neither. */
export function removeNotifier(appDir: string): boolean {
  let found = false;
  for (const path of [notifierPath(appDir), buildFolder(appDir)]) {
    if (lstatSync(path, { throwIfNoEntry: false }) === undefined) continue;
    rmSync(path, { recursive: true });
    found = true;
  }
  return found;
}
