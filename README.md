# xbloom-mcp

A local stdio [MCP](https://modelcontextprotocol.io) server for managing xBloom Studio recipes on your own xBloom cloud account. Paste a recipe, a share link or a description ("the recipe that won the 2026 championship"), and the agent maps it onto the machine's fields, asks you about anything missing, and saves it to your account. The recipe then shows up in the xBloom app.

- Runs on your machine over stdio. No hosted server, OAuth, database or SSE.
- Node.js 22 or later, no npm dependencies.
- The only host it talks to is `client-api.xbloom.com`, and it never follows redirects.
- Your password is never written to disk. The session token is kept in `${XDG_DATA_HOME:-~/.local/share}/xbloom-mcp/token.json` with mode 600, in a directory with mode 700.

Unofficial. Not affiliated with or endorsed by xBloom.

## Setup

```sh
git clone https://github.com/penguinwokrs/xbloom-mcp.git
cd xbloom-mcp

# Log in once. The password is read from the terminal without echo; only the token is saved.
node src/server.js login

# Register with Claude Code for all your projects.
claude mcp add --scope user xbloom -- node "$PWD/src/server.js"
```

Other commands: `node src/server.js status` shows whether a session is saved, without the token. `node src/server.js logout` deletes the token file.

The xBloom token usually lasts a long time. When it expires, the tools tell you to run `login` again. If you prefer automatic re-login, give the server `XBLOOM_EMAIL` and `XBLOOM_PASSWORD` as environment variables instead. Note that `claude mcp add -e` saves them in plain text in `~/.claude.json`.

| Variable | Purpose |
|---|---|
| `XBLOOM_EMAIL`, `XBLOOM_PASSWORD` | Optional. Log in, and log in again on expiry, without the `login` command |
| `XBLOOM_LANGUAGE` | Language of the server's error messages: `en` (default), `ja`, `ko`, `zh-cn`, `zh-tw`, `de`, `fr`, `ar` |
| `XBLOOM_TOKEN_FILE` | Use another token file path |

## Tools

| Tool | What it does |
|---|---|
| `xbloom_recipe_spec` | Fields, required values, defaults and machine limits |
| `xbloom_validate_recipe` | Checks a recipe without saving it. Returns `missing`, `errors`, `warnings`, `assumed` and a summary |
| `xbloom_create_recipe` | Saves a new recipe. Refused while anything is missing or invalid |
| `xbloom_list_recipes` | Lists your recipes with ids and share links |
| `xbloom_get_recipe` | Returns one recipe in full, in the same shape create and edit take |
| `xbloom_edit_recipe` | Changes only the fields you pass; a new `pours` list replaces the old one |
| `xbloom_delete_recipe` | Shows the recipe first; deletes it only with `confirm: true` |
| `xbloom_fetch_shared_recipe` | Reads a `share-h5.xbloom.com` link, without login |
| `xbloom_auth_status` | Says whether a session is saved, without the token |

There is also a prompt, `new_recipe`. In Claude Code it is `/mcp__xbloom__new_recipe <recipe text, link or description>`.

### Entering recipes the way they are written

- **Cumulative weights** ("pour to 50 g, then to 120 g ..."): give `until_ml` for every pour instead of `volume_ml`.
- **Start times** ("0:00 bloom, 0:45 second pour ..."): give `start_s` for every pour instead of `pause_seconds`. The server works out each pause as next start − this start − volume ÷ flow rate.
- **Ratio**: leave it out and it is derived from the pours and dose. If you give it, it must match them.
- **Temperature**: 40–95 °C, or `RT` or `BP`. A top-level `temperature_c` applies to every pour that has none of its own.
- **Grind size** is never guessed. A recipe written for another grinder has to be translated to the xBloom scale by you.

### Limits

The limits come from two sources that do not fully agree: [xbloom-py](https://github.com/Alshekhi/xbloom-py)'s `spec.py` and [xbloom-agent](https://github.com/denull0/xbloom-agent)'s notes. A value outside both sources is an error. A value inside only one is a warning, which you can check against the app. The disputed limits are:

- grind size (1–80 vs 40–120)
- dose per cup type
- the pause between pours (59 vs 255 s)

## Development

```sh
npm test   # node --test; no network, no account needed
```

## Credits

The cloud protocol (endpoints, request fields, RSA request encryption) is ported from [denull0/xbloom-agent](https://github.com/denull0/xbloom-agent), MIT per its README. The recipe limits, expired-token codes and share-id handling follow [Alshekhi/xbloom-py](https://github.com/Alshekhi/xbloom-py) (MIT). See [LICENSE](LICENSE) for their notices.

## License

MIT
