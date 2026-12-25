import type locales from "../locales.json";
import type { PartKind } from "./parts";

type Supplier = keyof typeof locales.en.suppliers;

const sensors = {
  akm: "akm",
  alps: "alps",
  bosch: "bosch",
  stmicroelectronics: "stmicroelectronics",
  tdk: "tdk",
} as const;

// The chipset of an Intel modem was ice and a version, of a Qualcomm one mav and
// a version (AlecDusheck/carrier-explode). It is int2 on iPhone19,4, whose modem
// firmware belongs to C4020, a modem of Apple (littlebyteorg/appledb). The Wi-Fi
// module of iPad17,1 names its supplier by the first letter alone.
const named: Partial<Record<PartKind, Record<string, Supplier>>> = {
  storage: {
    hynix: "skHynix",
    kioxia: "kioxia",
    micron: "micron",
    samsung: "samsung",
    sandisk: "sandisk",
    toshiba: "kioxia",
  },
  memory: { hynix: "skHynix", micron: "micron", samsung: "samsung" },
  wifiModule: {
    a: "amkor",
    amkor: "amkor",
    murata: "murata",
    stats: "statsChippac",
    u: "usi",
    usi: "usi",
  },
  modem: { ice: "intel", int: "apple", mav: "qualcomm", sinope: "apple" },
  receiver: { aac: "aac", goertek: "goertek", mry: "merry" },
  motionSensor: sensors,
  magnetometer: sensors,
  barometer: sensors,
};

// Apple does not publish the codes. Those of the panels are the ones on which
// mrmad.com.tw/iphone-screen-oem-inquiry, wker.com/iphone-samsung,
// gotnull/iphone-diagnostics and, for LCD, iparts-4u.co.uk, fixje.nl and
// advparts.ru agree. Those of the batteries are the ones that macOS reports along
// with a manufacturer (skhahehe/amichanged, nicknisi/dotfiles#128, oshi/oshi#306),
// FG9 of DevelopCubeLab/BatteryInfo and lindo-zy/Metis, and FQ1 of
// iphonepartscheck.com. Those of the cameras are the ones of
// iphonepartscheck.com/blog/who-makes-iphone-camera and of the app shown in
// mrmad.com.tw/check-iphone-hardware-specs-grade. DNL and HNQ carry the same
// integrator number in the module parameters of the image signal processor
// (iPhone16,1 on 21D61, iPhone10,3 on 20H392), and Sharp is the one supplier
// without a code (thelec.net/news/articleView.html?idxno=4540). LG Innotek also made
// the dot projector
// (macrumors.com/2018/02/08/apple-chinese-firms-3d-sensing-module-suppliers).
const cameras = {
  DN8: "lgInnotek",
  DNL: "sharp",
  DNM: "cowell",
  F0W: "foxconn",
  GCF: "lgInnotek",
  HNQ: "sharp",
} as const;

const serials: Partial<Record<PartKind, Record<string, Supplier>>> = {
  panel: {
    C3F: "lgDisplay",
    DKH: "sharp",
    DTP: "lgDisplay",
    F7C: "japanDisplay",
    G9N: "samsungDisplay",
    G9P: "samsungDisplay",
    G9Q: "samsungDisplay",
    GH3: "lgDisplay",
    GVC: "lgDisplay",
    J5V: "boe",
  },
  mainCamera: cameras,
  ultraWideCamera: cameras,
  telephotoCamera: cameras,
  frontCamera: cameras,
  infraredCamera: cameras,
  dotProjector: { DN8: cameras.DN8 },
  battery: {
    D86: "simplo",
    F5D: "desay",
    F8Y: "sunwoda",
    FG9: "simplo",
    FQ1: "atl",
  },
};

export const namedSupplier = (kind: PartKind, name: string) =>
  named[kind]?.[name.toLowerCase().replace(/\d+$/, "")] ?? name;

export const serialSupplier = (kind: PartKind, serialNumber: string) =>
  serials[kind]?.[serialNumber.slice(0, 3)];
