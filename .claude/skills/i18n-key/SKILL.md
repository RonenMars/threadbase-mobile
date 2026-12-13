---
name: i18n-key
description: Add, reword, rename or remove a translation key across en, he, ar and ru so the i18n gate passes. Use when UI copy changes, when lint reports i18next/no-literal-string, or when npm run test:i18n fails on missing, unused, drifted or untranslated keys.
---

# i18n-key

Copy lives in `locales/{en,he,ar,ru}/<namespace>.json`. English is the source; every key exists in all four.
`npm run test:i18n` is the gate, and it is a required check on `main`.

## Steps

1. **Pick the namespace** by reading `locales/en/`. Reuse an existing key when the meaning is the same.

2. **Edit all four locales in the same change.** Write a real translation for `he`, `ar` and `ru`.
   A value identical to English that reads as prose fails the untranslated check. A brand name or placeholder that is legitimately identical gets an entry in `locales/.identical-ok.json` with the reason as its value.

3. **Plurals take every form the language has.** For a counted string add each suffix:

   | Locale | Suffixes |
   |---|---|
   | `en` | `_one` `_other` |
   | `he` | `_one` `_two` `_other` |
   | `ru` | `_one` `_few` `_many` `_other` |
   | `ar` | `_zero` `_one` `_two` `_few` `_many` `_other` |

4. **Reference the key literally.** Call `t('namespace:key')` with a string literal at the presentation boundary; the extractor reads `t`, `*.t`, `tCommon`, `tPair`, `tSearch` and `tTerminal` (`i18next.config.js`).
   A key reached through a variable is invisible to it and is reported as unused. Map a finite set of values with an exhaustive `switch` of literal calls.

5. **Removing or renaming:** delete the old key from all four files and from every call site. A leftover is reported as unused.

6. **Run the gate.**

   ```bash
   npm run test:i18n
   ```

   It runs, in order: missing keys, unused keys, source freshness, untranslated values, iOS permission strings, then the `__tests__/i18n*` suites. Read the first failure; later stages do not run.

7. **Bless the hashes last.** The freshness stage fails on any added, changed or removed English value until the hash file is re-recorded:

   ```bash
   npm run i18n:bless
   ```

   Blessing states that `he`, `ar` and `ru` were re-read against the new English. Run it after step 2 is true for every key the check listed, then rerun step 6.

## Done when

- `npm run test:i18n` exits 0.
- `npx eslint --max-warnings=0 <touched files>` reports no `i18next/no-literal-string`.
- The commit holds the four locale files, `locales/.source-hashes.json` and the call sites together.

Adding a whole language is the `localize-language` skill.
