import {
  Alert,
  Button,
  Circle,
  ContentUnavailableView,
  Divider,
  Form,
  Grid,
  HStack,
  Host,
  Image,
  LabeledContent,
  List,
  Menu,
  NavigationDestination,
  NavigationLink,
  NavigationStack,
  Picker,
  ProgressView,
  ScrollView,
  Section,
  Spacer,
  SwipeActions,
  Text,
  TextField,
  Toolbar,
  ToolbarItem,
  VStack,
  useNativeState,
} from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityLabel,
  buttonBorderShape,
  buttonStyle,
  contentTransition,
  controlSize,
  disabled,
  font,
  foregroundStyle,
  frame,
  gridCellUnsizedAxes,
  labelStyle,
  labelsHidden,
  lineLimit,
  minimumScaleFactor,
  monospacedDigit,
  navigationBarTitleDisplayMode,
  navigationTitle,
  padding,
  pickerStyle,
  symbolEffect,
  tag,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import {
  Chart,
  DataGrid,
  type ChartMark,
  type DataGridColumn,
} from "@swipt/api/swift-ui";
import { actions, exit } from "@swipt/api/swiplet";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import {
  Fragment,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  AppState,
  DynamicColorIOS,
  Platform,
  PlatformColor,
  type ColorValue,
} from "react-native";

import type extension from "./extension";
import type { PowerProfile, PowerState } from "./power";
import {
  allRecords,
  curves,
  deleteRecord,
  isFull,
  isRecorded,
  renameRecord,
  sampleOf,
  samplesOf,
  type ChargeRecord,
  type Sample,
} from "./storage";
import { language, strings } from "./strings";

const charging = actions<typeof extension>();

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const shortestSpan = 5;
const mostPoints = 240;
const milestoneLevels = [0.2, 0.5, 0.8, 0.9, 1];
const comparedLevels = [0.5, 0.8, 1];
const milestoneMinutes = [10, 20, 30, 60, 90, 120, 180, 240];

const batteryColor = PlatformColor("systemGreen");
const systemColor = PlatformColor("systemGray");
const temperatureColor = PlatformColor("systemOrange");
const comparisonColors = [
  PlatformColor("systemGreen"),
  PlatformColor("systemBlue"),
];
const stripes = [
  DynamicColorIOS({ light: "#FFFFFF", dark: "#000000" }),
  DynamicColorIOS({ light: "#F6F6F7", dark: "#0F0F10" }),
];
const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const caption = [font({ textStyle: "caption" }), secondary, monospacedDigit()];
const footnote = [font({ textStyle: "footnote" }), secondary];
const prominent = buttonStyle(
  Number.parseInt(String(Platform.Version), 10) >= 26
    ? "glassProminent"
    : "borderedProminent",
);

const decimals = (digits: number) => {
  const { format } = new Intl.NumberFormat(language, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return (value: number) => format(value);
};
const tenths = decimals(1);
const hundredths = decimals(2);
const plainFormat = new Intl.NumberFormat(language);
const plain = (value: number) => plainFormat.format(value);
const percentFormat = new Intl.NumberFormat(language, {
  style: "percent",
  maximumFractionDigits: 0,
});
const percent = (value: number) => percentFormat.format(value);

const clock = (ms: number) => {
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const padded = (value: number) => String(value).padStart(2, "0");
  return hours > 0
    ? `${hours}:${padded(minutes)}:${padded(seconds % 60)}`
    : `${minutes}:${padded(seconds % 60)}`;
};

const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

const levels = (start: number, end: number) =>
  `${percent(start)} → ${percent(end)}`;

const elapsed = (samples: readonly Sample[], sample: Sample) =>
  sample.time - samples[0].time;

const duration = (samples: readonly Sample[]) =>
  elapsed(samples, samples.at(-1)!);

const reaching = (samples: readonly Sample[], level: number) =>
  samples.findIndex((sample) => sample.level >= level);

const energies = (
  samples: readonly Sample[],
  power: (sample: Sample) => number,
) => {
  let sum = 0;
  return samples.map((sample, index) => {
    if (index > 0) {
      const previous = samples[index - 1];
      sum +=
        (((power(sample) + power(previous)) / 2) *
          (sample.time - previous.time)) /
        hourMs;
    }
    return sum;
  });
};
const energy = (
  samples: readonly Sample[],
  power: (sample: Sample) => number,
) => energies(samples, power).at(-1)!;

const ceiling = (value: number) => {
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(value, 1)));
  return [1, 2, 3, 4, 6, 8, 10]
    .map((step) => step * magnitude)
    .find((step) => step >= value)!;
};
const fromZero = (values: readonly number[]): [number, number] => [
  0,
  ceiling(Math.max(...values)),
];

interface Metric {
  readonly title: string;
  readonly unit?: string;
  readonly color: ColorValue;
  readonly value: (sample: Sample) => number;
  readonly format: (value: number) => string;
  readonly axis: (value: number) => string;
  readonly domain: (values: readonly number[]) => [number, number];
}

// A device without power telemetry reports only what charges its battery.
const drawn = ({ input, battery }: Sample) => input ?? battery;
const inputOf = ({ input }: Sample) => input!;
const batteryOf = ({ battery }: Sample) => battery;
const systemOf = ({ input, battery }: Sample) => input! - battery;

const metrics = {
  power: {
    title: strings.columns.power,
    unit: "W",
    color: batteryColor,
    value: drawn,
    format: hundredths,
    axis: plain,
    domain: fromZero,
  },
  level: {
    title: strings.columns.level,
    color: batteryColor,
    value: ({ level }) => level,
    format: percent,
    axis: percent,
    domain: () => [0, 1],
  },
  voltage: {
    title: strings.columns.voltage,
    unit: "V",
    color: batteryColor,
    value: ({ voltage }) => voltage!,
    format: hundredths,
    axis: plain,
    domain: fromZero,
  },
  current: {
    title: strings.columns.current,
    unit: "A",
    color: batteryColor,
    value: ({ current }) => current!,
    format: hundredths,
    axis: plain,
    domain: fromZero,
  },
  temperature: {
    title: strings.columns.temperature,
    unit: "°C",
    color: temperatureColor,
    value: ({ temperature }) => temperature,
    format: tenths,
    axis: plain,
    domain: (values) => {
      const low = Math.floor(Math.min(...values) / 5) * 5;
      return [
        low,
        Math.max(Math.ceil(Math.max(...values) / 5) * 5, low + 5),
      ];
    },
  },
} satisfies Record<string, Metric>;
type MetricKey = keyof typeof metrics;

const metricsOf = (sample: Sample): MetricKey[] =>
  sample.input === null
    ? ["power", "level", "temperature"]
    : ["power", "level", "voltage", "current", "temperature"];

const highest = (samples: readonly Sample[], { value }: Metric) =>
  samples.reduce((peak, sample) =>
    value(sample) > value(peak) ? sample : peak,
  );

const quantity = (value: string, unit?: string) =>
  unit === undefined ? value : `${value} ${unit}`;

const recordName = ({ name, charger, wireless, maximumPower }: ChargeRecord) =>
  name ??
  charger ??
  `${wireless ? strings.wirelessCharger : strings.charger} ${plain(maximumPower)} W`;

const recordKey = ({ id }: ChargeRecord) => String(id);

const useBackgrounded = () => {
  const [state, setState] = useState(AppState.currentState);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", setState);
    return () => subscription.remove();
  }, []);
  return state === "background";
};

const usePower = () => {
  const [state, setState] = useState<PowerState>();
  const backgrounded = useBackgrounded();
  useEffect(() => {
    if (backgrounded) return;
    const controller = new AbortController();
    const watch = async () => {
      for await (const state of charging.power(undefined, {
        signal: controller.signal,
      })) {
        setState(state);
      }
    };
    watch().catch((error: Error) => {
      if (!controller.signal.aborted) {
        reportError(error);
      }
    });
    return () => controller.abort();
  }, [backgrounded]);
  return state;
};

const useRecording = (onFinish: (record: number) => void) => {
  const [recording, setRecording] = useState<{
    controller: AbortController;
    id?: number;
  }>();
  const controller = recording?.controller;
  useEffect(() => () => controller?.abort(), [controller]);
  const start = async () => {
    const controller = new AbortController();
    let record: number | undefined;
    setRecording({ controller });
    try {
      for await (const id of charging.record(undefined, {
        signal: controller.signal,
      })) {
        record = id;
        setRecording({ controller, id });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        reportError(error);
      }
    } finally {
      setRecording(undefined);
    }
    if (record !== undefined && isRecorded(record)) {
      onFinish(record);
    }
  };
  return { recording, start, stop: () => controller?.abort() };
};

export default function App() {
  const state = usePower();
  const { data: records } = useLiveQuery(allRecords());
  const [path, setPath] = useState<string[]>([]);
  const { recording, start, stop } = useRecording((record) =>
    setPath([String(record)]),
  );
  const finished = records.filter(({ id }) => id !== recording?.id);
  const find = (id: string) =>
    records.find((record) => recordKey(record) === id)!;
  const current = records.find(({ id }) => id === recording?.id);
  const destination = (value: string) => {
    if (value === "charger") return <ChargerPage adapter={state?.adapter} />;
    const [id, detail] = value.split("/");
    const record = find(id);
    if (detail === undefined) {
      return (
        <RecordPage
          record={record}
          others={finished.filter((other) => isComparable(record, other))}
          onCompare={(other) =>
            setPath([value, `${value}/${recordKey(other)}`])
          }
          onDelete={() => {
            setPath([]);
            deleteRecord(record.id);
          }}
        />
      );
    }
    return detail === "samples" ? (
      <SamplesPage record={record} />
    ) : (
      <ComparisonPage records={[record, find(detail)]} />
    );
  };
  return (
    <Host style={{ flex: 1 }}>
      <NavigationStack path={path} onPathChange={setPath}>
        <Toolbar
          modifiers={[
            navigationTitle(strings.title),
            navigationBarTitleDisplayMode("inline"),
          ]}
        >
          {state === undefined ? (
            <ProgressView />
          ) : current === undefined ? (
            <Home state={state} records={finished} />
          ) : (
            <Session state={state} record={current} />
          )}
          <Toolbar.Content>
            {current === undefined ? (
              <ToolbarItem placement="topBarLeading">
                <Button
                  label={strings.back}
                  systemImage="chevron.left"
                  onPress={exit}
                />
              </ToolbarItem>
            ) : (
              <ToolbarItem placement="principal">
                <HStack spacing={6}>
                  <Image
                    systemName="circle.fill"
                    size={10}
                    color={PlatformColor("systemRed")}
                    modifiers={[
                      symbolEffect({ effect: "pulse" }),
                      accessibilityHidden(),
                    ]}
                  />
                  <Text
                    date={new Date(current.start)}
                    dateStyle="timer"
                    modifiers={[
                      font({ textStyle: "headline" }),
                      monospacedDigit(),
                    ]}
                  />
                </HStack>
              </ToolbarItem>
            )}
            <ToolbarItem placement="bottomBar">
              <Button
                onPress={current === undefined ? start : stop}
                modifiers={[
                  prominent,
                  buttonBorderShape("capsule"),
                  controlSize("large"),
                  ...(current === undefined ? [] : [tint(PlatformColor("systemRed"))]),
                  disabled(
                    current === undefined &&
                      (recording !== undefined ||
                        state?.adapter === undefined ||
                        isFull(state)),
                  ),
                ]}
              >
                <Text
                  modifiers={[
                    font({ textStyle: "headline" }),
                    frame({ minWidth: 88 }),
                  ]}
                >
                  {current === undefined ? strings.start : strings.stop}
                </Text>
              </Button>
            </ToolbarItem>
          </Toolbar.Content>
        </Toolbar>
        {path.map((value) => (
          <NavigationDestination key={value} value={value}>
            {destination(value)}
          </NavigationDestination>
        ))}
      </NavigationStack>
    </Host>
  );
}

function Home({
  state,
  records,
}: {
  state: PowerState;
  records: readonly ChargeRecord[];
}) {
  const sample = sampleOf(state);
  return (
    <Form>
      {state.adapter === undefined ? (
        <Section>
          <HStack>
            <Text>{strings.notConnected}</Text>
            <Spacer />
            <Level level={state.battery.level} charging={false} />
          </HStack>
        </Section>
      ) : (
        <Section>
          <HStack alignment="top">
            <VStack alignment="leading" spacing={2}>
              <Figure
                value={tenths(drawn(sample))}
                unit="W"
                style="largeTitle"
                unitStyle="title3"
              />
              <Text
                modifiers={[
                  font({ textStyle: "subheadline" }),
                  secondary,
                  monospacedDigit(),
                ]}
              >
                {sample.voltage === null || sample.current === null
                  ? strings.battery
                  : `${hundredths(sample.voltage)} V · ${hundredths(sample.current)} A`}
              </Text>
            </VStack>
            <Spacer />
            <Level
              level={state.battery.level}
              charging={state.battery.charging}
            />
          </HStack>
          <NavigationLink value="charger">
            <LabeledContent label={strings.charger}>
              <Text>{`${plain(state.adapter.maximumPower)} W`}</Text>
            </LabeledContent>
          </NavigationLink>
        </Section>
      )}
      {records.length > 0 && <Records records={records} />}
    </Form>
  );
}

type Curve = { readonly time: number; readonly power: number }[];

function Records({ records }: { records: readonly ChargeRecord[] }) {
  const { byRecord, longest, strongest } = useMemo(() => {
    const points = curves();
    const byRecord = new Map<number, Curve>();
    for (const { record, ...point } of points) {
      const curve = byRecord.get(record);
      if (curve === undefined) {
        byRecord.set(record, [point]);
      } else {
        curve.push(point);
      }
    }
    return {
      byRecord,
      longest: Math.max(...points.map(({ time }) => time)),
      strongest: Math.max(...points.map(({ power }) => power)),
    };
  }, [records]);
  return (
    <Section title={strings.records}>
      <List.ForEach data={records} keyExtractor={recordKey}>
        {({ item }) => (
          <RecordRow
            record={item}
            curve={byRecord.get(item.id) ?? []}
            longest={longest}
            strongest={strongest}
          />
        )}
      </List.ForEach>
    </Section>
  );
}

function RecordRow({
  record,
  curve,
  longest,
  strongest,
}: {
  record: ChargeRecord;
  curve: Curve;
  longest: number;
  strongest: number;
}) {
  return (
    <SwipeActions>
      <NavigationLink value={recordKey(record)}>
        <HStack spacing={12}>
          <VStack alignment="leading" spacing={2}>
            <Text modifiers={[lineLimit(1)]}>{recordName(record)}</Text>
            <StartTime time={record.start} />
          </VStack>
          <Spacer />
          <Chart
            marks={[
              {
                type: "line",
                interpolation: "monotone",
                lineStyle: { width: 2, cap: "round" },
                foregroundStyle: batteryColor,
                data: curve.map(({ time, power }) => ({ x: time, y: power })),
              },
            ]}
            xAxis="hidden"
            yAxis="hidden"
            legend="hidden"
            xScale={{ domain: [0, longest] }}
            yScale={{ domain: [0, strongest] }}
            modifiers={[frame({ width: 56, height: 28 }), accessibilityHidden()]}
          />
          <VStack
            alignment="trailing"
            spacing={2}
            modifiers={[frame({ minWidth: 76, alignment: "trailing" })]}
          >
            <Text modifiers={[monospacedDigit()]}>
              {clock(curve.at(-1)?.time ?? 0)}
            </Text>
            <Text modifiers={caption}>
              {levels(record.startLevel, record.endLevel)}
            </Text>
          </VStack>
        </HStack>
      </NavigationLink>
      <SwipeActions.Actions>
        <Button
          label={strings.delete}
          systemImage="trash"
          role="destructive"
          onPress={() => deleteRecord(record.id)}
        />
      </SwipeActions.Actions>
    </SwipeActions>
  );
}

function ChargerPage({ adapter }: { adapter: PowerState["adapter"] }) {
  return adapter === undefined ? (
    <ContentUnavailableView
      title={strings.notConnected}
      systemImage="bolt.slash"
    />
  ) : (
    <Form
      modifiers={[
        navigationTitle(adapter.name ?? strings.charger),
        navigationBarTitleDisplayMode("inline"),
      ]}
    >
      <Charger {...adapter} />
    </Form>
  );
}

function Charger({
  maximumPower,
  profiles,
  profile,
  title,
}: {
  maximumPower: number;
  profiles: readonly PowerProfile[];
  profile?: number;
  title?: string;
}) {
  return (
    <Section title={title}>
      <LabeledContent label={strings.maximumPower}>
        <Text>{`${plain(maximumPower)} W`}</Text>
      </LabeledContent>
      {profiles.length > 0 && (
        <Table
          columns={[
            { title: strings.voltage, unit: "V" },
            { title: strings.current, unit: "A" },
            { title: strings.columns.power, unit: "W" },
            {},
          ]}
          rows={profiles.map(({ voltage, current }, index) => [
            plain(voltage),
            plain(current),
            plain(voltage * current),
            index === profile ? (
              <Image
                systemName="checkmark"
                modifiers={[
                  font({ textStyle: "footnote", weight: "semibold" }),
                  foregroundStyle(PlatformColor("systemBlue")),
                ]}
              />
            ) : (
              ""
            ),
          ])}
        />
      )}
    </Section>
  );
}

function Session({
  state,
  record,
}: {
  state: PowerState;
  record: ChargeRecord;
}) {
  const { data: samples } = useLiveQuery(samplesOf(record.id), [record.id]);
  const sample = sampleOf(state);
  const temperature = (
    <Reading
      title={strings.temperature}
      value={tenths(sample.temperature)}
      unit="°C"
    />
  );
  const charged = (
    <Reading
      title={strings.charged}
      value={hundredths(samples.length > 0 ? energy(samples, batteryOf) : 0)}
      unit="Wh"
    />
  );
  return (
    <ScrollView>
      <VStack
        alignment="leading"
        spacing={16}
        modifiers={[padding({ horizontal: 20, vertical: 12 })]}
      >
        <HStack alignment="lastTextBaseline">
          <Figure
            value={tenths(drawn(sample))}
            unit="W"
            size={64}
            unitStyle="title"
          />
          <Spacer />
          <Level
            level={state.battery.level}
            charging={state.battery.charging}
          />
        </HStack>
        {samples.length > 0 && (
          <PowerChart samples={samples} height={220} live />
        )}
        <Divider />
        <Grid alignment="leading" horizontalSpacing={12} verticalSpacing={16}>
          {sample.input === null ? (
            <Grid.Row>
              {temperature}
              {charged}
            </Grid.Row>
          ) : (
            <>
              <Grid.Row>
                <Reading
                  title={strings.voltage}
                  value={hundredths(sample.voltage!)}
                  unit="V"
                />
                <Reading
                  title={strings.current}
                  value={hundredths(sample.current!)}
                  unit="A"
                />
                {temperature}
              </Grid.Row>
              <Grid.Row>
                <Reading
                  title={strings.battery}
                  value={tenths(sample.battery)}
                  unit="W"
                />
                <Reading
                  title={strings.system}
                  value={tenths(systemOf(sample))}
                  unit="W"
                />
                {charged}
              </Grid.Row>
            </>
          )}
        </Grid>
      </VStack>
    </ScrollView>
  );
}

const useSamples = (record: ChargeRecord) =>
  useMemo(() => samplesOf(record.id).all(), [record.id]);

function RecordPage({
  record,
  others,
  onCompare,
  onDelete,
}: {
  record: ChargeRecord;
  others: readonly ChargeRecord[];
  onCompare: (other: ChargeRecord) => void;
  onDelete: () => void;
}) {
  const samples = useSamples(record);
  const [renaming, setRenaming] = useState(false);
  const name = useNativeState(record.name ?? "");
  const [byTime, setByTime] = useState(false);
  return (
    <Toolbar
      modifiers={[
        navigationTitle(recordName(record)),
        navigationBarTitleDisplayMode("inline"),
      ]}
    >
      <Alert
        title={strings.rename}
        isPresented={renaming}
        onIsPresentedChange={setRenaming}
      >
        <Alert.Trigger>
          <Form>
            <Section>
              <HStack spacing={16}>
                <Reading
                  title={strings.duration}
                  value={clock(duration(samples))}
                />
                <Reading
                  title={strings.columns.level}
                  value={levels(record.startLevel, record.endLevel)}
                />
              </HStack>
              <HStack spacing={16}>
                {samples[0].input !== null && (
                  <Reading
                    title={strings.input}
                    value={hundredths(energy(samples, inputOf))}
                    unit="Wh"
                  />
                )}
                <Reading
                  title={strings.charged}
                  value={hundredths(energy(samples, batteryOf))}
                  unit="Wh"
                />
              </HStack>
            </Section>
            <Section>
              <MetricPanel samples={samples} />
            </Section>
            <Section
              header={
                <HStack>
                  <Text>{strings.statistics}</Text>
                  <Spacer />
                  <Picker
                    label={strings.statistics}
                    selection={byTime ? "time" : "level"}
                    onSelectionChange={(selection) =>
                      setByTime(selection === "time")
                    }
                    modifiers={[
                      pickerStyle("menu"),
                      labelsHidden(),
                      font({ textStyle: "subheadline" }),
                      controlSize("small"),
                    ]}
                  >
                    <Text modifiers={[tag("level")]}>{strings.byLevel}</Text>
                    <Text modifiers={[tag("time")]}>{strings.byTime}</Text>
                  </Picker>
                </HStack>
              }
            >
              <Statistics record={record} samples={samples} byTime={byTime} />
              <NavigationLink value={`${recordKey(record)}/samples`}>
                <Text>{strings.allData}</Text>
              </NavigationLink>
            </Section>
            <Charger
              title={strings.charger}
              maximumPower={record.maximumPower}
              profiles={record.profiles}
              profile={highest(samples, metrics.power).profile ?? undefined}
            />
          </Form>
        </Alert.Trigger>
        <Alert.Actions>
          <TextField
            text={name}
            placeholder={recordName({ ...record, name: null })}
          />
          <Button label={strings.cancel} role="cancel" />
          <Button
            label={strings.done}
            onPress={() => renameRecord(record.id, name.value.trim() || null)}
          />
        </Alert.Actions>
      </Alert>
      <Toolbar.Content>
        <ToolbarItem placement="topBarTrailing">
          <Menu
            label={strings.more}
            systemImage="ellipsis"
            modifiers={[labelStyle("iconOnly")]}
          >
            <Button
              label={strings.rename}
              systemImage="pencil"
              onPress={() => {
                name.value = record.name ?? "";
                setRenaming(true);
              }}
            />
            {others.length > 0 && (
              <Menu label={strings.compare} systemImage="square.on.square">
                {others.map((other) => (
                  <Button key={other.id} onPress={() => onCompare(other)}>
                    <Text>{recordName(other)}</Text>
                    <Text>
                      {`${dayTitle(other.start)} · ${levels(other.startLevel, other.endLevel)}`}
                    </Text>
                  </Button>
                ))}
              </Menu>
            )}
            <Button
              label={strings.delete}
              systemImage="trash"
              role="destructive"
              onPress={onDelete}
            />
          </Menu>
        </ToolbarItem>
      </Toolbar.Content>
    </Toolbar>
  );
}

function MetricPicker({
  keys,
  selection,
  onSelectionChange,
}: {
  keys: readonly MetricKey[];
  selection: MetricKey;
  onSelectionChange: (key: MetricKey) => void;
}) {
  return (
    <Picker
      selection={selection}
      onSelectionChange={onSelectionChange}
      modifiers={[pickerStyle("segmented"), labelsHidden()]}
    >
      {keys.map((key) => (
        <Text key={key} modifiers={[tag(key)]}>
          {metrics[key].title}
        </Text>
      ))}
    </Picker>
  );
}

function MetricPanel({ samples }: { samples: readonly Sample[] }) {
  const [key, setKey] = useState<MetricKey>("power");
  const [time, select] = useState<number>();
  const metric: Metric = metrics[key];
  const peak = useMemo(() => highest(samples, metric), [samples, metric]);
  const selected = time === undefined ? undefined : nearest(samples, time);
  const sample = selected ?? peak;
  const selection = {
    selected,
    onSelectionChange: select,
  };
  return (
    <VStack
      alignment="leading"
      spacing={12}
      modifiers={[padding({ vertical: 6 })]}
    >
      <MetricPicker
        keys={metricsOf(samples[0])}
        selection={key}
        onSelectionChange={setKey}
      />
      <HStack alignment="bottom">
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={footnote}>
            {selected === undefined ? strings.highest : metric.title}
          </Text>
          <Figure
            value={metric.format(metric.value(sample))}
            unit={metric.unit}
            style="title"
            unitStyle="headline"
          />
        </VStack>
        <Spacer />
        <VStack alignment="trailing" spacing={2}>
          <Text modifiers={[...footnote, monospacedDigit()]}>
            {clock(elapsed(samples, sample))}
          </Text>
          <Text modifiers={[...footnote, monospacedDigit()]}>
            {percent(sample.level)}
          </Text>
        </VStack>
      </HStack>
      {key === "power" ? (
        <PowerChart samples={samples} shown={sample} {...selection} />
      ) : (
        <MetricChart samples={samples} metric={metric} {...selection} />
      )}
    </VStack>
  );
}

const nearest = (samples: readonly Sample[], time: number) =>
  samples.reduce((nearest, sample) =>
    Math.abs(sample.time - time) < Math.abs(nearest.time - time)
      ? sample
      : nearest,
  );

const grouped = (samples: readonly Sample[]) => {
  const size = Math.ceil(samples.length / mostPoints);
  return Array.from({ length: Math.ceil(samples.length / size) }, (_, index) =>
    samples.slice(index * size, (index + 1) * size),
  );
};

const minutesOf = (samples: readonly Sample[], sample: Sample) =>
  elapsed(samples, sample) / minuteMs;

const pointsOf = (
  samples: readonly Sample[],
  value: (sample: Sample) => number,
) =>
  grouped(samples).map((group) => ({
    x: minutesOf(samples, group.at(-1)!),
    y: mean(group.map(value)),
  }));

interface Selection {
  readonly selected?: Sample;
  readonly onSelectionChange?: (time: number | undefined) => void;
}

function PowerChart({
  samples,
  shown,
  height,
  live = false,
  ...selection
}: Selection & {
  samples: readonly Sample[];
  shown?: Sample;
  height?: number;
  live?: boolean;
}) {
  const telemetry = samples[0].input !== null;
  const { marks, domain } = useMemo(() => {
    const total = pointsOf(samples, (sample) => Math.max(drawn(sample), 0));
    const battery = pointsOf(samples, (sample) => Math.max(sample.battery, 0));
    const domain = fromZero(total.map(({ y }) => y));
    const marks: ChartMark[] = [
      {
        type: "area",
        interpolation: "monotone",
        stacking: "unstacked",
        opacity: 0.3,
        data: [
          ...battery.map(({ x, y }) => ({
            x,
            yStart: 0,
            yEnd: y,
            series: strings.battery,
          })),
          ...(telemetry
            ? total.map(({ x, y }, index) => ({
                x,
                yStart: Math.min(battery[index].y, y),
                yEnd: y,
                series: strings.system,
              }))
            : []),
        ],
      },
      {
        type: "line",
        interpolation: "monotone",
        lineStyle: { width: 2, cap: "round" },
        data: [
          ...(telemetry
            ? total.map((point) => ({ ...point, series: strings.system }))
            : []),
          ...battery.map((point) => ({ ...point, series: strings.battery })),
        ],
      },
    ];
    if (live) {
      marks.push({
        type: "point",
        foregroundStyle: telemetry ? systemColor : batteryColor,
        symbolSize: 80,
        data: [total.at(-1)!],
      });
    }
    return { marks, domain };
  }, [samples, telemetry, live]);
  return (
    <VStack alignment="leading" spacing={10}>
      <TimeChart
        marks={marks}
        samples={samples}
        metric={metrics.power}
        domain={domain}
        height={height}
        seriesColors={{
          [strings.battery]: batteryColor,
          [strings.system]: systemColor,
        }}
        {...selection}
      />
      {telemetry && (
        <HStack spacing={16}>
          <Part
            label={strings.battery}
            color={batteryColor}
            value={shown && batteryOf(shown)}
          />
          <Part
            label={strings.system}
            color={systemColor}
            value={shown && systemOf(shown)}
          />
        </HStack>
      )}
    </VStack>
  );
}

function MetricChart({
  samples,
  metric,
  ...selection
}: Selection & { samples: readonly Sample[]; metric: Metric }) {
  const { marks, domain } = useMemo(() => {
    const points = pointsOf(samples, metric.value);
    const domain = metric.domain(points.map(({ y }) => y));
    const marks: ChartMark[] = [
      {
        type: "area",
        interpolation: "monotone",
        foregroundStyle: metric.color,
        opacity: 0.12,
        data: points.map(({ x, y }) => ({ x, yStart: domain[0], yEnd: y })),
      },
      {
        type: "line",
        interpolation: "monotone",
        lineStyle: { width: 2, cap: "round" },
        foregroundStyle: metric.color,
        data: points,
      },
    ];
    return { marks, domain };
  }, [samples, metric]);
  return (
    <TimeChart
      marks={marks}
      samples={samples}
      metric={metric}
      domain={domain}
      {...selection}
    />
  );
}

const minuteTicks = (end: number) => {
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 240].find(
    (step) => end / step <= 4.5,
  )!;
  return Array.from({ length: Math.ceil(end / step) }, (_, index) => ({
    value: index * step,
    label:
      index === 0
        ? plain(0)
        : strings.minutes.replace("{count}", plain(index * step)),
  })).filter(({ value }) => value < end * 0.88);
};

function TimeChart({
  marks,
  samples,
  metric,
  domain: [low, high],
  height = 180,
  seriesColors,
  selected,
  onSelectionChange,
}: Selection & {
  marks: readonly ChartMark[];
  samples: readonly Sample[];
  metric: Metric;
  domain: readonly [number, number];
  height?: number;
  seriesColors?: Readonly<Record<string, ColorValue>>;
}) {
  const end = Math.max(minutesOf(samples, samples.at(-1)!), shortestSpan);
  return (
    <Chart
      marks={
        selected === undefined
          ? marks
          : [
              ...marks,
              {
                type: "rule",
                data: [{ x: minutesOf(samples, selected) }],
                foregroundStyle: PlatformColor("secondaryLabel"),
                lineStyle: { width: 1 },
              },
            ]
      }
      seriesColors={seriesColors}
      legend="hidden"
      xScale={{ domain: [0, end] }}
      xAxis={{ values: minuteTicks(end), gridLines: false, ticks: false }}
      yScale={{ domain: [low, high] }}
      yAxis={{
        values: [low, (low + high) / 2, high].map((value) => ({
          value,
          label:
            value === high
              ? quantity(metric.axis(value), metric.unit)
              : metric.axis(value),
        })),
        ticks: false,
      }}
      onXSelectionChange={
        onSelectionChange &&
        ((value) =>
          onSelectionChange(
            typeof value === "number"
              ? samples[0].time + value * minuteMs
              : undefined,
          ))
      }
      modifiers={[frame({ height })]}
    />
  );
}

function Statistics({
  record,
  samples,
  byTime,
}: {
  record: ChargeRecord;
  samples: readonly Sample[];
  byTime: boolean;
}) {
  const last = samples.at(-1)!;
  const keys = metricsOf(last).filter((key) => key !== "level");
  const cells = (value: (metric: Metric) => number) =>
    keys.map((key) => metrics[key].format(value(metrics[key])));
  const row = (sample: Sample, first: string, second: string) => [
    first,
    second,
    ...cells(({ value }) => value(sample)),
  ];
  const rows = byTime
    ? milestoneMinutes
        .filter((minutes) => minutes * minuteMs < duration(samples))
        .map((minutes) => {
          const time = minutes * minuteMs;
          const sample = nearest(samples, samples[0].time + time);
          return row(sample, clock(time), percent(sample.level));
        })
    : milestoneLevels
        .filter((level) => level > record.startLevel && level <= last.level)
        .map((level) => {
          const sample = samples[reaching(samples, level)];
          return row(sample, percent(level), clock(elapsed(samples, sample)));
        });
  if (record.full || byTime || !milestoneLevels.includes(last.level)) {
    const level = record.full ? strings.full : percent(last.level);
    const time = clock(duration(samples));
    rows.push(byTime ? row(last, time, level) : row(last, level, time));
  }
  const level = { title: strings.columns.level };
  const time = { title: strings.columns.time };
  return (
    <Table
      columns={[
        ...(byTime ? [time, level] : [level, time]),
        ...keys.map((key) => metrics[key]),
      ]}
      rows={rows}
      summary={[
        [
          strings.average,
          "",
          ...cells(({ value }) => mean(samples.map(value))),
        ],
        [
          strings.highest,
          "",
          ...cells((metric) => metric.value(highest(samples, metric))),
        ],
      ]}
    />
  );
}

function Table({
  columns,
  rows,
  summary = [],
}: {
  columns: readonly {
    readonly title?: string | ReactElement;
    readonly unit?: string;
  }[];
  rows: readonly (readonly (string | ReactElement)[])[];
  summary?: readonly (readonly string[])[];
}) {
  const cell = (index: number) =>
    frame({
      maxWidth: Infinity,
      alignment: index === 0 ? "leading" : "trailing",
    });
  const fitting = [lineLimit(1), minimumScaleFactor(0.6)];
  return (
    <Grid
      horizontalSpacing={6}
      verticalSpacing={8}
      modifiers={[padding({ vertical: 4 })]}
    >
      <Grid.Row>
        {columns.map(({ title = "", unit }, index) => (
          <VStack
            key={index}
            alignment={index === 0 ? "leading" : "trailing"}
            modifiers={[cell(index)]}
          >
            {typeof title === "string" ? (
              <Text
                modifiers={[
                  font({ textStyle: "caption", weight: "semibold" }),
                  secondary,
                  ...fitting,
                ]}
              >
                {title}
              </Text>
            ) : (
              title
            )}
            {columns.some(({ unit }) => unit !== undefined) && (
              <Text modifiers={[font({ textStyle: "caption2" }), secondary]}>
                {unit ?? " "}
              </Text>
            )}
          </VStack>
        ))}
      </Grid.Row>
      {[...rows, ...summary].map((cells, row) => (
        <Fragment key={row}>
          <Divider modifiers={[gridCellUnsizedAxes("horizontal")]} />
          <Grid.Row>
            {cells.map((content, index) => (
              <HStack key={index} modifiers={[cell(index)]}>
                {typeof content === "string" ? (
                  <Text
                    modifiers={[
                      font({
                        textStyle: "footnote",
                        weight: row < rows.length ? "regular" : "semibold",
                      }),
                      monospacedDigit(),
                      ...fitting,
                    ]}
                  >
                    {content}
                  </Text>
                ) : (
                  content
                )}
              </HStack>
            ))}
          </Grid.Row>
        </Fragment>
      ))}
    </Grid>
  );
}

interface SampleRow {
  readonly sample: Sample;
  readonly charged: number;
}

function SamplesPage({ record }: { record: ChargeRecord }) {
  const samples = useSamples(record);
  const { rows, columns } = useMemo(() => {
    const charged = energies(samples, batteryOf);
    const column = (
      title: string,
      unit: string | undefined,
      cell: (row: SampleRow) => string,
      prototype?: string,
    ): DataGridColumn<SampleRow> => ({
      header: quantity(title, unit),
      alignment: "trailing",
      monospacedDigit: true,
      font: { textStyle: "subheadline" },
      cell,
      prototype,
    });
    const measured = (key: MetricKey) => {
      const { title, unit, value, format }: Metric = metrics[key];
      return column(
        title,
        unit,
        ({ sample }) => format(value(sample)),
        format(value(highest(samples, metrics[key]))),
      );
    };
    const [power, level, ...others] = metricsOf(samples[0]);
    const parts = [
      column(strings.battery, "W", ({ sample }) => hundredths(sample.battery)),
      column(strings.system, "W", ({ sample }) => hundredths(systemOf(sample))),
    ];
    return {
      rows: samples.map((sample, index) => ({
        sample,
        charged: charged[index],
      })),
      columns: [
        {
          ...column(
            strings.columns.time,
            undefined,
            ({ sample }) => clock(elapsed(samples, sample)),
            clock(duration(samples)),
          ),
          alignment: "leading" as const,
        },
        measured(level),
        measured(power),
        ...others.map(measured),
        ...(samples[0].input === null ? [] : parts),
        column(
          strings.charged,
          "Wh",
          ({ charged }) => hundredths(charged),
          hundredths(charged.at(-1)!),
        ),
      ],
    };
  }, [samples]);
  return (
    <DataGrid
      data={rows}
      columns={columns}
      keyExtractor={({ sample }) => String(sample.time)}
      frozenColumns={1}
      rowHeight={36}
      headerHeight={36}
      headerFont={{ textStyle: "subheadline", weight: "semibold" }}
      headerColor={PlatformColor("secondaryLabel")}
      rowColors={stripes}
      modifiers={[
        navigationTitle(strings.allData),
        navigationBarTitleDisplayMode("inline"),
      ]}
    />
  );
}

const overlap = (first: ChargeRecord, second: ChargeRecord) =>
  [
    Math.max(first.startLevel, second.startLevel),
    Math.min(first.endLevel, second.endLevel),
  ] as const;

const isComparable = (record: ChargeRecord, other: ChargeRecord) => {
  const [low, high] = overlap(record, other);
  return record.id !== other.id && low < high;
};

function ComparisonPage({ records }: { records: [ChargeRecord, ChargeRecord] }) {
  const [first, second] = records;
  const recorded = [useSamples(first), useSamples(second)];
  const [key, setKey] = useState<MetricKey>("level");
  const metric: Metric = metrics[key];
  const [low, high] = overlap(first, second);
  const full = first.full && second.full;
  const compared = recorded.map((samples) =>
    samples.slice(
      reaching(samples, low),
      full ? undefined : reaching(samples, high) + 1,
    ),
  );
  const lines = compared.map((samples, index) =>
    pointsOf(samples, metric.value).map((point) => ({
      ...point,
      series: String(index),
    })),
  );
  const longer =
    duration(compared[0]) > duration(compared[1]) ? compared[0] : compared[1];
  const row = (
    title: string,
    value: (samples: readonly Sample[]) => string,
  ) => [title, ...compared.map(value)];
  const peak = (metric: Metric) => (samples: readonly Sample[]) =>
    quantity(
      metric.format(metric.value(highest(samples, metric))),
      metric.unit,
    );
  return (
    <Form
      modifiers={[
        navigationTitle(strings.compare),
        navigationBarTitleDisplayMode("inline"),
      ]}
    >
      <Section>
        <VStack spacing={16} modifiers={[padding({ vertical: 6 })]}>
          <MetricPicker
            keys={["level", "power", "temperature"]}
            selection={key}
            onSelectionChange={setKey}
          />
          <TimeChart
            marks={[
              {
                type: "line",
                interpolation: "monotone",
                lineStyle: { width: 2, cap: "round" },
                data: lines.flat(),
              },
            ]}
            samples={longer}
            metric={metric}
            domain={metric.domain(lines.flat().map(({ y }) => y))}
            seriesColors={{ 0: comparisonColors[0], 1: comparisonColors[1] }}
          />
        </VStack>
      </Section>
      <Section title={levels(low, high)}>
        <Table
          columns={[
            {},
            ...records.map((record, index) => ({
              title: (
                <VStack key={record.id} alignment="trailing" spacing={2}>
                  <HStack spacing={6}>
                    <Dot color={comparisonColors[index]} />
                    <Text
                      modifiers={[
                        font({ textStyle: "footnote", weight: "semibold" }),
                        lineLimit(1),
                      ]}
                    >
                      {recordName(record)}
                    </Text>
                  </HStack>
                  <StartTime time={record.start} />
                </VStack>
              ),
            })),
          ]}
          rows={[
            ...[
              ...comparedLevels.filter((level) => level > low && level < high),
              high,
            ].map((level) =>
              row(strings.reached.replace("{level}", percent(level)), (samples) =>
                clock(elapsed(samples, samples[reaching(samples, level)])),
              ),
            ),
            ...(full
              ? [row(strings.full, (samples) => clock(duration(samples)))]
              : []),
            row(strings.peakPower, peak(metrics.power)),
            row(strings.averagePower, (samples) =>
              quantity(hundredths(mean(samples.map(drawn))), "W"),
            ),
            ...(compared.every(([{ input }]) => input !== null)
              ? [
                  row(strings.input, (samples) =>
                    quantity(hundredths(energy(samples, inputOf)), "Wh"),
                  ),
                ]
              : []),
            row(strings.charged, (samples) =>
              quantity(hundredths(energy(samples, batteryOf)), "Wh"),
            ),
            row(strings.peakTemperature, peak(metrics.temperature)),
          ]}
        />
      </Section>
    </Form>
  );
}

type TextStyle = NonNullable<Parameters<typeof font>[0]["textStyle"]>;

function Figure({
  value,
  unit,
  style,
  size,
  unitStyle,
}: {
  value: string;
  unit?: string;
  style?: TextStyle;
  size?: number;
  unitStyle?: TextStyle;
}) {
  return (
    <HStack alignment="firstTextBaseline" spacing={3}>
      <Text
        modifiers={[
          font({ textStyle: style, size, weight: "bold", design: "rounded" }),
          monospacedDigit(),
          contentTransition("numericText"),
          lineLimit(1),
          minimumScaleFactor(0.6),
          accessibilityLabel(quantity(value, unit)),
        ]}
      >
        {value}
      </Text>
      {unit !== undefined && (
        <Text
          modifiers={[
            accessibilityHidden(),
            font({
              textStyle: unitStyle,
              weight: "semibold",
              design: "rounded",
            }),
          ]}
        >
          {unit}
        </Text>
      )}
    </HStack>
  );
}

function Reading({
  title,
  value,
  unit,
}: {
  title: string;
  value: string;
  unit?: string;
}) {
  return (
    <VStack
      alignment="leading"
      spacing={2}
      modifiers={[frame({ maxWidth: Infinity, alignment: "leading" })]}
    >
      <Text modifiers={[...footnote, lineLimit(1)]}>{title}</Text>
      <Figure value={value} unit={unit} style="title2" unitStyle="footnote" />
    </VStack>
  );
}

function Dot({ color }: { color: ColorValue }) {
  return (
    <Circle
      modifiers={[foregroundStyle(color), frame({ width: 8, height: 8 })]}
    />
  );
}

function Part({
  label,
  color,
  value,
}: {
  label: string;
  color: ColorValue;
  value?: number;
}) {
  return (
    <HStack spacing={6}>
      <Dot color={color} />
      <Text modifiers={footnote}>{label}</Text>
      {value !== undefined && (
        <Text
          modifiers={[font({ textStyle: "footnote" }), monospacedDigit()]}
        >
          {`${hundredths(value)} W`}
        </Text>
      )}
    </HStack>
  );
}

function Level({ level, charging }: { level: number; charging: boolean }) {
  return (
    <HStack spacing={4} modifiers={[secondary]}>
      <Image
        systemName={
          charging
            ? "battery.100.bolt"
            : (`battery.${Math.round(level * 4) * 25}` as "battery.100")
        }
      />
      <Text modifiers={[monospacedDigit()]}>{percent(level)}</Text>
    </HStack>
  );
}

function dayTitle(time: number) {
  const day = new Date(time).setHours(0, 0, 0, 0);
  const today = new Date();
  if (day === today.setHours(0, 0, 0, 0)) return strings.today;
  const yesterday = new Date(today);
  if (day === yesterday.setDate(today.getDate() - 1)) return strings.yesterday;
  const date = new Date(day);
  return date.toLocaleDateString(undefined, {
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
  });
}

// Intl ignores the 24-Hour Time setting, which a native date follows.
function StartTime({ time }: { time: number }) {
  return (
    <HStack spacing={4}>
      <Text modifiers={[...caption, lineLimit(1)]}>{dayTitle(time)}</Text>
      <Text date={new Date(time)} dateStyle="time" modifiers={caption} />
    </HStack>
  );
}
