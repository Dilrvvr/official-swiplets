import { available } from "@swipt/api";
import * as device from "@swipt/api/ios/device";
import * as input from "@swipt/api/ios/input";
import { defineAction, defineExtension } from "@swipt/api/swiplet";

import prompts from "./prompts.json";
import { appendRecord, recordedApps, type RecordRow } from "./storage";

export interface RecordedApp {
  bundleId: string;
  name: string;
  icon?: string;
}

const accessChanged = "com.apple.tcc.access.changed";
const pasteAuthorization =
  "com.apple.TCC.kTCCServicePasteboard.authorization.changed";
const clipboardChanged = "com.apple.pasteboard.notify.changed";

async function handleRequest(time: number, signal: AbortSignal) {
  const options = { signal };
  const app = await device.foregroundApplication.get(options);
  const log = (message: string) =>
    console.debug(`${app} +${Date.now() - time}ms: ${message}`);
  if (
    !app ||
    app === "com.apple.Preferences" ||
    app === "com.apple.springboard"
  ) {
    log("ignoring a system authorization change");
    return;
  }

  const local = available({ jailbroken: true });
  const delay = local || !available({ iOS: 26 }) ? 1200 : 500;
  log(`paste authorization, waiting until +${delay}ms`);
  await sleep(Math.max(0, time + delay - Date.now()), options);
  if (
    (await device.locked.get(options)) ||
    (await device.displayState.get(options)) !== "activeOn"
  ) {
    log("screen locked or inactive");
    return;
  }
  if ((await device.foregroundApplication.get(options)) !== app) {
    log("foreground app changed");
    return;
  }

  const ready = Date.now();
  const respond = async (
    method: RecordRow["method"],
    action: () => Promise<void>,
  ) => {
    const start = Date.now();
    await action();
    const tapMs = Date.now() - start;
    log(`${method} in ${tapMs}ms`);
    appendRecord({
      app,
      time,
      method,
      waitMs: ready - time,
      locateMs: start - ready,
      tapMs,
    });
  };

  if (!local && available({ iOS: 26 })) {
    const { model, build, language, screen } = await device.info(options);
    // 24C65, expanded landscape, simplified Chinese. The English actions can stack vertically.
    if (
      model === "iPhone19,4" &&
      build === "24C65" &&
      language.startsWith("zh-Hans") &&
      screen.width === 951 &&
      screen.height === 669
    ) {
      if (Date.now() - time >= 1000) {
        log("direct tap window elapsed");
        return;
      }
      return respond("directTap", () => input.tap([549, 366], options));
    }
  }

  if (available({ jailbroken: true }, { iOS: 26 })) {
    const ax = await import("@swipt/api/ios/accessibility");
    const snapshot = await ax.snapshot({ scope: "springBoard", signal });
    for (const alert of snapshot.findAll({ role: "alert" })) {
      const buttons = alert.findAll({ role: "button" });
      for (const [deny, allow, message] of prompts) {
        const button = buttons.find((b) => b.label === deny);
        if (
          button &&
          buttons.some((b) => b.label === allow) &&
          alert.find({ role: "text", label: message })
        ) {
          log(`found "${deny}" in SpringBoard`);
          return respond("pressButton", () =>
            ax.perform(button, "press", options),
          );
        }
      }
    }
    log("no matching paste alert in SpringBoard");
    return;
  }

  const point = await locateButton(app, signal);
  if (point) {
    log(`recognized the deny button at [${point.map(Math.round)}]`);
    return respond("textRecognition", () => input.tap(point, options));
  }
  log("no stable paste button in the captured region");
}

// Vision reads the apostrophe in “Don’t Allow Paste” as a straight quote.
const normalize = (text: string) => text.normalize("NFKC").replaceAll("’", "'");

async function locateButton(app: string, signal: AbortSignal) {
  const options = { signal };
  const image = await device.screenshot(options);
  const width = Math.min(image.width, 440);
  const height = Math.min(image.height, 400);
  const lines = await image.recognizeText({
    region: [
      (image.width - width) / 2,
      (image.height - height) / 2,
      width,
      height,
    ],
    detectLanguage: true,
    signal,
  });
  const labels = new Map(lines.map((line) => [normalize(line.text), line]));
  for (const [deny, allow, message] of prompts) {
    const button = labels.get(normalize(deny));
    if (
      !button ||
      !labels.has(normalize(allow)) ||
      !labels.has(normalize(message))
    )
      continue;
    if ((await device.foregroundApplication.get(options)) !== app) return;
    // A cold recognition took over two seconds on 20H392. The alert can disappear on a clipboard change.
    const current = await device.screenshot(options);
    if (current.width !== image.width || current.height !== image.height)
      return;
    const change = await image
      .crop(button.frame)
      .diff(current.crop(button.frame), options);
    if (change.ratio === 0) return button.center;
    return;
  }
}

export default defineExtension({
  async run({ signal }) {
    const events = device.darwinNotifications(
      [accessChanged, pasteAuthorization, clipboardChanged],
      { signal },
    );
    let lastAccess: number | undefined;
    let pending: AbortController | undefined;
    try {
      for await (const { name, time } of events) {
        if (name === accessChanged) {
          lastAccess = time;
          continue;
        }
        // Replacing the clipboard dismisses the prompt, exposing the window underneath.
        if (name === clipboardChanged) {
          pending?.abort();
          continue;
        }

        // tccd posts the global change before the service change on writes and after it on removal.
        const previous = lastAccess;
        lastAccess = undefined;
        if (previous === undefined || time - previous > 20) {
          console.debug("paste authorization without a matching access change");
          continue;
        }

        pending?.abort();
        const request = new AbortController();
        pending = request;
        handleRequest(time, AbortSignal.any([signal, request.signal]))
          .catch((error: Error) => {
            if (error.name !== "AbortError") {
              console.warn(
                `paste authorization +${Date.now() - time}ms: failed to process request`,
                error,
              );
            }
          })
          .finally(() => {
            if (pending === request) pending = undefined;
          });
      }
    } finally {
      pending?.abort();
    }
  },
  actions: {
    recordedApps: defineAction({
      title: "List Recorded Apps",
      async run(_, { signal }) {
        const installed = await device.installedApplications({ signal });
        return Promise.all(
          recordedApps().map(
            async ({ app: bundleId }): Promise<RecordedApp> => {
              const app = installed.find((it) => it.bundleId === bundleId);
              return {
                bundleId,
                name: app?.name ?? bundleId,
                icon: app
                  ? (await device.applicationIcon(bundleId, { signal })).uri
                  : undefined,
              };
            },
          ),
        );
      },
    }),
  },
});
