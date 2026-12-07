# open-workflow-definitions fixture (2b837f5)

Test-only copy of [open-workflow-definitions](https://github.com/ryo0221/open-workflow-definitions)
at commit `2b837f5c2326dba519745d5faddf8f44e8db3f7f` (MIT, see `LICENSE`), the first pinned commit whose check reads format 2
(acceptance `kind`/`performers`, `roles`, `separations`; OWD #35, #39–#41; phase `work`, OWD #47):

- `schema/definition.schema.json` — the format 1 and 2 schema
- `src/check.mjs`, `src/check.d.ts` — the definition check (`check.d.mts` is the same declaration, added here so TypeScript reads the `.mjs` import)
- `src/schema-validator.mjs` — the generated (bundled Ajv) schema validator `check.mjs` uses

The format 1 tests keep using `owd-446706b` with its published definitions. The format 2 tests
(`format2.test.ts`) check their sample with this copy. To update, copy the same files from a
newer commit and change the directory name and this note.
