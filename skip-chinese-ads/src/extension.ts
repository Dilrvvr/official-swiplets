import type { Point, Rect, ScreenStream } from "@swipt/api";
import type { RasterImage } from "@swipt/api/image";
import * as accessibility from "@swipt/api/ios/accessibility";
import type {
  AccessibilityElement,
  AccessibilitySelector,
} from "@swipt/api/ios/accessibility";
import * as device from "@swipt/api/ios/device";
import * as input from "@swipt/api/ios/input";
import * as screen from "@swipt/api/ios/screen";
import { defineAction, defineExtension } from "@swipt/api/swiplet";

import {
  adWindows,
  closeRules,
  countdownRule,
  rules,
  sdkCloseRules,
  sdkRules,
  type Close,
  type Rule,
} from "./rules";
import {
  appendRecord,
  readControls,
  readSettings,
  recordedApps,
  writeControls,
  type SkipControl,
} from "./storage";

const rewarded: Rule = { within: { class: /Reward|Incentive/i } };
const ownApps = /^(?:com\.apple\.|io\.nekohasekai\.swipt(?:\.|$))/;
// These apps warn about screen recording while the device streams its screen.
const captureWarningApps = new Set(["com.unionpay.chsp", "com.uniqlo.cn"]);

const defaultAdWindowMs = 5_000;
const repeatDistance = 40;
const learnedLimit = 6;
const learnedMargin = 20;

const skipText = /跳[过過]/;
const skipTextHeight = 10;
const skipTextLanguages = ["zh-Hans", "zh-Hant"];
const freshFrameMs = 400;
const textVanishMs = 3_000;
const controlVanishMs = 3_000;

const popupWindowMs = 5_000;
const closeSize = 80;
const largeCloseSize = { width: 240, height: 80 };
const closeLimit = 3;
const closeAttempts = 2;
const swipeMs = 250;

export interface SupportedApp {
  bundleId: string;
  name: string;
  version?: string;
  icon: string;
}

export interface RecordedApp {
  bundleId: string;
  name: string;
  icon?: string;
}

interface ScreenSize {
  readonly width: number;
  readonly height: number;
}

interface Round {
  readonly app: string;
  readonly launched: number;
  readonly started: number;
  readonly adWindowMs: number;
  readonly fuzzy: boolean;
  readonly selectors: Rule[];
  readonly learned: SkipControl[];
  readonly signal: AbortSignal;
  log(message: string): void;
}

interface SkipText {
  readonly text: string;
  readonly frame: Rect;
  readonly center: Point;
}

const describe = (element: AccessibilityElement) =>
  `${element.class ?? element.role}@[${element.frame?.map(Math.round) ?? "no frame"}]`;

const centerOf = ([x, y, width, height]: Rect): Point => [
  x + width / 2,
  y + height / 2,
];

const distance = ([ax, ay]: Point, [bx, by]: Point) =>
  Math.hypot(ax - bx, ay - by);

const overlaps = (
  [ax, ay, aWidth, aHeight]: Rect,
  [bx, by, bWidth, bHeight]: Rect,
) =>
  ax < bx + bWidth &&
  bx < ax + aWidth &&
  ay < by + bHeight &&
  by < ay + aHeight;

const union = (
  [ax, ay, aWidth, aHeight]: Rect,
  [bx, by, bWidth, bHeight]: Rect,
): Rect => {
  const left = Math.min(ax, bx);
  const top = Math.min(ay, by);
  return [
    left,
    top,
    Math.max(ax + aWidth, bx + bWidth) - left,
    Math.max(ay + aHeight, by + bHeight) - top,
  ];
};

const screenOf = ({ width, height }: ScreenSize) =>
  `${Math.round(width)}x${Math.round(height)}`;

const regionsIn = (image: RasterImage, learned: readonly SkipControl[]) => {
  const display = screenOf(image);
  const [imageX, imageY, imageWidth, imageHeight] = image.frame;
  const regions: Rect[] = [];
  for (const control of learned) {
    if (control.screen !== display) {
      continue;
    }
    const [x, y, width, height] = control.frame;
    const left = Math.max(imageX, x - learnedMargin);
    const top = Math.max(imageY, y - learnedMargin);
    let region: Rect = [
      left,
      top,
      Math.min(imageX + imageWidth, x + width + learnedMargin) - left,
      Math.min(imageY + imageHeight, y + height + learnedMargin) - top,
    ];
    if (region[2] <= 0 || region[3] <= 0) {
      continue;
    }
    for (let index = regions.length - 1; index >= 0; index--) {
      if (overlaps(regions[index], region)) {
        region = union(regions[index], region);
        regions.splice(index, 1);
        index = regions.length;
      }
    }
    regions.push(region);
  }
  return regions;
};

const adTimeLeft = (round: Round) =>
  round.adWindowMs - (Date.now() - round.started);

const controlAfterTap = async (
  selectors: AccessibilitySelector[],
  same: (element: AccessibilityElement) => boolean,
  signal: AbortSignal,
) => {
  const deadline = Date.now() + controlVanishMs;
  let still: AccessibilityElement | null;
  do {
    still = await accessibility.find(selectors, { signal });
  } while (still !== null && same(still) && Date.now() < deadline);
  return still !== null && same(still) ? still : null;
};

const learn = async (
  round: Round,
  display: string,
  frame: Rect,
  control: string | undefined,
  how: string,
) => {
  const index = round.learned.findIndex(
    (learned) =>
      learned.screen === display &&
      distance(centerOf(learned.frame), centerOf(frame)) < repeatDistance,
  );
  if (index === -1) {
    const onScreen = round.learned.filter(
      (learned) => learned.screen === display,
    );
    if (onScreen.length >= learnedLimit) {
      round.learned.splice(round.learned.indexOf(onScreen[0]), 1);
    }
    round.learned.push({ screen: display, frame, class: control });
    round.log(`learned ${how} at [${frame.map(Math.round)}] on ${display}`);
  } else {
    const [same] = round.learned.splice(index, 1);
    round.learned.push(same);
    if (control !== undefined && same.class === undefined) {
      same.class = control;
      round.log(`${how} is the learned control`);
    }
  }
  await writeControls(round.app, round.learned);
};

const skipByAccessibility = async (
  round: Round,
  search: AbortSignal,
  claim: () => void,
) => {
  round.log("searching for the skip control via accessibility");
  while (!search.aborted) {
    const timeLeft = adTimeLeft(round);
    if (timeLeft <= 0) {
      return;
    }
    const found = await accessibility.find(round.selectors, {
      timeoutMs: timeLeft,
      poll: true,
      pollTimeoutMs: timeLeft,
      signal: search,
    });
    if (found === null || search.aborted) {
      return;
    }
    if (found.frame === undefined) {
      continue;
    }
    const control = describe(found);
    const point = found.point ?? centerOf(found.frame);
    claim();
    const tapping = Date.now();
    await input.tap(point, { signal: round.signal });
    const tapMs = Date.now() - tapping;
    round.log(
      `tapped ${control} at [${point.map(Math.round)}] in ${tapMs}ms`,
    );
    if (
      (await controlAfterTap(round.selectors, () => true, round.signal)) !==
      null
    ) {
      round.log(`${control} is still there after the tap`);
      return;
    }
    const gone = Date.now();
    const { screen: display } = await device.info({ signal: round.signal });
    await learn(
      round,
      screenOf(display),
      found.frame,
      found.class ?? found.role,
      control,
    );
    await appendRecord({
      time: tapping,
      app: round.app,
      fuzzy: round.fuzzy,
      quick: false,
      ms: tapping - round.launched,
      text: found.label ?? found.class ?? "",
      kind: "skip",
      detected: tapping - round.launched,
      tapMs,
      gone: gone - round.launched,
    });
    return;
  }
};

const findSkipText = async (
  image: RasterImage,
  learned: readonly SkipControl[],
  signal: AbortSignal,
): Promise<SkipText | null> => {
  const found = await Promise.all(
    regionsIn(image, learned).map(async (region) => {
      const lines = await image.recognizeText({
        region,
        languages: skipTextLanguages,
        minimumHeight: skipTextHeight,
        signal,
      });
      for (const line of lines) {
        const match = skipText.exec(line.text);
        if (match !== null) {
          const box =
            line.boundingBox(match.index, match.index + match[0].length) ??
            line;
          return {
            text: match[0],
            frame: box.frame,
            center: box.center,
          };
        }
      }
      return null;
    }),
  );
  return found.find((it) => it !== null) ?? null;
};

const textVanishes = async (
  stream: ScreenStream,
  learned: readonly SkipControl[],
  signal: AbortSignal,
) => {
  const watching = AbortSignal.any([signal, AbortSignal.timeout(textVanishMs)]);
  try {
    for await (const image of stream.frames.values({ signal: watching })) {
      if ((await findSkipText(image, learned, watching)) === null) {
        return true;
      }
    }
  } catch (error) {
    if (signal.aborted || !watching.aborted) {
      throw error;
    }
  }
  return false;
};

const skipOnScreen = async (
  round: Round,
  display: string,
  search: AbortSignal,
  claim: () => void,
) => {
  const stream = await screen.open({ signal: search });
  try {
    for await (const frame of stream.frames.values({ signal: search })) {
      let image = frame;
      let shown = await findSkipText(image, round.learned, search);
      if (
        shown !== null &&
        image.timestamp !== null &&
        Date.now() - image.timestamp > freshFrameMs
      ) {
        image = await stream.frames.get({ signal: search });
        shown = await findSkipText(image, round.learned, search);
      }
      if (screenOf(image) !== display || search.aborted) {
        return;
      }
      if (shown === null) {
        continue;
      }
      const { text, center } = shown;
      claim();
      const tapping = Date.now();
      await input.tap(center, { signal: round.signal });
      const tapMs = Date.now() - tapping;
      round.log(
        `tapped "${text}" at [${center.map(Math.round)}] on the screen in ${tapMs}ms`,
      );
      if (!(await textVanishes(stream, round.learned, round.signal))) {
        round.log(`"${text}" is still there after the tap`);
        return;
      }
      const gone = Date.now();
      await learn(round, display, shown.frame, undefined, `"${text}"`);
      await appendRecord({
        time: tapping,
        app: round.app,
        fuzzy: round.fuzzy,
        quick: true,
        ms: tapping - round.launched,
        text,
        kind: "skip",
        appeared:
          frame.timestamp === null
            ? undefined
            : frame.timestamp - round.launched,
        detected: tapping - round.launched,
        tapMs,
        gone: gone - round.launched,
      });
      return;
    }
  } finally {
    await stream.close();
  }
};

const learnedOnDisplay = async (round: Round) => {
  if (round.learned.length === 0 || captureWarningApps.has(round.app)) {
    return null;
  }
  const { screen: size } = await device.info({ signal: round.signal });
  const display = screenOf(size);
  return round.learned.some((control) => control.screen === display)
    ? display
    : null;
};

const skipAd = async (round: Round) => {
  const timeLeft = adTimeLeft(round);
  if (timeLeft <= 0) {
    return;
  }
  const display = await learnedOnDisplay(round);
  if (display === null) {
    await skipByAccessibility(round, round.signal, () => {});
    return;
  }
  const onScreen = new AbortController();
  const byAccessibility = new AbortController();
  const window = AbortSignal.any([
    round.signal,
    AbortSignal.timeout(Math.ceil(timeLeft)),
  ]);
  const screenSearch = AbortSignal.any([window, onScreen.signal]);
  const accessibilitySearch = AbortSignal.any([window, byAccessibility.signal]);
  await Promise.all([
    skipOnScreen(round, display, screenSearch, () =>
      byAccessibility.abort(),
    ).catch((error: Error) => {
      if (!screenSearch.aborted) {
        console.warn(`${round.app}: screen recognition failed`, error);
      }
    }),
    sleep(Math.min(defaultAdWindowMs, timeLeft) / 2, {
      signal: accessibilitySearch,
    })
      .then(() =>
        skipByAccessibility(round, accessibilitySearch, () => onScreen.abort()),
      )
      .catch((error: Error) => {
        if (!accessibilitySearch.aborted) {
          throw error;
        }
      }),
  ]);
};

const closePopups = async (
  round: Round,
  shownAt: number,
  candidates: Close[],
) => {
  const swipe = candidates[0]?.swipe;
  const large = candidates[0]?.large === true;
  const selectors = candidates.map(({ swipe: _, large: __, ...rule }) => rule);
  const attempts = new Map<string, number>();
  let closed = 0;
  while (!round.signal.aborted && closed < closeLimit) {
    const timeLeft = popupWindowMs - (Date.now() - shownAt);
    if (timeLeft <= 0) {
      return;
    }
    const found = await accessibility.find(selectors, {
      timeoutMs: timeLeft,
      signal: round.signal,
    });
    if (found === null) {
      return;
    }
    const detected = Date.now();
    const control = describe(found);
    if (found.frame === undefined) {
      continue;
    }
    if ((attempts.get(control) ?? 0) >= closeAttempts) {
      round.log(
        `popup control ${control} resisted ${closeAttempts} attempts, giving up`,
      );
      return;
    }
    attempts.set(control, (attempts.get(control) ?? 0) + 1);
    const [x, y, width, height] = found.frame;
    const limit = large
      ? largeCloseSize
      : { width: closeSize, height: closeSize };
    if (swipe === undefined && (width > limit.width || height > limit.height)) {
      round.log(`popup control ${control} is too large to tap`);
      return;
    }
    const remaining = popupWindowMs - (Date.now() - shownAt);
    if (remaining <= 0) {
      return;
    }
    const point = centerOf(found.frame);
    const acting = Date.now();
    if (swipe === undefined) {
      try {
        await accessibility.tap(found, {
          timeoutMs: remaining,
          signal: round.signal,
        });
      } catch (error) {
        if ((error as Error).name !== "TimeoutError") {
          throw error;
        }
        round.log(
          `popup control ${control} cannot be tapped: ${(error as Error).message}`,
        );
        continue;
      }
    } else {
      const {
        screen: { width: screenWidth, height: screenHeight },
      } = await device.info({ signal: round.signal });
      const target: Point =
        swipe === "left"
          ? [Math.max(0, x - width), point[1]]
          : swipe === "right"
            ? [Math.min(screenWidth - 1, x + width * 2), point[1]]
            : swipe === "up"
              ? [point[0], Math.max(0, y - height)]
              : [point[0], Math.min(screenHeight - 1, y + height * 2)];
      await input.swipe(point, target, {
        durationMs: swipeMs,
        signal: round.signal,
      });
    }
    const tapMs = Date.now() - acting;
    round.log(
      `${swipe === undefined ? "tapped" : `swiped ${swipe}`} popup control ${control} at [${point.map(Math.round)}]`,
    );
    if (
      (await controlAfterTap(
        selectors,
        (still) => describe(still) === control,
        round.signal,
      )) !== null
    ) {
      round.log(`popup control ${control} is still there`);
      continue;
    }
    closed++;
    await appendRecord({
      time: acting,
      app: round.app,
      fuzzy: !Object.hasOwn(closeRules, round.app),
      quick: false,
      ms: acting - round.launched,
      text: found.label ?? found.class ?? "",
      kind: "close",
      detected: detected - round.launched,
      tapMs,
      gone: Date.now() - round.launched,
    });
  }
};

const runRound = async (
  app: string,
  pid: number,
  launched: number,
  settings: { fuzzySkip: boolean; closePopups: boolean },
  shown: Promise<number>,
  signal: AbortSignal,
) => {
  const started = Date.now();
  const fuzzy = !Object.hasOwn(rules, app);
  const round: Round = {
    app,
    launched,
    started,
    adWindowMs: adWindows[app] ?? defaultAdWindowMs,
    fuzzy,
    selectors: [...(fuzzy ? sdkRules : rules[app].flat()), countdownRule].map(
      (rule) => ({
        ...rule,
        app,
        not: rewarded,
        offScreen: false,
        inert: false,
      }),
    ),
    learned: await readControls(app),
    signal,
    log: (message) =>
      console.debug(`${app} pid ${pid} +${Date.now() - started}ms: ${message}`),
  };
  const closes: Close[] = (
    !settings.closePopups
      ? []
      : Object.hasOwn(closeRules, app)
        ? closeRules[app].flat()
        : fuzzy
          ? sdkCloseRules
          : []
  ).map((rule) => ({ ...rule, app, not: rewarded }));
  const popupGroups = new Map<string, Close[]>();
  for (const rule of closes) {
    const key = `${rule.swipe ?? ""}/${rule.large === true}`;
    popupGroups.set(key, [...(popupGroups.get(key) ?? []), rule]);
  }
  round.log(
    `round started with ${round.learned.length} learned controls and ${popupGroups.size} popup searches`,
  );
  try {
    const shownAt = await shown;
    await Promise.all([
      fuzzy && !settings.fuzzySkip
        ? undefined
        : skipAd(round).catch((error: Error) => {
            if (error.name !== "AbortError") {
              console.warn(`${app} pid ${pid}: skipping the ad failed`, error);
            }
          }),
      ...[...popupGroups.values()].map((candidates) =>
        closePopups(round, shownAt, candidates).catch((error: Error) => {
          if (error.name !== "AbortError") {
            console.warn(`${app} pid ${pid}: closing popups failed`, error);
          }
        }),
      ),
    ]);
  } finally {
    round.log("round ended");
  }
};

export default defineExtension({
  async run({ signal }) {
    const rounds = new Map<
      string,
      {
        pid: number;
        controller: AbortController;
        shown: (time: number) => void;
      }
    >();
    for await (const event of device.applicationEvents({ signal })) {
      if (ownApps.test(event.bundleId)) {
        continue;
      }
      console.debug(
        `${event.bundleId} pid ${event.pid}: ${event.type}, delivered ${Date.now() - event.time}ms after the event`,
      );
      const running = rounds.get(event.bundleId);
      if (event.type === "background") {
        if (running?.pid === event.pid) {
          running.controller.abort();
          rounds.delete(event.bundleId);
        }
        continue;
      }
      if (running?.pid === event.pid) {
        if (event.type === "foreground") {
          running.shown(event.time);
        }
        continue;
      }
      const settings = await readSettings();
      if (
        settings.disabledApps.includes(event.bundleId) ||
        (!settings.fuzzySkip &&
          !Object.hasOwn(rules, event.bundleId) &&
          !(settings.closePopups && Object.hasOwn(closeRules, event.bundleId)))
      ) {
        continue;
      }
      running?.controller.abort();
      const controller = new AbortController();
      let shown!: (time: number) => void;
      const onScreen = new Promise<number>((resolve) => {
        shown = resolve;
      });
      if (event.type === "foreground") {
        shown(event.time);
      }
      rounds.set(event.bundleId, { pid: event.pid, controller, shown });
      runRound(
        event.bundleId,
        event.pid,
        event.time,
        settings,
        onScreen,
        AbortSignal.any([signal, controller.signal]),
      ).catch((error: Error) => {
        if (error.name !== "AbortError") {
          console.error(event.bundleId, error);
        }
      });
    }
  },
  actions: {
    supportedApps: defineAction({
      title: "List Supported Apps",
      async run(_, { signal }) {
        const installed = (
          await device.installedApplications({ signal })
        ).filter(
          (app) =>
            Object.hasOwn(rules, app.bundleId) ||
            Object.hasOwn(closeRules, app.bundleId),
        );
        const apps: SupportedApp[] = await Promise.all(
          installed.map(async ({ bundleId, name, version }) => ({
            bundleId,
            name,
            version,
            icon: (await device.applicationIcon(bundleId, { signal })).uri,
          })),
        );
        apps.sort((first, second) => first.name.localeCompare(second.name));
        return apps;
      },
    }),
    recordedApps: defineAction({
      title: "List Recorded Apps",
      async run(_, { signal }) {
        const installed = await device.installedApplications({ signal });
        return Promise.all(
          (await recordedApps()).map(async (bundleId): Promise<RecordedApp> => {
            const app = installed.find((it) => it.bundleId === bundleId);
            return {
              bundleId,
              name: app?.name ?? bundleId,
              icon:
                app === undefined
                  ? undefined
                  : (await device.applicationIcon(bundleId, { signal })).uri,
            };
          }),
        );
      },
    }),
  },
});
