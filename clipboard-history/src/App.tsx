import {
  Alert,
  BottomSheet,
  Button,
  ContentUnavailableView,
  ContextMenu,
  Form,
  Group,
  HStack,
  Host,
  Image,
  LabeledContent,
  Link,
  List,
  NavigationDestination,
  NavigationLink,
  NavigationStack,
  RNHostView,
  ScrollView,
  Section,
  Spacer,
  SwipeActions,
  Text,
  TextField,
  Toggle,
  Toolbar,
  ToolbarItem,
  VStack,
  ZStack,
  useNativeState,
} from "@expo/ui/swift-ui";
import {
  alignmentGuide,
  aspectRatio,
  clipShape,
  disabled,
  font,
  foregroundStyle,
  frame,
  ignoreSafeArea,
  keyboardType,
  lineLimit,
  listRowBackground,
  listStyle,
  monospacedDigit,
  multilineTextAlignment,
  navigationBarTitleDisplayMode,
  navigationTitle,
  padding,
  presentationDetents,
  presentationDragIndicator,
  resizable,
  searchable,
  textSelection,
  tint,
  type ViewModifier,
} from "@expo/ui/swift-ui/modifiers";
import { Markdown } from "@swipt/api/swift-ui";
import { actions, exit, useService } from "@swipt/api/swiplet";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PlatformColor, TextInput } from "react-native";

import type extension from "./extension";
import type { SourceApp } from "./extension";
import { isMarkdown } from "./markdown";
import {
  clearClips,
  clipDirectory,
  clipText,
  deleteClip,
  excerptLength,
  latestClips,
  setSource,
  sourceSettings,
  type Clip,
  type Source,
  type SourceSettings,
} from "./storage";
import { strings } from "./strings";

const { copyClip, sourceApps } = actions<typeof extension>();

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const caption = [
  font({ textStyle: "caption" }),
  secondary,
  monospacedDigit(),
  lineLimit(1),
];

const iconSize = 28;
const thumbnailHeight = 80;
const maximumThumbnails = 4;
const megabyte = 1_000_000;
const copiedMs = 1_200;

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

function groupByDay(clips: Clip[]) {
  const days: { day: number; clips: Clip[] }[] = [];
  for (const clip of clips) {
    const day = startOfDay(clip.time);
    const last = days.at(-1);
    if (last?.day === day) {
      last.clips.push(clip);
    } else {
      days.push({ day, clips: [clip] });
    }
  }
  return days;
}

function formatSize(size: number) {
  const units = ["B", "KB", "MB"];
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit++;
  }
  return `${size.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${units[unit]}`;
}

function linkOf(text: string) {
  const link = text.trim();
  return /^https?:\/\/\S+$/i.test(link) && URL.canParse(link) ? link : null;
}

export default function App() {
  const service = useService<typeof extension>();
  const query = useNativeState("");
  const [search, setSearch] = useState("");
  const [apps, setApps] = useState(new Map<string, SourceApp>());
  const [collapsed, setCollapsed] = useState(new Set<number>());
  const [copied, setCopied] = useState<{ id: number }>();
  const [opened, setOpened] = useState<Clip>();
  const [presented, setPresented] = useState(false);

  const needle = search.trim();
  const filter = useMemo(
    () => ({
      text: needle,
      apps: [...apps.values()]
        .filter(({ name }) =>
          name.toLocaleLowerCase().includes(needle.toLocaleLowerCase()),
        )
        .map(({ bundleId }) => bundleId),
    }),
    [needle, apps],
  );
  const { data: clips, updatedAt } = useLiveQuery(latestClips(filter), [
    filter,
  ]);

  const appIds = [...new Set(clips.map(({ app }) => app))].sort().join("\n");
  useEffect(() => {
    if (appIds.split("\n").every((id) => id === "" || apps.has(id))) return;
    sourceApps().then(
      (list) => setApps(new Map(list.map((app) => [app.bundleId, app]))),
      reportError,
    );
  }, [appIds]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(undefined), copiedMs);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = (id: number) =>
    copyClip(id).then(() => setCopied({ id }), reportError);

  const renderClip = useCallback(
    ({ item }: { item: Clip }) => (
      <ClipRow
        clip={item}
        app={item.app === null ? undefined : apps.get(item.app)}
        copied={item.id === copied?.id}
        onOpen={() => {
          setOpened({ ...item, text: clipText(item.id)! });
          setPresented(true);
        }}
        onCopy={() => copy(item.id)}
      />
    ),
    [apps, copied],
  );
  const expansion = (day: number) => ({
    isExpanded: needle !== "" || !collapsed.has(day),
    onIsExpandedChange: (expanded: boolean) =>
      setCollapsed((current) => {
        const next = new Set(current);
        if (expanded) {
          next.delete(day);
        } else {
          next.add(day);
        }
        return next;
      }),
  });

  return (
    <Host style={{ flex: 1 }}>
      <ZStack>
        <NavigationStack>
          <Toolbar
            modifiers={[
              navigationTitle(strings.title),
              searchable(query, { onChange: setSearch }),
            ]}
          >
            <List modifiers={[listStyle("sidebar")]}>
              {needle === "" && (
                <>
                  <Toggle
                    label={strings.enabled}
                    isOn={service.enabled}
                    onIsOnChange={(enabled) => service.setEnabled(enabled)}
                  />
                  <NavigationLink value="configuration">
                    <Text>{strings.configuration}</Text>
                  </NavigationLink>
                </>
              )}
              {groupByDay(clips).map(({ day, clips: entries }) => (
                <Section key={day} title={dayTitle(day)} {...expansion(day)}>
                  <List.ForEach data={entries} keyExtractor={clipKey}>
                    {renderClip}
                  </List.ForEach>
                </Section>
              ))}
              {updatedAt && clips.length === 0 && (
                <Section>
                  <ContentUnavailableView
                    title={
                      needle === "" ? strings.noHistory : strings.noResults
                    }
                    systemImage={
                      needle === "" ? "clipboard" : "magnifyingglass"
                    }
                    modifiers={[
                      frame({ maxWidth: Infinity }),
                      listRowBackground("clear"),
                    ]}
                  />
                </Section>
              )}
            </List>
            <Toolbar.Content>
              <ToolbarItem placement="topBarLeading">
                <Button
                  label={strings.back}
                  systemImage="chevron.left"
                  onPress={exit}
                />
              </ToolbarItem>
              <ToolbarItem placement="topBarTrailing">
                <ClearButton empty={needle === "" && clips.length === 0} />
              </ToolbarItem>
            </Toolbar.Content>
          </Toolbar>
          <NavigationDestination value="configuration">
            <Configuration />
          </NavigationDestination>
        </NavigationStack>
        <BottomSheet isPresented={presented} onIsPresentedChange={setPresented}>
          <Group
            modifiers={[
              presentationDetents(["medium"]),
              presentationDragIndicator("visible"),
            ]}
          >
            <NavigationStack>
              <Toolbar modifiers={[navigationBarTitleDisplayMode("inline")]}>
                {opened && <ClipDetail clip={opened} />}
                <Toolbar.Content>
                  <ToolbarItem placement="topBarTrailing">
                    <Button
                      label={strings.copy}
                      systemImage="doc.on.doc"
                      onPress={() => {
                        if (opened) copy(opened.id);
                        setPresented(false);
                      }}
                    />
                  </ToolbarItem>
                </Toolbar.Content>
              </Toolbar>
            </NavigationStack>
          </Group>
        </BottomSheet>
      </ZStack>
    </Host>
  );
}

function Configuration() {
  const { data: sources } = useLiveQuery(sourceSettings());
  const [opened, setOpened] = useState<Source>("local");
  const [presented, setPresented] = useState(false);
  return (
    <ZStack>
      <Toolbar
        modifiers={[
          navigationTitle(strings.configuration),
          navigationBarTitleDisplayMode("inline"),
        ]}
      >
        <Form>
          <Section title={strings.save}>
            {sources.map(({ source }) => (
              <Button
                key={source}
                onPress={() => {
                  setOpened(source);
                  setPresented(true);
                }}
                modifiers={[tint(PlatformColor("label"))]}
              >
                <HStack>
                  <Text>{strings[source]}</Text>
                  <Spacer />
                  <Image
                    systemName="chevron.right"
                    size={13}
                    modifiers={[secondary]}
                  />
                </HStack>
              </Button>
            ))}
          </Section>
        </Form>
      </Toolbar>
      <BottomSheet isPresented={presented} onIsPresentedChange={setPresented}>
        <Group modifiers={[presentationDragIndicator("visible")]}>
          {sources
            .filter((settings) => settings.source === opened)
            .map((settings) => (
              <SourceForm key={settings.source} settings={settings} />
            ))}
        </Group>
      </BottomSheet>
    </ZStack>
  );
}

function SourceForm({ settings }: { settings: SourceSettings }) {
  const { source } = settings;
  const toggle = (kind: "text" | "richText" | "link" | "image" | "file") => (
    <Toggle
      label={strings[kind]}
      isOn={settings[kind]}
      onIsOnChange={(enabled) => setSource(source, { [kind]: enabled })}
    />
  );
  return (
    <NavigationStack>
      <Toolbar
        modifiers={[
          navigationTitle(strings[source]),
          navigationBarTitleDisplayMode("inline"),
        ]}
      >
        <Form>
          <Section
            footer={
              source === "remote" ? <Text>{strings.alert}</Text> : undefined
            }
          >
            {toggle("text")}
            {toggle("richText")}
            {toggle("link")}
            {toggle("image")}
            {toggle("file")}
          </Section>
          {(settings.image || settings.file) && (
            <Section title={strings.maximumSize}>
              {settings.image && (
                <MaximumSize
                  label={strings.image}
                  size={settings.maximumImageSize}
                  onChange={(maximumImageSize) =>
                    setSource(source, { maximumImageSize })
                  }
                />
              )}
              {settings.file && (
                <MaximumSize
                  label={strings.file}
                  size={settings.maximumFileSize}
                  onChange={(maximumFileSize) =>
                    setSource(source, { maximumFileSize })
                  }
                />
              )}
            </Section>
          )}
        </Form>
      </Toolbar>
    </NavigationStack>
  );
}

function MaximumSize({
  label,
  size,
  onChange,
}: {
  label: string;
  size: number | null;
  onChange: (size: number | null) => void;
}) {
  const text = useNativeState(size === null ? "" : String(size / megabyte));
  return (
    <LabeledContent label={label}>
      <HStack spacing={4}>
        <TextField
          text={text}
          placeholder={strings.unlimited}
          onTextChange={(value) =>
            onChange(value === "" ? null : Number(value) * megabyte)
          }
          modifiers={[
            keyboardType("ascii-capable-number-pad"),
            multilineTextAlignment("trailing"),
          ]}
        />
        {size !== null && <Text>MB</Text>}
      </HStack>
    </LabeledContent>
  );
}

const clipKey = ({ id }: Clip) => String(id);

const range = (length: number) => Array.from({ length }, (_, index) => index);

function ClipImage({
  directory,
  name,
  modifiers = [],
}: {
  directory: string;
  name: string;
  modifiers?: ViewModifier[];
}) {
  return (
    <Image
      uiImage={clipDirectory(directory).file(name).uri}
      modifiers={[
        resizable(),
        aspectRatio({ contentMode: "fit" }),
        clipShape("roundedRectangle", 6.5),
        ...modifiers,
      ]}
    />
  );
}

function ClipDetail({
  clip: { text, directory, images, size },
}: {
  clip: Clip;
}) {
  if (directory !== null && images > 0) {
    return (
      <ScrollView>
        <VStack
          spacing={12}
          modifiers={[
            padding({ horizontal: 20, bottom: 12 }),
            frame({ maxWidth: Infinity }),
          ]}
        >
          {range(images).map((index) => (
            <ClipImage
              key={index}
              directory={directory}
              name={`preview-${index}`}
            />
          ))}
          {text !== "" && <Text modifiers={[textSelection(true)]}>{text}</Text>}
          {size !== null && <Text modifiers={caption}>{formatSize(size)}</Text>}
        </VStack>
      </ScrollView>
    );
  }
  if (size !== null) {
    return (
      <ContentUnavailableView
        title={text}
        systemImage="doc"
        description={formatSize(size)}
      />
    );
  }
  return isMarkdown(text) ? (
    <ScrollView>
      <Markdown modifiers={[padding({ horizontal: 20, bottom: 12 })]}>
        {text}
      </Markdown>
    </ScrollView>
  ) : (
    <Group modifiers={[ignoreSafeArea({ edges: "bottom" })]}>
      <RNHostView>
        <SelectableText text={text} />
      </RNHostView>
    </Group>
  );
}

function SelectableText({ text }: { text: string }) {
  const [laidOut, setLaidOut] = useState(false);
  return (
    <TextInput
      multiline
      editable={false}
      dataDetectorTypes="link"
      value={laidOut ? text : ""}
      onLayout={() => setLaidOut(true)}
      style={{
        flex: 1,
        paddingHorizontal: 20,
        paddingTop: 0,
        paddingBottom: 12,
        fontSize: 17,
        color: PlatformColor("label"),
      }}
    />
  );
}

function ClipRow({
  clip: { id, text, time, directory, images, size },
  app,
  copied,
  onOpen,
  onCopy,
}: {
  clip: Clip;
  app?: SourceApp;
  copied: boolean;
  onOpen: () => void;
  onCopy: () => void;
}) {
  const link = linkOf(
    text.length < excerptLength ? text : (clipText(id) ?? text),
  );
  const remove = (
    <Button
      label={strings.delete}
      systemImage="trash"
      role="destructive"
      onPress={() => deleteClip(id).catch(reportError)}
    />
  );
  return (
    <SwipeActions>
      <ContextMenu>
        <ContextMenu.Trigger>
          <Button onPress={onOpen} modifiers={[tint(PlatformColor("label"))]}>
            <HStack
              spacing={12}
              modifiers={[
                alignmentGuide(
                  "listRowSeparatorLeading",
                  app ? iconSize + 12 : 0,
                ),
              ]}
            >
              {app && (
                <Image
                  uiImage={app.icon}
                  modifiers={[
                    resizable(),
                    frame({ width: iconSize, height: iconSize }),
                    clipShape("roundedRectangle", 6.5),
                  ]}
                />
              )}
              <VStack alignment="leading" spacing={4}>
                {directory !== null && images > 0 && (
                  <HStack spacing={4}>
                    {range(Math.min(images, maximumThumbnails)).map((index) => (
                      <ClipImage
                        key={index}
                        directory={directory}
                        name={`thumbnail-${index}`}
                        modifiers={[frame({ maxHeight: thumbnailHeight })]}
                      />
                    ))}
                  </HStack>
                )}
                {text !== "" && (
                  <Text modifiers={[lineLimit(2)]}>
                    {text.trim().replace(/\s+/g, " ")}
                  </Text>
                )}
                {size !== null && (
                  <Text modifiers={caption}>{formatSize(size)}</Text>
                )}
              </VStack>
              <Spacer />
              {copied ? (
                <Image systemName="checkmark" size={14} />
              ) : (
                <Text
                  date={new Date(time)}
                  dateStyle="time"
                  modifiers={caption}
                />
              )}
            </HStack>
          </Button>
        </ContextMenu.Trigger>
        <ContextMenu.Items>
          <Button
            label={strings.copy}
            systemImage="doc.on.doc"
            onPress={onCopy}
          />
          {link !== null && (
            <Link destination={link}>
              <Text>{strings.openLink}</Text>
              <Image systemName="safari" />
            </Link>
          )}
          {remove}
        </ContextMenu.Items>
      </ContextMenu>
      <SwipeActions.Actions>{remove}</SwipeActions.Actions>
    </SwipeActions>
  );
}

function ClearButton({ empty }: { empty: boolean }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <Alert
      title={strings.clearConfirmation}
      isPresented={confirming}
      onIsPresentedChange={setConfirming}
    >
      <Alert.Trigger>
        <Button
          label={strings.clear}
          systemImage="trash"
          onPress={() => setConfirming(true)}
          modifiers={[disabled(empty)]}
        />
      </Alert.Trigger>
      <Alert.Actions>
        <Button
          label={strings.clear}
          role="destructive"
          onPress={() => clearClips().catch(reportError)}
        />
        <Button label={strings.cancel} role="cancel" />
      </Alert.Actions>
    </Alert>
  );
}
