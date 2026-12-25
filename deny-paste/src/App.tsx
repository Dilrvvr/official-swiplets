import {
  Button,
  Form,
  HStack,
  Host,
  Image,
  NavigationDestination,
  NavigationLink,
  NavigationStack,
  Section,
  Spacer,
  Text,
  Toggle,
  Toolbar,
  ToolbarItem,
  VStack,
} from "@expo/ui/swift-ui";
import {
  clipShape,
  font,
  foregroundStyle,
  frame,
  monospacedDigit,
  navigationTitle,
  resizable,
} from "@expo/ui/swift-ui/modifiers";
import { preferredLocalizations } from "@swipt/api/localization";
import { actions, exit, useService } from "@swipt/api/swiplet";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useEffect, useMemo, useState } from "react";

import locales from "../locales.json";
import type extension from "./extension";
import type { RecordedApp } from "./extension";
import { latestRecords, type RecordRow } from "./storage";

const strings =
  locales[
    preferredLocalizations(Object.keys(locales))[0] as keyof typeof locales
  ] ?? locales.en;

const { recordedApps } = actions<typeof extension>();
const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const caption = [font({ textStyle: "caption" }), secondary];

function groupRecords<K>(records: RecordRow[], key: (row: RecordRow) => K) {
  const groups = new Map<K, RecordRow[]>();
  for (const record of records) {
    const id = key(record);
    const group = groups.get(id);
    if (group) {
      group.push(record);
    } else {
      groups.set(id, [record]);
    }
  }
  return [...groups];
}

export default function App() {
  const service = useService<typeof extension>();
  const { data: records } = useLiveQuery(latestRecords());
  const [apps, setApps] = useState(new Map<string, RecordedApp>());
  const groups = useMemo(
    () => groupRecords(records, (record) => record.app),
    [records],
  );
  const appIds = groups
    .map(([id]) => id)
    .sort()
    .join("\n");
  useEffect(() => {
    if (!appIds) return;
    recordedApps().then(
      (list) => setApps(new Map(list.map((app) => [app.bundleId, app]))),
      reportError,
    );
  }, [appIds]);
  const rows = groups.flatMap(([id, entries]) => {
    const app = apps.get(id);
    return app ? [{ app, entries }] : [];
  });
  return (
    <Host style={{ flex: 1 }}>
      <NavigationStack>
        <Toolbar modifiers={[navigationTitle(strings.title)]}>
          <Form>
            <Section>
              <Toggle
                label={strings.enabled}
                isOn={service.enabled}
                onIsOnChange={(enabled) => service.setEnabled(enabled)}
              />
            </Section>
            {rows.length > 0 && (
              <Section title={strings.records}>
                {rows.map(({ app, entries }) => (
                  <NavigationLink key={app.bundleId} value={app.bundleId}>
                    <HStack spacing={12}>
                      <Image
                        uiImage={app.icon}
                        modifiers={[
                          resizable(),
                          frame({ width: 40, height: 40 }),
                          clipShape("roundedRectangle", 9),
                        ]}
                      />
                      <VStack alignment="leading" spacing={2}>
                        <Text>{app.name}</Text>
                        <LatestTime time={entries[0].time} />
                      </VStack>
                      <Spacer />
                      <Text modifiers={[secondary, monospacedDigit()]}>
                        {entries.length.toLocaleString()}
                      </Text>
                    </HStack>
                  </NavigationLink>
                ))}
              </Section>
            )}
          </Form>
          <Toolbar.Content>
            <ToolbarItem placement="topBarLeading">
              <Button
                label={strings.back}
                systemImage="chevron.left"
                onPress={exit}
              />
            </ToolbarItem>
          </Toolbar.Content>
        </Toolbar>
        {rows.map(({ app, entries }) => (
          <NavigationDestination key={app.bundleId} value={app.bundleId}>
            <AppRecords name={app.name} records={entries} />
          </NavigationDestination>
        ))}
      </NavigationStack>
    </Host>
  );
}

const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0);

function dayTitle(day: number) {
  const today = new Date();
  if (day === today.setHours(0, 0, 0, 0)) return strings.today;
  const yesterday = new Date(today);
  if (day === yesterday.setDate(today.getDate() - 1)) return strings.yesterday;
  const date = new Date(day);
  return date.toLocaleDateString(undefined, {
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
    month: "long",
    day: "numeric",
    weekday: "long",
  });
}

// Intl ignores the 24-Hour Time setting, which a native date follows.
function LatestTime({ time }: { time: number }) {
  const day = startOfDay(time);
  return day === startOfDay(Date.now()) ? (
    <Text date={new Date(time)} dateStyle="time" modifiers={caption} />
  ) : (
    <Text modifiers={caption}>{dayTitle(day)}</Text>
  );
}

function AppRecords({ name, records }: { name: string; records: RecordRow[] }) {
  return (
    <Toolbar modifiers={[navigationTitle(name)]}>
      <Form>
        {groupRecords(records, ({ time }) => startOfDay(time)).map(
          ([day, entries]) => (
            <Section key={day} title={dayTitle(day)}>
              {entries.map(({ id, time, quick, ms }) => (
                <HStack key={id}>
                  <VStack alignment="leading" spacing={2}>
                    <Text date={new Date(time)} dateStyle="time" />
                    <Text modifiers={caption}>
                      {quick ? strings.quickDenial : strings.firstDenial}
                    </Text>
                  </VStack>
                  <Spacer />
                  <Text modifiers={[secondary, monospacedDigit()]}>
                    {`${ms.toLocaleString()} ms`}
                  </Text>
                </HStack>
              ))}
            </Section>
          ),
        )}
      </Form>
    </Toolbar>
  );
}
