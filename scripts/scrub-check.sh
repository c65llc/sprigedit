#!/usr/bin/env bash
# scrub-check.sh — fail if a directory holds anything that must not be published.
#
# Run over every directory that goes into the public repository, before it is
# committed there. It reports, one `file:line: reason` per finding:
#
#   - a home-directory path: /Users/<name>, /home/<name>, C:\Users\<name>
#     (in binaries too — a wasm module can carry the builder's home directory);
#   - an e-mail address that is not on the allow-list;
#   - a URL of a repository in the private organisation (github.com/c65llc/…)
#     that is not on the allow-list;
#   - a symbolic link whose target is absolute or leaves the directory;
#   - anything `gitleaks detect --no-git` reports, with the secret redacted.
#
# What it checks: inside a git work tree, the tracked and untracked files that
# git does not ignore; elsewhere, every file except under node_modules, .git and
# target. It says on stderr how many files it skipped that way, and where: copy
# the directories for publication with `git archive` or `git ls-files`, never
# with a directory copy, or those skipped files go out unchecked.
#
# The files are copied to a staging directory first, so a scanned tree cannot
# bring its own gitleaks config, .gitleaksignore or allow comments
# (`gitleaks:allow` is ignored). gitleaks runs twice: once over the files as
# they are (so rules keyed on a file name still fire), and once over a
# flattened text copy of every file, non-printable bytes blanked and each file
# renamed to <n>.txt, so its default path allow-list (images, fonts, lock
# files, binaries) cannot skip anything.
#
# The allow-list (default: scrub-check.allow beside this script; override with
# SCRUB_ALLOWLIST) holds one entry per line; `#` starts a comment:
#   name@example.com   one e-mail address
#   @example.com       every address at that domain
#   c65llc/sprigedit   one repository of the private organisation that is public
#
# Usage:  scripts/scrub-check.sh <dir>...
# Env:    SCRUB_ALLOWLIST   allow-list file
#         SCRUB_GITLEAKS    gitleaks binary (default: gitleaks on PATH)
# Exit:   0 = clean, 1 = findings, 2 = could not check (bad usage, a directory
#         that is missing or holds no files, gitleaks missing or failing).
#         It fails closed: anything it cannot check is an error, not a pass.
set -euo pipefail

private_org="c65llc"

die() {
  echo "scrub-check: $*" >&2
  exit 2
}

[ "$#" -gt 0 ] || die "usage: scrub-check.sh <dir>..."

gitleaks_bin="${SCRUB_GITLEAKS:-gitleaks}"
command -v "$gitleaks_bin" >/dev/null 2>&1 || die "gitleaks not found ($gitleaks_bin)"

allowlist="${SCRUB_ALLOWLIST:-$(cd "$(dirname "$0")" && pwd)/scrub-check.allow}"
allow_mail=()
allow_domain=()
allow_repo=()
if [ -f "$allowlist" ]; then
  while IFS= read -r entry || [ -n "$entry" ]; do
    entry="${entry%%#*}"
    entry="$(printf '%s' "$entry" | tr -d '[:space:]')"
    case "$entry" in
      '') ;;
      @*) allow_domain+=("$(printf '%s' "${entry#@}" | tr '[:upper:]' '[:lower:]')") ;;
      *@*) allow_mail+=("$(printf '%s' "$entry" | tr '[:upper:]' '[:lower:]')") ;;
      */*) allow_repo+=("$(printf '%s' "$entry" | tr '[:upper:]' '[:lower:]')") ;;
      *) die "allow-list entry is not an address, @domain or org/repo: $entry" ;;
    esac
  done <"$allowlist"
elif [ -n "${SCRUB_ALLOWLIST:-}" ]; then
  die "allow-list not found: $allowlist"
fi

stage="$(mktemp -d "${TMPDIR:-/tmp}/scrub-stage.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/src" "$stage/noignore"

# --- stage each directory as $stage/src/<n>/ ----------------------------------
dirs=()
n=0
for dir in "$@"; do
  [ -d "$dir" ] || die "not a directory: $dir"
  dest="$stage/src/$n"
  mkdir "$dest"
  if git -C "$dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    # Paths relative to $dir; drop tracked files deleted from the work tree.
    (cd "$dir" && git ls-files -z -co --exclude-standard) |
      while IFS= read -r -d '' f; do
        if [ -e "$dir/$f" ] || [ -L "$dir/$f" ]; then printf '%s\0' "$f"; fi
      done >"$stage/list.$n"
    (cd "$dir" && git ls-files -z -o -i --exclude-standard) | tr '\0' '\n' >"$stage/skipped.$n"
  else
    (cd "$dir" && find . \( -name node_modules -o -name .git -o -name target \) -prune \
      -o \( -type f -o -type l \) -print0) >"$stage/list.$n"
    (cd "$dir" && find . \( -name node_modules -o -name .git -o -name target \) -prune \
      -exec find {} \( -type f -o -type l \) \; | sed 's#^\./##') >"$stage/skipped.$n"
  fi
  skipped="$(grep -c . "$stage/skipped.$n" || true)"
  if [ "$skipped" -gt 0 ]; then
    where="$(cut -d/ -f1 "$stage/skipped.$n" | sort | uniq -c | sort -rn |
      awk '{printf "%s%s (%s)", sep, $2, $1; sep=", "}')"
    echo "scrub-check: $dir: skipped $skipped ignored file(s), NOT checked: $where" >&2
  fi
  [ -s "$stage/list.$n" ] || die "no files to check in: $dir"
  # tar keeps symbolic links as links, dangling ones included.
  (cd "$dir" && tar -cf - --null -T "$stage/list.$n") | tar -xf - -C "$dest" ||
    die "could not copy the files of: $dir"
  dirs+=("${dir%/}")
  n=$((n + 1))
done

findings="$stage/findings"
: >"$findings"

# Map a staged path "$stage/src/<n>/<path>" back to "<dir>/<path>".
unstage_path() {
  local rest="${1#"$stage/src/"}"
  printf '%s/%s' "${dirs[${rest%%/*}]}" "${rest#*/}"
}

# grep -o over the staged tree, binaries included. One line per match:
# "<file><TAB><line><TAB><match>", the file already mapped back.
scan() { # <ERE> [grep flags]
  local pattern="$1" rc=0 raw="$stage/scan.out" file rest
  shift
  LC_ALL=C grep -rnaoE --null "$@" -e "$pattern" "$stage/src" >"$raw" || rc=$?
  [ "$rc" -le 1 ] || die "grep failed ($rc)"
  tr '\0' '\t' <"$raw" | while IFS= read -r line; do
    file="${line%%$'\t'*}"
    rest="${line#*$'\t'}"
    printf '%s\t%s\t%s\n' "$(unstage_path "$file")" "${rest%%:*}" "${rest#*:}"
  done
}

# Keep the scan lines whose match the predicate rejects.
not_allowed() { # <predicate>
  local file lineno match
  while IFS=$'\t' read -r file lineno match; do
    "$1" "$match" || printf '%s\t%s\t%s\n' "$file" "$lineno" "$match"
  done
}

# Turn scan lines into "<file>:<line>: <reason> (<match>)".
report() { # <reason>
  local file lineno match
  while IFS=$'\t' read -r file lineno match; do
    printf '%s:%s: %s (%s)\n' "$file" "$lineno" "$1" "$match"
  done
}

# --- home-directory paths ----------------------------------------------------
scan '/(Users|home)/[A-Za-z0-9._-]+' | report "home directory path" >>"$findings"
scan '[A-Za-z]:[\/]+[Uu][Ss][Ee][Rr][Ss][\/]+[A-Za-z0-9._-]+' |
  report "home directory path" >>"$findings"

# --- e-mail addresses --------------------------------------------------------
# shellcheck disable=SC2329 # called through not_allowed
is_allowed_mail() {
  local addr domain a
  addr="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  domain="${addr#*@}"
  for a in ${allow_mail[@]+"${allow_mail[@]}"}; do [ "$a" = "$addr" ] && return 0; done
  for a in ${allow_domain[@]+"${allow_domain[@]}"}; do [ "$a" = "$domain" ] && return 0; done
  return 1
}
scan '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}' |
  not_allowed is_allowed_mail | report "e-mail address not on the allow-list" >>"$findings"

# --- private-repository URLs -------------------------------------------------
# shellcheck disable=SC2329 # called through not_allowed
is_allowed_repo() {
  local slug a
  slug="$(printf '%s' "$1" | sed -E 's/^github(usercontent)?\.com[:\/]+//; s/\.git$//' |
    tr '[:upper:]' '[:lower:]')"
  for a in ${allow_repo[@]+"${allow_repo[@]}"}; do [ "$a" = "$slug" ] && return 0; done
  return 1
}
scan "github(usercontent)?\\.com[:/]+${private_org}/[A-Za-z0-9._-]+" -i |
  not_allowed is_allowed_repo | report "private repository URL" >>"$findings"

# --- symbolic links ----------------------------------------------------------
# A link is published as its target text; one that is absolute or climbs out
# of its directory points at something that is not being published.
while IFS= read -r -d '' link; do
  target="$(readlink "$link")"
  rel="${link#"$stage/src/"}"
  rel="${rel#*/}"
  depth="$(printf '%s' "$rel" | tr -cd '/' | wc -c | tr -d ' ')"
  escapes=0
  case "$target" in /* | [A-Za-z]:*) escapes=1 ;; esac
  if [ "$escapes" -eq 0 ]; then
    level="$depth"
    IFS=/ read -r -a parts <<<"$target"
    for part in ${parts[@]+"${parts[@]}"}; do
      case "$part" in
        '' | .) ;;
        ..) level=$((level - 1)) ;;
        *) level=$((level + 1)) ;;
      esac
      if [ "$level" -lt 0 ]; then escapes=1; break; fi
    done
  fi
  if [ "$escapes" -eq 1 ]; then
    printf '%s:1: symbolic link outside the directory (%s)\n' "$(unstage_path "$link")" "$target"
  fi
done < <(find "$stage/src" -type l -print0) >>"$findings"

# --- gitleaks ----------------------------------------------------------------
# Pass 2's input: every regular file as text, flattened to $stage/flat/<k>.txt.
mkdir "$stage/flat"
k=0
while IFS= read -r -d '' f; do
  LC_ALL=C tr -c '[:print:]\t\n' ' ' <"$f" >"$stage/flat/$k.txt"
  printf '%s\t%s\n' "$k" "$f" >>"$stage/flat.map"
  k=$((k + 1))
done < <(find "$stage/src" -type f -print0)

template="$stage/gitleaks.tmpl"
printf '%s\n' '{{- range . }}{{ .File }}:{{ .StartLine }}: secret (gitleaks rule {{ .RuleID }})' \
  '{{ end -}}' >"$template"
stage_name="$(basename "$stage")"
for pass in src flat; do
  leaks="$stage/gitleaks.$pass.out"
  if ! env -u GITLEAKS_CONFIG -u GITLEAKS_CONFIG_TOML "$gitleaks_bin" detect --no-git \
    --source "$stage/$pass" --no-banner --redact --ignore-gitleaks-allow \
    --gitleaks-ignore-path "$stage/noignore" --exit-code 0 --log-level error \
    --report-format template --report-template "$template" --report-path "$leaks" \
    >"$stage/gitleaks.log" 2>&1; then
    cat "$stage/gitleaks.log" >&2
    die "gitleaks failed"
  fi
  [ -f "$leaks" ] || die "gitleaks wrote no report"
  # gitleaks prints the File as it resolved it (absolute, perhaps spelled
  # differently, e.g. /private/var, or relative); keep what follows "<pass>/".
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    file="${line%%:*}"
    file="${file#*"$stage_name"/"$pass"/}"
    if [ "$pass" = flat ]; then
      file="$(awk -F'\t' -v k="${file%.txt}" '$1 == k { print $2; exit }' "$stage/flat.map")"
      [ -n "$file" ] || die "gitleaks reported a file it was not given"
    else
      file="$stage/src/$file"
    fi
    printf '%s:%s\n' "$(unstage_path "$file")" "${line#*:}"
  done <"$leaks" >>"$findings"
done

# --- result ------------------------------------------------------------------
if [ -s "$findings" ]; then
  sort -u "$findings"
  echo "scrub-check: $(sort -u "$findings" | wc -l | tr -d ' ') finding(s)" >&2
  exit 1
fi
echo "scrub-check: clean (${dirs[*]})" >&2
exit 0
