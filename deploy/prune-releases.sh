#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 [--keep N] [--apply] /absolute/path/to/demo-root" >&2
  exit 2
}

keep=3
apply=0
demo_root=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --keep)
      [[ $# -ge 2 ]] || usage
      keep=$2
      shift 2
      ;;
    --apply)
      apply=1
      shift
      ;;
    --)
      shift
      break
      ;;
    -*)
      usage
      ;;
    *)
      [[ -z "$demo_root" ]] || usage
      demo_root=$1
      shift
      ;;
  esac
done

if [[ $# -gt 0 ]]; then
  [[ -z "$demo_root" && $# -eq 1 ]] || usage
  demo_root=$1
fi

[[ -n "$demo_root" && "$demo_root" == /* ]] || usage
[[ "$keep" =~ ^[1-9][0-9]*$ ]] || {
  echo "--keep must be a positive integer >= 1." >&2
  exit 2
}

releases_raw="$demo_root/releases"
current_link="$demo_root/current"

[[ -d "$releases_raw" && ! -L "$releases_raw" ]] || {
  echo "Releases directory does not exist: $releases_raw" >&2
  exit 2
}
[[ -L "$current_link" ]] || {
  echo "Current pointer must be a symlink: $current_link" >&2
  exit 2
}

releases_dir=$(realpath -e -- "$releases_raw")
current_target=$(realpath -e -- "$current_link")

if [[ "$(dirname -- "$current_target")" != "$releases_dir" || ! -d "$current_target" ]]; then
  echo "Current symlink must resolve to a direct directory inside $releases_dir" >&2
  exit 2
fi

mapfile -t sorted_releases < <(
  find "$releases_dir" -mindepth 1 -maxdepth 1 -type d -exec stat -c '%Y %n' -- {} + \
    | sort -k1,1nr -k2,2r \
    | cut -d' ' -f2-
)

declare -A preserve=()
preserve["$current_target"]=1

kept_newest=0
for dir in "${sorted_releases[@]}"; do
  if (( kept_newest < keep )); then
    preserve["$dir"]=1
    kept_newest=$((kept_newest + 1))
  fi
done

for dir in "${sorted_releases[@]}"; do
  if [[ -n "${preserve[$dir]+x}" ]]; then
    printf 'KEEP %s\n' "$dir"
  elif (( apply == 1 )); then
    rm -rf -- "$dir"
    printf 'REMOVED %s\n' "$dir"
  else
    printf 'WOULD_REMOVE %s\n' "$dir"
  fi
done
