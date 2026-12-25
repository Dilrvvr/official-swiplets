import {
  Button,
  Form,
  Host,
  LabeledContent,
  NavigationDestination,
  NavigationLink,
  NavigationStack,
  ProgressView,
  Section,
  Text,
  Toolbar,
  ToolbarItem,
} from "@expo/ui/swift-ui";
import {
  font,
  navigationBarTitleDisplayMode,
  navigationTitle,
  textSelection,
} from "@expo/ui/swift-ui/modifiers";
import { actions, exit } from "@swipt/api/swiplet";
import { useEffect, useState } from "react";

import type extension from "./extension";
import type { Part, PartKind, Side } from "./parts";
import { strings } from "./strings";

const { parts: identify } = actions<typeof extension>();

const suppliers: Record<string, string | undefined> = strings.suppliers;

const sections: { title: string; kinds: readonly PartKind[] }[] = [
  { title: strings.display, kinds: ["panel", "coverGlass"] },
  {
    title: strings.cameras,
    kinds: [
      "mainCamera",
      "ultraWideCamera",
      "telephotoCamera",
      "frontCamera",
      "infraredCamera",
      "dotProjector",
    ],
  },
  {
    title: strings.internals,
    kinds: [
      "battery",
      "storage",
      "memory",
      "wifiModule",
      "modem",
      "receiver",
      "hapticEngine",
      "motionSensor",
      "magnetometer",
      "barometer",
    ],
  },
];

const sides: Record<Side, Partial<Record<PartKind, string>>> = {
  outer: strings.outer,
  inner: strings.inner,
};

const rowsOf = (parts: readonly Part[], kinds: readonly PartKind[]) =>
  kinds.flatMap((kind) =>
    parts
      .filter((part) => part.kind === kind)
      .map((part) => ({
        part,
        name: (part.side && sides[part.side][kind]) ?? strings[kind],
      })),
  );

export default function App() {
  const [parts, setParts] = useState<Part[]>();
  const [path, setPath] = useState<string[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    identify(undefined, { signal: controller.signal })
      .then(setParts)
      .catch((error: Error) => {
        if (!controller.signal.aborted) {
          reportError(error);
        }
      });
    return () => controller.abort();
  }, []);
  const listed = sections.map(({ title, kinds }) => ({
    title,
    rows: rowsOf(parts ?? [], kinds),
  }));
  return (
    <Host style={{ flex: 1 }}>
      <NavigationStack path={path} onPathChange={setPath}>
        <Toolbar
          modifiers={[
            navigationTitle(strings.title),
            navigationBarTitleDisplayMode("inline"),
          ]}
        >
          {parts === undefined ? (
            <ProgressView />
          ) : (
            <Form>
              {listed
                .filter(({ rows }) => rows.length > 0)
                .map(({ title, rows }) => (
                  <Section key={title} title={title}>
                    {rows.map(({ part, name }) =>
                      part.serialNumber === undefined ? (
                        <Supplier key={name} label={name} part={part} />
                      ) : (
                        <NavigationLink key={name} value={name}>
                          <Supplier label={name} part={part} />
                        </NavigationLink>
                      ),
                    )}
                  </Section>
                ))}
            </Form>
          )}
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
        {listed
          .flatMap(({ rows }) => rows)
          .map(({ part, name }) => (
            <NavigationDestination key={name} value={name}>
              <Form
                modifiers={[
                  navigationTitle(name),
                  navigationBarTitleDisplayMode("inline"),
                ]}
              >
                <Supplier label={strings.supplier} part={part} />
                <LabeledContent label={strings.serialNumber}>
                  <Text
                    modifiers={[
                      font({ textStyle: "body", design: "monospaced" }),
                      textSelection(true),
                    ]}
                  >
                    {part.serialNumber ?? ""}
                  </Text>
                </LabeledContent>
              </Form>
            </NavigationDestination>
          ))}
      </NavigationStack>
    </Host>
  );
}

function Supplier({ label, part }: { label: string; part: Part }) {
  return (
    <LabeledContent label={label}>
      <Text>{suppliers[part.supplier] ?? part.supplier}</Text>
    </LabeledContent>
  );
}
