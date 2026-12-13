import {
  Button,
  DisclosureGroup,
  Form,
  HStack,
  Host,
  Image,
  LabeledContent,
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
  const appIds = groups.map(([id]) => id).sort().join("\n");
  useEffect(() => {
    if (!appIds) return;
    recordedApps().then(
      (list) => setApps(new Map(list.map((app) => [app.bundleId, app]))),
      (error: Error) => console.error(error),
    );
  }, [appIds]);
  const rows = groups.map(([id, entries]) => {
    const app = apps.get(id);
    return { id, entries, name: app?.name ?? id, icon: app?.icon };
  });
  return (
    <Host style={{ flex: 1 }}>
      <NavigationStack>
        <Toolbar modifiers={[navigationTitle(strings.title)]}>
          <Form>
            <Section footer={<Text>{strings.footer}</Text>}>
              <Toggle
                label={strings.enabled}
                isOn={service.enabled}
                onIsOnChange={(enabled) => service.setEnabled(enabled)}
              />
              {service.status === "failed" && <Text>{service.error}</Text>}
            </Section>
            <Section title={strings.records}>
              {rows.length === 0 ? (
                <Text>{strings.noRecords}</Text>
              ) : (
                rows.map(({ id, name, icon, entries }) => (
                  <NavigationLink key={id} value={id}>
                    <HStack spacing={12}>
                      {icon && (
                        <Image
                          uiImage={icon}
                          modifiers={[
                            resizable(),
                            frame({ width: 40, height: 40 }),
                            clipShape("roundedRectangle", 9),
                          ]}
                        />
                      )}
                      <VStack alignment="leading" spacing={2}>
                        <Text>{name}</Text>
                        <Text modifiers={caption}>
                          {strings[entries[0].method]}
                        </Text>
                      </VStack>
                      <Spacer />
                      <Text modifiers={[secondary, monospacedDigit()]}>
                        {entries.length.toLocaleString()}
                      </Text>
                    </HStack>
                  </NavigationLink>
                ))
              )}
            </Section>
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
        {rows.map(({ id, name, entries }) => (
          <NavigationDestination key={id} value={id}>
            <AppRecords name={name} records={entries} />
          </NavigationDestination>
        ))}
      </NavigationStack>
    </Host>
  );
}

const duration = (ms: number) =>
  ms < 1000
    ? `${Math.round(ms).toLocaleString()} ms`
    : `${(ms / 1000).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} s`;

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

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

function AppRecords({ name, records }: { name: string; records: RecordRow[] }) {
  const days = groupRecords(records, ({ time }) =>
    new Date(time).setHours(0, 0, 0, 0),
  );
  return (
    <Toolbar modifiers={[navigationTitle(name)]}>
      <Form>
        {days.map(([day, entries]) => (
          <Section key={day} title={dayTitle(day)}>
            {entries.map((record) => (
              <RecordDetails key={record.id} record={record} />
            ))}
          </Section>
        ))}
      </Form>
    </Toolbar>
  );
}

function RecordDetails({ record }: { record: RecordRow }) {
  const steps: [string, number][] = [
    [strings.timingWait, record.waitMs],
    [strings.timingLocate, record.locateMs],
    [strings.timingTapped, record.tapMs],
  ];
  return (
    <DisclosureGroup>
      <DisclosureGroup.Label>
        <HStack>
          <VStack alignment="leading" spacing={2}>
            <Text>{strings[record.method]}</Text>
            <Text modifiers={caption}>{clock.format(record.time)}</Text>
          </VStack>
          <Spacer />
          <Text modifiers={[secondary, monospacedDigit()]}>
            {duration(steps.reduce((sum, [, ms]) => sum + ms, 0))}
          </Text>
        </HStack>
      </DisclosureGroup.Label>
      {steps.map(([label, ms]) => (
        <LabeledContent key={label} label={label}>
          <Text modifiers={[monospacedDigit()]}>{duration(ms)}</Text>
        </LabeledContent>
      ))}
    </DisclosureGroup>
  );
}
