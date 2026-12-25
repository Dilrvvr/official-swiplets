import { decode, type RasterImage } from "@swipt/api/image";
import * as device from "@swipt/api/ios/device";

import {
  clipDirectory,
  isEcho,
  recordClip,
  setClipCopied,
  sourceSettings,
  storedClip,
  type SourceSettings,
} from "./storage";

interface Representation {
  type: string;
  data: Uint8Array;
}

interface Entry {
  representations: Representation[];
  primary: Representation;
  text?: string;
  image?: { raster: RasterImage; opaque: boolean };
  size?: number;
}

const textTypes = [
  "public.utf8-plain-text",
  "public.plain-text",
  "public.text",
];
const imageTypes = [
  "public.png",
  "public.jpeg",
  "public.heic",
  "public.heif",
  "public.tiff",
  "com.compuserve.gif",
  "org.webmproject.webp",
  "com.microsoft.bmp",
];
const urlType = "public.url";
const fileURLType = "public.file-url";
const richTextTypes = [
  "public.rtf",
  "public.html",
  "com.apple.flat-rtfd",
  "com.apple.webarchive",
];

const fileTypes: Record<string, string> = {
  "com.adobe.pdf": "PDF",
  "public.zip-archive": "ZIP",
  "public.mpeg-4": "MP4",
  "com.apple.quicktime-movie": "MOV",
  "public.mp3": "MP3",
  "com.apple.m4a-audio": "M4A",
  "com.microsoft.waveform-audio": "WAV",
  "public.vcard": "VCF",
  "public.rtf": "RTF",
  "com.apple.flat-rtfd": "RTFD",
  "public.html": "HTML",
  "org.openxmlformats.wordprocessingml.document": "DOCX",
  "org.openxmlformats.spreadsheetml.sheet": "XLSX",
  "org.openxmlformats.presentationml.presentation": "PPTX",
};

const thumbnailHeight = 240;
const previewWidth = 1_200;

const decoder = new TextDecoder();

async function describe(
  representations: Representation[],
): Promise<Entry | null> {
  const texts = representations.map(({ type, data }) =>
    textTypes.includes(type) ? decoder.decode(data) : "",
  );
  const textAt = texts.findIndex((text) => /[^\s\uFFFC]/.test(text));
  const text = texts[textAt];
  const url = representations.find(({ type }) => type === urlType);
  const link = url && decoder.decode(url.data);
  const imageAt = representations.findIndex(({ type }) =>
    imageTypes.includes(type),
  );
  if (
    imageAt !== -1 &&
    (textAt === -1 || imageAt < textAt || text.trim() === link)
  ) {
    const primary = representations[imageAt];
    const raster = await decode(primary.data, { scale: 1 }).catch(() => null);
    if (raster) {
      const opaque = primary.type === "public.jpeg";
      return { representations, primary, image: { raster, opaque } };
    }
  }
  if (textAt !== -1) {
    return { representations, primary: representations[textAt], text };
  }
  if (url && link) return { representations, primary: url, text: link };
  const files = representations.filter(
    ({ type, data }) =>
      data.length > 0 && type !== fileURLType && !textTypes.includes(type),
  );
  const file = files.find(({ type }) => type in fileTypes) ?? files[0];
  if (!file) return null;
  const location = representations.find(({ type }) => type === fileURLType);
  const name = location && decoder.decode(location.data).split("/").at(-1);
  return {
    representations,
    primary: file,
    text: name ? decodeURIComponent(name) : (fileTypes[file.type] ?? file.type),
    size: file.data.length,
  };
}

async function digestOf(data: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", data as BufferSource);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

const representationFile = (directory: string, item: number, index: number) =>
  clipDirectory(directory).file(`${item}-${index}`);

async function saveImage(
  directory: string,
  index: number,
  { raster, opaque }: NonNullable<Entry["image"]>,
) {
  const format = opaque ? "jpeg" : "png";
  const { width, height } = raster;
  const save = (name: string, scale: number) =>
    (scale < 1 ? raster.resize(scale) : raster).save(
      clipDirectory(directory).file(`${name}-${index}`),
      { format },
    );
  await save("thumbnail", thumbnailHeight / height);
  await save("preview", previewWidth / width);
}

function kindOf(type: string, types: readonly string[]) {
  if (textTypes.includes(type)) return "text";
  if (type === urlType) return "link";
  if (imageTypes.includes(type)) return "image";
  if (
    type === fileURLType ||
    (type in fileTypes && !richTextTypes.includes(type))
  ) {
    return "file";
  }
  if (types.some((other) => textTypes.includes(other))) return "richText";
  if (types.some((other) => imageTypes.includes(other))) return "image";
  return "file";
}

function limitOf(
  settings: SourceSettings,
  type: string,
  types: readonly string[],
) {
  const kind = kindOf(type, types);
  if (!settings[kind]) return -1;
  switch (kind) {
    case "image":
      return settings.maximumImageSize ?? Infinity;
    case "file":
      return settings.maximumFileSize ?? Infinity;
    default:
      return Infinity;
  }
}

export async function readClipboard(signal: AbortSignal) {
  const sources = sourceSettings().all();
  let settings = sources[0];
  let listed: readonly string[] = [];
  const items = await device.pasteboard.items.get({
    filter: (type, source, types) => {
      settings = sources.find((entry) => entry.source === source)!;
      listed = types;
      return limitOf(settings, type, types) >= 0;
    },
    signal,
  });
  const read = new Set(
    items.flatMap(({ representations }) =>
      representations.map(({ type }) => type),
    ),
  );
  const types = listed.filter(
    (type) => read.has(type) || limitOf(settings, type, listed) < 0,
  );
  return items.map(({ representations }) =>
    representations.flatMap(({ type, size, data }) =>
      data === null || size > limitOf(settings, type, types)
        ? []
        : [{ type, data }],
    ),
  );
}

export async function saveClip(
  items: Representation[][],
  app: string | null,
  time: number,
) {
  const entries = (await Promise.all(items.map(describe))).filter(
    (entry) => entry !== null,
  );
  if (entries.length === 0) return;
  const text = entries.flatMap(({ text }) => text ?? []).join("\n");
  const images = entries.flatMap(({ image }) => image ?? []);
  const sizes = entries.flatMap(({ size }) => size ?? []);
  const digest =
    images.length === 0 && sizes.length === 0
      ? null
      : (
          await Promise.all(
            entries.map(({ primary }) => digestOf(primary.data)),
          )
        ).join("\n");
  if (isEcho({ text, digest }, time)) return;
  const clip = {
    text,
    digest,
    app,
    time,
    directory: null,
    types: null,
    images: images.length,
    size: sizes.length === 0 ? null : sizes.reduce((sum, size) => sum + size),
  };
  if (
    entries.length === 1 &&
    entries[0].representations.every(({ type }) => textTypes.includes(type))
  ) {
    await recordClip(clip);
    return;
  }
  const directory = crypto.randomUUID();
  await clipDirectory(directory).create();
  try {
    await Promise.all([
      ...entries.flatMap(({ representations }, item) =>
        representations.map(({ data }, index) =>
          representationFile(directory, item, index).write(data),
        ),
      ),
      ...images.map((image, index) => saveImage(directory, index, image)),
    ]);
  } catch (error) {
    await clipDirectory(directory).delete();
    throw error;
  }
  await recordClip({
    ...clip,
    directory,
    types: entries.map(({ representations }) =>
      representations.map(({ type }) => type),
    ),
  });
}

export async function copyClip(id: number, signal: AbortSignal) {
  const clip = storedClip(id);
  if (!clip) return;
  const { text, directory, types } = clip;
  setClipCopied(id, Date.now());
  if (directory === null || types === null) {
    await device.pasteboard.text.set(text, { signal });
  } else {
    const items = await Promise.all(
      types.map(async (itemTypes, item) => ({
        representations: await Promise.all(
          itemTypes.map(async (type, index) => ({
            type,
            data: await representationFile(directory, item, index).bytes(),
          })),
        ),
      })),
    );
    await device.pasteboard.items.set(items, { signal });
  }
  setClipCopied(id, Date.now());
}
