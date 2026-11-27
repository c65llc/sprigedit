#!/usr/bin/env python3
"""Refuse a cargo config outside the repo that changes the wasm build profile.

Cargo merges .cargo/config.toml from the working directory and every ancestor,
plus $CARGO_HOME/config.toml, and a [profile] table there outranks Cargo.toml.
That is per-machine state, so it makes the committed wasm artifacts depend on
whose Mac built them (2026-10-05: one build-override line on one laptop read as
drift on unmodified main). The Makefile neutralises the keys listed in
NEUTRALISED through the environment; any other profile key is refused here
with the file that sets it, rather than surfacing later as a byte diff.

Usage: check-cargo-profile-config.py <repo-root> <cargo-home>
"""
import re
import sys
from pathlib import Path

try:
    import tomllib  # 3.11+
except ImportError:  # macOS's own /usr/bin/python3 is 3.9
    tomllib = None

# Keys under [profile.release] that WASM_BUILD_ENV pins, so a config may set them.
NEUTRALISED = {(("build-override",), "debug")}


def config_files(repo, cargo_home):
    """The cargo config files a build in `repo` reads, minus the repo's own."""
    seen = []
    for directory in [repo, *repo.parents]:
        if directory == repo:
            continue  # the repo's own .cargo/ is committed, so it is the same everywhere
        for name in ("config.toml", "config"):
            path = directory / ".cargo" / name
            if path.is_file():
                seen.append(path)
    for name in ("config.toml", "config"):
        path = cargo_home / name
        if path.is_file() and path not in seen:
            seen.append(path)
    return seen


def offending_keys(release, prefix=()):
    """Yield dotted [profile.release] keys that are not neutralised."""
    for key, value in release.items():
        if isinstance(value, dict):
            yield from offending_keys(value, prefix + (key,))
        elif (prefix, key) not in NEUTRALISED:
            yield ".".join(("profile", "release") + prefix + (key,))


def release_profile(text):
    """The [profile.release] table of a cargo config, as nested dicts."""
    if tomllib:
        return tomllib.loads(text).get("profile", {}).get("release", {})
    # Fallback: [a.b.c] headers and `key = value` lines, which is all cargo
    # profile tables use in practice. Dotted keys and inline tables are rare
    # enough here that a miss only means a later, louder byte diff.
    release, table = {}, None
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        header = re.fullmatch(r"\[\s*([^\[\]]+?)\s*\]", line)
        if header:
            parts = [part.strip().strip('"') for part in header.group(1).split(".")]
            table = None
            if parts[:2] == ["profile", "release"]:
                table = release
                for part in parts[2:]:
                    table = table.setdefault(part, {})
        elif table is not None and "=" in line:
            table[line.split("=", 1)[0].strip().strip('"')] = line.split("=", 1)[1].strip()
    return release


def main():
    repo, cargo_home = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).expanduser()
    problems = []
    for path in config_files(repo, cargo_home):
        try:
            release = release_profile(path.read_text())
        except ValueError as error:  # tomllib.TOMLDecodeError
            problems.append(f"{path}: not valid TOML ({error})")
            continue
        problems += [f"{path}: {key}" for key in offending_keys(release)]
    if problems:
        print("❌ a cargo config outside the repo changes the wasm build profile, so this host "
              "would build different bytes from identical source:", file=sys.stderr)
        for problem in problems:
            print(f"   {problem}", file=sys.stderr)
        print("   Remove them, or move them to [profile.dev]; the wasm build reads only release.",
              file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
