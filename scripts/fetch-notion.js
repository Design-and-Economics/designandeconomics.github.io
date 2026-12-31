#!/usr/bin/env node
// Reads the Design and Economics resources database from Notion and saves it
// as _data/resources.json, which the /resources page is built from. Cover images
// are downloaded into assets/resource-covers/, because Notion's own image links
// expire after an hour.
//
// Runs in the GitHub Actions build before Jekyll. Needs two environment variables:
//   NOTION_TOKEN        the integration secret (stored as a GitHub repository secret)
//   NOTION_DATABASE_ID  the database ID (not secret)
//
// To try it on your own computer (don't commit the files it creates):
//   NOTION_TOKEN=ntn_... NOTION_DATABASE_ID=1eb4251ca0394a0db303c8667a734698 node scripts/fetch-notion.js

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execSync } = require("child_process");

// Covers are shrunk to this width (in pixels) and saved as WebP, so pages load quickly.
// Cards show them at about 230px wide; this leaves room for sharp high-resolution screens.
const COVER_WIDTH = 640;

// The image library, installed on first use into a temporary folder (the build has no package.json).
// If it can't be installed, covers are saved at full size as before.
let sharpLib;
function loadSharp() {
  if (sharpLib !== undefined) return sharpLib;
  try {
    sharpLib = require("sharp");
  } catch {
    const dir = path.join(os.tmpdir(), "de-image-tools");
    try {
      execSync(`npm install --prefix "${dir}" sharp@0.33.5 --no-save --no-audit --no-fund --silent`, { stdio: "ignore" });
      sharpLib = require(path.join(dir, "node_modules", "sharp"));
    } catch {
      console.log("Couldn't load the image library, so covers are saved at full size.");
      sharpLib = null;
    }
  }
  return sharpLib;
}

// ---- Columns in the Notion database --------------------------------------
// Change these if you rename columns in Notion. Missing columns are skipped.
const COLUMNS = {
  title: "Name",
  links: ["Link", "URL"],            // first one that's filled in is used
  authors: ["Author(s)", "Authors"], // combined
  publisher: "Publisher",
  year: "Year",
  cover: "Cover",                    // falls back to the page's own cover image
  types: ["Format", "Tags"],         // combined into the "Type" filter
  publish: "Publish",                // optional checkbox: if it exists, only ticked rows appear
  synopsis: ["Synopsis", "Description"], // short summary shown on each card
  rating: ["Rating", "Stars"],       // 1 to 5: a number, or a select such as ★★★★ or "4"
  status: "Status",                  // optional: rows whose status is in HIDDEN_STATUSES stay off the site
};

// Rows with one of these statuses are drafts: they stay in Notion but don't appear on the site.
const HIDDEN_STATUSES = ["Suggested", "Draft"];

// Where the "Buy" link on each book goes. The title and first author are added to the end.
// Turned off for now (empty): put the address back, e.g. "https://uk.bookshop.org/search?keywords=", to show the links again.
const BOOK_SHOP_SEARCH = "";

// Tag values that are collections rather than types, and how to label them.
const COLLECTIONS = {
  de2021: "2021 unconference",
};

// Sections on the resources page, in order. Each resource goes in the first
// section that matches one of its types; anything else goes in "Other".
const GROUPS = [
  { name: "Books", types: ["Book"] },
  { name: "Videos", types: ["Video"] },
  { name: "Articles", types: ["Article", "Paper"] },
];
const OTHER_GROUP = "Other";
// --------------------------------------------------------------------------

const TOKEN = process.env.NOTION_TOKEN;
const DATABASE_ID = (process.env.NOTION_DATABASE_ID || "").replace(/-/g, "");
const API = process.env.NOTION_API_URL || "https://api.notion.com/v1";
const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "_data", "resources.json");
const COVER_DIR = path.join(ROOT, "assets", "resource-covers");

const headers = {
  Authorization: `Bearer ${TOKEN}`,
  "Notion-Version": "2022-06-28",
  "Content-Type": "application/json",
};

function slug(s) {
  return String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

// Turn any Notion property into plain text values.
function values(prop) {
  if (!prop) return [];
  switch (prop.type) {
    case "title": return [prop.title.map((t) => t.plain_text).join("").trim()].filter(Boolean);
    case "rich_text": return [prop.rich_text.map((t) => t.plain_text).join("").trim()].filter(Boolean);
    case "url": return prop.url ? [prop.url] : [];
    case "number": return prop.number != null ? [String(prop.number)] : [];
    case "select": return prop.select ? [prop.select.name] : [];
    case "status": return prop.status ? [prop.status.name] : [];
    case "multi_select": return prop.multi_select.map((o) => o.name);
    case "date": return prop.date ? [prop.date.start.slice(0, 4)] : [];
    case "people": return prop.people.map((p) => p.name).filter(Boolean);
    case "formula": {
      const f = prop.formula;
      const v = f && (f.type === "number" ? f.number : f.type === "string" ? f.string : null);
      return v != null && v !== "" ? [String(v)] : [];
    }
    default: return [];
  }
}
const first = (prop) => values(prop)[0] || "";

// A rating of 0 to 5 from a number ("4"), stars ("★★★★") or text ("4 stars"). 0 means unrated.
function parseRating(v) {
  if (!v) return 0;
  const stars = (String(v).match(/[★⭐*]/g) || []).length;
  const n = stars || parseFloat(String(v).replace(",", "."));
  return Number.isFinite(n) ? Math.max(0, Math.min(5, Math.round(n))) : 0;
}
const unique = (arr) => [...new Set(arr.map((s) => s.trim()).filter(Boolean))];

// Recognise video links the site can play in its own player.
function parseVideo(url) {
  if (!url) return null;
  let m = url.match(/(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (m) return {
    embed: `https://www.youtube-nocookie.com/embed/${m[1]}?autoplay=1&rel=0`,
    source: `https://www.youtube.com/watch?v=${m[1]}`,
    thumb: `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg`,
  };
  m = url.match(/vimeo\.com\/(?:video\/|channels\/[^/]+\/)?(\d+)/);
  if (m) return { embed: `https://player.vimeo.com/video/${m[1]}?autoplay=1`, source: `https://vimeo.com/${m[1]}`, thumb: "" };
  m = url.match(/ted\.com\/talks\/([A-Za-z0-9_]+)/);
  if (m) return { embed: `https://embed.ted.com/talks/${m[1]}`, source: `https://www.ted.com/talks/${m[1]}`, thumb: "" };
  return null;
}

async function notionGet(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers });
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, (Number(res.headers.get("retry-after")) || 1) * 1000));
      continue;
    }
    if (!res.ok) return null;
    return res.json();
  }
  return null;
}

// Look through a page's content for the first playable video (video, embed or bookmark blocks, or links in text).
async function findVideoInPage(pageId) {
  let cursor;
  do {
    const data = await notionGet(`${API}/blocks/${pageId}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`);
    if (!data) return null;
    for (const b of data.results) {
      const block = b[b.type] || {};
      const urls = [
        block.external && block.external.url,
        block.url,
        ...(block.rich_text || []).map((t) => t.href),
      ];
      for (const u of urls) {
        const v = parseVideo(u);
        if (v) return v;
      }
    }
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  return null;
}

async function queryAll() {
  const rows = [];
  let cursor;
  do {
    const res = await fetch(`${API}/databases/${DATABASE_ID}/query`, {
      method: "POST",
      headers,
      body: JSON.stringify({ page_size: 100, start_cursor: cursor }),
    });
    if (!res.ok) throw new Error(`Notion API ${res.status}: ${await res.text()}`);
    const data = await res.json();
    rows.push(...data.results);
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  return rows;
}

function coverUrl(row) {
  const prop = row.properties[COLUMNS.cover];
  const file = prop && prop.type === "files" && prop.files[0];
  const src = file || row.cover;
  if (!src) return null;
  return src.type === "external" ? src.external.url : src.file && src.file.url;
}

// Width ÷ height of a downloaded image (PNG, JPEG, GIF or WebP), or 0 if unknown.
function imageRatio(buf) {
  try {
    if (buf.slice(1, 4).toString() === "PNG") return buf.readUInt32BE(16) / buf.readUInt32BE(20);
    if (buf.slice(0, 3).toString() === "GIF") return buf.readUInt16LE(6) / buf.readUInt16LE(8);
    if (buf.slice(8, 12).toString() === "WEBP") {
      const kind = buf.slice(12, 16).toString();
      if (kind === "VP8X") return (1 + buf.readUIntLE(24, 3)) / (1 + buf.readUIntLE(27, 3));
      if (kind === "VP8 ") return (buf.readUInt16LE(26) & 0x3fff) / (buf.readUInt16LE(28) & 0x3fff);
      if (kind === "VP8L") { const b = buf.readUInt32LE(21); return (1 + (b & 0x3fff)) / (1 + ((b >> 14) & 0x3fff)); }
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) { // JPEG: find the frame header
      let i = 2;
      while (i < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const m = buf[i + 1];
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return buf.readUInt16BE(i + 7) / buf.readUInt16BE(i + 5);
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
  } catch {}
  return 0;
}
const coverRatios = new Map();

let coverBytes = 0;
async function saveCover(row) {
  const url = coverUrl(row);
  if (!url) return "";
  try {
    const res = await fetch(url);
    if (!res.ok) return "";
    const type = res.headers.get("content-type") || "";
    const ext = type.includes("png") ? "png" : type.includes("webp") ? "webp" : type.includes("gif") ? "gif" : "jpg";
    if (!type.startsWith("image/")) return "";
    let buf = Buffer.from(await res.arrayBuffer());
    let name = `${row.id.replace(/-/g, "")}.${ext}`;
    const sharp = loadSharp();
    if (sharp) {
      try {
        buf = await sharp(buf).rotate().resize({ width: COVER_WIDTH, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
        name = `${row.id.replace(/-/g, "")}.webp`;
      } catch {
        // an image the library can't read is kept as it is
      }
    }
    fs.writeFileSync(path.join(COVER_DIR, name), buf);
    coverBytes += buf.length;
    coverRatios.set(`/assets/resource-covers/${name}`, imageRatio(buf));
    return `/assets/resource-covers/${name}`;
  } catch {
    return ""; // a missing cover never stops the build
  }
}

// Covers for the front page collage: up to 16 book covers in two rows, no repeats.
// Only images shaped like a book cover are used, so web pages and wide photos are left out.
function buildCollage(items, ratioOf) {
  const books = items
    .filter((it) => it.group === "Books" && (it.cover || "").startsWith("/assets/resource-covers/"))
    .map((it) => ({ src: it.cover, ratio: Math.round((ratioOf(it.cover) || 0) * 100) / 100, title: it.title }))
    .filter((c) => c.ratio >= 0.55 && c.ratio <= 0.9)
    .slice(0, 16);
  return books.length >= 4 ? books : []; // too few: the page shows its fallback image
}

// "node scripts/fetch-notion.js --collage-only" rebuilds just the collage from the
// covers already downloaded, without contacting Notion.
function rebuildCollageOnly() {
  const data = JSON.parse(fs.readFileSync(OUT, "utf8"));
  data.book_covers = buildCollage(data.items, (src) => {
    try { return imageRatio(fs.readFileSync(path.join(ROOT, src))); } catch { return 0; }
  });
  fs.writeFileSync(OUT, JSON.stringify(data, null, 2) + "\n");
  console.log(`Front page collage: ${data.book_covers.length} books`);
}

async function main() {
  if (!TOKEN || !DATABASE_ID) {
    console.log("NOTION_TOKEN or NOTION_DATABASE_ID not set: skipping. The resources page will show its placeholder.");
    return;
  }
  fs.mkdirSync(COVER_DIR, { recursive: true });

  let rows = (await queryAll()).filter((r) => !r.archived && !r.in_trash);
  const columnNames = rows[0] ? Object.keys(rows[0].properties) : [];
  // The rating column: one of COLUMNS.rating, or failing that any column whose name mentions rating, stars or rank.
  const ratingColumn = COLUMNS.rating.find((c) => columnNames.includes(c)) || columnNames.find((c) => /rating|stars?\b|rank/i.test(c));
  const hasPublish = columnNames.includes(COLUMNS.publish) && rows[0].properties[COLUMNS.publish].type === "checkbox";
  if (hasPublish) rows = rows.filter((r) => r.properties[COLUMNS.publish].checkbox);
  const before = rows.length;
  rows = rows.filter((r) => !HIDDEN_STATUSES.includes(first(r.properties[COLUMNS.status])));
  const hiddenDrafts = before - rows.length;

  const items = [];
  for (const r of rows) {
    const p = r.properties;
    // Line breaks inside a title become ": " (e.g. "Design, Ecology, Politics: Towards the Ecocene").
    const title = first(p[COLUMNS.title]).replace(/\s*\n+\s*/g, (m, i, s) => (/[:.?!—–-]$/.test(s.slice(0, i)) ? " " : ": "));
    if (!title) continue;

    const link = COLUMNS.links.map((c) => first(p[c])).find(Boolean) || "";
    const authors = unique(COLUMNS.authors.flatMap((c) => values(p[c])));
    const tagValues = COLUMNS.types.flatMap((c) => values(p[c]));
    const types = unique(tagValues.filter((v) => !COLLECTIONS[v]));
    const collections = unique(tagValues.filter((v) => COLLECTIONS[v]).map((v) => COLLECTIONS[v]));
    const publisher = first(p[COLUMNS.publisher]);
    const year = first(p[COLUMNS.year]);
    const rating = ratingColumn ? parseRating(first(p[ratingColumn])) : 0;
    const synopsis = COLUMNS.synopsis.map((c) => first(p[c])).find(Boolean) || "";

    // A video can come from the Link/URL columns, or from inside the Notion page for entries tagged Video.
    let video = COLUMNS.links.map((c) => parseVideo(first(p[c]))).find(Boolean) || null;
    if (!video && types.some((t) => /video|recording|talk/i.test(t))) video = await findVideoInPage(r.id);
    let cover = await saveCover(r);
    if (!cover && video && video.thumb) cover = video.thumb;

    const group = (GROUPS.find((g) => g.types.some((t) => types.includes(t))) || { name: OTHER_GROUP }).name;
    items.push({
      title,
      // Never link to Notion: use the resource's own link, or for a video the page it's hosted on.
      url: link || (video ? video.source : ""),
      external: Boolean(link || video),
      synopsis,
      rating,
      buy: group === "Books" && BOOK_SHOP_SEARCH ? BOOK_SHOP_SEARCH + encodeURIComponent([title.split(":")[0], authors[0] || ""].join(" ").trim()) : "",
      authors: authors.join(", "),
      label: types.concat(collections).join(" · "),
      meta: [publisher, year].filter(Boolean).join(" · "),
      year,
      cover,
      video: video ? { embed: video.embed, source: video.source } : null,
      created: r.created_time,
      types,
      group,
      collections,
      search: [title, ...authors, publisher, year, ...types, ...collections, synopsis].join(" ").toLowerCase(),
    });
  }

  // Highest rated first (unrated last), then newest, then by title.
  items.sort((a, b) => b.rating - a.rating || (b.created || "").localeCompare(a.created || "") || a.title.localeCompare(b.title));

  const filterFrom = (name, key) => {
    const counts = new Map();
    items.forEach((it) => it[key].forEach((v) => counts.set(v, (counts.get(v) || 0) + 1)));
    const vals = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return { name, values: vals.map(([label, count]) => ({ label, slug: slug(label), count })) };
  };
  // Types are shown as sections and there are no extra filter buttons on the page.
  // To bring back a "Collection" filter: [filterFrom("Collection", "collections")].filter((f) => f.values.length)
  const filters = [];
  const groups = GROUPS.map((g) => g.name).concat(OTHER_GROUP)
    .map((name) => ({ name, slug: slug(name), count: items.filter((it) => it.group === name).length }))
    .filter((g) => g.count > 0);

  // The page's filter script matches cards on these slugs.
  for (const it of items) {
    it.f = [it.collections.map(slug).join("|")];
    delete it.types; delete it.collections; delete it.created;
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const book_covers = buildCollage(items, (src) => coverRatios.get(src));

  fs.writeFileSync(OUT, JSON.stringify({ generated_at: new Date().toISOString(), groups, filters, book_covers, items }, null, 2) + "\n");

  const missing = Object.entries(COLUMNS)
    .flatMap(([, v]) => (Array.isArray(v) ? v : [v]))
    .filter((c) => c !== COLUMNS.publish && c !== COLUMNS.status && !COLUMNS.rating.includes(c) && !columnNames.includes(c));
  console.log(`Covers: ${(coverBytes / 1024 / 1024).toFixed(1)} MB in total${loadSharp() ? `, resized to ${COVER_WIDTH}px wide` : ""}.`);
  console.log(`Saved ${items.length} resources (${items.filter((i) => i.cover).length} with covers, ${items.filter((i) => i.video).length} playable videos) to _data/resources.json`);
  console.log(`Front page collage: ${book_covers.length} books`);
  console.log("Sections:", groups.map((g) => `${g.name} (${g.count})`).join(", "));
  console.log("Filters:", filters.map((f) => `${f.name}: ${f.values.map((v) => v.label).join(", ")}`).join(" | ") || "none");
  if (hasPublish) console.log(`Only rows with "${COLUMNS.publish}" ticked are included.`);
  if (hiddenDrafts) console.log(`${hiddenDrafts} draft rows (Status: ${HIDDEN_STATUSES.join(" or ")}) left off the site.`);
  const noSynopsis = items.filter((i) => !i.synopsis).length;
  if (noSynopsis) console.log(`${noSynopsis} resources have no synopsis yet.`);
  console.log(ratingColumn ? `Ratings read from the "${ratingColumn}" column.` : "No rating column found in Notion (looked for Rating or Stars).");
  const unrated = items.filter((i) => !i.rating).length;
  if (unrated) console.log(`${unrated} resources have no rating yet (they're listed after the rated ones).`);
  if (missing.length) console.log("Columns not found in Notion (skipped):", missing.join(", "));
}

if (process.argv.includes("--collage-only")) {
  rebuildCollageOnly();
} else main().catch((err) => {
  // Stop the build, so GitHub keeps the last good version of the site live
  // rather than publishing an empty resources page.
  console.error("Could not fetch resources from Notion:", err.message);
  console.error("Check the NOTION_TOKEN secret and that the integration is connected to the database.");
  process.exitCode = 1;
});
