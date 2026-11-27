#!/usr/bin/env bash
# check-wasm-hygiene.sh — assert the COMMITTED wasm artifacts carry nothing about
# the machine that built them (#2601, closing out #2589/#2594).
#
# Why this exists, when `make wasm-check` already exists
#   `wasm-check` rebuilds each artifact and byte-compares it against what is
#   committed. That is the real gate and it is not going anywhere — but it can
#   only be run where the rebuild is expected to match: an `aarch64-apple-darwin`
#   host with the pinned toolchain. On a Windows or x86_64 host it reports drift
#   for EVERY artifact, always, which is not a signal; and it needs a full Rust +
#   wasm-pack toolchain and several minutes.
#
#   This one asks a different question — is the artifact FREE of the two things
#   that made two Apple-silicon Macs disagree? — and it answers it from the bytes
#   already in the repository, on any host, in about a second:
#
#     1. the builder's home directory. rustc records an absolute panic location
#        for every registry dependency, so `/Users/<you>/.cargo/registry/src/…`
#        used to land in the binary and two Macs whose accounts were named
#        differently emitted different bytes from identical source (#2594 cause
#        1). The Makefile's `--remap-path-prefix` maps CARGO_HOME to `/cargo`.
#     2. the `producers` custom section, which records the toolchain that built
#        the module — including the `walrus` version inside whatever
#        `wasm-bindgen-cli` the machine happened to install (#2594 cause 2). The
#        crates pass `--strip-producers` to wasm-opt.
#
#   Both fixes are one line each and neither is enforced by anything: append to
#   RUSTFLAGS instead of setting it, or add a wasm crate without the
#   wasm-opt metadata, and the gate goes back to comparing laptops — visible only
#   as a random red lane on a PR that changed none of it. Checked against the
#   pre-#2594 artifacts, this script fails on both causes.
#
# Usage:  scripts/check-wasm-hygiene.sh <artifact-name>…
#         (the Makefile passes `editor`, the one artifact in this repository)
#
# Exit: 0 = every artifact is clean and every crate declares the strip flags
#       1 = at least one artifact or crate is not
#       2 = a hard error (bad usage, missing file)
set -euo pipefail

if [ "$#" -eq 0 ]; then
	echo "usage: $0 <artifact-name>… (e.g. editor)" >&2
	exit 2
fi

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

# The strip flags the crate must declare, verbatim as the Makefile's comment and
# `crates/amicus-*/Cargo.toml` write them.
readonly WASM_OPT_ARGS='wasm-opt = ["-O", "--strip-producers"]'

# Absolute paths that identify a HOST, matched as FIXED strings — `.cargo/…` as a
# regex also matches `/cargo/…`, which is the opposite of what this asks. `/cargo/`
# itself is deliberately not in the list: that is what CARGO_HOME is remapped TO,
# so finding it is the fix working rather than the defect (the artifacts carry
# `/cargo/registry/src/index.crates.io-…/serde_json-1.0.151/src/error.rs` today,
# which is a panic location with no machine in it).
host_paths=('/Users/' '/home/' $'C:\\' '.cargo/registry')

failed=0

fail() {
	echo "❌ $*" >&2
	failed=1
}

for name in "$@"; do
	crate="crates/amicus-$name/Cargo.toml"
	# wasm-pack names the files after the crate, `-` as `_` (a-b -> a_b).
	blob="packages/$name-wasm/pkg/amicus_${name//-/_}_bg.wasm"

	if [ ! -f "$crate" ]; then
		echo "❌ $crate does not exist — is '$name' really a wasm artifact?" >&2
		exit 2
	fi
	if [ ! -f "$blob" ]; then
		echo "❌ $blob is missing — the committed artifact is part of the source tree" >&2
		exit 2
	fi

	if ! grep -qF "$WASM_OPT_ARGS" "$crate"; then
		fail "$crate does not declare $WASM_OPT_ARGS — its artifact will carry a
   \`producers\` section naming the toolchain that built it, so two machines with
   different wasm-bindgen-cli installs will disagree about bytes (#2594 cause 2)."
	fi

	if LC_ALL=C grep -aqF 'producers' "$blob"; then
		fail "$blob carries a \`producers\` section. It records the rustc / walrus /
   wasm-bindgen versions of the machine that built it, which is host state in a
   file the drift gate compares byte for byte (#2594 cause 2)."
	fi

	for path in "${host_paths[@]}"; do
		if LC_ALL=C grep -aqF -- "$path" "$blob"; then
			fail "$blob contains the absolute path fragment '$path'. That is the builder's
   own filesystem inside a committed artifact — the failure that made the Rust CI lane a
   coin flip between two Macs (#2594 cause 1). Check that WASM_RUSTFLAGS is SET
   rather than appended and that CARGO_HOME is what the remap names."
		fi
	done
done

if [ "$failed" -ne 0 ]; then
	echo "" >&2
	echo "The committed artifacts are only reproducible if they say nothing about" >&2
	echo "where they were built. See #2601 and the wasm section of the Makefile." >&2
	exit 1
fi

echo "✅ committed wasm artifacts name no host ($# checked: $*)"
