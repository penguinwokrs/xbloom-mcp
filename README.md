# xbloom-mcp

[![test](https://github.com/penguinwokrs/xbloom-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/penguinwokrs/xbloom-mcp/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A local [MCP](https://modelcontextprotocol.io) server that lets an AI agent such as Claude Code create, edit and delete **xBloom Studio** coffee and tea recipes on your own xBloom account.

You can paste a recipe, give a share link or describe what you want ("the recipe that won this year's championship", "15 g and 225 ml"). The agent maps it onto the machine's settings, fills the gaps from your defaults, asks about anything it can't fill and saves the recipe once you confirm. The recipe then shows up in the xBloom app.

> Unofficial. Not affiliated with or endorsed by xBloom.

- Runs on your machine over stdio. There is no hosted server, OAuth, database or SSE.
- Needs Node.js 22 or later. It has no npm dependencies.
- It talks only to `client-api.xbloom.com` and never follows redirects.
- It never writes your password to disk. The session token is kept with mode 600.

## Setup

```sh
git clone https://github.com/penguinwokrs/xbloom-mcp.git
cd xbloom-mcp

# Log in once. The password is read from the terminal without echo; only the session token is saved.
node src/server.js login

# Register with Claude Code for all your projects.
claude mcp add --scope user xbloom -- node "$PWD/src/server.js"
```

Start a new Claude Code session and check `/mcp`; `xbloom` should be listed as connected.

| Command | What it does |
|---|---|
| `node src/server.js login` | Logs in and saves the token |
| `node src/server.js status` | Shows whether a session is saved, without the token |
| `node src/server.js logout` | Deletes the token file |

The token usually lasts a long time. When it expires, the tools tell you to run `login` again. If you want the server to log in again by itself, you can give it `XBLOOM_EMAIL` and `XBLOOM_PASSWORD` instead. `claude mcp add -e` stores them in plain text in `~/.claude.json`.

## Usage

Ask the agent in plain words, or use the prompt:

```
/mcp__xbloom__new_recipe <recipe text, share link or description>
```

| You say | What happens |
|---|---|
| "Make a recipe with 15 g and 225 ml" | Everything else comes from your defaults |
| Paste a recipe | Cumulative weights ("to 120 g") and start times ("0:45 second pour") are converted as written |
| "Import this share link and lower the temperature by 2 °C" | `xbloom_fetch_shared_recipe`, then `xbloom_create_recipe` |
| "Show my xBloom recipes" / "Show the 4:6 recipe" | `xbloom_list_recipes` / `xbloom_get_recipe` |
| "Set the grind of the 4:6 recipe to 48" | `xbloom_edit_recipe` changes only that field |
| "Delete the rinse recipe" | Shows the recipe first and deletes it only after you confirm |

Before saving, the agent shows a summary and lists every value it filled in from your defaults (`assumed`).

## Defaults

Only the **dose** and the **water** are required. The water can be given as `total_water_ml`, as `ratio`, or as the pours. Everything else falls back to `${XDG_CONFIG_HOME:-~/.config}/xbloom-mcp/defaults.json`. Copy [`defaults.example.json`](defaults.example.json) there and edit it:

```json
{
  "cup_type": "omni",
  "grind_size": 50,
  "grind_rpm": 60,
  "temperature_c": 92,
  "pattern": "spiral",
  "flow_rate": 3.0,
  "pause_seconds": 0,
  "split": { "pours": 5, "pause_seconds": 15 }
}
```

- `split` sets how the total water is divided when no pours are given. Here it means 5 equal pours, with a 15 s pause after each pour except the last.
- Without a defaults file, `grind_size`, the temperature and the pours are required.
- The file is read on every call, so edits apply without restarting.
- A recipe without a name gets `<dose>g <water>ml`.
- If a pasted recipe gives the grind for another grinder (clicks or microns), the agent asks for the xBloom number instead of converting it.

## Tools

| Tool | What it does |
|---|---|
| `xbloom_recipe_spec` | Fields, active defaults, what is still required, machine limits |
| `xbloom_validate_recipe` | Checks a recipe without saving it. Returns `missing`, `errors`, `warnings`, `assumed` and a summary |
| `xbloom_create_recipe` | Saves a new recipe. Refused while anything is missing or invalid |
| `xbloom_list_recipes` | Lists your recipes with ids and share links |
| `xbloom_get_recipe` | Returns one recipe in full, in the shape create and edit take |
| `xbloom_edit_recipe` | Changes only the fields you pass. A new `pours` list replaces the old one; unmodelled fields are kept |
| `xbloom_delete_recipe` | First call shows the recipe and returns a one-time `confirm_code`. Deletes it only when called again with `confirm: true` and that code, within 10 minutes |
| `xbloom_fetch_shared_recipe` | Reads a `share-h5.xbloom.com` link, without login |
| `xbloom_auth_status` | Says whether a session is saved, without the token |

### Recipe fields

| Field | Notes |
|---|---|
| `name` | Defaults to `<dose>g <water>ml` |
| `cup_type` | `omni` (Omni dripper), `other`, `xpod`, `tea` |
| `dose_g` | **Required**. Whole grams only |
| `total_water_ml` / `ratio` | The water. Derived from the pours when those are given |
| `use_grinder` | `false` for a recipe that pours without grinding, such as a rinse |
| `grind_size`, `grind_rpm` | The xBloom grinder scale; rpm from 60 to 120 |
| `temperature_c` | For every pour that has none: 40–95, `RT` or `BP` |
| `pours[]` | `volume_ml` or `until_ml` (cumulative), whole ml (the last pour is adjusted); `temperature_c`; `pattern` (`centered` / `spiral` / `circular`); `flow_rate` (3.0–3.5 ml/s); `pause_seconds` or `start_s`; `agitate_before` / `agitate_after` |
| `bypass` | `{ volume_ml, temperature_c }`, water added after brewing |
| `color` | Card color, `#RRGGBB` |

### Limits

The limits come from two sources that do not fully agree: [xbloom-py](https://github.com/Alshekhi/xbloom-py)'s `spec.py` and [xbloom-agent](https://github.com/denull0/xbloom-agent)'s notes. A value outside both sources is an error. A value inside only one is a warning, so you can check it against the app. The disputed limits are:

- the grind scale: 1–80 or 40–120
- the dose for each cup type
- the longest pause: 59 or 255 s

Some rules were found on a live account rather than in either source, and are always errors:

- `dose_g` must be whole grams. The cloud refuses 17.5 g.
- Pours are whole ml, and they must add up to exactly `dose_g` × ratio, cut to whole ml. The cloud saves 30.9 ml pours, but the app then reports that the pour total and the ratio do not match.
- As in xBloom itself, the last pour takes up the difference, however many pours there are. Pours are cut to whole ml and the last pour is set so the total matches `total_water_ml`, the ratio, or the sum of the pours. For example, 7 × 30 ml at 18 g and 1:12 becomes 30 ml × 6 and 36 ml. The result lists the change under `assumed`.
- A difference of more than 5% of the total is an error rather than an adjustment, because the recipe was probably misread.

## Configuration

| Variable | Purpose |
|---|---|
| `XBLOOM_EMAIL`, `XBLOOM_PASSWORD` | Optional. Log in, and log in again when the token expires, without the `login` command |
| `XBLOOM_LANGUAGE` | Language of the server's error messages: `en` (default), `ja`, `ko`, `zh-cn`, `zh-tw`, `de`, `fr`, `ar` |
| `XBLOOM_TOKEN_FILE` | Use another token file. Default: `${XDG_DATA_HOME:-~/.local/share}/xbloom-mcp/token.json` |
| `XBLOOM_DEFAULTS_FILE` | Use another defaults file. Default: `${XDG_CONFIG_HOME:-~/.config}/xbloom-mcp/defaults.json` |

## Security

- **Network:** requests go only to `https://client-api.xbloom.com`. Redirects are refused and each request times out after 20 s. Share links are accepted only from `share-h5.xbloom.com`, and only their id is sent.
- **Credentials:** the password is read from the terminal without echo and sent only to the login endpoint. Only the session token is saved, in a 600 file inside a 700 directory. The file is written under a random temporary name that must not already exist, and the server refuses directories that other users can write to. No tool output or log contains the token.
- **Destructive actions:** delete takes two calls. The first shows the recipe and issues a one-time code; the second needs `confirm: true` and that code, so no single call can delete a recipe. Claude Code also asks before each tool call unless you allow it. Edits keep the stored values they don't change.
- **Untrusted text:** recipe names from share links are written by other people. The server strips control characters, limits names to 60 characters, and tells the agent to treat them as data.
- **Protocol:** stdout carries only JSON-RPC; messages go to stderr.

Report security issues privately through [GitHub security advisories](https://github.com/penguinwokrs/xbloom-mcp/security/advisories/new).

## Development

```sh
npm test   # node --test; needs no network or account
```

## 日本語

xBloom Studio のレシピを、Claude Code などの AI エージェントから作成・編集・削除するためのローカル MCP サーバーです。使えるのは自分の xBloom アカウントのレシピです。

- 使い方は、レシピを貼る、共有リンクを渡す、「15g 225ml で作って」と頼む、のどれでもかまいません。
- 足りない値は、既定値ファイル（`~/.config/xbloom-mcp/defaults.json`）から補われます。
- 補った値は、保存前の確認で一覧に表示されます。
- 必須なのは、豆の量と湯量だけです。
- 導入は「Setup」の 3 行です。パスワードは画面に表示されず、保存もされません。

## Credits

The cloud protocol is ported from [denull0/xbloom-agent](https://github.com/denull0/xbloom-agent). That covers the endpoints, the request fields and the RSA request encryption. The recipe limits, the expired-token codes and the share-id handling follow [Alshekhi/xbloom-py](https://github.com/Alshekhi/xbloom-py). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE) © 2026 penguinwokrs
