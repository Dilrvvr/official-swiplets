import { ioRegistry } from "@swipt/api/ios/device";

// AppleSmartBattery updated its properties every 20 seconds (iOS 27.4
// 24D5036l).
const intervalMs = 5000;

// Voltages are in millivolts, currents in milliamperes, PowerTelemetryData is
// in milliwatts, and Temperature is in hundredths of a degree Celsius. Amperage
// covers one pack of an iPhone Duo, while BatteryPower covers both, and only its
// AppleSmartBatteryPack services have a Temperature (iOS 27.4 24D5036l). An
// iPhone X has no PowerTelemetryData (iOS 16.7.16 20H392). UsbHvcMenu lists what
// a USB PD charger offers, and UsbHvcHvcIndex is the Index of the entry in use
// (iOS 27.4 24D5036l).
interface SmartBattery {
  readonly UpdateTime: number;
  readonly CurrentCapacity: number;
  readonly MaxCapacity: number;
  readonly Temperature?: number;
  readonly IsCharging: boolean;
  readonly ExternalConnected: boolean;
  readonly Voltage: number;
  readonly Amperage: number;
  readonly AdapterDetails: {
    readonly Name?: string;
    readonly IsWireless?: boolean;
    readonly Watts?: number;
    readonly UsbHvcHvcIndex?: number;
    readonly UsbHvcMenu?: readonly {
      readonly Index: number;
      readonly MaxVoltage: number;
      readonly MaxCurrent: number;
    }[];
  };
  readonly PowerTelemetryData?: {
    readonly SystemPowerIn: number;
    readonly SystemVoltageIn: number;
    readonly SystemCurrentIn: number;
    readonly BatteryPower: number;
  };
}

interface SmartBatteryPack {
  readonly BatteryData: { readonly Temperature: number };
}

export interface PowerProfile {
  readonly voltage: number;
  readonly current: number;
}

/** Power is in watts, voltage in volts, and current in amperes. */
export interface PowerState {
  readonly time: number;
  readonly battery: {
    readonly level: number;
    readonly charging: boolean;
    readonly power: number;
    readonly temperature: number;
  };
  readonly adapter?: {
    readonly name?: string;
    readonly wireless: boolean;
    readonly maximumPower: number;
    readonly profiles: readonly PowerProfile[];
    /** The index of the profile in use. */
    readonly profile?: number;
    readonly input?: {
      readonly power: number;
      readonly voltage: number;
      readonly current: number;
    };
  };
}

const readTemperature = async (signal: AbortSignal): Promise<number> => {
  const pack = await ioRegistry.properties({
    className: "AppleSmartBatteryPack",
  }).get({ signal });
  return (pack as unknown as SmartBatteryPack).BatteryData.Temperature;
};

const powerState = async (
  battery: SmartBattery,
  signal: AbortSignal,
): Promise<PowerState> => {
  const temperature = battery.Temperature ?? (await readTemperature(signal));
  const { AdapterDetails: adapter, PowerTelemetryData: telemetry } = battery;
  const menu = adapter.UsbHvcMenu ?? [];
  const inUse = menu.findIndex(({ Index }) => Index === adapter.UsbHvcHvcIndex);
  return {
    time: battery.UpdateTime * 1000,
    battery: {
      level: battery.CurrentCapacity / battery.MaxCapacity,
      charging: battery.IsCharging,
      power: telemetry
        ? telemetry.BatteryPower / 1000
        : (battery.Voltage * battery.Amperage) / 1e6,
      temperature: temperature / 100,
    },
    adapter: battery.ExternalConnected
      ? {
          name: adapter.Name?.trim() || undefined,
          wireless: adapter.IsWireless ?? false,
          maximumPower: adapter.Watts ?? 0,
          profiles: menu.map(({ MaxVoltage, MaxCurrent }) => ({
            voltage: MaxVoltage / 1000,
            current: MaxCurrent / 1000,
          })),
          profile: inUse === -1 ? undefined : inUse,
          input: telemetry && {
            power: telemetry.SystemPowerIn / 1000,
            voltage: telemetry.SystemVoltageIn / 1000,
            current: telemetry.SystemCurrentIn / 1000,
          },
        }
      : undefined,
  };
};

export async function* powerStates(
  signal: AbortSignal,
): AsyncGenerator<PowerState> {
  const batteries = ioRegistry.properties({ className: "AppleSmartBattery" });
  for await (const battery of batteries.values({ intervalMs, signal })) {
    yield await powerState(battery as unknown as SmartBattery, signal);
  }
}
