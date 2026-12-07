# gitside

A small git side pane for [Rex](https://www.superlogical.com/rex). It's one Node script (`gitside.js`) with no dependencies and nothing to build.

![gitside: browsing changes and opening diffs](docs/demo.gif)

The top half lists uncommitted files, grouped as staged, changed, and untracked. The bottom half shows the commit history. Press Enter on either one to open a diff with line numbers.

## Requirements

- [Rex](https://www.superlogical.com/rex)
- Node.js 18 or newer
- git
- `rex` on the `PATH` of the shell the pane runs in. gitside uses it to follow the pane next to it and to open your editor.

## Install with your agent

Paste this into Claude Code, Codex, or whichever coding agent you use:

```text
Install gitside, a git side pane for the Rex terminal: https://github.com/arthurdorigueto/gitside

1. Check that `node` (18 or newer), `git`, and `rex` are on the PATH. If any are missing, stop and tell me.
2. Clone the repo to ~/.local/share/gitside, or `git pull` there if it is already cloned.
3. Find my Rex config directory: the directory of $REX_CONFIG if set, else $XDG_CONFIG_HOME/rex,
   else ~/.config/rex. Create it if needed.
4. Symlink ~/.local/share/gitside/gitside.js to gitside.js in that directory. If a gitside.js is
   already there, replace it.
5. Append the contents of init.lua.example to init.lua in that directory. Skip this if init.lua already
   defines a `gitside_pane` action. If it already binds cmd+shift+g, ask me which key to use instead.
6. Run `rex config check`, then `rex config reload`, and confirm `rex actions` lists `gitside_pane`.
7. Tell me how to open it: the keybinding, or "Git: open side pane" from the action list.
```

If you use a fork, change the URL in the first line.

## Install by hand

```sh
git clone https://github.com/arthurdorigueto/gitside.git
mkdir -p ~/.config/rex
ln -s "$PWD/gitside/gitside.js" ~/.config/rex/gitside.js
```

Because this is a symlink, `git pull` (on this repo or your fork) updates the pane you run. Use `cp` if you'd rather have a fixed copy.

Next, add the contents of [`init.lua.example`](init.lua.example) to your `~/.config/rex/init.lua` and run `rex config reload`. This adds an action called **Git: open side pane**, bound to `cmd+shift+g`. It opens gitside beside the focused pane, in that pane's directory.

You can also run it by hand inside any repo:

```sh
node gitside.js [DIR]
```

## Keys

| Key | Action |
|---|---|
| `Tab` | Move the cursor between the top and bottom halves |
| `j` / `k` (or arrow keys) | Move the cursor |
| `Enter` | Open the diff of the file or commit (`j`/`k` scroll, `Space` pages, `o` opens the file, `q` goes back) |
| `o` | Open the file in your editor at the first changed line (top half) |
| `h` | Show the help, with every key explained |
| `q` | Quit |
| Wheel | Scroll the half under the pointer, without focusing the pane (and the diff when one is open) |
| Click | Put the cursor on the file or commit under the pointer |
| Shift-drag | Select text in the pane |

## Opened from the Rex action

The action passes the ID of the pane next to gitside in `REX_GITSIDE_ANCHOR`. With that, gitside:

- follows that pane's working directory, checking every 3 seconds. It switches repos when you `cd` and shows "not a git repo" when you leave one.
- knows where to open a terminal editor when you press `o`: in a new pane beside that one.
- turns on mouse reporting, so the wheel scrolls the half under the pointer even while another pane has the keyboard focus. A plain drag therefore goes to gitside (it clicks); hold Shift to select text.

If you run gitside by hand, neither of these happens. It stays on the repo it started in, and `o` only works with VS Code, Cursor, and VSCodium.

## Editor

`o` uses `$VISUAL`, then `$EDITOR`, then `vi`. Rex starts the pane without your shell's interactive config, so if you set these only in `~/.zshrc` (or similar), gitside asks an interactive shell for them the first time it needs them (pressing `o` or opening the help).

- VS Code, Cursor, and VSCodium open in their own window. A `--wait` flag is ignored.
- Terminal editors open in a new pane beside the anchor pane.
- Line jumps are supported for VS Code, Cursor, VSCodium, Helix, vi/vim/nvim, nano, emacs, and micro. Other editors open the file at the top.

## Notes

- Some Rex versions ignore `ratio` when splitting, so the pane may open at 50/50. Drag the border to resize it.
- The author column only appears when the loaded commits (the last 300) have more than one author.
- Everything refreshes every 3 seconds. gitside only redraws when the output changes, so it doesn't flicker.
- The wheel moves one row per tick, like `j`/`k`. It moves the cursor to the half it scrolls, so you can see where it went.

## Hacking

All of the code is in `gitside.js`, divided into sections: git parsers, state, drawing, diff view, actions, Rex integration, and input. Some places to start:

- **Keys:** `key()`, near the bottom.
- **Colours:** the `c`, `TYPE_COLOR`, `BG`, and `MARK` constants.
- **History length:** the `-n 300` in `loadHistory()`.
- **Refresh interval:** the `setInterval` on the last lines.
- **Keybinding or split direction:** `init.lua.example`.

## License

[MIT](LICENSE)
