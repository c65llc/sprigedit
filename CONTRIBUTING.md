# Contributing to Sprig Edit

Thank you for looking. This file says what happens to a contribution, how to
build and check one, and how to read the code's history.

## What happens to your contribution

Sprig Edit is published under the GNU Affero General Public License v3.0
(`AGPL-3.0-only`; see `LICENSE`). C65 LLC, which maintains it, **also ships
this code, including code contributed here, in its own closed-source
products.**

To make that possible, C65 LLC will ask every contributor to sign a
contributor licence agreement before a pull request is merged. The agreement
is not published yet. Until it is, you are welcome to open issues and pull
requests, but a pull request cannot be merged, and you should not assume what
its terms will be. Read it when it is published, before you sign.

## Building

The prerequisites and the commands are in the README's
[Building](README.md#building) section. In short:

```sh
pnpm install --frozen-lockfile
make ci        # every check except the demo's end-to-end tests
make help      # the other targets
```

`make ci` passes in full only on an Apple-silicon Mac, because its
`wasm-check` step does (see below). On any other host, run the other targets
it lists and leave `wasm-check` to CI.

A change to TypeScript alone needs only Node 24 and pnpm 9 (`make node` then
`make node-check`). A change to `crates/amicus-editor` needs rustup as well.

### The committed wasm artifact

The packages load the Rust core from `packages/editor-wasm/pkg`, which is
committed. If you change the crate, rebuild it with `make wasm-editor` and
commit `pkg/` in the same pull request.

`make wasm-check` compares those bytes with a fresh build, and the bytes only
agree on an Apple-silicon Mac (`aarch64-apple-darwin`). On any other host it
reports drift for an unchanged tree. If you are not on Apple silicon:

1. commit the artifact your machine builds, and say in the pull request that
   it needs regenerating;
2. CI's `wasm-check` job will fail and attach a `rebuilt-wasm-<commit>`
   artifact, where `<commit>` is your branch's head. It holds
   `rebuilt.patch`, built on an Apple-silicon runner, and `source.txt`, which
   names the commits and tools it was built from;
3. on a pull request, CI builds GitHub's merge of your branch into `main`, not
   your branch alone. Bring your branch up to date with `main` first (merge or
   rebase), and if that changed anything under `crates/` or `Cargo.lock`, push
   and use the patch from the new run;
4. download it, `git apply rebuilt.patch`, check that the diff touches only
   `packages/editor-wasm/pkg`, commit and push. The next run must pass.

`make wasm-hygiene` checks the committed artifact names no build machine, and
runs anywhere.

### The demo and its end-to-end tests

`apps/demo` runs the editor in React, Preact and Vue. `pnpm -F demo dev`
serves it; `pnpm -F demo test:e2e` tests it in Chromium. `make ci` does not
run those tests, but CI does.

## What CI runs

`.github/workflows/ci.yml` runs every check in `make ci`, plus the demo's
end-to-end tests, on GitHub-hosted runners: Linux for the scrub, the Rust
checks and the web packages, and an Apple-silicon macOS runner for
`make wasm-check`. It needs no secrets, so it runs the same on a pull request
from a fork. On a first contribution, GitHub may hold the workflow until a
maintainer approves it to run.

`make scrub` (in `make ci`) fails if a file holds a home-directory path, an
e-mail address that is not on `scripts/scrub-check.allow`, or anything
gitleaks reports as a secret. Use
`example.com` addresses in tests.

## Pull requests

- Keep one change to one pull request.
- Add a test that fails without your change.
- Run `make ci` (or the parts your change touches) before you push.
- Write commit messages as Conventional Commits, `type(scope): subject`, for example `fix(react): keep one ref handle`.
- UI changes: say which framework packages and browsers you tried.

## Issue numbers in the code

Comments and commit messages refer to issues by number, such as `(#2589)`.
Those numbers are from C65 LLC's private tracker, where this code was
developed before it was published. They are not issues in this repository,
and you cannot look them up. The comment around each one says what it needs
to say. New comments should refer to this repository's issues.
