#!/usr/bin/env node
// One-off helper: adds the Synopsis and Status columns to the resources database,
// fills in synopses for existing rows, and adds suggested resources as drafts.
// Everything it writes comes from scripts/notion-updates.json.
//
//   node scripts/notion-update.js           shows what it would change, changes nothing
//   node scripts/notion-update.js --apply   makes the changes
//
// Needs NOTION_TOKEN and NOTION_DATABASE_ID, like fetch-notion.js. The Notion
// integration must be allowed to read, update and insert content.
// It never overwrites a synopsis that's already filled in, and never adds a
// suggestion whose Name is already in the database.

const fs = require("fs");
const path = require("path");

const APPLY = process.argv.includes("--apply");
const TOKEN = process.env.NOTION_TOKEN;
const DATABASE_ID = (process.env.NOTION_DATABASE_ID || "").replace(/-/g, "");
const API = process.env.NOTION_API_URL || "https://api.notion.com/v1";
const headers = { Authorization: `Bearer ${TOKEN}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
const data = JSON.parse(fs.readFileSync(path.join(__dirname, "notion-updates.json"), "utf8"));

const SYNOPSIS = "Synopsis";
const STATUS = "Status";
const SUGGESTED = "Suggested";
// The suggestion fields, and the database columns each one may go in (first that exists).
const FIELD_COLUMNS = {
  Name: ["Name"],
  Link: ["Link", "URL"],
  "Author(s)": ["Author(s)", "Authors"],
  Publisher: ["Publisher"],
  Year: ["Year"],
  Format: ["Format", "Tags"],
  Synopsis: [SYNOPSIS],
};

async function call(method, url, body) {
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method} ${url}: ${json.message || res.status}`);
  return json;
}

// Matches titles loosely: ignores case, spaces, punctuation and line breaks.
const key = (s) => String(s).normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "");
const plain = (prop) => {
  if (!prop) return "";
  if (prop.type === "title") return prop.title.map((t) => t.plain_text).join("");
  if (prop.type === "rich_text") return prop.rich_text.map((t) => t.plain_text).join("");
  return "";
};

// Builds a Notion property value for a column of any common type.
function valueFor(type, text, options) {
  const t = String(text);
  switch (type) {
    case "title": return { title: [{ text: { content: t } }] };
    case "rich_text": return { rich_text: [{ text: { content: t } }] };
    case "url": return { url: t };
    case "number": return Number.isFinite(Number(t)) ? { number: Number(t) } : null;
    case "select": return { select: { name: t } };
    // Notion option names can't contain commas.
    case "multi_select": return { multi_select: t.split(/\s*;\s*/).filter(Boolean).map((name) => ({ name: name.replace(/,/g, "") })) };
    case "status": return (options || []).includes(t) ? { status: { name: t } } : null;
    case "date": return /^\d{4}$/.test(t) ? { date: { start: `${t}-01-01` } } : null;
    default: return null;
  }
}

async function main() {
  if (!TOKEN || !DATABASE_ID) {
    console.log("Set NOTION_TOKEN and NOTION_DATABASE_ID first.");
    process.exitCode = 1;
    return;
  }
  console.log(APPLY ? "Making changes in Notion.\n" : "Dry run: nothing will change. Add --apply to make these changes.\n");

  // 1. Columns
  let db = await call("GET", `${API}/databases/${DATABASE_ID}`);
  const add = {};
  if (!db.properties[SYNOPSIS]) add[SYNOPSIS] = { rich_text: {} };
  if (!db.properties[STATUS]) add[STATUS] = { select: { options: [{ name: SUGGESTED, color: "yellow" }, { name: "Published", color: "green" }] } };
  else if (db.properties[STATUS].type === "select" && !db.properties[STATUS].select.options.some((o) => o.name === SUGGESTED)) {
    add[STATUS] = { select: { options: [...db.properties[STATUS].select.options, { name: SUGGESTED, color: "yellow" }] } };
  }
  for (const name of Object.keys(add)) console.log(`Column: add or update "${name}"`);
  if (APPLY && Object.keys(add).length) db = await call("PATCH", `${API}/databases/${DATABASE_ID}`, { properties: add });
  const props = db.properties;
  const typeOf = (name) => (props[name] ? props[name].type : name === SYNOPSIS ? "rich_text" : name === STATUS ? "select" : null);

  // 2. Existing rows
  const rows = [];
  let cursor;
  do {
    const page = await call("POST", `${API}/databases/${DATABASE_ID}/query`, { page_size: 100, start_cursor: cursor });
    rows.push(...page.results);
    cursor = page.has_more ? page.next_cursor : undefined;
  } while (cursor);
  const titleCol = Object.keys(rows[0] ? rows[0].properties : props).find((k) => (props[k] || {}).type === "title") || "Name";
  const byTitle = new Map(rows.map((r) => [key(plain(r.properties[titleCol])), r]));

  const synopses = Object.entries(data.synopses);
  let filled = 0, kept = 0;
  const notFound = [];
  for (const [title, text] of synopses) {
    const row = byTitle.get(key(title));
    if (!row) { notFound.push(title); continue; }
    if (plain(row.properties[SYNOPSIS]).trim()) { kept++; continue; }
    filled++;
    console.log(`Synopsis: ${title}`);
    if (APPLY) await call("PATCH", `${API}/pages/${row.id}`, { properties: { [SYNOPSIS]: valueFor("rich_text", text) } });
  }

  // 3. Suggestions, added as drafts
  let added = 0;
  const skipped = [];
  for (const s of data.suggestions) {
    if (byTitle.has(key(s.Name))) { skipped.push(s.Name); continue; }
    const properties = {};
    for (const [field, cols] of Object.entries(FIELD_COLUMNS)) {
      if (!s[field]) continue;
      const col = field === "Name" ? titleCol : cols.find((c) => props[c] || c === SYNOPSIS);
      if (!col) continue;
      const v = valueFor(typeOf(col), s[field], props[col] && props[col].status && props[col].status.options.map((o) => o.name));
      if (v) properties[col] = v;
    }
    const status = valueFor(typeOf(STATUS), SUGGESTED, props[STATUS] && props[STATUS].status && props[STATUS].status.options.map((o) => o.name));
    if (!status) {
      // Without a Suggested status the new rows would go straight onto the website, so stop here.
      throw new Error(`The "${STATUS}" column has no "${SUGGESTED}" option. Add one in Notion, then run this again.`);
    }
    properties[STATUS] = status;
    added++;
    console.log(`New draft: ${s.Name}`);
    if (APPLY) await call("POST", `${API}/pages`, { parent: { database_id: DATABASE_ID }, properties });
  }

  console.log(`\n${filled} synopses ${APPLY ? "added" : "to add"}, ${kept} already filled in (left as they are).`);
  if (notFound.length) console.log(`No row named exactly like these, so no synopsis added:\n  ${notFound.join("\n  ")}`);
  console.log(`${added} suggestions ${APPLY ? "added" : "to add"} with ${STATUS} = ${SUGGESTED}.`);
  if (skipped.length) console.log(`Already in the database, so not added again:\n  ${skipped.join("\n  ")}`);
}

main().catch((err) => {
  console.error("Stopped:", err.message);
  console.error("If it says the integration can't update or insert content, turn those on for the integration in Notion's settings.");
  process.exitCode = 1;
});
