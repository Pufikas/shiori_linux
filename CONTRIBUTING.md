# Contributing to Shiori

Thanks for helping!

## Translations

Each language is one file in [`ui/locales`](ui/locales).

### Fix a language

Edit its file and open a pull request. You don't need to build the app for this.

### Add a language

1. Copy `ui/locales/en.json` to a new file named after the language code, for example `it.json`.
2. Set `name` to the language's own name (`Italiano`), and `flag` to a country code (`IT`).
3. Translate the **values**, never the keys. The keys are the English text the app looks for.
4. Keep `{name}`, `{time}` and other words in braces as they are: the app fills them in.
5. Add the flag as `ui/assets/flags/IT.png`. The current flags come from [osu-resources](https://github.com/ppy/osu-resources).
6. Add the file to the `FILES` list in [`src-tauri/src/lang.rs`](src-tauri/src/lang.rs), and update the count in `[(&str, &str); 14]`.
7. Add a row to the table in the README, with your name.

Untranslated keys fall back to English, so you can send a partial translation and finish it later.

## Pull requests

- One topic per pull request.
- Follow the style of the code around you. The code has no comments.
- Write interface text in English and add new strings to `ui/locales/en.json`.
- Run `npm test` and `cd src-tauri && cargo test` first. GitHub runs them too on every pull request.
- For interface changes, add a screenshot or a short video.
- Say what you tested.