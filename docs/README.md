# Zerospin docs

The docs app serves the developer documentation at <https://docs.zerospin.localhost/>.

## Content ownership

The Handbook explains concepts and runtime journeys for application developers
and maintainers, including ownership, durable state, handoffs and recovery.
Guides walk through tasks. Reference describes public APIs and configuration.
Use flat lowercase hyphenated `.md` filenames under the corresponding
`content/handbook/`, `content/guides/` or `content/reference/` directory.
Articles require nonempty `title`
and `description` plus numeric `order` frontmatter; the existing sections build
navigation automatically. Link between articles with `/handbook/...`,
`/guides/...` and `/reference/...` routes. `/docs` redirects to the quickstart.

Start with the [quickstart](content/guides/quickstart.md),
[session concepts](content/handbook/sessions-and-synchronization.md) or
[authored-behavior testing](content/guides/test-authored-behavior.md).
Keep implementation rationale next to the code and general documentation in
these articles. Keep package, example and test READMEs focused on local setup
and operation. Avoid module READMEs under `packages/*/src/`.

## Development

```sh
pnpm nx run docs:dev
```

Portless assigns the Next.js port and registers the docs on the shared HTTPS proxy.

## Build

```sh
pnpm nx run docs:build
```

## Preview

```sh
pnpm --filter docs preview
```

Serves Next on `PORT` or `12014`.

## Storybook

```sh
pnpm --filter docs storybook
```

Serves Storybook on `PORT` or `12020`.
