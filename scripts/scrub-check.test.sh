#!/usr/bin/env bash
# scrub-check.test.sh — tests for scrub-check.sh.
#
# Every seeded finding is assembled at run time, so this file itself passes the
# scrub check: it holds no home path, no address, no private-repo URL and no
# secret.
#
# Usage: scripts/scrub-check.test.sh      (exit 0 = all pass)
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
check="$here/scrub-check.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

failures=0
pass() { printf 'ok   %s\n' "$1"; }
fail() {
  printf 'FAIL %s\n' "$1"
  failures=$((failures + 1))
}

# Run the check; leaves its exit code in $rc and its combined output in $out.
run() {
  out="$("$check" "$@" 2>&1)"
  rc=$?
}

expect_line() { # <name> <exact line>
  if printf '%s\n' "$out" | grep -Fqx -- "$2"; then pass "$1"; else
    fail "$1 — wanted line: $2"
    printf '%s\n' "$out" | sed 's/^/      | /'
  fi
}

expect_rc() { # <exit code> <name>
  if [ "$rc" -eq "$1" ]; then pass "$2"; else
    fail "$2 (got $rc)"
    printf '%s\n' "$out" | sed 's/^/      | /'
  fi
}

expect_absent() { # <name> <substring>
  if printf '%s\n' "$out" | grep -Fq -- "$2"; then fail "$1 — output contains: $2"; else pass "$1"; fi
}

# --- the pieces of each finding, never written out whole ---------------------
mac_home="/Use""rs/alice"
win_home="C:\\Use""rs\\bob"
linux_home="/ho""me/carol"
bad_mail="dave""@corp-mail"".net"
ok_mail="someone""@example"".com"
ok_domain_mail="anyone""@example"".org"
priv_url="https://github"".com/c65llc/""private-repo"
priv_ssh="git""@github"".com:c65llc/""other-private-repo.git"
pub_url="https://github"".com/c65llc/""sprigedit"
token_body="$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 36)"
token="gh""p_${token_body}"

allow="$work/allow"
{
  echo "# comment lines and blanks are ignored"
  echo
  echo "$ok_mail"
  echo "@example.org"
  echo "c65llc/sprigedit"
} >"$allow"
export SCRUB_ALLOWLIST="$allow"

# --- usage and fail-closed ---------------------------------------------------
run
expect_rc 2 "no arguments exits 2"

run "$work/does-not-exist"
expect_rc 2 "missing directory exits 2"
expect_line "missing directory is named" "scrub-check: not a directory: $work/does-not-exist"

mkdir -p "$work/empty/sub" "$work/onlyignored/node_modules"
echo "x" >"$work/onlyignored/node_modules/a.js"
run "$work/empty"
expect_rc 2 "empty directory exits 2"
expect_line "empty directory is named" "scrub-check: no files to check in: $work/empty"
run "$work/onlyignored"
expect_rc 2 "directory of only ignored files exits 2"

mkdir -p "$work/clean"
printf 'export const answer = 42;\n' >"$work/clean/a.ts"
out="$(SCRUB_GITLEAKS="$work/no-such-gitleaks" "$check" "$work/clean" 2>&1)"
rc=$?
expect_rc 2 "missing gitleaks exits 2"
expect_line "missing gitleaks is named" "scrub-check: gitleaks not found ($work/no-such-gitleaks)"

# --- a clean tree passes -----------------------------------------------------
mkdir -p "$work/clean/docs"
{
  echo "Mail $ok_mail or $ok_domain_mail."
  echo "Source: $pub_url"
  echo "A placeholder path: /Users/<you>/project"
} >"$work/clean/docs/README.md"
run "$work/clean"
expect_rc 0 "clean tree exits 0"

# --- a dirty tree fails and names every finding ------------------------------
d="$work/dirty"
mkdir -p "$d/src" "$d/node_modules/dep" "$d/bin"
{
  echo "// line 1"
  echo "const p = '$mac_home/notes.md';"
  printf '%s\n' "const w = '$win_home\\notes.md';"
  echo "const l = '$linux_home/notes.md';"
} >"$d/src/paths.ts"
{
  echo "Ask $bad_mail about it."
  echo "Or $ok_mail, who is allowed."
  echo "See $priv_url/issues/1"
  echo "Clone $priv_ssh"
  echo "Public: $pub_url"
} >"$d/NOTES.md"
printf 'line one\nconst token = "%s";\n' "$token" >"$d/src/config.js"
printf '\000\001wasm%s/.cargo/registry/src/x.rs\000' "$mac_home" >"$d/bin/module.wasm"
echo "const p = '$mac_home/ignored';" >"$d/node_modules/dep/index.js"
# File types gitleaks' default path allow-list skips, and a binary.
printf '<svg xmlns="x">\n<!-- %s -->\n</svg>\n' "$token" >"$d/src/icon.svg"
printf 'lockfileVersion: 9.0\n  token: %s\n' "$token" >"$d/pnpm-lock.yaml"
printf '\211PNG\r\n\032\n\000\000%s\000' "$token" >"$d/bin/image.png"
# Symbolic links: two that leave the directory, one that stays inside.
ln -s /etc/hosts "$d/src/abs-link"
ln -s ../../outside.txt "$d/src/up-link"
ln -s paths.ts "$d/src/ok-link"

run "$d"
expect_rc 1 "dirty tree exits 1"
expect_line "mac home path" "$d/src/paths.ts:2: home directory path ($mac_home)"
expect_line "windows home path" "$d/src/paths.ts:3: home directory path ($win_home)"
expect_line "linux home path" "$d/src/paths.ts:4: home directory path ($linux_home)"
expect_line "home path inside a binary" "$d/bin/module.wasm:1: home directory path ($mac_home)"
expect_line "e-mail address" "$d/NOTES.md:1: e-mail address not on the allow-list ($bad_mail)"
expect_line "private repo URL" "$d/NOTES.md:3: private repository URL (${priv_url#https://})"
expect_line "private repo over ssh" "$d/NOTES.md:4: private repository URL (${priv_ssh#git@})"
expect_line "gitleaks finding" "$d/src/config.js:2: secret (gitleaks rule github-pat)"
expect_line "secret in an .svg" "$d/src/icon.svg:2: secret (gitleaks rule github-pat)"
expect_line "secret in pnpm-lock.yaml" "$d/pnpm-lock.yaml:2: secret (gitleaks rule github-pat)"
expect_line "secret in a binary" "$d/bin/image.png:3: secret (gitleaks rule github-pat)"
expect_line "absolute symlink" "$d/src/abs-link:1: symbolic link outside the directory (/etc/hosts)"
expect_line "escaping symlink" "$d/src/up-link:1: symbolic link outside the directory (../../outside.txt)"
expect_absent "inside symlink is not reported" "ok-link"
expect_line "skipped files are counted" "scrub-check: $d: skipped 1 ignored file(s), NOT checked: node_modules (1)"
expect_absent "allow-listed address is not reported" "$ok_mail"
expect_absent "public repo is not reported" "c65llc/sprigedit"
expect_absent "node_modules is skipped" "$mac_home/ignored"
expect_absent "secret value is never printed" "$token_body"
expect_absent "staging path never leaks" "scrub-stage"

# --- several directories, one of them clean ----------------------------------
run "$work/clean" "$d"
expect_rc 1 "clean + dirty exits 1"
expect_line "second directory is mapped back" "$d/NOTES.md:1: e-mail address not on the allow-list ($bad_mail)"

# --- inside a git work tree, ignored files are skipped -----------------------
g="$work/repo"
mkdir -p "$g/pkg/dist"
git -C "$g" init -q
echo "dist/" >"$g/pkg/.gitignore"
echo "export {};" >"$g/pkg/index.ts"
echo "Ask $bad_mail." >"$g/pkg/dist/out.js"
run "$g/pkg"
expect_rc 0 "git-ignored file is skipped"
expect_line "git-ignored files are counted" "scrub-check: $g/pkg: skipped 1 ignored file(s), NOT checked: dist (1)"

if [ "$failures" -eq 0 ]; then
  echo "scrub-check.test: all passed"
  exit 0
fi
echo "scrub-check.test: $failures failed"
exit 1
