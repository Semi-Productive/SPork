/**
 * Every action host this parser recognizes, as one exported list so the native
 * sides can be checked against it: `tools/verify-ios-quick-actions.test.js`
 * asserts every `UIApplicationShortcutItems` entry in `ios/App/App/Info.plist`
 * points at one of these, and `tools/verify-android-url-hosts.test.js` asserts
 * `AndroidManifest.xml` declares each of them. A Karma spec cannot read files, so that contract has no other place
 * to live — which only holds if this array is what the parser actually branches
 * on, hence the types below being derived from it rather than repeated.
 */
export const QUICK_ACTION_HOSTS = ['add-task', 'today', 'inbox', 'schedule'] as const;

type QuickActionHost = (typeof QUICK_ACTION_HOSTS)[number];

/**
 * The two never-gated work contexts — see NAVIGATE_ROUTES in
 * `app-uri-quick-actions.service.ts`. `add-task` opens UI instead of navigating,
 * and `schedule` is feature-gated, so each is its own action.
 */
export type AppUriQuickActionTarget = Exclude<QuickActionHost, 'add-task' | 'schedule'>;

export interface AppUriAddTaskBarAction {
  type: 'add-task';
}

export interface AppUriNavigateAction {
  type: 'navigate';
  target: AppUriQuickActionTarget;
}

export interface AppUriScheduleAction {
  type: 'schedule';
}

export type AppUriQuickAction =
  | AppUriAddTaskBarAction
  | AppUriNavigateAction
  | AppUriScheduleAction;

const isQuickActionHost = (host: string): host is QuickActionHost =>
  (QUICK_ACTION_HOSTS as readonly string[]).includes(host);

/**
 * Parses the UI-only actions on the app's custom URL scheme
 * (`com.super-productivity.app://`, or `superproductivity://` on desktop): `add-task` (opens the quick-add-task input bar), the two
 * navigation actions `today` / `inbox`, and `schedule` (the Android widget's
 * event taps). The first three are what the iOS home
 * screen quick actions and the Android launcher shortcuts (long-press the app
 * icon) resolve to — each `UIApplicationShortcutItem` / `res/xml/shortcuts.xml`
 * entry carries one of these URLs and the native side just opens it, so the
 * whole mapping lives here (`tools/verify-android-shortcuts.test.js` checks the
 * Android side against `QUICK_ACTION_HOSTS`).
 *
 * Reached on iOS and Android. Android routes custom-scheme URLs per declared
 * host, so each host here also needs a `<data>` entry in `AndroidManifest.xml`
 * (`tools/verify-android-url-hosts.test.js` checks that). On desktop the
 * Electron protocol handler opens `add-task` itself and forwards
 * `superproductivity://today` / `inbox` here; the macOS dock menu and Windows
 * jump list use all three. Documented in wiki 3.01 §4.
 *
 * Unlike `create-task`/`complete-task` (see `parse-app-uri-task-action.ts`)
 * these never write anything: they only open UI the user could have reached by
 * tapping. That is why they need no validation, length caps, or snack feedback —
 * the navigation itself is the feedback. None reads a parameter:
 * `schedule?day=YYYY-MM-DD` is accepted, but Schedule opens on today (#12237).
 *
 * `add-task` (not `create-task`) matches the desktop Electron protocol action
 * of the same name, which already means "open the quick-add bar"
 * (`IPC.SHOW_ADD_TASK_BAR`); `create-task` is deliberately the *other* thing.
 *
 * Returns `null` for any other or unrecognized URL, including the task actions
 * and the OAuth callbacks handled elsewhere.
 */
export const parseAppUriQuickAction = (url: string): AppUriQuickAction | null => {
  let urlObj: URL;
  try {
    urlObj = new URL(url);
  } catch {
    return null;
  }

  // Custom URL schemes are non-special per the WHATWG URL spec, so the host
  // component is not auto-lowercased (unlike http/https) — normalize
  // explicitly, matching `parseAppUriTaskAction` and the desktop handler.
  const host = urlObj.hostname.toLowerCase();
  if (!isQuickActionHost(host)) {
    return null;
  }

  if (host === 'add-task' || host === 'schedule') {
    return { type: host };
  }
  return { type: 'navigate', target: host };
};
