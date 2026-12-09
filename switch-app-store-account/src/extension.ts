import * as accessibility from "@swipt/api/ios/accessibility";
import type {
  AccessibilityElement,
  AccessibilitySelector,
  AccessibilitySnapshot,
} from "@swipt/api/ios/accessibility";
import * as device from "@swipt/api/ios/device";
import * as input from "@swipt/api/ios/input";
import { defineAction, defineExtension, type Schema } from "@swipt/api/swiplet";

import {
  deleteAccount,
  findAccount,
  readAccounts,
  saveAccount,
  type Account,
} from "./storage";

const app = "com.apple.Preferences";
type Screen = { width: number; height: number };

const tapTimeoutMs = 3_000;
const sheetRetryMs = 800;
// Measured on iOS 27.2 (24B115): an alert takes taps from 450 to 460 ms after the tap that presents it, however its
// pixels move, and the sign-out button takes them 100 ms after the row tap, while its title still slides in.
const alertPresentMs = 500;
// Measured on iPadOS 27.3 (24C5037i): Settings lists its elements 400 ms after its launch returns, drops taps at up to
// 500 ms, and took them all from 521 ms.
const launchPresentMs = 550;
const signOutMs = 5_000;
const signOutButtonWaitMs = 2_000;

type SwitchResult = "signedIn" | "needsAttention";

const emailJsonSchema = {
  type: "object",
  properties: {
    email: {
      type: "string",
      description: "The saved Apple Account email.",
    },
  },
  required: ["email"],
  additionalProperties: false,
};

const emailInput: Schema<{ email: string }> = {
  "~standard": {
    version: 1,
    vendor: "switch-app-store-account",
    validate(value) {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return { issues: [{ message: "expected an object with email" }] };
      }
      const { email, ...rest } = value as Record<string, unknown>;
      const extra = Object.keys(rest);
      if (extra.length > 0) {
        return {
          issues: extra.map((key) => ({
            message: "unknown property",
            path: [key],
          })),
        };
      }
      if (typeof email !== "string" || email.trim() === "") {
        return {
          issues: [{ message: "expected a non-empty string", path: ["email"] }],
        };
      }
      return { value: { email: email.trim() } };
    },
    jsonSchema: {
      input: () => emailJsonSchema,
      output: () => emailJsonSchema,
    },
  },
};

const credentialsJsonSchema = {
  type: "object",
  properties: {
    email: {
      type: "string",
      description: "The Apple Account email.",
    },
    password: {
      type: "string",
      description: "The Apple Account password.",
    },
  },
  required: ["email", "password"],
  additionalProperties: false,
};

const credentialsInput: Schema<Account> = {
  "~standard": {
    version: 1,
    vendor: "switch-app-store-account",
    validate(value) {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return {
          issues: [{ message: "expected an object with email and password" }],
        };
      }
      const { email, password, ...rest } = value as Record<string, unknown>;
      const extra = Object.keys(rest);
      if (extra.length > 0) {
        return {
          issues: extra.map((key) => ({
            message: "unknown property",
            path: [key],
          })),
        };
      }
      if (typeof email !== "string" || email.trim() === "") {
        return {
          issues: [{ message: "expected a non-empty string", path: ["email"] }],
        };
      }
      if (typeof password !== "string" || password === "") {
        return {
          issues: [
            { message: "expected a non-empty string", path: ["password"] },
          ],
        };
      }
      return { value: { email: email.trim(), password } };
    },
    jsonSchema: {
      input: () => credentialsJsonSchema,
      output: () => credentialsJsonSchema,
    },
  },
};

const accountListJsonSchema = {
  type: "array",
  items: { type: "string" },
};

const accountList: Schema<string[]> = {
  "~standard": {
    version: 1,
    vendor: "switch-app-store-account",
    validate: (value) =>
      Array.isArray(value) && value.every((item) => typeof item === "string")
        ? { value: value as string[] }
        : { issues: [{ message: "expected an array of strings" }] },
    jsonSchema: {
      input: () => accountListJsonSchema,
      output: () => accountListJsonSchema,
    },
  },
};

const results = ["signedIn", "needsAttention"];

const result: Schema<SwitchResult> = {
  "~standard": {
    version: 1,
    vendor: "switch-app-store-account",
    validate: (value) =>
      results.includes(value as string)
        ? { value: value as SwitchResult }
        : { issues: [{ message: `expected ${results.join(" or ")}` }] },
    jsonSchema: {
      input: () => ({ type: "string", enum: results }),
      output: () => ({ type: "string", enum: results }),
    },
  },
};

const snapshot = (signal: AbortSignal) =>
  accessibility.snapshot({ scope: "frontApp", signal });

const first = (
  scope: AccessibilitySnapshot | AccessibilityElement,
  selector: AccessibilitySelector,
) => scope.findAll(selector)[0] ?? null;

const primaryAccount = { identifier: "com.apple.settings.primaryAppleAccount" };
const appleAccountRow = { identifier: "APPLE_ACCOUNT_CONTACT" };
const storeRow = { identifier: "STORE_SERVICE" };
// Shows only while Media & Purchases is signed in.
const subscriptionsRow = { identifier: "SUBSCRIPTIONS" };
const authCancel: AccessibilitySelector = {
  identifier: "com.apple.localauthentication.ax.authentication.button.cancel",
};
const signOutButton: AccessibilitySelector = {
  role: "button",
  parent: {
    role: "navigationBar",
    not: { has: { role: "searchField" } },
  },
  not: { identifier: "BackButton" },
};
const buttonSheet = { role: "sheet", has: { role: "button" } };

// The iCloud password prompt is a secure field outside the sign-in form, under a navigation bar holding only its close
// button.
const passwordPrompt = (screen: AccessibilitySnapshot) => {
  if (
    first(screen, { identifier: "sign-in-nav-bar" }) ||
    !first(screen, { role: "secureTextField" })
  ) {
    return null;
  }
  return first(screen, {
    role: "button",
    parent: {
      role: "navigationBar",
      not: { has: { identifier: "BackButton" } },
    },
  });
};

const ignoreTimeout = (error: Error) => {
  if (error.name !== "TimeoutError") {
    throw error;
  }
};

const tapPresented = (element: AccessibilityElement, signal: AbortSignal) =>
  accessibility
    .tap(element, { timeoutMs: tapTimeoutMs, signal })
    .catch(ignoreTimeout);

const tapAlertButton = async (
  count: number,
  index: number,
  presentedAt: number,
  signal: AbortSignal,
): Promise<boolean> => {
  const sheet = await accessibility.find(
    { app, ...buttonSheet },
    { timeoutMs: 1_500, poll: true, signal },
  );
  const buttons = sheet?.findAll({ role: "button" }) ?? [];
  if (buttons.length !== count) {
    return false;
  }
  await sleep(presentedAt + alertPresentMs - Date.now(), { signal });
  await input.tap(buttons[index].point!, { signal });
  return true;
};

async function signOutOnOpen(signal: AbortSignal): Promise<boolean> {
  const button = await accessibility.find(
    { app, ...signOutButton },
    { timeoutMs: signOutButtonWaitMs, poll: true, signal },
  );
  if (button?.point === undefined) {
    return false;
  }
  const presentedAt = Date.now();
  await input.tap(button.point, { signal });
  return tapAlertButton(2, 1, presentedAt, signal);
}

async function chooseAccount(
  other: Account | null,
  bounds: Screen,
  signal: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + 30_000;
  const done = new Map([["primary", Date.now()]]);
  let acted = Date.now();
  const fresh = (step: string, interval = 2_000) => {
    if (Date.now() - (done.get(step) ?? 0) < interval) {
      return false;
    }
    done.set(step, Date.now());
    acted = Date.now();
    return true;
  };
  // After signing out, the account page stays, sign-out button included, until it has finished loading.
  let confirmed = false;
  let chosen = false;
  let bottom: string | undefined;
  while (Date.now() < deadline) {
    const screen = await snapshot(signal);
    if (screen.app !== app) {
      const cancel = first(screen, authCancel);
      if (cancel) {
        confirmed = false;
        if (fresh("faceID", sheetRetryMs)) {
          await accessibility.perform(cancel, "press", { signal });
        }
      } else {
        await sleep(300, { signal });
      }
      continue;
    }
    // The iCloud password prompt may open over anything here, the sheets included; the flow resumes once it is closed.
    const prompt = passwordPrompt(screen);
    if (prompt) {
      confirmed = false;
      // Closing it, Settings keeps listing it while it slides off the screen.
      if (!prompt.offScreen && fresh("prompt", sheetRetryMs)) {
        await tapPresented(prompt, signal);
      }
      continue;
    }
    const sheet = first(screen, buttonSheet)?.findAll({ role: "button" }) ?? [];
    // Continue, Not <name>? and Cancel, in that order.
    if (sheet.length === 3) {
      if (fresh("choose", sheetRetryMs)) {
        await tapPresented(sheet[other === null ? 0 : 1], signal);
        chosen = true;
      }
      continue;
    }
    if (chosen) {
      return;
    }
    // Cancel and Sign Out, in that order.
    if (sheet.length === 2) {
      if (fresh("confirm", sheetRetryMs)) {
        await tapPresented(sheet[1], signal);
        confirmed = true;
      }
      continue;
    }
    const confirming =
      confirmed && Date.now() - (done.get("confirm") ?? 0) < signOutMs;
    const row = first(screen, storeRow);
    if (row && !row.offScreen) {
      // Signing out brings the account page back with Subscriptions for up to a second, and removing it moves the rows
      // below (iOS 27.3 24C5037i).
      const signedIn = first(screen, subscriptionsRow) !== null;
      if (
        first(row, { role: "activityIndicator" }) ||
        (confirming && signedIn)
      ) {
        continue;
      }
      confirmed = false;
      if (fresh("row")) {
        bottom = undefined;
        const presentedAt = Date.now();
        await input.tap(row.point!, { signal });
        if (signedIn) {
          if (await signOutOnOpen(signal)) {
            confirmed = true;
            done.set("confirm", Date.now());
            done.delete("row");
          }
        } else if (
          await tapAlertButton(3, other === null ? 0 : 1, presentedAt, signal)
        ) {
          chosen = true;
          done.set("choose", Date.now());
        }
      }
      continue;
    }
    if (confirming) {
      continue;
    }
    const primary = first(screen, { ...primaryAccount, selected: false });
    if (primary) {
      if (fresh("primary", sheetRetryMs)) {
        await input.tap(primary.point!, { signal });
      }
      continue;
    }
    const anchor =
      first(screen, appleAccountRow) ?? first(screen, subscriptionsRow);
    if (anchor?.point && fresh("scroll", sheetRetryMs)) {
      await input.drag(
        [anchor.point[0], bounds.height * 0.7],
        [anchor.point[0], bounds.height * 0.35],
        { durationMs: 300, signal },
      );
      continue;
    }
    // The sign-out button sits in the navigation bar while the account page loads, and ends the page once it has
    // loaded.
    const signOut = first(screen, signOutButton);
    if (signOut) {
      if (fresh("signOut")) {
        const presentedAt = Date.now();
        await input.tap(signOut.point!, { signal });
        if (await tapAlertButton(2, 1, presentedAt, signal)) {
          confirmed = true;
          done.set("confirm", Date.now());
          done.delete("row");
        }
      }
      continue;
    }
    const page = screen
      .findAll({ role: "button", traits: ["webContent"] })
      .at(-1);
    if (page) {
      const end = [page.label, JSON.stringify(page.frame)].join();
      if (end === bottom) {
        if (fresh("signOut")) {
          await input.tap(page.point!, { signal });
        }
      } else {
        bottom = end;
        await input.swipe(
          [bounds.width / 2, bounds.height * 0.75],
          [bounds.width / 2, bounds.height * 0.2],
          { durationMs: 300, signal },
        );
      }
      continue;
    }
    const back = first(screen, { identifier: "BackButton" });
    if (back && Date.now() - acted > 2_000 && fresh("back")) {
      await input.tap(back.point!, { signal });
    }
  }
  throw new DOMException(
    "Media & Purchases did not offer to sign in",
    "TimeoutError",
  );
}

// The sign-in form lists its fields while it still slides in.
async function signIn(other: Account, signal: AbortSignal) {
  const username = await accessibility.find(
    { app, identifier: "username-field" },
    { timeoutMs: 10_000, poll: true, signal },
  );
  if (username === null) {
    throw new DOMException("the sign-in form did not appear", "TimeoutError");
  }
  await accessibility.setText(username, other.email, {
    timeoutMs: tapTimeoutMs,
    signal,
  });
  await input.pressKey("return", { signal });
  const password = await accessibility.find(
    { app, identifier: "password-field" },
    { timeoutMs: 30_000, signal },
  );
  if (password === null) {
    throw new DOMException(
      "the sign-in form did not ask for the password",
      "TimeoutError",
    );
  }
  await accessibility.setText(password, other.password, {
    timeoutMs: tapTimeoutMs,
    signal,
  });
  await input.pressKey("return", { signal });
}

async function finish(signal: AbortSignal): Promise<SwitchResult> {
  const deadline = Date.now() + 120_000;
  let waiting: number | undefined;
  let canceledAt = 0;
  while (Date.now() < deadline) {
    const screen = await snapshot(signal);
    let moving = false;
    if (screen.app !== app) {
      const cancel = first(screen, authCancel);
      if (cancel) {
        moving = true;
        if (Date.now() - canceledAt >= sheetRetryMs) {
          canceledAt = Date.now();
          await accessibility.perform(cancel, "press", { signal });
        }
      } else {
        await sleep(300, { signal });
      }
    } else {
      const row = first(screen, storeRow);
      const spinner = first(screen, { identifier: "SIGN_IN_SPINNER_VIEW" });
      const busy =
        spinner || (row && first(row, { role: "activityIndicator" }));
      const form = first(screen, { identifier: "sign-in-nav-bar" });
      const typing = first(screen, {
        identifier: /^(username|password)-field$/,
      });
      const prompted = first(screen, buttonSheet) || passwordPrompt(screen);
      if (
        (row || first(screen, appleAccountRow)) &&
        first(screen, subscriptionsRow) &&
        !busy &&
        !form &&
        !prompted
      ) {
        return "signedIn";
      }
      moving = !prompted && Boolean(form ? typing || spinner : busy);
    }
    waiting = moving ? undefined : (waiting ?? Date.now());
    if (waiting !== undefined && Date.now() - waiting > 3_000) {
      return "needsAttention";
    }
  }
  return "needsAttention";
}

async function switchTo(
  other: Account | null,
  signal: AbortSignal,
): Promise<SwitchResult> {
  const { screen: bounds } = await device.info({ signal });
  await device.launchApplication(app, { restart: true, signal });
  const launched = Date.now();
  const primary = await accessibility.find(
    { app, ...primaryAccount },
    { timeoutMs: 10_000, poll: true, signal },
  );
  if (primary === null) {
    throw new DOMException(
      "Settings did not show the Apple Account",
      "TimeoutError",
    );
  }
  await sleep(launched + launchPresentMs - Date.now(), { signal });
  await input.tap(primary.point!, { signal });
  await chooseAccount(other, bounds, signal);
  if (other !== null) {
    await signIn(other, signal);
  }
  return finish(signal);
}

export default defineExtension({
  actions: {
    listAccounts: defineAction({
      title: "List Saved Accounts",
      description: "Lists the saved Apple Account emails.",
      output: accountList,
      expose: ["shortcuts"],
      async run() {
        return (await readAccounts()).map((it) => it.email);
      },
    }),
    addAccount: defineAction({
      title: "Add Account",
      description:
        "Saves an Apple Account email and password, replacing any existing entry for the same email.",
      input: credentialsInput,
      expose: ["shortcuts"],
      run: (account) => saveAccount(account),
    }),
    removeAccount: defineAction({
      title: "Remove Account",
      description: "Removes a saved Apple Account by email.",
      input: emailInput,
      expose: ["shortcuts"],
      run: ({ email }) => deleteAccount(email),
    }),
    switchToDeviceAccount: defineAction({
      title: "Switch to Device iCloud Account",
      description:
        "Signs Media & Purchases out and back in with the device's iCloud account.",
      output: result,
      expose: ["shortcuts"],
      run: (_, { signal }) => switchTo(null, signal),
    }),
    switchAccount: defineAction({
      title: "Switch App Store Account",
      description:
        "Signs Media & Purchases out and back in with a saved Apple Account.",
      input: emailInput,
      output: result,
      expose: ["shortcuts"],
      async run({ email }, { signal }) {
        const saved = await findAccount(email);
        if (saved === undefined) {
          throw new Error(`no account is saved for ${email}`);
        }
        return switchTo(saved, signal);
      },
    }),
  },
});
