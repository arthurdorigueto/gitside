#!/usr/bin/env node
// gitside: a minimal git side pane for Rex. No dependencies.
// Top half: uncommitted files. Bottom half: history.
// tab: switch half, j/k: move, enter: diff, o: editor, h: help, q: quit
const { execFileSync, spawn } = require("child_process");
const path = require("path");

const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28 });
  } catch (e) { return e.stdout ? String(e.stdout) : ""; } // git diff --no-index exits 1 with output
};
const git = (...a) => run("git", a);

if (!process.stdin.isTTY || !process.stdout.isTTY) { console.error("gitside: needs an interactive terminal"); process.exit(1); }

// --- Rex integration: REX_GITSIDE_ANCHOR is the pane this one was opened beside ---
const anchor = process.env.REX_GITSIDE_ANCHOR;

const dir = path.resolve(process.argv[2] || process.cwd());
process.chdir(dir);
let root = git("rev-parse", "--show-toplevel").trim();
let outside = null; // the followed pane's directory while it is not in a repo
if (root) process.chdir(root);
else if (anchor) outside = dir; // opened beside a pane that isn't in a repo: wait for it to cd into one
else { console.error("gitside: not a git repo"); process.exit(1); }

const c = { g: "\x1b[32m", y: "\x1b[33m", r: "\x1b[31m", bl: "\x1b[34m", d: "\x1b[2m", b: "\x1b[1m", z: "\x1b[0m" };
const typeOf = (ch) => ("AMDR".includes(ch) ? ch : "M");

// --- git output parsers (all use -z, so names with spaces or quotes are safe) ---
const nul = (s) => s.split("\0");

function parseStatus(out) { // `status --porcelain -z`: "XY path", a rename is followed by its old name
  const t = nul(out), res = [];
  for (let i = 0; i < t.length; i++) {
    const e = t[i];
    if (e.length < 4) continue;
    const renamed = e[0] === "R" || e[0] === "C";
    res.push({ x: e[0], y: e[1], f: e.slice(3), orig: renamed ? t[i + 1] : undefined });
    if (renamed) i++;
  }
  return res;
}

function parseNumstat(out) { // `diff --numstat -z`: "add\tdel\tpath\0", or "add\tdel\t\0old\0new\0"
  const t = nul(out), res = {};
  for (let i = 0; i < t.length; i++) {
    const m = t[i].match(/^(\S+)\t(\S+)\t([\s\S]*)$/);
    if (!m) continue;
    let f = m[3];
    if (f === "") { i += 2; f = t[i]; }
    res[f] = m[1] === "-" ? null : { a: m[1], d: m[2] }; // null = binary
  }
  return res;
}

// --- state ---
let focus = "files"; // which half has the cursor: "files" (top) or "hist" (bottom); tab switches
let sel = 0, listTop = 0, hsel = 0, histTop = 0, view = null; // view = {raw, top, it} while showing a diff, {help, top} while showing the help
let items = [], nums = {}, commits = [], branch = "", ahead = "", remotes = [];
let manyAuthors = false; // the author column only shows when more than one person committed
let authorW = 0, timeW = 0; // column widths, so authors and times line up
let fileRows = []; // the top half's rows (group titles and files) as last drawn, for clicks
let hoverRow = 0; // the pointer's row, 0-based, so a wheel tick scrolls the half under it

function loadFiles() {
  const prev = items[sel];
  items = [];
  for (const { x, y, f, orig } of parseStatus(git("status", "--porcelain", "-z"))) {
    if (x + y === "??") items.push({ f, k: "U", t: "A" });
    else {
      if (x !== " ") items.push({ f, k: "S", t: typeOf(x), orig });
      if (y !== " ") items.push({ f, k: "C", t: typeOf(y) });
    }
  }
  items.sort((a, b) => "SCU".indexOf(a.k) - "SCU".indexOf(b.k)); // staged, changed, untracked
  nums = parseNumstat(git("diff", "HEAD", "--numstat", "-z"));
  let idx = prev ? items.findIndex((i) => i.f === prev.f && i.k === prev.k) : -1;
  if (idx < 0 && prev) idx = items.findIndex((i) => i.f === prev.f); // e.g. it moved from changed to staged
  sel = idx >= 0 ? idx : Math.max(0, Math.min(sel, items.length - 1));
}

function loadHistory() {
  const prev = commits[hsel];
  commits = [];
  const fmt = "--format=%x01%h%x02%p%x03%D%x04%an%x05%ar%x06%s";
  git("log", "--topo-order", "-n", "300", fmt).split("\n").forEach((line, n) => {
    const m = line.match(/^\x01(\w+)\x02(.*?)\x03(.*?)\x04(.*?)\x05(.*?)\x06(.*)$/);
    if (!m) return;
    const parents = m[2].split(" ").filter(Boolean).length;
    commits.push({ f: m[1], k: "H", subj: m[6], author: m[4], time: shortAgo(m[5]), refs: cleanRefs(m[3]),
      glyph: parents > 1 ? "◆" : n === 0 || parents === 0 ? "●" : "│" }); // merge, HEAD or root, the rest
  });
  manyAuthors = new Set(commits.map((x) => x.author)).size > 1;
  authorW = Math.min(16, Math.max(0, ...commits.map((x) => x.author.length)));
  timeW = Math.max(0, ...commits.map((x) => x.time.length));
  const idx = prev ? commits.findIndex((i) => i.f === prev.f) : -1;
  hsel = idx >= 0 ? idx : Math.max(0, Math.min(hsel, commits.length - 1));
}

function load() {
  branch = ""; ahead = "";
  if (outside) { items = []; commits = []; return; }
  branch = git("branch", "--show-current").trim() || "(detached)";
  remotes = git("remote").split("\n").filter(Boolean);
  const up = git("rev-list", "--left-right", "--count", "@{u}...HEAD").trim().split(/\s+/);
  if (up.length === 2) ahead = `↓${up[0]} ↑${up[1]}`;
  loadFiles();
  loadHistory();
}

// --- drawing ---
// truncate to n visible columns, keeping ANSI codes intact
function clip(s, n) {
  let out = "", vis = 0;
  for (const m of s.matchAll(/\x1b\[[0-9;]*m|[^\x1b]/gu)) {
    if (m[0][0] === "\x1b") out += m[0];
    else { if (vis >= n) break; out += m[0]; vis++; }
  }
  return out + c.z;
}

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const UNITS = { second: "s", minute: "m", hour: "h", day: "d", week: "w", month: "mo", year: "y" };
const shortAgo = (s) => s.replace(/(\d+) (\w+?)s? ago/, (_, n, u) => n + (UNITS[u] || u));

function cleanRefs(d) { // "HEAD -> feat, origin/feat, origin/HEAD, main" -> "feat, main": local names, no remote twins
  const names = d.split(", ").map((x) => x.replace(/^HEAD -> /, "").replace(/^tag: /, "")).filter((x) => x && x !== "HEAD" && !x.endsWith("/HEAD"));
  const remoteName = (x) => { const r = remotes.find((r) => x.startsWith(r + "/")); return r ? x.slice(r.length + 1) : null; };
  const local = new Set(names.filter((x) => remoteName(x) === null));
  return names.filter((x) => !local.has(remoteName(x))).join(", ");
}

function histText(it, at, W) {
  const w = W - 4; // marker, glyph, space, spare column
  const time = it.time.padStart(timeW), author = it.author.length > authorW ? it.author.slice(0, authorW - 1) + "…" : it.author.padEnd(authorW);
  const right = manyAuthors && w > timeW + authorW + 24 ? `${author} ${time}` : time; // one author, or a narrow pane: time only
  const gc = { "│": c.d, "◆": "\x1b[35m", "●": c.g }[it.glyph]; // merge magenta, HEAD/root green, the rest grey
  const tw = Math.max(8, w - right.length - 1); // room for subject and branch names
  let refs = it.refs ? ` [${it.refs}]` : ""; // branch names are never the part that gets cut
  if (refs.length > tw / 2) refs = refs.slice(0, Math.floor(tw / 2) - 1) + "…]";
  const room = Math.max(4, tw - refs.length);
  const subj = it.subj.length > room ? it.subj.slice(0, room - 1) + "…" : it.subj;
  const pad = " ".repeat(Math.max(1, w - subj.length - refs.length - right.length));
  return `${at ? c.b + "›" + c.z : " "}${gc}${it.glyph}${c.z} ${at ? c.b : ""}${subj}${c.z}${refs ? `\x1b[36m${refs}${c.z}` : ""}${pad}${c.d}${right}${c.z}`;
}

const GROUPS = { S: "staged", C: "changed", U: "untracked" };
const TYPE_COLOR = { A: c.g, M: c.y, D: c.r, R: c.bl };
let lastFrame = "";

function paint(frame) { // skips identical frames and overwrites in place, so the pane doesn't flicker
  if (frame === lastFrame) return;
  lastFrame = frame;
  process.stdout.write("\x1b[H" + frame.replace(/\n/g, "\x1b[K\n") + "\x1b[K\x1b[J");
}

function rowOf(it, at, W) {
  const n = nums[it.f];
  const cnt = n === undefined ? "" : n === null ? "bin" : `+${n.a} -${n.d}`;
  const cntColor = n ? `${c.g}+${n.a} ${c.r}-${n.d}` : `${c.d}${cnt}`;
  const room = Math.max(4, W - 6 - cnt.length); // one column spare: erasing to end of line would eat the last one
  const name = it.f.length > room ? "…" + it.f.slice(-(room - 1)) : it.f.padEnd(room);
  return `${at ? c.b + "›" + c.z : " "} ${TYPE_COLOR[it.t] || ""}${it.t}${c.z} ${at ? c.b : ""}${it.t === "D" ? c.r : ""}${name}${c.z} ${cntColor}${c.z}`;
}

// --- diff view: git's plain diff, redrawn without the metadata, with line numbers and full-line colour ---
const NUM = 4, BG = { "+": "\x1b[48;5;22m", "-": "\x1b[48;5;52m" }, MARK = { "+": "\x1b[92m", "-": "\x1b[91m" };
const chunks = (text, n) => text.match(new RegExp(`[\\s\\S]{1,${n}}`, "gu")) || [""];

function renderDiff(raw, W) {
  const out = [], w = W - 1, tw = Math.max(10, w - NUM - 3);
  let file = null, oldLn = 0, newLn = 0, inHunk = false, preamble = true, firstMsg = true;
  const finish = () => {
    if (!file) return;
    const note = file.note ? `  ${c.d}${file.note}${c.z}` : "";
    const cnt = file.adds || file.dels ? `  ${c.g}+${file.adds} ${c.r}-${file.dels}${c.z}` : "";
    out[file.at] = clip(`${c.b}${file.name}${c.z}${note}${cnt}`, w);
  };
  for (const line of raw.split("\n")) {
    if (line.startsWith("diff --git ")) {
      finish();
      if (out.length && out[out.length - 1] !== "") out.push("");
      file = { name: (line.match(/ b\/(.*)$/) || [])[1] || line, note: "", adds: 0, dels: 0, at: out.length };
      out.push(""); inHunk = false; preamble = false;
      continue;
    }
    if (preamble) { // `git show`: the commit's own header, trimmed
      if (line.startsWith("commit ")) out.push(`${c.b}commit ${line.split(" ")[1].slice(0, 7)}${c.z}`);
      else if (line.startsWith("Author:")) out.push(clip(`${c.d}${line.replace(/\s*<.*>/, "")}${c.z}`, w));
      else if (line.startsWith("Date:")) out.push(`${c.d}${line.replace(/\s+/g, " ")}${c.z}`);
      else if (line.startsWith("    ")) { for (const ch of chunks(line.slice(4), w)) out.push(firstMsg ? `${c.b}${ch}${c.z}` : ch); firstMsg = false; }
      else if (!line.startsWith("Merge:") && line !== "") out.push(clip(line, w));
      else if (line === "" && out.length) out.push("");
      continue;
    }
    if (!file) continue;
    if (!inHunk) {
      if (line.startsWith("new file mode")) { file.note = "new file"; continue; }
      if (line.startsWith("deleted file mode")) { file.note = "deleted"; continue; }
      if (line.startsWith("rename from ")) { file.note = "renamed from " + line.slice(12); continue; }
      if (line.startsWith("Binary files") || line.startsWith("GIT binary patch")) { file.note = file.note || "binary"; out.push(`${c.d}  binary file${c.z}`); continue; }
      if (/^(index |similarity index|rename to|old mode|new mode|--- |\+\+\+ )/.test(line)) continue;
    }
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/);
    if (h) {
      oldLn = +h[1]; newLn = +h[2]; inHunk = true;
      out.push(`${c.d}${"⋯".padStart(NUM)}  line ${newLn || oldLn}${c.z}`); // a deleted file has no new lines: use the old number
      continue;
    }
    if (!inHunk) continue;
    const mk = line[0];
    if (mk === "\\") { out.push(`${c.d}${" ".repeat(NUM + 3)}${line.slice(2)}${c.z}`); continue; } // "No newline at end of file"
    if (mk !== "+" && mk !== "-" && mk !== " ") continue;
    let n;
    if (mk === "-") { n = oldLn++; file.dels++; } else if (mk === "+") { n = newLn++; file.adds++; } else { n = newLn++; oldLn++; }
    chunks(line.slice(1).replace(/\t/g, "    ").replace(/\r$/, ""), tw).forEach((ch, i) => {
      const gutter = i === 0 ? String(n).padStart(NUM) : " ".repeat(NUM), m = i === 0 ? mk : " ";
      if (mk === " ") return out.push(`${c.d}${gutter}${c.z} ${m} ${ch}`);
      const bg = BG[mk];
      out.push(`${bg}${c.d}${gutter}${c.z}${bg} ${MARK[mk]}${m}${c.z}${bg} ${ch}${" ".repeat(Math.max(0, tw - [...ch].length))}${c.z}`);
    });
  }
  finish();
  while (out.length && out[out.length - 1] === "") out.pop();
  return out.length ? out : [`${c.d}  no changes to show${c.z}`];
}

// the rendered lines depend on the pane width, so they are rebuilt when it changes
function viewLines() {
  const W = process.stdout.columns || 40;
  if (!view.lines || view.w !== W) { view.lines = view.help ? helpLines(W) : renderDiff(view.raw, W); view.w = W; }
  return view.lines;
}

// --- help screen ---
function wrap(text, w) { // word wrap to width w
  const out = []; let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > w) { out.push(line); line = word; }
    else line = line ? line + " " + word : word;
  }
  return out.concat(line);
}

function helpLines(W) {
  const ed = path.basename(editor()[0]); // the command, e.g. code or nvim
  const head = (t) => [`${c.b}${t}${c.z}`];
  const text = (t) => wrap(t, Math.max(10, W - 3)).map((l) => "  " + l);
  const key = (k, t) => wrap(t, Math.max(10, W - 14)).map((l, i) => `  ${i ? "" : c.b}${(i ? "" : k).padEnd(10)}${c.z}${l}`);
  return [
    ...head("gitside"),
    ...text("Shows what changed in the repo and its history. It only reads the repo and never changes anything."),
    "",
    ...head("Main screen"),
    ...text("The top half lists the files changed since the last commit, grouped as staged, changed, and untracked. The bottom half is the commit history."),
    "",
    ...key("tab", "move the cursor between the top and bottom halves"),
    ...key("wheel", "scroll the half under the pointer, even without focus"),
    ...key("click", "put the cursor on the file or commit under the pointer"),
    ...key("j k ↑ ↓", "move the cursor"),
    ...key("enter", "open the diff of the file or commit"),
    ...key("o", `open the file in your editor (${ed})`),
    ...key("h", "show this help"),
    ...key("q", "quit"),
    "",
    ...head("Diff"),
    ...key("j k ↑ ↓", "scroll"),
    ...key("space", "page down"),
    ...key("o", `open the file in your editor (${ed})`),
    ...key("q", "go back"),
    "",
    ...head("Good to know"),
    ...text(anchor ? "It follows the pane beside it: cd into another repo there and gitside switches to it."
      : "It was started by hand, so it stays on the repo it started in."),
    ...text("Everything refreshes every 3 seconds."),
    ...text("The editor comes from $VISUAL or $EDITOR."),
    ...text("Shift-drag selects text in the pane; a plain drag clicks."),
  ];
}

function scroll(top, at, vh, total) { // move the window just enough to keep row `at` visible
  if (at >= 0) { if (at < top) top = at; if (at >= top + vh) top = at - vh + 1; }
  return Math.max(0, Math.min(top, Math.max(0, total - vh)));
}

function draw() {
  const W = process.stdout.columns || 40, H = process.stdout.rows || 24;
  if (view) {
    const body = viewLines().slice(view.top, view.top + H - 1);
    while (body.length < H - 1) body.push("");
    const open = view.it && view.it.k !== "H" ? "  o open" : ""; // a commit has no single file to open
    return paint(body.join("\n") + `\n${c.d}j/k scroll  space page${open}  q back${c.z}`);
  }
  const title = `${c.b}${outside ? path.basename(outside) : branch}${c.z}` + (ahead ? ` ${c.d}${ahead}${c.z}` : "");
  const help = `${c.d}h help${c.z}`; // on the last line
  if (outside) {
    const rows = [title, "", `${c.y}  not a git repo${c.z}`, `${c.d}  ${process.env.HOME ? outside.replace(process.env.HOME, "~") : outside}${c.z}`];
    while (rows.length < H - 1) rows.push("");
    return paint([...rows, help].join("\n"));
  }

  const rule = (name, on) => { const t = `── ${name} `; return (on ? c.b : c.d) + t + "─".repeat(Math.max(0, W - 1 - t.length)) + c.z; };
  const avail = Math.max(2, H - 6), ft = Math.floor(avail / 2), hh = avail - ft; // title, two rules, two blank lines and the help hint; the rest split in half
  const pad = (rows, n) => { while (rows.length < n) rows.push(""); return rows; };

  // top half: files in groups
  const rows = []; let prev = "";
  items.forEach((it, i) => {
    if (it.k !== prev) { rows.push({ title: GROUPS[it.k] + ` (${items.filter((x) => x.k === it.k).length})` }); prev = it.k; }
    rows.push({ it, i });
  });
  const at = rows.findIndex((r) => r.i === sel);
  if (at > 0 && rows[at - 1].title !== undefined && at - 1 < listTop) listTop = at - 1; // keep a group's title with its first file
  listTop = scroll(listTop, at, ft, rows.length);
  fileRows = rows;
  const files = rows.slice(listTop, listTop + ft).map((r) => (r.title !== undefined ? `${c.d}${r.title}${c.z}` : rowOf(r.it, focus === "files" && r.i === sel, W)));
  if (!items.length) files.push(`${c.d}  nothing here${c.z}`);

  // bottom half: history
  histTop = scroll(histTop, hsel, hh, commits.length);
  const hist = commits.slice(histTop, histTop + hh).map((it, n) => histText(it, focus === "hist" && histTop + n === hsel, W));
  if (!commits.length) hist.push(`${c.d}  no commits${c.z}`);

  paint([title, "", rule("uncommitted", focus === "files"), ...pad(files, ft), "", rule("history", focus === "hist"), ...pad(hist, hh), help].join("\n"));
}

// --- actions ---
function diffOf(it) {
  const col = "--no-color";
  if (it.k === "H") return git("show", col, "--no-decorate", "-m", "--first-parent", it.f); // a merge shows what it brought in
  if (it.k === "U") return run("git", ["diff", col, "--no-index", "/dev/null", it.f]);
  if (it.k === "S") return git("diff", col, "--cached", "-M", "--", ...(it.orig ? [it.orig, it.f] : [it.f])); // both names, so a rename stays a rename
  return git("diff", col, "--", it.f);
}

function quit() {
  process.stdout.write(MOUSE_OFF + "\x1b[?1049l\x1b[?25h");
  process.exit(0);
}

// --- Rex integration: follow the anchor pane's directory ---
function follow() {
  if (!anchor) return;
  let pwd;
  try { pwd = JSON.parse(run("rex", ["block", "call", "-b", anchor, "pwd"])).pwd; } catch { return; }
  const m = pwd && pwd.match(/^file:\/\/[^/]*(\/.*)$/);
  if (!m) return;
  const where = decodeURIComponent(m[1]);
  const top = run("git", ["-C", where, "rev-parse", "--show-toplevel"]).trim();
  if (!top) { if (!outside) { view = null; sel = 0; } outside = where; return; } // left the repo: say so
  outside = null;
  if (top === root) return; // same repo: stay put
  root = top; process.chdir(root);
  items = []; commits = []; sel = hsel = listTop = histTop = 0; view = null;
}

// first changed line of a file's diff, for opening the editor there
function firstLine(it) {
  const m = diffOf(it).replace(/\x1b\[[0-9;]*m/g, "").match(/^@@ .*\+(\d+)/m);
  return m ? +m[1] : 1;
}

// $VISUAL or $EDITOR. Rex starts this pane without the shell's interactive config, so when they're
// set only in ~/.zshrc (or similar) they aren't in our environment: ask an interactive shell once.
let editorCmd = null;
function editor() {
  if (editorCmd) return editorCmd;
  let ed = process.env.VISUAL || process.env.EDITOR;
  if (!ed && process.env.SHELL) {
    try { // markers, so whatever the rc files print doesn't get mixed in
      const out = execFileSync(process.env.SHELL, ["-ic", 'printf "\\001%s\\001" "${VISUAL:-$EDITOR}"'],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 });
      ed = (out.match(/\x01([^\x01]*)\x01/) || [])[1];
    } catch {}
  }
  return (editorCmd = (ed || "vi").trim().split(/\s+/));
}

function openEditor(it) {
  const ed = editor(), name = path.basename(ed[0]);
  const file = path.join(root, it.f), n = firstLine(it);
  if (/^(code|cursor|codium)$/.test(name)) { // GUI editors open their own window; --wait would only keep us waiting
    const args = ed.slice(1).filter((a) => a !== "--wait" && a !== "-w");
    spawn(ed[0], [...args, "-g", `${file}:${n}`], { cwd: root, stdio: "ignore", detached: true }).on("error", () => {}).unref();
    return;
  }
  if (!anchor) return; // terminal editors open in a pane beside the anchor
  const at = name === "hx" ? [`${file}:${n}`]
    : /^(vi|vim|nvim|nano|emacs|micro)$/.test(name) ? [`+${n}`, file] : [file];
  spawn("rex", ["split", "-b", anchor, "--split=right", "-c", root, "--", ...ed, ...at], { stdio: "ignore", detached: true }).unref();
}

// --- mouse ---
// The pane reports the pointer with any-event tracking, so a wheel tick can scroll the half under
// the pointer without focusing the pane or switching halves by hand. Shift-drag still selects text
// in terminals that reserve it for the selection.
const MOUSE_ON = "\x1b[?1003h\x1b[?1006h", MOUSE_OFF = "\x1b[?1003l\x1b[?1006l";

function halfRows() { // the two halves as drawn: files then history, the help line last
  const H = process.stdout.rows || 24;
  const avail = Math.max(2, H - 6), ft = Math.floor(avail / 2), hh = avail - ft;
  return { ft, hh, filesFrom: 3, histFrom: ft + 5 };
}

function wheel(dir) { // dir: 1 = down, -1 = up
  if (view) {
    const H = process.stdout.rows || 24, max = Math.max(0, viewLines().length - (H - 1));
    view.top = Math.max(0, Math.min(max, view.top + dir));
    return draw();
  }
  if (outside) return;
  const { ft, hh, histFrom } = halfRows();
  focus = hoverRow >= ft + 3 && hoverRow < histFrom + hh ? "hist" : "files";
  if (focus === "files") sel = Math.max(0, Math.min(sel + dir, items.length - 1));
  else hsel = Math.max(0, Math.min(hsel + dir, commits.length - 1));
  draw();
}

function click(row) { // a left press selects the row under the pointer, if it is a file or commit
  if (view || outside) return;
  hoverRow = row;
  const { ft, hh, filesFrom, histFrom } = halfRows();
  if (row >= histFrom && row < histFrom + hh) {
    const i = histTop + (row - histFrom);
    if (i < commits.length) { focus = "hist"; hsel = i; draw(); }
  } else if (row >= filesFrom && row < filesFrom + ft) {
    const r = fileRows[listTop + (row - filesFrom)];
    if (r && r.it !== undefined) { focus = "files"; sel = r.i; draw(); }
  }
}

const SGR = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/, CSI = /^\x1b\[[0-9;?]*[ -\/]*[@-~]/, ARROW = /^\x1b\[([A-D])/;

function mouse(b, x, y, kind) {
  if (b === 64 || b === 65) { // wheel up / wheel down, one tick per event
    if (x > 0 || y > 0) hoverRow = y; // some terminals report 1;1 when they don't know where the pointer is
    return wheel(b === 64 ? -1 : 1);
  }
  if (b === 66 || b === 67) return; // horizontal wheel: there is nothing to scroll sideways
  if (b >= 32 && b <= 35) { hoverRow = y; return; } // motion: remember the pointer for the next wheel tick
  if (b === 0 && kind === "M") click(y); // left press
}

// --- input ---
let pendingInput = "", pendingTimer = null;

function feed(d) { // split the stream into mouse sequences, arrow keys, and single keys
  clearTimeout(pendingTimer);
  pendingInput += d;
  for (;;) {
    const s = pendingInput;
    if (!s) return;
    const m = s.match(SGR);
    if (m) { pendingInput = s.slice(m[0].length); mouse(+m[1], +m[2] - 1, +m[3] - 1, m[4]); continue; }
    const a = s.match(ARROW);
    if (a) { pendingInput = s.slice(a[0].length); key("\x1b[" + a[1]); continue; }
    if (s[0] === "\x1b") {
      if (/^\x1b(\[<?[0-9;]*)?$/.test(s)) { // an escape sequence still arriving: wait for the rest
        pendingTimer = setTimeout(() => { const t = pendingInput; pendingInput = ""; if (t) key("\x1b"); feed(""); }, 30);
        return;
      }
      const c = s.match(CSI);
      if (c) { pendingInput = s.slice(c[0].length); continue; } // focus reports and the like: nothing to do
      pendingInput = s.slice(1); key("\x1b"); continue;
    }
    pendingInput = s.slice(1); key(s[0]);
  }
}

function key(k) {
  const H = process.stdout.rows || 24, down = k === "j" || k === "\x1b[B", up = k === "k" || k === "\x1b[A";
  if (view) {
    const max = Math.max(0, viewLines().length - (H - 1));
    if (k === "q" || k === "\x1b" || (k === "h" && view.help)) view = null;
    else if (down) view.top = Math.min(max, view.top + 1);
    else if (up) view.top = Math.max(0, view.top - 1);
    else if (k === " ") view.top = Math.min(max, view.top + H - 2);
    else if (k === "o" && view.it && view.it.k !== "H") openEditor(view.it);
    return draw();
  }
  const files = focus === "files", it = files ? items[sel] : commits[hsel];
  if (k === "q" || k === "\x03") return quit();
  if (k === "h") view = { help: true, top: 0 };
  else if (k === "\t") focus = files ? "hist" : "files";
  else if (down || up) {
    const d = down ? 1 : -1;
    if (files) sel = Math.max(0, Math.min(sel + d, items.length - 1));
    else hsel = Math.max(0, Math.min(hsel + d, commits.length - 1));
  }
  else if (k === "\r" && it) view = { raw: diffOf(it), top: 0, it };
  else if (k === "o" && files && it) openEditor(it);
  draw();
}

process.stdout.write("\x1b[?1049h\x1b[?25l" + MOUSE_ON);
process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", feed); // a chunk can hold several keys, or a mouse event split in two
process.stdin.on("end", quit);
process.on("SIGINT", quit);
process.on("SIGTERM", quit);
process.stdout.on("resize", () => { lastFrame = ""; draw(); });
setInterval(() => { if (!view) { follow(); load(); draw(); } }, 3000);
load(); draw();
