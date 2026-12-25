import * as device from "@swipt/api/ios/device";
import { defineAction, defineExtension, type Schema } from "@swipt/api/swiplet";

import { copyClip, readClipboard, saveClip } from "./contents";
import { clipApps } from "./storage";

export interface SourceApp {
  bundleId: string;
  name: string;
  icon: string;
}

const clipboardChanged = "com.apple.pasteboard.notify.changed";
const home = "com.apple.springboard";
const host = "io.nekohasekai.swipt";

async function captureClipboard(time: number, signal: AbortSignal) {
  const [foreground, items] = await Promise.all([
    device.foregroundApplication.get({ signal }),
    readClipboard(signal),
  ]);
  if (signal.aborted) return;
  await saveClip(
    items,
    foreground === home || foreground === host ? null : foreground,
    time,
  );
}

const clipId: Schema<number> = {
  "~standard": {
    version: 1,
    vendor: "clipboard-history",
    validate: (value) => ({ value: value as number }),
    jsonSchema: {
      input: () => ({ type: "integer" }),
      output: () => ({ type: "integer" }),
    },
  },
};

export default defineExtension({
  async run({ signal }) {
    let current: AbortController | undefined;
    const stop = () => current?.abort(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    try {
      for await (const { time } of device.darwinNotifications(
        [clipboardChanged],
        { signal },
      )) {
        current?.abort();
        const controller = new AbortController();
        current = controller;
        captureClipboard(time, controller.signal).catch((error: unknown) => {
          if (controller.signal.aborted) return;
          console.debug("did not record a clipboard change", error);
        });
      }
    } finally {
      signal.removeEventListener("abort", stop);
      current?.abort(signal.reason);
    }
  },
  actions: {
    copyClip: defineAction({
      title: "Copy an Item",
      input: clipId,
      run: (id, { signal }) => copyClip(id, signal),
    }),
    sourceApps: defineAction({
      title: "List Source Apps",
      async run(_, { signal }) {
        const sources = new Set(clipApps());
        const installed = await device.installedApplications({ signal });
        return Promise.all(
          installed
            .filter(({ bundleId }) => sources.has(bundleId))
            .map(async ({ bundleId, name }): Promise<SourceApp> => ({
              bundleId,
              name,
              icon: (await device.applicationIcon(bundleId, { signal })).uri,
            })),
        );
      },
    }),
  },
});
