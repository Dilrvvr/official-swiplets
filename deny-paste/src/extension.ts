import type { Point } from "@swipt/api";
import * as device from "@swipt/api/ios/device";
import * as input from "@swipt/api/ios/input";
import { defineAction, defineExtension } from "@swipt/api/swiplet";

import prompts from "./prompts.json";
import {
  appendRecord,
  readButton,
  recordedApps,
  writeButton,
  type NewRecord,
} from "./storage";

export interface RecordedApp {
  bundleId: string;
  name: string;
  icon: string;
}

const accessChanged = "com.apple.tcc.access.changed";
const pasteAuthorization =
  "com.apple.TCC.kTCCServicePasteboard.authorization.changed";
const clipboardChanged = "com.apple.pasteboard.notify.changed";

// 24C65 draws a readable prompt 83 to 131 ms after the notification and drops
// touches on it until about 450 ms.
const promptVisibleMs = 150;
const promptReadyMs = 500;
const promptCloseMs = 500;
const promptLimitMs = 4_000;

const promptWidth = 440;
// The keyboard moves the prompt up by 120 to 160 points on 24C65.
const promptAbove = 360;
const promptBelow = 240;
const promptTextHeight = 10;

const home = "com.apple.springboard";
const settings = "com.apple.Preferences";

// Vision reads the apostrophe in “Don’t Allow Paste” as a straight quote.
const normalize = (text: string) => text.normalize("NFKC").replaceAll("’", "'");

async function locateDenyButton(signal: AbortSignal): Promise<Point | null> {
  const image = await device.screenshot({ signal });
  const middle = image.height / 2;
  const width = Math.min(image.width, promptWidth);
  const top = Math.max(0, middle - promptAbove);
  const lines = await image.recognizeText({
    region: [
      (image.width - width) / 2,
      top,
      width,
      Math.min(image.height, middle + promptBelow) - top,
    ],
    detectLanguage: true,
    minimumHeight: promptTextHeight,
    signal,
  });
  const labels = new Map(lines.map((line) => [normalize(line.text), line]));
  for (const [deny, allow, message] of prompts) {
    const button = labels.get(normalize(deny));
    if (
      button &&
      labels.has(normalize(allow)) &&
      labels.has(normalize(message))
    ) {
      return button.center;
    }
  }
  return null;
}

async function handleRequest(
  time: number,
  lastBackground: () => device.ApplicationStateEvent | undefined,
  signal: AbortSignal,
) {
  const options = { signal };
  const log = (message: string) =>
    console.debug(`paste request +${Date.now() - time}ms: ${message}`);

  if ((await device.foregroundApplication.get(options)) === settings) {
    log("ignoring a change made in Settings");
    return;
  }

  // On 24C65 an app that asks within 50 ms of going to the background leaves
  // its prompt over SpringBoard.
  const requester = async () => {
    const foreground = await device.foregroundApplication.get(options);
    if (foreground !== home) {
      return foreground;
    }
    const left = lastBackground();
    return left && Math.abs(left.time - time) < promptReadyMs
      ? left.bundleId
      : null;
  };

  const { language, screen } = await device.info(options);
  const layout = `${screen.width}x${screen.height} ${language}`;
  let tapped = false;
  let record: NewRecord | undefined;
  const tap = async (app: string | null, button: Point, quick: boolean) => {
    const start = Date.now();
    await input.tap(button, options);
    log(
      `tapped [${button.map(Math.round)}] for ${app} in ${Date.now() - start}ms`,
    );
    tapped = true;
    record =
      app === null
        ? undefined
        : { app, time, quick, ms: Date.now() - time };
    await sleep(promptCloseMs, options);
  };

  try {
    const learned = readButton(layout);
    await sleep(
      Math.max(
        0,
        time + (learned ? promptReadyMs : promptVisibleMs) - Date.now(),
      ),
      options,
    );
    if (learned) {
      const app = await requester();
      if (app !== null) {
        await tap(app, learned, true);
      }
    }
    while (Date.now() - time < promptLimitMs) {
      const button = await locateDenyButton(signal);
      if (button !== null) {
        writeButton(layout, button);
        log("found the prompt on the screen");
        await tap(await requester(), button, false);
      } else if (tapped) {
        log("the prompt is gone");
        return;
      }
    }
    log(tapped ? "the prompt is still there" : "no paste prompt on the screen");
  } finally {
    if (record) {
      appendRecord(record);
    }
  }
}

export default defineExtension({
  async run({ signal }) {
    let background: device.ApplicationStateEvent | undefined;
    const watchApplications = async () => {
      for await (const event of device.applicationEvents({ signal })) {
        if (event.type === "background") {
          background = event;
        }
      }
    };

    const watchAuthorizations = async () => {
      let lastAccess: number | undefined;
      let pending: AbortController | undefined;
      try {
        for await (const { name, time } of device.darwinNotifications(
          [accessChanged, pasteAuthorization, clipboardChanged],
          { signal },
        )) {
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
            console.debug(
              "paste authorization without a matching access change",
            );
            continue;
          }

          pending?.abort();
          const request = new AbortController();
          pending = request;
          handleRequest(
            time,
            () => background,
            AbortSignal.any([signal, request.signal]),
          ).catch((error: Error) => {
            if (error.name !== "AbortError") {
              console.warn("failed to deny a paste request", error);
            }
          });
        }
      } finally {
        pending?.abort();
      }
    };

    await Promise.all([watchApplications(), watchAuthorizations()]);
  },
  actions: {
    recordedApps: defineAction({
      title: "List Recorded Apps",
      async run(_, { signal }) {
        const recorded = new Set(recordedApps().map(({ app }) => app));
        const installed = await device.installedApplications({ signal });
        return Promise.all(
          installed
            .filter(({ bundleId }) => recorded.has(bundleId))
            .map(
              async ({ bundleId, name }): Promise<RecordedApp> => ({
                bundleId,
                name,
                icon: (await device.applicationIcon(bundleId, { signal })).uri,
              }),
            ),
        );
      },
    }),
  },
});
