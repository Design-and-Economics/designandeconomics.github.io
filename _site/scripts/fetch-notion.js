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
};

// Tag values that are collections rather than types, and how to label them.
const COLLECTIONS = {
  de2021: "2021 unconference",
};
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
    default: return [];
  }
}
const first = (prop) => values(prop)[0] || "";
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

async function saveCover(row) {
  const url = coverUrl(row);
  if (!url) return "";
  try {
    const res = await fetch(url);
    if (!res.ok) return "";
    const type = res.headers.get("content-type") || "";
    const ext = type.includes("png") ? "png" : type.includes("webp") ? "webp" : type.includes("gif") ? "gif" : "jpg";
    if (!type.startsWith("image/")) return "";
    const name = `${row.id.replace(/-/g, "")}.${ext}`;
    fs.writeFileSync(path.join(COVER_DIR, name), Buffer.from(await res.arrayBuffer()));
    return `/assets/resource-covers/${name}`;
  } catch {
    return ""; // a missing cover never stops the build
  }
}

async function main() {
  if (!TOKEN || !DATABASE_ID) {
    console.log("NOTION_TOKEN or NOTION_DATABASE_ID not set: skipping. The resources page will show its placeholder.");
    return;
  }
  fs.mkdirSync(COVER_DIR, { recursive: true });

  let rows = (await queryAll()).filter((r) => !r.archived && !r.in_trash);
  const columnNames = rows[0] ? Object.keys(rows[0].properties) : [];
  const hasPublish = columnNames.includes(COLUMNS.publish) && rows[0].properties[COLUMNS.publish].type === "checkbox";
  if (hasPublish) rows = rows.filter((r) => r.properties[COLUMNS.publish].checkbox);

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

    // A video can come from the Link/URL columns, or from inside the Notion page for entries tagged Video.
    let video = COLUMNS.links.map((c) => parseVideo(first(p[c]))).find(Boolean) || null;
    if (!video && types.some((t) => /video|recording|talk/i.test(t))) video = await findVideoInPage(r.id);
    let cover = await saveCover(r);
    if (!cover && video && video.thumb) cover = video.thumb;

    items.push({
      title,
      url: link || r.public_url || r.url,
      external: Boolean(link),
      authors: authors.join(", "),
      label: types.concat(collections).join(" · "),
      meta: [publisher, year].filter(Boolean).join(" · "),
      year,
      cover,
      video: video ? { embed: video.embed, source: video.source } : null,
      created: r.created_time,
      types,
      collections,
      search: [title, ...authors, publisher, year, ...types, ...collections].join(" ").toLowerCase(),
    });
  }

  // Newest first, then by title.
  items.sort((a, b) => (b.created || "").localeCompare(a.created || "") || a.title.localeCompare(b.title));

  const filterFrom = (name, key) => {
    const counts = new Map();
    items.forEach((it) => it[key].forEach((v) => counts.set(v, (counts.get(v) || 0) + 1)));
    const vals = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return { name, values: vals.map(([label, count]) => ({ label, slug: slug(label), count })) };
  };
  const filters = [filterFrom("Type", "types"), filterFrom("Collection", "collections")].filter((f) => f.values.length);

  // The page's filter script matches cards on these slugs.
  for (const it of items) {
    it.f = [it.types.map(slug).join("|"), it.collections.map(slug).join("|")];
    delete it.types; delete it.collections; delete it.created;
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ generated_at: new Date().toISOString(), filters, items }, null, 2) + "\n");

  const missing = Object.entries(COLUMNS)
    .flatMap(([, v]) => (Array.isArray(v) ? v : [v]))
    .filter((c) => c !== COLUMNS.publish && !columnNames.includes(c));
  console.log(`Saved ${items.length} resources (${items.filter((i) => i.cover).length} with covers, ${items.filter((i) => i.video).length} playable videos) to _data/resources.json`);
  console.log("Filters:", filters.map((f) => `${f.name}: ${f.values.map((v) => v.label).join(", ")}`).join(" | ") || "none");
  if (hasPublish) console.log(`Only rows with "${COLUMNS.publish}" ticked are included.`);
  if (missing.length) console.log("Columns not found in Notion (skipped):", missing.join(", "));
}

main().catch((err) => {
  // Stop the build, so GitHub keeps the last good version of the site live
  // rather than publishing an empty resources page.
  console.error("Could not fetch resources from Notion:", err.message);
  console.error("Check the NOTION_TOKEN secret and that the integration is connected to the database.");
  process.exitCode = 1;
});
