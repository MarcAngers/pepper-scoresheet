# What to paste into Google Apps Script

The app runs on GAS, where **each page must be a single self-contained HTML
file** — there is no asset folder to point at. This folder holds those files,
built from the sources in `templates/` and `static/`.

| Paste | Into the GAS file named | Built from |
|---|---|---|
| [index.html](index.html) | `index` | `templates/host-index.html` + `static/styles.css` + `static/script.js` |
| [stats.html](stats.html) | `stats` | `templates/host-stats.html` + `static/stats.css` + `static/stats.js` |
| [../google-apps-script.js](../google-apps-script.js) | `Code.gs` | pasted verbatim — not generated |

The two HTML names have to match exactly: `doGet` asks for them by name with
`createTemplateFromFile('index')` and `createTemplateFromFile('stats')`.

## Regenerate first

```
python deploy/build.py
```

**The committed files are a build, so they are only as fresh as the last run.**
Nothing checks this for you — run the build before you paste, and commit what
it produces alongside the change that caused it.

The build fails loudly rather than producing a subtly broken page: it checks
that `stats.css` still lands after Bootstrap (its rules are meant to win the
cascade), that no `../static/` reference survived, that no viewport meta crept
in (`doGet` adds that with `addMetaTag`), and that neither JS file contains a
literal `</script>`, which would end the inlined block early and silently take
the rest of the page with it.

## Deploying

1. Paste the three files as above. `stats` may not exist yet — File → New →
   HTML file, named `stats`.
2. **Deploy → Manage deployments → pencil icon → Version: New version → Deploy.**
   Saving the editor changes nothing about what `/exec` serves; this step is
   what people miss. Keep the same deployment so the URL stays put — the public
   wrapper page frames it by URL.
3. Check `/exec?page=stats`. The tab should read "Pepper Stats Dashboard". If
   it says "Pepper Scorekeeper", `doGet` is still the old one and fell through
   to its default branch.

A note on what you will see: opening `/exec` directly shows Google's favicon,
not the app's. A GAS page renders inside Google's own outer page, whose tab
icon comes from `setFaviconUrl` and needs a publicly hosted URL, so the inlined
icon only shows through the wrapper. Same reason the "created by a Google Apps
Script user" banner is there and is not on the wrapper.
