import {
  ioRegistry,
  type IORegistryMatching,
  type IORegistryProperties,
} from "@swipt/api/ios/device";

import { namedSupplier, serialSupplier } from "./suppliers";

export type PartKind =
  | "panel"
  | "coverGlass"
  | "mainCamera"
  | "ultraWideCamera"
  | "telephotoCamera"
  | "frontCamera"
  | "infraredCamera"
  | "dotProjector"
  | "battery"
  | "storage"
  | "memory"
  | "wifiModule"
  | "modem"
  | "receiver"
  | "hapticEngine"
  | "motionSensor"
  | "magnetometer"
  | "barometer";

export type Side = "outer" | "inner";

export type Part = {
  readonly kind: PartKind;
  readonly side?: Side;
  readonly supplier: string;
  readonly serialNumber?: string;
};

// The camera driver was AppleH10CamIn on A11, AppleH16CamIn on A17 Pro and M5,
// and AppleCamera on A20 (iOS 16.7.16 20H392, 17.3.1 21D61, 27.2.1 24B156 and
// 27.4 24D5036l).
const cameraDrivers = [
  "AppleCamera",
  ...Array.from({ length: 12 }, (_, index) => `AppleH${index + 8}CamIn`),
];

type SerialKeys = Partial<
  Record<PartKind, readonly [outer: string, inner?: string]>
>;

// Reno is the port that AVFoundation publishes as
// AVCaptureDeviceTypeBuiltInInnerUltraWideCamera (CMCapture and AVFCapture of
// 27.4 24D5036l).
const cameraSerials: SerialKeys = {
  mainCamera: ["BackCameraModuleSerialNumString"],
  ultraWideCamera: ["BackSuperWideCameraModuleSerialNumString"],
  telephotoCamera: ["BackTeleCameraModuleSerialNumString"],
  frontCamera: [
    "FrontCameraModuleSerialNumString",
    "FrontCameraRenoModuleSerialNumString",
  ],
  infraredCamera: ["FrontIRCameraModuleSerialNumString"],
  dotProjector: ["FrontIRStructuredLightProjectorSerialNumString"],
};

// The digitizer that is on while iPhone19,4 is unfolded, multi-touch2, belongs to
// the second serial numbers (its fdr-data-identifier on 27.4 24D5036l).
const productSerials: SerialKeys = {
  panel: ["raw-panel-serial-number", "raw-panel-serial-number-2"],
  coverGlass: ["coverglass-serial-number", "coverglass-serial-number-2"],
};

const textOf = (value: unknown): string | undefined => {
  const text =
    value instanceof Uint8Array
      ? String.fromCharCode(...value).split("\0", 1)[0]
      : value;
  return typeof text === "string" ? text.trim() || undefined : undefined;
};

const serialOf = (value: unknown) => {
  const serial = textOf(value)?.split("+", 1)[0].slice(0, 18);
  return serial && !/^(X+|0+)$/.test(serial) ? serial : undefined;
};

export const readParts = async (signal: AbortSignal): Promise<Part[]> => {
  const orNull = async <T,>(value: Promise<T>) => {
    try {
      return await value;
    } catch (error) {
      if (error instanceof Error && error.name === "NotSupportedError") {
        return null;
      }
      throw error;
    }
  };
  const read = async (matching: IORegistryMatching) =>
    (await orNull(ioRegistry.properties(matching).get({ signal }))) ?? {};
  const [
    product,
    platform,
    battery,
    storage,
    chosen,
    wireless,
    haptics,
    sensors,
    ...cameras
  ] = await Promise.all([
    read({ name: "product" }),
    read({ className: "IOPlatformExpertDevice" }),
    read({ className: "AppleSmartBattery" }),
    read({ className: "IONVMeController" }),
    read({ plane: "IODeviceTree", name: "chosen" }),
    read({ name: "centauri" }),
    read({ className: "AppleHapticsSupport" }),
    orNull(
      ioRegistry.entries({ className: "AppleSPUHIDDriver" }).get({ signal }),
    ).then((entries) =>
      Promise.all(
        (entries ?? []).flatMap(({ properties }) =>
          properties ? [orNull(properties.get({ signal }))] : [],
        ),
      ),
    ),
    ...cameraDrivers.map((className) => read({ className })),
  ]);
  const config = Object.fromEntries(
    (textOf(platform["model-config"]) ?? "")
      .split(";")
      .map((field) => field.split("=", 2)),
  );
  const controller = storage["Controller Characteristics"] as
    IORegistryProperties | undefined;

  const bySerial = (properties: IORegistryProperties, keys: SerialKeys) =>
    (Object.keys(keys) as PartKind[]).flatMap((kind) => {
      const [outer, inner] = keys[kind]!.map(
        (key) => key && serialOf(properties[key]),
      );
      const part = (serialNumber?: string, side?: Side): Part[] => {
        const supplier = serialNumber && serialSupplier(kind, serialNumber);
        return supplier ? [{ kind, side, supplier, serialNumber }] : [];
      };
      return inner
        ? [...part(outer, "outer"), ...part(inner, "inner")]
        : part(outer);
    });
  const byName = (kind: PartKind, value: unknown): Part[] => {
    const name = textOf(value);
    return name ? [{ kind, supplier: namedSupplier(kind, name) }] : [];
  };
  const sensor = (kind: PartKind, page: number, usage: number) =>
    byName(
      kind,
      sensors.find(
        (properties) =>
          properties?.PrimaryUsagePage === page &&
          properties.PrimaryUsage === usage,
      )?.manufacturer,
    );
  return [
    ...bySerial(product, productSerials),
    ...cameras.flatMap((camera) => bySerial(camera, cameraSerials)),
    ...bySerial(battery, { battery: ["Serial"] }),
    ...byName("storage", controller?.["vendor-name"]),
    ...byName("memory", chosen["dram-vendor"]),
    ...byName(
      "wifiModule",
      config.wifi_module_vendor ?? wireless.ModuleVendor,
    ),
    ...byName("modem", product["baseband-chipset"]),
    ...byName("receiver", config.receiver_1),
    ...bySerial(haptics, { hapticEngine: ["ModuleSerial"] }),
    ...sensor("motionSensor", 0xff00, 3),
    ...sensor("magnetometer", 0xff00, 10),
    ...sensor("barometer", 0x20, 0x31),
  ];
};
