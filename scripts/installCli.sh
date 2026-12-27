#!/bin/bash
# Installs the Edge CLI from a GitHub release: no Node.js or npm needed.
# Run the copy the release carries, checked against its SHA256SUMS, never
# this file from a branch:
#
#   v=4.53.0
#   base=https://github.com/EdgeApp/edge-react-gui/releases/download/cli-v$v
#   curl -fsSLO "$base/install.sh" -O "$base/SHA256SUMS"
#   grep ' install.sh$' SHA256SUMS | shasum -a 256 -c - && bash install.sh --version "$v"
#
#   bash install.sh --version 4.53.1-dev-paul-cli   # a branch's development build, from its release
#   bash install.sh --version "$v" --user           # without sudo, under ~/.edge-cli/app and ~/.local/bin
#   bash install.sh uninstall                       # remove it; the CLI's data is kept
#
# A release is tagged cli-v<version> and carries a tarball for macOS on arm64
# and one for Linux on x64, install.sh and SHA256SUMS. A tarball holds a
# Node.js runtime and the CLI's package; the runtime's own npm then installs
# the package's dependencies from its lockfile. Without --version, the newest
# cli-v release is installed, skipping development versions
# (cli-v<version>-dev-<branch>, GitHub prereleases), which only --version
# installs. Other machines have no release yet, and the CLI cannot be
# installed from npm yet either.
#
# Releases come from EDGE_CLI_REPO, public, so no token is needed or looked
# for: the files come from the release's download links, and only finding
# the newest release asks GitHub's API. GITHUB_TOKEN, set by hand, is for a
# private EDGE_CLI_REPO; it is sent from a file only this user can read,
# never on curl's command line, where other users can see it.
# EDGE_CLI_RELEASE_DIR installs from a directory holding a release's files
# instead, as the Mason build does to test what it made.
#
# A system install (no --user) downloads, unpacks and installs the
# dependencies as the user running it, and uses sudo only to copy the
# result into place, owned by root, and to link it. Everyone can read and
# run it, whatever the caller's umask.
#
# Its Node.js runs from the work directory while it installs, so that is
# made where programs may run: under TMPDIR, else /var/tmp, else the home
# directory, when TMPDIR is mounted noexec.
set -euo pipefail

repo=${EDGE_CLI_REPO:-EdgeApp/edge-react-gui}
api=${EDGE_CLI_GITHUB_API:-https://api.github.com}
downloads=${EDGE_CLI_GITHUB_URL:-https://github.com}
release_dir=${EDGE_CLI_RELEASE_DIR:-}
version=''
user=0
uninstall=0
while [[ $# -gt 0 ]]; do
  case $1 in
    --version) version=${2:?--version needs a version}; shift 2 ;;
    --user) user=1; shift ;;
    uninstall) uninstall=1; shift ;;
    *) echo "install.sh: unknown option $1" >&2; exit 2 ;;
  esac
done
version=${version#cli-v}
version=${version#v}

fail() { echo "install.sh: $*" >&2; exit 1; }

case $(uname -s) in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail "the Edge CLI installs on macOS and Linux, not $(uname -s)" ;;
esac
case $(uname -m) in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) fail "unsupported CPU $(uname -m)" ;;
esac
platform=$os-$arch

if [[ $user == 1 ]]; then
  prefix=${EDGE_CLI_PREFIX:-$HOME/.edge-cli/app}
  bindir=${EDGE_CLI_BINDIR:-$HOME/.local/bin}
  as_root=()
  # ~/.edge-cli also holds the CLI's data, which must be private. One that
  # already exists keeps its mode, as the CLI itself leaves it.
  if [[ -z ${EDGE_CLI_PREFIX:-} && ! -d $HOME/.edge-cli ]]; then
    mkdir -m 700 "$HOME/.edge-cli"
  fi
else
  prefix=${EDGE_CLI_PREFIX:-/opt/edge-cli}
  bindir=${EDGE_CLI_BINDIR:-/usr/local/bin}
  # Every user runs it: a umask of 077 or 027 would leave it the caller's.
  umask 022
  # One sudo prompt, like Homebrew, unless already root or the prefix is writable.
  if [[ $(id -u) == 0 ]] || { mkdir -p "$prefix" 2>/dev/null && [[ -w $prefix ]]; }; then
    as_root=()
  else
    as_root=(sudo)
  fi
fi
admin() { ${as_root[@]+"${as_root[@]}"} "$@"; }

if [[ $uninstall == 1 ]]; then
  [[ -L $prefix/current ]] || fail "$prefix is not an Edge CLI install"
  admin rm -f "$bindir/edge-cli"
  admin rm -rf "$prefix"
  echo "Removed the Edge CLI from $prefix and $bindir/edge-cli; its data in ~/.edge-cli is kept."
  exit 0
fi

# Whether a program in the directory can run, which noexec forbids.
can_exec() {
  printf '#!/bin/sh\n' > "$1/exec-probe" && chmod 700 "$1/exec-probe" && "$1/exec-probe" 2>/dev/null
}
work=''
trap '[[ -z $work ]] || rm -rf "$work"' EXIT
for template in "${TMPDIR:-/tmp}/edge-cli-install.XXXXXX" /var/tmp/edge-cli-install.XXXXXX "${HOME:-}/.edge-cli-install.XXXXXX"; do
  candidate=$(mktemp -d "$template" 2>/dev/null) || continue
  if can_exec "$candidate"; then
    work=$candidate
    rm -f "$work/exec-probe"
    break
  fi
  rm -rf "$candidate"
done
[[ -n $work ]] || fail "found no directory where the installer's Node.js may run; set TMPDIR to one not mounted noexec"

fetch() { # fetch <url> <file> [curl options…]
  local url=$1 file=$2
  shift 2
  curl -fsSL --retry 3 "$@" -o "$file" "$url" || fail "could not download $url"
}

if [[ -n $release_dir ]]; then
  get() { cp "$release_dir/$1" "$work/$1" 2>/dev/null || fail "$release_dir holds no $1"; }
else
  auth=(-H "X-GitHub-Api-Version: 2022-11-28")
  if [[ -n ${GITHUB_TOKEN:-} ]]; then
    # printf is bash's own, so the token is in no process's arguments; curl
    # reads the header from the file, in the 0700 work directory.
    (umask 077 && printf 'Authorization: Bearer %s\n' "$GITHUB_TOKEN" > "$work/authorization")
    auth+=(-H "@$work/authorization")
  fi
  json() { # json <route> <file>
    curl -fsSL --retry 3 "${auth[@]}" -H 'Accept: application/vnd.github+json' -o "$2" "$api/repos/$repo/$1"
  }
  if [[ -n $version ]]; then
    tag=cli-v$version
  else
    # The app's releases share the repository; the CLI's are tagged cli-v,
    # and the list is newest first. A development version (cli-v1.2.3-dev-…)
    # is skipped: only a plain cli-v<x.y.z> is the newest release.
    # The app's releases can push it past the first page: follow the
    # Link header's next page, on the same API only, until one is found.
    tag=''
    page=$api/repos/$repo/releases?per_page=100
    while [[ -z $tag && -n $page ]]; do
      curl -fsSL --retry 3 "${auth[@]}" -H 'Accept: application/vnd.github+json' \
        -D "$work/headers" -o "$work/releases.json" "$page" || fail "could not list $repo's releases"
      tag=$(tr -d '\n\r' < "$work/releases.json" | grep -o -E '"tag_name"[[:space:]]*:[[:space:]]*"cli-v[0-9]+\.[0-9]+\.[0-9]+"' | head -1 | sed -E 's/.*"(cli-v[^"]*)"$/\1/' || true)
      page=$(tr -d '\r' < "$work/headers" | grep -i '^link:' | tail -1 | tr ',' '\n' | grep 'rel="next"' | sed -E 's/^[^<]*<([^>]*)>.*/\1/' | head -1 || true)
      [[ $page == "$api/"* ]] || page=''
    done
    [[ -n $tag ]] || fail "$repo has no Edge CLI release (tagged cli-v<x.y.z>)"
  fi
  if [[ -z ${GITHUB_TOKEN:-} ]]; then
    # A public release's files, by their download links: no API, no token.
    get() { fetch "$downloads/$repo/releases/download/$tag/$1" "$work/$1"; }
  else
    # A private repository's files come only through the API, with the token.
    json "releases/tags/$tag" "$work/release.json" || fail "$repo has no release $tag"
    # Each asset object holds its API URL and then its name.
    asset() {
      local url
      url=$(tr -d '\n\r' < "$work/release.json" | sed -E 's/"[[:space:]]*:[[:space:]]*/":/g' | tr '{' '\n' | grep "\"name\":\"$1\"" | grep -o '"url":"[^"]*/releases/assets/[0-9]*"' | head -1 | sed 's/"url":"\(.*\)"/\1/' || true)
      [[ -n $url ]] || fail "the release has no $1"
      echo "$url"
    }
    get() { fetch "$(asset "$1")" "$work/$1" "${auth[@]}" -H 'Accept: application/octet-stream'; }
  fi
fi

get SHA256SUMS
tarball=$(awk '{print $2}' "$work/SHA256SUMS" | grep -E "^edge-cli-[0-9][^ ]*-$platform\\.tar\\.gz$" | head -1 || true)
[[ -n $tarball ]] || fail "the release has no $platform tarball: there is no Edge CLI for this kind of machine yet, and it cannot be installed from npm yet either"
get "$tarball"

release=${tarball#edge-cli-}
release=${release%-$platform.tar.gz}
[[ -z $version || $version == "$release" ]] || fail "asked for $version but the release is $release"

# The tarball must match the release's SHA256SUMS.
expected=$(awk -v f="$tarball" '$2 == f {print $1}' "$work/SHA256SUMS")
if command -v sha256sum >/dev/null 2>&1; then actual=$(sha256sum "$work/$tarball" | awk '{print $1}')
else actual=$(shasum -a 256 "$work/$tarball" | awk '{print $1}'); fi
[[ -n $expected && $expected == "$actual" ]] || fail "checksum mismatch for $tarball: refusing to install it"

dest=$prefix/$release
if [[ -f $dest/.installed && $(cat "$dest/.installed") == "$actual" ]]; then
  echo "The Edge CLI $release is already installed in $dest"
else
  # Unpacked and installed as this user, never as root: nothing from the
  # release runs with sudo.
  stage=$work/stage
  mkdir "$stage"
  tar -xzf "$work/$tarball" -C "$stage" --strip-components 1
  # The dependencies, with the runtime's own npm, as the release's lockfile
  # names them. No install scripts run: the CLI loads no compiled addon a
  # dependency would build. The exception is a git dependency's `prepare`
  # script, which npm 10.9.9 runs whatever --ignore-scripts says. No git
  # dependency has one today, so check any new git pin for it. Peers are
  # left out, as the app provides them, and resolved as the app resolves
  # them, which the lockfile, the app's own tree, needs.
  echo "Installing the Edge CLI $release's dependencies"
  # npm would run a nested install of the dev tree of each git dependency
  # with a build script, which no lockfile pins and which the CLI does not
  # need, since that script does not run. _PACOTE_NO_PREPARE_ is npm's own
  # list, one per line, of the git sources not to do that for.
  # scripts/buildCliRelease.ts checks that the runtime's npm reads it.
  git_sources=$("$stage/node/bin/node" -e '
    const fs = require("fs")
    const files = ["npm-shrinkwrap.json", "package-lock.json"].map(name => process.argv[1] + "/" + name)
    const { packages = {} } = JSON.parse(fs.readFileSync(files.find(file => fs.existsSync(file)) ?? files[0], "utf8"))
    const sources = Object.values(packages).map(entry => entry.resolved ?? "")
    console.log([...new Set(sources.filter(source => /^git[+:]/.test(source)))].join("\n"))
  ' "$stage/package") || fail "could not read the lockfile of the Edge CLI $release"
  env PATH="$stage/node/bin:$PATH" npm_config_update_notifier=false _PACOTE_NO_PREPARE_="$git_sources" \
    "$stage/node/bin/node" "$stage/node/lib/node_modules/npm/bin/npm-cli.js" ci \
    --prefix "$stage/package" --cache "$work/npm-cache" \
    --omit=dev --omit=peer --ignore-scripts --legacy-peer-deps --no-audit --no-fund --loglevel=error \
    || fail "npm could not install the Edge CLI's dependencies"
  echo "$actual" > "$stage/.installed"
  partial=$dest.partial
  admin mkdir -p "$prefix"
  admin rm -rf "$partial"
  if [[ ${#as_root[@]} -gt 0 || $(id -u) == 0 ]]; then
    # Root's copy is root's: no set-id bits, nothing anyone else can write,
    # and everything readable, and runnable where it was, by everyone.
    admin cp -R "$stage" "$partial"
    admin chown -R -h 0:0 "$partial"
    admin chmod -R u-s,g-s,go-w,a+rX "$partial"
  else
    mv "$stage" "$partial"
  fi
  admin rm -rf "$dest"
  admin mv "$partial" "$dest"
fi

previous=''
[[ -L $prefix/current ]] && previous=$(readlink "$prefix/current")
admin ln -sfn "$release" "$prefix/current"
admin mkdir -p "$bindir"
admin ln -sf "$prefix/current/bin/edge-cli" "$bindir/edge-cli"
# Every other release goes, except the one just replaced, which an engine
# started from it may still be reading.
for old in "$prefix"/*; do
  name=$(basename "$old")
  [[ -d $old && ! -L $old && $name != "$release" && $name != "$previous" ]] || continue
  admin rm -rf "$old"
done

"$bindir/edge-cli" --version > /dev/null || fail "the installed Edge CLI does not run"
echo "Installed the Edge CLI $release in $dest, as $bindir/edge-cli"
case ":$PATH:" in
  *":$bindir:"*) ;;
  *) echo "Add $bindir to your PATH to run edge-cli." ;;
esac
