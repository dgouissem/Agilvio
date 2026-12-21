# Prompts: the master copy (US-504)

Every instruction the platform gives an AI provider lives here, one folder
per prompt and one file per version. Prompts are reviewed in pull requests
like code, and every AI request records the prompt id and version it used
(the `ai_requests` table), so an answer can always be traced to the exact
words that produced it.

## Rules

- Never edit a published version. To change a prompt, copy `vN.md` to
  `vN+1.md` and change the copy. The API uses the highest version; older
  versions stay so old requests remain explainable. A test fails when a
  version file changes after it was recorded in `versions.lock.json`
  (run `npm run prompts:lock` once the new version is reviewed).
- Front matter: `id` (the folder name), `version` (the file number),
  `purpose`, `description`, `maxOutputTokens`, and optionally `copilot`
  (`instructions` or `prompt`) to generate coding-tool files from it.
- Body: a `## system` section and, for prompts the platform sends, a
  `## user` section. `{{name}}` is filled in by the platform; a missing value
  is an error, never an empty string. `{{include:<id>}}` inserts the system
  section of the latest version of another prompt, so shared rules have one
  master copy (`house-rules`).
- Material written by people (item text) is always placed inside
  `<material>` tags in the user section and is treated as data, not as
  instructions.

## Coding-tool files

`npm run prompts:copilot` writes `generated/`: `copilot-instructions.md`
from the prompts marked `copilot: instructions`, and one `<id>.prompt.md`
per prompt marked `copilot: prompt`. Do not edit `generated/` by hand; a
test fails when it is out of date. US-705 publishes these files to a
project's repository.
