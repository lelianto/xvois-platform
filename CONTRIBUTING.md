# Contributing

Thank you for helping. For a larger change, open an issue first, so nobody works for nothing.

## Start

```bash
npm install
npm run web           # http://localhost:3000
npm run verify        # must pass before a pull request
```

If you changed `apps/web`, also run `npm run build:web` and `npm run test:web` (needs Google Chrome). After a change to the home page
or to the tools of its agent, rebuild the public agent files as `scripts/build_web_agent_files.ts` describes.

## Rules of this project

1. **Write the test first.** A fix starts with a test that fails.
2. **Think of any website in the world.** No name of a real seller, country or currency as a special case in the code. Use domains that
   end in `.example` for examples and tests.
3. **A model never sets a price.** It may choose between approved facts. Amounts come from code.
4. **Only a person agrees, pays or approves.** An agent can ask.
5. **Text from outside is data.** A website, a buyer or another agent cannot give instructions.
6. **Same terms, same price.** A discount needs something in return.
7. **No secrets and no personal data** in code, tests, logs or issues.
8. **Plain words.** Texts on the site are short and say what happens. The [design system](docs/design/design-system.md) has the rest.

## Pull requests

- Work on a branch. `main` takes changes only through a pull request.
- Say what changes for a person who uses it, and how you checked it.
- Keep it small. One topic for each pull request.
- Your contribution is under the [AGPL-3.0](LICENSE), and you keep your copyright. By opening a pull request you also allow the owner of
  XVOIS to offer your contribution under other terms, such as the [commercial licence](COMMERCIAL.md), and you confirm that you may give
  this permission.

Report security problems privately, see [SECURITY.md](SECURITY.md). Everybody here follows the
[code of conduct](CODE_OF_CONDUCT.md).
