# Station

Wingman widgets for the station: an Android phone used as a desk display with [PhoneBox](https://github.com/ersinkoc/phonebox), used as it comes without changes. The station is another client of the Wingman API, like Minima: it only shows data from the API and has no logic of its own. Design notes live in [docs/STATION.md](../../docs/STATION.md).

## How it works

Each `.html` file is the body of a PhoneBox **Custom HTML** widget (inline mode). Wingman does not build or serve these files; you paste them into PhoneBox by hand.

- PhoneBox runs the HTML in a sandboxed iframe (origin `null`) and adds its own prelude, so files contain only `<style>`, markup and `<script>`, with no `<html>` or `<head>`.
- The widget calls the production API directly from the phone with `fetch`. Wingman allows CORS for `Origin: null` on `GET /api/*` only (not `/api/admin/*`).
- `window.phonebox` is available inside the widget: `on(kind, fn)`, `data`, `goto(page)` and `run(shortcut, number?)`.
- The widget polls the API on its own; there is no push.

## Files

| File | Purpose |
| --- | --- |
| `tasks.html` | Short task list from `GET /api/tasks?view=now`. Read-only. |
| `playground.html` | Test bench for what a widget can do: PhoneBox data, page and shortcut calls, API calls, sound, vibration and storage. |

## Usage

1. Create a token with `source=station` and keep it as `STATION_TOKEN` in `.env`.
2. Make a local copy with the token filled in (`*.local.html` is ignored by git):

   ```bash
   sed "s/__STATION_TOKEN__/$(grep ^STATION_TOKEN .env | cut -d= -f2)/" clients/station/tasks.html > clients/station/tasks.local.html
   ```

3. In the PhoneBox agent settings (http://127.0.0.1:8765), add a Custom HTML widget and paste the local copy into its HTML field.

Tokens do not expire. Never commit a `.local.html` file; if a token leaks, rotate `SERVER_SECRET`.
