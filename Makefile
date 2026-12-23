# Sprig Edit — build and check targets.
#
# Two toolchains: pnpm for packages/ (and apps/), cargo for crates/. The web
# packages consume the Rust core as the COMMITTED wasm artifact in
# packages/editor-wasm/pkg, so a JS-only contributor needs no Rust toolchain.
#
#   make ci           everything CI runs
#   make wasm-editor  rebuild the committed wasm artifact after a crate change

SHELL := /bin/bash

.DEFAULT_GOAL := help

.PHONY: help ci scrub fmt fmt-check lint test coverage node node-check \
        wasm-toolchain wasm-editor wasm-license wasm-hygiene wasm-check

help: ## List the targets
	@grep -E '^[a-zA-Z0-9_%-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

# ── Publication hygiene ──────────────────────────────────────────────────────

scrub: ## Fail if the repository holds a home path, an unlisted e-mail address, a private-repo URL or a secret
	@bash scripts/scrub-check.test.sh
	@bash scripts/scrub-check.sh .

# ── Rust core (crates/) ──────────────────────────────────────────────────────

fmt: ## Format the Rust core
	cargo fmt

fmt-check: ## cargo fmt --check
	cargo fmt --check

lint: fmt-check ## fmt --check + clippy with -D warnings for the default, wasm and ffi features
	cargo clippy -p amicus-editor --all-targets -- -D warnings
	cargo clippy -p amicus-editor --all-targets --features wasm -- -D warnings
	cargo clippy -p amicus-editor --all-targets --features ffi -- -D warnings

test: ## cargo test for the default, wasm and ffi features (doctests included)
	cargo test -p amicus-editor
	cargo test -p amicus-editor --features wasm
	cargo test -p amicus-editor --features ffi

# The line floor is the crate's measured coverage rounded DOWN to a whole
# percent (#1793). Raise it when coverage durably improves; never lower it to
# admit a regression. The run instruments the same three feature lanes as
# `test`, merged into one profile, so the wasm and ffi bindings are measured.
EDITOR_LINE_FLOOR := 96

# Pinned exactly, like wasm-pack: the floor above was measured with this
# version, and a newer one can count lines differently. Any other installed
# version (older or newer) is replaced with this one.
CARGO_LLVM_COV_VERSION := 0.9.1

coverage: ## Line coverage of amicus-editor over the default/wasm/ffi lanes, gated at EDITOR_LINE_FLOOR
	@rustup component list --installed 2>/dev/null | grep -q '^llvm-tools' || rustup component add llvm-tools-preview
	@cargo llvm-cov --version 2>/dev/null | grep -qx "cargo-llvm-cov $(CARGO_LLVM_COV_VERSION)" \
		|| cargo install cargo-llvm-cov --version "$(CARGO_LLVM_COV_VERSION)" --locked --force
	cargo llvm-cov clean --workspace
	cargo llvm-cov --no-report -p amicus-editor
	cargo llvm-cov --no-report -p amicus-editor --features wasm
	cargo llvm-cov --no-report -p amicus-editor --features ffi
	cargo llvm-cov report --summary-only --fail-under-lines $(EDITOR_LINE_FLOOR)

# ── Committed wasm artifact: crates/amicus-editor → packages/editor-wasm/pkg ──
#
# Pinned exactly (#1823): a floating wasm-pack changes wasm-bindgen codegen and
# flags the committed artifact as drifted with no source change. Bump
# deliberately and regenerate pkg/ in the same PR.
WASM_PACK_VERSION := 0.13.1

# wasm-pack shells out to a wasm-bindgen CLI. Left to itself it runs
# `cargo install wasm-bindgen-cli --version <v>` WITHOUT `--locked`, so the
# CLI's own dependency tree is resolved at install time — two machines that
# installed on different days get different `walrus` versions inside the same
# nominal wasm-bindgen. That difference reached the artifact through the
# `producers` section (#2589; the crate now strips it) and could in principle
# reach codegen, so pin the CLI itself: installed with `--locked`, it is the
# same binary everywhere. Read from Cargo.lock rather than restated here, so it
# cannot drift from the wasm-bindgen the crate actually links.
WASM_BINDGEN_VERSION := $(shell awk '/^name = "wasm-bindgen"$$/{f=1;next} f&&/^version = /{gsub(/"/,"",$$3);print $$3;exit}' Cargo.lock)

# Byte-reproducibility across machines (#2589). rustc records a panic location
# for every dependency, and for a REGISTRY dep that location is an absolute
# path under $(CARGO_HOME)/registry/src/. CARGO_HOME lives under $HOME, so the
# builder's account name lands in the binary, and two machines whose users are
# named differently emit different bytes from identical source and an
# identical toolchain. Workspace members are exempt because cargo passes those
# paths relative to the workspace root.
#
# Remap CARGO_HOME to a fixed stand-in so the path never enters the artifact.
# Set rather than appended: this gate compares bytes, so it must control the
# whole flag set — a stray RUSTFLAGS in the environment is itself drift.
WASM_CARGO_HOME := $(if $(CARGO_HOME),$(CARGO_HOME),$(HOME)/.cargo)
WASM_RUSTFLAGS  := --remap-path-prefix=$(WASM_CARGO_HOME)=/cargo
WASM_BINDGEN_ROOT := $(CURDIR)/target/wasm-bindgen-cli
# A personal ~/.cargo/config.toml applies to every build on the machine, and
# its [profile] tables outrank Cargo.toml's. One line —
# `[profile.release.build-override] debug = 1` — changes the metadata hash of
# every proc-macro and build script, which reorders the wasm: drift on an
# unmodified tree. An environment variable outranks a config file, so that key
# is pinned here. Only keys proven byte-identical to the default may be pinned:
# cargo hashes an explicit `codegen-units = 16` differently from the unset
# default, so pinning "the defaults" is itself drift. Every other profile key
# is refused by scripts/check-cargo-profile-config.py instead.
WASM_BUILD_ENV   = PATH="$(WASM_BINDGEN_ROOT)/bin:$$PATH" RUSTFLAGS="$(WASM_RUSTFLAGS)" CARGO_INCREMENTAL=0 \
	CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_DEBUG=0

wasm-toolchain: ## Ensure the wasm32 target, the PINNED wasm-pack ($(WASM_PACK_VERSION)) and the locked wasm-bindgen CLI
	@command -v rustup >/dev/null 2>&1 || { echo "❌ rustup not found — install it from https://rustup.rs"; exit 1; }
	@rustup target list --installed 2>/dev/null | grep -qx wasm32-unknown-unknown || rustup target add wasm32-unknown-unknown
	@python3 scripts/check-cargo-profile-config.py "$(CURDIR)" "$(WASM_CARGO_HOME)"
	@wasm-pack --version 2>/dev/null | grep -qx "wasm-pack $(WASM_PACK_VERSION)" \
		|| cargo install wasm-pack --version "$(WASM_PACK_VERSION)" --locked --force
	@# A matching CLI version alone does not certify a locked install or its
	@# compiler. Use a private install stamped with the exact pinned rustc.
	@test -n "$(WASM_BINDGEN_VERSION)" || { echo "❌ could not read wasm-bindgen version from Cargo.lock"; exit 1; }
	@set -e; expected="$$(rustc -vV)"; stamp="$(WASM_BINDGEN_ROOT)/toolchain.txt"; \
	if "$(WASM_BINDGEN_ROOT)/bin/wasm-bindgen" --version 2>/dev/null | grep -qx "wasm-bindgen $(WASM_BINDGEN_VERSION)" \
		&& printf '%s\n' "$$expected" | cmp -s - "$$stamp"; then :; \
	else \
		cargo install wasm-bindgen-cli --version "$(WASM_BINDGEN_VERSION)" --locked --force --root "$(WASM_BINDGEN_ROOT)"; \
		printf '%s\n' "$$expected" > "$$stamp"; \
	fi

wasm-editor: wasm-toolchain ## Rebuild the committed @sprigedit/editor-wasm artifact from crates/amicus-editor (web target)
	$(WASM_BUILD_ENV) wasm-pack build crates/amicus-editor -t web --out-dir "$(CURDIR)/packages/editor-wasm/pkg" -- --features wasm
	@rm -f packages/editor-wasm/pkg/.gitignore   # wasm-pack writes `*`; the artifact is committed
	@echo "✅ @sprigedit/editor-wasm rebuilt — commit packages/editor-wasm/pkg if it changed"

# wasm-check compares the four generated code files, not pkg/package.json,
# which wasm-pack writes from the crate's Cargo.toml. Check its licence here.
wasm-license: ## Verify packages/editor-wasm/pkg/package.json declares AGPL-3.0-only
	@node -e 'const p = require("./packages/editor-wasm/pkg/package.json"); if (p.license !== "AGPL-3.0-only") { console.error("❌ packages/editor-wasm/pkg/package.json declares license " + JSON.stringify(p.license) + ", not \"AGPL-3.0-only\" — run make wasm-editor and commit pkg/"); process.exit(1); } console.log("✅ packages/editor-wasm/pkg/package.json declares AGPL-3.0-only")'

# The cheap half of the gate (#2601): does the committed artifact name the
# machine that built it? Answerable from the committed files alone, on any
# host, with no toolchain.
wasm-hygiene: ## Verify the committed wasm artifact names no build host — runs on ANY host, no toolchain
	@scripts/check-wasm-hygiene.sh editor

# The byte half: rebuild and compare. It only agrees with CI on an
# aarch64-apple-darwin host; elsewhere every byte differs and that is not a
# signal. To reproduce a CI drift failure locally you may need `cargo clean`
# first — a warm target/ can mask the drift.
wasm-check: wasm-toolchain ## Verify the committed wasm artifact matches crate source (THE drift gate)
	@# The hygiene check runs FIRST and against what is COMMITTED: if the artifact
	@# carries a host path or a producers section, the byte comparison below is
	@# comparing laptops and its verdict means nothing either way (#2601).
	@scripts/check-wasm-hygiene.sh editor
	@set -e; \
	$(WASM_BUILD_ENV) wasm-pack build crates/amicus-editor -t web --out-dir "$(CURDIR)/packages/editor-wasm/pkg" -- --features wasm; \
	rm -f packages/editor-wasm/pkg/.gitignore; \
	git diff --exit-code -- \
		packages/editor-wasm/pkg/amicus_editor.js \
		packages/editor-wasm/pkg/amicus_editor.d.ts \
		packages/editor-wasm/pkg/amicus_editor_bg.wasm \
		packages/editor-wasm/pkg/amicus_editor_bg.wasm.d.ts || { \
			echo "❌ @sprigedit/editor-wasm drifted from crates/amicus-editor — commit the rebuilt packages/editor-wasm/pkg."; \
			echo "   (If CI reported drift you can't reproduce, run 'cargo clean' first: a warm target/ masks it.)"; \
			exit 1; }
	@echo "✅ committed wasm artifact matches crate source"

# ── TypeScript packages (packages/) ──────────────────────────────────────────

node: ## Install the JS dependencies from the lockfile
	pnpm install --frozen-lockfile

# The root scripts use `pnpm -r --if-present`, which skips a package without
# the script in silence; check-package-scripts.mjs fails first if one is
# missing. `test:coverage` runs the tests AND each package's coverage
# thresholds (its vitest.config.ts), so plain `test` is not run as well.
node-check: ## Package scripts present, then pnpm typecheck, lint, test:coverage and prettier --check
	node scripts/check-package-scripts.mjs
	pnpm run typecheck
	pnpm run lint
	pnpm run test:coverage
	pnpm -F sprig-edit run test
	pnpm -F sprig-edit run build
	pnpm run format:check

# ── Everything ───────────────────────────────────────────────────────────────

ci: scrub lint test coverage wasm-license wasm-check node-check ## Everything CI runs
	@echo "✅ ci complete (scrub + fmt + clippy + cargo test + coverage + wasm-license + wasm-check + typecheck/lint/test:coverage/format)"
