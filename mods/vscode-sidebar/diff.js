// Pure diff model: parsing, word-level changes, folding and light syntax colors. No Herdr imports.

const MAX_LINES = 30000;
const MAX_COLUMNS = 2000;
const MAX_HIGHLIGHT = 8000;
const CONTEXT = 3;
const MIN_FOLD = 4;

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = text => text.replace(/[^\t]*\t/g, s => s.slice(0, -1).padEnd((s.length - 1) - ((s.length - 1) % 4) + 4));

// Cut first: minified files have lines of many thousand characters.
function cleanLine(raw) {
  const long = raw.length > MAX_COLUMNS, line = long ? raw.slice(0, MAX_COLUMNS) : raw.endsWith("\r") ? raw.slice(0, -1) : raw;
  return (line.includes("\t") ? untab(line) : line) + (long ? "…" : "");
}

/**
 * Herdr stops a script that runs too long without a break. Returns a function to call often in long
 * loops: when it returns a promise, await it. `sleep` gives the turn back.
 */
export function pacer(sleep, slice = 25) {
  let since = Date.now();
  return () => Date.now() - since < slice ? null : sleep().then(() => { since = Date.now(); });
}
const nonstop = () => null;

/** Turns `git diff` output into blocks: {kind: "same", lines} | {kind: "gap"} | {kind: "change", del, add}. */
export async function parseDiff(output, pace = nonstop) {
  const blocks = [];
  let oldNo = 0, newNo = 0, add = 0, del = 0, count = 0, last = null, inHunk = false, truncated = false;
  const block = kind => {
    let b = blocks[blocks.length - 1];
    if (b?.kind !== kind) blocks.push(b = kind === "same" ? { kind, lines: [] } : { kind, del: [], add: [] });
    return b;
  };
  const lines = output.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    const rest = pace();
    if (rest) await rest;
    const hunk = line[0] === "@" ? /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line) : null;
    if (hunk) {
      if (inHunk) blocks.push({ kind: "gap" });
      oldNo = +hunk[1];
      newNo = +hunk[2];
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line[0] === "\\") { if (last) last.noEol = true; continue; }
    if (++count > MAX_LINES) { truncated = true; break; }
    const text = cleanLine(line.slice(1));
    if (line[0] === "-") {
      block("change").del.push(last = { old: oldNo++, text });
      del++;
    } else if (line[0] === "+") {
      block("change").add.push(last = { new: newNo++, text });
      add++;
    } else {
      block("same").lines.push(last = { old: oldNo++, new: newNo++, text });
    }
  }
  const binary = !inHunk && /^(Binary files .* differ|GIT binary patch)$/m.test(output);
  return { blocks, add, del, binary, truncated };
}

const words = text => text.match(/[\p{L}\p{N}_]+|\s+|./gu) ?? [];

/** Character ranges that changed between two lines, or null when they are too different to compare. */
export function wordDiff(before, after) {
  const a = words(before), b = words(after);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const keepA = a.map((_, i) => i < start || i >= endA), keepB = b.map((_, i) => i < start || i >= endB);
  const n = endA - start, m = endB - start;
  if (n && m && n * m <= 40000) {
    const w = m + 1, lcs = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = a[start + i] === b[start + j]
          ? lcs[(i + 1) * w + j + 1] + 1
          : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[start + i] === b[start + j]) { keepA[start + i++] = true; keepB[start + j++] = true; }
      else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) i++;
      else j++;
    }
  }
  const solid = s => s.trim().length;
  const same = a.reduce((sum, s, i) => sum + (keepA[i] ? solid(s) : 0), 0);
  if (same < 0.3 * Math.max(solid(before), solid(after))) return null;
  return { del: changedRanges(a, keepA), add: changedRanges(b, keepB) };
}

function changedRanges(tokens, keep) {
  const ranges = [];
  let at = 0;
  tokens.forEach((token, i) => {
    // A lone space between two changed words belongs to the change.
    const bridge = keep[i] && i > 0 && i < tokens.length - 1 && !token.trim() && !keep[i - 1] && !keep[i + 1];
    if (!keep[i] || bridge) {
      const prev = ranges[ranges.length - 1];
      if (prev && prev[1] === at) prev[1] = at + token.length;
      else ranges.push([at, at + token.length]);
    }
    at += token.length;
  });
  return ranges;
}

const KEYWORDS = new Set((
  "abstract as async await bool boolean break case catch char class const continue debugger def default defer del delete do done double " +
  "echo elif else elseif end enum esac except export extends extern false False fi final finally float fn for foreach from func function " +
  "global go goto if impl implements import in include instanceof int interface internal is lambda let long loop match mod module mut namespace " +
  "new nil None not null nullptr operator or and override package pass private protected pub public raise readonly ref require return self Self " +
  "short signed static string struct super switch template then this throw throws trait true True try type typedef typeof undefined union " +
  "unsafe unsigned use using val var virtual void volatile when where while with yield"
).split(" "));
const SQL = new Set((
  "add all alter and as asc begin between by case column commit constraint create default delete desc distinct drop else end exists foreign from " +
  "group having if in index inner insert into is join key left like limit not null offset on or order outer primary references right rollback " +
  "select set table then union unique update values view when where with"
).split(" "));

const C_LIKE = { line: /\/\/.*/y, block: ["/*", "*/"], quotes: "\"'", words: KEYWORDS };
const JS = { ...C_LIKE, multi: ["`"] };
const HASH = { line: /#.*/y, quotes: "\"'", words: KEYWORDS };
const MARKUP = { block: ["<!--", "-->"], quotes: "\"'", tags: true };
const DATA = { line: /#.*/y, quotes: "\"'", keys: true };
const FAMILIES = [
  [JS, "js jsx mjs cjs ts tsx mts cts go"],
  [C_LIKE, "java c h cpp hpp cc cs kt kts swift dart scala groovy zig"],
  [{ ...C_LIKE, quotes: "\"" }, "rs"],
  [{ ...C_LIKE, line: /\/\/.*|#(?!\[).*/y }, "php"],
  [{ line: /\/\/.*/y, block: ["/*", "*/"], quotes: "\"'", keys: true }, "json jsonc json5 scss less"],
  [{ block: ["/*", "*/"], quotes: "\"'", keys: true }, "css"],
  [{ ...HASH, multi: ["\"\"\"", "'''"] }, "py pyi"],
  [HASH, "rb sh bash zsh fish pl r ex exs dockerfile makefile mk"],
  [DATA, "yaml yml toml ini env conf properties"],
  [MARKUP, "html htm xml svg vue svelte"],
  [{ line: /--.*/y, block: ["/*", "*/"], quotes: "'\"", words: SQL, anyCase: true }, "sql"]
];
const LANGUAGES = new Map(FAMILIES.flatMap(([family, names]) => names.split(" ").map(name => [name, family])));

function languageOf(path) {
  const name = path.split("/").pop().toLowerCase();
  if (name.startsWith(".env")) return DATA;
  return LANGUAGES.get(name.includes(".") ? name.split(".").pop() : name) ?? null;
}

const STRINGS = { "\"": /"(?:[^"\\]|\\.)*"/y, "'": /'(?:[^'\\]|\\.)*'/y };
const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/yu;
const NUMBER = /(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
const KEY = /[\w$@.-]+(?=\s*[:=])/y;
const TAG = /<\/?[A-Za-z][\w.:-]*|\/?>/y;

/** Colors one side of the file. Block comments and multi-line strings carry over to the next line. */
async function highlight(lines, lang, pace) {
  let open = null; // { end, color }
  const at = (re, text, i) => { re.lastIndex = i; return re.exec(text)?.[0] ?? null; };
  for (const line of lines) {
    const rest = pace();
    if (rest) await rest;
    const text = line.text, out = [];
    let i = 0;
    const put = (length, color) => { if (color && length) out.push([i, i + length, color]); i += length; };
    while (i < text.length) {
      if (open) {
        const { end, color } = open, found = text.indexOf(end, i);
        if (found >= 0) open = null;
        put(found >= 0 ? found + end.length - i : text.length - i, color);
        continue;
      }
      const ch = text[i];
      if (ch === " ") { i++; continue; }
      if (lang.block && text.startsWith(lang.block[0], i)) {
        open = { end: lang.block[1], color: "comment" };
        put(lang.block[0].length, "comment");
        continue;
      }
      let token = lang.line && (i === 0 || ch !== "#" || text[i - 1] === " ") ? at(lang.line, text, i) : null;
      if (token) { put(token.length, "comment"); continue; }
      const multi = lang.multi?.find(q => text.startsWith(q, i));
      if (multi) {
        open = { end: multi, color: "string" };
        put(multi.length, "string");
        continue;
      }
      if (lang.quotes.includes(ch) && (token = at(STRINGS[ch], text, i))) {
        const isKey = lang.keys && /^\s*:/.test(text.slice(i + token.length));
        put(token.length, isKey ? "property" : "string");
        continue;
      }
      if (lang.tags && (token = at(TAG, text, i))) { put(token.length, "keyword"); continue; }
      if (lang.keys && (token = at(KEY, text, i))) { put(token.length, "property"); continue; }
      if ((token = at(WORD, text, i))) {
        const next = text[i + token.length];
        put(token.length,
          lang.words?.has(lang.anyCase ? token.toLowerCase() : token) ? "keyword"
            : !lang.words ? null
            : next === "(" ? "function"
            : /^[A-Z]/.test(token) ? "type" : null);
        continue;
      }
      if ((token = at(NUMBER, text, i))) { put(token.length, "number"); continue; }
      i++;
    }
    line.colors = out;
  }
}

/** Adds syntax colors and word-level changes to parsed blocks, in place. */
export async function decorate(diff, path, pace = nonstop) {
  const lang = languageOf(path);
  const before = [], after = [];
  for (const block of diff.blocks) {
    if (block.kind === "same") for (const line of block.lines) after.push(line);
    else if (block.kind === "change") {
      for (let i = 0; i < Math.min(block.del.length, block.add.length); i++) {
        const rest = pace();
        if (rest) await rest;
        const ranges = wordDiff(block.del[i].text, block.add[i].text);
        if (ranges) { block.del[i].changed = ranges.del; block.add[i].changed = ranges.add; }
      }
      for (const line of block.add) after.push(line);
    }
  }
  if (!lang || after.length > MAX_HIGHLIGHT) return diff;
  // The old side runs first so shared lines end up with the new side's colors.
  for (const block of diff.blocks) {
    if (block.kind === "same") for (const line of block.lines) before.push(line);
    else if (block.kind === "change") for (const line of block.del) before.push(line);
  }
  await highlight(before, lang, pace);
  await highlight(after, lang, pace);
  return diff;
}

/** Cuts a line into [text, color name | null, changed] pieces. Cached: lines never change after decorate(). */
export function pieces(line) {
  if (line.pieces) return line.pieces;
  const { text, colors = [], changed = [] } = line, cuts = new Set([0, text.length]);
  for (const [a, b] of [...colors, ...changed]) { cuts.add(a); cuts.add(b); }
  const points = [...cuts].sort((a, b) => a - b), out = [];
  let c = 0, w = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const from = points[i], to = points[i + 1];
    while (c < colors.length && colors[c][1] <= from) c++;
    while (w < changed.length && changed[w][1] <= from) w++;
    const color = c < colors.length && colors[c][0] <= from ? colors[c][2] : null;
    const isChanged = w < changed.length && changed[w][0] <= from;
    const prev = out[out.length - 1], part = text.slice(from, to);
    if (prev && prev[2] === isChanged && (prev[1] === color || !part.trim())) prev[0] += part;
    else out.push([part, color, isChanged]);
  }
  return line.pieces = out;
}

/**
 * Lays blocks out as rows of equal height.
 * split: {kind: "pair", left, right, changed} · inline: {kind: "line", line, sign}
 * both: {kind: "fold", id, count} and {kind: "gap"}. `changes` holds each change's [first row, end row].
 */
export function layoutRows(blocks, { split, fold, expanded }) {
  const rows = [], changes = [];
  const same = line => rows.push(split ? { kind: "pair", left: line, right: line, changed: false } : { kind: "line", line, sign: " " });
  blocks.forEach((block, index) => {
    if (block.kind === "gap") { rows.push({ kind: "gap" }); return; }
    if (block.kind === "same") {
      const { lines } = block;
      const head = index === 0 ? 0 : CONTEXT, tail = index === blocks.length - 1 ? 0 : CONTEXT;
      const hidden = lines.length - head - tail;
      if (!fold || hidden < MIN_FOLD || expanded.has(index)) { lines.forEach(same); return; }
      lines.slice(0, head).forEach(same);
      rows.push({ kind: "fold", id: index, count: hidden });
      lines.slice(lines.length - tail).forEach(same);
      return;
    }
    const first = rows.length;
    if (split) {
      for (let i = 0; i < Math.max(block.del.length, block.add.length); i++) {
        rows.push({ kind: "pair", left: block.del[i] ?? null, right: block.add[i] ?? null, changed: true });
      }
    } else {
      for (const line of block.del) rows.push({ kind: "line", line, sign: "-" });
      for (const line of block.add) rows.push({ kind: "line", line, sign: "+" });
    }
    changes.push({ first, end: rows.length, del: block.del.length > 0, add: block.add.length > 0 });
  });
  return { rows, changes };
}

/**
 * The whole file as it is now, without the removed lines (a deleted file shows what it held).
 * Rows are {kind: "full", line, mark, cut}: mark is "add" or "edit", cut means lines were removed just above.
 */
export function layoutFile(blocks) {
  const rows = [], changes = [];
  const gone = blocks.every(block => block.kind === "change" && !block.add.length);
  let cut = false;
  const put = (line, mark) => { rows.push({ kind: "full", line, mark, cut }); cut = false; };
  for (const block of blocks) {
    if (block.kind === "gap") { rows.push({ kind: "gap" }); continue; }
    if (block.kind === "same") { block.lines.forEach(line => put(line, null)); continue; }
    const first = rows.length, { del, add } = block;
    if (gone) del.forEach(line => put(line, null));
    else if (add.length) add.forEach(line => put(line, del.length ? "edit" : "add"));
    else cut = true;
    changes.push({ first, end: rows.length, del: del.length > 0, add: add.length > 0 });
  }
  // Lines removed from the very end have no row below them to point at.
  for (const change of changes) change.first = Math.max(0, Math.min(change.first, rows.length - 1));
  return { rows, changes };
}

/**
 * One side of a diff as its original text, with the [start, end) ranges of the lines that changed.
 * side: "-" for the old text, "+" for the new.
 */
export function sideText(output, side) {
  const lines = output.split("\n"), ranges = [], out = [];
  let at = 0;
  for (const line of lines.slice(lines.findIndex(l => l.startsWith("@@")) + 1)) {
    if (line[0] !== " " && line[0] !== side) continue;
    const text = line.slice(1);
    if (line[0] === side && text.trim()) {
      const prev = ranges[ranges.length - 1];
      if (prev && prev[1] === at - 1) prev[1] = at + text.length;
      else ranges.push([at, at + text.length]);
    }
    out.push(text);
    at += text.length + 1;
  }
  return { text: out.join("\n"), ranges };
}
